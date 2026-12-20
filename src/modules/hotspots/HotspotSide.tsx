/**
 * Seitenleiste der Ansicht HOTSPOTS (Anforderung 25): Regionen mit ungewöhnlich hoher Nachrichtenaktivität im Zeitraum der
 * Kartenleiste. Medienaufmerksamkeit (Berichterstattung) und Gefahrenlage (amtliche Warnungen) stehen immer getrennt;
 * die Faktoren sind mit Rohwert, Gewicht und Beitrag erklärt. Die Baseline ist erst nach sieben Tagen eigener Historie belastbar.
 */
import './hotspots.css';
import { useEffect, useMemo, type ReactNode } from 'react';
import { Bot, Crosshair, ExternalLink, Flame, Newspaper, RefreshCw, ShieldAlert } from 'lucide-react';
import { aiPresent } from './ai';
import { openExternal } from '@/core/actions';
import { fmtAgo, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { useLayer } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { useSetting } from '@/core/settings';
import { openWindow, useMap } from '@/core/store';
import {
  Badge, Button, Checkbox, cx, EmptyState, ErrorState, Icon, IconButton, LoadingState, ProvenanceMark, Segmented, Split, Switch, Tooltip, useNow, VirtualList,
} from '@/ui';
import { ATTENTION_LABEL, HAZARD_LABEL, type Hotspot, type HotspotResult } from './logic';
import { askAboutHotspot, enterHotspotView, HEAT_LAYER, recompute, REGION_LAYER, setMapLayer, showHotspot, useHotspotUi } from './state';

type T = ReturnType<typeof useT>;
const fmtRaw = (v: number | null) => (v == null ? '–' : fmtNum(v, Number.isInteger(v) ? 0 : 2));

/** Zwei getrennte Balken: Medien und Gefahr, nie zu einem Wert verrechnet */
function Meters({ h, t }: { h: Hotspot; t: T }) {
  return (
    <div className="hs-meters">
      <div className={cx('hs-meter is-media', `is-${h.attention.level}`)}>
        <span className="hs-meter-label">{t('Medien', 'Media')}</span>
        <span className="hs-meter-track" aria-hidden><i style={{ width: `${Math.max(2, h.attention.score)}%` }} /></span>
        <span className="hs-meter-val ui-mono">{Math.round(h.attention.score)}</span>
      </div>
      <div className={cx('hs-meter is-hazard', `is-${h.hazard.level}`)}>
        <span className="hs-meter-label">{t('Gefahr', 'Hazard')}</span>
        <span className="hs-meter-track" aria-hidden><i style={{ width: `${h.hazard.score ? Math.max(2, h.hazard.score) : 0}%` }} /></span>
        <span className="hs-meter-val ui-mono">{h.hazard.score ? Math.round(h.hazard.score) : '–'}</span>
      </div>
    </div>
  );
}

function HotspotRow({ h, selected, t }: { h: Hotspot; selected: boolean; t: T }) {
  const unusual = h.attention.unusual;
  return (
    <div className={cx('hs-row', selected && 'is-selected')}>
      <div className="hs-row-head">
        <span className="hs-row-name">{h.label}</span>
        <span className="hs-kind ui-mono">{h.kind === 'country' ? t('Land', 'country') : t('Gebiet', 'area')}</span>
      </div>
      <Meters h={h} t={t} />
      <div className="hs-row-meta">
        <span>{t(`${h.counts.stories} Meldungen · ${h.counts.independentSources} unabh. Quellen`, `${h.counts.stories} reports · ${h.counts.independentSources} indep. sources`)}</span>
        {unusual === true && <Badge tone="warn">{t('ungewöhnlich', 'unusual')}</Badge>}
        {unusual === null && <span className="hs-unrated">{t('Vergleich offen', 'not comparable')}</span>}
        {h.hazard.items.length > 0 && <span className="hs-warncount"><Icon icon={ShieldAlert} size="sm" />{h.hazard.items.length}</span>}
      </div>
    </div>
  );
}

function Factors({ h, r, t }: { h: Hotspot; r: HotspotResult; t: T }) {
  return (
    <table className="hs-factors">
      <thead>
        <tr><th>{t('Faktor', 'Factor')}</th><th className="is-num">{t('Rohwert', 'Raw')}</th><th className="is-num">{t('Gewicht', 'Weight')}</th><th className="is-num">{t('Beitrag', 'Contribution')}</th></tr>
      </thead>
      <tbody>
        {h.attention.factors.map((f) => (
          <tr key={f.id} className={f.value == null ? 'is-unrated' : undefined}>
            <td>
              <span className="hs-factor-name">{t.bi(f.label)}</span>
              <span className="hs-factor-note">{f.note}</span>
            </td>
            <td className="is-num ui-mono">{fmtRaw(f.raw)}</td>
            <td className="is-num ui-mono">{fmtNum((r.weights[f.id] ?? f.weight) * 100)} %</td>
            <td className="is-num ui-mono">{f.value == null ? t('offen', 'n/a') : fmtNum(f.contribution, 1)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot><tr><td>{t('Medienaufmerksamkeit', 'Media attention')}</td><td /><td /><td className="is-num ui-mono">{fmtNum(h.attention.score, 1)}</td></tr></tfoot>
    </table>
  );
}

function Section({ title, icon, children, tone }: { title: string; icon: typeof Flame; children: ReactNode; tone?: string }) {
  return (
    <section className={cx('hs-card', tone)}>
      <header className="hs-card-head"><Icon icon={icon} size="sm" /><span className="ui-caps">{title}</span></header>
      {children}
    </section>
  );
}

function Detail({ h, r }: { h: Hotspot; r: HotspotResult }) {
  const t = useT();
  const now = useNow(60_000);
  const unusual = h.attention.unusual;
  return (
    <article className="hs-detail" aria-label={h.label}>
      <header className="hs-detail-head">
        <div>
          <span className="ui-caps ui-dim">{h.kind === 'country' ? t('Land', 'Country') : t('Gebiet 0,5° (etwa ein Landkreis)', 'Area 0.5° (about a district)')}{h.country ? ` · ${h.country}` : ''}</span>
          <h3>{h.label}</h3>
        </div>
        <span className="ui-spacer" />
        <IconButton icon={Crosshair} label={t('Auf der Karte zeigen', 'Show on the map')} onClick={() => showHotspot(h)} />
        {aiPresent() && <IconButton icon={Bot} label={t('GOTHAM AI: Hervorhebung erklären lassen (Senden erst nach Bestätigung)', 'GOTHAM AI: explain the highlight (sent only after confirmation)')} onClick={() => askAboutHotspot(h, r)} />}
      </header>

      <div className="hs-split">
        <Section title={t('Medienaufmerksamkeit', 'Media attention')} icon={Newspaper} tone="is-media">
          <p className="hs-score"><b className="ui-mono">{Math.round(h.attention.score)}</b>/100 · {t.bi(ATTENTION_LABEL[h.attention.level])}</p>
          <p className="hs-sub">
            {unusual === true ? t('ungewöhnlich hoch gegenüber der eigenen Baseline', 'unusually high against the own baseline')
              : unusual === false ? t('im üblichen Rahmen der Baseline', 'within the usual baseline range')
              : t('ungewöhnlich? nicht beurteilbar, Baseline noch nicht belastbar', 'unusual? not assessable, baseline not reliable yet')}
          </p>
          <p className="hs-caveat">{t('Misst Berichterstattung in den gespeicherten Feeds, nicht die tatsächliche Lage.', 'Measures coverage in the stored feeds, not the actual situation.')}</p>
        </Section>
        <Section title={t('Gefahrenlage', 'Hazard level')} icon={ShieldAlert} tone="is-hazard">
          <p className="hs-score"><b className="ui-mono">{h.hazard.score ? Math.round(h.hazard.score) : '–'}</b>{h.hazard.score ? '/100' : ''} · {t.bi(HAZARD_LABEL[h.hazard.level])}</p>
          <p className="hs-caveat">{t('Nur amtliche Warnungen (DWD, NINA, GDACS, USGS, NOAA); Einstufung der Behörde, keine eigene Bewertung.', 'Official warnings only (DWD, NINA, GDACS, USGS, NOAA); rating by the authority, no own assessment.')}</p>
        </Section>
      </div>

      <section className="hs-block">
        <span className="ui-caps">{t('Faktoren der Medienaufmerksamkeit', 'Factors of media attention')}</span>
        <Factors h={h} r={r} t={t} />
        {!h.attention.complete && <p className="hs-caveat is-warn">{t('Der Faktor „Veränderung zur Baseline“ ist nicht bewertet und zählt mit 0, bis sieben Tage eigene Historie vorliegen.', 'The factor “change vs. baseline” is not rated and counts as 0 until seven days of own history exist.')}</p>}
      </section>

      {h.hazard.items.length > 0 && (
        <section className="hs-block">
          <span className="ui-caps">{t('Amtliche Warnungen', 'Official warnings')}</span>
          <ul className="hs-list">
            {h.hazard.items.map((w) => (
              <li key={w.id}>
                <span className={cx('hs-sev', `is-${Math.min(4, w.severity)}`)}>{w.severity}</span>
                <span className="hs-list-main">
                  <span className="hs-list-title">{w.title}</span>
                  <span className="hs-list-meta">{w.source} · {w.basis === 'official' ? t('amtlich', 'official') : t('Forschungsdaten, zeitversetzt', 'research data, delayed')}{w.at ? ` · ${fmtDateTime(w.at)}` : ''}</span>
                </span>
                {w.url && <IconButton size="sm" icon={ExternalLink} label={t('Original öffnen', 'Open original')} onClick={() => void openExternal(w.url!)} />}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="hs-block">
        <span className="ui-caps">{t('Begründung', 'Reasoning')}</span>
        <ul className="hs-lines">{h.explanation.map((l, i) => <li key={i}>{l}</li>)}</ul>
      </section>

      <section className="hs-block">
        <span className="ui-caps">{t(`Beitragende Meldungen (${h.stories.length})`, `Contributing reports (${h.stories.length})`)}</span>
        {h.stories.length ? (
          <ul className="hs-list">
            {h.stories.map((s) => (
              <li key={s.clusterId}>
                <span className="hs-list-main">
                  <span className="hs-list-title">{s.title}</span>
                  <span className="hs-list-meta">
                    {s.publisher} · {s.publishedAt ? fmtAgo(Math.min(s.publishedAt, now), now) : t('Datum unbekannt', 'date unknown')} · {t(`${s.independent} unabh. Quelle(n)`, `${s.independent} indep. source(s)`)}
                    {' · '}{s.precision === 'city' ? (s.place ?? t('Ort', 'place')) : t('nur Land', 'country only')}
                  </span>
                </span>
                {registry.windows.has('article')
                  ? <IconButton size="sm" icon={Newspaper} label={t('Meldung öffnen', 'Open report')} onClick={() => openWindow('article', { id: s.clusterId }, { id: 'news-article' })} />
                  : <IconButton size="sm" icon={ExternalLink} label={t('Original öffnen', 'Open original')} onClick={() => void openExternal(s.url)} />}
              </li>
            ))}
          </ul>
        ) : <p className="hs-caveat">{t('Nur amtliche Warnungen, keine Meldungen.', 'Official warnings only, no reports.')}</p>}
      </section>
      <p className="hs-caveat"><ProvenanceMark kind="derived" /> {t('Berechnet aus lokal gespeicherten Meldungen und Warnungen; keine eigenen Abrufe.', 'Computed from locally stored reports and warnings; no own requests.')}</p>
    </article>
  );
}

function Baseline({ r, t }: { r: HotspotResult; t: T }) {
  if (r.baseline.status === 'ok') return <p className="hs-baseline is-ok">{r.baseline.note}</p>;
  return (
    <Tooltip content={r.baseline.note}>
      <div className="hs-baseline" role="status" tabIndex={0}>
        <span>
          <strong>{t('Basislinie noch nicht belastbar:', 'Baseline not reliable yet:')}</strong>{' '}
          {t(
            `erst ab 7 Tagen eigener Historie (bisher ${fmtNum(r.baseline.days, 1)} Tage, gespeichert seit ${r.baseline.storedSince ? fmtDateTime(r.baseline.storedSince) : '–'}). Bis dahin wird nichts als ungewöhnlich bewertet.`,
            `only from 7 days of own history (so far ${fmtNum(r.baseline.days, 1)} days, stored since ${r.baseline.storedSince ? fmtDateTime(r.baseline.storedSince) : '–'}). Until then nothing is rated unusual.`,
          )}
        </span>
      </div>
    </Tooltip>
  );
}

export default function HotspotSide() {
  const t = useT();
  const { status, result: r, error, selected, sort, unusualOnly, range } = useHotspotUi();
  const preset = useMap((s) => s.preset);
  const customFrom = useMap((s) => s.customFrom);
  const customTo = useMap((s) => s.customTo);
  const playhead = useMap((s) => s.playhead);
  const active = useSetting('map.activeLayers');
  const regionLayer = useLayer(REGION_LAYER);

  useEffect(() => enterHotspotView(), []);
  useEffect(() => { void recompute(); }, [preset, customFrom, customTo, playhead]);

  const list = useMemo(() => {
    const items = (r?.hotspots ?? []).filter((h) => !unusualOnly || h.attention.unusual === true);
    return sort === 'hazard' ? [...items].sort((a, b) => b.hazard.score - a.hazard.score || b.attention.score - a.attention.score) : items;
  }, [r, sort, unusualOnly]);
  const current = r?.hotspots.find((h) => h.id === selected) ?? null;

  let body: ReactNode;
  if (status === 'error' && !r) body = <ErrorState title={t('Berechnung fehlgeschlagen', 'Computation failed')} detail={error} onRetry={() => void recompute()} />;
  else if (!r) body = <LoadingState title={t('Hotspots werden berechnet', 'Computing hotspots')} detail={t('aus gespeicherten Meldungen und Warnungen', 'from stored reports and warnings')} />;
  else if (!r.hotspots.length) {
    body = <EmptyState title={t('Keine Region hervorgehoben', 'No region highlighted')} detail={t(`Im Zeitraum erfüllt keine Region die Mindestbedingung (2 Meldungen aus 2 unabhängigen Quellen oder eine amtliche Warnung ab Stufe 2). Ausgewertet: ${fmtNum(r.totals.considered)} Meldungen.`, `No region meets the minimum (2 reports from 2 independent sources or an official warning of level 2+). Evaluated: ${fmtNum(r.totals.considered)} reports.`)} />;
  } else {
    body = (
      <Split
        direction="column"
        items={[
          {
            id: 'list', min: 140, share: 0.42, node: list.length
              ? <VirtualList className="hs-rows" items={list} getId={(h) => h.id} estimate={78} label={t('Hotspots', 'Hotspots')} onOpen={(h) => showHotspot(h)} renderItem={(h) => <HotspotRow h={h} selected={h.id === selected} t={t} />} />
              : <EmptyState compact title={t('Keine als ungewöhnlich bewertete Region', 'No region rated unusual')} detail={r.baseline.status !== 'ok' ? t('Ohne belastbare Basislinie wird nichts als ungewöhnlich bewertet.', 'Without a reliable baseline nothing is rated unusual.') : undefined} />,
          },
          { id: 'detail', min: 180, share: 0.58, node: <div className="hs-detail-wrap">{current ? <Detail h={current} r={r} /> : <EmptyState compact title={t('Region wählen', 'Choose a region')} detail={t('Die Erklärung zeigt Faktoren, Warnungen und die Meldungen, die zur Hervorhebung geführt haben.', 'The explanation shows factors, warnings and the reports that led to the highlight.')} />}</div> },
        ]}
      />
    );
  }

  return (
    <div className="hs-side">
      <header className="hs-head">
        <Icon icon={Flame} />
        <span className="hs-title">HOTSPOTS</span>
        {range && <span className="hs-range ui-mono">{fmtDateTime(Math.max(range.from, r?.range.from ?? range.from))} – {fmtDateTime(range.to)}</span>}
        <span className="ui-spacer" />
        <IconButton icon={RefreshCw} label={t('Neu berechnen', 'Recompute')} loading={status === 'loading'} onClick={() => void recompute()} />
      </header>
      <div className="hs-tools">
        <Switch checked={active.includes(REGION_LAYER)} onChange={(on) => setMapLayer(REGION_LAYER, on)} label={t('Regionen auf der Karte', 'Regions on map')} />
        <Switch checked={active.includes(HEAT_LAYER)} onChange={(on) => setMapLayer(HEAT_LAYER, on)} label={t('Heatmap', 'Heatmap')} />
        {regionLayer.status === 'error' && <Tooltip content={regionLayer.error?.message}><span><Badge tone="critical">{t('Ebene: Fehler', 'Layer: error')}</Badge></span></Tooltip>}
      </div>
      {r && <Baseline r={r} t={t} />}
      {r && (
        <div className="hs-filter">
          <Segmented size="sm" label={t('Sortierung', 'Sort')} value={sort} onChange={(v) => useHotspotUi.setState({ sort: v })} options={[{ value: 'attention', label: t('Medien', 'Media') }, { value: 'hazard', label: t('Gefahr', 'Hazard') }]} />
          <Checkbox checked={unusualOnly} onChange={(v) => useHotspotUi.setState({ unusualOnly: v })} label={t('nur ungewöhnliche', 'unusual only')} />
          <span className="ui-spacer" />
          <Tooltip content={t(`${fmtNum(r.totals.considered)} von ${fmtNum(r.totals.articles)} Meldungen ausgewertet; ${fmtNum(r.totals.unlocated)} ohne erkennbaren Ort, ${fmtNum(r.totals.notices)} automatische Hinweise (keine Medien), ${fmtNum(r.totals.warnings)} amtliche Warnungen.`, `${fmtNum(r.totals.considered)} of ${fmtNum(r.totals.articles)} reports evaluated; ${fmtNum(r.totals.unlocated)} without a recognisable place, ${fmtNum(r.totals.notices)} automatic notices (not media), ${fmtNum(r.totals.warnings)} official warnings.`)}>
            <span className="hs-totals ui-mono" tabIndex={0}>{t(`${r.hotspots.length} Regionen · ${fmtNum(r.totals.considered)} Meldungen`, `${r.hotspots.length} regions · ${fmtNum(r.totals.considered)} reports`)}</span>
          </Tooltip>
        </div>
      )}
      {r?.rangeClamped && <p className="hs-note">{t('Zeitraum auf 30 Tage gekürzt.', 'Period clipped to 30 days.')}</p>}
      {r?.truncated && <p className="hs-note">{t('Lesemenge am Limit: ältere Meldungen des Zeitraums fehlen.', 'Read limit reached: older reports of the period are missing.')}</p>}
      {status === 'error' && r && <p className="hs-note is-error">{t('Neuberechnung fehlgeschlagen:', 'Recomputation failed:')} {error}</p>}
      <div className="hs-body">{body}</div>
      <footer className="hs-foot">
        <span>{t('Medien = Berichterstattung · Gefahr = amtliche Warnungen · beides getrennt', 'Media = coverage · Hazard = official warnings · kept separate')}</span>
        {r && <span className="ui-mono">{t('berechnet', 'computed')} {fmtDateTime(r.generatedAt)}</span>}
      </footer>
      {/* Beide Ebenen aus: Weg zurück zur Darstellung auf der Karte */}
      {!active.includes(REGION_LAYER) && !active.includes(HEAT_LAYER) && r && r.hotspots.length > 0 && (
        <div className="hs-off"><Button size="sm" onClick={() => setMapLayer(REGION_LAYER, true)}>{t('Regionen auf der Karte zeigen', 'Show regions on the map')}</Button></div>
      )}
    </div>
  );
}
