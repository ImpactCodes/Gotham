/**
 * Öffentliche Logik des Operations Mode (Anforderung 30). Komponenten importieren nur von hier.
 *
 *   startOps('north-germany', { monitor: 1 });   // Hauptfenster: Fenster auf Monitor 2 öffnen oder laufendes umschalten
 *   stopOps();                                   // laufendes Fenster beenden, es stellt den Stand davor wieder her
 *   applyLayout('city', city);                   // im Operations-Fenster: Ebenen, Vorgaben, Ausschnitt
 *   updateArrangement('germany', (a) => moveSlot(a, 'panel:webcams', 'up'));
 */
export {
  areaCatalog, areaInfo, areasOf, hasMap, isOpsLayoutId, isTickerId, kindName, LAYOUT_LIST, layoutByKey, LAYOUTS, MAX_COLUMNS, MAX_SLOTS,
  OPS_LAYOUT_IDS, parseArea, SNAPSHOT_KEYS, TICKER_IDS,
  type AreaId, type AreaInfo, type AreaKind, type MapTarget, type OpsArrangement, type OpsCity, type OpsColumn, type OpsLayoutDef, type OpsLayoutId,
  type OpsSlot, type TickerId,
} from './layouts';
export {
  addSlot, arrangementOf, canMove, getCustomLayout, isCustomised, layersOf, moveSlot, removeSlot, resetLayout, sanitizeArrangement, setLayoutLayers,
  setLayoutView, updateArrangement, useLayoutState, withColumnShares, withSlotShares, withTicker,
  type CustomLayout, type LayoutState, type MoveDir, type StoredView,
} from './arrange';
export { applyLayout, beginSession, getSession, restoreSession, setSessionLayout, takeSnapshot, type Applied, type OpsSession } from './session';
export {
  attachScreen, IN_OPS_WINDOW, isOpsTarget, layoutFromTarget, linkOpsWindow, listMonitors, logicalSize, opsTarget, pickMonitor, postOps, startOps, stopOps,
  takePending, useOpsLink, watchOps, WINDOW_PARAM,
  type OpsMessage, type OpsMonitor, type OpsScreenLink, type RunningOps, type StateMessage,
} from './link';
