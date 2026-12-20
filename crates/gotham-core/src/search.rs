//! Unified search: a small query parser (words, "phrases", AND/OR/NOT, -word, parentheses, prefix*,
//! field filters) compiled to a safely quoted FTS5 MATCH expression plus SQL filters; BM25 ranking with
//! title weight, snippets, facets and a trigram fallback ranked by string similarity.
//! The parser never fails: anything it does not understand is treated as plain words or dropped.
//!
//! What a caller can rely on (findings 11 to 18 of docs/review/data-verifier.md):
//! - `total` and the facets count exact hits only; fuzzy suggestions are counted in `fuzzyTotal`.
//! - AI-written text is searched, but a hit that needs it says `matchedIn: "ai"`.
//! - Documents longer than the main index are evaluated through their chunks, as whole documents.
//! - ß and ss, composed and decomposed umlauts are the same; field filters ignore case in every alphabet.
//! - Filters from the interface and from the text narrow each other, they never widen.

use crate::error::Result;
use crate::util::{fold, parse_date, sz_variants, Zone};
use crate::Inner;
use unicode_normalization::UnicodeNormalization;
use rusqlite::types::Value as SqlValue;
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::time::Instant;

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    #[serde(default)]
    pub text: String,
    pub kinds: Option<Vec<String>>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub fuzzy: Option<bool>,
    pub after: Option<i64>,
    pub before: Option<i64>,
    pub bbox: Option<[f64; 4]>,
    pub country: Option<String>,
    pub source: Option<String>,
    #[serde(rename = "type")]
    pub type_: Option<String>,
    /// Offset of the user's time zone east of UTC in minutes, for `after:`/`before:` in the text.
    /// Without it the time zone of this computer applies.
    pub tz_offset_min: Option<i32>,
    /// false: leave AI-written text out of the search (default true; such hits are marked `matchedIn: "ai"`)
    pub include_ai: Option<bool>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub kind: String,
    pub ref_id: String,
    pub title: String,
    pub snippet: String,
    #[serde(rename = "type")]
    pub type_: Option<String>,
    pub source: Option<String>,
    pub country: Option<String>,
    pub place: Option<String>,
    pub at: Option<i64>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub score: f64,
    pub fuzzy: bool,
    /// "ai": the hit only exists because of AI-written text; the original does not contain the query.
    pub matched_in: &'static str,
    /// What `at` is: event | published | seen (first fetch) | updated | created
    pub at_kind: Option<String>,
    /// The text is longer than the main index holds. Documents are then searched through their chunks
    /// (complete); of a report only the beginning is searchable.
    pub truncated: bool,
    /// Page of the best passage, for such documents.
    pub page: Option<i64>,
}

#[derive(Debug, Serialize, Default)]
pub struct Facets {
    pub kind: BTreeMap<String, i64>,
    pub source: BTreeMap<String, i64>,
    #[serde(rename = "type")]
    pub type_: BTreeMap<String, i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    /// Exact hits. Fuzzy suggestions are not part of it.
    pub total: i64,
    /// Hits with `fuzzy: true` appended to `hits` (only when there are fewer than 5 exact ones).
    pub fuzzy_total: i64,
    pub hits: Vec<SearchHit>,
    pub took_ms: i64,
    pub facets: Facets,
    pub parsed: String,
}

// ───────────────────────────── lexer / parser ─────────────────────────────

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Word(String, bool), // text, prefix
    Phrase(String),
    And,
    Or,
    Not,
    Minus,
    LParen,
    RParen,
    Field(String, String),
}

const FIELDS: &[&str] = &["type", "kind", "country", "source", "location", "after", "before"];

fn lex(input: &str) -> Vec<Tok> {
    let chars: Vec<char> = input.chars().take(2000).collect();
    let mut out = vec![];
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        match c {
            '(' => {
                out.push(Tok::LParen);
                i += 1;
            }
            ')' => {
                out.push(Tok::RParen);
                i += 1;
            }
            '"' | '\u{201C}' | '\u{201D}' | '\u{201E}' => {
                let mut j = i + 1;
                let mut s = String::new();
                while j < chars.len() && !matches!(chars[j], '"' | '\u{201C}' | '\u{201D}' | '\u{201E}') {
                    s.push(chars[j]);
                    j += 1;
                }
                out.push(Tok::Phrase(s));
                i = j + 1;
            }
            '-' if i + 1 < chars.len() && !chars[i + 1].is_whitespace() && (i == 0 || chars[i - 1].is_whitespace() || chars[i - 1] == '(') => {
                out.push(Tok::Minus);
                i += 1;
            }
            _ => {
                let mut j = i;
                let mut w = String::new();
                while j < chars.len() && !chars[j].is_whitespace() && !matches!(chars[j], '(' | ')' | '"' | '\u{201C}' | '\u{201D}' | '\u{201E}') {
                    w.push(chars[j]);
                    j += 1;
                }
                i = j;
                // field:value / field:"quoted value"
                if let Some(pos) = w.find(':') {
                    let (f, v) = (w[..pos].to_ascii_lowercase(), &w[pos + 1..]);
                    if FIELDS.contains(&f.as_str()) {
                        if v.is_empty() && i < chars.len() && chars[i] == '"' {
                            let mut k = i + 1;
                            let mut s = String::new();
                            while k < chars.len() && chars[k] != '"' {
                                s.push(chars[k]);
                                k += 1;
                            }
                            i = k + 1;
                            out.push(Tok::Field(f, s));
                        } else {
                            // an empty value is kept so that the parser can drop a preceding minus with it
                            out.push(Tok::Field(f, v.to_string()));
                        }
                        continue;
                    }
                }
                match w.as_str() {
                    "AND" | "UND" | "&&" => out.push(Tok::And),
                    "OR" | "ODER" | "||" | "|" => out.push(Tok::Or),
                    "NOT" | "NICHT" => out.push(Tok::Not),
                    _ => {
                        let prefix = w.ends_with('*');
                        let cleaned: String = w.chars().filter(|c| *c != '*').collect();
                        out.push(Tok::Word(cleaned, prefix));
                    }
                }
            }
        }
    }
    out
}

#[derive(Debug, Clone)]
enum Node {
    Term(String, bool),
    Phrase(String),
    And(Vec<Node>),
    Or(Vec<Node>),
    Not(Box<Node>),
}

