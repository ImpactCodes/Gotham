/**
 * Zeitlimit für Abläufe, deren Abrufe im Kern weiterlaufen (der Kern bricht Anfragen nicht ab, und seine Zeitgrenze beginnt erst
 * nach dem Takt des Hosts). Das Signal bricht beim Abbruch des Aufrufers oder zum Zeitpunkt `at` ab; `expired()` unterscheidet
 * beides: Ein Abbruch des Aufrufers bleibt ein Abbruch, das Zeitlimit wird zum Ausfall „Zeitüberschreitung“.
 */
export interface Deadline {
  readonly signal: AbortSignal;
  readonly at: number;
  /** Zeitlimit erreicht, der Aufrufer hat nicht abgebrochen */
  expired(): boolean;
  /** verbleibende Zeit in ms (nie negativ) */
  left(): number;
  /** Zeitgeber und Abo aufräumen; nach dem Ende des Ablaufs aufrufen */
  done(): void;
}

export function deadline(at: number, parent?: AbortSignal): Deadline {
  const ctl = new AbortController();
  let fired = false;
  const fromParent = () => ctl.abort(parent?.reason);
  if (parent?.aborted) ctl.abort(parent.reason);
  else parent?.addEventListener('abort', fromParent, { once: true });
  const fire = () => { fired = true; ctl.abort(new DOMException('Zeitlimit erreicht', 'TimeoutError')); };
  const wait = at - Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (!ctl.signal.aborted) {
    if (wait > 0) timer = setTimeout(fire, wait);
    else fire();
  }
  return {
    signal: ctl.signal,
    at,
    expired: () => fired && !parent?.aborted,
    left: () => Math.max(0, at - Date.now()),
    done: () => { clearTimeout(timer); parent?.removeEventListener('abort', fromParent); },
  };
}
