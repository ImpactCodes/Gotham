/**
 * Sigma.js (WebGL) für den Beziehungsgraphen. Farben kommen aus den Tokens, vorgeschlagene Beziehungen sind gestrichelt
 * und violett, die Kantenstärke folgt der Zahl unabhängiger Belege. Hervorhebung, Filter und Auswahl laufen über Reducer;
 * der Graph selbst wird hier nur beim Ziehen von Knoten verändert (und sofort an die Ansicht mit Undo übergeben).
 */
import Sigma, { DEFAULT_STYLES } from 'sigma';
import type { NodeDisplayData, EdgeDisplayData } from 'sigma/types';
import { extremityArrow, layerDashed, pathLine } from 'sigma/rendering';
import { tokenColor } from '@/ui';
import type { GothamGraph, Visibility } from './logic';
import { typeToken } from './actions';

export interface Look {
  visible: Visibility;
  /** null = alles gleich hell; sonst nur diese Knoten/Beziehungen hell */
  focusNodes: Set<string> | null;
  focusEdges: Set<string> | null;
  selected: Set<string>;
  edge: string | null;
  pathNodes: Set<string>;
  pathEdges: Set<string>;
}

export interface Handlers {
  onNode(id: string, e: MouseEvent): void;
  onNodeDouble(id: string): void;
  onNodeMenu(id: string, e: MouseEvent): void;
  onEdge(id: string, e: MouseEvent): void;
  onEdgeMenu(id: string, e: MouseEvent): void;
  onStage(e: MouseEvent): void;
  onStageMenu(e: MouseEvent): void;
  onHover(id: string | null): void;
  /** Ziehen beendet: Endpositionen, Graph steht wieder auf den Startpositionen */
  onMoved(positions: Map<string, { x: number; y: number }>, gesture: string): void;
  onFrame(): void;
  draggedNodes(id: string): string[];
}

interface Palette {
  edge: string; proposed: string; dim: string; dimEdge: string; label: string; selection: string; path: string; backdrop: string; fixed: string;
  types: Map<string, string>;
}
function palette(): Palette {
  return {
    edge: tokenColor('--line-control'), proposed: tokenColor('--ai'), dim: tokenColor('--line-strong', 0.55), dimEdge: tokenColor('--line', 0.5),
    label: tokenColor('--text'), selection: tokenColor('--accent'), path: tokenColor('--warn'), backdrop: tokenColor('--raised'), fixed: tokenColor('--info'),
    types: new Map(),
  };
}

const TRANSPARENT = 'rgba(0,0,0,0)';

export interface Renderer {
  sigma: Sigma;
  setGraph(g: GothamGraph): void;
  /** Einstellungen an die Größe des Graphen anpassen (Beschriftungen, Kanten beim Bewegen) */
  adapt(): void;
  setLook(look: Look): void;
  refreshColors(): void;
  fit(): void;
  zoom(factor: number): void;
  capture(): Promise<HTMLCanvasElement | null>;
  toViewport(p: { x: number; y: number }): { x: number; y: number };
  kill(): void;
}