struct Parser {
    toks: Vec<Tok>,
    pos: usize,
    depth: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.pos)
    }
    fn expr(&mut self) -> Option<Node> {
        let mut parts = vec![];
        if let Some(n) = self.and_expr() {
            parts.push(n);
        }
        while let Some(Tok::Or) = self.peek() {
            self.pos += 1;
            if let Some(n) = self.and_expr() {
                parts.push(n);
            }
        }
        match parts.len() {
            0 => None,
            1 => parts.pop(),
            _ => Some(Node::Or(parts)),
        }
    }
    fn and_expr(&mut self) -> Option<Node> {
        let mut parts = vec![];
        loop {
            match self.peek() {
                None | Some(Tok::Or) | Some(Tok::RParen) => break,
                Some(Tok::And) => {
                    self.pos += 1;
                }
                _ => {
                    let before = self.pos;
                    if let Some(n) = self.unary() {
                        parts.push(n);
                    }
                    if self.pos == before {
                        self.pos += 1; // never loop forever
                    }
                }
            }
        }
        match parts.len() {
            0 => None,
            1 => parts.pop(),
            _ => Some(Node::And(parts)),
        }
    }
    fn unary(&mut self) -> Option<Node> {
        match self.peek() {
            Some(Tok::Not) | Some(Tok::Minus) => {
                self.pos += 1;
                self.unary().map(|n| Node::Not(Box::new(n)))
            }
            _ => self.primary(),
        }
    }
    fn primary(&mut self) -> Option<Node> {
        let t = self.peek()?.clone();
        self.pos += 1;
        match t {
            Tok::Word(w, p) => Some(Node::Term(w, p)),
            Tok::Phrase(s) => Some(Node::Phrase(s)),
            Tok::LParen => {
                self.depth += 1;
                let n = if self.depth > 32 { None } else { self.expr() };
                self.depth -= 1;
                if let Some(Tok::RParen) = self.peek() {
                    self.pos += 1;
                }
                n
            }
            _ => None,
        }
    }
}

