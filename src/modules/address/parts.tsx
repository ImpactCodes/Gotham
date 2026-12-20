/** Gemeinsame Bausteine der Adresssuche: Symbole je Kategorie, Anbieterbezeichnungen, Entfernung. */
import {
  Ambulance, Bus, Flame, Fuel, Hospital, Hotel, Pill, Pizza, Sandwich, Shield, ShoppingCart, TrainFront, Utensils, Webcam, Wrench, type LucideIcon,
} from 'lucide-react';
import { fmtNum } from '@/core/format';
import { tr } from '@/core/i18n';
import { categoryLabel, PROVIDER_NAME, poiProviderLabel, type GeoProvider, type PoiCategory, type PoiProvider, type SavedSearch } from './logic';

export const CATEGORY_ICON: Record<PoiCategory, LucideIcon> = {
  restaurant: Utensils, pizzeria: Pizza, fast_food: Sandwich, supermarket: ShoppingCart, fuel: Fuel, hotel: Hotel, hospital: Hospital,
  pharmacy: Pill, police: Shield, fire_station: Flame, ambulance_station: Ambulance, train_station: TrainFront, stop: Bus, car_repair: Wrench, webcam: Webcam,
};

/** Anbieter in Worten, aus der Logik (`photon` = Teilersatz, wenn alle Overpass-Instanzen ausfallen; `webcams` = Webcam-Verzeichnis) */
export const providerLabel = (p: PoiProvider): string => poiProviderLabel(p);

/** Kurzname für Listen; unbekannte Anbieter erscheinen unter ihrem eigenen Namen, nie als „Webcam“ */
export const providerShort = (p: string): string => (p === 'overpass' ? 'OSM' : p === 'geoapify' ? 'Geoapify' : p === 'photon' ? 'Photon' : p === 'webcams' ? 'Webcam' : p);

export const distanceText = (m: number | null): string =>
  m == null ? '–' : m < 1000 ? `${fmtNum(Math.round(m))} m` : `${fmtNum(m / 1000, m < 10_000 ? 2 : 1)} km`;

export const radiusText = (m: number): string => (m < 1000 ? `${fmtNum(m)} m` : `${fmtNum(m / 1000, m % 1000 ? 1 : 0)} km`);

/** Anbieter einer Adresse in Worten; unbekannte (z. B. aus einer älteren Speicherung) unter ihrem eigenen Namen */
export const geoProviderName = (p: string | null | undefined): string | null =>
  !p ? null : p in PROVIDER_NAME ? PROVIDER_NAME[p as GeoProvider] : p;

/** Kurzname des Geocoders für Listen (Nominatim, Photon, Geoapify); Unbekanntes unter eigenem Namen */
export const geoProviderShort = (p: string | null | undefined): string | null =>
  !p ? null : p === 'nominatim' ? 'Nominatim' : p === 'photon' ? 'Photon' : p === 'geoapify' ? 'Geoapify' : p;

/** Umkreissuche in Worten: „1 km · Apotheke, Polizei · Text „Nacht““; lange Kategorielisten als Anzahl */
export function searchText(s: SavedSearch, maxCats = 3): string {
  const cats = s.categories.length > maxCats
    ? tr(`${s.categories.length} Kategorien`, `${s.categories.length} categories`)
    : s.categories.map(categoryLabel).join(', ');
  return [radiusText(s.radiusM), cats, s.text ? tr(`Text „${s.text}“`, `text “${s.text}”`) : null].filter(Boolean).join(' · ');
}
