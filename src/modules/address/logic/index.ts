/**
 * Öffentliche Logik der Adress- und Umgebungssuche (Anforderung 16, AK 18). Komponenten importieren nur von hier.
 *
 *   const r = await geocode('Holstenstraße 1, Kiel', { country: 'DE' });   // ok | empty | error | invalid, Anbieter, Namensvettern
 *   showAddressOnMap(r.hits[i]);                                           // Karte fliegt hin (nach Auswahl durch den Nutzer)
 *   const n = await nearby(r.hits[i], 1000, ['pharmacy', 'police']);       // ok | empty | partial | error, je Anbieter ein Lauf
 *   showOnMap(nearbyItems(n), 'Umgebung');                                 // aus @/core/actions
 *   directoryLinks('Müller & Söhne', 'Köln');                              // Verweise zum Selbstöffnen, kein Abruf
 *
 *   const { items, status } = useSavedAddresses();                         // gespeicherte Adressen, aktuell gehalten
 *   await saveAddress(hit, { label, note, search });                       // gleiche Adresse (≤ 15 m) → vorhandener Eintrag
 *   await addressToCase({ target: { caseId } | { newCase: { title } }, hit, nearby: { result, places, radiusM, categories, text } },
 *     (done, total) => …);                                                 // ein Rückgängig-Schritt; Orte als Objekte mit Fundstelle
 *
 * `geocode` nur auf ausdrückliche Suche (Eingabetaste, Schaltfläche), nie bei jedem Tastendruck: Nominatim verbietet
 * Autovervollständigung; die Logik hält 1,1 s Abstand und weist Dauerfeuer ab.
 */
export type {
  AddressHit, Dropped, GeocodeOptions, GeocodeResult, GeocodeStatus, GeoProvider, NearbyOptions, NearbyResult, NearbyStatus, OverpassAttempt, Place,
  PoiCategory, PoiFailure, PoiFailureInfo, PoiOrigin, PoiProvider, ProviderFailure, ProviderRun,
} from './types';
export {
  clearGeocodeCache, DEFAULT_LIMIT, findNamesakes, geocode, geocodeError, hitItem, MAX_LIMIT, MIN_QUERY_LENGTH, PROVIDER_NAME, providerNote,
  showAddressOnMap,
} from './geocode';
export {
  checkRadius, DEFAULT_LIMIT_PER_CATEGORY, isValidRadius, MAX_RADIUS_M, MIN_RADIUS_M, nearby, nearbyItems, placeItem, RADII, toCenter, type Center,
} from './nearby';
export {
  ALL_CATEGORIES, BUSINESSES, categoryDef, categoryLabel, isPoiCategory, POI_CATEGORIES, PUBLIC_FACILITIES, type PoiCategoryDef,
} from './categories';
export { cleanTerm, directoryLinks, LICENSED_DIRECTORIES_NOTE, type DirectoryId, type DirectoryLink } from './directories';
export { attemptText, chainText, describeFailure, FAILURE_SHORT, FAILURE_TEXT, failureText } from './overpass';
export { poiLayerOrigin, usePoiLayerStatus, type PoiLayerStatus } from './layers';
export { distanceM, poiProviderLabel } from './poi';
export { useOverpassChain, type InstanceHealth } from './chain';
export { clearPoiCache } from './cache';
export { GEOAPIFY_ATTRIBUTION, OSM_ATTRIBUTION, PHOTON_ATTRIBUTION } from './parse';
export {
  findSaved, removeSavedAddress, saveAddress, SavedAddressError, savedToHit, updateSavedAddress, useSavedAddresses, type SavedAddress, type SavedSearch,
} from './saved';
export { addressToCase, AddressToCaseError, MAX_CASE_PLACES, type AddressToCaseInput, type AddressToCaseResult } from './to-case';