/// Characters FTS5's unicode61 tokenizer treats as part of tokens.
fn tokenish(s: &str) -> String {
    s.chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

fn quote(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

enum Compiled {
    Pos(String),
    Neg(String),
    Empty,
}

/// MATCH expression for one word or phrase in all spellings FTS5 does not fold itself (ß and ss).
fn leaf(text: &str, prefix: bool) -> Option<String> {
    let t = tokenish(text);
    if t.is_empty() {
        return None;
    }
    let mut spellings = sz_variants(&t);
    if prefix && (t.ends_with('s') || t.ends_with('S')) && spellings.len() == 1 {
        // "stras*" may be the beginning of "Straße"
        let mut v = t.clone();
        v.pop();
        v.push('ß');
        spellings.push(v);
    }
    let star = if prefix { "*" } else { "" };
    let parts: Vec<String> = spellings.iter().map(|v| format!("{}{star}", quote(v))).collect();
    Some(if parts.len() == 1 { parts.into_iter().next().unwrap() } else { format!("({})", parts.join(" OR ")) })
}

/// What the compiled query means for the fuzzy fallback, which does not evaluate the MATCH expression.
#[derive(Debug, Default)]
struct Collected {
    words: Vec<String>,
    /// MATCH expressions of the wanted words and phrases, for ranking passages of long documents.
    leaves: Vec<String>,
    /// MATCH expressions whose rows must never be returned (`siemens -energy`).
    excluded: Vec<String>,
    /// At least one wanted word stands outside a phrase.
    loose_word: bool,
}

fn compile(n: &Node, col: &mut Collected, negated: bool) -> Compiled {
    match n {
        Node::Term(w, prefix) => {
            let Some(m) = leaf(w, *prefix) else { return Compiled::Empty };
            if !negated {
                col.words.extend(tokenish(w).split(' ').map(String::from));
                col.leaves.push(m.clone());
                col.loose_word = true;
            }
            Compiled::Pos(m)
        }
        Node::Phrase(p) => {
            let Some(m) = leaf(p, false) else { return Compiled::Empty };
            if !negated {
                col.words.extend(tokenish(p).split(' ').map(String::from));
                col.leaves.push(m.clone());
            }
            Compiled::Pos(m)
        }
        Node::Not(inner) => match compile(inner, col, !negated) {
            Compiled::Pos(s) => Compiled::Neg(s),
            Compiled::Neg(s) => Compiled::Pos(s),
            Compiled::Empty => Compiled::Empty,
        },
        Node::And(children) => {
            let mut pos = vec![];
            let mut neg = vec![];
            for c in children {
                match compile(c, col, negated) {
                    Compiled::Pos(s) => pos.push(s),
                    Compiled::Neg(s) => neg.push(s),
                    Compiled::Empty => {}
                }
            }
            if !negated && !pos.is_empty() {
                col.excluded.extend(neg.iter().cloned());
            }
            match (pos.is_empty(), neg.is_empty()) {
                (true, true) => Compiled::Empty,
                (true, false) => Compiled::Neg(format!("({})", neg.join(" OR "))),
                (false, true) => Compiled::Pos(if pos.len() == 1 { pos.pop().unwrap() } else { format!("({})", pos.join(" AND ")) }),
                (false, false) => Compiled::Pos(format!("(({}) NOT ({}))", pos.join(" AND "), neg.join(" OR "))),
            }
        }
        Node::Or(children) => {
            let mut pos = vec![];
            for c in children {
                // `a OR -b` cannot be expressed in FTS5; negative branches are dropped.
                if let Compiled::Pos(s) = compile(c, col, negated) {
                    pos.push(s);
                }
            }
            match pos.len() {
                0 => Compiled::Empty,
                1 => Compiled::Pos(pos.pop().unwrap()),
                _ => Compiled::Pos(format!("({})", pos.join(" OR "))),
            }
        }
    }
}

/// Values of `type:`, `kind:`, ... filters; one set is required, a second one excluded (`-country:DE`).
#[derive(Debug, Default)]
pub struct FieldValues {
    pub types: Vec<String>,
    pub kinds: Vec<String>,
    pub countries: Vec<String>,
    pub sources: Vec<String>,
    pub locations: Vec<String>,
}

#[derive(Debug, Default)]
pub struct Parsed {
    pub fts: Option<String>,
    pub neg_fts: Option<String>,
    pub words: Vec<String>,
    /// MATCH expressions the fuzzy fallback has to keep out (already part of `fts`).
    pub excluded: Vec<String>,
    /// False for pure phrase searches: these ask for an exact wording.
    pub allow_fuzzy: bool,
    pub include: FieldValues,
    pub exclude: FieldValues,
    pub after: Option<i64>,
    pub before: Option<i64>,
    pub notes: Vec<String>,
    /// MATCH expressions of the wanted words and phrases.
    pub leaves: Vec<String>,
    /// The query itself, for evaluating long documents chunk by chunk.
    root: Option<Node>,
}

fn normalize_kind(k: &str) -> String {
    let k = k.trim().to_lowercase();
    match k.as_str() {
        "entities" | "entität" | "entitaet" => "entity".into(),
        "documents" | "dokument" | "dokumente" | "doc" | "docs" => "document".into(),
        "articles" | "artikel" | "news" | "nachricht" | "nachrichten" => "article".into(),
        "events" | "ereignis" | "ereignisse" => "event".into(),
        "cases" | "fall" | "fälle" | "faelle" => "case".into(),
        "notes" | "notiz" | "notizen" => "note".into(),
        "locations" | "ort" | "orte" => "location".into(),
        "reports" | "bericht" | "berichte" => "report".into(),
        "organisation" => "organization".into(),
        _ => k,
    }
}

/// Scope hint: filters are applied to the whole result set, they cannot be bound to one branch of the query.
const SCOPE_HINT: &str = "(field filters apply to the whole query)";

/// Parenthesised group while field filters are pulled out of the token stream. Index 0 is the query itself.
struct Group {
    parent: usize,
    negated: bool,
    has_or: bool,
    members: usize,
}

/// Remove the `-` / `NOT` tokens directly before the next token. True when they negate it.
fn take_negation(rest: &mut Vec<Tok>) -> bool {
    let mut negated = false;
    while matches!(rest.last(), Some(Tok::Minus | Tok::Not)) {
        rest.pop();
        negated = !negated;
    }
    negated
}

/// `zone`: whose calendar `after:2024-06-01` means.
pub fn parse(text: &str, zone: Zone) -> Parsed {
    // "u" followed by a combining diaeresis is "ü" (finding 14); the lexer would split the word at the mark
    let text: String = text.nfc().collect();
    let toks = lex(&text);
    let mut parsed = Parsed::default();
    let mut rest = vec![];
    let mut groups = vec![Group { parent: 0, negated: false, has_or: false, members: 0 }];
    let mut cur = 0;
    let mut field_groups = vec![];
    for t in toks {
        if !matches!(t, Tok::And | Tok::Or | Tok::Not | Tok::Minus | Tok::RParen) {
            groups[cur].members += 1;
        }
        match t {
            Tok::Field(f, v) => {
                let negated = take_negation(&mut rest) != groups[cur].negated;
                let v = v.trim().to_string();
                if v.is_empty() {
                    continue;
                }
                field_groups.push(cur);
                let list = |v: &str| v.split(['|', ',']).map(normalize_kind).filter(|x| !x.is_empty()).collect::<Vec<_>>();
                let set = if negated { &mut parsed.exclude } else { &mut parsed.include };
                match f.as_str() {
                    "type" => set.types.extend(list(&v)),
                    "kind" => set.kinds.extend(list(&v)),
                    "country" => set.countries.extend(v.split(['|', ',']).map(|x| x.trim().to_string()).filter(|x| !x.is_empty())),
                    "source" => set.sources.push(v),
                    "location" => set.locations.push(v),
                    "after" | "before" => match parse_date(&v).and_then(|d| zone.midnight(d)) {
                        // "not after X" is "before X" and the other way round. Several bounds all hold:
                        // the latest lower and the earliest upper one decide, whatever their order in the text.
                        Some(ms) if (f == "after") != negated => parsed.after = Some(parsed.after.map_or(ms, |a| a.max(ms))),
                        Some(ms) => parsed.before = Some(parsed.before.map_or(ms, |b| b.min(ms))),
                        None => parsed.notes.push(format!("ignored {f}:{v}")),
                    },
                    _ => {}
                }
            }
            other => {
                match other {
                    Tok::LParen => {
                        let mut negated = groups[cur].negated;
                        if rest.iter().rev().take_while(|t| matches!(t, Tok::Minus | Tok::Not)).count() % 2 == 1 {
                            negated = !negated;
                        }
                        groups.push(Group { parent: cur, negated, has_or: false, members: 0 });
                        cur = groups.len() - 1;
                    }
                    Tok::RParen => cur = groups[cur].parent,
                    Tok::Or => groups[cur].has_or = true,
                    _ => {}
                }
                rest.push(other);
            }
        }
    }
    // `a OR country:DE`, `(a country:DE) OR b` and `-(a country:DE)` lose the link between word and filter.
    let loses_scope = |mut g: usize| loop {
        if groups[g].has_or || (groups[g].negated && groups[g].members > 1) {
            return true;
        }
        if g == 0 {
            return false;
        }
        g = groups[g].parent;
    };
    if field_groups.into_iter().any(loses_scope) {
        parsed.notes.push(SCOPE_HINT.into());
    }
    let mut p = Parser { toks: rest, pos: 0, depth: 0 };
    let mut nodes = vec![];
    while p.pos < p.toks.len() {
        let before = p.pos;
        if let Some(n) = p.expr() {
            nodes.push(n);
        }
        if p.pos == before {
            p.pos += 1; // stray ')' and the like
        }
    }
    let root = match nodes.len() {
        0 => None,
        1 => nodes.pop(),
        _ => Some(Node::And(nodes)),
    };
    if let Some(root) = root {
        let mut col = Collected::default();
        match compile(&root, &mut col, false) {
            Compiled::Pos(s) => parsed.fts = Some(s),
            Compiled::Neg(s) => parsed.neg_fts = Some(s),
            Compiled::Empty => {}
        }
        parsed.words = col.words;
        parsed.leaves = col.leaves;
        parsed.excluded = col.excluded;
        parsed.allow_fuzzy = col.loose_word;
        parsed.root = Some(root);
    }
    parsed.words.dedup();
    parsed
}

/// Lower bound of the time filter. The interface and the text narrow each other (finding 17).
fn after_of(p: &Parsed, q: &SearchQuery) -> Option<i64> {
    p.after.into_iter().chain(q.after).max()
}

/// Upper bound (exclusive): `before:2024-06-01` ends with May 31.
fn before_of(p: &Parsed, q: &SearchQuery) -> Option<i64> {
    p.before.into_iter().chain(q.before).min()
}

fn describe(p: &Parsed, q: &SearchQuery, zone: Zone) -> String {
    let mut parts = vec![];
    if let Some(f) = &p.fts {
        parts.push(f.clone());
    }
    if let Some(n) = &p.neg_fts {
        parts.push(format!("NOT {n}"));
    }
    for (sign, set) in [("", &p.include), ("-", &p.exclude)] {
        for (field, values) in [("type", &set.types), ("kind", &set.kinds), ("country", &set.countries), ("source", &set.sources), ("location", &set.locations)] {
            parts.extend(values.iter().map(|v| format!("{sign}{field}:{v}")));
        }
    }
    let date = |ms: i64| zone.date_of(ms).map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default();
    if let Some(a) = after_of(p, q) {
        parts.push(format!("after:{}", date(a)));
    }
    if let Some(b) = before_of(p, q) {
        parts.push(format!("before:{}", date(b)));
    }
    parts.extend(p.notes.iter().cloned());
    parts.join(" ")
}

fn like_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    o.push('%');
    for c in s.chars() {
        if matches!(c, '%' | '_' | '\\') {
            o.push('\\');
        }
        o.push(c);
    }
    o.push('%');
    o
}

/// `%text%` for LIKE on a folded column: case and accents do not matter in any alphabet (finding 16).
fn like_folded(s: &str) -> SqlValue {
    SqlValue::Text(like_escape(&fold(s)))
}

/// SQL filter conditions on `search_docs d`. Every condition narrows the result: values of one filter are
/// alternatives, but a filter from the interface and the same filter in the text must both hold (finding 18).
fn filters(p: &Parsed, q: &SearchQuery) -> (Vec<String>, Vec<SqlValue>) {
    let mut c = vec![];
    let mut v: Vec<SqlValue> = vec![];
    let folded = |list: &[String]| -> Vec<SqlValue> { list.iter().map(|x| SqlValue::Text(fold(x))).collect() };
    let ui_kinds: Vec<String> = q.kinds.clone().unwrap_or_default().iter().map(|k| normalize_kind(k)).filter(|k| !k.is_empty()).collect();
    for kinds in [&ui_kinds, &p.include.kinds] {
        if !kinds.is_empty() {
            c.push(format!("d.kind IN ({})", vec!["?"; kinds.len()].join(",")));
            v.extend(kinds.iter().cloned().map(SqlValue::Text));
        }
    }
    let ui_types: Vec<String> = q.type_.iter().flat_map(|t| t.split(['|', ','])).map(normalize_kind).filter(|x| !x.is_empty()).collect();
    for types in [&ui_types, &p.include.types] {
        if !types.is_empty() {
            let ph = vec!["?"; types.len()].join(",");
            c.push(format!("(d.kind IN ({ph}) OR fold(d.type) IN ({ph}))"));
            v.extend(folded(types));
            v.extend(folded(types));
        }
    }
    let ui_countries: Vec<String> = q.country.iter().map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect();
    for countries in [&ui_countries, &p.include.countries] {
        if !countries.is_empty() {
            c.push(format!("upper(d.country) IN ({})", vec!["upper(?)"; countries.len()].join(",")));
            v.extend(countries.iter().cloned().map(SqlValue::Text));
        }
    }
    // an empty value from the interface is "no filter", not "any source that is set"
    for s in p.include.sources.iter().chain(q.source.iter().filter(|s| !s.trim().is_empty())) {
        c.push("fold(d.source) LIKE ? ESCAPE '\\'".into());
        v.push(like_folded(s));
    }
    for l in &p.include.locations {
        c.push("(fold(d.place) LIKE ? ESCAPE '\\' OR upper(d.country) = upper(?))".into());
        v.push(like_folded(l));
        v.push(SqlValue::Text(l.clone()));
    }
    // Exclusions: a row without a value is not excluded, hence the NULL checks.
    let ex = &p.exclude;
    if !ex.kinds.is_empty() {
        c.push(format!("d.kind NOT IN ({})", vec!["?"; ex.kinds.len()].join(",")));
        v.extend(ex.kinds.iter().cloned().map(SqlValue::Text));
    }
    if !ex.types.is_empty() {
        let ph = vec!["?"; ex.types.len()].join(",");
        c.push(format!("(d.kind NOT IN ({ph}) AND (d.type IS NULL OR fold(d.type) NOT IN ({ph})))"));
        v.extend(folded(&ex.types));
        v.extend(folded(&ex.types));
    }
    if !ex.countries.is_empty() {
        c.push(format!("(d.country IS NULL OR upper(d.country) NOT IN ({}))", vec!["upper(?)"; ex.countries.len()].join(",")));
        v.extend(ex.countries.iter().cloned().map(SqlValue::Text));
    }
    for s in &ex.sources {
        c.push("(d.source IS NULL OR fold(d.source) NOT LIKE ? ESCAPE '\\')".into());
        v.push(like_folded(s));
    }
    for l in &ex.locations {
        c.push("((d.place IS NULL OR fold(d.place) NOT LIKE ? ESCAPE '\\') AND (d.country IS NULL OR upper(d.country) <> upper(?)))".into());
        v.push(like_folded(l));
        v.push(SqlValue::Text(l.clone()));
    }
    if let Some(a) = after_of(p, q) {
        c.push("d.at >= ?".into());
        v.push(SqlValue::Integer(a));
    }
    if let Some(b) = before_of(p, q) {
        c.push("d.at < ?".into());
        v.push(SqlValue::Integer(b));
    }
    if let Some([w, s, e, n]) = q.bbox
        && [w, s, e, n].iter().all(|x| x.is_finite()) {
            c.push("d.lat BETWEEN ? AND ?".into());
            v.push(SqlValue::Real(s));
            v.push(SqlValue::Real(n));
            if w <= e {
                c.push("d.lon BETWEEN ? AND ?".into());
                v.push(SqlValue::Real(w));
                v.push(SqlValue::Real(e));
            } else {
                c.push("(d.lon >= ? OR d.lon <= ?)".into());
                v.push(SqlValue::Real(w));
                v.push(SqlValue::Real(e));
            }
        }
    (c, v)
}

const DOC_COLS: &str = "d.rid, d.kind, d.ref_id, d.title, d.type, d.source, d.country, d.place, d.at, d.lat, d.lon, d.at_kind, d.truncated";
/// Number of columns in DOC_COLS: index of the first column a query adds.
const EXTRA: usize = 13;

fn hit_from_row(r: &rusqlite::Row<'_>, score: f64, snippet: String, fuzzy: bool) -> rusqlite::Result<SearchHit> {
    Ok(SearchHit {
        kind: r.get(1)?,
        ref_id: r.get(2)?,
        title: r.get(3)?,
        type_: r.get(4)?,
        source: r.get(5)?,
        country: r.get(6)?,
        place: r.get(7)?,
        at: r.get(8)?,
        lat: r.get(9)?,
        lon: r.get(10)?,
        at_kind: r.get(11)?,
        snippet,
        score,
        fuzzy,
        matched_in: "text",
        truncated: r.get(12)?,
        page: None,
    })
}

fn facet(conn: &Connection, from_where: &str, params: &[SqlValue], col: &str) -> Result<BTreeMap<String, i64>> {
    let sql = format!("SELECT {col}, count(*) FROM {from_where} GROUP BY {col} ORDER BY count(*) DESC LIMIT 30");
    let mut st = conn.prepare(&sql)?;
    let rows = st.query_map(params_from_iter(params.iter()), |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?)))?;
    let mut m = BTreeMap::new();
    for r in rows {
        let (k, n) = r?;
        if let Some(k) = k.filter(|k| !k.is_empty()) {
            m.insert(k, n);
        }
    }
    Ok(m)
}

