/**
 * Ebenenmenü nach Anforderung 07 und der Vorlage: unten links in der Karte, schwarz, kompakt, zweispaltig fließend.
 * Es zeigt jede registrierte Ebene; Zustand, Zähler und Grund kommen aus der Laufzeit (`useLayer`), nichts ist fest verdrahtet.
 */
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, CircleSlash, Clock, Database, Flame, Info, LoaderCircle, Lock, RefreshCw, Star, TriangleAlert, ZoomIn } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtAgo, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { refreshLayer, setLayer, useLayer, type LayerState } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { setSetting, useSetting } from '@/core/settings';
import { failLabel, useSources } from '@/core/source';
import { openMenu, openView, toastError, type MenuItem } from '@/core/store';
import type { LayerCategory, LayerDef } from '@/core/types';
import { Badge, Button, cx, Icon, KeyValue, Popover, SearchField, Slider, Switch, Tooltip, useNow, type IconType } from '@/ui';
import { Glyph } from './Glyph';
import { usePoiLayerStatus } from '@/modules/address/logic';
import { useEngineValue, useMapUi } from './state';

export const CATEGORIES: { id: LayerCategory; de: string; en: string }[] = [
  { id: 'geopolitics', de: 'Geopolitik', en: 'Geopolitics' },
  { id: 'security', de: 'Sicherheitslage', en: 'Security situation' },
  { id: 'aviation', de: 'Luftfahrt', en: 'Aviation' },
  { id: 'maritime', de: 'Schifffahrt', en: 'Maritime' },
  { id: 'nature', de: 'Natur und Umwelt', en: 'Nature and environment' },
  { id: 'infrastructure', de: 'Wirtschaft und Infrastruktur', en: 'Economy and infrastructure' },
  { id: 'germany', de: 'Deutschland', en: 'Germany' },
  { id: 'own', de: 'Eigene Daten', en: 'Own data' },
];
const FAVORITES = '$favorites';
const ACTIVE = '$active';

type T = ReturnType<typeof useT>;
/** Zustand einer Ebene für die Anzeige. `stale`: Daten sind da, stammen aber nicht aus dem letzten Abruf oder sind überfällig. */
export type ShownStatus = 'off' | 'loading' | 'ok' | 'empty' | 'error' | 'blocked' | 'zoom' | 'stale';
export interface Shown { status: ShownStatus; label: string; reason?: string; icon?: IconType }

/** Liest den Zustand einer Ebene so aus, wie ihn Menü, Infofenster und Legende zeigen. */
export function showState(def: LayerDef, st: LayerState, on: boolean, clock: number, t: T): Shown {
  // Die Uhr der Oberfläche tickt nur alle 30 s; ein Abruf danach liegt sonst scheinbar in der Zukunft
  const now = Math.max(clock, st.fetchedAt ?? 0);
  if (!on || st.status === 'off') return { status: 'off', label: t('Aus', 'Off') };
  if (st.status === 'blocked') {
    const reason = st.note ? t.bi(st.note) : st.error ? `${failLabel(st.error.kind)}: ${st.error.message}` : undefined;
    return { status: 'blocked', label: t('Gesperrt', 'Blocked'), reason, icon: Lock };
  }
  if (st.status === 'zoom') return { status: 'zoom', label: t('Zoom nötig', 'Zoom needed'), reason: def.minZoom != null ? t(`Lädt ab Zoomstufe ${def.minZoom}. Bitte näher heranzoomen.`, `Loads from zoom level ${def.minZoom}. Please zoom in.`) : st.note && t.bi(st.note), icon: ZoomIn };
  if (st.status === 'error') {
    const kept = st.total ? t(` Angezeigt wird der letzte Stand${st.fetchedAt ? ` (${fmtAgo(st.fetchedAt, now)})` : ''}.`, ` Showing the last state${st.fetchedAt ? ` (${fmtAgo(st.fetchedAt, now)})` : ''}.`) : '';
    return { status: 'error', label: t('Fehler', 'Error'), reason: `${st.error ? `${failLabel(st.error.kind)}: ${st.error.message}` : t('Abruf fehlgeschlagen', 'Request failed')}${kept}`, icon: TriangleAlert };
  }
  if (st.status === 'loading') return { status: 'loading', label: t('Lädt', 'Loading'), icon: LoaderCircle };
  // Überfällig: seit mehr als drei Intervallen (mindestens fünf Minuten) kein erfolgreicher Abruf
  const overdue = !st.historic && def.refreshSec > 0 && !!st.fetchedAt && now - st.fetchedAt > Math.max(3 * def.refreshSec * 1000, 300_000);
  if (st.stale || overdue) {
    return {
      status: 'stale', label: t('Veraltet', 'Stale'), icon: Clock,
      reason: st.stale
        ? t(`Die Daten stammen aus einem früheren Abruf${st.fetchedAt ? ` (${fmtAgo(st.fetchedAt, now)})` : ''}.`, `The data comes from an earlier request${st.fetchedAt ? ` (${fmtAgo(st.fetchedAt, now)})` : ''}.`)
        : t(`Letzter erfolgreicher Abruf ${fmtAgo(st.fetchedAt, now)}; fällig wäre er alle ${every(def.refreshSec, t)}.`, `Last successful request ${fmtAgo(st.fetchedAt, now)}; it is due every ${every(def.refreshSec, t)}.`),
    };
  }
  if (st.status === 'empty') return { status: 'empty', label: t('Leer', 'Empty'), reason: st.note ? t.bi(st.note) : undefined, icon: CircleSlash };
  return { status: 'ok', label: st.historic ? t('Aus dem Verlauf', 'From history') : 'OK' };
}

