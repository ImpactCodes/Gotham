/**
 * Entfernt Zugangsdaten und lokale Pfade aus allem, was in einen Bericht gelangt (Anforderung 34: „API-Schlüssel dürfen niemals
 * im exportierten Bericht erscheinen“). Gilt für jedes Textfeld und jede Adresse, bevor sie ins Berichtsmodell gehen; alle
 * sieben Ausgabeformate entstehen aus dem bereinigten Modell. Jede Ersetzung wird gezählt und im Bericht genannt.
 *
 * Erfasst werden:
 * - Platzhalter `{{secret:NAME}}` der Anfragen (dürften nie in Daten stehen, kämen aber über eine kopierte Adresse hinein),
 * - Abfrageparameter mit Zugangsdaten (`api_key`, `token`, `apikey`, `access_token`, `key`, `signature` …) und Anmeldedaten
 *   in Adressen (`https://nutzer:kennwort@host`),
 * - bekannte Schlüsselformate im Fließtext (Anthropic, OpenAI, AWS, GitHub, Google, Slack, `Bearer …`),
 * - lokale Pfade: Windows-Laufwerke und Freigaben, `file://`, Home- und Systemverzeichnisse unter Linux/macOS.
 */

export const REDACTED_SECRET = '[Zugangsdaten entfernt]';
export const REDACTED_PATH = '[lokaler Pfad entfernt]';

/** Abfrageparameter, deren Wert ein Zugang sein kann. Bewusst weit gefasst: ein entfernter harmloser Wert schadet nicht. */
const SECRET_PARAM = /^(?:api[-_]?key|apikey|key|token|access[-_]?token|auth|authorization|bearer|secret|client[-_]?secret|password|passwd|pwd|sig|signature|x-amz-signature|x-amz-credential|x-goog-signature|session|sessionid|appid|app[-_]?key|subscription[-_]?key|code)$/i;

/** Schlüsselformate, die auch ohne Parameternamen erkennbar sind */
const KEY_PATTERNS: RegExp[] = [
  /\{\{\s*secret:[^}]*\}\}/gi,
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g,
  /\bA(?:KIA|SIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JSON Web Token
];

/**
 * Lokale Pfade. Laufwerk mit Rückwärts- oder Schrägstrich („C:\Users\…“, „D:/daten/…“), Freigabe („\\server\share“),
 * `file:`-Adressen und typische absolute Pfade unter Linux und macOS. Ein Pfad endet an Leerzeichen, Anführungszeichen oder
 * Klammern; Pfade mit Leerzeichen („C:\Program Files\…“) werden deshalb bis zum ersten Leerzeichen und den Rest bis zum
 * nächsten Trenner erfasst, siehe `PATH_TAIL`.
 */
const PATH_PATTERNS: RegExp[] = [
  /\bfile:\/\/[^\s"'<>)\]]*/gi,
  /(?<![\p{L}\p{N}])[A-Za-z]:[\\/](?:[^\s"'<>|?*\\/]+[\\/]?)*/gu,
  /\\\\[^\s"'<>\\]+\\[^\s"'<>]*/g,
  /(?<![\p{L}\p{N}.:/])\/(?:home|Users|root|tmp|var|etc|opt|mnt|media|private|srv|usr|Volumes|run|proc)\/[^\s"'<>)\]]*/gu,
  /(?<![\p{L}\p{N}])~\/[^\s"'<>)\]]+/gu,
];
/** Fortsetzung eines Windows-Pfads mit Leerzeichen im Ordnernamen: „[entfernt] Files\GOTHAM\x.db“ */
const PATH_TAIL = new RegExp(`${REDACTED_PATH.replace(/[[\]]/g, '\\$&')}(?: [^\\s"'<>|?*\\\\/]+[\\\\/][^\\s"'<>]*)+`, 'g');

export interface Sanitizer {
  /** Text ohne Zugangsdaten und lokale Pfade */
  text(s: string | null | undefined): string;
  /** Wie `text`, aber `null` bleibt `null` */
  maybe(s: string | null | undefined): string | null;
  /** Nur http(s)-Adressen, ohne Anmeldedaten und Zugangsparameter; sonst `null` */
  url(s: string | null | undefined): string | null;
  /** Anzahl der Ersetzungen bisher */
  readonly count: number;
}

export function createSanitizer(): Sanitizer {
  let count = 0;
  const replace = (s: string, re: RegExp, by: string) => s.replace(re, () => { count += 1; return by; });

  const text = (input: string | null | undefined): string => {
    if (input == null) return '';
    let s = String(input);
    // Adressen im Fließtext zuerst als Adresse behandeln, damit der Rest lesbar bleibt
    s = s.replace(/\bhttps?:\/\/[^\s"'<>]+/gi, (m) => url(m) ?? REDACTED_SECRET);
    for (const re of KEY_PATTERNS) s = replace(s, re, REDACTED_SECRET);
    for (const re of PATH_PATTERNS) s = replace(s, re, REDACTED_PATH);
    s = s.replace(PATH_TAIL, REDACTED_PATH);
    return s;
  };

  const url = (input: string | null | undefined): string | null => {
    if (input == null || input === '') return null;
    const raw = String(input).trim();
    let u: URL;
    try { u = new URL(raw); } catch { return null; }
    if (u.protocol === 'file:') { count += 1; return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password) { count += 1; u.username = ''; u.password = ''; }
    for (const key of [...u.searchParams.keys()]) {
      if (SECRET_PARAM.test(key) && u.searchParams.get(key)) { count += 1; u.searchParams.set(key, 'ENTFERNT'); }
    }
    let out = u.toString();
    // Platzhalter und Schlüsselformate auch in Pfad und Fragment
    for (const re of KEY_PATTERNS) out = out.replace(re, () => { count += 1; return 'ENTFERNT'; });
    out = out.replace(/%7B%7Bsecret(?::|%3A)[^%]*%7D%7D/gi, () => { count += 1; return 'ENTFERNT'; });
    return out;
  };

  return {
    text,
    maybe: (s) => (s == null ? null : text(s)),
    url,
    get count() { return count; },
  };
}

/**
 * Prüft einen fertigen Ausgabetext auf Reste. Für Tests und als letzte Sicherung vor dem Speichern: liefert die gefundenen
 * Stellen (leer = sauber). Die Platzhalter `[Zugangsdaten entfernt]` und `ENTFERNT` zählen nicht.
 */
export function findLeaks(output: string): string[] {
  const found: string[] = [];
  for (const re of [...KEY_PATTERNS, ...PATH_PATTERNS]) {
    for (const m of output.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))) found.push(m[0]);
  }
  for (const m of output.matchAll(/[?&]([A-Za-z_-]+)=([^&#\s"'<>;,|]+)/g)) {
    // Satzzeichen hinter der Adresse („…?token=ENTFERNT,“) gehören nicht zum Wert
    if (SECRET_PARAM.test(m[1]) && m[2].replace(/[.,;:)\]»“”]+$/, '') !== 'ENTFERNT') found.push(m[0]);
  }
  return found;
}
