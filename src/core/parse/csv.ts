import { ParseError } from './errors';

export interface CsvOptions {
  /** Standard: Komma. GDELT und TSV: '\t' */
  delimiter?: string;
  /** Anführungszeichen; '' schaltet sie ab. Nötig für GDELT, dort sind sie normaler Text. */
  quote?: string;
}

/** Liest Zeile für Zeile, damit große Dateien nicht vollständig als Tabelle im Speicher liegen müssen. Leerzeilen entfallen. */
export function* csvRows(s: string, { delimiter = ',', quote = '"' }: CsvOptions = {}): Generator<string[]> {
  if (delimiter.length !== 1 || quote.length > 1 || delimiter === quote) {
    throw new RangeError('Trenn- und Anführungszeichen müssen verschiedene Einzelzeichen sein');
  }
  const end = s.length;
  let pos = s.charCodeAt(0) === 0xfeff ? 1 : 0;
  let row: string[] = [];
  let line = 1;
  // Fundstellen zwischenspeichern, sonst würde je Feld bis zum Dateiende gesucht
  let nl = -1;
  let sep = -1;
  const find = (what: string, from: number) => {
    const at = s.indexOf(what, from);
    return at < 0 ? end : at;
  };

  while (pos < end) {
    let value: string;
    if (quote && s[pos] === quote) {
      value = '';
      let from = pos + 1;
      for (;;) {
        const q = s.indexOf(quote, from);
        if (q < 0) throw new ParseError(`CSV: Anführungszeichen in Datensatz ${line} wird nicht geschlossen`);
        value += s.slice(from, q);
        if (s[q + 1] !== quote) {
          pos = q + 1;
          break;
        }
        value += quote;
        from = q + 2;
      }
      // Zeichen zwischen schließendem Anführungszeichen und Trenner gehören noch zum Feld
      const rest = pos;
      while (pos < end && s[pos] !== delimiter && s[pos] !== '\n') pos++;
      value += s.slice(rest, pos).replace(/\r$/, '');
    } else {
      if (nl < pos) nl = find('\n', pos);
      if (sep < pos) sep = find(delimiter, pos);
      const stop = Math.min(nl, sep);
      value = s.slice(pos, stop === nl && stop > pos && s[stop - 1] === '\r' ? stop - 1 : stop);
      pos = stop;
    }
    row.push(value);
    if (s[pos] === delimiter) {
      pos++;
      if (pos < end) continue;
      row.push('');
    }
    pos++;
    if (row.length > 1 || row[0] !== '') yield row;
    row = [];
    line++;
  }
}

/** Alle Zeilen einschließlich Kopfzeile. */
export const parseCsv = (text: string, opts?: CsvOptions): string[][] => Array.from(csvRows(text, opts));

/** Zeilen als Objekte mit den Spaltennamen der Kopfzeile. Fehlende Spalten sind ''. */
export const parseCsvObjects = (text: string, opts?: CsvOptions): Record<string, string>[] => {
  const [head, ...rows] = parseCsv(text, opts);
  const names = head?.map((h) => h.trim()) ?? [];
  return rows.map((row) => Object.fromEntries(names.map((h, i) => [h, row[i] ?? ''])));
};
