/** Öffentliche Logik des Moduls „Graph". Komponenten importieren nur von hier. */
export { buildGraph, mergeGraphData, mergeGraphDataAsync, type MergeOptions, type MergeResult } from './build';
export {
  betweenness, clusters, degrees, facets, filterGraph, groupNodes, updateGroupBounds,
  type Clusters, type Degree, type FilterResult, type GraphFilter, type Group, type Grouping, type MetricOptions,
} from './analysis';
export type { LayoutKind } from './compute';
export { entityEvidence, relatedDocuments, relationshipEvidence, type EvidenceList, type EvidenceRef } from './evidence';
export { DEFAULT_SVG_THEME, toGraphJson, toGraphML, toSvg, type ExportOptions, type SvgTheme } from './export';
export { computeLayout as layout, type LayoutOptions } from './layout';
export {
  OBJECT_TYPES, objectTypeLabel, SPACING,
  type EdgeAttrs, type GothamGraph, type NodeAttrs, type Point, type Positions, type RelationStatus, type Visibility,
} from './model';
export {
  loadAround, loadCaseGraph, RELATED_TYPES, searchAround, shortestPath, showPath, type AroundOptions, type PathOptions, type PathResult,
} from './search-around';
export { deleteGraphView, listGraphViews, loadGraphView, saveGraphView, type GraphViewInfo, type LoadedGraphView } from './store';
export { GraphView } from './view';
