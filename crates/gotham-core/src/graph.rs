//! Entity graph: batched BFS neighbourhoods, bidirectional shortest path, case graphs,
//! duplicate candidates with blocking, and reversible merges.

use crate::error::{CoreError, Result};
use crate::repo::{get_row, put_raw, write_audit, Ctx};
use crate::schema::{read_row, Schema};
use crate::util::{json_str, match_name, now_ms, uuid, Obj};
use crate::Inner;
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const BATCH: usize = 400;

/// Time for which relationships have to be valid (N7). Either one moment (`at`) or a window
/// (`validFrom`, `validTo`, each optional). A relationship without dates is valid at any time.
#[derive(Debug, Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct Validity {
    pub at: Option<i64>,
    pub valid_from: Option<i64>,
    pub valid_to: Option<i64>,
}

impl Validity {
    /// Inclusive bounds in epoch milliseconds, `None` when no time was asked for.
    fn window(&self) -> Result<Option<(i64, i64)>> {
        match (self.at, self.valid_from, self.valid_to) {
            (None, None, None) => Ok(None),
            (Some(at), None, None) => Ok(Some((at, at))),
            (Some(_), _, _) => Err(CoreError::invalid("give either `at` or `validFrom`/`validTo`, not both")),
            (None, from, to) => {
                let (lo, hi) = (from.unwrap_or(i64::MIN), to.unwrap_or(i64::MAX));
                if lo > hi {
                    return Err(CoreError::invalid("validFrom must not be later than validTo"));
                }
                Ok(Some((lo, hi)))
            }
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NeighborArgs {
    pub ids: Vec<String>,
    pub depth: Option<usize>,
    pub types: Option<Vec<String>>,
    pub entity_types: Option<Vec<String>>,
    #[serde(default)]
    pub include_proposed: bool,
    pub limit: Option<usize>,
    #[serde(flatten)]
    pub validity: Validity,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PathArgs {
    pub from: String,
    pub to: String,
    pub max_depth: Option<usize>,
    #[serde(default)]
    pub include_proposed: bool,
    #[serde(flatten)]
    pub validity: Validity,
}

/// Which relationships a query follows.
#[derive(Clone)]
struct EdgeFilter {
    include_proposed: bool,
    types: Option<Vec<String>>,
    /// Only relationships valid at some time within these bounds.
    window: Option<(i64, i64)>,
}

fn status_list(include_proposed: bool) -> &'static str {
    if include_proposed { "('confirmed','proposed')" } else { "('confirmed')" }
}

/// Load non-merged entities by id (batched).
fn load_entities(c: &Connection, s: &Schema, ids: &[String]) -> Result<HashMap<String, Obj>> {
    let meta = s.any_table("entities")?;
    let mut out = HashMap::new();
    for chunk in ids.chunks(BATCH) {
        let sql = format!(
            "SELECT {} FROM entities WHERE merged_into IS NULL AND id IN ({})",
            meta.select_list(),
            vec!["?"; chunk.len()].join(",")
        );
        let mut st = c.prepare_cached(&sql)?;
        let rows = st.query_map(params_from_iter(chunk.iter()), |r| read_row(meta, r))?;
        for r in rows {
            let r = r?;
            if let Some(id) = r.get("id").and_then(|v| v.as_str()) {
                out.insert(id.to_string(), r);
            }
        }
    }
    Ok(out)
}

/// Follow merged_into chains to the surviving entity.
pub(crate) fn resolve_merged(c: &Connection, id: &str) -> Result<Option<String>> {
    let mut cur = id.to_string();
    for _ in 0..16 {
        let row: Option<Option<String>> = c.query_row("SELECT merged_into FROM entities WHERE id = ?", [&cur], |r| r.get(0)).optional()?;
        match row {
            None => return Ok(None),
            Some(None) => return Ok(Some(cur)),
            Some(Some(next)) => cur = next,
        }
    }
    Ok(None)
}

/// Relationships touching any of `ids` (both directions) that pass the filter, ordered by id.
fn edges_touching(c: &Connection, s: &Schema, ids: &[String], f: &EdgeFilter) -> Result<Vec<Obj>> {
    let meta = s.any_table("relationships")?;
    let mut out = vec![];
    for chunk in ids.chunks(BATCH) {
        let ph = vec!["?"; chunk.len()].join(",");
        let mut params: Vec<SqlValue> = chunk.iter().map(|x| SqlValue::Text(x.clone())).collect();
        params.extend(chunk.iter().map(|x| SqlValue::Text(x.clone())));
        let mut more = String::new();
        if let Some(t) = f.types.as_ref().filter(|t| !t.is_empty()) {
            more = format!(" AND type IN ({})", vec!["?"; t.len()].join(","));
            params.extend(t.iter().map(|x| SqlValue::Text(x.clone())));
        }
        if let Some((lo, hi)) = f.window {
            // valid at some time within the bounds; a missing date leaves that side open
            more.push_str(" AND (valid_from IS NULL OR valid_from <= ?) AND (valid_to IS NULL OR valid_to >= ?)");
            params.push(SqlValue::Integer(hi));
            params.push(SqlValue::Integer(lo));
        }
        let sql = format!(
            "SELECT {} FROM relationships WHERE (from_id IN ({ph}) OR to_id IN ({ph})) AND status IN {}{more} ORDER BY id",
            meta.select_list(),
            status_list(f.include_proposed)
        );
        let mut st = c.prepare_cached(&sql)?;
        let rows = st.query_map(params_from_iter(params), |r| read_row(meta, r))?;
        for r in rows {
            out.push(r?);
        }
    }
    // an edge with both ends in different chunks comes twice; one order for every caller
    out.sort_by(|a, b| a.get("id").and_then(|v| v.as_str()).cmp(&b.get("id").and_then(|v| v.as_str())));
    out.dedup_by(|a, b| a.get("id") == b.get("id"));
    Ok(out)
}

fn endpoints(e: &Obj) -> (String, String) {
    (
        e.get("from_id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        e.get("to_id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
    )
}

/// Add to every edge how much evidence is attached to it (N10): `evidenceCount` rows, `evidenceIndependent`
/// of them from different origins (reports sharing an `origin_key` are one confirmation). "Confirmed" says
/// who decided; only these numbers say whether anything backs the decision.
fn with_evidence(c: &Connection, edges: Vec<Obj>) -> Result<Vec<Value>> {
    let ids: Vec<String> = edges.iter().filter_map(|e| e.get("id").and_then(|v| v.as_str()).map(String::from)).collect();
    let mut counts: HashMap<String, (i64, i64)> = HashMap::new();
    for chunk in ids.chunks(BATCH) {
        let sql = format!(
            "SELECT relationship_id, count(*), count(DISTINCT COALESCE(NULLIF(origin_key, ''), id)) FROM evidence
             WHERE relationship_id IN ({}) GROUP BY relationship_id",
            vec!["?"; chunk.len()].join(",")
        );
        let mut st = c.prepare_cached(&sql)?;
        let rows = st.query_map(params_from_iter(chunk.iter()), |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))?;
        for r in rows {
            let (id, n, independent) = r?;
            counts.insert(id, (n, independent));
        }
    }
    Ok(edges
        .into_iter()
        .map(|mut e| {
            let (n, independent) = e.get("id").and_then(|v| v.as_str()).and_then(|id| counts.get(id)).copied().unwrap_or((0, 0));
            e.insert("evidenceCount".into(), json!(n));
            e.insert("evidenceIndependent".into(), json!(independent));
            Value::Object(e)
        })
        .collect())
}

/// Edges among a node set.
fn edges_among(c: &Connection, s: &Schema, nodes: &HashSet<String>, f: &EdgeFilter) -> Result<Vec<Value>> {
    let mut ids: Vec<String> = nodes.iter().cloned().collect();
    ids.sort();
    let among: Vec<Obj> = edges_touching(c, s, &ids, f)?
        .into_iter()
        .filter(|e| {
            let (from, to) = endpoints(e);
            nodes.contains(&from) && nodes.contains(&to)
        })
        .collect();
    with_evidence(c, among)
}

/// Levels `graph.neighbors` searches at most, whatever is asked for.
const MAX_DEPTH: usize = 6;

/// Neighbourhood of the given entities. The answer says where it is incomplete (N8):
/// - `depthUsed`: levels searched, at most 6. Asking for more is only reported (`truncated`, `limitedBy`
///   contains "depth") when something lies beyond the last level.
/// - At the node limit the neighbours with the smallest ids are kept, so the same question gives the same
///   answer. `omitted` counts the neighbours of the last level that did not fit; what lies behind them was
///   not looked at. `limitedBy` then contains "limit".
pub fn neighbors(i: &Inner, a: NeighborArgs) -> Result<Value> {
    let s = i.schema();
    let asked = a.depth.unwrap_or(1);
    let depth = asked.min(MAX_DEPTH);
    let limit = a.limit.unwrap_or(300).clamp(1, 10_000);
    let filter = EdgeFilter { include_proposed: a.include_proposed, types: a.types.clone(), window: a.validity.window()? };
    i.db.read(|c| {
        let mut seeds = vec![];
        for id in &a.ids {
            if let Some(r) = resolve_merged(c, id)?
                && !seeds.contains(&r) {
                    seeds.push(r);
                }
        }
        let mut nodes: HashMap<String, Obj> = load_entities(c, &s, &seeds)?;
        let mut order: Vec<String> = seeds.iter().filter(|x| nodes.contains_key(*x)).cloned().collect();
        let mut frontier = order.clone();
        let etypes: Option<HashSet<String>> = a.entity_types.as_ref().filter(|t| !t.is_empty()).map(|t| t.iter().cloned().collect());
        // neighbours of the frontier that are not part of the answer yet, alive and of a wanted type, by id
        let step = |frontier: &[String], nodes: &HashMap<String, Obj>| -> Result<Vec<(String, Obj)>> {
            let edges = edges_touching(c, &s, frontier, &filter)?;
            let frontier_set: HashSet<&String> = frontier.iter().collect();
            let mut cand: Vec<String> = vec![];
            let mut cand_set = HashSet::new();
            for e in &edges {
                let (f, t) = endpoints(e);
                for (x, y) in [(&f, &t), (&t, &f)] {
                    if frontier_set.contains(x) && !nodes.contains_key(y) && cand_set.insert(y.clone()) {
                        cand.push(y.clone());
                    }
                }
            }
            cand.sort();
            let mut loaded = load_entities(c, &s, &cand)?;
            let wanted = |row: &Obj| etypes.as_ref().is_none_or(|et| row.get("type").and_then(|v| v.as_str()).is_some_and(|t| et.contains(t)));
            Ok(cand.into_iter().filter_map(|id| loaded.remove(&id).filter(|row| wanted(row)).map(|row| (id, row))).collect())
        };
        let mut omitted = 0;
        let mut limited_by: Vec<&str> = vec![];
        for _ in 0..depth {
            if frontier.is_empty() {
                break;
            }
            let found = step(&frontier, &nodes)?;
            let room = limit.saturating_sub(nodes.len());
            if found.len() > room {
                omitted = found.len() - room;
                limited_by.push("limit");
            }
            frontier.clear();
            for (id, row) in found.into_iter().take(room) {
                nodes.insert(id.clone(), row);
                order.push(id.clone());
                frontier.push(id);
            }
            if omitted > 0 {
                break;
            }
        }
        // more depth was asked for than is searched: only a cut if the next level would have added something
        if asked > depth && omitted == 0 && !frontier.is_empty() && !step(&frontier, &nodes)?.is_empty() {
            limited_by.push("depth");
        }
        let set: HashSet<String> = nodes.keys().cloned().collect();
        let edges = edges_among(c, &s, &set, &filter)?;
        let nodes_out: Vec<Value> = order.into_iter().filter_map(|id| nodes.remove(&id)).map(Value::Object).collect();
        Ok(json!({ "nodes": nodes_out, "edges": edges, "truncated": !limited_by.is_empty(), "depthUsed": depth, "omitted": omitted, "limitedBy": limited_by }))
    })
}

/// Result of one path search.
enum Search {
    /// Entity ids and relationships in path order.
    Found(Vec<String>, Vec<Obj>),
    /// `exhausted`: one side ran out of unvisited neighbours, so there is no connection at all.
    /// Otherwise the search stopped at the depth or size limit and a longer path may exist.
    NotFound { exhausted: bool },
}

/// Bidirectional breadth-first search over the relationships that pass the filter.
fn search_path(c: &Connection, s: &Schema, from: &str, to: &str, max_depth: usize, filter: &EdgeFilter) -> Result<Search> {
    // parent maps: node -> (previous node, edge)
    let mut pa: HashMap<String, Option<(String, Obj)>> = HashMap::from([(from.to_string(), None)]);
    let mut pb: HashMap<String, Option<(String, Obj)>> = HashMap::from([(to.to_string(), None)]);
    let mut fa = vec![from.to_string()];
    let mut fb = vec![to.to_string()];
    let mut meet: Option<String> = None;
    let mut visited_total = 2usize;
    let mut gave_up = false;
    let mut last_was_a = false;
    for _ in 0..max_depth {
        if fa.is_empty() || fb.is_empty() {
            break;
        }
        // the smaller side grows; equal sides take turns, so an isolated end is noticed at once
        let expand_a = if fa.len() == fb.len() { !last_was_a } else { fa.len() < fb.len() };
        last_was_a = expand_a;
        let (frontier, parents, other) = if expand_a { (&mut fa, &mut pa, &pb) } else { (&mut fb, &mut pb, &pa) };
        let edges = edges_touching(c, s, frontier, filter)?;
        let fset: HashSet<String> = frontier.iter().cloned().collect();
        let mut cand: Vec<(String, String, Obj)> = vec![];
        for e in edges {
            let (f, t) = endpoints(&e);
            if fset.contains(&f) && !parents.contains_key(&t) {
                cand.push((t.clone(), f.clone(), e.clone()));
            }
            if fset.contains(&t) && !parents.contains_key(&f) {
                cand.push((f, t, e));
            }
        }
        let ids: Vec<String> = cand.iter().map(|x| x.0.clone()).collect::<HashSet<_>>().into_iter().collect();
        let alive = load_entities(c, s, &ids)?;
        let mut next = vec![];
        for (n, prev, e) in cand {
            if !alive.contains_key(&n) || parents.contains_key(&n) {
                continue;
            }
            parents.insert(n.clone(), Some((prev, e)));
            visited_total += 1;
            if other.contains_key(&n) {
                meet = Some(n);
                break;
            }
            next.push(n);
        }
        *frontier = next;
        if meet.is_some() {
            break;
        }
        if visited_total > 200_000 {
            gave_up = true;
            break;
        }
    }
    // both sides still had somewhere to go: not finding a path proves nothing
    let Some(m) = meet else { return Ok(Search::NotFound { exhausted: !gave_up && (fa.is_empty() || fb.is_empty()) }) };
    let mut path_nodes = vec![m.clone()];
    let mut path_edges = vec![];
    let mut cur = m.clone();
    while let Some(Some((prev, e))) = pa.get(&cur) {
        path_edges.insert(0, e.clone());
        path_nodes.insert(0, prev.clone());
        cur = prev.clone();
    }
    cur = m;
    while let Some(Some((next, e))) = pb.get(&cur) {
        path_edges.push(e.clone());
        path_nodes.push(next.clone());
        cur = next.clone();
    }
    Ok(Search::Found(path_nodes, path_edges))
}

/// Was there a time at which every relationship of the path was valid? Missing dates leave a side open.
fn temporal_overlap(edges: &[Obj]) -> bool {
    let date = |e: &Obj, k: &str| e.get(k).and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)));
    let latest_start = edges.iter().filter_map(|e| date(e, "valid_from")).max();
    let earliest_end = edges.iter().filter_map(|e| date(e, "valid_to")).min();
    !matches!((latest_start, earliest_end), (Some(start), Some(end)) if start > end)
}