fn count_in_facets(facets: &mut Facets, h: &SearchHit) {
    *facets.kind.entry(h.kind.clone()).or_default() += 1;
    if let Some(s) = h.source.as_ref().filter(|s| !s.is_empty()) {
        *facets.source.entry(s.clone()).or_default() += 1;
    }
    if let Some(t) = h.type_.as_ref().filter(|t| !t.is_empty()) {
        *facets.type_.entry(t.clone()).or_default() += 1;
    }
}

fn plain_snippet(body: &str) -> String {
    let s: String = body.chars().take(200).collect();
    s.replace(['\u{1}', '\u{2}'], "")
}

/// Keeps out every row a MATCH expression finds.
const NOT_MATCHING: &str = "d.rid NOT IN (SELECT rowid FROM search_fts WHERE search_fts MATCH ?)";

/// Restricts a MATCH expression to the columns that hold original text (no AI summaries).
fn original_text_only(m: &str) -> String {
    format!("{{title body place}} : ({m})")
}

/// FTS5 rejected the expression itself (as opposed to a missing table, a damaged index or an I/O error).
fn is_match_syntax(e: &crate::CoreError) -> bool {
    ["fts5: syntax error", "fts5: parser stack overflow", "fts5 expression tree is too large", "unterminated string"]
        .iter()
        .any(|m| e.message.contains(m))
}

