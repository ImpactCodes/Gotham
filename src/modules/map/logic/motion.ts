/**
 * Flüssige Positionsübergänge für bewegliche Objekte (Anforderung 14).
 *
 * Vereinbarung mit den Ebenen (Flugzeuge, Schiffe): Die Ebene setzt `cluster: false`. Je Objekt gilt
 *   - `props.heading` (Grad, 0 = Nord): Drehung des Symbols
 *   - `props.estimated === true`: Die Ebene meldet eine geschätzte Position; sie wird gekennzeichnet
 *   - `props.extrapolate === true` mit `props.speedMs` (m/s) und `props.heading`: Die Karte rechnet die Position zwischen zwei
 *     Meldungen weiter. `props.positionAt` (ms) ist der Zeitpunkt der Meldung; fehlt er, zählt der Eingang der Daten.
 *     Liegt die Meldung länger als `ESTIMATE_AFTER_MS` zurück, gilt die gezeigte Position als geschätzt.
 * Neue Meldungen werden nicht angesprungen, sondern in `TWEEN_MS` angeglichen.
 *
 * Beweglich (`movesOnMap`) ist eine Ebene nur, wenn ihre Objekte Bewegungsangaben tragen (`speedMs`, `extrapolate`,
 * `positionAt`). `cluster: false` allein reicht nicht: Webcams, Flugplätze oder Wetterpunkte sind ungruppiert, aber ortsfest.
 * Eine Drehung (`heading`) zeichnet die Karte auch ohne Übergänge.
 */
import type { GeoItem, LayerDef } from '@/core/types';
import { destination, distance, lerp, type LngLat } from './geo';

export const TWEEN_MS = 1200;
export const ESTIMATE_AFTER_MS = 20_000;
/** länger wird nicht weitergerechnet: Das Objekt bleibt stehen und ist als geschätzt markiert */
export const MAX_EXTRAPOLATE_MS = 90_000;
/** größere Sprünge werden nicht animiert (Datenfehler, Wechsel der Kennung) */
export const MAX_TWEEN_M = 150_000;

interface Track {
  fix: LngLat; at: number;
  heading: number | null; speed: number | null; extrapolate: boolean; estimated: boolean;
  from: LngLat | null; tweenStart: number;
  shown: LngLat; shownEst: boolean;
}
export interface Moved { id: string; position: LngLat; estimated: boolean }

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Trägt das Objekt eine gemeldete Bewegung (Geschwindigkeit, Freigabe zum Weiterrechnen oder Meldezeit der Position)? */
const reportsMotion = (item: GeoItem): boolean => {
  const p = item.props;
  return !!p && (finite(p.speedMs) || p.extrapolate === true || finite(p.positionAt));
};

/**
 * Bekommt die Ebene flüssige Übergänge (Mover, Kennzeichnung „geschätzt“)? Nur ungruppierte Punktebenen ohne Heatmap,
 * deren Objekte sich bewegen. `hadMover`: Die Ebene hatte schon Übergänge; dann bleibt sie beweglich, auch wenn eine
 * Lieferung gerade keine Bewegungsangabe enthält (sonst würde sie neu aufgebaut und flackerte).
 */
export function movesOnMap(def: Pick<LayerDef, 'render' | 'cluster'>, items: readonly GeoItem[], opts: { heat?: boolean; hadMover?: boolean } = {}): boolean {
  if (def.render !== 'point' || def.cluster !== false || opts.heat) return false;
  return !!opts.hadMover || items.some(reportsMotion);
}

export class Mover {
  private tracks = new Map<string, Track>();

  get size() { return this.tracks.size; }
  clear() { this.tracks.clear(); }

  /** Neue Lieferung einer Ebene übernehmen. Liefert true, wenn danach etwas in Bewegung ist. */
  update(items: GeoItem[], now: number): boolean {
    const seen = new Set<string>();
    for (const item of items) {
      seen.add(item.id);
      const fix: LngLat = [item.lon, item.lat];
      const p = item.props ?? {};
      const heading = finite(p.heading) ? p.heading : finite(p.track) ? p.track : null;
      const speed = finite(p.speedMs) && p.speedMs > 0 ? p.speedMs : null;
      const extrapolate = p.extrapolate === true && heading != null && speed != null;
      const at = finite(p.positionAt) ? Math.min(p.positionAt, now) : now;
      const old = this.tracks.get(item.id);
      if (!old) {
        this.tracks.set(item.id, { fix, at, heading, speed, extrapolate, estimated: p.estimated === true, from: null, tweenStart: 0, shown: fix, shownEst: p.estimated === true });
        continue;
      }
      const moved = old.fix[0] !== fix[0] || old.fix[1] !== fix[1];
      if (moved || old.at !== at) {
        const jump = distance(old.shown, fix) > MAX_TWEEN_M;
        old.from = jump ? null : old.shown;
        old.tweenStart = now;
        if (jump) old.shown = fix;
      }
      Object.assign(old, { fix, at, heading, speed, extrapolate, estimated: p.estimated === true });
    }
    for (const id of this.tracks.keys()) if (!seen.has(id)) this.tracks.delete(id);
    return this.active(now);
  }

  private target(t: Track, now: number): { position: LngLat; estimated: boolean } {
    if (!t.extrapolate) return { position: t.fix, estimated: t.estimated };
    const age = Math.max(0, now - t.at);
    return {
      position: destination(t.fix, (t.speed! * Math.min(age, MAX_EXTRAPOLATE_MS)) / 1000, t.heading!),
      estimated: t.estimated || age > ESTIMATE_AFTER_MS,
    };
  }

  /** Ist zum Zeitpunkt `now` noch etwas zu bewegen? */
  active(now: number): boolean {
    for (const t of this.tracks.values()) {
      if (t.from && now - t.tweenStart < TWEEN_MS) return true;
      if (t.extrapolate && now - t.at < MAX_EXTRAPOLATE_MS + TWEEN_MS) return true;
    }
    return false;
  }

  /** Positionen zum Zeitpunkt `now`; zurück kommen nur Objekte, deren Anzeige sich geändert hat. */
  frame(now: number): Moved[] {
    const out: Moved[] = [];
    for (const [id, t] of this.tracks) {
      const goal = this.target(t, now);
      let position = goal.position;
      if (t.from) {
        const k = (now - t.tweenStart) / TWEEN_MS;
        if (k >= 1) t.from = null;
        else position = lerp(t.from, goal.position, k * k * (3 - 2 * k)); // weiches An- und Auslaufen
      }
      if (position[0] === t.shown[0] && position[1] === t.shown[1] && goal.estimated === t.shownEst) continue;
      t.shown = position;
      t.shownEst = goal.estimated;
      out.push({ id, position, estimated: goal.estimated });
    }
    return out;
  }

  /** zuletzt angezeigter Ort */
  position = (id: string): LngLat | undefined => this.tracks.get(id)?.shown;
  estimated = (id: string): boolean => this.tracks.get(id)?.shownEst ?? false;
}
