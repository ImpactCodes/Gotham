/** Gemeinsame Player-Bausteine der Oberfläche für TV und Webcams. */
import './media.css';

export { ChipStrip, type ChipStripProps, type StripItem } from './ChipStrip';
export { EMBED_PROVIDERS, embedConsentKey, embedHost, embedProviderName, type EmbedProvider } from './consent';
export { MediaNote, type MediaNoteProps } from './MediaNote';
export { YoutubeFrame, type YoutubeFrameProps, type YtInfo, type YtPhase } from './YoutubeFrame';
export {
  setEmbedConsent, useEmbedConsent, useFullscreen, useHlsPlayer, useIdle, useLinger, useOnline, usePageHidden, usePip, useSecondsUntil,
  type Fullscreen, type HlsHandle, type HlsOptions, type Pip,
} from './hooks';
