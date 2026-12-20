/**
 * TIMELINE (Anforderung 26): Spuren nach Kategorie, Ereignishistogramm, Wiedergabe mit dem Zeitpunkt der Karte (ein gemeinsamer
 * Playhead in `useMap`), Einträge ohne Ereignis- oder Veröffentlichungszeit in eigener Liste. Ereignis-, Veröffentlichungs- und
 * Abrufzeit stehen getrennt; die Lage auf der Achse nennt, welche Zeit sie ist. Historische Ansicht dauerhaft gekennzeichnet.
 */
import './timeline.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { Clock, ExternalLink, FolderPlus, History, MapPin, Newspaper, Pause, Play, RefreshCw, RotateCcw, SkipBack, SkipForward, TriangleAlert, X } from 'lucide-react';
import { addToCase, openExternal, showOnMap } from '@/core/actions';
import { bus } from '@/core/bus';
import { fmtDate, fmtDateTime, fmtNum, fmtTime } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { onAction } from '@/core/shortcuts';
import { openView, openWindow, timeWindow, useMap, useSelection, type TimePreset } from '@/core/store';
import type { GeoItem } from '@/core/types';
import { Badge, Button, cx, EmptyState, ErrorState, Icon, IconButton, LoadingState, MultiSelect, Segmented, Select, SourceStamp, StatusDot, Switch, Tabs, Tooltip, VirtualList } from '@/ui';
import { categoryLabel } from '@/modules/news/logic';
import { axisRange, buildTimeline, earliestStored, SPEEDS, usePlayback, type Lane, type Mark, type Speed, type Timeline, type TimelineEntry, type TimeRange } from './logic';

const HOUR = 3_600_000;
const PRESETS: TimePreset[] = ['1h', '6h', '12h', '24h', '48h', '7d', '30d', 'all', 'custom'];

/** Bus `timeline:open`: hervorzuhebende Einträge. Außerhalb der Komponente, damit ein Neuaufbau der Ansicht sie nicht verliert. */
interface Focus { ids: Set<string>; title: string | null }
const useFocus = create<{ focus: Focus }>(() => ({ focus: { ids: new Set(), title: null } }));
const setFocus = (focus: Focus) => useFocus.setState({ focus });

const pad = (n: number) => String(n).padStart(2, '0');
const toLocal = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fromLocal = (v: string) => { const t = v ? new Date(v).getTime() : NaN; return Number.isFinite(t) ? t : null; };

function laneName(l: Pick<Lane, 'kind' | 'key'>): string {
  if (l.kind === 'layer') { const def = registry.layers.get(l.key); return def ? tr(def.de, def.en) : l.key; }
  if (l.kind === 'news') return `${tr('Nachrichten', 'News')} · ${categoryLabel(l.key)}`;
  const kinds: Record<string, string> = { relationship: tr('Beziehungen', 'Relationships'), claim: tr('Aussagen', 'Claims'), event: tr('Ereignisse', 'Events'), article: tr('Meldungen', 'Reports'), entity: tr('Objekte', 'Objects'), document: tr('Dokumente', 'Documents') };
  return `${tr('Fall', 'Case')} · ${kinds[l.key] ?? l.key}`;
}
const laneOf = (e: TimelineEntry) => { const i = e.lane.indexOf(':'); return { kind: e.lane.slice(0, i) as Lane['kind'], key: e.lane.slice(i + 1) }; };
const sourceName = (e: TimelineEntry) => {
  const id = e.row.source_id as string | undefined;
  return (id && registry.sources.get(id)?.name) || e.row.publisher || e.row.props_json?.$?.sourceName || id || (e.kind === 'claim' || e.kind === 'relationship' ? tr('eigene Akte', 'own file') : tr('unbekannte Quelle', 'unknown source'));
};
const sevTone = (s: number) => `var(--sev-${Math.max(0, Math.min(4, Math.round(s)))})`;

