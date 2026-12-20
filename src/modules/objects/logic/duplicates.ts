/**
 * Dubletten finden, verschmelzen und wieder trennen. Der Kern liefert Verdachtsfälle mit aufgeschlüsselter Begründung;
 * hier wird sie verständlich gemacht. Verschmolzen wird nur auf ausdrücklichen Aufruf. Widersprechen sich die Datensätze,
 * kommt eine Entscheidungsvorlage zurück: `force` setzt erst `confirmMerge` mit genau dieser Vorlage.
 */
import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { CoreError, rpc } from '@/core/rpc';
import type { Bi } from '@/core/types';
import { externalIds, fold, objectRefs, UNIQUE_REGISTERS } from './model';
import type { ObjectRef } from './types';

export interface DuplicateReason {
  /** Code des Kerns, z. B. `same_external_id:lei` */
  code: string;
  /** for: spricht für dasselbe Objekt · against: spricht dagegen · neutral: schwächt die Aussage ab */
  weight: 'for' | 'against' | 'neutral';
  text: Bi;
}
export interface DuplicatePair {
  a: ObjectRef; b: ObjectRef;
  rowA: Row; rowB: Row;
  /** Rang des Kerns von 0 bis 1. Ein gesetzter Ordnungswert, keine gemessene Wahrscheinlichkeit. */
  score: number;
  reasons: DuplicateReason[];
  /** likely: gleiche Registerkennung · possible: Namen passen, nichts widerspricht · doubtful: etwas spricht dagegen */
  verdict: 'likely' | 'possible' | 'doubtful';
  /** Der Verdacht stützt sich nur auf den Namen. Namen allein beweisen keine Identität. */
  nameOnly: boolean;
  /** Verschmelzen würde einen Widerspruch melden (anderer Typ oder andere eindeutige Kennung). */
  conflictExpected: boolean;
}

const registerName = (k: string) => ({ lei: 'LEI', wikidata: 'Wikidata-ID' } as Record<string, string>)[k] ?? k;

/** Übersetzt einen Begründungscode des Kerns. Unbekannte Codes bleiben sichtbar, statt zu verschwinden. */
export function explainReason(code: string): DuplicateReason {
  const [name, arg = ''] = code.split(':');
  const reg = registerName(arg);
  switch (name) {
    case 'same_external_id': return { code, weight: 'for', text: { de: `Gleiche Kennung im Register ${reg}`, en: `Same identifier in register ${reg}` } };
    case 'conflicting_external_id': return { code, weight: 'against', text: { de: `Verschiedene Kennungen im Register ${reg}: Eine der beiden Angaben ist falsch, oder es sind zwei Objekte`, en: `Different identifiers in register ${reg}: one of them is wrong, or these are two objects` } };
    case 'same_name': return { code, weight: 'for', text: { de: 'Gleicher Name (nach Normalisierung)', en: 'Same name (after normalisation)' } };
    case 'similar_name': return { code, weight: 'for', text: { de: 'Ähnliche Schreibweise des Namens', en: 'Similar spelling of the name' } };
    case 'different_legal_form': return { code, weight: 'against', text: { de: 'Verschiedene Rechtsformen: meist zwei Rechtsträger, oft desselben Konzerns', en: 'Different legal forms: usually two legal entities, often of one group' } };
    case 'legal_form_unknown': return { code, weight: 'neutral', text: { de: 'Rechtsform nur bei einem der beiden bekannt', en: 'Legal form known for only one of them' } };
    case 'different_country': return { code, weight: 'against', text: { de: 'Verschiedene Länder: meist Tochtergesellschaft oder Namensgleichheit', en: 'Different countries: mostly a subsidiary or a coincidence of names' } };
    case 'country_unknown': return { code, weight: 'neutral', text: { de: 'Land bei mindestens einem der beiden unbekannt', en: 'Country unknown for at least one of them' } };
    case 'short_name': return { code, weight: 'neutral', text: { de: 'Sehr kurzer oder häufiger Name: sagt wenig aus', en: 'Very short or common name: says little' } };
    default: return { code, weight: 'neutral', text: { de: `Hinweis des Kerns: ${code}`, en: `Core hint: ${code}` } };
  }
}

