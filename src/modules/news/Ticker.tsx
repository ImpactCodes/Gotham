/**
 * Laufband für Deutschland oder Welt (28 px). Die Bewegung ist eine einzige Transform-Animation auf dem Compositor:
 * kein JavaScript und keine Layout-Arbeit je Bild. Sie hält bei Mauszeiger, Tastaturfokus, offenem Menü, unsichtbarer
 * Fläche und verdecktem Fenster an; bei reduzierter Bewegung springt der Inhalt stattdessen in Ruhe weiter.
 */
import './news.css';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Newspaper, Pause, Play, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { fmtDateTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { setSetting, useSetting } from '@/core/settings';
import { openMenu, useMenu, type MenuItem } from '@/core/store';
import { HeaderSlot, usePanelFrame } from '@/shell/slots';
import { Button, cx, EmptyState, ErrorState, IconButton, LoadingState, MenuButton, useNow, useTokenPx, useVisible } from '@/ui';
import { categoryLabel, useNews, type NewsCluster, type NewsScope } from './logic';
import { openNewsroom, openOriginal, reloadFeeds, reportMenu } from './actions';
import { HealthChip, LevelBadge, Prio } from './parts';
import { articlesLabel, levelLabel, levelOf, levelReason, outletsLabel, scopeLabel, shortSource, signatureOf, tickerItems, whenOf } from './present';
import { failureSummary, setTickerPaused, TICKER_SPEEDS, useFeedHealth, useNewsroom, useTicker } from './state';

const mod = (n: number, m: number) => ((n % m) + m) % m;

function useReducedMotion(): boolean {
  const animations = useSetting('appearance.animations');
  const [media, setMedia] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const m = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setMedia(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return media || !animations;
}

function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    const on = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return hidden;
}

/* ── Eine Meldung im Band ─────────────────────────────────────────────── */
interface TickProps { cluster: NewsCluster; now: number; highlight: boolean; tabbable: boolean; copy?: boolean }

const Tick = memo(function Tick({ cluster, now, highlight, tabbable, copy }: TickProps) {
  useT();
  const { lead } = cluster;
  const level = levelOf(cluster);
  const w = whenOf(lead, now);
  const more = cluster.publishers.length - 1;
  return (
    <button
      type="button" data-id={cluster.id} tabIndex={tabbable && !copy ? 0 : -1} aria-hidden={copy || undefined}
      className={cx('nw-tick', `is-l${level}`, level === 2 && highlight && 'is-breaking')}
    >
      <Prio level={level} bare />
      {level === 2 && highlight && <LevelBadge level={2} />}
      <span className={cx('nw-when', w.unknown && 'is-unknown')}>{w.text}</span>
      <span className={cx('nw-src', lead.scope === 'DE' ? 'is-de' : 'is-world')}>{shortSource(lead.publisher)}{more > 0 && <b>+{more}</b>}</span>
      <span className="nw-cat">{categoryLabel(lead.category)}</span>
      <span className="nw-tick-title">{lead.title}</span>
    </button>
  );
});

/* ── Vorschau über dem Band ───────────────────────────────────────────── */
function Peek({ cluster, rect, now }: { cluster: NewsCluster; rect: DOMRect; now: number }) {
  const t = useT();
  const { lead } = cluster;
  const level = levelOf(cluster);
  const reason = levelReason(cluster);
  const w = whenOf(lead, now);
  const width = Math.min(440, window.innerWidth - 16);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  return createPortal(
    <div className="nw-peek" role="tooltip" style={{ left, bottom: window.innerHeight - rect.top + 6, width }}>
      <div className="nw-peek-meta">
        <Prio level={level} bare />
        <span>{levelLabel(level)}</span>
        <span>{categoryLabel(lead.category)}</span>
        <span className={cx(w.unknown && 'nw-when is-unknown')}>{w.unknown ? w.text : fmtDateTime(lead.published_at)}</span>
      </div>
      <strong>{lead.title}</strong>
      {lead.summary && <p>{lead.summary}</p>}
      <dl>
        <div><dt>{outletsLabel(cluster.publishers.length)}</dt><dd>{cluster.publishers.join(' · ')}</dd></div>
        {cluster.agencies.length > 0 && <div><dt>{t('Agentur', 'Agency')}</dt><dd>{cluster.agencies.join(' · ')}</dd></div>}
        {cluster.articles.length > 1 && <div><dt>{t('Umfang', 'Extent')}</dt><dd>{articlesLabel(cluster.articles.length)}</dd></div>}
        {reason && level > 0 && <div><dt>{t('Einstufung', 'Rating')}</dt><dd>{reason}</dd></div>}
        <div><dt>{t('Abgerufen', 'Retrieved')}</dt><dd>{fmtDateTime(lead.fetched_at)}</dd></div>
      </dl>
      <footer>{t('Klick oder Eingabetaste öffnet das Original · Rechtsklick: weitere Aktionen', 'Click or Enter opens the original · right click: more actions')}</footer>
    </div>,
    document.body,
  );
}

/* ── Das Band ─────────────────────────────────────────────────────────── */
interface MarqueeProps { items: NewsCluster[]; speed: number; paused: boolean; highlight: boolean; label: string }

function Marquee({ items, speed, paused, highlight, label }: MarqueeProps) {
  const t = useT();
  const now = useNow(60_000);
  const [view, visible] = useVisible<HTMLDivElement>();
  const track = useRef<HTMLDivElement>(null);
  const seq = useRef<HTMLDivElement>(null);
  const anim = useRef<Animation | null>(null);
  const geo = useRef<{ period: number; ms: number; lefts: Map<string, number> }>({ period: 0, ms: 0, lefts: new Map() });
  const peekTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const unit = useTokenPx('--u') || 1;
  const reduced = useReducedMotion();
  const docHidden = useDocumentHidden();
  const menuOpen = useMenu((s) => !!s.menu);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [viewW, setViewW] = useState(0);
  const [current, setCurrent] = useState<string | null>(null);
  const [peek, setPeek] = useState<{ id: string; rect: DOMRect } | null>(null);
  const byId = useMemo(() => new Map(items.map((c) => [c.id, c])), [items]);

  const held = hover || focused || menuOpen;
  const idle = paused || held || !visible || docHidden;
  const running = !idle && !reduced;
  const state = useRef({ running, speed, unit });
  state.current = { running, speed, unit };

  /* Versatz in px, gerechnet aus der Zeit der Animation: Der Inhalt wandert je Umlauf um genau eine Bandlänge. */
  const duration = () => Number(anim.current?.effect?.getComputedTiming().duration) || 0;
  const getOffset = () => {
    const d = duration();
    const p = geo.current.period;
    return d && p ? (mod(Number(anim.current!.currentTime ?? 0), d) / d) * p : 0;
  };
  const setOffset = (px: number) => {
    const d = duration();
    const p = geo.current.period;
    if (d && p) anim.current!.currentTime = (mod(px, p) / p) * d;
  };

  /** Länge, Tempo oder Inhalt haben sich geändert: Animation anpassen, ohne dass das Sichtbare springt. */
  const sync = () => {
    const el = track.current;
    const first = seq.current;
    if (!el || !first) return;
    const period = first.offsetWidth;
    if (!period) return;
    const lefts = new Map<string, number>();
    for (const node of first.children as HTMLCollectionOf<HTMLElement>) if (node.dataset.id) lefts.set(node.dataset.id, node.offsetLeft);
    const old = geo.current;
    const { speed: pxPerSec, unit: u, running: run } = state.current;
    const ms = (period / (Math.min(600, Math.max(5, pxPerSec)) * u)) * 1000;
    // Nichts Sichtbares hat sich geändert (etwa der Minutentakt der Zeitangaben): Animation nicht anfassen
    if (anim.current && old.period === period && old.ms === ms && [...lefts].every(([id, left]) => old.lefts.get(id) === left) && lefts.size === old.lefts.size) return;
    let offset = getOffset();
    // Die Meldung am linken Rand bleibt, wo sie ist, auch wenn davor neue eingefügt wurden
    let anchor: string | null = null;
    let anchorLeft = -1;
    for (const [id, left] of old.lefts) if (left <= offset + 0.5 && left > anchorLeft) { anchor = id; anchorLeft = left; }
    const moved = anchor == null ? undefined : lefts.get(anchor);
    if (moved !== undefined) offset = moved + (offset - anchorLeft);

    const frames = [{ transform: 'translate3d(0,0,0)' }, { transform: `translate3d(${-period}px,0,0)` }];
    let a = anim.current;
    if (!a) {
      a = el.animate(frames, { duration: ms, iterations: Infinity, easing: 'linear' });
      a.pause();
      anim.current = a;
    } else {
      (a.effect as KeyframeEffect).setKeyframes(frames);
      a.effect!.updateTiming({ duration: ms });
    }
    geo.current = { period, ms, lefts };
    setOffset(offset);
    if (run) a.play(); else a.pause();
  };
  const syncRef = useRef(sync);
  syncRef.current = sync;

  useLayoutEffect(() => { syncRef.current(); }, [items, speed, unit, viewW, highlight, now]);
  useEffect(() => {
    const a = anim.current;
    if (!a) return;
    if (running) a.play(); else a.pause();
  }, [running]);
  useEffect(() => {
    const ro = new ResizeObserver(() => {
      setViewW(view.current?.clientWidth ?? 0);
      if (seq.current && seq.current.offsetWidth !== geo.current.period) syncRef.current();
    });
    if (view.current) ro.observe(view.current);
    if (seq.current) ro.observe(seq.current);
    return () => { ro.disconnect(); anim.current?.cancel(); anim.current = null; clearTimeout(peekTimer.current); };
  }, [view]);

  // Reduzierte Bewegung: kein Gleiten, alle sechs Sekunden steht die nächste Meldung am linken Rand
  useEffect(() => {
    if (!reduced || idle) return;
    const id = setInterval(() => {
      const offset = getOffset();
      const stops = [...geo.current.lefts.values()].sort((a, b) => a - b);
      setOffset(stops.find((x) => x > offset + 1) ?? 0);
    }, 6000);
    return () => clearInterval(id);
  }, [reduced, idle]);

  const tickOf = (target: EventTarget) => (target as HTMLElement).closest<HTMLElement>('[data-id]');
  /** Holt die fokussierte Meldung selbst ins Bild, nicht nur ihre Wiederholung am Ende des Bands. */
  const reveal = (el: HTMLElement) => {
    if (!geo.current.period) return;
    const x = el.offsetLeft - getOffset();
    if (x < 0 || x + Math.min(el.offsetWidth, viewW) > viewW) setOffset(Math.max(0, el.offsetLeft - 8 * unit));
  };
  const showPeek = (el: HTMLElement, delay: number) => {
    clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => setPeek({ id: el.dataset.id!, rect: el.getBoundingClientRect() }), delay);
  };
  const hidePeek = () => { clearTimeout(peekTimer.current); setPeek(null); };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const nodes = [...(seq.current?.children ?? [])] as HTMLElement[];
    const i = nodes.indexOf(document.activeElement as HTMLElement);
    if (i < 0 || e.ctrlKey || e.altKey || e.metaKey) return;
    const to = e.key === 'ArrowRight' ? (i + 1) % nodes.length : e.key === 'ArrowLeft' ? (i - 1 + nodes.length) % nodes.length : e.key === 'Home' ? 0 : e.key === 'End' ? nodes.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    nodes[to].focus({ preventScroll: true });
  };
  const onContextMenu = (e: React.MouseEvent) => {
    const el = tickOf(e.target);
    const cluster = el && byId.get(el.dataset.id!);
    if (!el || !cluster) return;
    hidePeek();
    const r = el.getBoundingClientRect();
    const byKeyboard = e.button !== 2;
    openMenu({
      clientX: byKeyboard ? Math.max(r.left, 8) + 8 : e.clientX, clientY: byKeyboard ? r.top : e.clientY,
      preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation(),
    }, reportMenu(cluster));
  };

  const tabStop = current && byId.has(current) ? current : items[0]?.id;
  const peeked = peek && byId.get(peek.id);
  return (
    <div
      ref={view} className="nw-ticker" role="group" aria-roledescription={t('Laufband', 'ticker')} aria-label={label}
      data-state={running ? 'running' : 'paused'} data-reduced={reduced || undefined}
      style={{ '--nw-view': `${viewW}px` } as React.CSSProperties}
      onPointerEnter={(e) => { if (e.pointerType !== 'touch') setHover(true); }}
      onPointerLeave={() => { setHover(false); hidePeek(); }}
      onWheel={(e) => { hidePeek(); setOffset(getOffset() + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY)); }}
    >
      <div
        ref={track} className="nw-ticker-track"
        onClick={(e) => { const c = byId.get(tickOf(e.target)?.dataset.id ?? ''); if (c) openOriginal(c.lead); }}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
        onPointerOver={(e) => { const el = tickOf(e.target); if (el && el.dataset.id !== peek?.id) showPeek(el, 380); }}
        onPointerOut={(e) => { if (!(e.relatedTarget instanceof Element) || !tickOf(e.relatedTarget)) hidePeek(); }}
        onFocus={(e) => {
          const el = tickOf(e.target);
          setFocused(true);
          if (!el) return;
          setCurrent(el.dataset.id!);
          reveal(el);
          if (el.matches(':focus-visible')) showPeek(el, 60);
        }}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { setFocused(false); hidePeek(); } }}
      >
        <div ref={seq} className="nw-ticker-seq">
          {items.map((c) => <Tick key={c.id} cluster={c} now={now} highlight={highlight} tabbable={c.id === tabStop} />)}
        </div>
        <div className="nw-ticker-seq" aria-hidden>
          {items.map((c) => <Tick key={c.id} cluster={c} now={now} highlight={highlight} tabbable={false} copy />)}
        </div>
      </div>
      {peeked && !menuOpen && <Peek cluster={peeked} rect={peek!.rect} now={now} />}
    </div>
  );
}

