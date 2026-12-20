/**
 * Liste der Konflikte: Region, Länder, Stand und Quellenart je Zeile, sortier- und filterbar (Tabelle mit Suche).
 * UCDP-Zahlen, die nur über das Land zugeordnet sind, stehen gedämpft mit Hinweis; sie gehören nicht sicher zum
 * einzelnen Wikidata-Eintrag. Ein Klick auf den Namen öffnet die Akte.
 */
import { useMemo } from 'react';
import { AppWindow, Crosshair, ExternalLink, FileText } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtDate, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import type { MenuItem } from '@/core/store';
import { DataTable, Tooltip, type DataColumn, type TableLayout } from '@/ui';
import type { ConflictSummary } from './logic';
import { openConflictFile, openConflictWindow, showConflictOnMap } from './state';
import { countryLabel, regionOf, WORLD_REGION_LABEL } from './world-regions';

type T = ReturnType<typeof useT>;
type SourceKind = 'wikidata+ucdp' | 'wikidata' | 'ucdp';

/**
 * Sortierung, Filter und Spalten bleiben erhalten, solange die App läuft (auch beim Wechsel der Reiter). In breiten
 * Fenstern stehen Länder und Ereigniszahl von Anfang an dabei, in schmalen über die Spaltenauswahl.
 */
let savedLayout: Partial<TableLayout> | null = null;
const initialLayout = (): Partial<TableLayout> => ({
  sorting: [{ id: 'deaths', desc: true }],
  hidden: window.innerWidth >= 1700 ? { countries: false, events: false } : {},
});

const sourceKind = (c: ConflictSummary): SourceKind => (c.origin === 'ucdp' ? 'ucdp' : c.ucdp ? 'wikidata+ucdp' : 'wikidata');
const SOURCE_LABEL: Record<SourceKind, [string, string]> = {
  'wikidata+ucdp': ['Wikidata + UCDP', 'Wikidata + UCDP'],
  wikidata: ['Wikidata', 'Wikidata'],
  ucdp: ['UCDP', 'UCDP'],
};
const SOURCE_EXPLAIN: Record<SourceKind, [string, string]> = {
  'wikidata+ucdp': ['Nachschlagewerk (Wikidata) und Forschungsdatensatz (UCDP, zeitversetzt); die UCDP-Zahlen sind über das Land zugeordnet.', 'Reference work (Wikidata) and research dataset (UCDP, delayed); the UCDP figures are linked by country.'],
  wikidata: ['Nachschlagewerk (Wikidata); in den letzten UCDP-Monaten kein Ereignis in diesen Ländern.', 'Reference work (Wikidata); no event in these countries in the latest UCDP months.'],
  ucdp: ['Forschungsdatensatz (UCDP, zeitversetzt); kein Wikidata-Eintrag für dieses Land.', 'Research dataset (UCDP, delayed); no Wikidata entry for this country.'],
};

