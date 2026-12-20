import { ParseError } from './errors';

export interface ZipFile { name: string; bytes: Uint8Array; text(encoding?: string): string }

/** Schutz vor Archiven, die sich auf ein Vielfaches ihrer Größe aufblähen */
const MAX_BYTES = 400 * 1024 * 1024;

interface ZipStream {
  on(event: 'data', cb: (chunk: Uint8Array) => void): ZipStream;
  on(event: 'error', cb: (e: Error) => void): ZipStream;
  on(event: 'end', cb: () => void): ZipStream;
  resume(): ZipStream;
  pause(): ZipStream;
}

const inflate = (entry: unknown, name: string, limit: number): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    // internalStream ist dokumentiert, fehlt aber in den Typen von jszip
    const stream = (entry as { internalStream(type: 'uint8array'): ZipStream }).internalStream('uint8array');
    stream
      .on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          stream.pause();
          reject(new ParseError('ZIP-Inhalt überschreitet die erlaubte Größe'));
        } else chunks.push(chunk);
      })
      .on('error', (cause) => reject(new ParseError(`ZIP-Eintrag ${name} ist beschädigt`, { cause })))
      .on('end', () => {
        const all = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) {
          all.set(c, at);
          at += c.length;
        }
        resolve(all);
      })
      .resume();
  });

/** Entpackt alle Dateien eines ZIP-Archivs. Verzeichnisse entfallen. */
export const unzip = async (bytes: Uint8Array | ArrayBuffer, { maxBytes = MAX_BYTES } = {}): Promise<ZipFile[]> => {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(bytes).catch((cause: unknown) => {
    throw new ParseError('Antwort ist kein lesbares ZIP-Archiv', { cause });
  });
  const out: ZipFile[] = [];
  let left = maxBytes;
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const data = await inflate(entry, entry.name, left);
    left -= data.length;
    out.push({ name: entry.name, bytes: data, text: (encoding = 'utf-8') => new TextDecoder(encoding).decode(data) });
  }
  return out;
};
