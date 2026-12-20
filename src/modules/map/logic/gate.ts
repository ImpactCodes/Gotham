/**
 * Ruheschaltung für eine MapLibre-Karte: hält das Zeichnen an, ohne die Karte abzubauen (`engine.suspend()`).
 *
 * MapLibre zeichnet über genau drei Einstiege, alle öffentlich und alle über das Kartenobjekt aufgerufen:
 *   triggerRepaint()  fordert das nächste Bild an (nach jeder Änderung an Stil, Quelle, Kachel oder Kamera)
 *   redraw()          zeichnet sofort
 *   resize()          passt die Zeichenfläche an; der ResizeObserver der Karte ruft danach redraw()
 * Solange die Schaltung geschlossen ist, liegen an der Karte eigene Fassungen dieser drei Methoden, die nur vermerken,
 * dass etwas angefordert wurde. Ohne Zeichendurchlauf lädt MapLibre auch keine Kacheln nach. Beim Öffnen verschwinden die
 * Fassungen wieder; was nachzuholen ist, meldet `open()`.
 */
export interface Gateable {
  triggerRepaint(): unknown;
  redraw(): unknown;
  resize(...args: never[]): unknown;
}

export interface RenderGate {
  readonly closed: boolean;
  /** Zeichnet ein letztes Bild (damit keine Bildanforderung offen bleibt) und hält danach alles an. */
  close(): void;
  /** Gibt das Zeichnen frei. `repaint`: es wurde ein Bild angefordert · `resize`: die Größe sollte angepasst werden */
  open(): { repaint: boolean; resize: boolean };
}

const METHODS = ['triggerRepaint', 'redraw', 'resize'] as const;
type Method = (typeof METHODS)[number];

export function createRenderGate(map: Gateable): RenderGate {
  const target = map as unknown as Record<Method, (...args: unknown[]) => unknown>;
  let closed = false;
  let missed = { repaint: false, resize: false };
  /** Methoden, die schon vor dem Schließen am Objekt selbst hingen (sonst liegen sie auf dem Prototyp) */
  let own: Partial<Record<Method, (...args: unknown[]) => unknown>> = {};

  return {
    get closed() { return closed; },
    close() {
      if (closed) return;
      closed = true;
      missed = { repaint: false, resize: false };
      own = {};
      for (const m of METHODS) if (Object.prototype.hasOwnProperty.call(target, m)) own[m] = target[m];
      const redraw = target.redraw;
      target.triggerRepaint = () => { missed.repaint = true; };
      target.redraw = () => { missed.repaint = true; return map; };
      target.resize = () => { missed.resize = true; return map; };
      // Eine schon angeforderte Bildausgabe abschließen: redraw() verwirft sie und zeichnet einmal sofort
      try { redraw.call(map); } catch (e) { console.error('Karte: letztes Bild vor dem Ruhen nicht gezeichnet', e); }
      missed.repaint = false;
    },
    open() {
      if (!closed) return { repaint: false, resize: false };
      closed = false;
      for (const m of METHODS) {
        if (own[m]) target[m] = own[m]!;
        else delete (target as Partial<typeof target>)[m];
      }
      own = {};
      return missed;
    },
  };
}