const every = (sec: number, t: T) => (sec < 90 ? `${Math.round(sec)} s` : sec < 5400 ? `${Math.round(sec / 60)} min` : sec < 172_800 ? `${Math.round(sec / 3600)} h` : t(`${Math.round(sec / 86_400)} Tage`, `${Math.round(sec / 86_400)} days`));
const QUALITY: Record<LayerDef['quality'], [string, string]> = {
  official: ['Amtlich', 'Official'], research: ['Forschung und Institutionen', 'Research and institutions'], media: ['Medienberichte', 'Media reports'],
  community: ['Gemeinschaft, freiwillig gepflegt', 'Community, volunteer-maintained'], derived: ['Abgeleitet (Modell oder Berechnung)', 'Derived (model or computation)'],
};

/** Hat die Ebene zählbare Objekte? Rasterebenen und eigene Zeichner haben keine. */
const countable = (def: LayerDef) => def.render !== 'raster' && def.render !== 'custom';

function toggleFavorite(id: string, favorites: string[]) {
  setSetting('map.layerFavorites', favorites.includes(id) ? favorites.filter((x) => x !== id) : [...favorites, id]);
}

/* ── Infofenster einer Ebene ──────────────────────────────────────────── */
function LayerInfo({ def, on, favorite, favorites, now: clock }: { def: LayerDef; on: boolean; favorite: boolean; favorites: string[]; now: number }) {
  const t = useT();
  const st = useLayer(def.id);
  const engine = useMapUi((s) => s.engine);
  const drawn = useEngineValue((s) => s.layers[def.id], undefined);
  const heat = useEngineValue((s) => s.heat.includes(def.id), false);
  const opacity = useSetting('map.layerOpacity');
  const clustering = useSetting('map.clustering');
  const sources = useSources((s) => s.byId);
  // Herkunft der Objekte, soweit die Ebene sie meldet (Einrichtungen und Gewerbe: Overpass-Instanz, Geoapify, Photon-Teilergebnis)
  const poi = usePoiLayerStatus((s) => s[def.id]);
  const [busy, setBusy] = useState(false);
  const shown = showState(def, st, on, clock, t);
  const now = Math.max(clock, st.fetchedAt ?? 0);
  const defs = def.sourceIds.map((id) => ({ id, def: registry.sources.get(id), state: sources[id] }));

  const availability = (() => {
    if (shown.status === 'blocked' || shown.status === 'error' || shown.status === 'zoom') return `${shown.label}${shown.reason ? `: ${shown.reason}` : ''}`;
    const missing = defs.filter((s) => s.state?.missingSecrets.length);
    if (missing.length) return t(`Schlüssel fehlt: ${missing.map((s) => s.def?.name ?? s.id).join(', ')}`, `Key missing: ${missing.map((s) => s.def?.name ?? s.id).join(', ')}`);
    const off = defs.filter((s) => s.state && !s.state.enabled);
    if (off.length) return t(`Im Quellenmanager deaktiviert: ${off.map((s) => s.def?.name ?? s.id).join(', ')}`, `Disabled in the source manager: ${off.map((s) => s.def?.name ?? s.id).join(', ')}`);
    const closed = defs.find((s) => s.def?.access === 'unavailable');
    if (closed) return closed.def?.accessNote ? t.bi(closed.def.accessNote) : t('Nicht verfügbar', 'Not available');
    if (!def.sourceIds.length) return t('Lokal, ohne Netz nutzbar', 'Local, works without network');
    return defs.some((s) => s.def?.access === 'key') ? t('Verfügbar mit eigenem Schlüssel', 'Available with your own key') : t('Frei verfügbar, ohne Schlüssel', 'Freely available, no key needed');
  })();

  const update = def.refreshSec > 0
    ? t(`alle ${every(def.refreshSec, t)}`, `every ${every(def.refreshSec, t)}`)
    : def.sourceIds.length ? t('einmal beim Einschalten', 'once when switched on') : t('bei jeder Änderung', 'on every change');
  const time = def.timeless ? t('Zeitlos: bleibt in der historischen Ansicht unverändert', 'Timeless: stays unchanged in the historical view')
    : [def.timeFiltered ? t('folgt dem Zeitraum', 'follows the time range') : t('zeigt den aktuellen Stand', 'shows the current state'),
      def.persist ? t('Verlauf wird gespeichert', 'history is stored') : t('kein Verlauf', 'no history')].join(' · ');
  const licenses = [...new Set(defs.map((s) => s.def?.license).filter(Boolean))].join(' · ');
  // Wie die Objekte auf der Karte stehen: einzeln (z. B. Webcams, Wunsch des Nutzers vom 19.12.) oder beim Herauszoomen gruppiert
  const farScaled = st.items.length > 0 && typeof (st.items[0].props as { farScale?: unknown } | undefined)?.farScale === 'number';
  const display = def.render !== 'point' ? null
    : heat ? t('Als Heatmap (Umschalter unten)', 'As a heatmap (switch below)')
    : def.cluster === false
      ? [t('Jedes Objekt einzeln an seinem Ort, nie zu Gruppen zusammengefasst', 'Every object individually at its location, never combined into groups'),
        farScaled ? t('weit herausgezoomt kleinere Symbole, volle Größe ab Zoom 8', 'smaller symbols when zoomed far out, full size from zoom 8') : null].filter(Boolean).join(' · ')
    : clustering ? t('Beim Herauszoomen zu Gruppen mit Anzahl zusammengefasst (Kartenoptionen, „Marker gruppieren“)', 'Combined into groups with a count when zoomed out (map options, “Cluster markers”)')
    : t('Einzeln; das Gruppieren ist ausgeschaltet (Kartenoptionen, „Marker gruppieren“)', 'Individually; grouping is switched off (map options, “Cluster markers”)');

  return (
    <div className="mp-info">
      <header>
        <Glyph name={def.icon} color={def.color} />
        <strong>{t.bi(def)}</strong>
        <Tooltip content={favorite ? t('Aus den Favoriten entfernen', 'Remove from favourites') : t('Zu den Favoriten', 'Add to favourites')}>
          <button type="button" className={cx('mp-info-fav', favorite && 'is-on')} aria-pressed={favorite} aria-label={t('Favorit', 'Favourite')} onClick={() => toggleFavorite(def.id, favorites)}><Icon icon={Star} /></button>
        </Tooltip>
      </header>
      <p className="ui-selectable">{t.bi(def.description)}</p>
      <KeyValue items={[
        {
          label: t('Quelle', 'Source'),
          value: defs.length ? (
            <span className="mp-info-sources">
              {defs.map((s) => (s.def
                ? <button key={s.id} type="button" className="ui-link" onClick={() => void openExternal(s.def!.homepage)}>{s.def.name}</button>
                : <span key={s.id} className="ui-mono">{s.id}</span>))}
            </span>
          ) : t('Lokale Datenbank', 'Local database'),
        },
        ...(on && poi?.origin ? [{
          label: t('Herkunft', 'Origin'),
          value: (
            <span className="mp-info-origin">
              {t.bi(poi.origin.label)}
              {poi.origin.partial && <Badge tone="warn" title={poi.subset.length ? t('Nur ein Teil der Objekte (die nächsten je Abruf), weitere sind möglich.', 'Only part of the objects (the nearest per request), more are possible.') : t('Nicht vollständig: Teilausfall oder Höchstzahl der Antwort erreicht.', 'Incomplete: partial outage or response limit reached.')}>{t('Teilergebnis', 'partial result')}</Badge>}
              {poi.origin.fromCache && <Badge tone="neutral" icon={Clock}>{t('Zwischenspeicher', 'cache')}</Badge>}
            </span>
          ),
        }] : []),
        {
          label: t('Aktualisierung', 'Update'),
          value: <>{update}{on && st.fetchedAt ? <span className="ui-faint">{t(`· zuletzt ${fmtAgo(st.fetchedAt, now)}`, `· last ${fmtAgo(st.fetchedAt, now)}`)}</span> : null}{shown.status === 'stale' && <Badge tone="warn" icon={Clock} title={shown.reason}>{shown.label}</Badge>}</>,
        },
        { label: t('Abdeckung', 'Coverage'), value: t.bi(def.coverage) },
        ...(display ? [{ label: t('Darstellung', 'Display'), value: display }] : []),
        { label: t('Verfügbarkeit', 'Availability'), value: <span className={cx(shown.status === 'error' && 'mp-t-critical', (shown.status === 'blocked' || shown.status === 'zoom') && 'mp-t-warn')}>{availability}</span> },
        { label: t('Datenqualität', 'Data quality'), value: def.sourceIds.length ? t(...QUALITY[def.quality]) : t('Eigene Angaben, nicht fremd geprüft', 'Your own entries, not externally verified') },
        { label: t('Lizenz', 'Licence'), value: licenses || def.attribution ? <>{licenses}{def.attribution && <span className="ui-faint">{licenses ? '· ' : ''}{def.attribution}</span>}</> : def.sourceIds.length ? null : t('Eigene Daten', 'Your own data') },
        { label: t('Zeit', 'Time'), value: time },
        ...(on && countable(def) && st.status !== 'blocked' && st.status !== 'zoom' ? [{
          label: t('Objekte', 'Objects'), mono: true,
          value: <>{t(`${fmtNum(st.visible)} im Ausschnitt · ${fmtNum(st.total)} geladen`, `${fmtNum(st.visible)} in view · ${fmtNum(st.total)} loaded`)}{drawn?.truncated && <Badge tone="warn" title={t('Die Obergrenze je Ebene ist erreicht (Einstellungen, Leistung). Objekte im Ausschnitt haben Vorrang.', 'The per-layer limit is reached (settings, performance). Objects in view take priority.')}>{t(`${fmtNum(drawn.drawn)} gezeichnet`, `${fmtNum(drawn.drawn)} drawn`)}</Badge>}</>,
        }] : []),
        ...(on && st.fetchedAt ? [{ label: t('Abgerufen', 'Retrieved'), mono: true, value: fmtDateTime(st.fetchedAt) }] : []),
        ...(drawn?.error ? [{ label: t('Zeichenfehler', 'Draw error'), value: <span className="mp-t-critical">{drawn.error}</span> }] : []),
      ]} />
      <footer>
        <Button
          size="sm" icon={RefreshCw} loading={busy} disabled={!on} tooltip={on ? t('Jetzt neu abrufen', 'Fetch again now') : t('Erst einschalten', 'Switch on first')}
          onClick={() => { setBusy(true); void refreshLayer(def.id).catch((e) => { if (e?.name !== 'SourceError') toastError(t('Abruf fehlgeschlagen', 'Request failed'), e); }).finally(() => setBusy(false)); }}
        >{t('Aktualisieren', 'Refresh')}</Button>
        {def.render === 'point' && engine && <Switch checked={heat} onChange={(v) => engine.setHeatmap(def.id, v)} label={t('Heatmap', 'Heatmap')} />}
        {registry.views.has('sources') && def.sourceIds.length > 0 && (
          <Button
            size="sm" variant="ghost" icon={Database}
            tooltip={t(`Quellenmanager mit „${defs[0].def?.name ?? defs[0].id}“ öffnen`, `Open the source manager at “${defs[0].def?.name ?? defs[0].id}”`)}
            onClick={() => { void import('@/modules/datasources/state').then((m) => m.openSources({ select: def.sourceIds[0] }), () => openView('sources')); }}
          >{t('Quellenmanager', 'Source manager')}</Button>
        )}
      </footer>
      {def.render !== 'custom' && (
        <Slider
          label={t('Deckkraft', 'Opacity')} min={0.2} max={1} step={0.05} value={opacity[def.id] ?? 1} defaultValue={1} format={(v) => `${Math.round(v * 100)} %`}
          onChange={(v) => setSetting('map.layerOpacity', { ...opacity, [def.id]: v })}
        />
      )}
    </div>
  );
}