/* ── Panel ────────────────────────────────────────────────────────────── */
function TickerPanel({ scope }: { scope: NewsScope }) {
  const t = useT();
  const { clusters, loading, error, reload } = useNews({ scope, limit: 120 });
  const health = useFeedHealth(scope);
  const speed = useSetting('news.tickerSpeed');
  const highlight = useSetting('news.highlightBreaking');
  const paused = useTicker((s) => s.paused[scope]);
  const reloading = useNewsroom((s) => !!s.reload);

  // Gleicher Inhalt behält dieselbe Liste: Die Animation läuft dann ungestört weiter
  const kept = useRef<{ sig: string; items: NewsCluster[] }>({ sig: '', items: [] });
  const items = useMemo(() => {
    const next = tickerItems(clusters);
    const sig = signatureOf(next);
    if (sig !== kept.current.sig) kept.current = { sig, items: next };
    return kept.current.items;
  }, [clusters]);

  const hasItems = items.length > 0;
  const contentAt = useMemo(() => items.reduce((m, c) => Math.max(m, c.lead.fetched_at), 0) || null, [items]);
  const fresh = health.phase === 'live' || health.phase === 'degraded';
  usePanelFrame({ live: hasItems && fresh && !paused });

  const menu = (): MenuItem[] => [
    { label: paused ? t('Laufband fortsetzen', 'Resume ticker') : t('Laufband anhalten', 'Pause ticker'), icon: paused ? Play : Pause, run: () => setTickerPaused(scope, !paused) },
    {
      label: t('Geschwindigkeit', 'Speed'),
      items: TICKER_SPEEDS.map((s) => ({ label: `${t.bi(s)} · ${s.value} px/s`, checked: speed === s.value, run: () => setSetting('news.tickerSpeed', s.value) })),
    },
    { label: t('Eilmeldungen hervorheben', 'Highlight breaking news'), checked: highlight, run: () => setSetting('news.highlightBreaking', !highlight) },
    { separator: true },
    { label: t('Feeds neu laden', 'Reload feeds'), icon: RefreshCw, disabled: reloading, run: () => void reloadFeeds(scope) },
    { label: t('Newsroom öffnen', 'Open newsroom'), icon: Newspaper, run: () => openNewsroom() },
  ];
  const tools = (
    <HeaderSlot>
      <div className="nw-ticker-tools">
        {hasItems && <HealthChip health={health} hasContent contentAt={contentAt} compact />}
        {hasItems && (
          <IconButton
            size="sm" icon={paused ? Play : Pause} active={paused}
            label={paused ? t('Laufband fortsetzen', 'Resume ticker') : t('Laufband anhalten', 'Pause ticker')} tooltipPlacement="top"
            onClick={() => setTickerPaused(scope, !paused)}
          />
        )}
        <MenuButton iconOnly size="sm" icon={SlidersHorizontal} label={t(`Laufband ${scopeLabel(scope)} einstellen`, `${scopeLabel(scope)} ticker options`)} items={menu} placement="top-end" />
      </div>
    </HeaderSlot>
  );

  let body: React.ReactNode;
  if (hasItems) {
    body = <Marquee items={items} speed={speed} paused={paused} highlight={highlight} label={t(`Laufband ${scopeLabel(scope)}`, `${scopeLabel(scope)} ticker`)} />;
  } else if (loading) {
    body = <div className="nw-ticker-state"><LoadingState compact title={t('Meldungen werden gelesen', 'Reading reports')} /></div>;
  } else if (error) {
    body = <div className="nw-ticker-state"><ErrorState compact title={t('Meldungen nicht lesbar', 'Reports not readable')} detail={error.message} onRetry={reload} /></div>;
  } else if (health.phase === 'pending') {
    body = (
      <div className="nw-ticker-state">
        <LoadingState compact title={t('Feeds werden abgerufen', 'Fetching feeds')} detail={t(`${health.active - health.pending} von ${health.active} abgeschlossen, noch keine Meldung`, `${health.active - health.pending} of ${health.active} done, no report yet`)} />
      </div>
    );
  } else if (health.phase === 'down') {
    body = (
      <div className="nw-ticker-state">
        <ErrorState
          compact title={t('Abruf fehlgeschlagen', 'Request failed')} detail={failureSummary(health)} retrying={reloading} onRetry={() => void reloadFeeds(scope)}
          actions={<Button size="sm" variant="ghost" onClick={() => openNewsroom('feeds')}>{t('Feedzustände', 'Feed status')}</Button>}
        />
      </div>
    );
  } else if (health.phase === 'off') {
    body = (
      <div className="nw-ticker-state">
        <EmptyState compact title={t('Alle Feeds sind abgeschaltet', 'All feeds are disabled')} actions={<Button size="sm" variant="ghost" onClick={() => openNewsroom('feeds')}>{t('Feeds verwalten', 'Manage feeds')}</Button>} />
      </div>
    );
  } else {
    body = (
      <div className="nw-ticker-state">
        <EmptyState
          compact title={t('Keine Meldungen', 'No reports')}
          detail={[t(`${health.ok + health.empty} Feeds abgerufen, keine Meldung im Aufbewahrungszeitraum`, `${health.ok + health.empty} feeds fetched, no report within the retention period`), failureSummary(health)].filter(Boolean).join(' · ')}
        />
      </div>
    );
  }
  return <>{tools}{body}</>;
}

export function TickerDe() { return <TickerPanel scope="DE" />; }
export function TickerWorld() { return <TickerPanel scope="WORLD" />; }
