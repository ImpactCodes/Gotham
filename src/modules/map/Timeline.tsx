/**
 * Zeitleiste der Karte (Anforderung 26): Wiedergabe, Schritte, Geschwindigkeit, Datumswahl, Histogramm der gespeicherten
 * Ereignisse und Rückkehr zu „Jetzt". Steuerung und Histogramm kommen aus `modules/timeline/logic`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, SkipBack, SkipForward, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { bus } from '@/core/bus';
import { fmtDate, fmtDateTime, fmtNum, fmtTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { useSetting } from '@/core/settings';
import { timeWindow, useMap } from '@/core/store';
import { Button, cx, IconButton, MapPanel, Select, StatusDot, Tooltip } from '@/ui';
import { axisRange, buildTimeline, earliestStored, SPEEDS, usePlayback, type Bucket, type Speed, type TimeRange } from '@/modules/timeline/logic';
import { setTimelineOpen } from './state';
import { fromLocalInput, toLocalInput } from './TimeBar';

type Load =
  | { status: 'loading'; buckets: Bucket[] }
  | { status: 'ok'; buckets: Bucket[]; bucketMs: number; total: number }
  | { status: 'error'; message: string; buckets: Bucket[] }
  | { status: 'none'; buckets: Bucket[] };

const HOUR = 3_600_000;
const NO_BUCKETS: Bucket[] = [];

export function Timeline() {
  const t = useT();
  const time = useMap(useShallow((m) => ({ preset: m.preset, customFrom: m.customFrom, customTo: m.customTo, playhead: m.playhead })));
  const playing = usePlayback((p) => p.playing);
  const speed = usePlayback((p) => p.speed);
  const earliest = usePlayback((p) => p.earliest);
  const active = useSetting('map.activeLayers');
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [axis, setAxis] = useState<TimeRange>(() => axisRange(useMap.getState(), Date.now(), usePlayback.getState().earliest));
  const [load, setLoad] = useState<Load>({ status: 'loading', buckets: NO_BUCKETS });
  const [reload, setReload] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const live = time.playhead == null && time.preset !== 'custom';

  // Ebenen, deren Verlauf gespeichert wird: nur sie können in der historischen Ansicht erscheinen
  const stored = useMemo(() => active.filter((id) => registry.layers.get(id)?.persist), [active]);
  const storedKey = stored.join('|');

  useEffect(() => {
    let off = false;
    void earliestStored().then((at) => { if (!off) usePlayback.getState().setEarliest(at); }).catch((e) => console.error('Zeitleiste: ältester Zeitpunkt nicht gelesen', e));
    return () => { off = true; };
  }, [reload]);

  // Feste Achse: Sie rückt nur nach, wenn Zeitraum oder gewählter Zeitpunkt es verlangen, und live einmal je Minute
  useEffect(() => {
    setAxis(axisRange(useMap.getState(), Date.now(), earliest));
  }, [time.preset, time.customFrom, time.customTo, earliest]);
  const moved = useRef<number | null>(null);
  useEffect(() => {
    const at = time.playhead;
    // Je Zeitpunkt nur ein Versuch: Liegt er auch danach außerhalb (vor den ältesten Daten), bleibt der Zeiger am Rand stehen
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
  // Säulen von rund 5 px, in Zwölferschritten, damit kleine Größenänderungen keinen neuen Abruf auslösen
  const buckets = Math.max(24, Math.min(240, Math.floor(width / 5 / 12) * 12));

  useEffect(() => {
    if (!width) return;
    if (!storedKey) { setLoad({ status: 'none', buckets: NO_BUCKETS }); return; }
    let off = false;
    setLoad((cur) => ({ status: 'loading', buckets: cur.buckets }));
    const timer = setTimeout(() => {
      buildTimeline(axis, { include: { events: true, news: false }, layerIds: storedKey.split('|'), buckets, limit: 300, marksPerLane: 1 })
        .then((tl) => { if (!off) setLoad({ status: 'ok', buckets: tl.histogram, bucketMs: tl.bucketMs, total: tl.histogram.reduce((n, b) => n + b.total, 0) }); })
        .catch((e) => { if (!off) setLoad({ status: 'error', message: e instanceof Error ? e.message : String(e), buckets: NO_BUCKETS }); });
    }, 120);
    return () => { off = true; clearTimeout(timer); };
  }, [axis, storedKey, buckets, reload, width]);

  // Neue gespeicherte Ereignisse: Histogramm höchstens alle fünf Sekunden nachführen
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = bus.on('data:changed', ({ table }) => {
      if (table !== 'events' && table !== '*') return;
      timer ??= setTimeout(() => { timer = undefined; setReload((n) => n + 1); }, 5000);
    });
    return () => { off(); clearTimeout(timer); };
  }, []);
  useEffect(() => () => usePlayback.getState().pause(), []);

  const span = axis.to - axis.from;
  const at = time.playhead ?? (time.preset === 'custom' ? time.customTo : axis.to);
  const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - axis.from) / span) * 100))}%`;
  const win = timeWindow({ ...useMap.getState(), ...time });
  const max = Math.max(1, ...load.buckets.map((b) => b.total));
  const stamp = (v: number) => (span <= 48 * HOUR ? `${fmtDate(v).slice(0, 6)} ${fmtTime(v)}` : fmtDate(v));
  // Zeiger rastet auf ganze Minuten ein (ab 30 Tagen Achse auf ganze Stunden): der Kern erwartet ganze Millisekunden (U7),
  // und die Anzeige nennt ohnehin nur Minuten
  const snap = span > 30 * 24 * HOUR ? HOUR : 60_000;
  const timeAt = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    const raw = axis.from + Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * span;
    return Math.max(Math.ceil(axis.from), Math.min(Math.floor(axis.to), Math.round(raw / snap) * snap));
  };
  const seek = (clientX: number) => usePlayback.getState().seek(timeAt(clientX));
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    seek(e.clientX);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const p = usePlayback.getState();
    if (e.key === 'ArrowLeft') p.step(-1);
    else if (e.key === 'ArrowRight') p.step(1);
    else if (e.key === 'Home') p.seek(Math.ceil(axis.from));
    else if (e.key === 'End') p.goLive();
    else if (e.key === ' ') p.toggle();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const speedLabel = (s: Speed) => (s < HOUR ? t(`${s / 60_000} min/s`, `${s / 60_000} min/s`) : s < 24 * HOUR ? `${s / HOUR} h/s` : t('1 Tag/s', '1 day/s'));
  const hovered = hover != null && load.status === 'ok' ? load.buckets[hover] : null;

  return (
    <MapPanel className={cx('mp-timeline', !live && 'is-historic')} label={t('Zeitleiste', 'Timeline')}>
      <div className="mp-tl-bar">
        <IconButton size="sm" icon={SkipBack} label={t('Einen Schritt zurück', 'Step back')} shortcut="," onClick={() => usePlayback.getState().step(-1)} />
        <IconButton size="sm" variant="outline" icon={playing ? Pause : Play} active={playing} label={playing ? t('Pause', 'Pause') : t('Wiedergabe', 'Play')} shortcut="Space" onClick={() => usePlayback.getState().toggle()} />
        <IconButton size="sm" icon={SkipForward} label={t('Einen Schritt vor', 'Step forward')} shortcut="." onClick={() => usePlayback.getState().step(1)} />
        <Select
          size="sm" className="mp-tl-speed" label={t('Wiedergabegeschwindigkeit', 'Playback speed')} value={String(speed)}
          options={SPEEDS.map((s) => ({ value: String(s), label: speedLabel(s) }))} onChange={(v) => usePlayback.getState().setSpeed(Number(v) as Speed)}
        />
        <input
          type="datetime-local" className="ui-input is-mono mp-tl-date" aria-label={t('Zeitpunkt wählen (Ortszeit dieses Rechners)', 'Choose a point in time (local time of this computer)')}
          value={time.playhead != null ? toLocalInput(time.playhead) : ''} max={toLocalInput(Date.now())}
          onChange={(e) => { const v = fromLocalInput(e.target.value); if (v != null) usePlayback.getState().seek(v); }}
        />
        <span className="ui-spacer" />
        {live && <StatusDot tone="live" label="LIVE" pulse />}
        <Button size="sm" icon={RotateCcw} disabled={live} tooltip={live ? t('Die Karte zeigt bereits den aktuellen Stand', 'The map already shows the current state') : t('Zurück zum aktuellen Stand', 'Back to the current state')} shortcut="J" onClick={() => usePlayback.getState().goLive()}>{t('Jetzt', 'Now')}</Button>
        <IconButton size="sm" icon={X} label={t('Zeitleiste ausblenden', 'Hide timeline')} onClick={() => { usePlayback.getState().pause(); setTimelineOpen(false); }} />
      </div>
      <div
        ref={track} className="mp-tl-track" role="slider" tabIndex={0} aria-label={t('Zeitpunkt der Karte', 'Point in time of the map')}
        aria-valuemin={axis.from} aria-valuemax={axis.to} aria-valuenow={Math.round(at)} aria-valuetext={live ? t('Jetzt', 'Now') : fmtDateTime(at)}
        onPointerDown={onPointerDown} onPointerMove={(e) => { if (e.buttons & 1 && e.currentTarget.hasPointerCapture(e.pointerId)) seek(e.clientX); }} onKeyDown={onKeyDown}
        onPointerLeave={() => setHover(null)}
      >
        {!live && <i className="mp-tl-window" style={{ left: pos(Math.max(win.from, axis.from)), right: `calc(100% - ${pos(win.to)})` }} />}
        <div className="mp-tl-bars" aria-hidden>
          {load.buckets.map((b, i) => (
            <i
              key={b.t} className={cx(b.total > 0 && 'is-on', b.t > at && 'is-after', hover === i && 'is-hover')}
              style={{ height: b.total ? `${Math.max(8, Math.round((b.total / max) * 100))}%` : undefined }} onPointerEnter={() => setHover(i)}
            />
          ))}
        </div>
        {load.status === 'none' && <span className="mp-tl-msg">{t('Keine aktive Ebene speichert einen Verlauf. Für die Wiedergabe eine Ebene mit Verlauf einschalten (siehe Info der Ebene).', 'No active layer stores a history. Switch on a layer with history for playback (see the layer info).')}</span>}
        {load.status === 'ok' && load.total === 0 && <span className="mp-tl-msg">{t('Für diesen Zeitraum ist nichts gespeichert.', 'Nothing is stored for this period.')}</span>}
        {load.status === 'error' && (
          <span className="mp-tl-msg is-error">
            {t('Verlauf nicht lesbar', 'History not readable')}: {load.message}
            <button type="button" className="ui-link" onPointerDown={(e) => e.stopPropagation()} onClick={() => setReload((n) => n + 1)}>{t('Erneut versuchen', 'Retry')}</button>
          </span>
        )}
        <Tooltip content={live ? t('Jetzt', 'Now') : fmtDateTime(at)} placement="top">
          <i className={cx('mp-tl-head', live && 'is-live')} style={{ left: pos(at) }} />
        </Tooltip>
      </div>
      <div className="mp-tl-axis" aria-hidden>
        <span>{stamp(axis.from)}</span>
        <span className="mp-tl-info">
          {load.status === 'ok' && (hovered
            ? `${stamp(hovered.t)} – ${fmtTime(hovered.t + load.bucketMs)} · ${t(`${fmtNum(hovered.total)} Ereignisse`, `${fmtNum(hovered.total)} events`)}`
            : t(`${fmtNum(load.total)} gespeicherte Ereignisse aus ${stored.length} Ebenen`, `${fmtNum(load.total)} stored events from ${stored.length} layers`))}
          {load.status === 'loading' && t('Verlauf wird gelesen', 'Reading history')}
        </span>
        <span>{live ? t('Jetzt', 'Now') : stamp(axis.to)}</span>
      </div>
    </MapPanel>
  );
}
