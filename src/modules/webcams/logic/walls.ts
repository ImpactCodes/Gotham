/** Kamerawände, Favoriten und eigene Kameras in der lokalen Datenbank */
import { useEffect, useState } from 'react';
import { bus } from '@/core/bus';
import { db } from '@/core/db';
import { isVideoId } from '@/modules/tv/logic/youtube';
import { redrawCamera } from './catalog';
import type { CameraKind } from './types';

export const WALL_LAYOUTS = [1, 2, 4, 6, 9, 16] as const;
export type WallLayout = (typeof WALL_LAYOUTS)[number];
export interface CameraWall { id: string; name: string; layout: WallLayout; slots: (string | null)[]; updatedAt: number }

/** Bringt die Belegung auf genau `layout` Plätze; jede Kamera kommt höchstens einmal vor. */
export function fitSlots(slots: readonly unknown[], layout: WallLayout): (string | null)[] {
  const seen = new Set<string>();
  return Array.from({ length: layout }, (_, i) => {
    const id = slots[i];
    if (typeof id !== 'string' || !id || seen.has(id)) return null;
    seen.add(id);
    return id;
  });
}
/** Kamera auf einen Platz ziehen; war sie schon in der Wand, tauschen beide Plätze. */
export function placeCamera(slots: readonly (string | null)[], target: number, cameraId: string): (string | null)[] {
  const next = [...slots];
  if (target < 0 || target >= next.length) return next;
  const from = next.indexOf(cameraId);
  if (from >= 0) next[from] = next[target];
  next[target] = cameraId;
  return next;
}

interface WallRow { id: string; name: string; layout: number; slots_json: unknown; updated_at: number }
const toWall = (r: WallRow): CameraWall => {
  const layout = WALL_LAYOUTS.find((l) => l === r.layout) ?? 4;
  return { id: r.id, name: r.name, layout, slots: fitSlots(Array.isArray(r.slots_json) ? r.slots_json : [], layout), updatedAt: r.updated_at };
};

export const walls = {
  async list(): Promise<CameraWall[]> {
    return (await db.list<WallRow>('camera_walls', { orderBy: [{ col: 'name' }] })).map(toWall);
  },
  async save(w: { id?: string; name: string; layout: WallLayout; slots: readonly (string | null)[] }): Promise<CameraWall> {
    const name = w.name.trim();
    if (!name) throw new Error('Die Kamerawand braucht einen Namen.');
    return toWall(await db.save<WallRow>('camera_walls', {
      ...(w.id ? { id: w.id } : {}), name, layout: w.layout, slots_json: fitSlots(w.slots, w.layout), updated_at: Date.now(),
    }));
  },
  remove: (id: string) => db.remove('camera_walls', id),
};

const NONE: ReadonlySet<string> = new Set();
export async function listFavorites(): Promise<Set<string>> {
  return new Set((await db.list<{ webcam_id: string }>('webcam_favorites', { limit: 5000 })).map((r) => r.webcam_id));
}
export async function setFavorite(cameraId: string, on: boolean): Promise<void> {
  if (on) await db.save('webcam_favorites', { webcam_id: cameraId, added_at: Date.now() });
  else await db.remove('webcam_favorites', cameraId);
  redrawCamera(cameraId);
}
export function useFavorites(): ReadonlySet<string> {
  const [ids, setIds] = useState(NONE);
  useEffect(() => {
    let alive = true;
    const load = () => void listFavorites().then((s) => { if (alive) setIds(s); }, (e) => console.error('Kamerafavoriten nicht geladen', e));
    load();
    const off = bus.on('data:changed', ({ table }) => { if (table === 'webcam_favorites' || table === '*') load(); });
    return () => { alive = false; off(); };
  }, []);
  return ids;
}

export interface OwnCameraInput {
  id?: string; name: string; lat: number; lon: number; city?: string; country?: string; operator?: string;
  kind: CameraKind; embed: 'image' | 'hls' | 'youtube' | 'none';
  url?: string;                // bei YouTube die Video-Kennung
  pageUrl?: string; refreshSec?: number; license?: string;
  /** nur setzen, wenn der Nutzer die Freigabe bestätigt hat */
  analysisAllowed?: boolean;
}
const isWeb = (u?: string) => { try { return /^https?:$/.test(new URL(u ?? '').protocol); } catch { return false; } };

export async function saveOwnCamera(c: OwnCameraInput): Promise<string> {
  if (!c.name.trim()) throw new Error('Die Kamera braucht einen Namen.');
  if (!(Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180)) throw new Error('Die Koordinaten sind ungültig.');
  if (c.embed === 'youtube' ? !isVideoId(c.url ?? '') : c.embed !== 'none' && !isWeb(c.url)) throw new Error('Die Adresse der Kamera ist ungültig.');
  if (c.pageUrl ? !isWeb(c.pageUrl) : c.embed === 'none') throw new Error('Die Seitenadresse ist ungültig.');
  const row = await db.save<{ id: string }>('webcam_sources', {
    id: c.id ?? `own-${crypto.randomUUID()}`, name: c.name.trim(), lat: c.lat, lon: c.lon, city: c.city ?? null,
    country: c.country ?? null, operator: c.operator ?? null, kind: c.kind, embed_type: c.embed, url: c.url ?? null, page_url: c.pageUrl ?? null,
    refresh_sec: c.refreshSec ?? 60, license: c.license ?? null, analysis_allowed: c.analysisAllowed && c.embed !== 'youtube' ? 1 : 0,
    origin: 'user', enabled: 1,
  });
  redrawCamera();
  return row.id;
}
export async function removeOwnCamera(id: string): Promise<void> {
  await db.remove('webcam_sources', id);
  redrawCamera();
}
