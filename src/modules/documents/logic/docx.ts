import JSZip from 'jszip';
import { corrupt, DocumentError } from './errors';
import type { Extracted } from './plain';
import { cleanText, TextBudget, tooManyPages } from './text';
import { MAX_PAGES } from './limits';
import { coreProperties, SafeZip } from './zip';

const WORD = { de: 'Die Word-Datei', en: 'The Word file' };

/** Steht nach dem Umschreiben dort, wo Word zuletzt einen Seitenwechsel gesetzt hat. mammoth überliest das Original-Element. */
const RENDERED_BREAK = '\ue000\ue001\ue000';

/** Ausschnitt des Dokumentmodells von mammoth (lib/documents.js) */
interface Node {
  type: string;
  children?: Node[];
  value?: string;
  breakType?: string;
  checked?: boolean;
  noteType?: string; noteId?: string;
  body?: Node[];
}
interface DocumentNode extends Node { notes: { resolve(ref: Node): Node | null } }

/** Schreibt den Text des Dokuments seitenweise mit. */
class PageWriter {
  readonly pages: string[] = [];
  private text = '';
  private notes: string[] = [];
  private noteCount = 0;
  /** Seit dem letzten ausdrücklichen Umbruch kam noch kein Text: Words Seitenmarke danach meint denselben Umbruch. */
  private freshBreak = false;
  private readonly document: DocumentNode;
  constructor(document: DocumentNode) { this.document = document; }

  run(): string[] {
    for (const child of this.document.children ?? []) this.block(child);
    this.endPage();
    return this.pages;
  }

  private write(s: string) { if (s) { this.text += s; if (s.trim()) this.freshBreak = false; } }

  private endPage() {
    const notes = this.notes.length ? `\n\n${this.notes.join('\n')}` : '';
    this.pages.push(cleanText(this.text.replace(/\n{3,}/g, '\n\n').trim() + notes));
    this.text = '';
    this.notes = [];
    if (this.pages.length > MAX_PAGES) throw tooManyPages(this.pages.length);
  }

  private block(node: Node) {
    if (node.type === 'table') { this.table(node); this.write('\n'); return; }
    this.inline(node);
    if (node.type === 'paragraph') this.write('\n\n');
  }

  private inline(node: Node) {
    switch (node.type) {
      case 'text': this.textNode(node.value ?? ''); return;
      case 'tab': this.write('\t'); return;
      case 'checkbox': this.write(node.checked ? '[x]' : '[ ]'); return;
      case 'break':
        if (node.breakType === 'page') { this.endPage(); this.freshBreak = true; } else this.write('\n');
        return;
      case 'noteReference': {
        const body = this.document.notes.resolve(node)?.body;
        if (!body) return;
        const label = `[${++this.noteCount}]`;
        this.write(label);
        this.notes.push(`${label} ${plain(body)}`);
        return;
      }
      case 'table': this.table(node); return;
      default: for (const child of node.children ?? []) this.inline(child);
    }
  }

  private textNode(value: string) {
    const parts = value.split(RENDERED_BREAK);
    this.write(parts[0]);
    for (const part of parts.slice(1)) {
      if (this.freshBreak) this.freshBreak = false;
      else if (this.pages.length || this.text.trim()) this.endPage();
      this.write(part);
    }
  }

  /** Zeilen mit \n, Zellen mit \t; Absätze innerhalb einer Zelle werden mit Leerzeichen verbunden. */
  private table(table: Node) {
    for (const row of table.children ?? []) {
      const start = this.text.length, page = this.pages.length;
      for (const [i, cell] of (row.children ?? []).entries()) {
        if (i) this.write('\t');
        for (const [k, part] of (cell.children ?? []).entries()) {
          if (k) this.write(' ');
          this.inline(part);
        }
      }
      if (this.pages.length > page || this.text.length > start) this.write('\n');
    }
  }
}

/** Reiner Text eines Fußnotenkörpers */
const plain = (nodes: Node[]): string => nodes.map((n) => n.type === 'text' ? (n.value ?? '').replaceAll(RENDERED_BREAK, '')
  : n.type === 'tab' ? ' ' : plain(n.children ?? []) + (n.type === 'paragraph' ? ' ' : '')).join('').replace(/\s+/g, ' ').trim();

/**
 * Seiten folgen den Umbrüchen, die Word beim letzten Speichern gesetzt hat, sonst den ausdrücklichen Seitenumbrüchen.
 * Fehlt beides, ist das Dokument eine Seite.
 */
export async function extractDocx(bytes: Uint8Array): Promise<Extracted> {
  const { default: mammoth } = await import('mammoth');
  const zip = await SafeZip.open(bytes);
  try {
    const main = await zip.mainPart('word/document.xml');
    // Nur die XML-Teile weitergeben: Bilder, eingebettete Objekte und Vorlagen braucht der Text nicht
    const slim = new JSZip();
    let rendered = false;
    const budget = new TextBudget();
    for (const name of zip.sizes.keys()) {
      if (!/^(\[Content_Types\]\.xml|_rels\/\.rels|word\/(_rels\/)?[^/]+\.(xml|rels))$/.test(name)) continue;
      let xml = await zip.text(name);
      if (name === main) {
        budget.add(xml.length / 4); // Markup überwiegt; grobe Schranke vor dem Aufbau des XML-Baums
        xml = xml.replace(/<(\w+:)?lastRenderedPageBreak\s*\/>/g, (_all, prefix = '') => {
          rendered = true;
          return `<${prefix}t>${RENDERED_BREAK}</${prefix}t>`;
        });
      }
      slim.file(name, xml);
    }
    const arrayBuffer = await slim.generateAsync({ type: 'arraybuffer', compression: 'STORE' });

    let pages: string[] | undefined;
    // Im Browser liest mammoth `arrayBuffer`, unter Node (Tests) `buffer`
    const input = { arrayBuffer, buffer: new Uint8Array(arrayBuffer) } as unknown as { arrayBuffer: ArrayBuffer };
    await mammoth.convertToHtml(input, {
      externalFileAccess: false,
      includeEmbeddedStyleMap: false,
      // Gebraucht wird nur das gelesene Dokumentmodell, nicht das HTML
      transformDocument: (document: DocumentNode) => {
        pages = new PageWriter(document).run();
        return { ...document, children: [] };
      },
    });
    if (!pages) throw new Error('Kein Dokumentinhalt');
    while (pages.length > 1 && !pages.at(-1)) pages.pop();
    for (const page of pages) budget.add(page.length);
    return { pages, meta: { pageUnit: rendered || pages.length > 1 ? 'page' : 'document', ...await coreProperties(zip) } };
  } catch (e) {
    throw e instanceof DocumentError && e.code !== 'corrupt' ? e : corrupt(WORD, e);
  }
}
