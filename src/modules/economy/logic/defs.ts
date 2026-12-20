/** Gemeinsame Bausteine der Quellendefinitionen in `src/sources/{markets,energy,statistics,internet,trade}.source.ts`. */
import { tr } from '@/core/i18n';
import { SourceError } from '@/core/source';
import type { Bi, SourceDef } from '@/core/types';

export const DAY_SEC = 86_400;

/** Ergebnis eines Verbindungstests mit Anzahl */
export const counted = (n: number, what: Bi, extra: Bi = { de: '', en: '' }) =>
  ({ ok: true, count: n, message: tr(`${n} ${what.de} empfangen${extra.de}`, `${n} ${what.en} received${extra.en}`) });

/** Anbieter, der nicht abgerufen wird; der Grund steht im Quellenmanager und kommt auch beim Verbindungstest */
export const unavailableSource = (
  d: Pick<SourceDef, 'id' | 'name' | 'publisher' | 'homepage' | 'license' | 'category'> & { purpose: Bi; note: Bi; docsUrl?: string; termsUrl?: string },
): SourceDef => ({
  id: d.id, name: d.name, publisher: d.publisher, homepage: d.homepage, docsUrl: d.docsUrl, termsUrl: d.termsUrl, license: d.license,
  attribution: d.publisher, purpose: d.purpose, access: 'unavailable', accessNote: d.note, category: d.category, intervalSec: 0,
  test: async () => ({ ok: false, message: tr(d.note.de, d.note.en) }),
});

/** Fehler eines Parsers außerhalb von `validate` (z. B. nach dem Entpacken) als unbrauchbare Antwort */
export const payloadError = (sourceId: string, e: unknown) =>
  e instanceof SourceError ? e
    : new SourceError('bad_payload', sourceId, tr(`Antwort nicht verwertbar: ${e instanceof Error ? e.message : String(e)}`, `Unusable response: ${e instanceof Error ? e.message : String(e)}`), { cause: e });
