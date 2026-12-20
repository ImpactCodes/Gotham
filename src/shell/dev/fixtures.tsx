/* PRÜFINHALTE der Hülle. Alles hier ist erzeugter Testinhalt und als solcher beschriftet; nichts davon gehört zur Anwendung. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Anchor, Bot, Boxes, Briefcase, Cctv, ChartGantt, CloudSun, Database, FileChartColumn, FileText, Flag, Globe2, LineChart, Map as MapIcon, MapPin, Newspaper, Plane, Rss, Search, Settings,
  Share2, Ship, Swords, Tv, Video, Waypoints, Bell,
} from 'lucide-react';
import { register } from '@/core/registry-store';
import { openWindow, toast, useMap } from '@/core/store';
import type { PanelDef, ViewDef, WindowDef } from '@/core/types';
import { Button, IconButton, Segmented } from '@/ui';
import { HeaderSlot, useArea, usePanelFrame } from '@/shell/slots';

const TAG = 'PRÜFINHALT';

/** Zeigt die gemessene Größe der Fläche, damit Screenshots die Aufteilung belegen. */
function Probe({ name, children }: { name: string; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState('');
  const area = useArea();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize(`${el.clientWidth} × ${el.clientHeight}`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} data-probe={name} style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)', padding: 'var(--pad)', overflow: 'hidden' }}>
      <div className="ui-caps ui-faint">{TAG} · {name}</div>
      <div className="ui-mono" data-probe-size>{size}{area?.detached ? ' · abgelöst' : ''}{area?.maximized ? ' · maximiert' : ''}</div>
      {children}
    </div>
  );
}

/* ── Prüfkarte: setzt useMap wie die echte Karte, damit die Statusleiste Koordinaten zeigt ── */
function TestMap() {
  const ref = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'2d' | '3d'>('2d');
  useEffect(() => {
    (window as unknown as { __mapMounts?: number }).__mapMounts = ((window as unknown as { __mapMounts?: number }).__mapMounts ?? 0) + 1;
    useMap.getState().setMap({ ready: true });
    return () => useMap.getState().setMap({ ready: false, cursor: null });
  }, []);
  const move = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const [w, s, east, n] = useMap.getState().bbox;
    useMap.getState().setMap({ cursor: [w + ((e.clientX - r.left) / r.width) * (east - w), n - ((e.clientY - r.top) / r.height) * (n - s)] });
  };
  return (
    <div ref={ref} style={{ position: 'absolute', inset: 0, background: 'var(--map-water)' }} onPointerMove={move} onPointerLeave={() => useMap.getState().setMap({ cursor: null })}>
      <svg width="100%" height="100%" aria-hidden style={{ position: 'absolute', inset: 0 }}>
        <defs>
          <pattern id="dev-grid" width="64" height="64" patternUnits="userSpaceOnUse"><path d="M64 0H0V64" fill="none" stroke="var(--map-graticule)" strokeWidth="1" /></pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#dev-grid)" />
      </svg>
      <Probe name="Karte (view map, Main)" />
      <HeaderSlot place="meta">{TAG}</HeaderSlot>
      <HeaderSlot>
        <Segmented size="sm" label="Projektion" value={mode} onChange={setMode} options={[{ value: '2d', label: '2D' }, { value: '3d', label: '3D' }]} />
      </HeaderSlot>
    </div>
  );
}

function TestOverlay() {
  return <div className="ui-map-panel ui-caps" style={{ position: 'absolute', right: 'var(--pad)', bottom: 'var(--pad)', padding: 'var(--sp-3) var(--pad)' }}>{TAG} · MapOverlay</div>;
}

const TestFull = (name: string) => function TestView() {
  return <div style={{ position: 'absolute', inset: 0, background: 'var(--panel)' }}><Probe name={`Ansicht ${name}`} /></div>;
};
function TestSide() {
  return <Probe name="Seitenbereich (Side)" />;
}

/** Stürzt auf Knopfdruck beim Zeichnen ab: prüft die Fehlergrenze. */
function Crashable({ name }: { name: string }) {
  const [crash, setCrash] = useState(false);
  if (crash) throw new Error(`Absichtlicher Absturz im ${name}`);
  return <Button size="sm" onClick={() => setCrash(true)} data-crash={name}>Absturz auslösen</Button>;
}

function TvPanel() {
  usePanelFrame({ live: true, count: 18 });
  return <Probe name="Panel live-tv"><Crashable name="Prüfpanel live-tv" /></Probe>;
}
function CamsPanel() {
  usePanelFrame({ count: 69 });
  return (
    <Probe name="Panel webcams">
      <HeaderSlot><IconButton icon={MapPin} size="sm" label="Prüffenster öffnen" onClick={() => openWindow('geoitem', { name: 'Prüfobjekt' }, { id: 'dev-win' })} /></HeaderSlot>
    </Probe>
  );
}
function FeedPanel() {
  usePanelFrame({ count: 0 });
  return <Probe name="Panel news-feed"><label className="ui-dim">Textfeld <input className="ui-input" data-dev-input defaultValue="" style={{ width: 160 }} /></label></Probe>;
}
const Ticker = (name: string) => function TestTicker() {
  usePanelFrame({ live: false });
  return <div className="ui-mono ui-dim" style={{ display: 'flex', alignItems: 'center', height: '100%', padding: '0 var(--pad)', whiteSpace: 'nowrap', fontSize: 'var(--fs-sm)' }}>{TAG} · {name} · kein Abruf, keine Meldungen</div>;
};
function AiPanel() {
  return <Probe name="Panel ai (Seitenbereich)" />;
}
function WeatherPanel() {
  return <Probe name="Panel weather (zusätzlich)" />;
}
function TestWindow({ windowId, props }: { windowId: string; props: { name?: string } }) {
  return <div style={{ padding: 'var(--pad)' }} data-dev-window={windowId}><div className="ui-caps ui-faint">{TAG} · Fenster geoitem</div><div>{props?.name}</div></div>;
}

