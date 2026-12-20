//! Small helpers: time, ids, hashing, name normalisation, base64.

use base64::Engine;
use serde_json::{Map, Value};
use sha2::Digest;
use unicode_normalization::UnicodeNormalization;

pub type Obj = Map<String, Value>;

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(sha2::Sha256::digest(data).as_slice())
}

pub fn sha1_hex(data: &[u8]) -> String {
    hex::encode(sha1::Sha1::digest(data).as_slice())
}

pub fn b64_encode(data: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(data)
}

pub fn b64_decode(s: &str) -> crate::Result<Vec<u8>> {
    let s = s.trim();
    // Accept data: URLs and URL-safe alphabets as well.
    let s = match s.find(";base64,") {
        Some(i) if s.starts_with("data:") => &s[i + 8..],
        _ => s,
    };
    let cleaned: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    base64::engine::general_purpose::STANDARD
        .decode(cleaned.as_bytes())
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(cleaned.trim_end_matches('=').as_bytes()))
        .or_else(|_| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(cleaned.trim_end_matches('=').as_bytes()))
        .map_err(Into::into)
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).expect("OS random generator unavailable");
    b
}

/// Lowercase, fold diacritics (NFKD and drop combining marks), map special letters.
pub fn fold(s: &str) -> String {
    if s.is_ascii() {
        return s.to_ascii_lowercase(); // same result, without the decomposition (runs per row as SQL function)
    }
    let mut out = String::with_capacity(s.len());
    for c in s.nfkd() {
        if unicode_normalization::char::is_combining_mark(c) {
            continue;
        }
        match c {
            'ß' | 'ẞ' => out.push_str("ss"),
            'æ' | 'Æ' => out.push_str("ae"),
            'œ' | 'Œ' => out.push_str("oe"),
            'ø' | 'Ø' => out.push('o'),
            'đ' | 'Đ' => out.push('d'),
            'ł' | 'Ł' => out.push('l'),
            'ı' => out.push('i'),
            'þ' | 'Þ' => out.push_str("th"),
            _ => out.extend(c.to_lowercase()),
        }
    }
    out
}

/// Legal-form tokens removed from the end of organisation names (compared after folding and punctuation removal).
const LEGAL_FORMS: &[&str] = &[
    "gmbh", "ag", "ev", "kg", "ohg", "gbr", "ug", "mbh", "se", "kgaa", "eg", "ltd", "limited", "inc", "incorporated",
    "corp", "corporation", "llc", "llp", "plc", "co", "sa", "sarl", "sas", "srl", "spa", "bv", "nv", "oy", "oyj", "ab",
    "as", "asa", "aps", "kft", "pte", "pty", "lp",
];

/// Legal forms that span several tokens, longest first ("Sp. z o.o.", "e. V.").
const LEGAL_FORMS_MULTI: &[&[&str]] = &[&["sp", "z", "oo"], &["sp", "zoo"], &["z", "oo"], &["e", "v"]];

/// Split trailing legal forms off a token list. At least one token always remains as the name.
fn split_legal_form<'a>(tokens: &[&'a str]) -> (Vec<&'a str>, Vec<&'a str>) {
    let mut end = tokens.len();
    loop {
        let head = &tokens[..end];
        let cut = match LEGAL_FORMS_MULTI.iter().find(|m| head.ends_with(m)) {
            Some(m) => m.len(),
            None if head.last().is_some_and(|t| LEGAL_FORMS.contains(t)) => 1,
            None => 0,
        };
        if cut == 0 || cut >= end {
            break;
        }
        end -= cut;
    }
    (tokens[..end].to_vec(), tokens[end..].to_vec())
}

/// Normalised name stored with every entity: lowercase, ß→ss, diacritics folded, punctuation and trailing
/// legal forms removed, whitespace collapsed. Never empty for a name with letters or digits.
pub fn norm_name(name: &str) -> String {
    let cleaned = clean_name(name);
    split_legal_form(&cleaned.split_whitespace().collect::<Vec<_>>()).0.join(" ")
}

