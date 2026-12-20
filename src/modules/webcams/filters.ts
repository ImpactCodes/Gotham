/**
 * Regionen- und Stadtfilter über der geladenen Kameraliste; Panel und Ansicht teilen ihn.
 *
 * Beide stehen in der Einstellung `cams.region`: `"de"` (Region) oder `"de:Berlin"` (Region und Stadt). Im Operations-Fenster
 * gilt sie nur dort (`OPS_WINDOW_LOCAL`); ein Layout belegt so Region und Stadt vor, ohne das Hauptfenster zu ändern.
 */
import { useMemo } from 'react';
import { useT } from '@/core/i18n';
import { setSetting, useSetting } from '@/core/settings';
import type { Option } from '@/ui';
import type { StripItem } from '@/modules/tv/media';
import type { CameraView } from './logic';
import { cityName, inRegion, isRegion, PRIORITY_DE, PRIORITY_INT, REGIONS, type RegionId } from './regions';

export const ALL_CITIES = '*';
const PRIORITY = [...PRIORITY_DE, ...PRIORITY_INT];
const rank = (city: string) => { const i = PRIORITY.indexOf(city); return i < 0 ? PRIORITY.length : i; };

export interface CamFilter { region: RegionId; city: string }

/** Liest `cams.region`; Unbekanntes gilt als Deutschland ohne Stadt. Städtenamen werden wie im Filter vereinheitlicht. */
export function parseCamFilter(value: unknown): CamFilter {
  if (typeof value !== 'string') return { region: 'de', city: ALL_CITIES };
  const at = value.indexOf(':');
  const region = at < 0 ? value : value.slice(0, at);
  const city = at < 0 ? '' : cityName(value.slice(at + 1));
  return { region: isRegion(region) ? region : 'de', city: city || ALL_CITIES };
}
export const camFilterValue = (region: RegionId, city: string): string => (city && city !== ALL_CITIES ? `${region}:${city}` : region);

/** Region und Stadt aus `cams.region`, samt Setzen. Beim Wechsel der Region bleibt die Stadt nur, wenn die Region sie enthält. */
export function useCamFilter(cameras: CameraView[], favorites: ReadonlySet<string>) {
  const saved = useSetting('cams.region');
  const { region, city } = parseCamFilter(saved);
  const set = (r: RegionId, c: string) => setSetting('cams.region', camFilterValue(r, c));
  return {
    region, city,
    setCity: (c: string) => set(region, c),
    setRegion: (r: RegionId) => set(r, city !== ALL_CITIES && cameras.some((c) => cityName(c.city) === city && inRegion(r, c, favorites)) ? city : ALL_CITIES),
    showAll: () => set('all', ALL_CITIES),
  };
}

/** Favoriten zuerst, dann die priorisierten Städte in der Reihenfolge aus 08.3, dann nach Name. */
export function sortCameras(list: CameraView[], favorites: ReadonlySet<string>): CameraView[] {
  return [...list].sort((a, b) =>
    Number(favorites.has(b.id)) - Number(favorites.has(a.id))
    || rank(cityName(a.city)) - rank(cityName(b.city))
    || cityName(a.city).localeCompare(cityName(b.city), 'de')
    || a.name.localeCompare(b.name, 'de'));
}

export function useCameraFilter(cameras: CameraView[], favorites: ReadonlySet<string>, region: RegionId, city: string) {
  const t = useT();
  const inReg = useMemo(() => cameras.filter((c) => inRegion(region, c, favorites)), [cameras, favorites, region]);
  const shown = useMemo(
    () => sortCameras(city === ALL_CITIES ? inReg : inReg.filter((c) => cityName(c.city) === city), favorites),
    [inReg, city, favorites],
  );

  /** Regionen mit Anzahl; ohne Kameras erscheinen nur die drei festen */
  const regions: StripItem[] = useMemo(() => REGIONS
    .map((r) => ({ id: r.id, label: t.bi(r), count: cameras.reduce((n, c) => n + Number(inRegion(r.id, c, favorites)), 0) }))
    .filter((r) => r.count > 0 || r.id === 'all' || r.id === 'fav' || r.id === 'de' || r.id === region), [cameras, favorites, region, t.locale]);

  /** Städte der Region: erst die priorisierten aus 08.3 (auch ohne Kamera, dann gesperrt), danach alle weiteren */
  const cities: Option[] = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of inReg) { const name = cityName(c.city); if (name) counts.set(name, (counts.get(name) ?? 0) + 1); }
    const group = (names: string[], label: string): Option[] => names.map((name) => ({
      value: name, label: name, group: label, count: counts.get(name) ?? 0, disabled: !counts.has(name),
      description: counts.has(name) ? undefined : t('keine geprüfte Kamera', 'no verified camera'),
    }));
    const others = [...counts.keys()].filter((n) => !PRIORITY.includes(n)).sort((a, b) => a.localeCompare(b, 'de'));
    const de = region === 'all' || region === 'fav' || region === 'de' || region === 'europe';
    const int = region !== 'de';
    const list: Option[] = [
      { value: ALL_CITIES, label: t('Alle Städte', 'All cities'), count: inReg.length },
      ...(de ? group(PRIORITY_DE, t('Deutschland, priorisiert', 'Germany, prioritised')) : []),
      ...(int ? group(region === 'all' || region === 'fav' ? PRIORITY_INT : PRIORITY_INT.filter((n) => counts.has(n)), t('International, priorisiert', 'International, prioritised')) : []),
      ...group(others, t('Weitere Orte', 'Other places')),
    ];
    // Eine vorgegebene Stadt (Layout, gespeicherte Wahl) bleibt sichtbar gewählt, auch ohne Kamera in der Region
    if (city !== ALL_CITIES && !list.some((o) => o.value === city)) {
      list.splice(1, 0, { value: city, label: city, group: t('Gewählt', 'Selected'), count: 0, description: t('keine Kamera in dieser Region geladen', 'no camera loaded in this region') });
    }
    return list;
  }, [inReg, region, city, t.locale]);

  return { shown, regions, cities };
}