const V = (id: string, de: string, en: string, icon: ViewDef['icon'], order: number, group: ViewDef['group'], extra: Partial<ViewDef> = {}): ViewDef => ({
  id, de, en, icon, order, group, layout: 'full', Main: TestFull(id), ...extra,
});

const VIEWS: ViewDef[] = [
  V('germany', 'Deutschland', 'Germany', Flag, 10, 'monitor', { layout: 'map', Main: undefined, Side: TestSide, MapOverlay: TestOverlay }),
  V('map', 'Weltkarte', 'World Map', MapIcon, 20, 'monitor', { layout: 'map', Main: TestMap, shortcut: 'view.map' }),
  V('cameras', 'Live-Kameras', 'Live Cameras', Cctv, 30, 'monitor'),
  V('tv', 'Live-TV', 'Live TV', Tv, 40, 'monitor'),
  V('aviation', 'Flugverkehr', 'Air Traffic', Plane, 50, 'monitor'),
  V('maritime', 'Schifffahrt', 'Maritime', Ship, 60, 'monitor'),
  V('news', 'Newsroom', 'Newsroom', Newspaper, 70, 'monitor'),
  V('conflict', 'Konfliktmonitor', 'Conflict Monitor', Swords, 80, 'monitor'),
  V('search', 'Globale Suche', 'Global Search', Search, 90, 'intel'),
  // Wie die echte Ansicht seit U18: in der Leiste direkt nach GLOBAL SEARCH
  V('address', 'Adresse und Umgebung', 'Address and nearby', Waypoints, 95, 'intel'),
  V('objects', 'Objekt-Explorer', 'Object Explorer', Boxes, 100, 'intel'),
  V('graph', 'Graph', 'Graph', Share2, 110, 'intel'),
  V('timeline', 'Zeitleiste', 'Timeline', ChartGantt, 120, 'intel'),
  V('cases', 'Fälle', 'Cases', Briefcase, 130, 'intel'),
  V('documents', 'Dokumente', 'Documents', FileText, 140, 'intel'),
  V('ai', 'GOTHAM AI', 'GOTHAM AI', Bot, 150, 'intel'),
  V('reports', 'Berichte', 'Reports', FileChartColumn, 160, 'intel', { Main: function CrashView() { return <div style={{ padding: 'var(--pad)' }}><div className="ui-caps ui-faint">{TAG} · Ansicht reports</div><Crashable name="Prüfansicht reports" /></div>; } }),
  V('sources', 'Datenquellen', 'Data Sources', Database, 170, 'system'),
  V('settings', 'Einstellungen', 'Settings', Settings, 180, 'system'),
  V('economy', 'Wirtschaft', 'Economy', LineChart, 190, 'intel', { nav: 'more' }),
  V('watchlists', 'Watchlists', 'Watchlists', Bell, 200, 'intel', { nav: 'more' }),
];

const PANELS: PanelDef[] = [
  { id: 'live-tv', de: 'Live-TV', en: 'Live TV', icon: Tv, Component: TvPanel, minHeight: 140 },
  { id: 'webcams', de: 'Live-Webcams', en: 'Live Webcams', icon: Video, Component: CamsPanel },
  { id: 'news-feed', de: 'Intelligence Feed', en: 'Intelligence Feed', icon: Rss, Component: FeedPanel },
  { id: 'ticker-de', de: 'Deutschland', en: 'Germany', icon: Flag, Component: Ticker('ticker-de') },
  { id: 'ticker-world', de: 'Welt', en: 'World', icon: Globe2, Component: Ticker('ticker-world') },
  { id: 'ai', de: 'GOTHAM AI', en: 'GOTHAM AI', icon: Bot, Component: AiPanel },
  { id: 'weather', de: 'Wetter', en: 'Weather', icon: CloudSun, Component: WeatherPanel },
];

const WINDOWS: WindowDef[] = [{ kind: 'geoitem', width: 300, height: 160, icon: Anchor, title: (p) => `Prüffenster ${p?.name ?? ''}`, Component: TestWindow }];

export function registerFixtures(set: 'all' | 'nav') {
  register('views', VIEWS, 'src/shell/dev');
  if (set === 'nav') return;
  register('panels', PANELS, 'src/shell/dev');
  register('windows', WINDOWS, 'src/shell/dev');
  register('commands', [
    { id: 'dev.toast', de: 'Prüfbefehl: Meldung zeigen', en: 'Test command: show message', group: { de: 'Prüfung', en: 'Test' }, keywords: 'probe', run: () => toast('ok', 'Prüfbefehl ausgeführt') },
    { id: 'dev.window', de: 'Prüfbefehl: Fenster öffnen', en: 'Test command: open window', group: { de: 'Prüfung', en: 'Test' }, run: () => { openWindow('geoitem', { name: 'aus Befehl' }); } },
  ], 'src/shell/dev');
}