/// Name for duplicate detection plus the legal form that was split off. Only organisations have one:
/// the person "Yi Se" keeps both parts of the name.
pub fn match_name(entity_type: &str, name: &str) -> (String, Option<String>) {
    let cleaned = clean_name(name);
    let tokens: Vec<&str> = cleaned.split_whitespace().collect();
    if entity_type != "organization" {
        return (tokens.join(" "), None);
    }
    let (kept, form) = split_legal_form(&tokens);
    let form: Vec<&str> = form
        .into_iter()
        .map(|t| match t {
            "limited" => "ltd",
            "incorporated" => "inc",
            "corporation" => "corp",
            "mbh" => "gmbh",
            other => other,
        })
        .collect();
    (kept.join(" "), (!form.is_empty()).then(|| form.join(" ")))
}

/// Folded name with punctuation replaced by spaces; dotted abbreviations are joined ("S.A." → "sa").
fn clean_name(name: &str) -> String {
    let folded = fold(name);
    // Join dotted abbreviations first so "e.V." → "ev", "S.A." → "sa".
    let mut cleaned = String::with_capacity(folded.len());
    let chars: Vec<char> = folded.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        if c.is_alphanumeric() {
            cleaned.push(c);
        } else if c == '.' {
            // dot between letters (abbreviation) is dropped without a separator
            let prev_alpha = i > 0 && chars[i - 1].is_alphanumeric();
            let next_alpha = chars.get(i + 1).is_some_and(|n| n.is_alphanumeric());
            let short_prev = prev_alpha && (i < 2 || !chars[i - 2].is_alphanumeric());
            if !(prev_alpha && next_alpha && short_prev) {
                cleaned.push(' ');
            }
        } else {
            cleaned.push(' ');
        }
    }
    cleaned
}

pub fn json_str(v: &Value) -> Option<&str> {
    v.as_str()
}

pub fn get_str<'a>(o: &'a Obj, k: &str) -> Option<&'a str> {
    o.get(k).and_then(|v| v.as_str())
}

/// Value as SQL-ish string id (numbers allowed).
pub fn value_to_id(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// Parse YYYY, YYYY-MM or YYYY-MM-DD to the first day of that period.
pub fn parse_date(s: &str) -> Option<chrono::NaiveDate> {
    let parts: Vec<&str> = s.trim().split('-').collect();
    let y: i32 = parts.first()?.parse().ok()?;
    let m: u32 = parts.get(1).map(|p| p.parse().ok()).unwrap_or(Some(1))?;
    let d: u32 = parts.get(2).map(|p| p.parse().ok()).unwrap_or(Some(1))?;
    if parts.len() > 3 {
        return None;
    }
    chrono::NaiveDate::from_ymd_opt(y, m, d)
}

/// Parse YYYY, YYYY-MM or YYYY-MM-DD (UTC) to epoch ms at the start of that period.
pub fn parse_date_ms(s: &str) -> Option<i64> {
    Zone::Offset(0).midnight(parse_date(s)?)
}

/// Whose calendar a date without a time ("2024-06-01") belongs to. The user means the days of the place
/// the app runs in: 00:30 on June 1 in Berlin is still May 31 in UTC (finding 17).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum Zone {
    /// Time zone of this computer, with its daylight saving rules for the date in question.
    #[default]
    Local,
    /// Fixed offset east of UTC in minutes.
    Offset(i32),
}

impl Zone {
    /// A fixed offset when one is given and plausible (UTC−18:00 to UTC+18:00), otherwise the local zone.
    pub fn from_offset_min(minutes: Option<i32>) -> Zone {
        match minutes {
            Some(m) if (-18 * 60..=18 * 60).contains(&m) => Zone::Offset(m),
            _ => Zone::Local,
        }
    }

    /// Start of a calendar day in this zone as epoch ms.
    pub fn midnight(&self, date: chrono::NaiveDate) -> Option<i64> {
        use chrono::TimeZone;
        let naive = date.and_hms_opt(0, 0, 0)?;
        match self {
            Zone::Offset(m) => Some(naive.and_utc().timestamp_millis() - *m as i64 * 60_000),
            // where the clocks jump over midnight the day starts an hour later
            Zone::Local => chrono::Local
                .from_local_datetime(&naive)
                .earliest()
                .or_else(|| chrono::Local.from_local_datetime(&(naive + chrono::Duration::hours(1))).earliest())
                .map(|t| t.timestamp_millis()),
        }
    }

