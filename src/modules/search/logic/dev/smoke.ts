/**
 * Rauchtest der Logik im Browser gegen den echten Kern (Dev-Brücke 1421), nur lesend: prüft, dass die Module über den
 * echten `rpc`-Weg und das echte Register laufen. Ergebnis steht in `window.__lres` und auf der Seite.
 */
import { registry } from '@/core/registry';
import { useSettings } from '@/core/settings';
import { listCases } from '@/modules/cases/logic';
import { listSources, providerTable, sourceStats } from '@/modules/datasources/logic';
import { queryObjects } from '@/modules/objects/logic';
import { analyzeQuery, runSearch, suggest } from '../index';

const EXAMPLES = ['"Deutsche Bahn" AND Infrastruktur', 'type:organization country:DE', 'source:Bundestag after:2025-01-01', 'type:event location:Flensburg', '"Hochwasser" OR "Sturmflut"'];

async function main() {
  await useSettings.getState().load();
  const searches: Record<string, unknown> = {};
  for (const text of EXAMPLES) {
    const r = await runSearch({ text, record: false, pageSize: 5 });
    searches[text] = r.state === 'ok' || r.state === 'empty'
      ? { state: r.state, total: r.total, fuzzyTotal: r.fuzzyTotal, aiTotal: r.aiTotal, tookMs: r.tookMs, sent: r.sent.text, after: r.sent.after ?? null, tzOffsetMin: r.sent.tzOffsetMin }
      : { state: r.state };
  }
  const invalid = await runSearch({ text: '"offen', record: false });
  const sources = await listSources();
  const providers = providerTable();
  const objects = await queryObjects({ pageSize: 5 });
  return {
    registered: { sources: registry.sources.size, layers: registry.layers.size },
    searches,
    invalid: invalid.state,
    analysis: analyzeQuery('bahn after:2025-07-01').tzOffsetMin,
    suggest: (await suggest('ty')).items.map((i) => i.text),
    sources: { total: sources.length, ...sourceStats(sources).byAccess, registry: sources.filter((s) => s.category === 'registry').map((s) => `${s.id}:${s.health}`) },
    providers: Object.fromEntries(['free', 'key', 'paid', 'unavailable', 'missing'].map((s) => [s, providers.filter((p) => p.status === s).length])),
    objects: { total: objects.total, rows: objects.rows.length },
    cases: (await listCases({ archived: 'include' })).length,
  };
}

main().then(
  (result) => { (window as unknown as { __lres: unknown }).__lres = { ok: true, result }; document.getElementById('out')!.textContent = JSON.stringify(result, null, 2); },
  (e) => { (window as unknown as { __lres: unknown }).__lres = { ok: false, error: String(e?.stack ?? e) }; document.getElementById('out')!.textContent = `Fehler: ${e}`; },
);
