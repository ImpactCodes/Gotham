/**
 * Anthropic Claude API für GOTHAM AI (Anforderung 23). Kein Kartenabruf: Die Quelle erscheint im Quellenmanager mit Schlüssel,
 * Zustand und Verbindungstest. Der Test lädt die Modellliste (`GET /v1/models`); das erzeugt keine Modellausgabe und kostet
 * nichts. Alle übrigen Aufrufe laufen über `src/modules/ai/logic` und nur nach Aktion des Nutzers.
 * Der Schlüssel liegt im Windows Credential Manager und wird erst im Rust-Kern eingesetzt (`secrets.json`: `anthropic`).
 */
import type { SourceDef } from '@/core/types';
import { toFailKind, type AiFailKind } from '@/modules/ai/logic/errors';
import { testConnection } from '@/modules/ai/logic/models';

/**
 * Verbindungstest mit den Fehlerarten der Quellenverwaltung (`FailKind`): Der Test von GOTHAM AI meldet eigene Arten
 * (`missing_key` statt `missing_secret`), die Quellenverwaltung und die Live-Prüfung kennen nur ihre eigenen.
 * „Verbunden, aber kein Modell" ist eine Antwort, mit der nichts anzufangen ist.
 */
async function test(): Promise<{ ok: boolean; message: string; count?: number; kind?: string }> {
  const r = await testConnection();
  if (r.ok || !r.kind) return r;
  return { ...r, kind: r.kind === 'empty' ? 'bad_payload' : toFailKind(r.kind as AiFailKind) };
}

const sources: SourceDef[] = [{
  id: 'anthropic',
  name: 'Anthropic Claude API',
  publisher: 'Anthropic PBC',
  purpose: { de: 'GOTHAM AI: Recherche, Zusammenfassung, Extraktion und Widerspruchsprüfung mit Claude', en: 'GOTHAM AI: research, summaries, extraction and contradiction checks with Claude' },
  homepage: 'https://www.anthropic.com',
  docsUrl: 'https://platform.claude.com/docs',
  termsUrl: 'https://www.anthropic.com/legal/commercial-terms',
  license: 'Kommerzielle Bedingungen von Anthropic',
  attribution: 'Claude, Anthropic',
  // kostenpflichtig: jede Anfrage verbraucht Guthaben des Nutzers
  access: 'paid',
  accessNote: {
    de: 'Eigener API-Schlüssel nötig (Einstellungen, GOTHAM AI). Jede Anfrage kostet Guthaben; Tages- und Monatsbudget sperren vor dem Senden. Ohne Aktion des Nutzers wird nichts gesendet.',
    en: 'Own API key required (Settings, GOTHAM AI). Every request uses credit; daily and monthly budgets block before sending. Nothing is sent without a user action.',
  },
  secrets: ['anthropic'],
  category: 'ai',
  intervalSec: 0,
  timeoutMs: 600_000,
  // eingeschaltet: Der Schalter allein löst nichts aus; Schlüssel, Budget und Bestätigung bleiben Voraussetzung
  defaultEnabled: true,
  test,
}];
export default sources;
