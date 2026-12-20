/**
 * Panel `aviation-stats`: aggregierte Luftverkehrsstatistik des Kartenausschnitts (Anzahl nach Klasse, Höhenverteilung,
 * häufigste Fluggesellschaften und Muster) und das Tagesbudget. Rechnet nur aus dem vorhandenen Bestand, ruft nichts ab.
 */
import './aviation.css';
import { useMemo } from 'react';
import { Plane, Siren } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { openView } from '@/core/store';
import { HeaderSlot, usePanelFrame } from '@/shell/slots';
import { Button, cx, EmptyState, Icon } from '@/ui';
import { BudgetBar } from './Budget';
import { durationText, utcClock } from './inspector';
import {
  altitudeText, aviationStats, CLASS_LABEL, GROUP_LABEL, MODES, PROVIDER_NAME, SPECIAL_SQUAWKS, speedText, useAircraft, useBudget,
  type Aircraft, type AircraftClass, type AircraftGroup, type AircraftView,
} from './logic';
import { displayName, openAircraft } from './state';

interface BarRow { key: string; label: string; count: number; title?: string }

function Bars({ title, rows, total, empty }: { title: string; rows: BarRow[]; total: number; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <section className="av-bars">
      <h3>{title}</h3>
      {rows.length === 0 ? <p className="av-bars-empty">{empty}</p> : (
        <ul>
          {rows.map((r) => (
            <li key={r.key} title={r.title ?? r.label} className={cx(!r.count && 'is-zero')}>
              <span className="av-bars-label">{r.label}</span>
              <span className="av-bars-track"><i style={{ width: `${(r.count / max) * 100}%` }} /></span>
              <b>{fmtNum(r.count)}</b>
              <em>{total ? `${Math.round((r.count / total) * 100)} %` : ''}</em>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function reason(view: AircraftView, t: ReturnType<typeof useT>): string {
  if (view.note) return t.bi(view.note);
  return view.status === 'loading' ? t('Erster Abruf läuft.', 'First request running.') : t('Keine Flugzeuge im Kartenausschnitt.', 'No aircraft in the map view.');
}

const CLASS_ORDER: AircraftClass[] = ['narrow', 'wide', 'cargo', 'turboprop', 'prop', 'helicopter', 'glider', 'drone', 'military', 'unknown'];
const GROUP_ORDER: AircraftGroup[] = ['passenger', 'cargo', 'ga', 'helicopter', 'drone', 'military', 'other'];

/** Inhalt ohne Rahmen: im Dashboard-Panel und als Reiter der Ansicht AIR TRAFFIC */
export function StatsBody({ inPanel }: { inPanel?: boolean }) {
  const t = useT();
  const units = useSetting('map.units');
  const view = useAircraft({ inView: true, includeGround: true });
  const budget = useBudget();
  const stats = useMemo(() => aviationStats(view.aircraft, view.counts, 8), [view.aircraft, view.counts]);
  const en = t.locale !== 'de-DE';
  const mode = MODES.find((m) => m.id === budget.mode);

  const head = (
    <div className="av-stat-budget">
      <span className="av-stat-mode" data-av="stat-mode"><i>{t('Modus', 'Mode')}</i><b>{mode?.label ?? budget.mode}</b> · {durationText(budget.intervalSec, en)}{budget.runtimeLeftSec != null && <> · {t('reicht noch', 'lasts')} <b>{durationText(budget.runtimeLeftSec, en)}</b></>}</span>
      <BudgetBar budget={budget} compact />
    </div>
  );

  if (!stats.total) {
    return (
      <div className="av-stats" data-av="stats" data-status={view.status}>
        {head}
        <EmptyState
          compact={inPanel} icon={Plane}
          title={view.status === 'too-large' ? t('Ausschnitt zu groß (über 250 NM)', 'View too large (over 250 NM)') : view.status === 'off' ? t('Flugradar ist aus', 'Flight radar is off') : view.status === 'error' ? t('Abruf fehlgeschlagen', 'Request failed') : view.status === 'quota' ? t('Tageskontingent verbraucht', 'Daily quota used up') : t('Keine Statistik', 'No statistics')}
          detail={reason(view, t)}
          actions={inPanel ? <Button size="sm" icon={Plane} onClick={() => openView('aviation')}>{t('Flugradar öffnen', 'Open flight radar')}</Button> : undefined}
        />
      </div>
    );
  }

  const kpis: [string, string, string?][] = [
    [t('Im Ausschnitt', 'In view'), fmtNum(stats.total)],
    [t('In der Luft', 'Airborne'), fmtNum(stats.airborne)],
    [t('Am Boden', 'On ground'), fmtNum(stats.ground)],
    [t('Steigend', 'Climbing'), fmtNum(stats.climbing), t('Steigrate ab 300 ft/min', 'climb rate from 300 ft/min')],
    [t('Sinkend', 'Descending'), fmtNum(stats.descending), t('Sinkrate ab 300 ft/min', 'descent rate from 300 ft/min')],
    [t('Horizontal', 'Level'), fmtNum(stats.level)],
    [t('Ø Höhe', 'Avg alt.'), altitudeText(stats.avgAltFt == null ? null : Math.round(stats.avgAltFt), units)],
    [t('Ø GS', 'Avg GS'), speedText(stats.avgGsKt == null ? null : Math.round(stats.avgGsKt), units)],
  ];

  return (
    <div className="av-stats" data-av="stats" data-status={view.status}>
      {head}
      <dl className="av-kpis">
        {kpis.map(([label, value, title]) => <div key={label} title={title}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      {stats.emergencies.length > 0 && (
        <div className="av-emergencies" role="alert">
          <Icon icon={Siren} size="sm" />
          <span>{t('Notfallcodes:', 'Emergency codes:')}</span>
          {stats.emergencies.map((a: Aircraft) => (
            <button key={a.id} type="button" className="av-call is-emergency" onClick={() => openAircraft(a)}>
              {displayName(a)} {a.squawk && a.squawk in SPECIAL_SQUAWKS ? `${a.squawk} ${t.bi(SPECIAL_SQUAWKS[a.squawk])}` : a.emergency}
            </button>
          ))}
        </div>
      )}
      <div className="av-stat-cols">
        <Bars
          title={t('Nach Klasse', 'By class')} total={stats.total} empty="–"
          rows={CLASS_ORDER.filter((k) => stats.byKind[k] > 0).map((k) => ({ key: k, label: t.bi(CLASS_LABEL[k]), count: stats.byKind[k] }))}
        />
        <Bars
          title={t('Höhenverteilung (Druckhöhe, in der Luft)', 'Altitude distribution (pressure altitude, airborne)')} total={stats.airborne} empty="–"
          rows={[...stats.altitudeBands].reverse().map((b) => ({ key: String(b.from), label: b.label, count: b.count }))}
        />
        <Bars
          title={t('Häufigste Fluggesellschaften', 'Most frequent airlines')} total={stats.total} empty={t('Kein Rufzeichen eines Betreibers im Ausschnitt', 'No operator call sign in view')}
          rows={stats.topAirlines.map((a) => ({ key: a.icao, label: a.name ?? a.icao, count: a.count, title: a.name ? `${a.name} (${a.icao})` : t(`ICAO-Kennung ${a.icao}, Name nicht in der eingebauten Liste`, `ICAO code ${a.icao}, name not in the built-in list`) }))}
        />
        <Bars
          title={t('Nach Verkehrsart', 'By traffic type')} total={stats.total} empty="–"
          rows={GROUP_ORDER.filter((g) => stats.byGroup[g] > 0).map((g) => ({ key: g, label: t.bi(GROUP_LABEL[g]), count: stats.byGroup[g] }))}
        />
        <Bars
          title={t('Häufigste Muster', 'Most frequent types')} total={stats.total} empty={t('Kein Muster gemeldet', 'No type reported')}
          rows={stats.topTypes.map((x) => ({ key: x.code, label: x.code, count: x.count }))}
        />
      </div>
      <p className="av-stat-note">
        {t('Nur der eigene Bestand im sichtbaren Ausschnitt, keine Hochrechnung.', 'Own data in the visible view only, no extrapolation.')}
        {stats.estimated > 0 && ` ${t(`${fmtNum(stats.estimated)} Positionen sind fortgeschrieben (geschätzt).`, `${fmtNum(stats.estimated)} positions are carried forward (estimated).`)}`}
        {stats.filtered && stats.filtered.military > 0 && ` ${stats.filtered.military === 1
          ? t('1 als militärisch gekennzeichnetes Ziel der letzten Antwort: in der Ebene Militärluftfahrt, nicht in dieser Statistik.', '1 target flagged as military in the last response: in the Military aviation layer, not in these statistics.')
          : t(`${fmtNum(stats.filtered.military)} als militärisch gekennzeichnete Ziele der letzten Antwort: in der Ebene Militärluftfahrt, nicht in dieser Statistik.`, `${fmtNum(stats.filtered.military)} targets flagged as military in the last response: in the Military aviation layer, not in these statistics.`)}`}
      </p>
    </div>
  );
}

export default function StatsPanel() {
  const t = useT();
  const view = useAircraft({ inView: true, includeGround: true });
  usePanelFrame({ count: view.status === 'ok' ? view.aircraft.length : undefined, live: view.status === 'ok' && !view.stale });
  return (
    <>
      <HeaderSlot place="meta">
        <span data-av="stat-source">{PROVIDER_NAME[view.provider]}{view.fetchedAt ? ` · ${t('Abruf', 'fetched')} ${utcClock(view.fetchedAt)}` : ` · ${t('noch kein Abruf', 'no request yet')}`}</span>
      </HeaderSlot>
      <HeaderSlot>
        <Button size="sm" variant="ghost" icon={Plane} onClick={() => openView('aviation')} tooltip={t('Ansicht AIR TRAFFIC öffnen', 'Open the AIR TRAFFIC view')}>{t('Radar', 'Radar')}</Button>
      </HeaderSlot>
      <div className="av-stats-panel"><StatsBody inPanel /></div>
    </>
  );
}