function columns(t: T, en: boolean): DataColumn<ConflictSummary>[] {
  return [
    {
      id: 'name', header: t('Konflikt', 'Conflict'), value: (c) => c.name, minWidth: 140, grow: true, hideable: false,
      cell: (c) => (
        <Tooltip content={[c.name, c.description, c.countries.length ? c.countries.map((x) => countryLabel(x, en)).join(', ') : null].filter(Boolean).join(' – ')}>
          <button type="button" className="cf-name" onClick={() => openConflictFile(c.id)} data-cf-open={c.id}>{c.name}</button>
        </Tooltip>
      ),
    },
    {
      id: 'region', header: t('Region', 'Region'), type: 'enum', width: 94, value: (c) => t.bi(WORLD_REGION_LABEL[regionOf(c.countries)]),
      cell: (c) => <span className="ui-truncate" title={t.bi(WORLD_REGION_LABEL[regionOf(c.countries)])}>{t.bi(WORLD_REGION_LABEL[regionOf(c.countries)])}</span>,
    },
    {
      id: 'countries', header: t('Länder', 'Countries'), width: 128, hidden: true, value: (c) => c.countries.map((x) => countryLabel(x, en)).join(', ') || null,
      cell: (c) => (c.countries.length ? <span className="ui-truncate">{c.countries.map((x) => countryLabel(x, en)).join(', ')}</span> : <span className="cf-none">{t('ohne Land', 'no country')}</span>),
    },
    {
      id: 'source', header: t('Quellenart', 'Source type'), type: 'enum', width: 112, value: (c) => t(...SOURCE_LABEL[sourceKind(c)]),
      cell: (c) => (
        <Tooltip content={t(...SOURCE_EXPLAIN[sourceKind(c)])}>
          <span className={`cf-src${c.origin === 'ucdp' ? ' is-research' : ''}`}>{t(...SOURCE_LABEL[sourceKind(c)])}</span>
        </Tooltip>
      ),
    },
    {
      id: 'stand', header: t('Stand', 'As of'), type: 'time', width: 84, value: (c) => c.ucdp?.lastEventAt ?? null,
      cell: (c) => (c.ucdp?.lastEventAt
        ? <Tooltip content={t(`Letztes UCDP-Ereignis (Forschungsdaten, zeitversetzt), Fassung ${c.ucdp.versions.join(', ')}`, `Latest UCDP event (research data, delayed), version ${c.ucdp.versions.join(', ')}`)}><span className="ui-mono">{fmtDate(c.ucdp.lastEventAt)}</span></Tooltip>
        : <Tooltip content={t('Laut Wikidata ohne Enddatum; kein UCDP-Ereignis in den letzten Candidate-Monaten', 'No end date according to Wikidata; no UCDP event in the latest candidate months')}><span className="cf-none">{t('laufend (Wikidata)', 'ongoing (Wikidata)')}</span></Tooltip>),
    },
    {
      id: 'events', header: t('Ereignisse', 'Events'), type: 'number', align: 'end', width: 82, hidden: true, value: (c) => c.ucdp?.events ?? null,
      cell: (c) => (c.ucdp
        ? <span className={`cf-num${c.link === 'country' ? ' is-country' : ''}`}>{fmtNum(c.ucdp.events)}{c.link === 'country' && <sup aria-label={t('über das Land zugeordnet', 'linked by country')}>L</sup>}</span>
        : <span className="cf-none">–</span>),
    },
    {
      id: 'deaths', header: t('Tote (UCDP)', 'Deaths (UCDP)'), type: 'number', align: 'end', width: 80, value: (c) => c.ucdp?.deaths.best ?? null,
      cell: (c) => (c.ucdp
        ? <Tooltip content={t(`Todesopfer laut UCDP, beste Schätzung, Spanne ${fmtNum(c.ucdp.deaths.low)}–${fmtNum(c.ucdp.deaths.high)}; ${fmtNum(c.ucdp.events)} Ereignisse${c.link === 'country' ? '; über das Land zugeordnet' : ''}`, `Fatalities per UCDP, best estimate, range ${fmtNum(c.ucdp.deaths.low)}–${fmtNum(c.ucdp.deaths.high)}; ${fmtNum(c.ucdp.events)} events${c.link === 'country' ? '; linked by country' : ''}`)}>
          <span className={`cf-num${c.link === 'country' ? ' is-country' : ''}`}>{fmtNum(c.ucdp.deaths.best)}{c.link === 'country' && <sup aria-label={t('über das Land zugeordnet', 'linked by country')}>L</sup>}</span>
        </Tooltip>
        : <span className="cf-none">–</span>),
    },
    { id: 'start', header: t('Beginn', 'Start'), type: 'time', width: 90, hidden: true, value: (c) => c.start, format: (v: number | null) => (v == null ? '–' : String(new Date(v).getUTCFullYear())) },
    { id: 'violence', header: t('Art der Gewalt', 'Type of violence'), type: 'enum', width: 170, hidden: true, value: (c) => c.violence.map((v) => t.bi(v)) },
    { id: 'parties', header: t('Parteien', 'Parties'), width: 200, hidden: true, value: (c) => c.parties.join(', ') || null },
  ];
}

export function ConflictList({ conflicts }: { conflicts: readonly ConflictSummary[] }) {
  const t = useT();
  const en = t.locale !== 'de-DE';
  // `t` ist bei jedem Rendern neu; die Spalten hängen nur an der Sprache
  const cols = useMemo(() => columns(t, en), [en]);
  const menu = (c: ConflictSummary): MenuItem[] => {
    const items: MenuItem[] = [
      { label: t('Akte öffnen', 'Open file'), icon: FileText, run: () => openConflictFile(c.id) },
      { label: t('Akte als Fenster', 'File as window'), icon: AppWindow, run: () => openConflictWindow(c.id, c.name) },
      { label: t('Auf der Karte zeigen', 'Show on the map'), icon: Crosshair, run: () => showConflictOnMap(c) },
    ];
    if (c.qid) items.push({ separator: true }, { label: t('Bei Wikidata öffnen', 'Open at Wikidata'), icon: ExternalLink, run: () => void openExternal(`https://www.wikidata.org/wiki/${c.qid}`) });
    return items;
  };
  return (
    <div className="cf-list" data-cf="list">
      <div className="cf-table">
        <DataTable
          data={conflicts} columns={cols} getId={(c) => c.id} label={t('Konflikte', 'Conflicts')}
          onOpen={(c) => openConflictFile(c.id)} rowMenu={menu}
          layout={savedLayout ?? initialLayout()} onLayout={(l) => { savedLayout = l; }}
          emptyText={t('Kein Konflikt passt zu Suche und Filter', 'No conflict matches search and filter')}
        />
      </div>
      <p className="cf-listnote">
        {t('„L“: UCDP-Zahlen über das Land zugeordnet (keine gemeinsame Kennung mit Wikidata); mehrere Einträge eines Landes teilen dieselben Zahlen. Wikidata führt auch Einzelereignisse als Konflikt.', '“L”: UCDP figures linked by country (no shared identifier with Wikidata); several entries of one country share the same figures. Wikidata also lists single incidents as conflicts.')}
      </p>
    </div>
  );
}
