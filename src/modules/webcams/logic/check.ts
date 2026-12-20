/** Erreichbarkeit einzelner Kameras. Nur eine eindeutige Antwort des Anbieters macht eine Kamera „offline". */
import { fetchSource, toSourceError } from '@/core/source';
import { isVideoId, youtubeOembedUrl } from '@/modules/tv/logic/youtube';
import { cameraById, putCamera, setCheck, useCatalog } from './catalog';
import { OWN_SOURCE, windyDetail } from './providers';
import type { Camera, CameraCheck } from './types';

const result = (state: CameraCheck['state'], de?: string, en?: string, imageAt?: number): CameraCheck =>
  ({ state, at: Date.now(), imageAt, reason: de && en ? { de, en } : undefined });

/**
 * Prüft per offizieller oEmbed-Schnittstelle, ob es das Video gibt und ob es eingebettet werden darf: 200 vorhanden und
 * einbettbar, 401 Einbetten gesperrt (oder privat), 400/404/410 gelöscht bzw. nie vorhanden.
 */
export async function checkYoutube(videoId: string, fresh = false): Promise<CameraCheck> {
  if (!isVideoId(videoId)) return result('offline', 'Ungültige Video-Kennung.', 'Invalid video ID.');
  try {
    await fetchSource('youtube', {
      url: youtubeOembedUrl(videoId), expect: 'json', cacheTtlSec: fresh ? 0 : 6 * 3600, staleIfError: false, retries: 0, timeoutMs: 10_000,
      validate: (b) => { if (typeof b?.title !== 'string') throw new Error('Titel fehlt'); return true; },
    });
    return result('ok', 'Video vorhanden und einbettbar. Ob gerade gesendet wird, zeigt der Player.', 'Video exists and can be embedded. The player shows whether it is on air.');
  } catch (e) {
    const err = toSourceError(e, 'youtube');
    if (err.status === 401) return result('external', 'Der Betreiber erlaubt keine Einbettung (oder das Video ist privat).', 'The operator does not allow embedding (or the video is private).');
    if (err.status === 400 || err.status === 404 || err.status === 410) return result('offline', 'Das Video wurde gelöscht oder hat es nie gegeben.', 'The video was deleted or never existed.');
    return result('unknown', `Prüfung nicht möglich: ${err.message}`, `Check failed: ${err.message}`);
  }
}

/**
 * Quellen, deren `Last-Modified` beim Abruf entsteht und nichts über die Aufnahme sagt (SkylineWebcams: am 19.12.2026 jedes
 * Einbett-Bild „gerade eben“, auch nachweislich alte). Dort bleibt die Aufnahmezeit unbekannt.
 */
const NO_CAPTURE_TIME = new Set(['skylinewebcams']);

async function checkHttp(c: Camera): Promise<CameraCheck> {
  const hls = c.embed === 'hls';
  try {
    const r = await fetchSource(c.sourceId, {
      url: c.url!, expect: hls ? 'text' : 'bytes', cacheTtlSec: hls ? 0 : 30, staleIfError: false, retries: 0, timeoutMs: 10_000,
      validate(body: string | Uint8Array) {
        if (hls && !String(body).trimStart().startsWith('#EXTM3U')) throw new Error('keine HLS-Wiedergabeliste');
        return true;
      },
    });
    if (hls) return result('ok');
    if (NO_CAPTURE_TIME.has(c.sourceId)) return result('ok', 'Bild erreichbar; der Anbieter nennt keine Aufnahmezeit.', 'Image reachable; the provider gives no capture time.');
    const name = Object.keys(r.headers).find((k) => k.toLowerCase() === 'last-modified');
    const at = name ? Date.parse(r.headers[name]) : NaN;
    return Number.isFinite(at) ? result('ok', undefined, undefined, at)
      : result('ok', 'Der Anbieter nennt keine Aufnahmezeit.', 'The provider gives no capture time.');
  } catch (e) {
    const err = toSourceError(e, c.sourceId);
    if (err.status === 404 || err.status === 410) return result('offline', 'Der Anbieter liefert kein Bild mehr.', 'The provider no longer serves an image.');
    return result('unknown', `Prüfung nicht möglich: ${err.message}`, `Check failed: ${err.message}`);
  }
}

