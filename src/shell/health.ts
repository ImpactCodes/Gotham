/** Echte Zustandswerte für Navigation und Statusleiste: Verbindung zum Kern, Datenquellen, KI-Zugang und KI-Verbrauch. */
import { create } from 'zustand';
import { bus } from '@/core/bus';
import type { SystemInfo } from '@/core/contracts';
import { fmtDateTime, fmtTime, fmtUsd } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { rpc } from '@/core/rpc';
import { useSetting } from '@/core/settings';
import { failLabel, useSources } from '@/core/source';
import type { Tone } from '@/ui';

/* ── Kern ─────────────────────────────────────────────────────────────── */
interface Health {
  core: 'unknown' | 'ok' | 'down';
  latencyMs: number | null;
  info: SystemInfo | null;
  checkedAt: number | null;
  error: string | null;
  /** Netzwerkschnittstelle laut Browser; sagt nichts über einzelne Quellen */
  online: boolean;
}
export const useHealth = create<Health>(() => ({
  core: 'unknown', latencyMs: null, info: null, checkedAt: null, error: null,
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
}));

const backListeners = new Set<() => void>();
/** Meldet, wenn der Kern nach einem Ausfall wieder antwortet. */
export function onCoreBack(fn: () => void): () => void {
  backListeners.add(fn);
  return () => backListeners.delete(fn);
}