/// Shortest connection between two entities (bidirectional breadth-first search, direction of a
/// relationship does not matter). Nodes and edges come in path order: edge k joins node k and node k+1.
/// - No path: `exhausted: true` means there is no connection; `exhausted: false` (= `truncated: true`) that the
///   search stopped at `maxDepth` or its size limit and a longer one may exist.
/// - With `includeProposed` confirmed relationships are searched first. Only when they give no path within
///   `maxDepth` is one over proposed relationships returned: `usesProposed: true`, and `confirmedExhausted`
///   says whether a confirmed path is ruled out (true) or merely not found within the depth (false).
/// - `temporalOverlap: false`: the relationships of the path were never valid at the same time (N7).
pub fn shortest_path(i: &Inner, a: PathArgs) -> Result<Value> {
    let s = i.schema();
    let max_depth = a.max_depth.unwrap_or(6).clamp(1, 12);
    let window = a.validity.window()?;
    i.db.read(|c| {
        let empty = |exhausted: bool| json!({ "nodes": [], "edges": [], "truncated": !exhausted, "exhausted": exhausted, "depthUsed": max_depth });
        let (Some(from), Some(to)) = (resolve_merged(c, &a.from)?, resolve_merged(c, &a.to)?) else { return Ok(empty(true)) };
        if from == to {
            let n = load_entities(c, &s, std::slice::from_ref(&from))?;
            return Ok(json!({ "nodes": n.into_values().map(Value::Object).collect::<Vec<_>>(), "edges": [], "truncated": false, "exhausted": true,
                "depthUsed": max_depth, "usesProposed": false, "temporalOverlap": true }));
        }
        let filter = |include_proposed: bool| EdgeFilter { include_proposed, types: None, window };
        let confirmed = search_path(c, &s, &from, &to, max_depth, &filter(false))?;
        let (found, confirmed_exhausted) = match confirmed {
            Search::Found(..) => (confirmed, None),
            Search::NotFound { exhausted } if a.include_proposed => (search_path(c, &s, &from, &to, max_depth, &filter(true))?, Some(exhausted)),
            Search::NotFound { .. } => (confirmed, None),
        };
        let (path_nodes, path_edges) = match found {
            Search::Found(n, e) => (n, e),
            Search::NotFound { exhausted } => return Ok(empty(exhausted)),
        };
        let mut loaded = load_entities(c, &s, &path_nodes)?;
        let nodes: Vec<Value> = path_nodes.iter().filter_map(|id| loaded.remove(id)).map(Value::Object).collect();
        let uses_proposed = path_edges.iter().any(|e| e.get("status").and_then(|v| v.as_str()) != Some("confirmed"));
        let mut out = json!({ "nodes": nodes, "truncated": false, "exhausted": true, "depthUsed": max_depth, "usesProposed": uses_proposed,
            "temporalOverlap": temporal_overlap(&path_edges) });
        if let Some(ce) = confirmed_exhausted.filter(|_| uses_proposed) {
            out["confirmedExhausted"] = json!(ce);
        }
        out["edges"] = Value::Array(with_evidence(c, path_edges)?);
        Ok(out)
    })
}

