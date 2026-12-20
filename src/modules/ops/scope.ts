/**
 * Kleine gemeinsame Werte des Operations Mode ohne JSX, damit `commands.ts` sie früh laden kann.
 *
 * `OPS_WINDOW_ONLY`: Gelten Ebenen, Kartenausschnitt und Panel-Vorgaben eines Layouts nur im Operations-Fenster? Seit den
 * fensterlokalen Einstellungen (`OPS_WINDOW_LOCAL`) ja; das Hauptfenster bleibt, wie es ist. Sonst wären es gemeinsame
 * Einstellungen, die beim Beenden zurückgestellt werden. Alle Texte dazu richten sich nach diesem Wert.
 *
 * Anzeigegröße: Faktor auf `appearance.scale`, gilt nur im Operations-Fenster (eine Wand muss aus Entfernung lesbar sein).
 */
import { OPS_WINDOW_LOCAL } from '@/core/settings';
import { SNAPSHOT_KEYS } from './logic';

export const OPS_WINDOW_ONLY: boolean = SNAPSHOT_KEYS.every((k) => (OPS_WINDOW_LOCAL as readonly string[]).includes(k));

export const ZOOM_KEY = 'ops.ui.zoom';
export const ZOOMS = [1, 1.25, 1.5, 1.75, 2] as const;
export const validZoom = (z: unknown): number => (typeof z === 'number' && (ZOOMS as readonly number[]).includes(z) ? z : 1);
export const zoomText = (z: number) => `${Math.round(z * 100)} %`;

/** „CITY · Stadt“, aber nicht „CITY · City“: Name nur, wenn er sich von der Kennung unterscheidet */
export const withName = (label: string, name: string) => (label.toLowerCase() === name.toLowerCase() ? label : `${label} · ${name}`);
