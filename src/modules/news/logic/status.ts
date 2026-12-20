import { create } from 'zustand';
import type { FailKind } from '@/core/source';

/** empty = Abruf erfolgreich, der Feed enthält nichts · error = Abruf fehlgeschlagen, ältere Meldungen bleiben erhalten */
export interface FeedState {
  status: 'ok' | 'empty' | 'error';
  at: number;
  count?: number; stale?: boolean;
  /** storage = Abruf gelungen, Speichern fehlgeschlagen */
  error: { kind: FailKind | 'storage'; message: string } | null;
}

/**
 * Zustand je Feed. Abgerufen wird nur im führenden Fenster; es verteilt jeden Zustand über einen eigenen BroadcastChannel,
 * und ein später geöffnetes Fenster fragt beim Start nach dem ganzen Stand. So kennen auch abgelöste Laufbänder und weitere
 * Fenster den Zustand je Feed, nicht nur je Anbieter. Vor der ersten Antwort ist `byId` dort leer.
 */
export const useFeedStates = create<{ byId: Record<string, FeedState> }>(() => ({ byId: {} }));

export const FEED_STATE_CHANNEL = 'gotham-news-feeds';
type Message = { type: 'state'; byId: Record<string, FeedState> } | { type: 'ask' };

const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(FEED_STATE_CHANNEL);
/** Dieses Fenster hat selbst abgerufen und beantwortet Nachfragen */
let source = false;

const STATUS = new Set(['ok', 'empty', 'error']);
const isState = (s: unknown): s is FeedState => {
  const v = s as Partial<FeedState> | null;
  return !!v && typeof v === 'object' && STATUS.has(v.status as string) && typeof v.at === 'number' && Number.isFinite(v.at)
    && (v.error == null || (typeof v.error === 'object' && typeof v.error.kind === 'string' && typeof v.error.message === 'string'));
};

/** Übernimmt Zustände eines anderen Fensters; ein älterer Stand überschreibt keinen neueren. */
function merge(byId: unknown) {
  if (!byId || typeof byId !== 'object') return;
  useFeedStates.setState((st) => {
    let next = st.byId;
    for (const [id, s] of Object.entries(byId as Record<string, unknown>)) {
      if (!isState(s) || (next[id] && next[id].at > s.at)) continue;
      next = { ...next, [id]: { ...s, error: s.error ? { kind: s.error.kind, message: s.error.message } : null } };
    }
    return next === st.byId ? st : { byId: next };
  });
}

const post = (m: Message) => {
  try { channel?.postMessage(m); } catch (e) { console.error('Feedzustand nicht verteilt', e); }
};

export const setFeedState = (id: string, s: FeedState) => {
  source = true;
  useFeedStates.setState((st) => ({ byId: { ...st.byId, [id]: s } }));
  post({ type: 'state', byId: { [id]: s } });
};

if (channel) {
  channel.onmessage = (e: MessageEvent<Message>) => {
    const m = e.data;
    if (m?.type === 'state') merge(m.byId);
    else if (m?.type === 'ask' && source) post({ type: 'state', byId: useFeedStates.getState().byId });
  };
  post({ type: 'ask' });
}
