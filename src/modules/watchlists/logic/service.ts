/**
 * Hintergrunddienst der Watchlists: läuft nur im führenden Fenster (`leaderOnly`), eine Aufgabe je aktiver Watchlist im
 * eingestellten Intervall, auch bei minimiertem Fenster. Wertet nur lokal Gespeichertes aus; Abrufe macht der Nachrichtendienst.
 * Zurückgehaltene Benachrichtigungen (Ruhezeit, Stundengrenze) werden jede Minute geprüft und gesammelt nachgereicht.
 */
import { bus } from '@/core/bus';
import { registerJob } from '@/core/scheduler';
import type { ServiceDef } from '@/core/types';
import { watchlistNotifier } from './notifier';
import { runWatchlist } from './run';
import { listWatchlists } from './store';
import type { Watchlist } from './types';

const jobId = (id: string) => `watchlist:${id}`;

function start(): () => void {
  const jobs = new Map<string, { stop: () => void; signature: string }>();
  let stopped = false;
  const sync = async () => {
    let lists: Watchlist[];
    try { lists = await listWatchlists(); } catch (e) { console.error('Watchlists nicht gelesen', e); return; }
    if (stopped) return;
    const wanted = new Map(lists.filter((w) => w.enabled).map((w) => [w.id, w]));
    for (const [id, job] of jobs) {
      const w = wanted.get(id);
      if (!w || job.signature !== String(w.intervalSec)) { job.stop(); jobs.delete(id); }
    }
    for (const w of wanted.values()) {
      if (jobs.has(w.id)) continue;
      const stop = registerJob({
        id: jobId(w.id), background: true, intervalSec: () => w.intervalSec,
        run: async () => { await runWatchlist(w.id, { onlyEnabled: true }); },
      });
      jobs.set(w.id, { stop, signature: String(w.intervalSec) });
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = () => { clearTimeout(timer); timer = setTimeout(() => void sync(), 500); };
  void sync();
  const off = bus.on('data:changed', ({ table }) => { if (table === 'watchlists' || table === '*') later(); });
  const digest = registerJob({ id: 'watchlists:digest', background: true, intervalSec: () => 60, run: () => { watchlistNotifier().flush(); } });
  return () => {
    stopped = true;
    clearTimeout(timer);
    off();
    digest();
    for (const job of jobs.values()) job.stop();
    jobs.clear();
  };
}

export default [{ id: 'watchlists', leaderOnly: true, start }] satisfies ServiceDef[];
