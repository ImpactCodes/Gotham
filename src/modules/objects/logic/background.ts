/**
 * Hintergrund zu einem Objekt aus Wikipedia. Der Artikel wird nur über eine Kennung gefunden (Verweis aus dem
 * Wikidata-Import oder die Wikidata-ID des Objekts), nie über den Namen: Namen allein beweisen keine Identität.
 * Der Text ist ein Lexikonartikel und kein Beleg für einzelne Aussagen; er wird nicht gespeichert.
 */
import { registry } from '@/core/registry-store';
import { isAbort, SourceError, type FailKind } from '@/core/source';
import type { Bi } from '@/core/types';
import { fetchWikidataEntities, fetchWikipediaSummary } from '@/sources/registers.source';
import type { WikipediaSummary } from './registers';
import type { ObjectFile } from './types';

export type BackgroundResult =
  | {
    status: 'ok'; summary: WikipediaSummary;
    /** Abrufzeit; `stale`: Abruf schlug fehl, gezeigt wird die letzte gespeicherte Antwort */
    fetchedAt: number; stale: boolean;
    license: string; attribution: string;
    /** Der Artikel nennt dieselbe Wikidata-ID wie das Objekt. false: Der Artikel gehört zu etwas anderem und ist nicht zu zeigen. */
    matchesObject: boolean | null;
  }
  /** Zum Objekt ist kein Artikel bekannt (keine Wikidata-ID, kein Verweis) oder nur eine Begriffsklärung. */
  | { status: 'none'; reason: Bi }
  | { status: 'error'; kind: FailKind; message: string };

const titleFromUrl = (url: string, lang: string): string | null => {
  const m = new RegExp(`^https://${lang}\\.wikipedia\\.org/wiki/(.+)$`).exec(url);
  if (!m) return null;
  try { return decodeURIComponent(m[1]).replace(/_/g, ' '); } catch { return null; }
};

/** Lädt die Einleitung des Wikipedia-Artikels zu einem Objekt in der gewünschten Sprache, sonst in der anderen. */
export async function loadBackground(file: Pick<ObjectFile, 'properties' | 'externalIds'>, lang: 'de' | 'en' = 'de', signal?: AbortSignal): Promise<BackgroundResult> {
  const wikidataId = file.externalIds.find((x) => x.register === 'wikidata')?.value ?? null;
  const order: ('de' | 'en')[] = lang === 'de' ? ['de', 'en'] : ['en', 'de'];
  const known = new Map<'de' | 'en', string>();
  for (const l of order) {
    const value = file.properties.find((p) => p.key === `wikipedia_${l}`)?.values.find((v) => v.current)?.value;
    const title = value ? titleFromUrl(value, l) : null;
    if (title) known.set(l, title);
  }
  try {
    if (!known.size && wikidataId) {
      const [entity] = (await fetchWikidataEntities([wikidataId], { props: 'sitelinks', signal })).data;
      for (const l of order) if (entity?.sitelinks[`${l}wiki`]) known.set(l, entity.sitelinks[`${l}wiki`]);
    }
    const pick = order.find((l) => known.has(l));
    if (!pick) {
      return { status: 'none', reason: wikidataId
        ? { de: 'Zu diesem Wikidata-Eintrag gibt es keinen deutschen oder englischen Wikipedia-Artikel.', en: 'There is no German or English Wikipedia article for this Wikidata entry.' }
        : { de: 'Ohne Wikidata-ID wird kein Artikel zugeordnet: Der Name allein reicht nicht.', en: 'No article is assigned without a Wikidata id: the name alone is not enough.' } };
    }
    const r = await fetchWikipediaSummary(pick, known.get(pick)!, signal);
    if (!r) return { status: 'none', reason: { de: 'Der verknüpfte Artikel existiert nicht mehr.', en: 'The linked article no longer exists.' } };
    if (r.data.disambiguation) return { status: 'none', reason: { de: 'Der verknüpfte Titel ist eine Begriffsklärung und beschreibt kein einzelnes Objekt.', en: 'The linked title is a disambiguation page and does not describe a single object.' } };
    const def = registry.sources.get('wikipedia');
    return {
      status: 'ok', summary: r.data, fetchedAt: r.fetchedAt, stale: r.stale,
      license: def?.license ?? 'CC BY-SA 4.0', attribution: def?.attribution ?? 'Wikipedia, CC BY-SA 4.0',
      matchesObject: wikidataId && r.data.wikidataId ? r.data.wikidataId === wikidataId : null,
    };
  } catch (e) {
    if (isAbort(e)) throw e;
    if (e instanceof SourceError) return { status: 'error', kind: e.kind, message: e.message };
    throw e;
  }
}
