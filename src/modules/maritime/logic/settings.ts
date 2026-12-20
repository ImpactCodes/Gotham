/**
 * Einstellungen des Schiffsradars.
 *
 * Betriebsart: Entscheidung 4 des Nutzers verlangt die eingebettete VesselFinder-Karte als Standard und native Symbole für
 * finnische Gewässer. `DEFAULTS['maritime.mode']` ist aber 'native' und kennt kein „automatisch". Bis dort `'auto'` steht,
 * gilt der freie Schlüssel `maritime.modeAuto` (Standard true): Die Betriebsart folgt dann der Abdeckung des Ausschnitts.
 * Erst eine ausdrückliche Wahl (`setMode('native' | 'embed')`) setzt ihn auf false.
 *
 * Seit SEA2 (18.12.2026) ist die Einbettung **nicht mehr der Standard**: Im WebView2 zeigt sie keine Schiffe (Sandbox → Ursprung
 * `null` → CORS beim Anbieter). „Automatisch" bleibt bei nativen Symbolen; wo sie fehlen, gilt „Keine Abdeckung" mit dem Weg
 * zur Karte von VesselFinder im eigenen Fenster (`openVesselFinder`). Die Einbettung bleibt über `setMode('embed')` wählbar;
 * `setAutoEmbed(true)` stellt das frühere Verhalten von „automatisch" wieder her.
 */
import { bus } from '@/core/bus';
import { getCustom, getSetting, setCustom, setSetting } from '@/core/settings';
import type { BBox } from '@/core/types';
import { coverageFor, isRegionId, regionById } from './coverage';
import type { EmbedRegion, MaritimeMode, MaritimeProvider, VesselCategory } from './types';

export const MODE_AUTO_KEY = 'maritime.modeAuto';
/** „automatisch" wählt die Einbettung, wo native Daten fehlen (bis SEA2 der Standard); Standard jetzt false */
export const AUTO_EMBED_KEY = 'maritime.autoEmbed';
export const INTERPOLATE_KEY = 'maritime.interpolate';
export const EMBED_CONSENT_KEY = 'vesselfinder';

/** Ebenen, deren Ladefunktion Schiffe abruft (`src/layers/maritime.layers.ts`) */
export const VESSEL_LAYERS = [
  'maritime-live', 'maritime-cargo', 'maritime-tanker', 'maritime-passenger', 'maritime-fishing', 'maritime-sailing', 'maritime-density',
] as const;

const redraw = () => { for (const layerId of VESSEL_LAYERS) bus.emit('layers:refresh', { layerId }); };

export type ModeChoice = MaritimeMode | 'auto';

/** Gewählte Betriebsart; 'auto' folgt der Abdeckung */
export const modeChoice = (): ModeChoice => (getCustom<boolean>(MODE_AUTO_KEY, true) ? 'auto' : getSetting('maritime.mode') === 'embed' ? 'embed' : 'native');

/** Wählt „automatisch" die Einbettung, wo native Daten fehlen? Standard: nein (SEA2) */
export const autoEmbed = (): boolean => getCustom<boolean>(AUTO_EMBED_KEY, false);
export function setAutoEmbed(on: boolean): void {
  setCustom(AUTO_EMBED_KEY, !!on);
}

/**
 * Wirksame Betriebsart für einen Ausschnitt. „Automatisch" bleibt nativ (ohne Abdeckung: Zustand `no-coverage`); nur mit
 * `setAutoEmbed(true)` folgt es der Empfehlung der Abdeckung.
 */
export function resolveMode(bbox: BBox): MaritimeMode {
  const choice = modeChoice();
  if (choice !== 'auto') return choice;
  return autoEmbed() ? coverageFor(bbox, currentProvider()).recommended : 'native';
}

export function setMode(mode: ModeChoice): void {
  if (mode !== 'auto' && mode !== 'native' && mode !== 'embed') throw new RangeError(`Unbekannte Betriebsart: ${String(mode)}`);
  setCustom(MODE_AUTO_KEY, mode === 'auto');
  if (mode !== 'auto') setSetting('maritime.mode', mode);
}

/** Anbieter nativer Positionen. Andere Werte (AISHub, VesselFinder-API, BarentsWatch) sind derzeit nicht nutzbar. */
export const currentProvider = (): MaritimeProvider => 'digitraffic';
/** Ist der eingestellte Anbieter ein anderer als der wirksame, nennt die Oberfläche das */
export const configuredProvider = (): string => getSetting('maritime.provider') || 'digitraffic';

/** Kategorienfilter für Karte und Listen; leer = alle */
export function setCategories(categories: VesselCategory[]): void {
  setSetting('maritime.categories', [...new Set(categories)]);
  redraw();
}
export const categoryFilter = (): VesselCategory[] => getSetting('maritime.categories') as VesselCategory[];

/** Positionen zwischen Abrufen weiterrechnen (geschätzte Positionen werden gekennzeichnet) */
export const interpolationOn = (): boolean => getCustom<boolean>(INTERPOLATE_KEY, true);
export function setInterpolate(on: boolean): void {
  setCustom(INTERPOLATE_KEY, on);
  redraw();
}

/** Region der Einbettung; '' oder unbekannt = dem Kartenausschnitt folgen */
export const embedRegionSetting = (): EmbedRegion | null => regionById(getSetting('maritime.embedRegion'));
export function setEmbedRegion(id: string | null): void {
  setSetting('maritime.embedRegion', id && isRegionId(id) ? id : '');
}

/** Zustimmung zum Laden der Drittanbieter-Karte (IP-Adresse und Browserdaten gehen an VesselFinder) */
export const embedConsent = (): boolean => getSetting('privacy.embedConsent')[EMBED_CONSENT_KEY] === true;
export function setEmbedConsent(on: boolean): void {
  setSetting('privacy.embedConsent', { ...getSetting('privacy.embedConsent'), [EMBED_CONSENT_KEY]: on });
}

/** Speicherdauer der Verläufe in Stunden laut Einstellung */
export const retentionSetting = (): number => Math.max(0, Number(getSetting('maritime.retentionHours')) || 0);
