/** Rechtsklickmenüs des Graphen (Anforderung 18 „Search Around“): Knoten, Beziehung, freie Fläche. */
import { Bot, Building2, CalendarClock, Crosshair, Eye, EyeOff, FileSearch, FileText, FolderPlus, GitCompareArrows, MapPin, MapPinned, Network, Pin, PinOff, Radar, Route, ScanSearch, Waypoints } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { MenuItem } from '@/core/store';
import {
  askAbout, clickEdge, compareNodes, nodesOnMap, nodesToCase, openEvidence, openObjectFile, related, reviewEdge, runLayout, shortest, showDocuments, showSources, around,
} from './actions';
import { relationshipEvidence } from './logic';
import { graphOf, select, useGraphUi } from './state';

/** Gilt für die Auswahl, wenn der Knoten dazugehört, sonst nur für ihn. */
const targets = (id: string) => { const s = useGraphUi.getState().selected; return s.includes(id) ? s : [id]; };

export function nodeMenu(id: string): MenuItem[] {
  const ids = targets(id);
  const g = graphOf();
  const a = g.getNodeAttributes(id);
  const { view, selected } = useGraphUi.getState();
  const other = selected.find((s) => s !== id);
  return [
    { label: 'Search Around …', icon: Radar, run: () => useGraphUi.setState({ dialog: { kind: 'around', ids } }) },
    { label: 'Related Organizations', icon: Building2, run: () => void related(id, 'organizations') },
    { label: 'Related Documents', icon: FileText, run: () => void showDocuments(id) },
    { label: 'Related Events', icon: CalendarClock, run: () => void related(id, 'events') },
    { label: 'Related Locations', icon: MapPinned, run: () => void related(id, 'locations') },
    { label: 'Show Sources', icon: FileSearch, run: () => void showSources(id) },
    { label: 'Expand Connections', icon: Network, run: () => void around(ids, { depth: 1, what: 'Expand Connections' }) },
    { label: 'Add to Case', icon: FolderPlus, run: () => void nodesToCase(ids) },
    { label: 'Show on Map', icon: MapPin, disabled: !ids.some((n) => g.hasNode(n) && g.getNodeAttribute(n, 'lat') != null), run: () => nodesOnMap(ids) },
    { label: 'Compare Objects', icon: GitCompareArrows, disabled: ids.length < 2, run: () => void compareNodes(ids) },
    { label: 'Ask GOTHAM AI', icon: Bot, run: () => askAbout(ids) },
    { separator: true },
    { label: tr('Objektakte öffnen', 'Open object file'), icon: ScanSearch, run: () => openObjectFile(id) },
    ...(other ? [{ label: tr(`Kürzeste Verbindung zu „${g.hasNode(other) ? g.getNodeAttribute(other, 'label') : other}“`, `Shortest connection to "${g.hasNode(other) ? g.getNodeAttribute(other, 'label') : other}"`), icon: Route, run: () => void shortest(other, id) }] : []),
    a.fixed
      ? { label: tr('Fixierung lösen', 'Unpin'), icon: PinOff, run: () => view.setFixed(ids, false) }
      : { label: tr('Fixieren', 'Pin'), icon: Pin, run: () => view.setFixed(ids, true) },
    ...(a.manual ? [{ label: tr('Handposition freigeben', 'Release manual position'), icon: Crosshair, run: () => view.release(ids) }] : []),
    { label: tr('Ausblenden', 'Hide'), icon: EyeOff, run: () => { view.setHidden(ids, true); select([]); } },
    { label: tr('Als Mitte: radiales Layout', 'As centre: radial layout'), icon: Waypoints, run: () => { select([id]); void runLayout('radial'); } },
  ];
}

export function edgeMenu(id: string): MenuItem[] {
  const g = graphOf();
  const e = g.getEdgeAttributes(id);
  return [
    {
      label: tr('Fundstelle öffnen', 'Open passage'), icon: FileSearch,
      run: () => void relationshipEvidence(id).then((l) => { const first = l.items.find((x) => !x.missing); if (first) openEvidence(first); else void clickEdge(id); }),
    },
    { label: tr('Im Inspektor prüfen', 'Review in inspector'), icon: ScanSearch, run: () => useGraphUi.setState({ edge: id, selected: [] }) },
    ...(e.proposed ? [
      { separator: true },
      { label: tr('Vorschlag verwerfen', 'Reject proposal'), danger: true, run: () => void reviewEdge(id, 'rejected') },
    ] : []),
    { separator: true },
    { label: tr('Beide Objekte wählen', 'Select both objects'), icon: Eye, run: () => select([g.source(id), g.target(id)]) },
  ];
}

export function stageMenu(): MenuItem[] {
  const { view } = useGraphUi.getState();
  return [
    { label: tr('Kräftelayout', 'Force-directed layout'), run: () => void runLayout('force') },
    { label: tr('Hierarchisch', 'Hierarchical'), run: () => void runLayout('hierarchical') },
    { label: tr('Radial', 'Radial'), run: () => void runLayout('radial') },
    { label: tr('Raster (nach Gruppen)', 'Grid (by groups)'), run: () => void runLayout('grid') },
    { separator: true },
    { label: tr('Alle ausgeblendeten einblenden', 'Show all hidden'), icon: Eye, disabled: !view.graph.someNode((_, a) => a.hidden), run: () => view.showAll() },
    { label: tr('Auswahl aufheben', 'Clear selection'), run: () => select([]) },
  ];
}
