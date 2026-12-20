/** FNV-1a: gleiche Kennung, gleicher Wert, unabhängig von der Reihenfolge der Daten. */
export function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Mulberry32 */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Startposition eines Knotens auf einer Scheibe um (0, 0). */
export function seedPoint(id: string, radius: number): { x: number; y: number } {
  const rnd = seededRandom(hash(id));
  const angle = rnd() * Math.PI * 2;
  const r = radius * Math.sqrt(rnd());
  return { x: Math.cos(angle) * r, y: Math.sin(angle) * r };
}
