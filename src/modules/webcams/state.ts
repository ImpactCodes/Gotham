/** Zustand und Aktionen der Kameraoberflächen: Kamera öffnen, Favoriten, Karte, Kamerawand, Ziehen. */
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { showOnMap } from '@/core/actions';
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { getLayer } from '@/core/layer-runtime';
import { getCustom, getSetting, setCustom, setSetting, useCustom, useSetting } from '@/core/settings';
import { openWindow, toast, toastError } from '@/core/store';
import type { GeoItem } from '@/core/types';
import { hasOpenLayer } from '@/ui';
import {
  fitSlots, imageTime, placeCamera, setFavorite, statusOf, useCatalog, useFavorites, walls, type CameraView, type CameraWall, type WallLayout,
} from './logic';

/* ── Einzelne Kamera ──────────────────────────────────────────────────── */
/** Kamera aus dem Katalog mit Status; `duplicateOf`: Kennung der gezeigten Variante, wenn diese Kamera als Dublette ausgeblendet ist */
export type CameraDetailView = CameraView & { duplicateOf?: string };
/** Kamera samt Status, weiteren Quellen (Dubletten) und Dublettenvermerk aus dem Katalog; null, solange sie nicht geladen ist. */
export function useCamera(id: string | null | undefined): CameraDetailView | null {
  const groups = useCatalog((s) => s.groups);
  const check = useCatalog((s) => (id ? s.checks[id] : undefined));
  const alternatives = useCatalog((s) => (id ? s.alternatives[id] : undefined));
  const duplicateOf = useCatalog((s) => (id ? s.hidden[id] : undefined));
  return useMemo(() => {
    if (!id) return null;
    for (const list of Object.values(groups)) {
      const c = list.find((x) => x.id === id);
      if (c) {
        return {
          ...c, ...(alternatives?.length ? { alternatives } : {}), ...(duplicateOf ? { duplicateOf } : {}),
          status: statusOf(c, check), check, shownImageAt: imageTime(c, check),
        };
      }
    }
    return null;
  }, [groups, check, id, alternatives, duplicateOf]);
}

/** Liest die Kamerakennung aus den Fenster-Props: `{ cameraId }`, ein Kartenobjekt `{ item }` oder `{ id: 'webcam:…' }`. */
export function cameraIdOf(props: unknown): string | null {
  const p = props as { cameraId?: unknown; id?: unknown; item?: { id?: unknown; props?: { cameraId?: unknown } } } | null;
  const raw = p?.cameraId ?? p?.item?.props?.cameraId ?? p?.item?.id ?? p?.id;
  return typeof raw === 'string' && raw ? raw.replace(/^webcam:/, '') : null;
}

/** Öffnet das Detailfenster. Die Fensterkennung ist dieselbe, die die Karte für einen Klick auf das Kamerasymbol vergibt: So entsteht je Kamera nur ein Fenster. */
export const openCamera = (id: string) => { openWindow('webcam', { cameraId: id }, { id: `geo:webcam:${id}` }); };

const CAMERA_LAYERS = ['webcams', 'webcams-finland', 'webcams-london', 'webcams-open', 'webcams-windy'];
/** Kartenobjekt der Kamera: das der Ebene, falls sie geladen ist, sonst eines aus dem Katalog. */
export function cameraGeoItem(c: CameraView): GeoItem {
  const id = `webcam:${c.id}`;
  for (const layer of CAMERA_LAYERS) {
    const hit = getLayer(layer).items.find((i) => i.id === id);
    if (hit) return hit;
  }
  return {
    id, layerId: 'webcams', lat: c.lat, lon: c.lon, title: c.name, summary: [c.city, c.operator].filter(Boolean).join(' · '),
    status: c.status, category: c.kind, country: c.country, region: c.city, eventTime: c.shownImageAt,
    // Ohne Prüfung und ohne Listenabruf gibt es keine Abrufzeit; die Ebene ist dann aus und der Zeitpunkt der Anzeige gilt.
    fetchedAt: c.check?.at ?? c.fetchedAt ?? Date.now(), url: c.pageUrl || undefined,
    sourceId: c.sourceId, sourceName: c.operator || tr('Eigene Kamera', 'Own camera'),
    props: { cameraId: c.id, kind: c.kind, embed: c.embed, license: c.license, analysisAllowed: c.analysisAllowed },
  };
}
export const showCameraOnMap = (c: CameraView) => showOnMap([cameraGeoItem(c)], c.name);

