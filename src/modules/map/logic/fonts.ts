/**
 * Schriften der Karte aus den lokal gebündelten Paketen (Inter, IBM Plex Mono). MapLibre zeichnet Text damit selbst
 * (`font-faces` im Stil), ein Glyphen-Server ist nicht nötig. Die Unicode-Bereiche stammen aus den CSS-Dateien der Pakete.
 */
import interCyrillicExt from '@fontsource-variable/inter/files/inter-cyrillic-ext-wght-normal.woff2?url';
import interCyrillic from '@fontsource-variable/inter/files/inter-cyrillic-wght-normal.woff2?url';
import interGreek from '@fontsource-variable/inter/files/inter-greek-wght-normal.woff2?url';
import interLatinExt from '@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?url';
import interLatin from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import plexLatinExt from '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-ext-500-normal.woff2?url';
import plexLatin from '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2?url';

export type FontFaces = Record<string, { url: string; 'unicode-range'?: string[] }[]>;

/** Schriftnamen für `text-font` */
export const FONT_TEXT = 'Inter';
export const FONT_MONO = 'Plex Mono';

const LATIN = ['U+0000-00FF', 'U+0131', 'U+0152-0153', 'U+02BB-02BC', 'U+02C6', 'U+02DA', 'U+02DC', 'U+2000-206F', 'U+20AC', 'U+2122', 'U+2191', 'U+2193', 'U+2212', 'U+2215'];
const LATIN_EXT = ['U+0100-02BA', 'U+02BD-02C5', 'U+02C7-02CC', 'U+02CE-02D7', 'U+02DD-02FF', 'U+1D00-1DBF', 'U+1E00-1E9F', 'U+1EF2-1EFF', 'U+2020', 'U+20A0-20AB', 'U+20AD-20C4', 'U+2113', 'U+2C60-2C7F', 'U+A720-A7FF'];

export const FONT_FACES: FontFaces = {
  [FONT_TEXT]: [
    { url: interLatin, 'unicode-range': LATIN },
    { url: interLatinExt, 'unicode-range': LATIN_EXT },
    { url: interCyrillic, 'unicode-range': ['U+0400-045F', 'U+0490-0491', 'U+04B0-04B1', 'U+2116'] },
    { url: interCyrillicExt, 'unicode-range': ['U+0460-052F', 'U+1C80-1C8A', 'U+20B4', 'U+2DE0-2DFF', 'U+A640-A69F'] },
    { url: interGreek, 'unicode-range': ['U+0370-0377', 'U+037A-037F', 'U+0384-038A', 'U+038C', 'U+038E-03A1', 'U+03A3-03FF'] },
  ],
  [FONT_MONO]: [
    { url: plexLatin, 'unicode-range': LATIN },
    { url: plexLatinExt, 'unicode-range': LATIN_EXT },
  ],
};
