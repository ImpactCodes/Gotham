/**
 * Strenge Prüfung von Werten gegen eine Teilmenge von JSON Schema. Damit werden alle Eingaben geprüft, die ein Modell liefert
 * (Werkzeugeingaben, Extraktion, Widersprüche), bevor irgendetwas ausgeführt oder gespeichert wird.
 * Streng heißt: keine Typumwandlung ("5" ist keine Zahl), unbekannte Felder sind Fehler, Längen und Grenzen gelten hart.
 */
export type Schema =
  | { type: 'string'; minLength?: number; maxLength?: number; pattern?: string; enum?: readonly string[]; description?: string }
  | { type: 'integer' | 'number'; minimum?: number; maximum?: number; description?: string }
  | { type: 'boolean'; description?: string }
  | { type: 'array'; items: Schema; minItems?: number; maxItems?: number; uniqueItems?: boolean; description?: string }
  | ObjectSchema;
export interface ObjectSchema {
  type: 'object';
  properties: Record<string, Schema>;
  required?: readonly string[];
  additionalProperties: false;
  description?: string;
}

export interface Issue { path: string; message: string }

/** Steuerzeichen außer Zeilenumbruch und Tabulator haben in Eingaben nichts verloren */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const at = (path: string, key: string | number) => (typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key);

export function check(schema: Schema, value: unknown, path = '', issues: Issue[] = []): Issue[] {
  const fail = (message: string) => { issues.push({ path: path || '(Eingabe)', message }); return issues; };
  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') return fail('muss Text sein');
      if (CONTROL.test(value)) return fail('enthält Steuerzeichen');
      if (schema.enum && !schema.enum.includes(value)) return fail(`unzulässiger Wert; erlaubt: ${schema.enum.slice(0, 40).join(', ')}${schema.enum.length > 40 ? ' …' : ''}`);
      if (schema.minLength != null && value.trim().length < schema.minLength) return fail(`zu kurz (mindestens ${schema.minLength} Zeichen)`);
      if (schema.maxLength != null && value.length > schema.maxLength) return fail(`zu lang (höchstens ${schema.maxLength} Zeichen)`);
      if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) return fail('hat nicht die verlangte Form');
      return issues;
    }
    case 'integer': case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail('muss eine Zahl sein');
      if (schema.type === 'integer' && !Number.isInteger(value)) return fail('muss eine ganze Zahl sein');
      if (schema.minimum != null && value < schema.minimum) return fail(`kleiner als ${schema.minimum}`);
      if (schema.maximum != null && value > schema.maximum) return fail(`größer als ${schema.maximum}`);
      return issues;
    }
    case 'boolean':
      return typeof value === 'boolean' ? issues : fail('muss wahr oder falsch sein');
    case 'array': {
      if (!Array.isArray(value)) return fail('muss eine Liste sein');
      if (schema.minItems != null && value.length < schema.minItems) return fail(`zu wenige Einträge (mindestens ${schema.minItems})`);
      if (schema.maxItems != null && value.length > schema.maxItems) return fail(`zu viele Einträge (höchstens ${schema.maxItems})`);
      if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) return fail('enthält doppelte Einträge');
      value.forEach((v, i) => check(schema.items, v, at(path, i), issues));
      return issues;
    }
    case 'object': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return fail('muss ein Objekt sein');
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return fail('muss ein einfaches Objekt sein');
      const obj = value as Record<string, unknown>;
      for (const key of Object.keys(obj)) {
        if (!Object.hasOwn(schema.properties, key)) issues.push({ path: at(path, key), message: 'unbekanntes Feld' });
      }
      for (const key of schema.required ?? []) {
        if (!Object.hasOwn(obj, key) || obj[key] === undefined || obj[key] === null) issues.push({ path: at(path, key), message: 'fehlt' });
      }
      for (const [key, sub] of Object.entries(schema.properties)) {
        if (Object.hasOwn(obj, key) && obj[key] !== undefined && obj[key] !== null) check(sub, obj[key], at(path, key), issues);
        else if (Object.hasOwn(obj, key) && obj[key] === null && !(schema.required ?? []).includes(key)) issues.push({ path: at(path, key), message: 'darf nicht null sein (Feld weglassen)' });
      }
      return issues;
    }
    default:
      return fail('unbekannter Schematyp');
  }
}

export const describeIssues = (issues: Issue[]): string => issues.slice(0, 8).map((i) => `${i.path}: ${i.message}`).join('; ') + (issues.length > 8 ? ` (+${issues.length - 8})` : '');

/* ── Bausteine für Schemata ───────────────────────────────────────────── */
/** Kennungen aus der Datenbank: UUIDs und Quellenkennungen wie `usgs:us7000abcd`. Keine Pfade, keine Adressen. */
export const ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,199}$';
export const idSchema = (description: string): Schema => ({ type: 'string', minLength: 1, maxLength: 200, pattern: ID_PATTERN, description });
export const textSchema = (maxLength: number, description: string, minLength = 1): Schema => ({ type: 'string', minLength, maxLength, description });