pub fn case_graph(i: &Inner, case_id: &str) -> Result<Value> {
    let s = i.schema();
    i.db.read(|c| {
        let mut st = c.prepare_cached("SELECT ref_id FROM case_items WHERE case_id = ? AND kind = 'entity' AND ref_id IS NOT NULL")?;
        let ids: Vec<String> = st.query_map([case_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        let mut resolved = vec![];
        for id in ids {
            if let Some(r) = resolve_merged(c, &id)?
                && !resolved.contains(&r) {
                    resolved.push(r);
                }
        }
        let mut nodes = load_entities(c, &s, &resolved)?;
        let set: HashSet<String> = nodes.keys().cloned().collect();
        let edges = edges_among(c, &s, &set, &EdgeFilter { include_proposed: true, types: None, window: None })?;
        let out: Vec<Value> = resolved.iter().filter_map(|id| nodes.remove(id)).map(Value::Object).collect();
        Ok(json!({ "nodes": out, "edges": edges, "truncated": false }))
    })
}

// ───────────────────────────── duplicates ─────────────────────────────

// Scores order the suspicions for manual review. They are chosen, not measured: no labelled pairs exist yet.
/// Same value in an external register: the strongest hint, short of certain because ids are typed in by hand.
const SCORE_SAME_ID: f64 = 0.99;
/// Same name, legal form and country: likely, but below a shared id because names are not unique.
const SCORE_SAME_NAME: f64 = 0.9;
/// Country or legal form missing on one side: nothing contradicts the match, nothing confirms it.
const SCORE_UNKNOWN_DETAIL: f64 = 0.75;
/// "Müller GmbH" and "Müller AG" are different legal persons, often of one group.
const SCORE_OTHER_LEGAL_FORM: f64 = 0.6;
/// Same name in another country: mostly a subsidiary or a coincidence.
const SCORE_OTHER_COUNTRY: f64 = 0.5;
/// One register id agrees and another contradicts: one of the records holds a wrong id, worth a look.
const SCORE_ID_CONTRADICTION: f64 = 0.5;
/// Same name and nothing else apart, but different ids in a register that gives one id per entity: most likely two
/// entities of the same name, possibly one wrong id. Shown as doubtful, below every other suspicion (U6 wish 6).
const SCORE_NAME_BUT_OTHER_ID: f64 = 0.3;
/// Similar spelling always ranks below the identical name with the same details.
const SIMILAR_NAME_FACTOR: f64 = 0.8;
/// Names that many entities share (very short ones, a surname alone) say little.
const SHORT_NAME_FACTOR: f64 = 0.8;
const SHORT_NAME_CHARS: usize = 5;
const MIN_SIMILARITY: f64 = 0.9;
/// Registers that give one entity exactly one id; different values mean different entities.
const UNIQUE_IDS: &[&str] = &["lei", "wikidata"];
/// Limits for the scan over all entities (a search for one entity compares against everything).
const MAX_PARTNERS: usize = 50;
const MAX_TOKEN_BLOCK: usize = 150;

struct Ent {
    id: String,
    etype: String,
    norm: String,
    legal_form: Option<String>,
    country: Option<String>,
    /// (register, value), both lowercase
    ext: Vec<(String, String)>,
}

/// Score and reason for a pair, or None when nothing suggests a duplicate or register ids rule it out.
fn score_pair(a: &Ent, b: &Ent) -> Option<(f64, String)> {
    let same_id = a.ext.iter().filter(|x| b.ext.contains(x)).map(|(k, _)| k.as_str());
    let same_id = same_id.min_by_key(|k| (!UNIQUE_IDS.contains(k), *k));
    let conflict = UNIQUE_IDS.iter().find(|u| {
        let of = |e: &Ent| e.ext.iter().find(|(k, _)| k == *u).map(|(_, v)| v.clone());
        matches!((of(a), of(b)), (Some(x), Some(y)) if x != y)
    });
    let other_id = match (same_id, conflict) {
        (Some(k), None) => return Some((SCORE_SAME_ID, format!("same_external_id:{k}"))),
        (Some(k), Some(u)) if UNIQUE_IDS.contains(&k) => {
            return Some((SCORE_ID_CONTRADICTION, format!("same_external_id:{k};conflicting_external_id:{u}")));
        }
        (Some(_), Some(_)) => return None,
        (None, conflict) => conflict,
    };
    if a.etype != b.etype || a.norm.is_empty() || b.norm.is_empty() {
        return None;
    }
    if let Some(u) = other_id {
        // only the identical name with nothing else apart; any second difference makes it two entities
        let apart = a.norm != b.norm
            || matches!((&a.legal_form, &b.legal_form), (Some(x), Some(y)) if x != y)
            || matches!((&a.country, &b.country), (Some(x), Some(y)) if x != y);
        if apart {
            return None;
        }
        let short = |e: &Ent| e.norm.chars().count() < SHORT_NAME_CHARS || (e.etype == "person" && !e.norm.contains(' '));
        let (factor, tail) = if short(a) || short(b) { (SHORT_NAME_FACTOR, ";short_name") } else { (1.0, "") };
        return Some((((SCORE_NAME_BUT_OTHER_ID * factor) * 1000.0).round() / 1000.0, format!("same_name;conflicting_external_id:{u}{tail}")));
    }
    let mut factor = 1.0;
    let mut reasons = vec!["same_name"];
    if a.norm != b.norm {
        let sim = strsim::jaro_winkler(&a.norm, &b.norm).max(strsim::normalized_levenshtein(&a.norm, &b.norm));
        if sim < MIN_SIMILARITY {
            return None;
        }
        factor = sim * SIMILAR_NAME_FACTOR;
        reasons = vec!["similar_name"];
    }
    let mut score = SCORE_SAME_NAME;
    let mut lower = |to: f64, why: &'static str| {
        score = score.min(to);
        reasons.push(why);
    };
    match (&a.legal_form, &b.legal_form) {
        (Some(x), Some(y)) if x != y => lower(SCORE_OTHER_LEGAL_FORM, "different_legal_form"),
        (Some(_), None) | (None, Some(_)) => lower(SCORE_UNKNOWN_DETAIL, "legal_form_unknown"),
        _ => {}
    }
    match (&a.country, &b.country) {
        (Some(x), Some(y)) if x != y => lower(SCORE_OTHER_COUNTRY, "different_country"),
        (Some(_), Some(_)) => {}
        _ => lower(SCORE_UNKNOWN_DETAIL, "country_unknown"),
    }
    let short = |e: &Ent| e.norm.chars().count() < SHORT_NAME_CHARS || (e.etype == "person" && !e.norm.contains(' '));
    if short(a) || short(b) {
        factor *= SHORT_NAME_FACTOR;
        reasons.push("short_name");
    }
    Some(((score * factor * 1000.0).round() / 1000.0, reasons.join(";")))
}

pub fn find_duplicates(i: &Inner, entity_id: Option<&str>, limit: usize) -> Result<Value> {
    let s = i.schema();
    let limit = limit.clamp(1, 1000);
    i.db.read(|c| {
        let mut st = c.prepare("SELECT id, type, name, country, external_ids_json FROM entities WHERE merged_into IS NULL")?;
        let ents: Vec<Ent> = st
            .query_map([], |r| {
                let ext: Option<String> = r.get(4)?;
                let mut keys = vec![];
                if let Some(Value::Object(o)) = ext.and_then(|e| serde_json::from_str::<Value>(&e).ok()) {
                    for (k, v) in o {
                        let v = match v {
                            Value::String(s) => s,
                            Value::Number(n) => n.to_string(),
                            _ => continue,
                        };
                        if !v.trim().is_empty() {
                            keys.push((register_of(&k), v.trim().to_lowercase()));
                        }
                    }
                }
                let etype: String = r.get(1)?;
                // computed here, not read from norm_name: the stored value does not know the entity type
                let (norm, legal_form) = match_name(&etype, &r.get::<_, String>(2)?);
                let country = r.get::<_, Option<String>>(3)?.map(|x| x.trim().to_uppercase()).filter(|x| !x.is_empty());
                Ok(Ent { id: r.get(0)?, etype, norm, legal_form, country, ext: keys })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut pairs: HashMap<(usize, usize), (f64, String)> = HashMap::new();
        let mut add = |a: usize, b: usize| {
            let k = if a < b { (a, b) } else { (b, a) };
            if a != b
                && !pairs.contains_key(&k)
                && let Some(p) = score_pair(&ents[a], &ents[b]) {
                    pairs.insert(k, p);
                }
        };
        if let Some(id) = entity_id {
            let f = ents.iter().position(|e| e.id == id).ok_or_else(|| CoreError::not_found(format!("entity {id} not found or merged")))?;
            for b in 0..ents.len() {
                add(f, b);
            }
        } else {
            // blocks
            let mut by_norm: HashMap<(&str, &str), Vec<usize>> = HashMap::new();
            let mut by_ext: HashMap<&(String, String), Vec<usize>> = HashMap::new();
            let mut by_token: HashMap<(&str, String), Vec<usize>> = HashMap::new();
            for (k, e) in ents.iter().enumerate() {
                if !e.norm.is_empty() {
                    by_norm.entry((&e.etype, &e.norm)).or_default().push(k);
                }
                for x in &e.ext {
                    by_ext.entry(x).or_default().push(k);
                }
                let compact: String = e.norm.chars().filter(|c| !c.is_whitespace()).collect();
                if compact.chars().count() >= 4 {
                    by_token.entry((&e.etype, format!("#{}", compact.chars().take(4).collect::<String>()))).or_default().push(k);
                }
                for t in e.norm.split(' ').filter(|t| t.chars().count() >= 3) {
                    by_token.entry((&e.etype, t.to_string())).or_default().push(k);
                }
            }
            for v in by_ext.values().chain(by_norm.values()).filter(|v| v.len() > 1) {
                for (x, &a) in v.iter().enumerate().take(MAX_PARTNERS) {
                    for &b in v.iter().skip(x + 1).take(MAX_PARTNERS) {
                        add(a, b);
                    }
                }
            }
            for v in by_token.values().filter(|v| v.len() > 1 && v.len() <= MAX_TOKEN_BLOCK) {
                for (x, &a) in v.iter().enumerate() {
                    for &b in v.iter().skip(x + 1) {
                        add(a, b);
                    }
                }
            }
        }
        let mut list: Vec<((usize, usize), (f64, String))> = pairs.into_iter().collect();
        list.sort_by(|x, y| y.1 .0.partial_cmp(&x.1 .0).unwrap_or(std::cmp::Ordering::Equal).then(x.0.cmp(&y.0)));
        list.truncate(limit);
        let ids: Vec<String> = list.iter().flat_map(|((a, b), _)| [ents[*a].id.clone(), ents[*b].id.clone()]).collect();
        let rows = load_entities(c, &s, &ids)?;
        let out: Vec<Value> = list
            .into_iter()
            .filter_map(|((a, b), (score, reason))| {
                Some(json!({ "a": rows.get(&ents[a].id)?, "b": rows.get(&ents[b].id)?, "score": score, "reason": reason }))
            })
            .collect();
        Ok(Value::Array(out))
    })
}

// ───────────────────────────── merge / unmerge ─────────────────────────────

/// Rows a merge moves from the loser to the winner: list in the merge snapshot, table, reference columns.
pub(crate) const MERGE_REFS: &[(&str, &str, &[&str])] = &[
    ("properties", "entity_properties", &["entity_id"]),
    ("relationships", "relationships", &["from_id", "to_id"]),
    ("evidence", "evidence", &["entity_id"]),
    ("caseItems", "case_items", &["ref_id"]),
    ("notes", "notes", &["entity_id"]),
    ("claims", "claims", &["subject_id", "object_id"]),
];

fn rows_where(c: &Connection, s: &Schema, table: &str, cond: &str, id: &str) -> Result<Vec<Value>> {
    let meta = s.any_table(table)?;
    let sql = format!("SELECT {} FROM \"{table}\" WHERE {cond}", meta.select_list());
    let mut st = c.prepare(&sql)?;
    let rows = st.query_map(params![id], |r| read_row(meta, r))?;
    Ok(rows.map(|r| r.map(Value::Object)).collect::<rusqlite::Result<_>>()?)
}

/// Register a key of `external_ids_json` belongs to: lower case, without the number a merge appends to a
/// second value of the same register ("HRB" and "hrb#2" are both "hrb").
fn register_of(key: &str) -> String {
    let k = key.trim().to_lowercase();
    match k.rsplit_once('#') {
        Some((base, n)) if !base.is_empty() && !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) => base.trim().to_string(),
        _ => k,
    }
}

/// Value of an external id as text; `None` for an empty value or one that is neither text nor a number.
fn id_text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.trim().to_string()).filter(|s| !s.is_empty()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// External ids of an entity as (register in lower case, key as written, value).
fn external_ids(e: &Obj) -> Vec<(String, String, String)> {
    let Some(ids) = e.get("external_ids_json").and_then(|v| v.as_object()) else { return vec![] };
    ids.iter().filter_map(|(k, v)| id_text(v).map(|v| (register_of(k), k.clone(), v))).collect()
}

/// What a merge did, beyond moving references.
pub struct MergeOutcome {
    pub id: String,
    /// Values of the loser in a register where the winner holds another one: kept on the winner under
    /// `storedAs` (N9). [{ field, winner, loser, storedAs }]
    pub kept: Vec<Value>,
    /// Values of the loser the winner did not take over, because the register allows one id per entity
    /// (forced merge). They stay on the loser's row. [{ field, winner, loser }]
    pub dropped: Vec<Value>,
}

/// What speaks against two records being the same thing: another type, or another value in a register
/// that gives every entity exactly one id (finding 21).
fn merge_conflicts(w: &Obj, l: &Obj) -> Vec<Value> {
    let mut out = vec![];
    let ty = |e: &Obj| e.get("type").and_then(json_str).unwrap_or("").to_string();
    if ty(w) != ty(l) {
        out.push(json!({ "field": "type", "winner": ty(w), "loser": ty(l) }));
    }
    let (wi, li) = (external_ids(w), external_ids(l));
    for register in UNIQUE_IDS {
        let of = |ids: &[(String, String, String)]| ids.iter().find(|(k, _, _)| k == register).map(|(_, _, v)| v.clone());
        if let (Some(a), Some(b)) = (of(&wi), of(&li))
            && a.to_lowercase() != b.to_lowercase() {
                out.push(json!({ "field": register, "winner": a, "loser": b }));
            }
    }
    out
}

/// Merge `loser` into `winner` inside an open transaction.
/// Contradicting records are only merged with `force`; otherwise the answer is `conflict` with the
/// contradictions in `detail.conflicts`. The winner's values stand, the loser's stay on the loser's row
/// (and in the snapshot) and come back with an unmerge.
/// Other registers may hold several values (a company that moved has two register numbers): a differing
/// value of the loser is kept on the winner as "<register>#2" and named in the outcome, never dropped silently.
pub fn merge_tx(c: &Connection, s: &Schema, winner: &str, loser: &str, force: bool) -> Result<MergeOutcome> {
    if winner == loser {
        return Err(CoreError::invalid("cannot merge an entity into itself"));
    }
    let meta = s.any_table("entities")?;
    let w = get_row(c, meta, &SqlValue::Text(winner.into()))?.ok_or_else(|| CoreError::not_found("winner not found"))?;
    let l = get_row(c, meta, &SqlValue::Text(loser.into()))?.ok_or_else(|| CoreError::not_found("loser not found"))?;
    if !w.get("merged_into").is_none_or(|v| v.is_null()) || !l.get("merged_into").is_none_or(|v| v.is_null()) {
        return Err(CoreError::conflict("one of the entities is already merged"));
    }
    let conflicts = merge_conflicts(&w, &l);
    if !conflicts.is_empty() && !force {
        let fields: Vec<&str> = conflicts.iter().filter_map(|x| x["field"].as_str()).collect();
        return Err(CoreError::conflict(format!("the records contradict each other ({}); merge again with force to keep the winner's values", fields.join(", ")))
            .with_detail(json!({ "conflicts": conflicts })));
    }
    let mut snapshot = json!({
        "winner": w,
        "loser": l,
        "properties": rows_where(c, s, "entity_properties", "entity_id = ?1", loser)?,
        "relationships": rows_where(c, s, "relationships", "from_id = ?1 OR to_id = ?1", loser)?,
        "evidence": rows_where(c, s, "evidence", "entity_id = ?1", loser)?,
        "caseItems": rows_where(c, s, "case_items", "kind = 'entity' AND ref_id = ?1", loser)?,
        "notes": rows_where(c, s, "notes", "entity_id = ?1", loser)?,
        "claims": rows_where(c, s, "claims", "subject_id = ?1 OR object_id = ?1", loser)?,
    });
    let now = now_ms();
    c.execute("UPDATE entity_properties SET entity_id = ?1 WHERE entity_id = ?2", params![winner, loser])?;
    c.execute("UPDATE relationships SET from_id = ?1, updated_at = ?3 WHERE from_id = ?2", params![winner, loser, now])?;
    c.execute("UPDATE relationships SET to_id = ?1, updated_at = ?3 WHERE to_id = ?2", params![winner, loser, now])?;
    // drop only the self loops created by the merge (winner <-> loser), not those that existed before
    let ids_in = |key: &str, pick: &dyn Fn(&Value) -> bool| -> Vec<String> {
        let rows = snapshot[key].as_array().into_iter().flatten();
        rows.filter(|r| pick(r)).filter_map(|r| r["id"].as_str().map(String::from)).collect()
    };
    let removed_rels = ids_in("relationships", &|r| r["from_id"] == winner || r["to_id"] == winner);
    for id in &removed_rels {
        c.execute("DELETE FROM relationships WHERE id = ?", [id])?;
    }
    c.execute("UPDATE evidence SET entity_id = ?1 WHERE entity_id = ?2", params![winner, loser])?;
    // case items: drop the loser's item where the winner is already in that case
    let winner_cases: HashSet<String> = rows_where(c, s, "case_items", "kind = 'entity' AND ref_id = ?1", winner)?
        .iter()
        .filter_map(|r| r["case_id"].as_str().map(String::from))
        .collect();
    let removed_items = ids_in("caseItems", &|r| r["case_id"].as_str().is_some_and(|id| winner_cases.contains(id)));
    for id in &removed_items {
        c.execute("DELETE FROM case_items WHERE id = ?", [id])?;
    }
    c.execute("UPDATE case_items SET ref_id = ?1 WHERE kind = 'entity' AND ref_id = ?2", params![winner, loser])?;
    c.execute("UPDATE notes SET entity_id = ?1, updated_at = ?3 WHERE entity_id = ?2", params![winner, loser, now])?;
    c.execute("UPDATE claims SET subject_id = ?1, updated_at = ?3 WHERE subject_id = ?2", params![winner, loser, now])?;
    c.execute("UPDATE claims SET object_id = ?1, updated_at = ?3 WHERE object_id = ?2", params![winner, loser, now])?;
    // aliases and external ids
    let mut aliases: Vec<Value> = w.get("aliases_json").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut push_alias = |v: &Value| {
        if let Some(sv) = v.as_str().filter(|x| !x.trim().is_empty()) {
            let exists = aliases.iter().any(|a| a.as_str().is_some_and(|a| a.eq_ignore_ascii_case(sv)))
                || w.get("name").and_then(json_str).is_some_and(|n| n.eq_ignore_ascii_case(sv));
            if !exists {
                aliases.push(Value::String(sv.to_string()));
            }
        }
    };
    if let Some(n) = l.get("name") {
        push_alias(n);
    }
    for a in l.get("aliases_json").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
        push_alias(&a);
    }
    // one register, one key: "LEI" of the loser is the winner's "lei"
    let mut ext = w.get("external_ids_json").and_then(|v| v.as_object()).cloned().unwrap_or_default();
    let (mut kept, mut dropped) = (vec![], vec![]);
    for (k, v) in l.get("external_ids_json").and_then(|v| v.as_object()).cloned().unwrap_or_default() {
        let register = register_of(&k);
        // what the winner holds in this register: (key as written, value)
        let held: Vec<(String, Option<String>)> = ext.iter().filter(|(have, _)| register_of(have) == register).map(|(have, hv)| (have.clone(), id_text(hv))).collect();
        if held.is_empty() {
            ext.insert(k, v);
            continue;
        }
        let Some(value) = id_text(&v) else { continue };
        if held.iter().any(|(_, hv)| hv.as_deref().is_some_and(|h| h.to_lowercase() == value.to_lowercase())) {
            continue;
        }
        let ours = held.iter().find_map(|(_, hv)| hv.clone()).unwrap_or_default();
        if UNIQUE_IDS.contains(&register.as_str()) {
            // only reached with `force`: two values here mean two entities, the winner's stands
            dropped.push(json!({ "field": register, "winner": ours, "loser": value }));
            continue;
        }
        let base = held.iter().map(|(key, _)| key.as_str()).find(|key| !key.contains('#')).unwrap_or(register.as_str()).trim().to_string();
        let stored_as = (2..).map(|n| format!("{base}#{n}")).find(|key| !ext.contains_key(key)).unwrap_or_default();
        ext.insert(stored_as.clone(), v);
        kept.push(json!({ "field": register, "winner": ours, "loser": value, "storedAs": stored_as }));
    }
    let mut w2 = w.clone();
    w2.insert("aliases_json".into(), Value::Array(aliases));
    w2.insert("external_ids_json".into(), Value::Object(ext));
    for k in ["description", "country", "lat", "lon"] {
        if w2.get(k).is_none_or(|v| v.is_null())
            && let Some(v) = l.get(k).filter(|v| !v.is_null()) {
                w2.insert(k.into(), v.clone());
            }
    }
    w2.insert("updated_at".into(), json!(now));
    put_raw(c, s, "entities", &w2)?;
    let mut l2 = l.clone();
    l2.insert("merged_into".into(), json!(winner));
    l2.insert("updated_at".into(), json!(now));
    put_raw(c, s, "entities", &l2)?; // index removes merged entities
    // what unmerge needs to tell the effects of this merge from later changes
    snapshot["winnerAfter"] = json!(w2);
    snapshot["removed"] = json!([removed_rels, removed_items].concat());
    let id = uuid();
    c.execute(
        "INSERT INTO merge_log (id, winner_id, loser_id, snapshot_json, at) VALUES (?,?,?,?,?)",
        params![id, winner, loser, snapshot.to_string(), now],
    )?;
    Ok(MergeOutcome { id, kept, dropped })
}

/// Equality that tolerates the last digit lost when a float went through the JSON snapshot.
fn same_value(a: &Value, b: &Value) -> bool {
    a == b || matches!((a.as_f64(), b.as_f64()), (Some(x), Some(y)) if (x - y).abs() < 1e-9)
}

/// Winner's field after an unmerge: the old value if nobody touched it since the merge. From lists and
/// id maps edited later only the parts that the merge had added are taken out.
fn field_without_merge(before: &Value, after: &Value, current: &Value) -> Value {
    if same_value(after, current) {
        return before.clone();
    }
    match (after, current) {
        (Value::Array(aft), Value::Array(cur)) => {
            let old = before.as_array().cloned().unwrap_or_default();
            Value::Array(cur.iter().filter(|x| old.contains(x) || !aft.contains(x)).cloned().collect())
        }
        (Value::Object(aft), Value::Object(cur)) => {
            let kept = cur.iter().filter(|(k, v)| before.get(k).is_some() || aft.get(*k) != Some(v));
            Value::Object(kept.map(|(k, v)| (k.clone(), v.clone())).collect())
        }
        _ => current.clone(),
    }
}

fn row_exists(c: &Connection, table: &str, id: &Value) -> Result<bool> {
    Ok(c.query_row(&format!("SELECT EXISTS(SELECT 1 FROM \"{table}\" WHERE id = ?)"), [id.as_str()], |r| r.get(0))?)
}

/// Undo a merge. Only its own effects are reverted; edits and deletions made since then stay.
pub fn unmerge_tx(c: &Connection, s: &Schema, merge_id: &str) -> Result<()> {
    let (snap, undone, at, seq): (String, Option<i64>, i64, i64) = c
        .query_row("SELECT snapshot_json, undone_at, at, rowid FROM merge_log WHERE id = ?", [merge_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .optional()?
        .ok_or_else(|| CoreError::not_found("merge not found"))?;
    if undone.is_some() {
        return Err(CoreError::conflict("merge was already undone"));
    }
    let snap: Value = serde_json::from_str(&snap)?;
    let obj = |k: &str| snap.get(k).and_then(|v| v.as_object()).cloned().ok_or_else(|| CoreError::db("merge snapshot incomplete"));
    let id_of = |o: &Obj| o.get("id").and_then(json_str).map(String::from).ok_or_else(|| CoreError::db("merge snapshot incomplete"));
    let (before, loser_before) = (obj("winner")?, obj("loser")?);
    let (winner, loser) = (id_of(&before)?, id_of(&loser_before)?);
    let later: Option<String> = c
        .query_row(
            "SELECT id FROM merge_log WHERE rowid > ?1 AND undone_at IS NULL AND (winner_id IN (?2, ?3) OR loser_id IN (?2, ?3)) ORDER BY rowid DESC LIMIT 1",
            params![seq, winner, loser],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(later) = later {
        return Err(CoreError::conflict(format!("a later merge of the same entity must be undone first: {later}")).with_detail(json!({ "mergeId": later })));
    }
    let meta = s.any_table("entities")?;
    let mut l = get_row(c, meta, &SqlValue::Text(loser.clone()))?.ok_or_else(|| CoreError::not_found("the merged entity was deleted"))?;
    if l.get("merged_into").and_then(json_str) != Some(winner.as_str()) {
        return Err(CoreError::conflict("the entity is no longer merged into the recorded winner"));
    }
    // rows whose only change was the merge get their old timestamp back
    let restore_time = |row: &mut Obj, old: &Obj| {
        if let Some(t) = old.get("updated_at").filter(|_| row.get("updated_at") == Some(&json!(at))) {
            row.insert("updated_at".into(), t.clone());
        }
    };
    l.insert("merged_into".into(), Value::Null);
    restore_time(&mut l, &loser_before);
    put_raw(c, s, "entities", &l)?;
    if let Some(mut w) = get_row(c, meta, &SqlValue::Text(winner.clone()))? {
        // snapshots of older versions lack the state after the merge: treat the winner as unchanged
        let after = snap.get("winnerAfter").and_then(|v| v.as_object()).cloned().unwrap_or_else(|| w.clone());
        for (k, old) in &before {
            if let (Some(aft), Some(cur)) = (after.get(k), w.get(k))
                && !same_value(old, aft) {
                    let v = field_without_merge(old, aft, cur);
                    w.insert(k.clone(), v);
                }
        }
        put_raw(c, s, "entities", &w)?;
    }
    let removed = snap.get("removed").and_then(|v| v.as_array());
    for (key, table, refs) in MERGE_REFS.iter().copied() {
        let meta = s.any_table(table)?;
        for old in snap.get(key).and_then(|v| v.as_array()).into_iter().flatten().filter_map(|r| r.as_object()) {
            let id = id_of(old)?;
            // a case holds an entity only once; the loser may have been added again by hand
            let taken = table == "case_items"
                && c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM case_items WHERE case_id = ? AND kind = 'entity' AND ref_id = ?)",
                    params![old.get("case_id").and_then(json_str), loser],
                    |r| r.get(0),
                )?;
            if taken {
                continue;
            }
            if let Some(mut row) = get_row(c, meta, &SqlValue::Text(id.clone()))? {
                for col in refs {
                    if old.get(*col).and_then(json_str) == Some(&loser) && row.get(*col).and_then(json_str) == Some(&winner) {
                        row.insert((*col).into(), json!(loser));
                    }
                }
                restore_time(&mut row, old);
                put_raw(c, s, table, &row)?;
            } else if removed.is_none_or(|r| r.contains(&json!(id))) {
                // deleted by the merge, not by the user; its targets may be gone by now
                let target = |col: &str, t: &str| old.get(col).map_or(Ok(true), |v| row_exists(c, t, v));
                let targets_exist = match table {
                    "relationships" => target("from_id", "entities")? && target("to_id", "entities")?,
                    "case_items" => target("case_id", "cases")?,
                    _ => true,
                };
                if targets_exist {
                    put_raw(c, s, table, old)?;
                }
            }
        }
    }
    c.execute("UPDATE merge_log SET undone_at = ? WHERE id = ?", params![now_ms(), merge_id])?;
    Ok(())
}

pub fn merge(i: &Inner, winner: &str, loser: &str, force: bool) -> Result<MergeOutcome> {
    let s = i.schema();
    i.db.write(|c| {
        let tx = c.transaction()?;
        let outcome = merge_tx(&tx, &s, winner, loser, force)?;
        let id = &outcome.id;
        let ctx = Ctx::new(&s, Some("user"), None);
        let meta = s.any_table("entities")?;
        let wname: String = tx.query_row("SELECT name FROM entities WHERE id = ?", [winner], |r| r.get(0))?;
        let lname: String = tx.query_row("SELECT name FROM entities WHERE id = ?", [loser], |r| r.get(0))?;
        write_audit(
            &tx,
            &ctx,
            "merge",
            meta,
            winner,
            &format!("merge {lname} into {wname}"),
            Some(&json!({ "mergeId": id })),
            Some(&json!({ "winnerId": winner, "loserId": loser })),
            None,
        )?;
        tx.commit()?;
        Ok(outcome)
    })
}

pub fn unmerge(i: &Inner, merge_id: &str) -> Result<()> {
    let s = i.schema();
    i.db.write(|c| {
        let tx = c.transaction()?;
        unmerge_tx(&tx, &s, merge_id)?;
        // the merge is no longer undoable through the audit stack
        tx.execute(
            "UPDATE audit_logs SET undone = 2 WHERE action = 'merge' AND json_extract(before_json, '$.mergeId') = ?",
            [merge_id],
        )?;
        let (winner, loser, label): (String, String, String) = tx.query_row(
            "SELECT m.winner_id, m.loser_id, 'unmerge ' || l.name || COALESCE(' from ' || w.name, '')
             FROM merge_log m JOIN entities l ON l.id = m.loser_id LEFT JOIN entities w ON w.id = m.winner_id WHERE m.id = ?",
            [merge_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let ctx = Ctx::new(&s, Some("user"), None);
        let after = json!({ "mergeId": merge_id, "winnerId": winner, "loserId": loser });
        write_audit(&tx, &ctx, "unmerge", s.any_table("entities")?, &loser, &label, None, Some(&after), None)?;
        // a record only: audit undo cannot revert an unmerge and must not stop at it
        tx.execute("UPDATE audit_logs SET undone = 2 WHERE id = last_insert_rowid()", [])?;
        tx.commit()?;
        Ok(())
    })
}
