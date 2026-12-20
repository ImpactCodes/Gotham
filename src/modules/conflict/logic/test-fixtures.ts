/**
 * Proben für die Tests von S-GEO (nur aus *.test.ts importieren). Abgeschnittene Proben werden nur an der
 * Schnittstelle geschlossen (letzter vollständiger Datensatz), nie mit erfundenen Werten ergänzt.
 */
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';

export const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
export const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div id="cf-chl">x</div></body></html>';

interface GdeltSample { columns: string[]; rows: Record<string, string>[] }
export const gdeltSample = () => JSON.parse(sample('gdelt_events_protest_rows.json')) as GdeltSample;

/** GDELT-Export als TSV aus den drei echten Zeilen der Probe; `mutate` darf Zeilen abwandeln (im Test benannt) */
export function gdeltTsv(mutate: (rows: Record<string, string>[]) => Record<string, string>[] = (r) => r): string {
  const s = gdeltSample();
  return mutate(s.rows.map((r) => ({ ...r }))).map((r) => s.columns.map((c) => r[c] ?? '').join('\t')).join('\n') + '\n';
}
export const zipBase64 = async (name: string, text: string) => new JSZip().file(name, text).generateAsync({ type: 'base64' });

/** US-Reisehinweise: erster vollständiger Eintrag der abgeschnittenen Probe */
export const travelSample = () => {
  const t = sample('usstate_travel_advisories.json');
  return JSON.parse(`${t.slice(0, t.search(/\}\s*,\s*\{\s*"Title"/) + 1)}]`);
};
/** EU-Sanktionskarte: erstes Regime bis vor die abgeschnittenen Rechtsakte */
export const sanctionsSample = () => {
  const t = sample('sanctionsmap_regime.json');
  return JSON.parse(`${t.slice(0, t.indexOf(',"legal_acts"'))}}]}`);
};
/** HDX: Paket der Probe im Umschlag von CKAN package_search */
export const hdxSample = () => {
  const t = sample('hdx_ckan_package_search.json');
  const pkg = JSON.parse(t.slice(0, t.indexOf('\n[') + 1));
  return { help: '', success: true, result: { count: 127, results: [pkg] } };
};
/** Wikipedia: Probe endet mitten in der Kurzfassung; sie wird dort geschlossen */
export const wikiSample = () => JSON.parse(`${sample('wikipedia_summary_russo_ukrainian.json')}"}`);