// ───────────────────────────── long documents ─────────────────────────────
// A search document holds at most the first 400,000 bytes of a document (index.rs). For longer ones the
// query is evaluated here: every word or phrase is looked up in the beginning (search_fts) and in all chunks
// of the current version (chunks_fts), and the results are combined per document exactly like the MATCH
// expression would. "anfang AND ende" therefore finds a document with one word on page 1 and the other on
// page 900, and "wort -anderes" drops it when "anderes" stands anywhere in it.

enum DeepSet {
    Pos(HashSet<String>),
    Neg(HashSet<String>),
    Empty,
    /// Every document; only arises when wanted words are left out of the evaluation (`Scope::Exclusions`).
    All,
}

/// What `deep_eval` evaluates.
#[derive(Clone, Copy, PartialEq)]
enum Scope {
    /// The query as written.
    Query,
    /// Only what the query excludes: every wanted word counts as present. Answers "which documents does
    /// the query rule out, whatever else they contain" for the fuzzy fallback, which matches titles itself.
    Exclusions,
}

/// Long documents that contain one word or phrase, in the beginning or in any chunk.
fn deep_leaf(conn: &Connection, m: &str, with_ai: bool) -> Result<HashSet<String>> {
    let mut out = HashSet::new();
    let head = if with_ai { m.to_string() } else { original_text_only(m) };
    let mut st = conn.prepare_cached(
        "SELECT d.ref_id FROM search_fts JOIN search_docs d ON d.rid = search_fts.rowid
         WHERE search_fts MATCH ?1 AND d.kind = 'document' AND d.truncated = 1",
    )?;
    for id in st.query_map([&head], |r| r.get::<_, String>(0))? {
        out.insert(id?);
    }
    let mut st = conn.prepare_cached(
        "SELECT DISTINCT c.document_id FROM chunks_fts
         JOIN document_chunks c ON c.rid = chunks_fts.rowid
         JOIN documents doc ON doc.id = c.document_id AND doc.current_version = c.version
         JOIN search_docs d ON d.kind = 'document' AND d.ref_id = c.document_id AND d.truncated = 1
         WHERE chunks_fts MATCH ?1",
    )?;
    for id in st.query_map([m], |r| r.get::<_, String>(0))? {
        out.insert(id?);
    }
    Ok(out)
}

/// The query on whole long documents. Mirrors `compile`, including what that cannot express.
/// `negated`: the node stands below an odd number of NOTs, i.e. it is something the query excludes.
fn deep_eval(conn: &Connection, n: &Node, with_ai: bool, scope: Scope, negated: bool) -> Result<DeepSet> {
    let word = |text: &str, prefix: bool| -> Result<DeepSet> {
        Ok(match leaf(text, prefix) {
            None => DeepSet::Empty,
            Some(_) if scope == Scope::Exclusions && !negated => DeepSet::All,
            Some(m) => DeepSet::Pos(deep_leaf(conn, &m, with_ai)?),
        })
    };
    Ok(match n {
        Node::Term(w, prefix) => word(w, *prefix)?,
        Node::Phrase(p) => word(p, false)?,
        Node::Not(inner) => match deep_eval(conn, inner, with_ai, scope, !negated)? {
            DeepSet::Pos(s) => DeepSet::Neg(s),
            DeepSet::Neg(s) => DeepSet::Pos(s),
            DeepSet::Empty => DeepSet::Empty,
            DeepSet::All => DeepSet::Pos(HashSet::new()),
        },
        Node::And(children) => {
            let mut pos: Option<HashSet<String>> = None;
            let mut neg: Option<HashSet<String>> = None;
            let mut all = false;
            for c in children {
                match deep_eval(conn, c, with_ai, scope, negated)? {
                    DeepSet::Pos(s) => pos = Some(match pos { Some(p) => p.intersection(&s).cloned().collect(), None => s }),
                    DeepSet::Neg(s) => neg.get_or_insert_with(HashSet::new).extend(s),
                    DeepSet::Empty => {}
                    DeepSet::All => all = true,
                }
            }
            match (pos, neg) {
                (None, None) if all => DeepSet::All,
                (None, None) => DeepSet::Empty,
                (None, Some(n)) => DeepSet::Neg(n),
                (Some(p), None) => DeepSet::Pos(p),
                (Some(p), Some(n)) => DeepSet::Pos(p.difference(&n).cloned().collect()),
            }
        }
        Node::Or(children) => {
            let mut any = false;
            let mut all = HashSet::new();
            for c in children {
                match deep_eval(conn, c, with_ai, scope, negated)? {
                    DeepSet::Pos(s) => {
                        any = true;
                        all.extend(s);
                    }
                    DeepSet::All => return Ok(DeepSet::All),
                    DeepSet::Neg(_) | DeepSet::Empty => {}
                }
            }
            if any { DeepSet::Pos(all) } else { DeepSet::Empty }
        }
    })
}

fn has_not(n: &Node) -> bool {
    match n {
        Node::Not(_) => true,
        Node::And(c) | Node::Or(c) => c.iter().any(has_not),
        Node::Term(..) | Node::Phrase(_) => false,
    }
}

/// Long documents the query rules out through a word that stands anywhere in them (N3). The main index only
/// holds their beginning, so `NOT_MATCHING` does not see an excluded word further back.
fn deep_excluded(conn: &Connection, parsed: &Parsed, with_ai: bool) -> Result<HashSet<String>> {
    let Some(root) = parsed.root.as_ref().filter(|r| has_not(r)) else { return Ok(HashSet::new()) };
    let mut st = conn.prepare_cached("SELECT ref_id FROM search_docs WHERE kind = 'document' AND truncated = 1")?;
    let long: HashSet<String> = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<_>>()?;
    if long.is_empty() {
        return Ok(long);
    }
    Ok(match deep_eval(conn, root, with_ai, Scope::Exclusions, false)? {
        DeepSet::Pos(allowed) => long.into_iter().filter(|id| !allowed.contains(id)).collect(),
        DeepSet::Neg(excluded) => long.into_iter().filter(|id| excluded.contains(id)).collect(),
        DeepSet::All | DeepSet::Empty => HashSet::new(),
    })
}