function toPair(p: { a: Row; b: Row; score: number; reason: string }, refs: Map<string, ObjectRef>): DuplicatePair {
  const reasons = p.reason.split(';').map((c) => c.trim()).filter(Boolean).map(explainReason);
  const sameId = reasons.some((r) => r.code.startsWith('same_external_id'));
  const against = reasons.some((r) => r.weight === 'against');
  return {
    a: refs.get(p.a.id)!, b: refs.get(p.b.id)!, rowA: p.a, rowB: p.b, score: p.score, reasons,
    verdict: against ? 'doubtful' : sameId ? 'likely' : 'possible',
    nameOnly: !sameId,
    conflictExpected: expectedConflicts(p.a, p.b).some((c) => c.blocking),
  };
}

/**
 * Verdachtsfälle, stärkster zuerst. Mit `entityId` wird dieses Objekt gegen alle verglichen; ohne läuft die Suche über
 * den ganzen Bestand (bei sehr vielen gleichnamigen Objekten lässt der Kern dort Paare aus).
 */
export async function findDuplicates(opts: { entityId?: string; limit?: number } = {}): Promise<DuplicatePair[]> {
  const pairs = await rpc('entities.find_duplicates', { entityId: opts.entityId, limit: opts.limit ?? 100 });
  const refs = objectRefs([...new Map(pairs.flatMap((p) => [p.a, p.b]).map((r) => [r.id as string, r])).values()]);
  return pairs.map((p) => toPair(p, refs));
}

/* ── Verschmelzen ─────────────────────────────────────────────────────── */
export interface MergeConflict {
  /** `type` oder der Name eines Registers */
  field: string;
  label: Bi;
  winner: string; loser: string;
  /**
   * true: Der Kern verweigert das Verschmelzen ohne ausdrückliche Bestätigung.
   * false: Der Kern sperrt nicht. Er führt den Wert des aufgehenden Datensatzes zusätzlich am Objekt (Schlüssel wie
   * `hrb#2`, siehe `storedOnWinner`); ein älterer Kern lässt ihn am aufgegangenen Datensatz, wo ihn die Akte unter
   * „Verschmelzungen“ zeigt. In beiden Fällen kehrt er beim Trennen zurück.
   */
  blocking: boolean;
}

function conflictLabel(field: string): Bi {
  if (field === 'type') return { de: 'Kategorie', en: 'Category' };
  const reg = registerName(field);
  return { de: `Kennung ${reg}`, en: `Identifier ${reg}` };
}

/** Was beim Verschmelzen zweier Datensätze kollidiert: nach derselben Regel wie der Kern, dazu die übrigen Register. */
export function expectedConflicts(winner: Row, loser: Row): MergeConflict[] {
  const out: MergeConflict[] = [];
  if ((winner.type ?? '') !== (loser.type ?? '')) {
    // Rohwerte wie im Kern; die Oberfläche beschriftet sie mit `objectTypeLabel`
    out.push({ field: 'type', label: conflictLabel('type'), winner: String(winner.type ?? ''), loser: String(loser.type ?? ''), blocking: true });
  }
  const w = externalIds(winner);
  for (const l of externalIds(loser)) {
    const same = w.find((x) => x.register === l.register);
    if (same && fold(same.value) !== fold(l.value)) {
      out.push({ field: l.register, label: conflictLabel(l.register), winner: same.value, loser: l.value, blocking: UNIQUE_REGISTERS.includes(l.register) });
    }
  }
  return out;
}

export type MergeOutcome =
  | {
    status: 'merged'; mergeId: string; winnerId: string; loserId: string;
    /** die vorgelegten und bestätigten Abweichungen (leer, wenn es keine gab) */
    kept: MergeConflict[];
    /** laut Kern: abweichende Werte anderer Register, die jetzt zusätzlich am Objekt stehen, unter dem Schlüssel `storedAs` (z. B. `hrb#2`) */
    storedOnWinner: { field: string; winner: string; loser: string; storedAs: string }[];
    /** laut Kern: Werte, die bei der erzwungenen Verschmelzung am aufgegangenen Datensatz blieben (dort gilt der Wert des Objekts) */
    leftOnLoser: { field: string; winner: string; loser: string }[];
  }
  /** Die Datensätze widersprechen sich. Nichts wurde geändert; `decision` geht nach Bestätigung an `confirmMerge`. */
  | { status: 'conflict'; decision: MergeDecision }
  | { status: 'already_merged'; message: string }
  | { status: 'not_found'; message: string }
  | { status: 'invalid'; message: string };

