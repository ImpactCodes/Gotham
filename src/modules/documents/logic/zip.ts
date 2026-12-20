import JSZip from 'jszip';
import { corrupt, DocumentError } from './errors';
import { MAX_ZIP_ENTRIES, MAX_ZIP_ENTRY_BYTES, MAX_ZIP_RATIO, MAX_ZIP_TOTAL_BYTES, ZIP_RATIO_FROM_BYTES } from './limits';
import { attr, scanXml } from './xml';

interface ZipEntry { name: string; size: number }

const bomb = (detail: string) => new DocumentError('zip_bomb',
  'Die Datei entpackt sich auf eine unzulässige Größe (mögliche Zip-Bombe) und wurde nicht geöffnet.',
  'The file expands to an unsafe size (possible zip bomb) and was not opened.', { detail });

const ARCHIVE = { de: 'Das Archiv', en: 'The archive' };

/** Liest nur das Inhaltsverzeichnis des Archivs und prüft es, bevor irgendetwas entpackt wird. */
export function listZip(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw corrupt(ARCHIVE, 'Inhaltsverzeichnis fehlt');
  const count = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);
  if (count === 0xffff || count > MAX_ZIP_ENTRIES) throw bomb(`${count} Einträge`);

  const entries: ZipEntry[] = [];
  const names = new TextDecoder();
  let packed = 0, total = 0;
  for (let k = 0; k < count; k++) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) throw corrupt(ARCHIVE, 'Inhaltsverzeichnis ungültig');
    if (view.getUint16(pos + 8, true) & 1) throw encrypted();
    const nameLength = view.getUint16(pos + 28, true);
    const size = view.getUint32(pos + 24, true);
    const name = names.decode(bytes.subarray(pos + 46, pos + 46 + nameLength));
    packed += view.getUint32(pos + 20, true);
    total += size;
    if (size > MAX_ZIP_ENTRY_BYTES) throw bomb(`${name}: ${size} Bytes`);
    entries.push({ name, size });
    pos += 46 + nameLength + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
  }
  if (total > MAX_ZIP_TOTAL_BYTES) throw bomb(`${total} Bytes`);
  if (total > ZIP_RATIO_FROM_BYTES && total > Math.max(packed, 1) * MAX_ZIP_RATIO) throw bomb(`Verhältnis 1:${Math.round(total / Math.max(packed, 1))}`);
  return entries;
}

export const encrypted = () => new DocumentError('encrypted',
  'Die Datei ist mit einem Passwort geschützt. Bitte ohne Passwort speichern und erneut importieren.',
  'The file is password-protected. Please save it without a password and import it again.');

// Fehlt in den Typen von jszip, gehört aber zur dokumentierten API
interface Streamable { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }

/** Geprüftes Archiv. Jeder Eintrag wird beim Entpacken mitgezählt, weil die Größenangaben im Verzeichnis gefälscht sein können. */
export class SafeZip {
  private constructor(private readonly zip: JSZip, readonly sizes: ReadonlyMap<string, number>) {}

  static async open(bytes: Uint8Array): Promise<SafeZip> {
    const entries = listZip(bytes);
    try {
      return new SafeZip(await JSZip.loadAsync(bytes), new Map(entries.map((e) => [e.name, e.size])));
    } catch (e) {
      throw corrupt(ARCHIVE, e);
    }
  }

  has(name: string) { return this.sizes.has(name); }

  read(name: string): Promise<Uint8Array> {
    const file = this.zip.file(name), declared = this.sizes.get(name);
    if (!file || declared === undefined) return Promise.reject(corrupt(ARCHIVE, `${name} fehlt`));
    return new Promise((resolve, reject) => {
      const out = new Uint8Array(declared);
      let length = 0, failed = false;
      const stream = (file as unknown as Streamable).internalStream('uint8array');
      stream
        .on('data', (chunk) => {
          if (failed) return;
          if (length + chunk.length > declared) {
            failed = true;
            stream.pause();
            reject(bomb(`${name}: größer als angegeben`));
            return;
          }
          out.set(chunk, length);
          length += chunk.length;
        })
        .on('error', (e) => { if (!failed) { failed = true; reject(corrupt(ARCHIVE, e)); } })
        .on('end', () => { if (!failed) resolve(out); })
        .resume();
    });
  }

  async text(name: string): Promise<string> {
    const bytes = await this.read(name);
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
    return new TextDecoder(utf16 ?? 'utf-8').decode(bytes);
  }

  /** Beziehungen eines Office-Teils: Id → interner Pfad. Externe Ziele werden nie verfolgt. */
  async relations(part: string): Promise<{ id: string; type: string; path: string }[]> {
    const slash = part.lastIndexOf('/');
    const dir = part.slice(0, slash + 1);
    const file = `${dir}_rels/${part.slice(slash + 1)}.rels`;
    if (!this.has(file)) return [];
    const out: { id: string; type: string; path: string }[] = [];
    scanXml(await this.text(file), {
      open(name, attrs) {
        if (name !== 'Relationship' || attr(attrs, 'TargetMode') === 'External') return;
        const target = attr(attrs, 'Target');
        if (!target) return;
        const path = new URL(target, `zip:///${dir}`).pathname.slice(1);
        out.push({ id: attr(attrs, 'Id') ?? '', type: (attr(attrs, 'Type') ?? '').split('/').pop()!, path: decodeURIComponent(path) });
      },
    });
    return out;
  }

  /** Hauptteil eines Office-Dokuments, z. B. word/document.xml */
  async mainPart(fallback: string): Promise<string> {
    const main = (await this.relations('')).find((r) => r.type === 'officeDocument');
    return main && this.has(main.path) ? main.path : fallback;
  }
}

/** Titel, Autor und Zeiten aus docProps/core.xml */
export async function coreProperties(zip: SafeZip): Promise<{ title?: string; author?: string; createdAt?: string; modifiedAt?: string }> {
  if (!zip.has('docProps/core.xml')) return {};
  const found: Record<string, string> = {};
  let text = '';
  scanXml(await zip.text('docProps/core.xml'), {
    open() { text = ''; },
    text(t) { text += t; },
    close(name) { if (text.trim()) found[name] = text.trim(); text = ''; },
  });
  return { title: found.title, author: found.creator, createdAt: found.created, modifiedAt: found.modified };
}
