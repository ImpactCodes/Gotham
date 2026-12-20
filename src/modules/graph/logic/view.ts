import type { Bi } from '@/core/types';
import type { Grouping } from './analysis';
import type { LayoutKind } from './compute';
import { computeLayout, type LayoutOptions } from './layout';
import type { GothamGraph, NodeAttrs, Positions } from './model';

type ViewAttrs = Pick<NodeAttrs, 'x' | 'y' | 'fixed' | 'manual' | 'hidden'>;
type Patch = Partial<ViewAttrs>;
interface Change {
  label: Bi; gesture?: string;
  nodes: Map<string, { before: Patch; after: Patch }>;
  grouping?: { before: Grouping; after: Grouping };
}

const LIMIT = 100;
const LAYOUT_LABEL: Record<LayoutKind, Bi> = {
  force: { de: 'Kräftelayout', en: 'Force-directed layout' },
  hierarchical: { de: 'Hierarchisches Layout', en: 'Hierarchical layout' },
  radial: { de: 'Radiales Layout', en: 'Radial layout' },
  grid: { de: 'Rasterlayout', en: 'Grid layout' },
};

/**
 * Ansicht eines Graphen mit Undo/Redo für Position, Fixierung, Ausblenden und Gruppierung.
 * Inhalte (Knoten, Beziehungen) ändern sich hier nicht; dafür gibt es `audit.undo`.
 */
export class GraphView {
  private past: Change[] = [];
  private future: Change[] = [];
  private listeners = new Set<() => void>();
  private running: AbortController | null = null;
  private current: Grouping;
  private count = 0;

  constructor(readonly graph: GothamGraph, grouping: Grouping = { by: 'none' }) {
    this.current = grouping;
  }

  get grouping(): Grouping { return this.current; }
  get undoLabel(): Bi | null { return this.past.at(-1)?.label ?? null; }
  get redoLabel(): Bi | null { return this.future.at(-1)?.label ?? null; }
  get layoutRunning(): boolean { return this.running != null; }

  /** Für useSyncExternalStore */
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  version = (): number => this.count;
  private notify(): void {
    this.count++;
    for (const fn of this.listeners) fn();
  }

  /** Von Hand verschieben. Aufrufe mit gleicher `gesture` (ein Ziehvorgang) ergeben einen Undo-Schritt. */
  move(positions: Positions, gesture?: string): void {
    const patches = new Map([...positions].map(([id, p]) => [id, { x: p.x, y: p.y, manual: true }]));
    this.commit({ de: 'Knoten verschoben', en: 'Nodes moved' }, patches, gesture);
  }
  setFixed(ids: Iterable<string>, fixed: boolean): void {
    this.commit(fixed ? { de: 'Fixiert', en: 'Pinned' } : { de: 'Fixierung gelöst', en: 'Unpinned' }, same(ids, { fixed }));
  }
  /** Handposition freigeben: Das nächste Layout darf den Knoten wieder bewegen. */
  release(ids: Iterable<string>): void {
    this.commit({ de: 'Position freigegeben', en: 'Position released' }, same(ids, { fixed: false, manual: false }));
  }
  setHidden(ids: Iterable<string>, hidden: boolean): void {
    this.commit(hidden ? { de: 'Ausgeblendet', en: 'Hidden' } : { de: 'Eingeblendet', en: 'Shown' }, same(ids, { hidden }));
  }
  showAll(): void { this.setHidden(this.graph.filterNodes((_, a) => a.hidden), false); }

  setGrouping(after: Grouping): void {
    const before = this.current;
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    this.current = after;
    this.push({ label: { de: 'Gruppierung geändert', en: 'Grouping changed' }, nodes: new Map(), grouping: { before, after } });
  }