/* ── Achse ────────────────────────────────────────────────────────────── */
function ticks(r: TimeRange, width: number): { t: number; label: string }[] {
  const span = r.to - r.from;
  const steps = [5 * 60_000, 15 * 60_000, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, 24 * HOUR, 2 * 24 * HOUR, 7 * 24 * HOUR, 30 * 24 * HOUR, 90 * 24 * HOUR, 365 * 24 * HOUR];
  const want = Math.max(2, Math.floor(width / 110));
  const step = steps.find((s) => span / s <= want) ?? steps.at(-1)!;
  const out: { t: number; label: string }[] = [];
  const offset = new Date(r.from).getTimezoneOffset() * 60_000;
  let t = Math.ceil((r.from - offset) / step) * step + offset;
  for (; t < r.to && out.length < 60; t += step) out.push({ t, label: step >= 24 * HOUR ? fmtDate(t) : span > 24 * HOUR ? `${fmtDate(t).slice(0, 6)} ${fmtTime(t)}` : fmtTime(t) });
  return out;
}

/* ── Einträge ─────────────────────────────────────────────────────────── */
function EntryCard({ e, focus }: { e: TimelineEntry; focus: boolean }) {
  const t = useT();
  const lane = laneOf(e);
  const located = e.lat != null && e.lon != null;
  const geo = (): GeoItem => ({ id: e.id, layerId: e.row.layer_id ?? 'timeline', lat: e.lat!, lon: e.lon!, title: e.title, fetchedAt: e.fetchedAt ?? Date.now(), eventTime: e.eventTime ?? undefined, publishedAt: e.publishedAt ?? undefined, sourceId: e.row.source_id ?? 'timeline', sourceName: sourceName(e), url: e.url ?? undefined, severity: e.severity as GeoItem['severity'] });
  return (
    <article className={cx('tl-entry', focus && 'is-focus')} style={{ '--sev': sevTone(e.severity) } as React.CSSProperties}>
      <div className="tl-entry-head">
        <span className="tl-entry-lane ui-caps">{laneName(lane)}</span>
        {e.inCase && <Badge tone="info">{t('im Fall', 'in case')}</Badge>}
        {e.basis === 'published' && <Tooltip content={t('Keine Ereigniszeit bekannt; die Lage auf der Achse ist die Veröffentlichung.', 'No event time known; the position on the axis is the publication.')}><span tabIndex={0}><Badge tone="warn">{t('Achse: Veröffentlichung', 'axis: publication')}</Badge></span></Tooltip>}
      </div>
      <strong className="tl-entry-title ui-selectable">{e.title}</strong>
      {e.until != null && <span className="ui-mono ui-dim">{t('gültig bis', 'valid until')} {fmtDateTime(e.until)}</span>}
      <SourceStamp variant="full" source={sourceName(e)} onOpen={e.url ? () => void openExternal(e.url!) : undefined} eventTime={e.eventTime} publishedAt={e.publishedAt} fetchedAt={e.fetchedAt} />
      <div className="tl-entry-actions">
        {located && <Button size="sm" icon={MapPin} onClick={() => showOnMap([geo()], e.title)}>{t('Karte', 'Map')}</Button>}
        {e.kind === 'article' && registry.windows.has('article') && <Button size="sm" icon={Newspaper} onClick={() => openWindow('article', { id: e.refId }, { id: `article:${e.refId}` })}>{t('Meldung', 'Report')}</Button>}
        {e.url && <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => void openExternal(e.url!)}>{t('Original', 'Original')}</Button>}
        {(e.kind === 'event' || e.kind === 'article') && !e.inCase && <Button size="sm" variant="ghost" icon={FolderPlus} onClick={() => void addToCase({ kind: e.kind as 'event' | 'article', id: e.refId, label: e.title, data: e.kind === 'event' ? e.row : undefined })}>{t('In den Fall', 'Add to case')}</Button>}
      </div>
    </article>
  );
}