export function createRenderer(container: HTMLElement, graph: GothamGraph, h: Handlers, initial: Look): Renderer {
  let look = initial;
  let colors = palette();
  const typeColor = (t: string) => {
    let c = colors.types.get(t);
    if (!c) { c = tokenColor(typeToken(t)); colors.types.set(t, c); }
    return c;
  };
  const large = () => graph.size > 3000;
  // Grundregeln von Sigma (Lage, Größe, Beschriftung, Zustände) plus eigene Schrift und dunkler Hover-Hintergrund
  const styles = (): any => ({
    nodes: [DEFAULT_STYLES.nodes, {
      labelFont: '"Inter Variable", "Segoe UI", sans-serif', labelSize: 12,
      backdropColor: colors.backdrop, backdropShadowColor: 'rgba(0,0,0,0.6)', backdropShadowBlur: 8, backdropPadding: 4,
    }],
    edges: [DEFAULT_STYLES.edges, { path: 'line', head: 'arrow', labelSize: 11 }],
  });

  const nodeReducer = (key: string, _d: NodeDisplayData, a: Record<string, any>): Partial<NodeDisplayData> => {
    if (!look.visible.nodes.has(key)) return { visibility: 'hidden', label: null };
    const out: Partial<NodeDisplayData> = { color: typeColor(a.entityType), labelColor: colors.label };
    const selected = look.selected.has(key);
    const onPath = look.pathNodes.has(key);
    if (look.focusNodes && !look.focusNodes.has(key) && !selected && !onPath) {
      out.color = colors.dim;
      out.labelVisibility = 'hidden';
      out.zIndex = 0;
      return out;
    }
    if (selected || onPath) {
      Object.assign(out, {
        labelVisibility: 'visible', zIndex: 3, depth: 'topNodes', labelDepth: 'topNodes',
        backdropVisibility: 'visible', backdropColor: colors.backdrop, backdropBorderColor: selected ? colors.selection : colors.path,
        backdropBorderWidth: 2, backdropShadowBlur: 0, backdropPadding: 3,
      } satisfies Partial<NodeDisplayData>);
    } else if (look.focusNodes) {
      out.labelVisibility = 'visible';
      out.zIndex = 2;
    }
    if (a.fixed && !selected) Object.assign(out, { backdropVisibility: 'visible', backdropColor: TRANSPARENT, backdropBorderColor: colors.fixed, backdropBorderWidth: 1.5, backdropShadowBlur: 0, backdropPadding: 2, backdropArea: 'node' });
    return out;
  };

  const edgeReducer = (key: string, _d: EdgeDisplayData, a: Record<string, any>): Partial<EdgeDisplayData> => {
    if (!look.visible.edges.has(key)) return { visibility: 'hidden', label: null };
    const n = a.evidenceIndependent ?? a.evidenceCount ?? 0;
    const size = 1.4 + Math.min(4, Math.log2(1 + n) * 1.4);
    const base = a.proposed ? colors.proposed : colors.edge;
    const picked = look.edge === key || look.pathEdges.has(key);
    const dim = (look.focusEdges && !look.focusEdges.has(key) && !picked) || false;
    const color = picked ? (look.edge === key ? colors.selection : colors.path) : dim ? colors.dimEdge : base;
    return {
      color, size: picked ? size + 1.5 : size,
      // Bestätigt: Lücken in Strichfarbe = durchgehend; vorgeschlagen: Lücken durchsichtig = gestrichelt
      gapColor: a.proposed ? TRANSPARENT : color,
      label: a.label || a.relType || null,
      labelVisibility: picked || (!dim && look.focusEdges) ? 'visible' : 'hidden',
      labelColor: colors.label,
      zIndex: picked ? 3 : dim ? 0 : 1,
      depth: picked ? 'topEdges' : 'edges',
    } as Partial<EdgeDisplayData>;
  };

  const sigma = new Sigma(graph as any, container, {
    primitives: {
      edges: {
        // Nur gerade Kanten: Gebogene und Schleifen kosten beim ersten Zeichnen Sekunden Shader-Übersetzung (gemessen 1,6 s gegen 7,5 s).
        // Mehrere Beziehungen zwischen denselben Objekten liegen deshalb übereinander; der Inspektor listet sie alle.
        paths: [pathLine()],
        extremities: [extremityArrow()],
        layers: [layerDashed({ dashSize: { value: 6, mode: 'pixels' }, gapSize: { value: 4, mode: 'pixels' }, gapColor: { attribute: 'gapColor', default: TRANSPARENT }, solidExtremities: true })],
        defaultHead: 'arrow',
      },
    },
    styles: styles(),
    settings: {
      itemSizesReference: 'screen', zoomToSizeRatioFunction: (r: number) => Math.max(0.6, Math.sqrt(r)),
      renderEdgeLabels: true, enableEdgeEvents: true, enableNodeDrag: true, getDraggedNodes: (n: string) => h.draggedNodes(n),
      enableCameraRotation: false, enableCameraMouseRotation: false, hideEdgesOnMove: large(), labelDensity: 1, labelRenderedSizeThreshold: graph.order < 400 ? 0 : 5,
      stagePadding: 72, minEdgeThickness: 1, doubleClickZoomingRatio: 1.6,
    } as any,
    nodeReducer: nodeReducer as any,
    edgeReducer: edgeReducer as any,
  } as any);

  const mouse = (p: { event: { original: MouseEvent | TouchEvent } }) => p.event.original as MouseEvent;
  sigma.on('clickNode', (p) => h.onNode(p.node, mouse(p)));
  sigma.on('doubleClickNode', (p) => { p.preventSigmaDefault(); h.onNodeDouble(p.node); });
  sigma.on('rightClickNode', (p) => { p.preventSigmaDefault(); mouse(p).preventDefault(); h.onNodeMenu(p.node, mouse(p)); });
  sigma.on('clickEdge', (p) => h.onEdge(p.edge, mouse(p)));
  sigma.on('rightClickEdge', (p) => { p.preventSigmaDefault(); mouse(p).preventDefault(); h.onEdgeMenu(p.edge, mouse(p)); });
  sigma.on('clickStage', (p) => h.onStage(mouse(p)));
  sigma.on('rightClickStage', (p) => { p.preventSigmaDefault(); mouse(p).preventDefault(); h.onStageMenu(mouse(p)); });
  sigma.on('enterNode', (p) => h.onHover(p.node));
  sigma.on('leaveNode', () => h.onHover(null));
  sigma.on('afterRender', () => h.onFrame());

  let start: Map<string, { x: number; y: number }> | null = null;
  let gesture = 0;
  sigma.on('nodeDragStart', (p) => {
    const g = sigma.getGraph();
    start = new Map(p.allDraggedNodes.map((n) => [n, { x: g.getNodeAttribute(n, 'x'), y: g.getNodeAttribute(n, 'y') }]));
  });
  sigma.on('nodeDragEnd', (p) => {
    const g = sigma.getGraph();
    if (!start) return;
    const end = new Map(p.allDraggedNodes.filter((n) => g.hasNode(n)).map((n) => [n, { x: g.getNodeAttribute(n, 'x'), y: g.getNodeAttribute(n, 'y') }]));
    const moved = [...end].some(([n, q]) => { const s = start!.get(n); return s && (s.x !== q.x || s.y !== q.y); });
    // Zurück auf den Start, dann über die Ansicht setzen: so entsteht ein Undo-Schritt
    for (const [n, s] of start) if (g.hasNode(n)) g.mergeNodeAttributes(n, s);
    start = null;
    if (moved) h.onMoved(end, `drag-${++gesture}`);
  });

  return {
    sigma,
    setGraph(g) { graph = g; sigma.setGraph(g as any); sigma.setSetting('hideEdgesOnMove', large()); },
    adapt() { sigma.setSetting('hideEdgesOnMove', large()); sigma.setSetting('labelRenderedSizeThreshold', graph.order < 400 ? 0 : 5); },
    setLook(next) { look = next; sigma.refresh({ skipIndexation: true }); },
    refreshColors() { colors = palette(); sigma.setStyles(styles()); sigma.refresh({ skipIndexation: true }); },
    fit() { void sigma.getCamera().reset({ duration: 300 }); },
    zoom(f) { const c = sigma.getCamera(); void (f > 1 ? c.zoomIn({ duration: 200, factor: f }) : c.zoomOut({ duration: 200, factor: 1 / f })); },
    capture() {
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 2000);
        sigma.once('afterRender', () => {
          clearTimeout(timer);
          const src = sigma.getStageCanvas();
          const out = document.createElement('canvas');
          out.width = src.width; out.height = src.height;
          const ctx = out.getContext('2d');
          if (!ctx) return resolve(null);
          ctx.drawImage(src, 0, 0);
          resolve(out);
        });
        sigma.refresh();
      });
    },
    toViewport: (p) => sigma.graphToViewport(p),
    kill() { sigma.kill(); },
  };
}
