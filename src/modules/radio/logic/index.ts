/** Öffentliche Logik des Moduls „Weltradio" (Paket RADIO). Komponenten importieren nur von hier. */
export {
  loadWorldCatalog, MAX_RADIUS_KM, REGIONAL_ZOOM, regionFor, stationsForView, stationsNear, stepStation, tunerStations, useRadioView, VIEW_LIMIT,
} from './catalog';
export { radioCore, type RadioChunk, type RadioCore, type RadioEnded, type RadioOpened } from './core';
export { formatText, placeText, RADIO_ATTRIBUTION, RADIO_LAYER, stationItem, stationOf } from './layer';
export { playStation, radioPlayer, tune, useRadioPlayer } from './playback';
export {
  classifyRadio, createRadioPlayer, radioError, radioSupported,
  type RadioError, type RadioErrorKind, type RadioPlayer, type RadioPlayerState, type RadioStatus,
} from './player';
export { CATEGORY_COLOR, CATEGORY_LABEL, CATEGORY_ORDER, categoriesOf, distanceKm, rankByDistance } from './stations';
export type { RadioCatalog, RadioCategory, RadioStation, RadioStats, RadioView } from './types';