/// Hits among the long documents that pass the filters. `None`: there are none to look at, the main index
/// answers alone. Otherwise the main query leaves long documents out and these hits are merged in.
fn deep_documents(conn: &Connection, parsed: &Parsed, fconds: &[String], fparams: &[SqlValue], include_ai: bool) -> Result<Option<Vec<SearchHit>>> {
    let Some(root) = &parsed.root else { return Ok(None) };
    let mut conds = vec!["d.kind = 'document'".to_string(), "d.truncated = 1".to_string()];
    conds.extend(fconds.iter().cloned());
    let sql = format!("SELECT {DOC_COLS}, substr(d.body, 1, 200) FROM search_docs d WHERE {}", conds.join(" AND "));
    let mut universe: BTreeMap<String, SearchHit> = BTreeMap::new();
    {
        let mut st = conn.prepare(&sql)?;
        let mut rows = st.query(params_from_iter(fparams.iter()))?;
        while let Some(r) = rows.next()? {
            let body: Option<String> = r.get(EXTRA)?;
            let hit = hit_from_row(r, 0.0, plain_snippet(&body.unwrap_or_default()), false)?;
            universe.insert(hit.ref_id.clone(), hit);
        }
    }
    if universe.is_empty() {
        return Ok(None);
    }
    let resolve = |set: DeepSet| -> HashSet<String> {
        match set {
            DeepSet::Pos(s) => s.into_iter().filter(|id| universe.contains_key(id)).collect(),
            DeepSet::Neg(s) => universe.keys().filter(|id| !s.contains(*id)).cloned().collect(),
            DeepSet::Empty => HashSet::new(),
            DeepSet::All => universe.keys().cloned().collect(),
        }
    };
    let found = resolve(deep_eval(conn, root, include_ai, Scope::Query, false)?);
    if found.is_empty() {
        return Ok(Some(vec![]));
    }
    // a hit that the original text alone would not produce is an AI hit
    let in_text = if include_ai { resolve(deep_eval(conn, root, false, Scope::Query, false)?) } else { found.clone() };
    // best passage per document: rank first, fetch the few snippets afterwards
    let mut best: BTreeMap<String, (i64, i64, f64)> = BTreeMap::new(); // document → (chunk rid, page, score)
    let rank = parsed.leaves.join(" OR ");
    if !rank.is_empty() {
        let mut st = conn.prepare_cached(
            "SELECT c.document_id, c.rid, c.page, bm25(chunks_fts) AS s FROM chunks_fts
             JOIN document_chunks c ON c.rid = chunks_fts.rowid
             JOIN documents doc ON doc.id = c.document_id AND doc.current_version = c.version
             JOIN search_docs d ON d.kind = 'document' AND d.ref_id = c.document_id AND d.truncated = 1
             WHERE chunks_fts MATCH ?1 ORDER BY s",
        )?;
        let mut rows = st.query([&rank])?;
        while let Some(r) = rows.next()? {
            let id: String = r.get(0)?;
            if found.contains(&id) && !best.contains_key(&id) {
                best.insert(id, (r.get(1)?, r.get(2)?, -r.get::<_, f64>(3)?));
            }
        }
    }
    let mut hits = vec![];
    for (id, mut hit) in universe {
        if !found.contains(&id) {
            continue;
        }
        if !in_text.contains(&id) {
            hit.matched_in = "ai";
        }
        if let Some((rid, page, score)) = best.get(&id) {
            hit.score = *score;
            hit.page = Some(*page);
            let snip: Option<String> = conn
                .prepare_cached("SELECT snippet(chunks_fts, 0, char(1), char(2), '…', 24) FROM chunks_fts WHERE chunks_fts MATCH ?1 AND rowid = ?2")?
                .query_row(rusqlite::params![rank, rid], |r| r.get(0))
                .optional()?;
            if let Some(snip) = snip {
                hit.snippet = snip;
            }
        }
        hits.push(hit);
    }
    Ok(Some(hits))
}

