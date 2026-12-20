/**
 * SkylineWebcams (VisioRay S.r.l.) im D-A-CH-Raum, Stand 19.12.2026 (Paket CAM3, Liste in skylinewebcams.json).
 *
 * Bedingungen: Nutzungsbedingungen vom 4.11.2026 und FAQ erlauben Dritten nur den offiziellen „Einbetten“-Code, und der ist ein
 * Standbild (alle 2 Minuten neu) mit Link zur Kameraseite. Das Livevideo zeigt nur der Player auf skylinewebcams.com; er holt
 * den Strom mit einem Sitzungs-Token, den GOTHAM nicht nachbaut. Der Nutzer hat am 19.12.2026 eine schriftliche Erlaubnis für die
 * nicht-kommerzielle Nutzung einschließlich Objekterkennung erhalten; die Freigabe der Erkennung läuft über `cv.analysisGrants`.
 *
 * Zwei Arten von Einträgen:
 *  - eigene Kameras: Einbett-Bild mit gut sichtbarem Link „Live bei SkylineWebcams ansehen“. Nennt SkylineWebcams später einen
 *    offiziellen Live-Einbett-Code (`liveEmbed`), wird daraus ein Player mit dem Standbild als Vorschau.
 *    Zeigt ein YouTube-Livestream dieselbe Kamera bzw. denselben Standort mit gleicher Blickrichtung (`youtubeLive`, Entscheidung
 *    des Nutzers 19.12.2026, Paket CAM4), läuft das Livevideo als Hauptquelle und SkylineWebcams wird weitere Quelle, solange
 *    es ohne Live-Einbett-Code nur ein Standbild liefert. Der YouTube-Strom steht dazu als eigene Kamera in cameras.json.
 *  - „Aus dem Web“: SkylineWebcams zeigt dort nur den YouTube-Strom eines fremden Kanals, das Einbett-Bild ist ein altes Foto.
 *    GOTHAM zeigt das Original (YouTube) und führt SkylineWebcams als weitere Quelle (`providerUrl` verbindet beide, dedupe.ts).
 */
import data from './skylinewebcams.json';
import type { Camera } from './types';

export const SKYLINE_SOURCE = 'skylinewebcams';
export const SKYLINE_LICENSE = 'SkylineWebcams – nicht-kommerzielle Nutzung inkl. Objekterkennung mit schriftlicher Erlaubnis des Anbieters (19.12.2026)';
/** „Aus dem Web“: die Rechte am Strom liegen laut den Bedingungen von SkylineWebcams beim Kanalbetreiber */
export const SKYLINE_WEB_LICENSE = 'SkylineWebcams zeigt hier den YouTube-Strom eines fremden Kanals; Rechte beim Kanalbetreiber';
export const SKYLINE_LIVE_LINK = 'Live bei SkylineWebcams ansehen';
const SITE = 'https://www.skylinewebcams.com';
/** Offizielles Einbett-Bild (share.js v4.0 von SkylineWebcams): 450 × 264, laut FAQ alle 2 Minuten neu */
export const skylineImage = (id: number) => `https://embed.skylinewebcams.com/img/${id}.jpg`;
const WIDTH = 450;
const HEIGHT = 264;

interface Entry {
  id: number; country: string; title: string; description: string; path: string; city?: string; lat: number; lon: number;
  name?: string; liveEmbed?: string | null; youtubeId?: string;
  /** YouTube-Livestream derselben Kamera bzw. desselben Standorts mit gleicher Blickrichtung (nur eigene Kameras) */
  youtubeLive?: string | null;
}

const YT_ID = /^[\w-]{11}$/;
/** Grund, warum das SkylineWebcams-Bild hinter dem YouTube-Livestream derselben Kamera zurücksteht */
export const SKYLINE_STILL_NOTE = {
  de: 'SkylineWebcams liefert ohne Live-Einbett-Code nur ein Standbild',
  en: 'Without a live embed code SkylineWebcams only provides a still image',
};

/** Nur Seiten von skylinewebcams.com über https; anderes in der Liste wird verworfen */
function siteUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  try {
    const u = new URL(v, SITE);
    const host = u.hostname.toLowerCase();
    return u.protocol === 'https:' && !u.username && !u.password && (host === 'skylinewebcams.com' || host.endsWith('.skylinewebcams.com')) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

export function parseSkyline(entries: readonly Entry[]): Camera[] {
  const out: Camera[] = [];
  for (const e of entries) {
    const pageUrl = siteUrl(e.path);
    if (!Number.isInteger(e.id) || e.id <= 0 || !pageUrl || !Number.isFinite(e.lat) || !Number.isFinite(e.lon)) continue;
    const common = { id: `sky-${e.id}`, city: e.city, country: e.country, lat: e.lat, lon: e.lon, operator: 'SkylineWebcams', pageUrl, analysisAllowed: false, sourceId: SKYLINE_SOURCE };
    if (e.youtubeId) {
      if (!YT_ID.test(e.youtubeId)) continue;
      out.push({
        ...common, name: `${e.title} (SkylineWebcams)`, kind: 'external', embed: 'none', refreshSec: 0, license: SKYLINE_WEB_LICENSE,
        providerUrl: `https://www.youtube.com/watch?v=${e.youtubeId}`,
        display: { credit: 'Bei SkylineWebcams ansehen', creditUrl: pageUrl },
        alternativeNote: {
          de: 'SkylineWebcams zeigt hier denselben YouTube-Strom, als Einbett-Bild nur ein altes Foto; das Original läuft als Livevideo',
          en: 'SkylineWebcams shows the same YouTube stream here, its embed image is only an old photo; the original plays as live video',
        },
      });
      continue;
    }
    const image = skylineImage(e.id);
    const live = siteUrl(e.liveEmbed);
    // Ungültige YouTube-Kennungen werden verworfen, die Kamera bleibt dann ein eigenes Standbild
    const youtube = typeof e.youtubeLive === 'string' && YT_ID.test(e.youtubeLive) ? e.youtubeLive : undefined;
    out.push({
      ...common, name: e.name ?? e.title, kind: live ? 'live' : 'still', embed: live ? 'iframe' : 'image', url: live ?? image,
      stillUrl: live ? image : undefined, refreshSec: live ? 0 : 120, license: SKYLINE_LICENSE, width: WIDTH, height: HEIGHT,
      display: { noCrop: true, aspect: WIDTH / HEIGHT, clickTo: pageUrl, credit: SKYLINE_LIVE_LINK, creditUrl: pageUrl },
      ...(youtube ? { providerUrl: `https://www.youtube.com/watch?v=${youtube}` } : {}),
      ...(youtube && !live ? { alternativeNote: SKYLINE_STILL_NOTE } : {}),
    });
  }
  return out;
}

const ALL = parseSkyline((data as { cameras: Entry[] }).cameras);
/** Alle SkylineWebcams-Einträge (eigene Kameras und Verweise „Aus dem Web“) */
export const skylineCameras = (): Camera[] => ALL;