/**
 * Anbieter, deren offizieller Einbett-Code ein Player-iframe ist (Paket CAM4): Geprüft wird nur die Player-Seite selbst, nie
 * der Strom dahinter. Je Anbieter liest eine Regel die Seite:
 *  - BlickFix: Seite mit Videoelement = erreichbar (ob gerade gesendet wird, zeigt der Player).
 *  - ipcamlive: Der Player nennt `var available = 1|0`; „cannot be embedded“ heißt, der Besitzer hat das Einbetten nicht gebucht.
 * 404/410 = der Anbieter führt den Player nicht mehr (BlickFix am 19.12.2026 für eine unbekannte Nummer: 404).
 */
type PlayerVerdict = 'ok' | 'offline' | 'external';
const PLAYER_RULES: Record<string, (body: string) => PlayerVerdict | null> = {
  blickfix: (b) => (/<video[\s>]/i.test(b) ? 'ok' : null),
  ipcamlive: (b) => (/cannot be embedded/i.test(b) ? 'external' : /var available\s*=\s*1\b/.test(b) ? 'ok' : /var available\s*=\s*0\b/.test(b) ? 'offline' : null),
};
export const PLAYER_PAGE_SOURCES = new Set(Object.keys(PLAYER_RULES));

async function checkPlayerPage(c: Camera): Promise<CameraCheck> {
  const rule = PLAYER_RULES[c.sourceId];
  try {
    const { data: verdict } = await fetchSource(c.sourceId, {
      url: c.url!, expect: 'text', cacheTtlSec: 300, staleIfError: false, retries: 0, timeoutMs: 10_000,
      validate(body: string) {
        const v = rule(String(body));
        if (!v) throw new Error('kein Videoplayer auf der Seite');
        return v;
      },
    });
    if (verdict === 'external') return result('external', 'Der Anbieter gibt diese Kamera nicht zum Einbetten frei.', 'The provider does not release this camera for embedding.');
    if (verdict === 'offline') return result('offline', 'Der Anbieter meldet die Kamera als nicht verfügbar.', 'The provider reports the camera as unavailable.');
    return result('ok', 'Player des Anbieters erreichbar. Ob gerade gesendet wird, zeigt der Player.', "The provider's player is reachable. The player shows whether it is on air.");
  } catch (e) {
    const err = toSourceError(e, c.sourceId);
    if (err.status === 404 || err.status === 410) return result('offline', 'Der Anbieter führt diesen Player nicht mehr.', 'The provider no longer serves this player.');
    return result('unknown', `Prüfung nicht möglich: ${err.message}`, `Check failed: ${err.message}`);
  }
}

/**
 * Windy: Der Länderkatalog nennt nur Ort und Seite. Bild- und Player-Adresse (zehn Minuten gültig) kommen erst beim Öffnen,
 * mit einem Abruf je Kamera; das Bild selbst wird nicht eigens geladen, die Aufnahmezeit nennt Windy.
 */
async function checkWindy(c: Camera, fresh = false): Promise<CameraCheck> {
  if (!fresh && c.url && (c.urlExpiresAt ?? 0) > Date.now() + 60_000) {
    return result('ok', 'Aufnahmezeit laut Windy, Bild nicht eigens geprüft.', 'Capture time as stated by Windy, image not checked separately.', c.imageAt);
  }
  try {
    const detail = await windyDetail(c.id);
    if (!detail) return result('offline', 'Windy führt die Kamera nicht mehr als aktiv.', 'Windy no longer lists the camera as active.');
    putCamera(detail);
    return result(detail.providerOffline ? 'offline' : 'ok', 'Bild- und Player-Adresse von Windy geholt (gültig zehn Minuten).', 'Image and player address fetched from Windy (valid for ten minutes).', detail.imageAt);
  } catch (e) {
    const err = toSourceError(e, 'windy');
    if (err.status === 404) return result('offline', 'Windy kennt die Kamera nicht mehr.', 'Windy no longer knows the camera.');
    return result('unknown', `Prüfung nicht möglich: ${err.message}`, `Check failed: ${err.message}`);
  }
}