/* ── Chip einer Ebene ─────────────────────────────────────────────────── */
/*
 * Gekürzte Namen (Auslassungszeichen) bekommen den vollen Namen als Kurzinfo. Ob ein Name gekürzt ist, hängt von der Breite
 * des Menüs, vom Zustandssymbol und von der Schrift ab; ein gemeinsamer Beobachter prüft es bei jeder Größenänderung.
 */
const clipChecks = new WeakMap<Element, () => void>();
let clipObserver: ResizeObserver | null = null;
const isClipped = (el: HTMLElement) => el.scrollWidth > el.clientWidth + 1;
/** `look`: alles, was die Breite des Textes ändert, ohne die Größe des Kastens zu ändern (Name, fett, Symbol) */
function useClipped(look: string): [(el: HTMLElement | null) => (() => void) | undefined, boolean] {
  const [clipped, setClipped] = useState(false);
  const node = useRef<HTMLElement | null>(null);
  const attach = useCallback((el: HTMLElement | null) => {
    node.current = el;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    clipObserver ??= new ResizeObserver((entries) => { for (const e of entries) clipChecks.get(e.target)?.(); });
    clipChecks.set(el, () => setClipped(isClipped(el)));
    clipObserver.observe(el);
    return () => { clipObserver?.unobserve(el); clipChecks.delete(el); if (node.current === el) node.current = null; };
  }, []);
  useLayoutEffect(() => { if (node.current) setClipped(isClipped(node.current)); }, [look]);
  return [attach, clipped];
}

