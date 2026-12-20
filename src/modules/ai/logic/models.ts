/**
 * Zugang, Modelle und Modi.
 *  - Zugangsprüfung vor jedem Aufruf: Einstellung, Offline-Modus, Quellenschalter, Schlüssel. Ohne Schlüssel gibt es keinen Netzaufruf.
 *  - Modellliste zur Laufzeit über die Models API des SDK (`client.models.list()`); die Liste wird als Einstellung
 *    `ai.modelList` zwischengespeichert, damit die Auswahl auch ohne Netz sichtbar bleibt.
 *  - Drei Modi mit eigener Modellzuweisung. Ist ein zugewiesenes Modell nicht (mehr) in der Liste, wird nie still ein anderes
 *    genommen: `resolveModel` wirft `model_required`.
 *  - Preise: `prices.ts` (gepflegte Tabelle, eigene Einträge des Nutzers, sonst „Preis unbekannt“).
 */
import { create } from 'zustand';
import type { ModelInfo } from '@anthropic-ai/sdk/resources/models';
import { tr } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { getCustom, getSetting, setCustom, setSetting } from '@/core/settings';
import { useSources } from '@/core/source';
import type { Bi } from '@/core/types';
import { AiError, aiText, toAiError } from './errors';
import { setUserPrice, type PriceInput } from './prices';
import { AI_SECRET, AI_SOURCE, getClient } from './transport';

export type AiMode = 'fast' | 'standard' | 'deep';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface ModeDef extends Bi {
  id: AiMode; use: Bi;
  /** obere Grenze für `max_tokens`; Denken zählt bei neueren Modellen mit (adaptives Denken ist dort immer an) */
  maxOutputTokens: number;
  /** `output_config.effort`; null = Standard des Modells. Gesendet nur, wenn die Modellliste die Stufe als unterstützt nennt. */
  effort: Effort | null;
}
export const MODES: readonly ModeDef[] = [
  { id: 'fast', de: 'FAST', en: 'FAST', use: { de: 'Klassifizierung und Extraktion', en: 'Classification and extraction' }, maxOutputTokens: 4096, effort: 'low' },
  { id: 'standard', de: 'STANDARD', en: 'STANDARD', use: { de: 'Allgemeine Recherche', en: 'General research' }, maxOutputTokens: 8192, effort: null },
  { id: 'deep', de: 'DEEP ANALYSIS', en: 'DEEP ANALYSIS', use: { de: 'Komplexe Analysen und Berichte', en: 'Complex analyses and reports' }, maxOutputTokens: 16_000, effort: 'high' },
];
export const isMode = (v: unknown): v is AiMode => v === 'fast' || v === 'standard' || v === 'deep';
export const modeDef = (mode: AiMode): ModeDef => MODES.find((m) => m.id === mode)!;

/**
 * Vorschlag, solange der Nutzer nichts gewählt hat (Einstellung leer), aus der Claude-API-Referenz (`shared/models.md`):
 * Haiku für schnelle Extraktion, Sonnet als ausgewogener Standard, Opus für komplexe Analysen. Ob das Konto sie anbietet,
 * entscheidet erst die Modellliste der API; ohne Bestätigung dort wird nicht gesendet.
 */
export const DEFAULT_MODELS: Record<AiMode, string> = { fast: 'claude-haiku-5-5', standard: 'claude-sonnet-5-5', deep: 'claude-opus-5-5' };
const SETTING: Record<AiMode, 'ai.model.fast' | 'ai.model.standard' | 'ai.model.deep'> = { fast: 'ai.model.fast', standard: 'ai.model.standard', deep: 'ai.model.deep' };

/** Zugewiesene Modellkennung eines Modus (Einstellung oder Vorschlag), ungeprüft */
export const assignedModel = (mode: AiMode): string => String(getSetting(SETTING[mode]) ?? '').trim() || DEFAULT_MODELS[mode];
export const isDefaultAssignment = (mode: AiMode): boolean => !String(getSetting(SETTING[mode]) ?? '').trim();