/** Fragt den Kern einmal ab. Wirft, wenn er nicht antwortet. */
export async function pingCore(): Promise<SystemInfo> {
  const before = useHealth.getState().core;
  const t0 = performance.now();
  try {
    const info = await rpc('system.info', {});
    useHealth.setState({ core: 'ok', info, latencyMs: Math.round(performance.now() - t0), checkedAt: Date.now(), error: null });
    if (before === 'down') backListeners.forEach((fn) => { try { fn(); } catch (e) { console.error('onCoreBack', e); } });
    return info;
  } catch (e) {
    useHealth.setState({ core: 'down', latencyMs: null, checkedAt: Date.now(), error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

const PING_MS = 15_000;
const PING_DOWN_MS = 4_000;
let stopHealth: (() => void) | null = null;
/** Prüft den Kern regelmäßig, bei Ausfall häufiger. Ruht, solange das Fenster verdeckt ist. */
export function startHealth(): () => void {
  if (stopHealth) return stopHealth;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    clearTimeout(timer);
    const again = () => { timer = setTimeout(tick, useHealth.getState().core === 'down' ? PING_DOWN_MS : PING_MS); };
    if (document.hidden) return again();
    pingCore().catch(() => {}).finally(again);
  };
  const net = () => { useHealth.setState({ online: navigator.onLine }); tick(); };
  const visible = () => { if (!document.hidden) tick(); };
  timer = setTimeout(tick, PING_DOWN_MS);
  window.addEventListener('online', net);
  window.addEventListener('offline', net);
  document.addEventListener('visibilitychange', visible);
  stopHealth = () => {
    clearTimeout(timer);
    window.removeEventListener('online', net);
    window.removeEventListener('offline', net);
    document.removeEventListener('visibilitychange', visible);
    stopHealth = null;
  };
  return stopHealth;
}

/* ── Datenquellen ─────────────────────────────────────────────────────── */
export interface SourceSummary { total: number; enabled: number; ok: number; failed: number; untried: number; lastOkAt: number | null }

/** `since`: nur Abrufe ab diesem Zeitpunkt zählen als erfolgreich oder gestört, ältere als „noch ohne Abruf“. */
export function summarizeSources(byId: ReturnType<typeof useSources.getState>['byId'], since = 0): SourceSummary {
  const s: SourceSummary = { total: registry.sources.size, enabled: 0, ok: 0, failed: 0, untried: 0, lastOkAt: null };
  for (const st of Object.values(byId)) {
    if (st.lastOkAt && st.lastOkAt > (s.lastOkAt ?? 0)) s.lastOkAt = st.lastOkAt;
    if (!st.enabled) continue;
    s.enabled++;
    const ok = st.lastOkAt ?? 0;
    const err = st.lastErrAt ?? 0;
    if (Math.max(ok, err) < Math.max(since, 1)) s.untried++;
    else if (err > ok) s.failed++;
    else s.ok++;
  }
  return s;
}
export const useSourceSummary = (since = 0): SourceSummary => {
  const byId = useSources((s) => s.byId);
  return summarizeSources(byId, since);
};
/** Beginn dieser Sitzung: Der Verbindungsstatus stützt sich nur auf Abrufe seit dem Start, nicht auf den Stand von gestern. */
const SESSION_START = Date.now();

export interface StatusValue { tone: Tone; label: string; title: string; pulse?: boolean }

/** Verbindungsstatus aus dem, was wirklich beobachtet wurde: Kern, Netzwerkschnittstelle, letzter Abruf je Quelle. */
export function useNetStatus(): StatusValue {
  const t = useT();
  const core = useHealth((s) => s.core);
  const online = useHealth((s) => s.online);
  const s = useSourceSummary(SESSION_START);
  if (core === 'down') return { tone: 'critical', label: t('KERN GETRENNT', 'CORE DOWN'), title: t('Der lokale Kern antwortet nicht. Abrufe und Speichern sind nicht möglich.', 'The local core does not respond. Fetching and saving are not possible.') };
  if (!online) return { tone: 'critical', label: 'OFFLINE', title: t('Das Betriebssystem meldet keine Netzwerkverbindung.', 'The operating system reports no network connection.') };
  const tried = s.ok + s.failed;
  const detail = t(
    `Seit dem Start: ${s.ok} von ${tried} abgerufenen Quellen erfolgreich, ${s.failed} gestört, ${s.untried} aktive noch ohne Abruf.`,
    `Since start: ${s.ok} of ${tried} requested sources succeeded, ${s.failed} failing, ${s.untried} active ones not requested yet.`,
  );
  if (!tried) return { tone: 'neutral', label: t('BEREIT', 'READY'), title: t('Seit dem Start wurde noch keine Datenquelle abgerufen.', 'No data source has been requested since start.') };
  if (!s.ok) return { tone: 'critical', label: t(`GESTÖRT 0/${tried}`, `FAILING 0/${tried}`), title: detail };
  if (s.failed) return { tone: 'warn', label: `${t('TEILWEISE', 'PARTIAL')} ${s.ok}/${tried}`, title: detail };
  return { tone: 'live', label: `ONLINE ${s.ok}/${tried}`, title: detail, pulse: true };
}

/* ── GOTHAM AI ────────────────────────────────────────────────────────── */
const AI_SECRET = 'anthropic';
interface AiStatus {
  /** null = noch nicht gelesen */
  keyPresent: boolean | null;
  todayUsd: number | null; monthUsd: number | null; requestsToday: number | null;
  /** Anfragen ohne bekannten Preis, deren Kosten in der Summe fehlen */
  unpricedToday: number;
  loadedAt: number | null; error: string | null;
}
export const useAi = create<AiStatus>(() => ({ keyPresent: null, todayUsd: null, monthUsd: null, requestsToday: null, unpricedToday: 0, loadedAt: null, error: null }));

let aiLoading: Promise<void> | null = null;
/** Liest Schlüsselstatus und Verbrauch (Tabelle `ai_usage`) aus dem Kern. Wirft, wenn er nicht antwortet. */
export function loadAiStatus(): Promise<void> {
  aiLoading ??= (async () => {
    try {
      const now = new Date();
      const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
      const [secrets, rows] = await Promise.all([
        rpc('secrets.status', {}),
        rpc('repo.list', { table: 'ai_usage', where: [['at', '>=', monthStart]], limit: 50_000 }),
      ]);
      let todayUsd = 0, monthUsd = 0, requestsToday = 0, unpricedToday = 0;
      for (const r of rows) {
        const cost = Number(r.cost_usd) || 0;
        monthUsd += cost;
        if (r.at >= dayStart) { todayUsd += cost; requestsToday++; if (!r.price_known) unpricedToday++; }
      }
      useAi.setState({ keyPresent: secrets.some((s) => s.name === AI_SECRET && s.present), todayUsd, monthUsd, requestsToday, unpricedToday, loadedAt: Date.now(), error: null });
    } catch (e) {
      useAi.setState({ error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  })().finally(() => { aiLoading = null; });
  return aiLoading;
}

let stopAi: (() => void) | null = null;
/** Hält den KI-Status aktuell: nach Änderungen an Schlüsseln oder Verbrauch und einmal je Minute. */
export function watchAiStatus(): () => void {
  if (stopAi) return stopAi;
  const reload = () => { if (!document.hidden && useHealth.getState().core !== 'down') loadAiStatus().catch(() => {}); };
  const off = bus.on('data:changed', ({ table }) => { if (table === 'ai_usage' || table === 'secrets' || table === '*') reload(); });
  const timer = setInterval(reload, 60_000);
  stopAi = () => { off(); clearInterval(timer); stopAi = null; };
  return stopAi;
}

export interface AiView extends StatusValue { model: string; modelFull: string | null; usage: string; usageTone: Tone; usageTitle: string }

export function useAiView(): AiView {
  const t = useT();
  const enabled = useSetting('ai.enabled');
  const offline = useSetting('ai.offline');
  const mode = useSetting('ai.defaultMode');
  const models = { fast: useSetting('ai.model.fast'), standard: useSetting('ai.model.standard'), deep: useSetting('ai.model.deep') };
  const budget = useSetting('ai.budgetDailyUsd');
  const ai = useAi();
  const source = useSources((s) => s.byId[AI_SECRET]);
  const core = useHealth((s) => s.core);

  const modelFull = models[mode] || null;
  const model = modelFull ? modelFull.replace(/^claude-/, '') : '–';

  let status: StatusValue;
  if (!enabled) status = { tone: 'neutral', label: t('AUS', 'OFF'), title: t('GOTHAM AI ist in den Einstellungen deaktiviert.', 'GOTHAM AI is disabled in settings.') };
  else if (offline) status = { tone: 'neutral', label: t('LOKAL', 'LOCAL'), title: t('Offline-Modus: Es werden keine Anfragen an Claude gesendet.', 'Offline mode: no requests are sent to Claude.') };
  else if (core === 'down' || ai.keyPresent == null) status = { tone: 'neutral', label: t('UNBEKANNT', 'UNKNOWN'), title: t('Der Schlüsselstatus konnte nicht gelesen werden.', 'The key status could not be read.') };
  else if (!ai.keyPresent) status = { tone: 'warn', label: t('KEIN SCHLÜSSEL', 'NO KEY'), title: t('Es ist kein Anthropic-API-Schlüssel hinterlegt. Eintragen unter Einstellungen, GOTHAM AI.', 'No Anthropic API key is stored. Enter it under Settings, GOTHAM AI.') };
  else if (source && (source.lastErrAt ?? 0) > (source.lastOkAt ?? 0)) status = { tone: 'critical', label: t('FEHLER', 'ERROR'), title: `${source.lastKind ? failLabel(source.lastKind) : t('Letzte Anfrage fehlgeschlagen', 'Last request failed')}${source.lastError ? `: ${source.lastError}` : ''} (${fmtDateTime(source.lastErrAt)})` };
  else if (source?.lastOkAt) status = { tone: 'live', label: 'OK', title: t(`Letzte Anfrage erfolgreich um ${fmtTime(source.lastOkAt, true)}.`, `Last request succeeded at ${fmtTime(source.lastOkAt, true)}.`) };
  else status = { tone: 'accent', label: t('BEREIT', 'READY'), title: t('Schlüssel hinterlegt, noch keine Anfrage gesendet.', 'Key stored, no request sent yet.') };

  const share = ai.todayUsd != null && budget > 0 ? ai.todayUsd / budget : 0;
  return {
    ...status, model, modelFull,
    usage: ai.todayUsd == null ? '–' : fmtUsd(ai.todayUsd),
    usageTone: share >= 0.95 ? 'critical' : share >= 0.75 ? 'warn' : 'neutral',
    usageTitle: ai.todayUsd == null
      ? t('Der Verbrauch konnte nicht gelesen werden.', 'Usage could not be read.')
      : t(
        `Heute ${fmtUsd(ai.todayUsd)} von ${fmtUsd(budget)} Tagesbudget in ${ai.requestsToday} Anfragen, im Monat ${fmtUsd(ai.monthUsd ?? 0)}.`,
        `Today ${fmtUsd(ai.todayUsd)} of ${fmtUsd(budget)} daily budget in ${ai.requestsToday} requests, this month ${fmtUsd(ai.monthUsd ?? 0)}.`,
      ) + (ai.unpricedToday ? t(` ${ai.unpricedToday} Anfragen ohne bekannten Preis sind nicht enthalten.`, ` ${ai.unpricedToday} requests without a known price are not included.`) : ''),
  };
}