const running = new Map<string, Promise<CameraCheck>>();
/** Prüft eine Kamera, speichert das Ergebnis und aktualisiert Liste und Karte. Wirft nicht. */
export function checkCamera(id: string, opts: { fresh?: boolean } = {}): Promise<CameraCheck> {
  const c = cameraById(id);
  if (!c) return Promise.resolve(result('unknown', 'Kamera ist nicht geladen.', 'Camera is not loaded.'));
  let p = running.get(id);
  if (!p) {
    p = (async () => {
      const check = c.kind === 'external' || c.embed === 'none' ? result('external', 'Nur auf der Seite des Betreibers.', "Only on the operator's website.")
        : c.embed === 'youtube' ? await checkYoutube(c.youtubeId ?? '', opts.fresh)
        : c.sourceId === 'windy' ? await checkWindy(c, opts.fresh)
        : PLAYER_PAGE_SOURCES.has(c.sourceId) && c.embed === 'iframe' && c.url ? await checkPlayerPage(c)
        : c.sourceId === OWN_SOURCE || c.embed === 'iframe' || !c.url ? result('unknown', 'Diese Kamera lässt sich nicht automatisch prüfen.', 'This camera cannot be checked automatically.')
        : await checkHttp(c);
      setCheck(id, check);
      return check;
    })().finally(() => running.delete(id));
    running.set(id, p);
  }
  return p;
}

/**
 * Rückmeldung des Players: spielt tatsächlich oder meldet einen endgültigen Fehler (YouTube 100 bzw. 101/150). YouTube meldet
 * 150 auch für gelöschte Videos; deshalb klärt danach eine frische oEmbed-Prüfung (`refineEmbedDenied`), ob das Video fehlt
 * (404 → offline) oder das Einbetten gesperrt ist (401 → nur extern). Weitere Fehlermeldungen des Players ändern ein so
 * geklärtes Ergebnis nicht mehr (sonst prüfte jede neue Meldung erneut).
 */
export function reportPlayback(id: string, outcome: 'playing' | 'gone' | 'embed-denied'): void {
  if (outcome === 'playing') setCheck(id, result('ok'));
  else if (outcome === 'gone') setCheck(id, result('offline', 'Der Player findet die Übertragung nicht.', 'The player cannot find the stream.'));
  else {
    const current = useCatalog.getState().checks[id];
    if (current && refined.has(current)) return;
    setCheck(id, result('external', 'Der Player verweigert die Wiedergabe (YouTube-Fehler 101/150).', 'The player refuses playback (YouTube error 101/150).'));
    void refineEmbedDenied(id);
  }
}

/**
 * Nach YouTube-Fehler 101/150: oEmbed entscheidet zwischen gelöscht (offline) und Einbetten gesperrt (nur extern). Erlaubt oEmbed
 * das Einbetten, verweigert der Player aus anderem Grund (etwa Alters- oder Ländersperre); ohne Antwort bleibt die Meldung des Players.
 */
export async function refineEmbedDenied(id: string): Promise<void> {
  const c = cameraById(id);
  if (c?.embed !== 'youtube' || !c.youtubeId) return;
  const oembed = await checkYoutube(c.youtubeId, true);
  const settled = oembed.state === 'offline' || oembed.state === 'external' ? oembed
    : oembed.state === 'ok' ? result('external', 'Der Player verweigert die Wiedergabe, obwohl YouTube das Einbetten erlaubt (etwa Alters- oder Ländersperre).', 'The player refuses playback although YouTube allows embedding (e.g. age or country restriction).')
    : null;
  if (!settled) return;
  refined.add(settled);
  setCheck(id, settled);
}
/** Ergebnisse von `refineEmbedDenied`: gelten, bis eine andere Prüfung sie ersetzt */
const refined = new WeakSet<CameraCheck>();

/** Prüft alle YouTube-Kameras der Liste, höchstens vier gleichzeitig. */
export async function checkYoutubeCameras(signal?: AbortSignal): Promise<void> {
  const queue = useCatalog.getState().groups.base.filter((c) => c.embed === 'youtube').map((c) => c.id);
  const worker = async () => { while (queue.length && !signal?.aborted) await checkCamera(queue.shift()!); };
  await Promise.all(Array.from({ length: 4 }, worker));
}

