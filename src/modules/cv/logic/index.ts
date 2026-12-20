export { CV_CLASSES, countByClass, type Box, type CvClass, type Detection } from './classes';
export { captureFrame, isAnalysisAllowed, sourceBasis, type AnalysisSource } from './capture';
export { createDetector, MODEL, type Detector } from './detector';
export { CvError, type CvErrorKind } from './errors';
export {
  contentRect, measureView, placeBox, sourceSize, type Fit, type FrameElement, type Size, type View,
} from './geometry';
export {
  createAnalysisLoop, type AnalysisLoop, type AnalysisResult, type FrameVia, type LoopOptions, type LoopSettings, type LoopState,
} from './loop';
export { analysableWithoutElement, frameOrigin, provideFrameOrigins, type FrameOrigin, type RemoteFrame } from './origin';
export { analysisBasis, analysisGrants, type AnalysisBasis, type PermissionSubject } from './permission';
export type { Backend, DetectOptions } from './protocol';
export { canCaptureView } from './region';

