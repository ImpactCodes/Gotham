/** Native Zitate (char_location) aus dem Strom: Rückführung auf Dokument, Version, Seite, Zeichenbereich und Prüfung gegen den lokalen Text. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetReservations } from './budget';
import { estimate, resetChats, send } from './chat';
import { resetClientState, setSleep } from './client';
import { resetModels } from './models';
import { saveAsEvidence } from './rag';
import { resetClient } from './transport';
import { mockCore, reply, type MockCore } from './test-util';

const P1 = 'Der Umschlag im Hafen Kiel stieg 2026 um 4 Prozent auf 7,1 Millionen Tonnen. Die Fähren nach Oslo fuhren „wie gewohnt“.';
const P2 = 'Der Ausbau des Ostuferhafens endet 2028.';
let core: MockCore;

const cite = (document_index: number, cited_text: string, start?: number) => ({
  type: 'char_location', document_index, document_title: 'Hafenbericht (Seite 1)', cited_text,
  start_char_index: start ?? Math.max(0, P1.indexOf(cited_text)), end_char_index: (start ?? Math.max(0, P1.indexOf(cited_text))) + cited_text.length,
});

beforeEach(() => {
  resetModels(); resetClientState(); resetReservations(); resetClient(); resetChats();
  setSleep(async () => {});
  core = mockCore({ docs: [{ id: 'doc-h', title: 'Hafenbericht', version: 2, pages: [P1, P2] }] });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function askWith(citations: Record<string, unknown>[]) {
  core.streams.push(reply.message({ blocks: [{ type: 'text', text: 'Der Umschlag stieg um 4 Prozent.', citations }, { type: 'text', text: ' Mehr steht nicht im Bericht.' }] }));
  const req = { prompt: 'Wie hoch war der Umschlag im Hafen?', ctx: [{ kind: 'document' as const, id: 'doc-h', label: 'Hafenbericht' }], toolAccess: 'none' as const };
  const est = await estimate(req);
  const r = await send({ ...req, confirm: est.scopeHash });
  if (r.status !== 'done') throw new Error(JSON.stringify(r));
  return r.message;
}

describe('Zitate', () => {
  it('belegtes Zitat zeigt auf Dokument, Version, Seite und genauen Zeichenbereich', async () => {
    const m = await askWith([cite(0, 'um 4 Prozent auf 7,1 Millionen Tonnen')]);
    expect(m.sources).toEqual([expect.objectContaining({
      n: 1, documentId: 'doc-h', version: 2, page: 1, verified: true, match: 'exact', problem: null, quote: 'um 4 Prozent auf 7,1 Millionen Tonnen',
      startChar: P1.indexOf('um 4 Prozent'), endChar: P1.indexOf('um 4 Prozent') + 'um 4 Prozent auf 7,1 Millionen Tonnen'.length,
    })]);
    expect(m.segments).toEqual([{ text: 'Der Umschlag stieg um 4 Prozent.', refs: [1] }, { text: ' Mehr steht nicht im Bericht.', refs: [] }]);
    // Die Anfrage enthielt die Abschnitte als Dokumentblöcke mit eingeschalteten Zitaten
    const docs = (core.streamed[0].body.messages.at(-1).content as any[]).filter((b) => b.type === 'document');
    expect(docs.map((d) => d.source.data)).toEqual([P1, P2]);
  });

  it('ein Zitat, das so nicht im Text steht, ist unbelegt', async () => {
    const m = await askWith([cite(0, 'um 9 Prozent auf 9 Millionen Tonnen', 30)]);
    expect(m.sources![0]).toMatchObject({ verified: false, problem: 'not_in_passage', startChar: null, documentId: 'doc-h' });
  });

  it('falscher Index, eindeutiger Wortlaut: wird dem richtigen Abschnitt zugeordnet und geprüft', async () => {
    const m = await askWith([{ ...cite(0, 'Ausbau des Ostuferhafens endet 2028'), start_char_index: 0, end_char_index: 10 }]);
    expect(m.sources![0]).toMatchObject({ verified: true, page: 2, startChar: P2.indexOf('Ausbau'), documentId: 'doc-h' });
  });

  it('unbekannter Abschnitt und Zitat ohne Fundstelle', async () => {
    const m = await askWith([cite(7, 'steht nirgends in diesem Dokument', 0)]);
    expect(m.sources![0]).toMatchObject({ verified: false, problem: 'unknown_document', documentId: null });
  });

  it('typografische Unterschiede (Anführungszeichen, Leerraum) gelten als normalisierter Treffer', async () => {
    const m = await askWith([cite(0, 'Die Fähren nach  Oslo fuhren "wie gewohnt"', 80)]);
    expect(m.sources![0]).toMatchObject({ verified: true, match: 'normalized', page: 1 });
    expect(m.sources![0].quote).toBe('Die Fähren nach Oslo fuhren „wie gewohnt“');
  });

  it('nur geprüfte Zitate werden Belege', async () => {
    const m = await askWith([cite(0, 'um 4 Prozent auf 7,1 Millionen Tonnen'), cite(0, 'um 9 Prozent auf 9 Millionen Tonnen', 30)]);
    const [good, bad] = m.sources!;
    expect(await saveAsEvidence(bad, { entityId: 'e1' })).toEqual({ status: 'refused', reason: 'unverified' });
    expect(await saveAsEvidence(good, {})).toEqual({ status: 'refused', reason: 'no_target' });
    expect(await saveAsEvidence(good, { entityId: 'e1' })).toMatchObject({ status: 'saved' });
    expect(core.db.rows('evidence')).toEqual([expect.objectContaining({ entity_id: 'e1', document_id: 'doc-h', version: 2, page: 1, start_char: good.startChar, end_char: good.endChar, quote: good.quote })]);
  });
});