    /// Calendar day of an instant in this zone.
    pub fn date_of(&self, ms: i64) -> Option<chrono::NaiveDate> {
        use chrono::TimeZone;
        match self {
            Zone::Offset(m) => chrono::DateTime::from_timestamp_millis(ms.checked_add(*m as i64 * 60_000)?).map(|d| d.date_naive()),
            Zone::Local => chrono::Local.timestamp_millis_opt(ms).single().map(|d| d.date_naive()),
        }
    }
}

/// "ss" for a place written ß; one written ss keeps its letters and their case.
fn double_s(spot: &str) -> String {
    if matches!(spot, "ß" | "ẞ") { "ss".into() } else { spot.into() }
}

/// Spellings of a word or phrase that differ only in ß and ss, the given one first. SQLite's FTS5 folds
/// case and accents but keeps these two apart, so a query has to ask for both (finding 15).
pub fn sz_variants(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    // pieces of the text; `true` marks a place written ß or ss
    let mut parts: Vec<(String, bool)> = vec![];
    let mut plain = String::new();
    let mut k = 0;
    while k < chars.len() {
        let c = chars[k];
        let len = if matches!(c, 'ß' | 'ẞ') {
            1
        } else if matches!(c, 's' | 'S') && chars.get(k + 1).is_some_and(|n| matches!(n, 's' | 'S')) {
            2
        } else {
            0
        };
        if len == 0 {
            plain.push(c);
            k += 1;
            continue;
        }
        if !plain.is_empty() {
            parts.push((std::mem::take(&mut plain), false));
        }
        parts.push((chars[k..k + len].iter().collect(), true));
        k += len;
    }
    if !plain.is_empty() {
        parts.push((plain, false));
    }
    let spots = parts.iter().filter(|p| p.1).count();
    let build = |choice: &dyn Fn(usize, &str) -> String| -> String {
        let mut n = 0;
        parts
            .iter()
            .map(|(t, spot)| {
                if *spot {
                    n += 1;
                    choice(n - 1, t)
                } else {
                    t.clone()
                }
            })
            .collect()
    };
    let mut out = vec![text.to_string()];
    let mut add = |v: String| {
        if !out.contains(&v) {
            out.push(v);
        }
    };
    if spots == 0 {
        return out;
    }
    if spots <= 4 {
        for mask in 0..(1u32 << spots) {
            add(build(&|n, t| if mask & (1 << n) != 0 { "ß".into() } else { double_s(t) }));
        }
    } else {
        // too many combinations: the two consistent spellings cover real text
        add(build(&|_, t| double_s(t)));
        add(build(&|_, _| "ß".into()));
    }
    out
}

/// Sanitised lowercase file extension (alphanumeric, ≤ 10 chars).
pub fn safe_ext(file_name: &str, mime: &str) -> String {
    let from_name = std::path::Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .filter(|e| !e.is_empty() && e.len() <= 10 && e.chars().all(|c| c.is_ascii_alphanumeric()));
    if let Some(e) = from_name {
        return e;
    }
    let m = mime.to_ascii_lowercase();
    let e = match m.split(';').next().unwrap_or("").trim() {
        "application/pdf" => "pdf",
        "text/plain" => "txt",
        "text/html" => "html",
        "text/markdown" => "md",
        "text/csv" => "csv",
        "application/json" => "json",
        "application/xml" | "text/xml" => "xml",
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => "docx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => "xlsx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" => "pptx",
        "application/msword" => "doc",
        "application/vnd.ms-excel" => "xls",
        "application/zip" => "zip",
        "message/rfc822" => "eml",
        _ => "bin",
    };
    e.to_string()
}

/// Make a user supplied file name safe for Windows: no path parts, reserved names or forbidden characters.
pub fn sanitize_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let mut s: String = base
        .chars()
        .map(|c| if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { '_' } else { c })
        .collect();
    s = s.trim().trim_end_matches(['.', ' ']).to_string();
    while s.starts_with('.') {
        s.remove(0);
    }
    if s.is_empty() {
        s = "export".into();
    }
    let stem_upper = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    const RESERVED: &[&str] = &[
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2",
        "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if RESERVED.contains(&stem_upper.as_str()) {
        s = format!("_{s}");
    }
    if s.chars().count() > 150 {
        let ext = std::path::Path::new(&s).extension().and_then(|e| e.to_str()).map(|e| e.to_string());
        let mut short: String = s.chars().take(140).collect();
        if let Some(e) = ext
            && e.len() <= 10 {
                short = format!("{}.{}", short.trim_end_matches('.'), e);
            }
        s = short;
    }
    s
}

