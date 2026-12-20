/**
 * Weg über den Kern für Bilder freigegebener Quellen, deren Daten der Browser sperrt (Anbieter ohne CORS-Freigabe), und für das
 * Rückfallbild eines Players (offizielles Live-Vorschaubild, Standbild des Anbieters). Geladen werden nur Adressen, die die Quelle
 * selbst nennt (`origin.ts`); Host- und Pfadfreigabe (`crates/gotham-core/hosts.json`) und den Mindestabstand je Host prüft der Kern.
 * Sperren (HTTP 401/403, Prüf- und Sperrseiten) werden gemeldet, nie umgangen. Ein Bild wird höchstens so oft geholt, wie es sich ändert.
 */
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { CoreError, rpc } from '@/core/rpc';
import { fetchSource, toSourceError, type SourceError } from '@/core/source';
import { isAnalysisAllowed, type AnalysisSource } from './capture';
import { CvError, fetchError } from './errors';
import { frameOrigin, type RemoteFrame } from './origin';

/* ── Abruf ────────────────────────────────────────────────────────────── */
interface CoreImage { bytes: Uint8Array; type: string; headers: Record<string, string> }
/** Fehler, nach denen ein späterer Versuch gelingen kann; ein vorhandenes Bild darf dann weiter gelten */
const transient = new WeakSet<CvError>();

const header = (headers: Record<string, string>, name: string) => {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
};

/** Bildformat an der Signatur: JPEG, PNG, GIF, WebP, BMP, AVIF/HEIF */
export function imageType(b: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (at(0, 0x42, 0x4d)) return 'image/bmp';
  if (at(4, 0x66, 0x74, 0x79, 0x70)) return 'image/avif';
  return null;
}

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Übersetzt den Fehler des Abrufs in eine Meldung, die genau sagt, woran es lag. */
function describe(err: SourceError): CvError {
  const s = err.status;
  const code = err.cause instanceof CoreError ? err.cause.code : '';
  let out: CvError;
  if (err.kind === 'blocked') {
    out = fetchError('Der Anbieter zeigt eine Prüf- oder Sperrseite statt des Bildes. Solche Sperren umgeht die App nicht.',
      'the provider shows a verification or block page instead of the image. The app does not bypass such blocks.', err.message);
  } else if (err.kind === 'http' && (s === 401 || s === 403)) {
    out = fetchError(`Der Anbieter verweigert den Abruf (HTTP ${s}). Solche Sperren umgeht die App nicht.`,
      `the provider refuses the request (HTTP ${s}). The app does not bypass such blocks.`, err.message);
  } else if (err.kind === 'http' && (s === 404 || s === 410)) {
    out = fetchError(`Der Anbieter liefert dieses Bild nicht (HTTP ${s}).`, `the provider does not serve this image (HTTP ${s}).`, err.message);
  } else if (err.kind === 'bad_payload') {
    out = fetchError('Die Antwort des Anbieters ist kein Bild.', 'the provider’s answer is not an image.', err.message);
  } else if (code === 'forbidden_host') {
    out = fetchError('Die Bildadresse ist für Abrufe der App nicht freigegeben (Host-Freigabe des Kerns).',
      'the image address is not cleared for requests by the app (host allowlist of the core).', err.message);
  } else {
    out = fetchError(err.message, err.message, `${err.kind}${s ? ` ${s}` : ''}`);
  }
  if (['offline', 'timeout', 'rate_limited', 'quota'].includes(err.kind)) transient.add(out);
  return out;
}

/** Lädt eine Bildadresse über den Kern. Registrierte Quellen laufen über `fetchSource` (Schalter, Pausen und Protokoll der Quelle). */
async function loadViaCore(sourceId: string, url: string): Promise<CoreImage> {
  const req = { url, cacheTtlSec: 0, staleIfError: false, retries: 0, timeoutMs: 15_000 };
  let bytes: Uint8Array, headers: Record<string, string>;
  try {
    if (registry.sources.has(sourceId)) {
      const r = await fetchSource(sourceId, { ...req, expect: 'bytes', validate: (b: Uint8Array) => b });
      ({ data: bytes, headers } = r);
    } else {
      const r = await rpc('net.fetch', { ...req, responseType: 'base64', expect: 'image' });
      bytes = fromBase64(String(r.body ?? ''));
      headers = r.headers;
    }
  } catch (e) {
    throw describe(toSourceError(e, sourceId));
  }
  const type = imageType(bytes);
  if (!type) throw fetchError('Die Antwort des Anbieters ist kein Bild.', 'the provider’s answer is not an image.', url);
  return { bytes, type, headers };
}