  /**
   * Layout berechnen und übernehmen (ein Undo-Schritt). Ein neuer Aufruf bricht den laufenden ab.
   * Knoten, die der Nutzer währenddessen anfasst, bleiben, wo er sie hinlegt.
   * Liefert false, wenn abgebrochen wurde; echte Fehler werden geworfen.
   */
  async layout(kind: LayoutKind, opts: LayoutOptions = {}): Promise<boolean> {
    this.cancelLayout();
    const run = new AbortController();
    this.running = run;
    this.notify();
    const start = new Map(this.graph.mapNodes((id, a) => [id, { x: a.x, y: a.y }]));
    const signal = opts.signal ? AbortSignal.any([opts.signal, run.signal]) : run.signal;
    try {
      const positions = await computeLayout(this.graph, kind, { ...opts, signal });
      if (signal.aborted) return false;
      const untouched = [...positions].filter(([id]) => {
        if (!this.graph.hasNode(id)) return false;
        const a = this.graph.getNodeAttributes(id);
        const s = start.get(id);
        return !a.fixed && a.x === s?.x && a.y === s.y;
      });
      this.commit(LAYOUT_LABEL[kind], new Map(untouched.map(([id, p]) => [id, { x: p.x, y: p.y, manual: false }])));
      return true;
    } catch (e) {
      if (signal.aborted) return false;
      throw e;
    } finally {
      if (this.running === run) {
        this.running = null;
        this.notify();
      }
    }
  }
  cancelLayout(): void {
    this.running?.abort();
    this.running = null;
  }

  undo(): Bi | null { return this.step(this.past, this.future, 'before'); }
  redo(): Bi | null { return this.step(this.future, this.past, 'after'); }

  private step(from: Change[], to: Change[], side: 'before' | 'after'): Bi | null {
    const change = from.pop();
    if (!change) return null;
    this.cancelLayout();
    this.write(new Map([...change.nodes].map(([id, c]) => [id, c[side]])));
    if (change.grouping) this.current = change.grouping[side];
    to.push(change);
    this.notify();
    return change.label;
  }

  private commit(label: Bi, patches: Map<string, Patch>, gesture?: string): void {
    const nodes: Change['nodes'] = new Map();
    for (const [id, after] of patches) {
      if (!this.graph.hasNode(id)) continue;
      const a = this.graph.getNodeAttributes(id);
      const keys = (Object.keys(after) as (keyof ViewAttrs)[]).filter((k) => a[k] !== after[k]);
      if (keys.length) nodes.set(id, { before: pick(a, keys), after: pick(after, keys) });
    }
    if (!nodes.size) return;
    this.write(new Map([...nodes].map(([id, c]) => [id, c.after])));
    const last = this.past.at(-1);
    if (gesture && last?.gesture === gesture) {
      for (const [id, c] of nodes) {
        const old = last.nodes.get(id);
        last.nodes.set(id, old ? { before: { ...c.before, ...old.before }, after: { ...old.after, ...c.after } } : c);
      }
      this.future = [];
      this.notify();
    } else this.push({ label, gesture, nodes });
  }
  private push(change: Change): void {
    this.past.push(change);
    if (this.past.length > LIMIT) this.past.shift();
    this.future = [];
    this.notify();
  }
  /** Viele Knoten in einem Rutsch schreiben, damit die Anzeige nur einmal neu aufbaut. */
  private write(patches: Map<string, Patch>): void {
    if (!patches.size) return;
    if (patches.size < 20) {
      for (const [id, p] of patches) if (this.graph.hasNode(id)) this.graph.mergeNodeAttributes(id, p);
      return;
    }
    this.graph.updateEachNodeAttributes((id, a) => {
      const p = patches.get(id);
      return p ? { ...a, ...p } : a;
    }, { attributes: ['x', 'y', 'fixed', 'manual', 'hidden'] });
  }
}

const same = (ids: Iterable<string>, patch: Patch) => new Map([...ids].map((id) => [id, patch]));
const pick = (from: Patch, keys: (keyof ViewAttrs)[]): Patch => Object.fromEntries(keys.map((k) => [k, from[k]]));
