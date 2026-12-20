/** Vergleichsformen für Adressen und Texte. */

const TRACKING = /^(?:utm_.*|at_(?:medium|campaign|custom\d*|link.*|format|ptr_name|bbc_team)|wt[_.](?:mc|zmc|mc_id)|mc_[ce]id|ns_(?:mchannel|source|campaign|linkname|fee)|fbclid|gclid|dclid|msclkid|yclid|igshid|xtor|cmpid|smid|smtyp|ocid|maca|taid|ref|traffic_source|sfnsn)$/i;

/**
 * Adresse ohne Fragment, Tracking-Parameter und Schrägstrich am Ende. Gleiche Regeln wie `normalize_url` im Rust-Kern,
 * nur mit mehr Tracking-Parametern, damit beide Seiten dieselbe Kennung bilden. `null` bei unbrauchbarer Adresse.
 */
export function normalizeUrl(raw: string, base?: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim(), base); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  u.hash = '';
  const pairs = [...u.searchParams].filter(([k]) => !TRACKING.test(k));
  u.search = pairs.length ? new URLSearchParams(pairs).toString() : '';
  const s = u.toString();
  return !u.search && s.endsWith('/') ? s.replace(/\/+$/, (m) => (u.pathname === '/' ? '' : m.slice(1))) : s;
}

export async function sha1(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Anzeigetext: NFC, ohne unsichtbare Zeichen und mehrfache Leerzeichen */
export const cleanText = (s: string | null | undefined): string =>
  (s ?? '').normalize('NFC').replace(/[­​-‏⁠﻿]/g, '').replace(/\s+/g, ' ').trim();

/** Vergleichsform: NFKC, Kleinschreibung, Umlaute ausgeschrieben, übrige Akzente und Satzzeichen entfernt */
export function foldText(s: string): string {
  return cleanText(s).normalize('NFKC').toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