/// Run a search. Odd user input does not fail: a rejected MATCH falls back to plain terms. Database errors do.
pub fn query(i: &Inner, q: SearchQuery) -> Result<SearchResult> {
    let t0 = Instant::now();
    let zone = Zone::from_offset_min(q.tz_offset_min);
    let parsed = parse(&q.text, zone);
    let parsed_desc = describe(&parsed, &q, zone);
    let limit = q.limit.unwrap_or(50).clamp(1, 500);
    let offset = q.offset.unwrap_or(0).clamp(0, 100_000);
    let include_ai = q.include_ai.unwrap_or(true);
    let (fconds, fparams) = filters(&parsed, &q);

    let has_text = parsed.fts.is_some() || parsed.neg_fts.is_some();
    let has_filter = !fconds.is_empty();
    if !has_text && !has_filter {
        return Ok(SearchResult { total: 0, fuzzy_total: 0, hits: vec![], took_ms: t0.elapsed().as_millis() as i64, facets: Facets::default(), parsed: parsed_desc });
    }
    // with AI text switched off, neither hits nor exclusions may come from it
    let scoped = |m: &str| if include_ai { m.to_string() } else { original_text_only(m) };

    i.db.read(|conn| {
        let deep = if has_text { deep_documents(conn, &parsed, &fconds, &fparams, include_ai)? } else { None };
        // hits from two indexes can only be put in order together: read the main ones from the top
        let merge = deep.as_ref().is_some_and(|d| !d.is_empty());
        let (fetch, skip) = if merge { (limit + offset, 0) } else { (limit, offset) };

        let attempt = |fts: Option<&str>, excluded: &[String]| -> Result<(i64, Vec<SearchHit>, Facets)> {
            let mut conds = fconds.clone();
            let mut params = vec![];
            let from;
            let (select, order);
            if let Some(m) = fts {
                from = "search_fts JOIN search_docs d ON d.rid = search_fts.rowid".to_string();
                conds.insert(0, "search_fts MATCH ?".into());
                params.push(SqlValue::Text(scoped(m)));
                // weights: title, body, place, ai. AI text ranks below everything written by a source.
                select = format!(
                    "{DOC_COLS}, bm25(search_fts, 6.0, 1.0, 2.0, 0.5) AS score, snippet(search_fts, 1, char(1), char(2), '…', 24) AS snip,
                     snippet(search_fts, 0, char(1), char(2), '…', 24) AS snip_title, snippet(search_fts, 3, char(1), char(2), '…', 24) AS snip_ai"
                );
                order = "score ASC, d.at DESC";
            } else {
                from = "search_docs d".to_string();
                select = format!("{DOC_COLS}, 0.0 AS score, substr(d.body, 1, 200) AS snip, NULL AS snip_title, NULL AS snip_ai");
                order = "d.at DESC";
            }
            for n in parsed.neg_fts.iter().chain(excluded) {
                conds.push(NOT_MATCHING.into());
                params.push(SqlValue::Text(scoped(n)));
            }
            if deep.is_some() {
                conds.push("NOT (d.kind = 'document' AND d.truncated = 1)".into());
            }
            params.extend(fparams.iter().cloned());
            let where_ = if conds.is_empty() { String::new() } else { format!(" WHERE {}", conds.join(" AND ")) };
            let from_where = format!("{from}{where_}");
            let total: i64 = conn.query_row(&format!("SELECT count(*) FROM {from_where}"), params_from_iter(params.iter()), |r| r.get(0))?;
            let sql = format!("SELECT {select} FROM {from_where} ORDER BY {order} LIMIT {fetch} OFFSET {skip}");
            let mut st = conn.prepare(&sql)?;
            let mut rows = st.query(params_from_iter(params.iter()))?;
            let mut found: Vec<(i64, SearchHit, [String; 3])> = vec![];
            while let Some(r) = rows.next()? {
                let score: f64 = r.get(EXTRA)?;
                let snips = [EXTRA + 1, EXTRA + 2, EXTRA + 3].map(|k| r.get::<_, Option<String>>(k).map(Option::unwrap_or_default));
                let [body, title, ai] = snips;
                found.push((r.get(0)?, hit_from_row(r, if fts.is_some() { -score } else { 0.0 }, String::new(), false)?, [body?, title?, ai?]));
            }
            drop(rows);
            // which hits does the original text carry on its own?
            let mut in_text: Option<HashSet<i64>> = None;
            if let (Some(m), true) = (fts, include_ai) {
                let mut set = HashSet::new();
                for part in found.chunks(500) {
                    let rids = vec!["?"; part.len()].join(",");
                    let mut st = conn.prepare_cached(&format!("SELECT rowid FROM search_fts WHERE search_fts MATCH ? AND rowid IN ({rids})"))?;
                    let mut p = vec![SqlValue::Text(original_text_only(m))];
                    p.extend(part.iter().map(|f| SqlValue::Integer(f.0)));
                    for rid in st.query_map(params_from_iter(p), |r| r.get::<_, i64>(0))? {
                        set.insert(rid?);
                    }
                }
                in_text = Some(set);
            }
            let marked = |s: &String| s.contains('\u{1}');
            let hits: Vec<SearchHit> = found
                .into_iter()
                .map(|(rid, mut hit, [body, title, ai])| {
                    if fts.is_none() {
                        hit.snippet = plain_snippet(&body);
                        return hit;
                    }
                    let from_ai = in_text.as_ref().is_some_and(|t| !t.contains(&rid));
                    hit.matched_in = if from_ai { "ai" } else { "text" };
                    // show the passage that explains the hit: AI text only for AI hits, and then marked as such
                    hit.snippet = match (from_ai, marked(&ai), marked(&body), marked(&title)) {
                        (true, true, _, _) => ai,
                        (_, _, true, _) => body,
                        (_, _, false, true) => title,
                        _ => plain_snippet(&body),
                    };
                    hit
                })
                .collect();
            let facets = Facets {
                kind: facet(conn, &from_where, &params, "d.kind")?,
                source: facet(conn, &from_where, &params, "d.source")?,
                type_: facet(conn, &from_where, &params, "d.type")?,
            };
            Ok((total, hits, facets))
        };

        let (mut total, mut hits, mut facets) = match attempt(parsed.fts.as_deref(), &[]) {
            Err(e) if is_match_syntax(&e) && !parsed.words.is_empty() => {
                // Fallback: plain AND of the positive words. Exclusions still apply, and a second error is a real one.
                let simple = parsed.words.iter().map(|w| quote(w)).collect::<Vec<_>>().join(" AND ");
                attempt(Some(&simple), &parsed.excluded)?
            }
            other => other?,
        };
        if let Some(extra) = deep.filter(|d| !d.is_empty()) {
            total += extra.len() as i64;
            extra.iter().for_each(|h| count_in_facets(&mut facets, h));
            hits.extend(extra);
            hits.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
            hits = hits.into_iter().skip(offset as usize).take(limit as usize).collect();
        }

        // Trigram fuzzy fallback: suggestions for typing errors, shown after the exact hits and counted apart.
        let mut fuzzy_total = 0;
        if q.fuzzy.unwrap_or(true) && total < 5 && offset == 0 && parsed.allow_fuzzy {
            let mut fuzzy_conds = fconds.clone();
            let mut fuzzy_params = fparams.clone();
            for x in &parsed.excluded {
                fuzzy_conds.push(NOT_MATCHING.into());
                fuzzy_params.push(SqlValue::Text(scoped(x)));
            }
            // hits already shown, and long documents that hold an excluded word behind the indexed beginning
            let mut seen: HashSet<String> = hits.iter().map(|h| format!("{}:{}", h.kind, h.ref_id)).collect();
            seen.extend(deep_excluded(conn, &parsed, include_ai)?.into_iter().map(|id| format!("document:{id}")));
            let extra = fuzzy(conn, &parsed.words, &fuzzy_conds, &fuzzy_params, (limit as usize).saturating_sub(hits.len()), &seen)?;
            fuzzy_total = extra.len() as i64;
            hits.extend(extra);
        }
        Ok(SearchResult { total, fuzzy_total, hits, took_ms: t0.elapsed().as_millis() as i64, facets, parsed: parsed_desc.clone() })
    })
}

fn trigrams(w: &str) -> Vec<String> {
    let chars: Vec<char> = w.chars().collect();
    if chars.len() < 3 {
        return vec![];
    }
    let mut out: Vec<String> = chars.windows(3).map(|c| c.iter().collect()).collect();
    out.sort();
    out.dedup();
    out
}

/// Typing errors the fuzzy fallback forgives in one word. Chosen, not measured (there are no labelled
/// queries yet); the steps follow the usual practice of search engines.
/// Up to four letters a word is either right or wrong: "Iran" is not "Irak", although Jaro-Winkler,
/// used here before, calls them 88 % alike.
fn allowed_edits(len: usize) -> usize {
    match len {
        0..=4 => 0,
        5 => 1,
        _ => 2,
    }
}
/// Share of letters that must agree with the title word. Lets "Hofman" find "Hoffmann" (2 of 8 differ)
/// and keeps "Berlin" away from "Bern" (2 of 6).
const MIN_WORD_SIMILARITY: f64 = 0.7;

/// How well a query word matches the best word of a title (0..1). `None`: no word is close enough.
fn word_match(q: &str, title_words: &[String]) -> Option<f64> {
    let len = q.chars().count();
    title_words
        .iter()
        .filter_map(|t| {
            if t == q {
                return Some(1.0);
            }
            if len >= 3 && t.starts_with(q) {
                return Some(0.92);
            }
            // an edit is a changed, missing or extra letter, or two neighbours swapped
            let edits = strsim::damerau_levenshtein(q, t);
            let similarity = 1.0 - edits as f64 / len.max(t.chars().count()) as f64;
            (edits <= allowed_edits(len) && similarity >= MIN_WORD_SIMILARITY).then_some(similarity)
        })
        .fold(None, |best: Option<f64>, x| Some(best.map_or(x, |b| b.max(x))))
}