/// UTF-16 length of a string (the UI slices JS strings).
pub fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn norm() {
        assert_eq!(norm_name("Müller & Söhne GmbH"), "muller sohne");
        assert_eq!(norm_name("Straße e.V."), "strasse");
        assert_eq!(norm_name("  ACME, Inc. "), "acme");
        assert_eq!(norm_name("Deutsche Bahn AG"), "deutsche bahn");
        assert_eq!(norm_name("GmbH"), "gmbh");
        assert_eq!(norm_name("Zoo Berlin"), "zoo berlin");
        assert_eq!(norm_name("AS Roma"), "as roma");
        assert_eq!(norm_name("Muster Sp. z o.o."), "muster");
        assert_eq!(norm_name("Muster GmbH & Co. KG"), "muster");
        assert_eq!(match_name("organization", "Muster GmbH & Co. KG"), ("muster".into(), Some("gmbh co kg".into())));
        assert_eq!(match_name("organization", "Acme Limited"), match_name("organization", "ACME Ltd."));
        assert_eq!(match_name("person", "Yi Se"), ("yi se".into(), None));
        assert_eq!(norm_name("Société Générale S.A."), "societe generale");
    }
    #[test]
    fn folds() {
        assert_eq!(fold("Österreich"), "osterreich");
        assert_eq!(fold("STRASSE Straße"), "strasse strasse");
        assert_eq!(fold("Łódź, Søren, Æsir"), "lodz, soren, aesir");
        assert_eq!(fold("Plain ASCII 42"), "plain ascii 42");
        assert_eq!(fold("u\u{308}ber"), fold("über"));
    }
    #[test]
    fn sz() {
        assert_eq!(sz_variants("bahn"), ["bahn"]);
        assert_eq!(sz_variants("Strasse"), ["Strasse", "Straße"]);
        assert_eq!(sz_variants("straße"), ["straße", "strasse"]);
        assert_eq!(sz_variants("schlossstrasse"), ["schlossstrasse", "schloßstrasse", "schlossstraße", "schloßstraße"]);
        assert_eq!(sz_variants("berliner strasse"), ["berliner strasse", "berliner straße"]);
        assert_eq!(sz_variants("STRASSE"), ["STRASSE", "STRAßE"]);
        assert_eq!(sz_variants("ssssssssss"), ["ssssssssss", "ßßßßß"], "bounded");
    }
    #[test]
    fn zones() {
        let june1 = chrono::NaiveDate::from_ymd_opt(2024, 6, 1).unwrap();
        let utc = Zone::Offset(0).midnight(june1).unwrap();
        assert_eq!(utc, 1_717_200_000_000);
        assert_eq!(Zone::Offset(120).midnight(june1), Some(utc - 7_200_000), "Berlin in summer starts the day two hours earlier");
        assert_eq!(Zone::Offset(120).date_of(utc - 1), Some(june1));
        assert_eq!(Zone::Offset(0).date_of(utc - 1), june1.pred_opt());
        assert_eq!(Zone::from_offset_min(Some(-300)), Zone::Offset(-300));
        assert_eq!(Zone::from_offset_min(Some(100_000)), Zone::Local);
        assert_eq!(Zone::from_offset_min(None), Zone::Local);
        // the local zone gives some instant of that day and reads it back as the same day
        let local = Zone::Local.midnight(june1).unwrap();
        assert!((local - utc).abs() <= 18 * 3_600_000);
        assert_eq!(Zone::Local.date_of(local), Some(june1));
    }
    #[test]
    fn dates() {
        assert_eq!(parse_date_ms("1970-01-02"), Some(86_400_000));
        assert!(parse_date_ms("2024-13-01").is_none());
        assert!(parse_date_ms("abc").is_none());
    }
    #[test]
    fn names() {
        assert_eq!(sanitize_file_name("../../etc/passwd"), "passwd");
        assert_eq!(sanitize_file_name("CON.txt"), "_CON.txt");
        assert_eq!(sanitize_file_name("a<b>:c?.pdf"), "a_b__c_.pdf");
        assert_eq!(safe_ext("x.P D F", "application/pdf"), "pdf");
        assert_eq!(safe_ext("report.PDF", ""), "pdf");
    }
}
