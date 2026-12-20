/** Feedzustände erreichen auch nicht führende Fenster (Wunsch U4): abgelöstes Laufband, zweites Fenster. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEED_STATE_CHANNEL, setFeedState, useFeedStates, type FeedState } from './status';

const opened: BroadcastChannel[] = [];
/** Ein anderes Fenster derselben App */
function otherWindow() {
  const channel = new BroadcastChannel(FEED_STATE_CHANNEL);
  opened.push(channel);
  const received: unknown[] = [];
  channel.onmessage = (e) => received.push(e.data);
  return { channel, received };
}
afterEach(() => { opened.splice(0).forEach((c) => c.close()); useFeedStates.setState({ byId: {} }); });

const ok = (at: number): FeedState => ({ status: 'ok', at, count: 3, stale: false, error: null });

describe('Feedzustände über Fenster', () => {
  it('meldet jeden neuen Zustand an die anderen Fenster', async () => {
    const other = otherWindow();
    setFeedState('ts-sh', ok(100));
    await vi.waitFor(() => expect(other.received).toContainEqual({ type: 'state', byId: { 'ts-sh': ok(100) } }));
  });
  it('übernimmt Zustände anderer Fenster; ein älterer überschreibt keinen neueren', async () => {
    const other = otherWindow();
    other.channel.postMessage({ type: 'state', byId: { kn: { status: 'error', at: 50, error: { kind: 'timeout', message: 'Zeitüberschreitung' } } } });
    await vi.waitFor(() => expect(useFeedStates.getState().byId.kn?.status).toBe('error'));
    other.channel.postMessage({ type: 'state', byId: { kn: ok(40), shz: ok(60) } });
    await vi.waitFor(() => expect(useFeedStates.getState().byId.shz?.status).toBe('ok'));
    expect(useFeedStates.getState().byId.kn).toMatchObject({ status: 'error', at: 50 });
  });
  it('verwirft unbrauchbare Nachrichten', async () => {
    const other = otherWindow();
    other.channel.postMessage({ type: 'state', byId: { a: { status: 'kaputt', at: 1 }, b: null, c: { status: 'ok', at: 'gestern' } } });
    other.channel.postMessage({ type: 'state', byId: { d: ok(1) } });
    await vi.waitFor(() => expect(useFeedStates.getState().byId.d).toBeDefined());
    expect(Object.keys(useFeedStates.getState().byId)).toEqual(['d']);
  });
  it('gibt einem neu geöffneten Fenster auf Nachfrage den ganzen Stand', async () => {
    setFeedState('ndr-sh', ok(200));
    setFeedState('mdr', ok(210));
    const late = otherWindow();
    late.channel.postMessage({ type: 'ask' });
    await vi.waitFor(() => expect(late.received.at(-1)).toMatchObject({ type: 'state', byId: { 'ndr-sh': ok(200), mdr: ok(210) } }));
  });
});