fn fuzzy(conn: &Connection, words: &[String], fconds: &[String], fparams: &[SqlValue], want: usize, seen: &HashSet<String>) -> Result<Vec<SearchHit>> {
    if want == 0 {
        return Ok(vec![]);
    }
    let qwords: Vec<String> = words.iter().map(|w| fold(w)).filter(|w| w.chars().count() >= 3).take(8).collect();
    if qwords.is_empty() {
        return Ok(vec![]);
    }
    let mut grams: Vec<String> = qwords.iter().flat_map(|w| trigrams(w)).collect();
    grams.sort();
    grams.dedup();
    grams.truncate(64);
    let m = grams.iter().map(|g| quote(g)).collect::<Vec<_>>().join(" OR ");
    let mut conds = vec!["search_tri MATCH ?".to_string()];
    conds.extend(fconds.iter().cloned());
    let mut params = vec![SqlValue::Text(m)];
    params.extend(fparams.iter().cloned());
    let sql = format!(
        "SELECT {DOC_COLS}, substr(d.body, 1, 200) FROM search_tri JOIN search_docs d ON d.rid = search_tri.rowid WHERE {} ORDER BY bm25(search_tri) LIMIT 400",
        conds.join(" AND ")
    );
    let mut st = conn.prepare(&sql)?;
    let mut rows = st.query(params_from_iter(params))?;
    let mut scored = vec![];
    while let Some(r) = rows.next()? {
        let kind: String = r.get(1)?;
        let ref_id: String = r.get(2)?;
        if seen.contains(&format!("{kind}:{ref_id}")) {
            continue;
        }
        let title: String = r.get(3)?;
        let tw: Vec<String> = fold(&title).split(|c: char| !c.is_alphanumeric()).filter(|s| !s.is_empty()).map(String::from).collect();
        if tw.is_empty() {
            continue;
        }
        // every word of the query has to be found: two of three would turn "Deutsche Bank Berlin" into "… Frankfurt"
        let Some(sum) = qwords.iter().map(|q| word_match(q, &tw)).sum::<Option<f64>>() else { continue };
        let body: Option<String> = r.get(EXTRA)?;
        scored.push(hit_from_row(r, sum / qwords.len() as f64, plain_snippet(&body.unwrap_or_default()), true)?);
    }
    scored.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    scored.truncate(want);
    Ok(scored)
}

/// Title suggestions by prefix: index range scan on titles first, then FTS token prefixes.
pub fn suggest(i: &Inner, prefix: &str, limit: usize) -> Result<Value> {
    let composed: String = prefix.nfc().collect();
    let p = composed.trim();
    let limit = limit.clamp(1, 50);
    if p.is_empty() {
        return Ok(json!([]));
    }
    i.db.read(|conn| {
        let mut out = vec![];
        let mut seen = HashSet::new();
        {
            let upper = format!("{p}\u{10FFFF}");
            let mut st = conn.prepare_cached(
                "SELECT kind, ref_id, title FROM search_docs WHERE title >= ?1 COLLATE NOCASE AND title < ?2 COLLATE NOCASE
                 ORDER BY title COLLATE NOCASE LIMIT ?3",
            )?;
            let rows = st.query_map(rusqlite::params![p, upper, limit as i64], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
            for r in rows {
                let (k, id, t) = r?;
                if seen.insert(format!("{k}:{id}")) {
                    out.push(json!({ "kind": k, "refId": id, "title": t }));
                }
            }
        }
        if out.len() < limit {
            let words: Vec<String> = tokenish(p).split(' ').filter(|w| !w.is_empty()).map(String::from).collect();
            if let Some((last, init)) = words.split_last() {
                let mut terms: Vec<String> = init.iter().map(|w| quote(w)).collect();
                terms.push(format!("{}*", quote(last)));
                let m = format!("title : ({})", terms.join(" "));
                let mut st = conn.prepare_cached(
                    "SELECT d.kind, d.ref_id, d.title FROM search_fts JOIN search_docs d ON d.rid = search_fts.rowid WHERE search_fts MATCH ?1 LIMIT ?2",
                )?;
                let rows = st.query_map(rusqlite::params![m, (limit * 3) as i64], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
                })?;
                for r in rows {
                    let (k, id, t) = r?;
                    if out.len() >= limit {
                        break;
                    }
                    if seen.insert(format!("{k}:{id}")) {
                        out.push(json!({ "kind": k, "refId": id, "title": t }));
                    }
                }
            }
        }
        Ok(Value::Array(out))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses() {
        let parse = |text: &str| super::parse(text, Zone::Offset(0));
        let p = parse(r#"berlin "rote armee" -nato type:event after:2024-01-01"#);
        assert_eq!(p.fts.as_deref(), Some(r#"(("berlin" AND "rote armee") NOT ("nato"))"#));
        assert_eq!(p.include.types, vec!["event"]);
        assert!(p.after.is_some());
        let p = parse("a OR (b AND c*)");
        assert_eq!(p.fts.as_deref(), Some(r#"("a" OR ("b" AND "c"*))"#));
        let p = parse("-only");
        assert!(p.fts.is_none());
        assert_eq!(p.neg_fts.as_deref(), Some(r#""only""#));
        for weird in ["\"unbalanced", "(((", ")))", "AND OR NOT", "* * *", "😀🔥", "'; DROP TABLE x; --", "NEAR(a b)", "title:x", "a\"b\"c", "-", "\u{0}"] {
            let _ = parse(weird);
        }
        assert!(parse("AND OR NOT").fts.is_none());
        assert_eq!(parse("Straße*").fts.as_deref(), Some("(\"Straße\"* OR \"Strasse\"*)"));
        assert_eq!(parse("Lokfu\u{308}hrer").fts.as_deref(), Some("\"Lokführer\""));
        assert_eq!(parse("stras* -\"am fluss\"").fts.as_deref(), Some("(((\"stras\"* OR \"straß\"*)) NOT ((\"am fluss\" OR \"am fluß\")))"));
        assert_eq!(super::parse("after:2024-06-01", Zone::Offset(120)).after, Some(1_717_200_000_000 - 7_200_000));
    }
    #[test]
    fn fuzzy_words() {
        let title = |t: &str| t.split(' ').map(String::from).collect::<Vec<_>>();
        assert_eq!(word_match("iran", &title("irak institut")), None);
        assert_eq!(word_match("berlin", &title("bern tourismus")), None);
        assert_eq!(word_match("siemns", &title("siemens energy")), Some(1.0 - 1.0 / 7.0));
        assert_eq!(word_match("frankfrut", &title("deutsche bank frankfurt")), Some(1.0 - 1.0 / 9.0));
        assert_eq!(word_match("bund", &title("bundeswehr")), Some(0.92), "a prefix counts at any length");
        assert_eq!(word_match("hofman", &title("hoffmann logistik")), Some(0.75));
        assert_eq!(word_match("kiel", &title("kiew")), None);
    }
}