export interface MergeDecision {
  winnerId: string; loserId: string;
  winner: ObjectRef | null; loser: ObjectRef | null;
  conflicts: MergeConflict[];
  /** Zeitpunkt der Vorlage; eine alte Vorlage wird nicht mehr angenommen */
  askedAt: number;
}

/** So lange gilt eine Entscheidungsvorlage. Danach muss neu geprüft werden, weil sich die Datensätze geändert haben können. */
export const DECISION_TTL_MS = 10 * 60_000;

async function decisionFor(winnerId: string, loserId: string, fromCore: { field: string; winner: string; loser: string }[] = []): Promise<MergeDecision> {
  const [w, l] = await Promise.all([db.get('entities', winnerId), db.get('entities', loserId)]);
  const refs = objectRefs([w, l].filter((r): r is Row => !!r));
  const local = w && l ? expectedConflicts(w, l) : [];
  // Der Kern entscheidet, was sperrt; was er darüber hinaus nicht meldet, steht als Hinweis dabei
  const conflicts = [
    ...fromCore.map((c): MergeConflict => ({ field: c.field, label: conflictLabel(c.field), winner: String(c.winner), loser: String(c.loser), blocking: true })),
    ...local.filter((c) => !fromCore.some((x) => x.field === c.field)),
  ];
  return { winnerId, loserId, winner: refs.get(winnerId) ?? null, loser: refs.get(loserId) ?? null, conflicts, askedAt: Date.now() };
}

async function callMerge(winnerId: string, loserId: string, force: boolean, kept: MergeConflict[]): Promise<MergeOutcome> {
  try {
    const merged = await rpc('entities.merge', force ? { winnerId, loserId, force: true } : { winnerId, loserId });
    bus.emit('data:changed', { table: 'entities', id: winnerId });
    bus.emit('data:changed', { table: 'relationships' });
    // ein Kern vor R2c meldet beide Listen nicht
    return { status: 'merged', mergeId: merged.mergeId, winnerId, loserId, kept, storedOnWinner: merged.kept ?? [], leftOnLoser: merged.dropped ?? [] };
  } catch (e) {
    if (!(e instanceof CoreError)) throw e;
    const conflicts = (e.detail as { conflicts?: { field: string; winner: string; loser: string }[] } | undefined)?.conflicts;
    if (e.code === 'conflict' && Array.isArray(conflicts) && conflicts.length) return { status: 'conflict', decision: await decisionFor(winnerId, loserId, conflicts) };
    if (e.code === 'conflict') return { status: 'already_merged', message: e.message };
    if (e.code === 'not_found') return { status: 'not_found', message: e.message };
    if (e.code === 'invalid') return { status: 'invalid', message: e.message };
    throw e;
  }
}

/**
 * Verschmilzt `loserId` in `winnerId`. Bei Widersprüchen geschieht nichts; die Antwort `conflict` enthält die
 * Entscheidungsvorlage für die Oberfläche. Diese Funktion erzwingt nie. Andere Fehler des Kerns werden geworfen.
 */
export async function mergeObjects(winnerId: string, loserId: string): Promise<MergeOutcome> {
  if (winnerId === loserId) return { status: 'invalid', message: 'Ein Objekt kann nicht mit sich selbst verschmolzen werden.' };
  const [w, l] = await Promise.all([db.get('entities', winnerId), db.get('entities', loserId)]);
  if (!w || !l) return { status: 'not_found', message: 'Eines der Objekte gibt es nicht mehr.' };
  const local = expectedConflicts(w, l);
  // Auch was der Kern nicht sperrt (abweichende Werte anderer Register), wird vorgelegt statt still fallen gelassen
  if (local.length) {
    const blockingKnown = local.some((c) => c.blocking);
    if (!blockingKnown) return { status: 'conflict', decision: await decisionFor(winnerId, loserId) };
  }
  return callMerge(winnerId, loserId, false, []);
}

/**
 * Führt eine vorgelegte Verschmelzung nach ausdrücklicher Bestätigung aus. Nur hier wird `force` gesetzt, und nur mit
 * einer frischen Vorlage aus `mergeObjects`, deren Widersprüche noch dem Stand der Datensätze entsprechen.
 */