interface ChipProps { def: LayerDef; on: boolean; favorite: boolean; favorites: string[]; now: number; onInfo: (def: LayerDef, anchor: HTMLElement) => void; infoOpen: boolean }

const LayerChip = memo(function LayerChip({ def, on, favorite, favorites, now, onInfo, infoOpen }: ChipProps) {
  const t = useT();
  const st = useLayer(def.id);
  const truncated = useEngineValue((s) => !!s.layers[def.id]?.truncated, false);
  const heat = useEngineValue((s) => s.heat.includes(def.id), false);
  const name = t.bi(def);
  const shown = showState(def, st, on, now, t);
  const [label, clipped] = useClipped(`${name}|${on}|${shown.status}|${heat}`);
  const counted = on && countable(def) && (st.total > 0 || shown.status === 'ok' || shown.status === 'empty' || shown.status === 'stale');
  const state = on
    ? [shown.status === 'ok' ? null : `${shown.label}${shown.reason ? `: ${shown.reason}` : ''}`, truncated ? t('Nicht alle Objekte sind gezeichnet (Obergrenze erreicht).', 'Not all objects are drawn (limit reached).') : null].filter(Boolean).join(' ')
    : '';
  // Gekürzter Name: voller Name zuerst, darunter der Zustand
  const tip = clipped ? <span className="mp-chip-tip"><b>{name}</b>{state && <span>{state}</span>}</span> : state;

  const menu = (): MenuItem[] => {
    const engine = useMapUi.getState().engine;
    return [
      { label: on ? t('Ausschalten', 'Switch off') : t('Einschalten', 'Switch on'), checked: on, run: () => setLayer(def.id, !on) },
      { label: t('Aktualisieren', 'Refresh'), icon: RefreshCw, disabled: !on, run: () => void refreshLayer(def.id).catch(() => undefined) },
      ...(def.render === 'point' && engine ? [{ label: t('Als Heatmap zeigen', 'Show as heatmap'), icon: Flame, checked: heat, run: () => engine.setHeatmap(def.id, !heat) }] : []),
      { label: t('Favorit', 'Favourite'), icon: Star, checked: favorite, run: () => toggleFavorite(def.id, favorites) },
    ];
  };

  const chip = (
    <button
      type="button" className={cx('mp-chip', on && 'is-on', `st-${shown.status}`)} aria-pressed={on} data-layer={def.id}
      aria-label={on && shown.status !== 'ok' ? `${name}, ${shown.label}` : name} onClick={() => setLayer(def.id, !on)}
    >
      <span ref={label} className="mp-chip-label">{name}</span>
      {on && shown.icon && <Icon icon={shown.icon} size="sm" className={shown.status === 'loading' ? 'ui-spin' : undefined} />}
      {on && heat && shown.status !== 'loading' && <Icon icon={Flame} size="sm" />}
    </button>
  );
  return (
    <span className="mp-chip-group" onContextMenu={(e) => openMenu(e, menu())}>
      {/* immer im Tooltip: Ein Wechsel des Elements an dieser Stelle baute den Knopf neu (Fokus ginge verloren) */}
      <Tooltip content={tip} placement="top-start">{chip}</Tooltip>
      <button
        type="button" className={cx('mp-chip-info', infoOpen && 'is-open')} aria-label={t(`Informationen zu ${name}`, `About ${name}`)} aria-haspopup="dialog" aria-expanded={infoOpen}
        onClick={(e) => onInfo(def, e.currentTarget)}
      ><Icon icon={Info} /></button>
      {counted && (
        <span className="mp-chip-count" aria-label={t(`${st.visible} sichtbar, ${st.total} geladen`, `${st.visible} visible, ${st.total} loaded`)} title={t('im Ausschnitt sichtbar / insgesamt geladen', 'visible in view / loaded in total')}>
          {fmtNum(st.visible)}/{fmtNum(st.total)}{truncated ? '+' : ''}
        </span>
      )}
    </span>
  );
});

