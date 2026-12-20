const MB = 1024 * 1024;

/** Grenzen gegen überlange Laufzeiten und Speicherbomben. MAX_FILE_BYTES und MAX_PAGES gelten ebenso im Rust-Kern (docs.rs). */
export const MAX_FILE_BYTES = 80 * MB;
export const MAX_PAGES = 20_000;
export const MAX_TEXT_CHARS = 50_000_000;

export const MAX_ZIP_ENTRIES = 10_000;
export const MAX_ZIP_TOTAL_BYTES = 400 * MB;
export const MAX_ZIP_ENTRY_BYTES = 200 * MB;
/** Office-XML schrumpft selten auf unter 1 %; mehr als 1:200 bei großen Archiven ist eine Bombe. */
export const MAX_ZIP_RATIO = 200;
export const ZIP_RATIO_FROM_BYTES = 50 * MB;

export const MAX_IMAGE_PIXELS = 100_000_000;
/** Zielauflösung für die Texterkennung: 300 dpi bis etwa A3 */
export const OCR_DPI = 300;
export const MAX_OCR_PIXELS = 18_000_000;

/** Lange Textdateien ohne Seiten werden an Zeilengrenzen in Abschnitte dieser Länge geteilt. */
export const SECTION_CHARS = 100_000;
export const FEATURES_PER_PAGE = 500;
