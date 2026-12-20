import { beforeEach, describe, expect, it, vi } from 'vitest';
import { annotate, trimRange } from './annotations';
import { compareDocuments } from './diff';
import { diffPages, matchSequences, type DiffBlock } from './diff-core';
import { importDocument, pageLabel } from './import';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', () => ({ rpc }));
beforeEach(() => { rpc.mockReset(); });

describe('Vergleich', () => {
  it('zeigt geänderte Wörter mit passenden Positionen', () => {
    const before = ['Einleitung bleibt.\n\nDer Umsatz betrug 1.234,56 Euro im Jahr 2023.'], after = ['Einleitung\nbleibt.', 'Der Umsatz betrug 1.300,00 Euro im Jahr 2024.\n\nNeuer Absatz.'];
    const { blocks, stats } = diffPages(before, after);
    expect(blocks.map((b) => b.type)).toEqual(['equal', 'change', 'insert']);
    const change = blocks[1] as Extract<DiffBlock, { type: 'change' }>;
    expect(change.words.filter((w) => w.type !== 'equal').map((w) => w.text)).toEqual(['1.234,56', '1.300,00', '2023', '2024']);
    for (const w of change.words) {
      if (w.before && w.type === 'delete') expect(before[0].slice(...w.before)).toBe(w.text);
      if (w.after) expect(after[1].slice(...w.after)).toBe(w.text);
    }
    expect(stats).toMatchObject({ equal: 1, changed: 1, inserted: 1, deleted: 0 });
  });
  it('findet eine gültige Zuordnung für zufällige Folgen', () => {
    for (let run = 0; run < 200; run++) {
      const make = () => Int32Array.from({ length: Math.floor(Math.random() * 30) }, () => Math.floor(Math.random() * 6));
      const a = make(), b = make(), match = matchSequences(a, b);
      let last = -1;
      match.forEach((j, i) => { if (j >= 0) { expect(b[j]).toBe(a[i]); expect(j).toBeGreaterThan(last); last = j; } });
      // Länge der längsten gemeinsamen Teilfolge als Gegenprobe
      const t = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
      for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
      expect(match.filter((j) => j >= 0).length).toBe(t[0][0]);
    }
  });
  it('bleibt bei langen und völlig verschiedenen Texten schnell', () => {
    const make = (seed: string) => [Array.from({ length: 20_000 }, (_, i) => `${seed} Absatz ${i} mit ${seed}${i % 97} Inhalt`).join('\n\n')];
    const start = performance.now();
    const same = make('alt'), changed = [same[0].replace('Absatz 777 ', 'Abschnitt 777 ')];
    expect(diffPages(same, changed).stats.changed).toBe(1);
    diffPages(make('alt'), make('neu'));
    expect(performance.now() - start).toBeLessThan(10_000);
  });
  it('vergleicht Versionen über docs.pages', async () => {
    rpc.mockImplementation(async (cmd: string, a: any) => cmd === 'docs.pages' ? [{ page: 1, text: a.version === 1 ? 'A\tB' : 'A\tC' }] : { mime: 'text/csv' });
    expect((await compareDocuments({ documentId: 'd', version: 1 }, { documentId: 'd', version: 2 })).stats.equal).toBe(0);
  });
});

describe('Markierungen', () => {
  it('speichert das Zitat aus dem Seitentext', async () => {
    rpc.mockImplementation(async (cmd: string, a: any) => cmd === 'docs.pages' ? [{ page: 2, text: 'Die Straße ist gesperrt' }] : { id: 'x', ...a.row });
    expect(await annotate({ documentId: 'd', version: 1, page: 2, start: 3, end: 11 })).toMatchObject({ quote: 'Straße', start_char: 4, end_char: 10 });
    await expect(annotate({ documentId: 'd', version: 1, page: 9, start: 0, end: 3 })).rejects.toThrow('Seite 9');
  });
  it('zerschneidet keine Emojis', () => expect(trimRange('a😀b', 2, 4)).toEqual({ start: 1, end: 4 }));
});

describe('Import', () => {
  const doc = { fileName: 'a.txt', mime: 'text/plain', dataBase64: '', pages: ['x'], meta: { pageUnit: 'document' } };
  it('meldet Duplikate', async () => {
    rpc.mockImplementation(async (cmd: string) => cmd === 'docs.import' ? { documentId: 'alt', version: 1, duplicateOf: 'alt', chunks: 0 } : { id: 'alt', title: 'Bericht' });
    expect((await importDocument(doc)).duplicate).toMatchObject({ documentId: 'alt', title: 'Bericht' });
  });
  it('trägt Metadaten einer neuen Version nach', async () => {
    rpc.mockImplementation(async (cmd: string) => cmd === 'docs.import' ? { documentId: 'd', version: 2, duplicateOf: null, chunks: 1 } : { id: 'd' });
    expect((await importDocument({ ...doc, documentId: 'd' })).duplicate).toBeNull();
    expect(rpc).toHaveBeenCalledWith('repo.upsert', expect.objectContaining({ table: 'documents', row: expect.objectContaining({ meta_json: doc.meta }) }));
  });
  it('beschriftet Seiten', () => expect(pageLabel({ pageUnit: 'sheet', pageLabels: ['Umsatz'] }, 1).de).toBe('Blatt Umsatz'));
});
