/**
 * Ansicht ECONOMY (Anforderung 27): Kennzahlen mit ehrlichem Stand. Reiter Übersicht, Reihen (Liste und Detail mit
 * Diagramm), Energie, Handel, Internetstörungen, Nachrichten. Strg+E exportiert die gewählte Reihe als CSV.
 */
import './economy.css';
import { useEffect } from 'react';
import { registerExporter } from '@/core/actions';
import { saveText, toCsv } from '@/core/export';
import { tr, useT } from '@/core/i18n';
import { toast } from '@/core/store';
import { Split, Tabs } from '@/ui';
import { Catalog } from './Catalog';
import { seriesDef } from './logic';
import { Overview } from './Overview';
import { SeriesDetail } from './SeriesDetail';
import { ECONOMY_TABS, setTab, useEconomyUi, type EconomyTab } from './state';
import { EnergyTab, InternetTab, NewsTab, TradeTab } from './Topics';
import { periodStart } from './present';

const TAB_LABEL: Record<EconomyTab, [string, string]> = {
  overview: ['Übersicht', 'Overview'], series: ['Reihen', 'Series'], energy: ['Energie', 'Energy'], trade: ['Handel', 'Trade'],
  internet: ['Internetstörungen', 'Internet outages'], news: ['Nachrichten', 'News'],
};

/** CSV der gewählten Reihe: Zeitraum, Wert, Prognose, dazu Quelle und Abrufzeit je Zeile */
function exportSelected(): void {
  const { selected, seen } = useEconomyUi.getState();
  const def = seriesDef(selected);
  const r = seen[selected]?.result;
  if (!def || !r || !r.points.length) return void toast('info', tr('Keine geladenen Werte zum Exportieren. Zuerst die Reihe öffnen.', 'No loaded values to export. Open the series first.'));
  const common = { reihe: def.id, einheit: r.unit, quelle: r.source?.name ?? '', lizenz: def.license, abgerufen_utc: r.delay.fetchedAt ? new Date(r.delay.fetchedAt).toISOString() : '' };
  const iso = (t: number | null) => (t == null ? '' : new Date(t).toISOString());
  const rows: Record<string, string | number>[] = [
    ...r.points.map((p) => ({ ...common, zeitraum: p.period, beginn_utc: iso(p.t), wert: p.v, art: p.projection ? 'Prognose' : 'Ist-Wert' })),
    // Lücken als eigene Zeilen ohne Wert, damit sie nicht wie eine lückenlose Reihe aussehen
    ...r.missing.map((m) => ({ ...common, zeitraum: m, beginn_utc: iso(periodStart(m)), wert: '', art: 'kein Wert' })),
  ];
  rows.sort((a, b) => String(a.beginn_utc).localeCompare(String(b.beginn_utc)));
  void saveText(`${def.id}-${r.range}.csv`, toCsv(rows));
}

export default function EconomyView() {
  const t = useT();
  const tab = useEconomyUi((s) => s.tab);
  const selected = useEconomyUi((s) => s.selected);

  useEffect(() => registerExporter('economy', { formats: [{ id: 'csv', de: 'Gewählte Reihe als CSV', en: 'Selected series as CSV' }], run: exportSelected }), []);

  let body;
  switch (tab) {
    case 'series':
      body = (
        <Split
          direction="row"
          items={[
            { id: 'catalog', min: 240, share: 0.28, node: <Catalog /> },
            { id: 'detail', min: 420, share: 0.72, node: <div className="ec-detail-wrap"><SeriesDetail key={selected} id={selected} /></div> },
          ]}
        />
      );
      break;
    case 'energy': body = <EnergyTab />; break;
    case 'trade': body = <TradeTab />; break;
    case 'internet': body = <InternetTab />; break;
    case 'news': body = <NewsTab />; break;
    default: body = <Overview />;
  }

  return (
    <div className="ec-view">
      <div className="ec-tabs">
        <Tabs
          label={t('Bereiche der Wirtschaftsansicht', 'Sections of the economy view')} value={tab} onChange={(id) => setTab(id as EconomyTab)} panelId="ec-tab"
          items={ECONOMY_TABS.map((id) => ({ id, label: t(...TAB_LABEL[id]) }))}
        />
      </div>
      <div className="ec-body" id={`ec-tab-${tab}`} role="tabpanel">{body}</div>
    </div>
  );
}