export async function confirmMerge(decision: MergeDecision, now = Date.now()): Promise<MergeOutcome> {
  if (now - decision.askedAt > DECISION_TTL_MS) return mergeObjects(decision.winnerId, decision.loserId);
  const current = await decisionFor(decision.winnerId, decision.loserId);
  if (!current.winner || !current.loser) return { status: 'not_found', message: 'Eines der Objekte gibt es nicht mehr.' };
  const key = (c: MergeConflict) => `${c.field}\u0000${c.winner}\u0000${c.loser}`;
  const shown = new Set(decision.conflicts.map(key));
  // Seit der Vorlage ist ein Widerspruch dazugekommen: erneut vorlegen statt etwas zu erzwingen, das niemand gesehen hat
  if (current.conflicts.some((c) => !shown.has(key(c)))) return { status: 'conflict', decision: current };
  const blocking = current.conflicts.some((c) => c.blocking) || decision.conflicts.some((c) => c.blocking);
  return callMerge(decision.winnerId, decision.loserId, blocking, current.conflicts);
}

/* ── Trennen ──────────────────────────────────────────────────────────── */
export type UnmergeOutcome =
  | { status: 'unmerged'; mergeId: string }
  /** Eine spätere Verschmelzung eines der beiden Objekte muss zuerst getrennt werden. */
  | { status: 'blocked_by_later'; laterMergeId: string; later: { winner: string | null; loser: string | null } | null; message: Bi }
  | { status: 'already_undone'; message: string }
  | { status: 'not_found'; message: string };

/** Macht eine Verschmelzung rückgängig. Spätere Bearbeitungen bleiben erhalten (das regelt der Kern). */
export async function unmergeObjects(mergeId: string): Promise<UnmergeOutcome> {
  try {
    await rpc('entities.unmerge', { mergeId });
    bus.emit('data:changed', { table: 'entities' });
    bus.emit('data:changed', { table: 'relationships' });
    return { status: 'unmerged', mergeId };
  } catch (e) {
    if (!(e instanceof CoreError)) throw e;
    const laterMergeId = (e.detail as { mergeId?: string } | undefined)?.mergeId;
    if (e.code === 'conflict' && laterMergeId) {
      const log = await db.get('merge_log', laterMergeId).catch(() => null);
      const names = log ? await db.list('entities', { where: [['id', 'in', [log.winner_id, log.loser_id]]], limit: 2 }).catch(() => []) : [];
      const nameOf = (id: string) => names.find((n) => n.id === id)?.name ?? null;
      const later = log ? { winner: nameOf(log.winner_id), loser: nameOf(log.loser_id) } : null;
      return {
        status: 'blocked_by_later', laterMergeId, later,
        message: {
          de: later?.winner && later.loser ? `Zuerst muss die spätere Verschmelzung von „${later.loser}“ in „${later.winner}“ getrennt werden.` : 'Zuerst muss eine spätere Verschmelzung desselben Objekts getrennt werden.',
          en: later?.winner && later.loser ? `The later merge of "${later.loser}" into "${later.winner}" has to be undone first.` : 'A later merge of the same object has to be undone first.',
        },
      };
    }
    if (e.code === 'conflict') return { status: 'already_undone', message: e.message };
    if (e.code === 'not_found') return { status: 'not_found', message: e.message };
    throw e;
  }
}

/** Offene (nicht getrennte) Verschmelzungen, neueste zuerst */
export async function listMerges(limit = 200): Promise<{ mergeId: string; winnerId: string; loserId: string; winnerName: string | null; loserName: string | null; at: number }[]> {
  const rows = await db.list('merge_log', { where: [['undone_at', 'isnull']], orderBy: [{ col: 'at', desc: true }], limit });
  const ids = [...new Set(rows.flatMap((r) => [r.winner_id, r.loser_id]))];
  const names = new Map((ids.length ? await db.list('entities', { where: [['id', 'in', ids]], limit: ids.length }) : []).map((e) => [e.id, e.name as string]));
  return rows.map((r) => ({ mergeId: r.id, winnerId: r.winner_id, loserId: r.loser_id, winnerName: names.get(r.winner_id) ?? null, loserName: names.get(r.loser_id) ?? null, at: r.at }));
}
