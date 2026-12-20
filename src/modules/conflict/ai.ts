/**
 * Übergabe von Faktenblättern an GOTHAM AI (Konfliktakte, Protestgruppe, Hotspot). Gesendet wird nie von hier aus:
 * `askAi` öffnet den KI-Bereich mit vorbelegter Frage und den Teilen als Kontext; Umfang und Kosten zeigt der
 * Umfangsdialog der KI vor dem Senden. Ein Kontextblock fasst höchstens 2.500 Zeichen, deshalb wird das Blatt
 * zeilenweise in Teile geschnitten (kein Teil mitten in einer Zeile).
 */
import type { AiContextRef } from '@/core/bus';

/** Zeichen je Teil; Luft für die JSON-Darstellung von Zeilenumbrüchen und Anführungszeichen */
const CHUNK = 2200;
/** Höchstens so viele Teile (die KI nimmt bis zu 20 Kontextverweise) */
const MAX_PARTS = 16;

export interface BriefParts {
  refs: AiContextRef[];
  /** Zeichen des Blatts, das übergeben wird */
  chars: number;
  /** Zeichen, die wegen der Obergrenze fehlen */
  dropped: number;
}

/** Schneidet ein Faktenblatt in Kontextteile. `id` muss je Blatt eindeutig sein. */
export function briefParts(id: string, label: string, text: string): BriefParts {
  const lines = text.split('\n').map((l) => (l.length > CHUNK ? `${l.slice(0, CHUNK - 1)}…` : l));
  const chunks: string[] = [];
  let current = '';
  for (const line of lines) {
    if (current && current.length + line.length + 1 > CHUNK) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current}\n${line}` : line;
  }
  if (current) chunks.push(current);
  const kept = chunks.slice(0, MAX_PARTS);
  const n = kept.length;
  return {
    refs: kept.map((data, i) => ({ kind: 'geoitem', id: `${id}#${i + 1}`, label: n > 1 ? `${i + 1}/${n} · ${label}` : label, data })),
    chars: kept.reduce((s, c) => s + c.length, 0),
    dropped: chunks.slice(MAX_PARTS).reduce((s, c) => s + c.length, 0),
  };
}

/** Grobe Schätzung wie in der KI-Logik (rund vier Zeichen je Token), nur für die Vorschau */
export const approxTokens = (chars: number) => Math.ceil(chars / 4);