/* ── Zugang ───────────────────────────────────────────────────────────── */
export type AccessState = 'ready' | 'disabled' | 'offline_mode' | 'source_disabled' | 'missing_key';

/** Schlüssel hinterlegt? Liest nur den Status; der Wert bleibt im Kern. */
export async function keyPresent(): Promise<boolean> {
  const list = await rpc('secrets.status', {});
  return list.some((s) => s.name === AI_SECRET && s.present);
}

/**
 * Darf gesendet werden? Ohne Netzaufruf. Reihenfolge: Einstellung, Offline-Modus, Quellenschalter, Schlüssel.
 * `ignoreSourceSwitch`: für den Verbindungstest im Quellenmanager, der auch vor dem Einschalten der Quelle laufen soll.
 */
export async function accessState(opts: { ignoreSourceSwitch?: boolean } = {}): Promise<AccessState> {
  if (!getSetting('ai.enabled')) return 'disabled';
  if (getSetting('ai.offline')) return 'offline_mode';
  if (!opts.ignoreSourceSwitch && useSources.getState().byId[AI_SOURCE]?.enabled === false) return 'source_disabled';
  return (await keyPresent()) ? 'ready' : 'missing_key';
}

/** Wirft die passende Fehlerart, wenn nicht gesendet werden darf. `background`: Aufruf ohne unmittelbare Nutzeraktion. */
export async function assertAccess(opts: { background?: boolean; ignoreSourceSwitch?: boolean } = {}): Promise<void> {
  if (opts.background && !getSetting('ai.background')) {
    throw new AiError('disabled', tr('Kostenpflichtige Hintergrundanalysen sind nicht aktiviert (Einstellungen, GOTHAM AI).', 'Paid background analyses are not enabled (Settings, GOTHAM AI).'));
  }
  const state = await accessState(opts);
  if (state === 'ready') return;
  if (state === 'source_disabled') throw new AiError('disabled', tr('Die Quelle „Anthropic Claude API“ ist im Quellenmanager abgeschaltet.', 'The source "Anthropic Claude API" is switched off in the source manager.'));
  throw new AiError(state, aiText[state]());
}

/* ── Modellliste ──────────────────────────────────────────────────────── */
export interface ModelView {
  id: string; name: string;
  lifecycle: 'active' | 'deprecated' | 'retired';
  line: string | null;
  maxInputTokens: number | null; maxOutputTokens: number | null;
  citations: boolean | null; structuredOutputs: boolean | null;
  /** unterstützte Stufen von `output_config.effort`; null = keine Angabe */
  effort: Partial<Record<Effort, boolean>> | null;
  releasedAt: string | null; retiresAt: string | null;
  /** Websuche laut Modellliste (`capabilities.server_tools.web_search.supported`); null/fehlend = keine Angabe (ältere Liste) */
  webSearch?: boolean | null;
}
interface StoredList { at: number; models: ModelView[] }
interface ModelsState {
  models: ModelView[];
  /** Zeit des letzten gelungenen Abrufs; null = noch nie geladen */
  loadedAt: number | null;
  status: 'unknown' | 'loading' | 'ok' | 'error';
  error: { kind: string; message: string } | null;
}
export const useModels = create<ModelsState>(() => ({ models: [], loadedAt: null, status: 'unknown', error: null }));

const LIST_KEY = 'ai.modelList';
const NO_LIST: StoredList = { at: 0, models: [] };
/** Liste nach dieser Zeit vor dem Senden neu laden; schlägt das fehl, gilt die gespeicherte weiter */
export const MODEL_LIST_TTL_MS = 24 * 3_600_000;

function effortOf(m: ModelInfo): ModelView['effort'] {
  const e = m.capabilities?.effort;
  if (!e?.supported) return e ? {} : null;
  return { low: !!e.low?.supported, medium: !!e.medium?.supported, high: !!e.high?.supported, xhigh: !!e.xhigh?.supported, max: !!e.max?.supported };
}

