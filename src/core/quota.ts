/** Tageskontingente je Quelle. Echte x-ratelimit-Header haben Vorrang vor der eigenen Zählung. */
import { create } from 'zustand';
import { registry } from './registry-store';

const DAY = 86_400_000;
const HOUR_SEC = 3600;

interface HeaderQuota { limit: number | null; remaining: number; resetsAt: number }
interface QuotaRecord { day: number; used: number; header?: HeaderQuota; pausedUntil?: number }

export interface Quota {
  /** null = kein bekanntes Kontingent */
  limit: number | null;
  used: number;
  remaining: number | null;
  resetsAt: number | null;
  /** Wie lange das Restkontingent bei diesem Intervall reicht (Sekunden); null = unbegrenzt */
  runtimeLeftSec(intervalSec: number): number | null;
}

const useStore = create<Record<string, QuotaRecord>>(() => ({}));
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('gotham-quota');
if (channel) {
  channel.onmessage = (e: MessageEvent<{ id: string; record: QuotaRecord }>) => useStore.setState({ [e.data.id]: e.data.record });
}

const dayOf = (t: number) => Math.floor(t / DAY);

function write(id: string, record: QuotaRecord) {
  useStore.setState({ [id]: record });
  channel?.postMessage({ id, record });
}
function current(id: string, now: number): QuotaRecord {
  const r = useStore.getState()[id];
  return r && r.day === dayOf(now) ? r : { ...r, day: dayOf(now), used: 0 };
}

function derive(id: string, r: QuotaRecord | undefined, now: number): Quota {
  const header = r?.header && r.header.resetsAt > now ? r.header : null;
  const limit = r?.header?.limit ?? registry.sources.get(id)?.dailyQuota ?? null;
  const counted = r && r.day === dayOf(now) ? r.used : 0;
  const remaining = header ? header.remaining : limit == null ? null : Math.max(0, limit - counted);
  return {
    limit,
    used: header && limit != null ? Math.max(0, limit - header.remaining) : counted,
    remaining,
    resetsAt: header ? header.resetsAt : limit == null ? null : (dayOf(now) + 1) * DAY,
    runtimeLeftSec: (intervalSec) => (remaining == null ? null : remaining * Math.max(0, intervalSec)),
  };
}

export const getQuota = (id: string, now = Date.now()): Quota => derive(id, useStore.getState()[id], now);
export const useQuota = (id: string): Quota => derive(id, useStore((s) => s[id]), Date.now());

/** Ende einer vom Anbieter verlangten Pause (429, Retry-After) oder null */
export function pausedUntil(id: string, now = Date.now()): number | null {
  const until = useStore.getState()[id]?.pausedUntil;
  return until && until > now ? until : null;
}
export const pauseSource = (id: string, until: number, now = Date.now()) => write(id, { ...current(id, now), pausedUntil: until });

/** Startwert aus der Datenbank, in der der Rust-Kern jeden Abruf zählt. */
export function seedQuota(id: string, requestsToday: number, requestsDay: string | null, now = Date.now()) {
  if (requestsDay !== new Date(now).toISOString().slice(0, 10)) return;
  const r = current(id, now);
  if (requestsToday > r.used) useStore.setState({ [id]: { ...r, used: requestsToday } });
}

const num = (s: string | undefined) => {
  const m = s?.match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
};
/** Reset kommt je nach Anbieter als Sekunden bis dahin, Unix-Sekunden oder Unix-Millisekunden. */
const resetTime = (v: number | null, now: number) => (v == null ? null : v > 1e12 ? v : v > 1e9 ? v * 1000 : now + v * 1000);

export function retryAfterMs(headers: Record<string, string>, now = Date.now()): number | null {
  const raw = headers['retry-after'] ?? headers['x-rate-limit-retry-after-seconds'];
  if (!raw) return null;
  if (/^\s*\d+(\.\d+)?\s*$/.test(raw)) return now + Number(raw) * 1000;
  const t = Date.parse(raw);
  return Number.isNaN(t) ? null : t;
}

/** Zählt einen echten Abruf (keinen Cache-Treffer) und übernimmt die Kontingent-Header der Antwort. */
export function noteRequest(id: string, headers: Record<string, string> = {}, now = Date.now()) {
  const before = current(id, now);
  const next: QuotaRecord = { ...before, used: before.used + 1 };
  if (next.header) next.header = { ...next.header, remaining: Math.max(0, next.header.remaining - 1) };

  const pick = (name: string) => headers[`x-ratelimit-${name}`] ?? headers[`ratelimit-${name}`] ?? headers[`x-rate-limit-${name}`];
  const remaining = num(pick('remaining'));
  if (remaining != null) {
    const limitText = pick('limit') ?? '';
    const limit = num(limitText);
    const policies = [...`${limitText},${pick('policy') ?? ''}`.matchAll(/(\d+)\s*;\s*w=(\d+)/g)].map((m) => ({ limit: +m[1], sec: +m[2] }));
    const windowSec = (policies.find((p) => p.limit === limit) ?? (policies.length === 1 ? policies[0] : undefined))?.sec ?? null;
    const reset = resetTime(num(pick('reset')), now);
    const daily = registry.sources.get(id)?.dailyQuota;
    const isBudget = windowSec != null
      ? windowSec >= HOUR_SEC
      : reset != null ? reset - now > HOUR_SEC * 1000 || limit === daily : daily != null && (limit == null || limit === daily);
    if (isBudget) {
      // Ohne Reset-Header: feste Fenster, ausgerichtet an der Unix-Epoche
      const windowMs = (windowSec ?? 86_400) * 1000;
      next.header = { limit: limit ?? daily ?? null, remaining, resetsAt: reset ?? (Math.floor(now / windowMs) + 1) * windowMs };
    } else if (remaining <= 0) {
      next.pausedUntil = reset ?? now + (windowSec ?? 60) * 1000;
    }
  }
  write(id, next);
}

/** Nur für Tests. */
export const clearQuota = () => useStore.setState({}, true);
