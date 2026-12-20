/**
 * Desktop-Benachrichtigungen der Watchlists mit Drosselung: Ein Feed-Schub darf nicht dutzende Meldungen erzeugen.
 *
 * - Abschaltbar: global (`notifications.watchlists`, `notifications.desktop` über `notify`), je Watchlist (`notify`).
 * - Mindestpriorität `notifications.minPriority`; Alarme „Beendet“ melden nie.
 * - Mehr als `digestAfter` neue Alarme einer Watchlist in einem Lauf → eine Sammelmeldung statt vieler.
 * - Höchstens `maxPerHour` Meldungen je Stunde über alle Watchlists; der Rest wird gezählt und später als eine Meldung nachgereicht.
 * - Ruhezeit: keine Meldungen (außer „kritisch“), danach eine Zusammenfassung.
 *
 * Die Klasse ist rein (Uhr und Ausgabe kommen von außen) und damit testbar; `watchlistNotifier` ist die App-Instanz.
 */
import { getCustom, getSetting } from '@/core/settings';
import { priorityRank, type AlertExplanation, type AlertRow, type Watchlist } from './types';

export interface QuietHours { enabled: boolean; from: string; to: string }
export interface ThrottleConfig {
  enabled: boolean;
  minPriority: string;
  maxPerHour: number;
  digestAfter: number;
  quiet: QuietHours;
}
export interface Note { title: string; body: string }

/** Einstellungen (freie Schlüssel bis zur Aufnahme in `settings.ts`, siehe Übergabe) */
export const THROTTLE_DEFAULTS = { maxPerHour: 6, digestAfter: 3, quiet: { enabled: false, from: '22:00', to: '07:00' } as QuietHours };
export function throttleConfig(): ThrottleConfig {
  return {
    enabled: getSetting('notifications.watchlists'),
    minPriority: getSetting('notifications.minPriority'),
    maxPerHour: Math.max(1, Math.min(60, Number(getCustom('watchlists.maxNotificationsPerHour', THROTTLE_DEFAULTS.maxPerHour)) || THROTTLE_DEFAULTS.maxPerHour)),
    digestAfter: Math.max(1, Math.min(50, Number(getCustom('watchlists.digestAfter', THROTTLE_DEFAULTS.digestAfter)) || THROTTLE_DEFAULTS.digestAfter)),
    quiet: getCustom<QuietHours>('watchlists.quietHours', THROTTLE_DEFAULTS.quiet),
  };
}

const minutes = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  return m ? (Number(m[1]) % 24) * 60 + Number(m[2]) : null;
};
/** Ruhezeit in Ortszeit des Rechners; über Mitternacht („22:00“ bis „07:00“) erlaubt */
export function inQuietHours(q: QuietHours, at: number): boolean {
  if (!q?.enabled) return false;
  const from = minutes(q.from), to = minutes(q.to);
  if (from == null || to == null || from === to) return false;
  const d = new Date(at);
  const now = d.getHours() * 60 + d.getMinutes();
  return from < to ? now >= from && now < to : now >= from || now < to;
}

const HOUR = 3_600_000;
const changeOf = (a: AlertRow): AlertExplanation['change'] | null => {
  try { return (JSON.parse(a.explanation) as AlertExplanation).change ?? null; } catch { return null; }
};

export class NotificationThrottle {
  private sent: number[] = [];
  /** zurückgehaltene Alarme je Watchlist (Ruhezeit, Stundengrenze) */
  private held = new Map<string, number>();

  constructor(private config: () => ThrottleConfig, private sink: (n: Note) => void | Promise<void>, private clock: () => number = Date.now) {}

  get pending(): number { return [...this.held.values()].reduce((a, b) => a + b, 0); }

  /** Neue Alarme eines Laufs. Liefert die Zahl gesendeter Meldungen. */
  offer(wl: Pick<Watchlist, 'id' | 'name' | 'notify'>, alerts: AlertRow[]): number {
    const c = this.config();
    if (!c.enabled || !wl.notify) return 0;
    const due = alerts.filter((a) => priorityRank(a.priority) >= priorityRank(c.minPriority) && changeOf(a) !== 'ended');
    if (!due.length) return 0;
    const now = this.clock();
    if (inQuietHours(c.quiet, now)) {
      const critical = due.filter((a) => a.priority === 'critical');
      this.hold(wl.name, due.length - critical.length);
      return critical.length ? this.emit([{ title: `Watchlist „${wl.name}“ (kritisch)`, body: summaryBody(critical) }], c, wl.name, critical.length) : 0;
    }
    const notes: Note[] = due.length > c.digestAfter
      ? [{ title: `Watchlist „${wl.name}“: ${due.length} neue Treffer`, body: summaryBody(due) }]
      : due.map((a) => ({ title: `Watchlist „${wl.name}“`, body: a.title }));
    return this.emit(notes, c, wl.name, due.length);
  }

  /** Nachreichen nach Ruhezeit oder Stundengrenze; vom Dienst regelmäßig aufgerufen. */
  flush(): number {
    const c = this.config();
    if (!this.pending || !c.enabled || inQuietHours(c.quiet, this.clock())) return 0;
    this.prune();
    if (this.sent.length >= c.maxPerHour) return 0;
    const lists = [...this.held.keys()];
    const total = this.pending;
    this.held.clear();
    this.sent.push(this.clock());
    void this.sink({
      title: `Watchlists: ${total} zurückgehaltene Treffer`,
      body: `${lists.length === 1 ? `„${lists[0]}“` : `${lists.length} Watchlists (${lists.map((l) => `„${l}“`).join(', ')})`} – Einzelheiten in der Alarmliste.`,
    });
    return 1;
  }

  private emit(notes: Note[], c: ThrottleConfig, listName: string, alertCount: number): number {
    this.prune();
    const room = Math.max(0, c.maxPerHour - this.sent.length);
    if (notes.length > room) {
      // Was nicht mehr passt, wird zusammengefasst nachgereicht
      const keep = notes.slice(0, Math.max(0, room - 1));
      const dropped = alertCount - keep.length;
      if (room >= 1 && dropped > 0) keep.push({ title: `Watchlist „${listName}“: ${dropped} weitere Treffer`, body: 'Weitere Meldungen gesammelt, um eine Flut von Benachrichtigungen zu vermeiden.' });
      else if (dropped > 0) this.hold(listName, dropped);
      notes = keep;
    }
    for (const n of notes) { this.sent.push(this.clock()); void this.sink(n); }
    return notes.length;
  }
  private hold(listName: string, n: number) { if (n > 0) this.held.set(listName, (this.held.get(listName) ?? 0) + n); }
  private prune() { const limit = this.clock() - HOUR; this.sent = this.sent.filter((t) => t > limit); }
}

function summaryBody(alerts: AlertRow[]): string {
  const titles = alerts.slice(0, 3).map((a) => `• ${a.title}`);
  return alerts.length > 3 ? `${titles.join('\n')}\n… und ${alerts.length - 3} weitere` : titles.join('\n');
}