export const toModelView = (m: ModelInfo): ModelView => ({
  id: m.id, name: m.display_name || m.id, lifecycle: m.lifecycle ?? 'active', line: m.line ?? null,
  maxInputTokens: m.max_input_tokens ?? null, maxOutputTokens: m.max_tokens ?? null,
  citations: m.capabilities?.citations?.supported ?? null, structuredOutputs: m.capabilities?.structured_outputs?.supported ?? null,
  effort: effortOf(m),
  releasedAt: m.created_at ?? null, retiresAt: m.retires_at ?? null,
  webSearch: m.capabilities?.server_tools?.web_search?.supported ?? null,
});

/** Gespeicherte Liste in den Zustand übernehmen (beim Start, ohne Netz). */
export function restoreModels(): void {
  const stored = getCustom<StoredList>(LIST_KEY, NO_LIST);
  if (useModels.getState().loadedAt == null && stored.at > 0 && Array.isArray(stored.models)) {
    useModels.setState({ models: stored.models, loadedAt: stored.at, status: 'ok', error: null });
  }
}

let loading: Promise<ModelView[]> | null = null;
/**
 * Lädt die Modellliste der API. Das ist zugleich der Verbindungstest: `GET /v1/models` prüft Schlüssel und Erreichbarkeit,
 * erzeugt keine Ausgabe eines Modells und kostet nichts.
 */
export function refreshModels(signal?: AbortSignal, opts: { ignoreSourceSwitch?: boolean } = {}): Promise<ModelView[]> {
  loading ??= (async () => {
    useModels.setState({ status: 'loading' });
    try {
      await assertAccess(opts);
      const models: ModelView[] = [];
      let pages = 0;
      const first = await getClient().models.list({ limit: 1000 }, { signal });
      for await (const page of first.iterPages()) {
        models.push(...page.data.map(toModelView));
        if (++pages >= 20) break; // Schutz gegen eine endlose Seitenfolge
      }
      const at = Date.now();
      useModels.setState({ models, loadedAt: at, status: 'ok', error: null });
      setCustom<StoredList>(LIST_KEY, { at, models });
      return models;
    } catch (e) {
      const err = toAiError(e);
      useModels.setState({ status: 'error', error: { kind: err.kind, message: err.message } });
      throw err;
    }
  })().finally(() => { loading = null; });
  return loading;
}

/** Verbindungstest für den Quellenmanager: lädt die Modellliste (kostenlos) und meldet, was ankam. Wirft nicht. */
export async function testConnection(signal?: AbortSignal): Promise<{ ok: boolean; message: string; count?: number; kind?: string }> {
  try {
    const models = await refreshModels(signal, { ignoreSourceSwitch: true });
    if (!models.length) return { ok: false, kind: 'empty', message: tr('Verbunden, aber die API nennt kein Modell für diesen Schlüssel.', 'Connected, but the API lists no model for this key.') };
    return { ok: true, count: models.length, message: tr(`Verbunden: ${models.length} Modelle verfügbar.`, `Connected: ${models.length} models available.`) };
  } catch (e) {
    const err = toAiError(e);
    return { ok: false, kind: err.kind, message: err.message };
  }
}

export type Availability = 'ok' | 'deprecated' | 'unavailable' | 'retired' | 'unverified';
export interface Assignment { mode: AiMode; modelId: string; isDefault: boolean; availability: Availability; model: ModelView | null }

/** Stand der Zuweisung gegen die zuletzt geladene Liste; `unverified`, solange noch keine Liste vorliegt. */
export function assignment(mode: AiMode): Assignment {
  const modelId = assignedModel(mode);
  const { models, loadedAt } = useModels.getState();
  const model = models.find((m) => m.id === modelId) ?? null;
  const availability: Availability = loadedAt == null ? 'unverified' : !model ? 'unavailable' : model.lifecycle === 'retired' ? 'retired' : model.lifecycle === 'deprecated' ? 'deprecated' : 'ok';
  return { mode, modelId, isDefault: isDefaultAssignment(mode), availability, model };
}
export const assignments = (): Assignment[] => MODES.map((m) => assignment(m.id));