/* ── Ansicht ──────────────────────────────────────────────────────────── */
export default function TimelineView() {
  const t = useT();
  const time = useMap(useShallow((m) => ({ preset: m.preset, customFrom: m.customFrom, customTo: m.customTo, playhead: m.playhead })));
  const playing = usePlayback((p) => p.playing);
  const speed = usePlayback((p) => p.speed);
  const earliest = usePlayback((p) => p.earliest);
  const activeCase = useSelection((s) => s.activeCaseId);
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [axis, setAxis] = useState<TimeRange>(() => axisRange(useMap.getState(), Date.now(), usePlayback.getState().earliest));
  const [parts, setParts] = useState({ events: true, news: true, useCase: true });
  const [layers, setLayers] = useState<string[]>([]);
  const [data, setData] = useState<{ status: 'loading' | 'ok' | 'error'; tl?: Timeline; error?: string }>({ status: 'loading' });
  const [reload, setReload] = useState(0);
  const [picked, setPicked] = useState<{ lane: string; mark: Mark } | null>(null);
  const [tab, setTab] = useState<'picked' | 'undated'>('picked');
  const focus = useFocus((s) => s.focus);
  const [brush, setBrush] = useState<{ a: number; b: number } | null>(null);
  const live = time.playhead == null && time.preset !== 'custom';
  const win = timeWindow({ ...useMap.getState(), ...time });

  /* Bus und Kürzel */
  useEffect(() => bus.on('timeline:open', (p) => {
    openView('timeline');
    if (p.from != null && p.to != null && p.to > p.from) {
      usePlayback.getState().pause();
      useMap.getState().setTime({ preset: 'custom', customFrom: p.from, customTo: Math.min(p.to, Date.now()), playhead: null });
    }
    setFocus({ ids: new Set(p.ids ?? []), title: p.title ?? null });
  }), []);
  useEffect(() => onAction('selection.close', () => { if (!picked && !focus.ids.size) return false; setPicked(null); setFocus({ ids: new Set(), title: null }); return true; }), [picked, focus]);
  useEffect(() => () => usePlayback.getState().pause(), []);

  useEffect(() => {
    let off = false;
    void earliestStored().then((at) => { if (!off) usePlayback.getState().setEarliest(at); }).catch(() => undefined);
    return () => { off = true; };
  }, [reload]);
  useEffect(() => { setAxis(axisRange(useMap.getState(), Date.now(), earliest)); }, [time.preset, time.customFrom, time.customTo, earliest]);
  const moved = useRef<number | null>(null);
  useEffect(() => {
    const at = time.playhead;
    if (at == null || (at >= axis.from && at <= axis.to) || moved.current === at) return;
    moved.current = at;
    setAxis(axisRange(useMap.getState(), Date.now(), earliest));
  }, [time.playhead, axis, earliest]);
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => { if (!document.hidden) setAxis(axisRange(useMap.getState(), Date.now(), usePlayback.getState().earliest)); }, 60_000);
    return () => clearInterval(id);
  }, [live]);
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  /* Laden: Histogramm in Säulen von rund 6 px, Markierungen je Spur von rund 14 px */
  const buckets = Math.max(24, Math.min(400, Math.floor(width / 6 / 12) * 12));
  const marksPerLane = Math.max(20, Math.min(200, Math.floor(width / 14)));
  const caseId = parts.useCase ? activeCase : null;
  const layerKey = layers.join('|');
  useEffect(() => {
    if (!width) return;
    if (!parts.events && !parts.news && !caseId) { setData({ status: 'ok', tl: undefined }); return; }
    let off = false;
    setData((d) => ({ ...d, status: 'loading' }));
    const timer = setTimeout(() => {
      buildTimeline(axis, { include: { events: parts.events, news: parts.news }, layerIds: layerKey ? layerKey.split('|') : undefined, caseId: caseId ?? undefined, buckets, marksPerLane, limit: 5000 })
        .then((tl) => { if (!off) setData({ status: 'ok', tl }); })
        .catch((e) => { if (!off) setData({ status: 'error', error: e instanceof Error ? e.message : String(e) }); });
    }, 120);
    return () => { off = true; clearTimeout(timer); };
  }, [axis, parts.events, parts.news, caseId, layerKey, buckets, marksPerLane, width, reload]);
  // Neue gespeicherte Ereignisse und Meldungen: höchstens alle zehn Sekunden nachladen
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = bus.on('data:changed', ({ table }) => {
      if (!['events', 'news_articles', 'case_items', 'claims', 'relationships', '*'].includes(table)) return;
      timer ??= setTimeout(() => { timer = undefined; setReload((n) => n + 1); }, 10_000);
    });
    return () => { off(); clearTimeout(timer); };
  }, []);

  const tl = data.tl;
  const span = axis.to - axis.from;
  const at = time.playhead ?? (time.preset === 'custom' ? time.customTo : axis.to);
  const x = (v: number) => `${Math.max(0, Math.min(100, ((v - axis.from) / span) * 100))}%`;
  // Ganze Millisekunden: Der Kern nimmt Zeitangaben nur als ganze Zahlen an
  const timeAt = (clientX: number) => { const r = track.current!.getBoundingClientRect(); return Math.round(axis.from + Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * span); };
  const max = Math.max(1, ...(tl?.histogram ?? []).map((b) => b.total));
  const tickList = useMemo(() => ticks(axis, width), [axis, width]);
  const storedLayers = useMemo(() => [...registry.layers.values()].filter((l) => l.persist).map((l) => ({ value: l.id, label: tr(l.de, l.en) })), [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const focusHits = useMemo(() => (tl && focus.ids.size ? tl.entries.filter((e) => focus.ids.has(e.id) || focus.ids.has(e.refId)).length : 0), [tl, focus]);
  const speedLabel = (s: Speed) => (s < HOUR ? `${s / 60_000} min/s` : s < 24 * HOUR ? `${s / HOUR} h/s` : t('1 Tag/s', '1 day/s'));
  const presetLabel = (p: TimePreset) => (p === 'all' ? t('Alle', 'All') : p === 'custom' ? t('Eigener', 'Custom') : p);

  const setPreset = (p: TimePreset) => {
    usePlayback.getState().pause();
    if (p === 'custom') { const w = timeWindow(); useMap.getState().setTime({ preset: 'custom', customFrom: w.from > 0 ? w.from : w.to - 24 * HOUR, customTo: w.to, playhead: null }); }
    else useMap.getState().setTime({ preset: p, playhead: null });
  };
  /* Ziehen auf der Achse: kurzer Klick setzt den Zeitpunkt, Ziehen mit Umschalt wählt einen Zeitraum */
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !track.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (e.shiftKey) setBrush({ a: timeAt(e.clientX), b: timeAt(e.clientX) });
    else usePlayback.getState().seek(timeAt(e.clientX));
  };
  const onMove = (e: React.PointerEvent) => {
    if (!(e.buttons & 1) || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    if (brush) setBrush({ ...brush, b: timeAt(e.clientX) });
    else usePlayback.getState().seek(timeAt(e.clientX));
  };
  const onUp = () => {
    if (!brush) return;
    const from = Math.min(brush.a, brush.b), to = Math.max(brush.a, brush.b);
    setBrush(null);
    if (to - from > 60_000) { usePlayback.getState().pause(); useMap.getState().setTime({ preset: 'custom', customFrom: from, customTo: Math.min(to, Date.now()), playhead: null }); }
  };
  const onKey = (e: React.KeyboardEvent) => {
    const p = usePlayback.getState();
    if (e.key === 'ArrowLeft') p.step(-1);
    else if (e.key === 'ArrowRight') p.step(1);
    else if (e.key === 'Home') p.seek(axis.from);
    else if (e.key === 'End') p.goLive();
    else if (e.key === ' ') p.toggle();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const pickedEntries = picked?.mark.entries ?? [];
  const errors = tl ? Object.entries(tl.errors) : [];
  const loaded = tl ? Object.entries(tl.loadedFrom) : [];
  const totalCount = tl ? tl.histogram.reduce((n, b) => n + b.total, 0) : 0;

  return (
    <div className={cx('tl-view', !live && 'is-historic')}>
      {!live && (
        <div className="tl-historic" role="status">
          <Icon icon={History} />
          <strong>{t('Historische Ansicht', 'Historical view')}</strong>
          <span className="ui-mono">{time.playhead != null ? t(`Stand ${fmtDateTime(time.playhead)}`, `as of ${fmtDateTime(time.playhead)}`) : t(`Zeitraum ${fmtDateTime(win.from)} – ${fmtDateTime(win.to)}`, `period ${fmtDateTime(win.from)} – ${fmtDateTime(win.to)}`)}</span>
          <span className="tl-historic-note">{t('Nur gespeicherte Daten, keine Live-Abrufe. Gilt auch für die Karte.', 'Stored data only, no live requests. Applies to the map as well.')}</span>
          <span className="ui-spacer" />
          <Button size="sm" icon={RotateCcw} onClick={() => usePlayback.getState().goLive()}>{t('Zurück zu Jetzt', 'Back to now')}</Button>
        </div>
      )}
      <div className="tl-toolbar" role="toolbar" aria-label={t('Zeitleiste', 'Timeline')}>
        <span className="tl-title ui-caps">{focus.title ?? t('Zeitleiste', 'Timeline')}</span>
        {focus.ids.size > 0 && <Badge tone="info">{t(`${focusHits} von ${focus.ids.size} hervorgehoben`, `${focusHits} of ${focus.ids.size} highlighted`)}<button type="button" className="tl-clear" aria-label={t('Hervorhebung aufheben', 'Clear highlight')} onClick={() => setFocus({ ids: new Set(), title: null })}><X size={11} /></button></Badge>}
        <Segmented size="sm" label={t('Zeitraum', 'Time range')} value={time.preset} onChange={setPreset} options={PRESETS.map((p) => ({ value: p, label: presetLabel(p) }))} />
        {time.preset === 'custom' && (
          <span className="tl-range">
            <input type="datetime-local" className="ui-input is-mono" aria-label={t('Von', 'From')} value={toLocal(time.customFrom)} max={toLocal(Date.now())} onChange={(e) => { const v = fromLocal(e.target.value); if (v != null && v < time.customTo) useMap.getState().setTime({ customFrom: v }); }} />
            <span>–</span>
            <input type="datetime-local" className="ui-input is-mono" aria-label={t('Bis', 'To')} value={toLocal(time.customTo)} max={toLocal(Date.now())} onChange={(e) => { const v = fromLocal(e.target.value); if (v != null && v > time.customFrom) useMap.getState().setTime({ customTo: Math.min(v, Date.now()) }); }} />
          </span>
        )}
        <span className="tl-sep" aria-hidden />
        <Switch checked={parts.events} onChange={(v) => setParts((p) => ({ ...p, events: v }))} label={t('Ereignisse', 'Events')} />
        <Switch checked={parts.news} onChange={(v) => setParts((p) => ({ ...p, news: v }))} label={t('Nachrichten', 'News')} />
        {activeCase && <Switch checked={parts.useCase} onChange={(v) => setParts((p) => ({ ...p, useCase: v }))} label={t('Aktiver Fall', 'Active case')} />}
        <MultiSelect size="sm" className="tl-layers" label={t('Ebenen', 'Layers')} placeholder={t('Alle gespeicherten Ebenen', 'All stored layers')} options={storedLayers} value={layers} onChange={setLayers} />
        <span className="ui-spacer" />
        <IconButton size="sm" icon={RefreshCw} label={t('Neu laden', 'Reload')} onClick={() => setReload((n) => n + 1)} />
      </div>
      <div className="tl-player" role="group" aria-label={t('Wiedergabe', 'Playback')}>
        <IconButton size="sm" icon={SkipBack} label={t('Einen Schritt zurück', 'Step back')} onClick={() => usePlayback.getState().step(-1)} />
        <IconButton size="sm" variant="outline" icon={playing ? Pause : Play} active={playing} label={playing ? t('Pause', 'Pause') : t('Wiedergabe', 'Play')} onClick={() => usePlayback.getState().toggle()} />
        <IconButton size="sm" icon={SkipForward} label={t('Einen Schritt vor', 'Step forward')} onClick={() => usePlayback.getState().step(1)} />
        <Select size="sm" className="tl-speed" label={t('Wiedergabegeschwindigkeit', 'Playback speed')} value={String(speed)} options={SPEEDS.map((s) => ({ value: String(s), label: speedLabel(s) }))} onChange={(v) => usePlayback.getState().setSpeed(Number(v) as Speed)} />
        <input
          type="datetime-local" className="ui-input is-mono tl-date" aria-label={t('Zeitpunkt wählen (Ortszeit dieses Rechners)', 'Choose a point in time (local time of this computer)')}
          value={time.playhead != null ? toLocal(time.playhead) : ''} max={toLocal(Date.now())}
          onChange={(e) => { const v = fromLocal(e.target.value); if (v != null) usePlayback.getState().seek(v); }}
        />
        {live ? <StatusDot tone="live" label="LIVE" pulse /> : <Badge tone="warn" icon={Clock}>{time.playhead != null ? fmtDateTime(time.playhead) : t('fester Zeitraum', 'fixed range')}</Badge>}
        <Button size="sm" icon={RotateCcw} disabled={live} onClick={() => usePlayback.getState().goLive()} tooltip={live ? t('Zeigt bereits den aktuellen Stand', 'Already showing the current state') : t('Zurück zum aktuellen Stand', 'Back to the current state')}>{t('Jetzt', 'Now')}</Button>
        <span className="ui-spacer" />
        <span className="tl-hint ui-mono">{t('Klick setzt den Zeitpunkt · Umschalt+Ziehen wählt einen Zeitraum', 'Click sets the time · Shift+drag selects a range')}</span>
      </div>
      <div className="tl-main">
        <section className="tl-chart" aria-label={t('Spuren und Histogramm', 'Lanes and histogram')}>
          <div className="tl-grid">
            <div className="tl-gutter tl-hist-label">
              <span className="ui-caps">{t('Histogramm', 'Histogram')}</span>
              <span className="ui-mono ui-faint">{tl ? t(`${fmtNum(totalCount)} Einträge`, `${fmtNum(totalCount)} entries`) : ''}</span>
              <span className="tl-legend"><i className="is-events" />{t('Ereignisse', 'Events')}<i className="is-news" />{t('Meldungen', 'Reports')}{caseId && <><i className="is-case" />{t('Fall', 'Case')}</>}</span>
            </div>
            <div
              ref={track} className="tl-track tl-hist" role="slider" tabIndex={0} aria-label={t('Zeitpunkt (gilt auch für die Karte)', 'Point in time (applies to the map as well)')}
              aria-valuemin={axis.from} aria-valuemax={axis.to} aria-valuenow={Math.round(at)} aria-valuetext={live ? t('Jetzt', 'Now') : fmtDateTime(at)}
              onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onKeyDown={onKey}
            >
              <div className="tl-bars" aria-hidden>
                {(tl?.histogram ?? []).map((b) => (
                  <Tooltip key={b.t} content={`${fmtDateTime(b.t)} – ${fmtTime(b.t + (tl?.bucketMs ?? 0))}: ${t(`${b.events} Ereignisse, ${b.news} Meldungen`, `${b.events} events, ${b.news} reports`)}${b.caseItems ? t(`, ${b.caseItems} aus dem Fall`, `, ${b.caseItems} from the case`) : ''}`} placement="top">
                    <span className={cx('tl-bar', b.t > at && !live && 'is-after')} style={{ height: b.total ? `${Math.max(6, (b.total / max) * 100)}%` : 0 }}>
                      {b.caseItems > 0 && <i className="is-case" style={{ flexGrow: b.caseItems }} />}
                      {b.news > 0 && <i className="is-news" style={{ flexGrow: b.news }} />}
                      {b.events > 0 && <i className="is-events" style={{ flexGrow: b.events }} />}
                    </span>
                  </Tooltip>
                ))}
              </div>
              {brush && <i className="tl-brush" style={{ left: x(Math.min(brush.a, brush.b)), right: `calc(100% - ${x(Math.max(brush.a, brush.b))})` }} />}
              <i className={cx('tl-head', live && 'is-live')} style={{ left: x(at) }} />
            </div>
            <div className="tl-gutter" />
            <div className="tl-axis" aria-hidden>
              {tickList.map((k) => <span key={k.t} style={{ left: x(k.t) }}>{k.label}</span>)}
            </div>
          </div>
          <div className="tl-lanes" role="list" aria-label={t('Spuren nach Kategorie', 'Lanes by category')}>
            {data.status === 'loading' && !tl && <LoadingState compact title={t('Zeitleiste wird aufgebaut', 'Building timeline')} />}
            {data.status === 'error' && <ErrorState compact title={t('Zeitleiste nicht lesbar', 'Timeline not readable')} detail={data.error} onRetry={() => setReload((n) => n + 1)} />}
            {data.status === 'ok' && !tl && <EmptyState compact title={t('Keine Quelle gewählt', 'No source selected')} detail={t('Ereignisse, Nachrichten oder den aktiven Fall einschalten.', 'Switch on events, news or the active case.')} />}
            {tl && !tl.lanes.length && data.status === 'ok' && (
              <EmptyState compact title={t('Für diesen Zeitraum ist nichts gespeichert', 'Nothing is stored for this period')} detail={t('Die Zeitleiste zeigt nur, was die App selbst gespeichert hat: Ebenen mit Verlauf, Nachrichten, Fallakten.', 'The timeline only shows what the app has stored itself: layers with history, news, case files.')} />
            )}
            {errors.map(([part, err]) => <p key={part} className="tl-warn"><Icon icon={TriangleAlert} size="sm" />{t(`${part === 'events' ? 'Ereignisse' : part === 'news' ? 'Nachrichten' : 'Fall'} nicht geladen: ${err!.message}`, `${part} not loaded: ${err!.message}`)}</p>)}
            {loaded.map(([part, from]) => <p key={part} className="tl-warn is-info"><Icon icon={Clock} size="sm" />{t(`${part === 'events' ? 'Ereignisse' : 'Nachrichten'}: nur die neuesten 5.000 als Markierungen (ab ${fmtDateTime(from!)}); das Histogramm zählt alle.`, `${part}: only the newest 5,000 as marks (from ${fmtDateTime(from!)}); the histogram counts all.`)}</p>)}
            {tl?.lanes.map((lane) => (
              <div key={lane.id} className={cx('tl-lane', `is-${lane.kind}`)} role="listitem">
                <div className="tl-gutter tl-lane-label" title={laneName(lane)}>
                  <span className="tl-lane-name">{laneName(lane)}</span>
                  <span className="ui-mono ui-faint">{fmtNum(lane.count)}</span>
                </div>
                <div className="tl-track tl-lane-track">
                  {lane.marks.map((m) => {
                    const hit = focus.ids.size > 0 && m.entries.some((e) => focus.ids.has(e.id) || focus.ids.has(e.refId));
                    const isPicked = picked?.lane === lane.id && picked.mark.from === m.from && picked.mark.count === m.count;
                    const label = m.count === 1
                      ? `${m.entries[0].title} · ${fmtDateTime(m.at)}`
                      : t(`${m.count} Einträge (${m.independent} unabhängig) · ${fmtDateTime(m.from)} – ${fmtTime(m.to)}`, `${m.count} entries (${m.independent} independent) · ${fmtDateTime(m.from)} – ${fmtTime(m.to)}`);
                    return (
                      <Tooltip key={`${m.from}:${m.count}`} content={label} placement="top">
                        <button
                          type="button" aria-label={label}
                          className={cx('tl-mark', m.count > 1 && 'is-group', hit && 'is-focus', isPicked && 'is-picked', m.at > at && !live && 'is-after', m.entries.every((e) => e.basis === 'published') && 'is-published')}
                          style={{ left: x(m.at), '--sev': sevTone(m.severity), ...(m.count > 1 ? { '--n': Math.min(1, Math.log10(m.count + 1) / 2) } : {}) } as React.CSSProperties}
                          onClick={() => { setPicked({ lane: lane.id, mark: m }); setTab('picked'); }}
                        >{m.count > 1 ? (m.count > 99 ? '99+' : m.count) : ''}</button>
                      </Tooltip>
                    );
                  })}
                  <i className={cx('tl-head', live && 'is-live')} style={{ left: x(at) }} aria-hidden />
                </div>
              </div>
            ))}
          </div>
        </section>
        <aside className="tl-side" aria-label={t('Einträge', 'Entries')}>
          <div className="tl-side-tabs">
            <Tabs
              items={[{ id: 'picked', label: t('Auswahl', 'Selection'), count: pickedEntries.length }, { id: 'undated', label: t('Ohne Ereigniszeit', 'Without event time'), count: tl?.undated.length ?? 0 }]}
              value={tab} onChange={(v) => setTab(v as 'picked' | 'undated')} label={t('Einträge', 'Entries')}
            />
          </div>
          {tab === 'picked' && (!pickedEntries.length
            ? <EmptyState compact title={t('Nichts gewählt', 'Nothing selected')} detail={t('Eine Markierung in einer Spur anklicken. Gruppen zeigen alle enthaltenen Einträge mit Ereignis-, Veröffentlichungs- und Abrufzeit.', 'Click a mark in a lane. Groups show all contained entries with event, publication and retrieval time.')} />
            : <VirtualList className="tl-list" items={pickedEntries} getId={(e) => e.id} label={t('Gewählte Einträge', 'Selected entries')} estimate={180} renderItem={(e) => <EntryCard e={e} focus={focus.ids.has(e.id) || focus.ids.has(e.refId)} />} />)}
          {tab === 'undated' && (
            <>
              <p className="tl-side-note">{t('Diese Einträge haben weder Ereignis- noch Veröffentlichungszeit. Die Abrufzeit sagt nicht, wann etwas geschah; deshalb stehen sie nicht auf der Achse.', 'These entries have neither event nor publication time. The retrieval time does not say when something happened; that is why they are not on the axis.')}</p>
              {!tl?.undated.length
                ? <EmptyState compact title={t('Keine Einträge ohne Zeitangabe', 'No entries without time')} />
                : <VirtualList className="tl-list" items={tl.undated} getId={(e) => e.id} label={t('Einträge ohne Ereigniszeit', 'Entries without event time')} estimate={180} renderItem={(e) => <EntryCard e={e} focus={focus.ids.has(e.id)} />} />}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
