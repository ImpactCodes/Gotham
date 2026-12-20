/** Öffentliche Logik des Moduls „TV". Komponenten importieren nur von hier. */
export {
  CHANNELS, channelById, channelEmbedUrl, initialChannel, orderedChannels,
  type ExternalChannel, type HlsChannel, type TvChannel, type YoutubeChannel,
} from './channels';
export {
  createPlayer, parseQuality,
  type PlayerErrorKind, type PlayerOptions, type PlayerState, type PlayerStatus, type Quality, type TvPlayer,
} from './player';
export { isVideoId, YOUTUBE_CONSENT, YOUTUBE_IFRAME, youtubeEmbedUrl, type YoutubeRef } from './youtube';