/** Wählbare Modelle (ohne abgeschaltete), neueste zuerst wie von der API geliefert */
export const selectableModels = (): ModelView[] => useModels.getState().models.filter((m) => m.lifecycle !== 'retired');

/** Weist einem Modus ein Modell zu. Nur Kennungen aus der geladenen Liste; '' stellt den Vorschlag wieder her. */
export function assignModel(mode: AiMode, modelId: string): Assignment {
  const id = modelId.trim();
  if (id && !/^[A-Za-z0-9._:@-]{1,120}$/.test(id)) throw new AiError('invalid_input', tr('Ungültige Modellkennung.', 'Invalid model id.'));
  if (id && useModels.getState().loadedAt != null && !selectableModels().some((m) => m.id === id)) {
    throw new AiError('invalid_input', tr(`Das Modell „${id}“ steht nicht in der Modellliste der API.`, `The model "${id}" is not in the API's model list.`));
  }
  setSetting(SETTING[mode], id);
  return assignment(mode);
}

/**
 * Modell für einen Aufruf. Lädt die Liste, wenn sie fehlt oder alt ist, und verlangt eine Auswahl, wenn das zugewiesene
 * Modell nicht verfügbar ist. Es wird nie ein Ersatzmodell gewählt.
 */
export async function resolveModel(mode: AiMode, signal?: AbortSignal): Promise<ModelView> {
  restoreModels();
  const { loadedAt } = useModels.getState();
  if (loadedAt == null) await refreshModels(signal);
  else if (Date.now() - loadedAt > MODEL_LIST_TTL_MS) await refreshModels(signal).catch((e) => { if (toAiError(e).kind === 'aborted') throw e; });
  const a = assignment(mode);
  if (a.model && a.availability !== 'retired') return a.model;
  const label = modeDef(mode).de;
  throw new AiError('model_required',
    tr(`Das für ${label} zugewiesene Modell „${a.modelId}“ ist bei diesem Konto nicht ${a.availability === 'retired' ? 'mehr ' : ''}verfügbar. Bitte in den Einstellungen ein Modell auswählen.`,
      `The model "${a.modelId}" assigned to ${label} is ${a.availability === 'retired' ? 'no longer' : 'not'} available for this account. Please choose a model in settings.`),
    { detail: { mode, modelId: a.modelId, availability: a.availability, candidates: selectableModels().map((m) => ({ id: m.id, name: m.name })) } });
}

/** Markiert die Liste als veraltet, z. B. nach HTTP 404 auf ein Modell. */
export function invalidateModels(): void {
  if (useModels.getState().loadedAt != null) useModels.setState({ loadedAt: 0 });
}

/** `output_config.effort` für Modus und Modell: nur, wenn die Modellliste die Stufe ausdrücklich als unterstützt nennt. */
export function effortFor(mode: AiMode, model: ModelView): Effort | null {
  const wanted = modeDef(mode).effort;
  return wanted && model.effort?.[wanted] === true ? wanted : null;
}

/** Eigener Preis (USD je 1 Mio. Tokens) als Fehlerart der KI; null stellt den Tabellenwert wieder her. */
export function setPrice(modelId: string, price: PriceInput | null): void {
  try {
    setUserPrice(modelId, price);
  } catch (e) {
    throw new AiError('invalid_input', tr('Preise müssen Zahlen ab 0 sein (USD je 1 Mio. Tokens).', 'Prices must be numbers from 0 (USD per 1M tokens).'), { cause: e });
  }
}

/** Nur für Tests */
export function resetModels(): void { loading = null; useModels.setState({ models: [], loadedAt: null, status: 'unknown', error: null }); }