/* Favoriten: Die Oberfläche folgt dem Klick sofort; die Datenbank bestätigt oder der Stern springt mit Meldung zurück. */
const useFavDraft = create<{ ids: Record<string, boolean> }>(() => ({ ids: {} }));
const dropDraft = (id: string) => useFavDraft.setState((s) => { const { [id]: _gone, ...ids } = s.ids; return { ids }; });

export function toggleCameraFavorite(id: string, on: boolean): void {
  useFavDraft.setState((s) => ({ ids: { ...s.ids, [id]: on } }));
  setFavorite(id, on).catch((e: unknown) => {
    dropDraft(id);
    toastError(tr('Favorit nicht gespeichert', 'Favourite not saved'), e);
  });
}
/** Favoriten aus der Datenbank, ergänzt um noch nicht bestätigte Klicks. */
export function useCameraFavorites(): ReadonlySet<string> {
  const saved = useFavorites();
  const draft = useFavDraft((s) => s.ids);
  useEffect(() => {
    for (const [id, on] of Object.entries(draft)) if (saved.has(id) === on) dropDraft(id);
  }, [saved, draft]);
  return useMemo(() => {
    const pending = Object.entries(draft).filter(([id, on]) => saved.has(id) !== on);
    if (!pending.length) return saved;
    const next = new Set(saved);
    for (const [id, on] of pending) { if (on) next.add(id); else next.delete(id); }
    return next;
  }, [saved, draft]);
}

/* ── Dialoge ──────────────────────────────────────────────────────────── */
interface CamUi {
  /** Dialog „Eigene Kamera“: `{}` legt neu an, mit `id` wird bearbeitet */
  own: { id?: string } | null;
  windyKey: boolean;
}
export const useCamUi = create<CamUi>(() => ({ own: null, windyKey: false }));

/* ── Kamerawand ───────────────────────────────────────────────────────── */
const NO_SLOTS: (string | null)[] = [];
const MAX: WallLayout = 16;
export const WALL_GRID: Record<WallLayout, { cols: number; rows: number }> = {
  1: { cols: 1, rows: 1 }, 2: { cols: 2, rows: 1 }, 4: { cols: 2, rows: 2 }, 6: { cols: 3, rows: 2 }, 9: { cols: 3, rows: 3 }, 16: { cols: 4, rows: 4 },
};

/** Arbeitsstand der Wand. Er steht in den Einstellungen und überlebt so Neustart und Fensterwechsel, auch ungespeichert. */
export function useWall() {
  const layout = useSetting('cams.wallLayout');
  const stored = useCustom<(string | null)[]>('cams.wallSlots', NO_SLOTS);
  const wallId = useSetting('cams.activeWall');
  const slots = useMemo(() => fitSlots(stored, layout), [stored, layout]);
  return { layout, slots, wallId };
}

const allSlots = () => fitSlots(getCustom<(string | null)[]>('cams.wallSlots', NO_SLOTS), MAX);
const write = (slots: (string | null)[]) => setCustom('cams.wallSlots', fitSlots(slots, MAX));

export const wall = {
  /** Belegung im aktuellen Layout */
  slots: () => fitSlots(allSlots(), getSetting('cams.wallLayout')),
  /** Plätze jenseits des Layouts bleiben erhalten und kehren beim Vergrößern zurück */
  setLayout: (layout: WallLayout) => setSetting('cams.wallLayout', layout),
  place: (target: number, cameraId: string) => write(placeCamera(allSlots(), target, cameraId)),
  /** Tauscht zwei Plätze, auch mit einem leeren */
  swap(a: number, b: number) {
    const next = allSlots();
    if (a === b || a < 0 || b < 0 || a >= next.length || b >= next.length) return;
    [next[a], next[b]] = [next[b], next[a]];
    write(next);
  },
  clear(index: number) {
    const next = allSlots();
    next[index] = null;
    write(next);
  },
  clearAll() { write([]); },
  /** Legt die Kamera auf den ersten freien Platz. Rückgabe: Platz ab 0, oder -1, wenn das Layout voll ist. */
  add(cameraId: string): number {
    const shown = wall.slots();
    const at = shown.indexOf(cameraId);
    if (at >= 0) return at;
    const free = shown.indexOf(null);
    if (free >= 0) wall.place(free, cameraId);
    return free;
  },
  load(w: CameraWall) {
    write([...w.slots]);
    setSetting('cams.wallLayout', w.layout);
    setSetting('cams.activeWall', w.id);
  },
  /** Speichert den Arbeitsstand; ohne `id` entsteht eine neue Ansicht. */
  async save(name: string, id?: string): Promise<CameraWall> {
    const layout = getSetting('cams.wallLayout');
    const saved = await walls.save({ id, name, layout, slots: wall.slots() });
    setSetting('cams.activeWall', saved.id);
    return saved;
  },
  async remove(id: string) {
    await walls.remove(id);
    if (getSetting('cams.activeWall') === id) setSetting('cams.activeWall', '');
  },
  detach() { setSetting('cams.activeWall', ''); },
};

