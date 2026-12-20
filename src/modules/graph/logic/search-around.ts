import type { GraphValidity, PathData, RpcArgs } from '@/core/contracts';
import { rpc } from '@/core/rpc';
import { buildGraph, mergeGraphDataAsync, type MergeResult } from './build';
import type { GothamGraph } from './model';

/** Objekttypen der Menüpunkte „Related …". Verwandte Dokumente liefert `relatedDocuments` in evidence.ts. */
export const RELATED_TYPES = {
  organizations: ['organization', 'company', 'authority'],
  events: ['event'],
  locations: ['place', 'country'],
  publications: ['publication', 'article'],
} satisfies Record<string, string[]>;

/** Zeitpunkt (`at`) oder Zeitraum (`validFrom`/`validTo`), zu dem Beziehungen gelten müssen. Undatierte gelten immer. */
const validity = ({ at, validFrom, validTo }: GraphValidity): GraphValidity => ({ at, validFrom, validTo });

export interface AroundOptions extends GraphValidity {
  /** Objekttypen der Nachbarn; leer = alle */
  entityTypes?: string[];
  /** Beziehungstypen; leer = alle */
  relTypes?: string[];
  depth?: number;
  limit?: number;
  /** Standard: ja, Vorschläge bleiben als solche markiert */
  includeProposed?: boolean;
}

const neighbors = (ids: string[], o: AroundOptions) =>
  rpc('graph.neighbors', {
    ids, depth: o.depth ?? 1, types: o.relTypes, entityTypes: o.entityTypes,
    includeProposed: o.includeProposed ?? true, limit: o.limit ?? 300, ...validity(o),
  } satisfies RpcArgs<'graph.neighbors'>);

/** Neuen Graphen um die angegebenen Objekte laden. */
export const loadAround = async (ids: string[], opts: AroundOptions = {}): Promise<GothamGraph> => buildGraph(await neighbors(ids, opts));

/** Alle Objekte eines Falls mit ihren Beziehungen. */
export const loadCaseGraph = async (caseId: string): Promise<GothamGraph> => buildGraph(await rpc('graph.case', { caseId }));

/**
 * „Search Around": Nachbarn laden und ohne Positionssprünge in den bestehenden Graphen einfügen. Die Platzsuche läuft in
 * kurzen Schritten (`mergeGraphDataAsync`): 4.000 neue Knoten blockierten den Hauptthread vorher rund 3 s am Stück.
 */
export async function searchAround(graph: GothamGraph, ids: string[], opts: AroundOptions = {}): Promise<MergeResult> {
  return mergeGraphDataAsync(graph, await neighbors(ids, opts), ids);
}

export interface PathResult {
  found: boolean;
  /**
   * Nur bei `found: false` von Belang. true: Es gibt keine Verbindung. false: Bis `maxDepth` wurde keine gefunden, eine
   * längere kann es geben; die Oberfläche darf dann nicht „keine Verbindung" melden.
   */
  exhausted: boolean;
  /** Knoten und Beziehungen in der Reihenfolge des Wegs */
  nodes: string[]; edges: string[];
  /** Der Weg nutzt mindestens eine ungeprüfte Beziehung. Der Kern sucht zuerst über bestätigte und weicht nur aus, wenn er dort nichts findet. */
  usesProposed: boolean;
  /** Bei `usesProposed`: true = über bestätigte Beziehungen gibt es keinen Weg, false = keinen bis `maxDepth`. Sonst null. */
  confirmedExhausted: boolean | null;
  /** false: Die Beziehungen des Wegs galten nie gleichzeitig (A–B bis 2015, B–C ab 2023). null ohne Weg. */
  temporalOverlap: boolean | null;
  data: PathData;
}

export interface PathOptions extends GraphValidity { maxDepth?: number; includeProposed?: boolean }

/** Kürzeste Verbindung, Richtung egal. Ohne Weg ist `found: false`; `exhausted` sagt, ob das endgültig ist. */
export async function shortestPath(from: string, to: string, opts: PathOptions = {}): Promise<PathResult> {
  const data = await rpc('graph.shortest_path', { from, to, maxDepth: opts.maxDepth ?? 6, includeProposed: opts.includeProposed ?? false, ...validity(opts) });
  const nodes = data.nodes.map((n) => n.id as string);
  const edges = nodes.slice(1).flatMap((id, i) => {
    const prev = nodes[i];
    const e = data.edges.find((x) => (x.from_id === prev && x.to_id === id) || (x.from_id === id && x.to_id === prev));
    return e ? [e.id as string] : [];
  });
  const found = nodes.length > 0;
  return {
    found, nodes, edges,
    exhausted: data.exhausted ?? !data.truncated,
    usesProposed: data.usesProposed ?? data.edges.some((e) => e.status !== 'confirmed'),
    confirmedExhausted: data.confirmedExhausted ?? null,
    temporalOverlap: found ? data.temporalOverlap ?? null : null,
    data,
  };
}

/** Kürzeste Verbindung suchen und in den Graphen einfügen. */
export async function showPath(graph: GothamGraph, from: string, to: string, opts?: PathOptions): Promise<PathResult & { merge: MergeResult }> {
  const path = await shortestPath(from, to, opts);
  // „Bis zur Suchtiefe kein Weg" sagt nichts über den angezeigten Graphen: Der bleibt so vollständig, wie er war.
  return { ...path, merge: await mergeGraphDataAsync(graph, { ...path.data, truncated: false }, [from, to]) };
}