/* ── Menü ─────────────────────────────────────────────────────────────── */
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss');

export function LayerMenu() {
  const t = useT();
  const open = useSetting('map.layerPanelOpen');
  const active = useSetting('map.activeLayers');
  const favorites = useSetting('map.layerFavorites');
  const collapsed = useSetting('map.collapsedCategories');
  const now = useNow(30_000);
  const [query, setQuery] = useState('');
  const [info, setInfo] = useState<{ def: LayerDef; anchor: HTMLElement } | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLElement>(null);
  const inside = useRef(false);

  /*
   * Eine Ebene, die im Abschnitt „Aktiv" ausgeschaltet wird, bleibt dort stehen, solange Zeiger oder Fokus im Menü sind:
   * Sonst verschwände der Chip unter dem Zeiger, die Nachbarn rückten nach und der Tastaturfokus ginge verloren.
   */
  const [seen, setSeen] = useState(active);
  const [kept, setKept] = useState<string[]>([]);
  if (seen !== active) {
    setSeen(active);
    // Nur bei Bedienung im Menü selbst; von außen ausgeschaltete Ebenen (Palette, gespeicherter Ausschnitt) verschwinden sofort
    const here = inside.current || !!menu.current?.contains(document.activeElement);
    setKept([...kept.filter((id) => !active.includes(id)), ...(here ? seen.filter((id) => !active.includes(id) && !kept.includes(id)) : [])]);
  }
  const release = (el: HTMLElement) => { if (!inside.current && !el.contains(document.activeElement)) setKept((k) => (k.length ? [] : k)); };

  // Die Registry steht nach dem Start fest; die Liste entsteht einmal je Einbau des Menüs
  const all = useMemo(() => [...registry.layers.values()], []);
  const activeSet = useMemo(() => new Set(active), [active]);
  const words = norm(query).split(/\s+/).filter(Boolean);
  const matches = (def: LayerDef) => {
    if (!words.length) return true;
    const hay = norm(`${def.de} ${def.en} ${def.id} ${def.sourceIds.map((id) => registry.sources.get(id)?.name ?? id).join(' ')} ${CATEGORIES.find((c) => c.id === def.category)?.de ?? ''} ${CATEGORIES.find((c) => c.id === def.category)?.en ?? ''}`);
    return words.every((w) => hay.includes(w));
  };
  const hits = all.filter(matches);
  // Oben steht, was gerade eingeschaltet ist, samt Zählern; darunter Favoriten und die Kategorien 07.1 bis 07.8
  const groups = [
    { id: ACTIVE, title: t('Aktiv', 'Active'), layers: hits.filter((d) => activeSet.has(d.id) || kept.includes(d.id)), total: all.filter((d) => activeSet.has(d.id) || kept.includes(d.id)) },
    { id: FAVORITES, title: t('Favoriten', 'Favourites'), layers: hits.filter((d) => favorites.includes(d.id)), total: all.filter((d) => favorites.includes(d.id)) },
    ...CATEGORIES.map((c) => ({ id: c.id as string, title: t(c.de, c.en), layers: hits.filter((d) => d.category === c.id), total: all.filter((d) => d.category === c.id) })),
  ].filter((g) => g.total.length > 0 && (!words.length || g.layers.length > 0));

  const toggleGroup = (id: string) => setSetting('map.collapsedCategories', collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id]);
  const onInfo = (def: LayerDef, anchor: HTMLElement) => setInfo((cur) => (cur?.def.id === def.id ? null : { def, anchor }));
  const activeCount = all.filter((d) => activeSet.has(d.id)).length;

  const groupMenu = (g: (typeof groups)[number]): MenuItem[] => [
    { label: t('Alle einschalten', 'Switch all on'), run: () => setSetting('map.activeLayers', [...new Set([...active, ...g.total.map((d) => d.id)])]) },
    { label: t('Alle ausschalten', 'Switch all off'), run: () => setSetting('map.activeLayers', active.filter((id) => !g.total.some((d) => d.id === id))) },
  ];

  return (
    <section
      ref={menu} className={cx('mp-layers', !open && 'is-closed')} aria-label={t('Ebenen', 'Layers')}
      onPointerEnter={() => { inside.current = true; }} onPointerLeave={(e) => { inside.current = false; release(e.currentTarget); }}
      onBlur={(e) => { const el = e.currentTarget; requestAnimationFrame(() => release(el)); }}
    >
      <button type="button" className="mp-layers-head" aria-expanded={open} aria-controls="mp-layers-body" onClick={() => setSetting('map.layerPanelOpen', !open)}>
        <span className="mp-layers-title">{t('Ebenen', 'Layers')}<Icon icon={open ? ChevronDown : ChevronRight} size="sm" /></span>
        <span className="mp-layers-sum" title={t('aktive / registrierte Ebenen', 'active / registered layers')}>{activeCount}/{all.length}</span>
      </button>
      {open && (
        <>
          <SearchField className="mp-layers-search" value={query} onChange={setQuery} label={t('Ebene suchen', 'Search layers')} placeholder={t('Ebene oder Quelle suchen', 'Search layer or source')} />
          <div id="mp-layers-body" ref={body} className="mp-layers-body" tabIndex={-1}>
            {groups.map((g) => {
              const shut = !words.length && collapsed.includes(g.id);
              const on = g.total.filter((d) => activeSet.has(d.id)).length;
              return (
                <section key={g.id} className="mp-cat">
                  <button type="button" className="mp-cat-head" aria-expanded={!shut} onClick={() => toggleGroup(g.id)} onContextMenu={g.id === FAVORITES || g.id === ACTIVE ? undefined : (e) => openMenu(e, groupMenu(g))}>
                    <Icon icon={shut ? ChevronRight : ChevronDown} size="sm" />
                    {g.id === FAVORITES ? <Icon icon={Star} size="sm" className="mp-cat-star" /> : g.id === ACTIVE ? <i className="mp-cat-dot is-active" /> : <i className="mp-cat-dot" style={{ background: `var(--cat-${g.id})` }} />}
                    <span className="mp-cat-title">{g.title}</span>
                    <span className="mp-cat-count">{g.id === ACTIVE ? on : `${on}/${g.total.length}`}</span>
                  </button>
                  {!shut && (
                    <div className="mp-chips">
                      {g.layers.map((def) => (
                        <LayerChip
                          key={def.id} def={def} on={activeSet.has(def.id)} favorite={favorites.includes(def.id)} favorites={favorites} now={now}
                          onInfo={onInfo} infoOpen={info?.def.id === def.id}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
            {!all.length && <p className="mp-layers-note">{t('In diesem Build ist keine Kartenebene registriert.', 'No map layer is registered in this build.')}</p>}
            {all.length > 0 && !groups.length && <p className="mp-layers-note">{t(`Keine Ebene passt zu „${query.trim()}“.`, `No layer matches “${query.trim()}”.`)}</p>}
          </div>
        </>
      )}
      {info && (
        <Popover anchor={() => (info.anchor.isConnected ? info.anchor : body.current)} onClose={() => setInfo(null)} placement="right-start" label={t(`Informationen zu ${t.bi(info.def)}`, `About ${t.bi(info.def)}`)} className="mp-info-pop">
          <LayerInfo def={info.def} on={activeSet.has(info.def.id)} favorite={favorites.includes(info.def.id)} favorites={favorites} now={now} />
        </Popover>
      )}
    </section>
  );
}