/** Legt eine Kamera in die Wand und sagt, wo sie liegt. */
export function addToWall(cameraId: string, name: string): void {
  const at = wall.add(cameraId);
  if (at < 0) toast('warn', tr(`Die Kamerawand ist voll (${getSetting('cams.wallLayout')} Plätze). Größeres Layout wählen oder einen Platz leeren.`, `The camera wall is full (${getSetting('cams.wallLayout')} slots). Choose a larger layout or clear a slot.`));
  else toast('ok', tr(`${name}: Platz ${at + 1} der Kamerawand`, `${name}: slot ${at + 1} of the camera wall`));
}

/** Gespeicherte Kameraansichten aus der Datenbank; lädt bei Änderungen neu. */
export function useSavedWalls() {
  const [list, setList] = useState<CameraWall[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => walls.list().then(
      (rows) => { if (alive) { setList(rows); setError(null); setLoaded(true); } },
      (e: unknown) => { if (alive) { setError(e instanceof Error ? e.message : String(e)); setLoaded(true); } },
    );
    void load();
    const off = bus.on('data:changed', ({ table }) => { if (table === 'camera_walls' || table === '*') void load(); });
    return () => { alive = false; off(); };
  }, []);
  return { list, error, loaded };
}

/* ── Ziehen einer Kamera auf einen Platz der Wand ─────────────────────── */
interface CamDrag { id: string; label: string; x: number; y: number; over: number | null; from: number | null }
export const useCamDrag = create<{ drag: CamDrag | null }>(() => ({ drag: null }));

const slotAt = (x: number, y: number): number | null => {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-wall-slot]');
  return el ? Number(el.dataset.wallSlot) : null;
};

/**
 * Beginnt nach einer kleinen Bewegung das Ziehen. Zeigerereignisse statt HTML-Drag-and-drop, weil WebView2 natives Ziehen abfängt.
 * `from`: Platz der Wand, von dem gezogen wird (dann tauschen beide Plätze, auch mit einem leeren).
 */
export function beginCameraDrag(e: React.PointerEvent, cameraId: string, label: string, from: number | null = null): void {
  if (e.button !== 0 || (e.target as HTMLElement).closest('button,input,select,a,iframe')) return;
  const { clientX, clientY } = e;
  let on = false;
  let ghost: HTMLDivElement | null = null;
  const move = (m: PointerEvent) => {
    if (!on && Math.hypot(m.clientX - clientX, m.clientY - clientY) < 7) return;
    if (!on) {
      on = true;
      document.documentElement.classList.add('ui-dragging', 'cam-dragging');
      // Begleitet den Zeiger; im Vollbild eines Elements sitzt er in diesem, sonst wäre er unsichtbar
      ghost = document.createElement('div');
      ghost.className = 'cam-drag-ghost';
      ghost.textContent = label;
      (document.fullscreenElement ?? document.body).append(ghost);
    }
    if (ghost) ghost.style.transform = `translate(${m.clientX + 12}px, ${m.clientY + 12}px)`;
    useCamDrag.setState({ drag: { id: cameraId, label, x: m.clientX, y: m.clientY, over: slotAt(m.clientX, m.clientY), from } });
  };
  const end = (commit: boolean) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', key, true);
    document.documentElement.classList.remove('ui-dragging', 'cam-dragging');
    ghost?.remove();
    const over = useCamDrag.getState().drag?.over ?? null;
    useCamDrag.setState({ drag: null });
    if (!on) return;
    // Der Klick, der unmittelbar auf das Loslassen folgt, soll nichts öffnen; bleibt er aus, verfällt die Sperre sofort
    window.addEventListener('click', swallow, true);
    setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    if (!commit || over === null) return;
    if (from !== null) wall.swap(from, over);
    else wall.place(over, cameraId);
  };
  const swallow = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
  const up = () => end(true);
  const cancel = () => end(false);
  const key = (k: KeyboardEvent) => {
    if (k.key !== 'Escape' || !on || hasOpenLayer()) return;
    k.preventDefault();
    k.stopImmediatePropagation();
    end(false);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', key, true);
}
