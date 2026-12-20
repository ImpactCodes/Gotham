/** Öffentliche Logik des Moduls „Webcams". Komponenten importieren nur von hier. */
export {
  cameraById, CATALOG_GROUPS, CATALOG_LAYER, ensureGroup, loadGroup, loadProvidersIn, useCameras, useCatalog,
  type CameraFilter, type CameraGroup, type CameraView, type CatalogGroup, type ProviderState,
} from './catalog';
export { analysisPermission, frameOriginOf, LIVE_THUMBNAIL_SEC, mayAnalyse, youtubeLiveThumbnails, type AnalysisFrame, type AnalysisPermission } from './analysis';
export { checkCamera, reportPlayback } from './check';
export { imageTime, maxImageAge, STATUS, statusOf, timeZoneOf } from './status';
export {
  fitSlots, placeCamera, removeOwnCamera, saveOwnCamera, setFavorite, useFavorites, WALL_LAYOUTS, walls,
  type CameraWall, type OwnCameraInput, type WallLayout,
} from './walls';
export { LISTED_AT, OWN_SOURCE, WINDY_ADD_URL, WINDY_COURTESY } from './providers';
export { OPEN_PROVIDERS, type OpenGroup } from './open-providers';
export type {
  Camera, CameraAlternative, CameraCheck, CameraDisplay, CameraEmbed, CameraKind, CameraPreset, CameraStatus,
} from './types';
export { YOUTUBE_CONSENT, YOUTUBE_IFRAME, youtubeEmbedUrl } from '@/modules/tv/logic/youtube';
