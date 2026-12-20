/** Vergleichsform für Dubletten von Vorschlägen: NFC, klein, typografische Zeichen vereinheitlicht, Leerraum zusammengefasst. */
export function normalizeText(s: string): string {
  return s.normalize('NFC').toLowerCase()
    .replace(/[\u00ad\u200b-\u200d\ufeff]/g, '')
    .replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb]/g, '"')
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u2010-\u2014\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}