const toBlob = (img: CoreImage) => new Blob([img.bytes as BlobPart], { type: img.type });

/* ── Angezeigtes Standbild ohne CORS ──────────────────────────────────── */
/** Die Anzeige hängt beim Erneuern `_=<Sekunden>-<Runde>` an (CameraMedia); für Abruf und Vergleich zählt die Adresse ohne. */
export function withoutStamp(url: string): string {
  try {
    const u = new URL(url);
    if (/^\d+-\d+$/.test(u.searchParams.get('_') ?? '')) u.searchParams.delete('_');
    return u.href;
  } catch {
    return url;
  }
}

/** Mindestabstand zweier Abrufe desselben Standbilds: halber Takt des Anbieters, 5 s bis 5 min */
export const holdMs = (refreshSec: number) => Math.min(300_000, Math.max(5_000, (refreshSec > 0 ? refreshSec : 60) * 500));

interface Held { at: number; shown: Set<string>; blob: Blob }
const held = new Map<string, Held>();
const loading = new Map<string, Promise<Held>>();
const MAX_HELD = 24;

function remember(key: string, entry: Held) {
  held.delete(key);
  held.set(key, entry);
  while (held.size > MAX_HELD) held.delete(held.keys().next().value!);
}

const noRoute = (id: string) => new CvError('cors', id);

/**
 * Das angezeigte Bild eines `<img>`, dessen Daten der Browser sperrt, noch einmal über den Kern. Jede neu angezeigte Adresse
 * (die Anzeige erneuert im Takt der Quelle) wird einmal geholt; zeigen mehrere Flächen dieselbe Kamera, teilen sie sich ein Bild.
 */
export async function stillViaCore(source: AnalysisSource, el: HTMLImageElement, now = Date.now()): Promise<Blob> {
  if (!isAnalysisAllowed(source)) throw new CvError('not_allowed', source.id);
  const origin = frameOrigin(source.id);
  const shown = el.currentSrc || el.src;
  if (!origin || !shown) throw noRoute(source.id);
  const key = withoutStamp(shown);
  if (!origin.urls.some((u) => withoutStamp(u) === key)) {
    // Signierte Adressen wechseln: Die Anzeige lädt gleich die neue, bis dahin wird nichts geholt.
    if (origin.urlExpiresAt) throw new CvError('not_ready', 'Adresse wurde erneuert');
    throw noRoute(source.id);
  }
  if (origin.urlExpiresAt && origin.urlExpiresAt <= now) throw new CvError('not_ready', 'Adresse abgelaufen');
  const old = held.get(key);
  if (old && (old.shown.has(shown) || now - old.at < holdMs(origin.refreshSec))) {
    if (old.shown.size < 8) old.shown.add(shown);
    return old.blob;
  }
  let p = loading.get(key);
  if (!p) {
    p = loadViaCore(origin.sourceId, key)
      .then((img) => {
        const entry = { at: Date.now(), shown: new Set([shown]), blob: toBlob(img) };
        remember(key, entry);
        return entry;
      })
      .finally(() => loading.delete(key));
    loading.set(key, p);
  }
  return (await p).blob;
}

/* ── Rückfallbild eines Players ───────────────────────────────────────── */
export interface RemoteImage { blob: Blob; version: string; kind: RemoteFrame['kind'] }
interface Remote extends RemoteImage { next: number; variant: number; urls: string }
const remote = new Map<string, Remote>();
const remoteLoading = new Map<string, Promise<Remote>>();

/** Kurzer Fingerabdruck der Bilddaten (FNV-1a), wenn der Anbieter weder ETag noch Last-Modified nennt */
function fingerprint(b: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193);
  return `${b.length}:${(h >>> 0).toString(16)}`;
}

