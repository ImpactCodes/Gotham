const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * Schlüssel einer Rasterzelle als Zahl. Zeichenketten-Schlüssel kosteten bei 4.000 neuen Knoten den größten Teil der Zeit
 * (neun Schlüssel je Prüfung, Millionen Prüfungen). Zwei Zellen mit gleichem Schlüssel (erst ab 2^20 Zellen Abstand) ändern
 * nichts am Ergebnis: Jeder Punkt einer Zelle wird ohnehin mit dem genauen Abstand geprüft.
 */
const cellKey = (cx: number, cy: number) => cx * 1_048_576 + cy;

/** Räumlicher Index belegter Positionen; findet freie Plätze mit Mindestabstand. */
export class Spots {
  private cells = new Map<number, number[]>();

  constructor(private minDist: number) {}

  add(x: number, y: number): void {
    const key = cellKey(Math.floor(x / this.minDist), Math.floor(y / this.minDist));
    const cell = this.cells.get(key);
    if (cell) cell.push(x, y);
    else this.cells.set(key, [x, y]);
  }

  isFree(x: number, y: number): boolean {
    const cx = Math.floor(x / this.minDist);
    const cy = Math.floor(y / this.minDist);
    const limit = this.minDist * this.minDist * 0.999; // exakt eingehaltener Abstand zählt als frei
    // Die eigene Zelle zuerst: Im dichten Bereich liegt der blockierende Punkt fast immer dort. Die Reihenfolge ändert nur die Dauer.
    if (this.occupied(cellKey(cx, cy), x, y, limit)) return false;
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        if ((i !== cx || j !== cy) && this.occupied(cellKey(i, j), x, y, limit)) return false;
      }
    }
    return true;
  }

  private occupied(key: number, x: number, y: number, limit: number): boolean {
    const cell = this.cells.get(key);
    if (!cell) return false;
    for (let k = 0; k < cell.length; k += 2) if ((cell[k] - x) ** 2 + (cell[k + 1] - y) ** 2 < limit) return true;
    return false;
  }

  /** Nächster freier Platz auf einer Spirale um (x, y); belegt ihn. */
  claim(x: number, y: number, angle = 0): { x: number; y: number } {
    let px = x;
    let py = y;
    for (let k = 1; !this.isFree(px, py); k++) {
      const r = this.minDist * 0.6 * Math.sqrt(k);
      px = x + Math.cos(angle + k * GOLDEN_ANGLE) * r;
      py = y + Math.sin(angle + k * GOLDEN_ANGLE) * r;
    }
    this.add(px, py);
    return { x: px, y: py };
  }
}