const notFound = (e: unknown) => e instanceof CvError && /HTTP (404|410)/.test(e.message);

/**
 * Rückfallbild für Quellen ohne auslesbares Bildelement: das offizielle Live-Vorschaubild (YouTube) oder das Standbild des
 * Anbieters zu einem Player (Windy). Geholt wird höchstens alle `refreshSec` Sekunden; ob es sich geändert hat, sagen ETag,
 * Last-Modified oder der Fingerabdruck. `version` bleibt bei unverändertem Bild gleich, die Analyse überspringt es dann.
 */
export async function remoteFrame(source: AnalysisSource, now = Date.now()): Promise<RemoteImage> {
  if (!isAnalysisAllowed(source)) throw new CvError('not_allowed', source.id);
  const origin = frameOrigin(source.id);
  const spec = origin?.remote;
  if (!origin || !spec?.urls.length) throw new CvError('no_frame', source.id);
  const urls = spec.urls.join('\n');
  const old = remote.get(source.id);
  const same = old?.urls === urls ? old : undefined;
  if (same && now < same.next) return same;
  if (origin.urlExpiresAt && origin.urlExpiresAt <= now) {
    if (same) return same;
    throw new CvError('not_ready', 'Adresse abgelaufen');
  }
  let p = remoteLoading.get(source.id);
  if (!p) {
    p = (async (): Promise<Remote> => {
      const every = Math.max(10, spec.refreshSec) * 1000;
      for (let i = same?.variant ?? 0; ; i++) {
        try {
          const img = await loadViaCore(origin.sourceId, spec.urls[i]);
          const version = `${i}:${header(img.headers, 'etag') ?? header(img.headers, 'last-modified') ?? fingerprint(img.bytes)}`;
          // Sagt der Anbieter, wie lange das Bild gilt (max-age), wird es vorher nicht erneut geholt; höchstens 15 Minuten
          const maxAge = Number(/max-age=(\d+)/i.exec(header(img.headers, 'cache-control') ?? '')?.[1]);
          const wait = Number.isFinite(maxAge) ? Math.max(every, Math.min(maxAge, 900) * 1000) : every;
          // Gleiche Kennung heißt gleiches Bild: die alte Fassung bleibt, die Analyse überspringt es
          const entry: Remote = same && same.version === version
            ? { ...same, next: Date.now() + wait }
            : { blob: toBlob(img), version, kind: spec.kind, next: Date.now() + wait, variant: i, urls };
          remote.set(source.id, entry);
          return entry;
        } catch (e) {
          if (notFound(e) && i + 1 < spec.urls.length) continue;
          if (same && e instanceof CvError && transient.has(e)) {
            const keep = { ...same, next: Date.now() + Math.min(every, 60_000) };
            remote.set(source.id, keep);
            return keep;
          }
          throw e;
        }
      }
    })().finally(() => remoteLoading.delete(source.id));
    remoteLoading.set(source.id, p);
  }
  return p;
}

/** Nur für Tests: vergisst alle gehaltenen Bilder. */
export function clearStillCache(): void {
  held.clear();
  loading.clear();
  remote.clear();
  remoteLoading.clear();
}

/** Meldung, wenn ein Video fremder Herkunft ohne CORS-Freigabe nicht über die Fensterpixel analysiert werden kann. */
export const videoCors = (id: string, hasStill: boolean) => new CvError('cors', id, hasStill
  ? tr('Dieses Video lässt sich hier nicht analysieren: Der Anbieter gibt die Bilddaten nicht frei (keine CORS-Freigabe), und die Erfassung des eigenen Fensters gibt es nur im Desktop-Programm. Das Standbild der Kamera ließe sich analysieren.',
    'This video cannot be analysed here: the provider does not release the image data (no CORS), and capturing the app’s own window is only available in the desktop program. The camera’s still image could be analysed.')
  : tr('Dieses Video lässt sich hier nicht analysieren: Der Anbieter gibt die Bilddaten nicht frei (keine CORS-Freigabe), und die Erfassung des eigenen Fensters gibt es nur im Desktop-Programm.',
    'This video cannot be analysed here: the provider does not release the image data (no CORS), and capturing the app’s own window is only available in the desktop program.'));
