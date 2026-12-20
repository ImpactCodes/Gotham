/**
 * Kartensymbole. Jede Form wird einmal auf eine Zeichenfläche gezeichnet und als Abstandsfeld (SDF) an MapLibre übergeben:
 * So färbt, dreht und skaliert die Grafikkarte ein und dasselbe Bild für beliebig viele Objekte.
 * Alle Formen liegen in einem Feld von 24 × 24 Einheiten; bewegliche Objekte zeigen nach Norden (oben), damit `icon-rotate` dem Kurs folgt.
 */
import type { LayerIcon } from '@/core/types';

/** Zusätzliche Formen über die Ebenensymbole hinaus. Ein Objekt wählt sie mit `item.props.icon`. */
export type ExtraIcon =
  | 'star' | 'arrow' | 'note' | 'flag'
  | 'plane-prop' | 'plane-turboprop' | 'plane-narrow' | 'plane-wide' | 'plane-cargo' | 'helicopter' | 'glider';
export type IconName = LayerIcon | ExtraIcon;

interface Shape { fills?: string[]; strokes?: string[]; width?: number }

const circle = (cx: number, cy: number, r: number) => `M${+(cx - r).toFixed(2)} ${cy}a${r} ${r} 0 1 0 ${+(2 * r).toFixed(2)} 0a${r} ${r} 0 1 0 ${+(-2 * r).toFixed(2)} 0z`;
const poly = (pts: [number, number][]) => `M${pts.map(([x, y]) => `${+x.toFixed(2)} ${+y.toFixed(2)}`).join('L')}z`;
const mirror = (pts: [number, number][]): [number, number][] => pts.map(([x, y]) => [24 - x, y]);

function star(cx: number, cy: number, outer: number, inner: number): string {
  const pts: [number, number][] = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? inner : outer;
    const a = (Math.PI / 5) * i - Math.PI / 2;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return poly(pts);
}

function trefoil(): string[] {
  const at = (r: number, deg: number): [number, number] => [12 + r * Math.cos((deg * Math.PI) / 180), 12 + r * Math.sin((deg * Math.PI) / 180)];
  const blade = (mid: number) => {
    const [a, b] = [mid - 30, mid + 30];
    const [p1, p2, p3, p4] = [at(3.6, a), at(9.6, a), at(9.6, b), at(3.6, b)];
    return `M${p1[0].toFixed(2)} ${p1[1].toFixed(2)}L${p2[0].toFixed(2)} ${p2[1].toFixed(2)}A9.6 9.6 0 0 1 ${p3[0].toFixed(2)} ${p3[1].toFixed(2)}L${p4[0].toFixed(2)} ${p4[1].toFixed(2)}A3.6 3.6 0 0 0 ${p1[0].toFixed(2)} ${p1[1].toFixed(2)}z`;
  };
  return [blade(90), blade(210), blade(330), circle(12, 12, 1.9)];
}

interface Airframe {
  len: number; body: number; span: number; root: number; tip: number; sweep: number; wingAt: number;
  tail: number; tailChord: number; tailSweep: number; engines?: number[];
}
/** Draufsicht eines Flugzeugs, Nase oben */
function aircraft(a: Airframe): string[] {
  const y0 = 12 - a.len / 2, y1 = 12 + a.len / 2, h = a.body / 2;
  const nose = Math.min(3.2, a.len / 4);
  const r = (v: number) => +v.toFixed(2);
  const [xa, xb, n1, n2, n3] = [r(12 + h), r(12 - h), r(y0 + nose * 0.35), r(y0 + nose * 0.7), r(y0 + nose)];
  const fuselage = `M12 ${y0}C${xa} ${n1} ${xa} ${n2} ${xa} ${n3}L${xa} ${y1 - 3}L12.45 ${y1}L11.55 ${y1}L${xb} ${y1 - 3}L${xb} ${n3}C${xb} ${n2} ${xb} ${n1} 12 ${y0}z`;
  const yw = y0 + a.wingAt, xr = 12 + h - 0.4, xt = 12 + a.span / 2;
  const wing: [number, number][] = [[xr, yw], [xt, yw + a.sweep], [xt, yw + a.sweep + a.tip], [xr, yw + a.root]];
  const yt = y1 - a.tailChord - 0.6, xs = 12 + a.tail / 2;
  const tail: [number, number][] = [[12, yt], [xs, yt + a.tailSweep], [xs, yt + a.tailSweep + a.tailChord * 0.55], [12, yt + a.tailChord]];
  const out = [fuselage, poly(wing), poly(mirror(wing)), poly(tail), poly(mirror(tail))];
  for (const e of a.engines ?? []) {
    const lead = yw + (a.sweep * (e - (h - 0.4))) / (a.span / 2 - (h - 0.4));
    for (const x of [12 + e, 12 - e]) out.push(`M${r(x - 0.75)} ${r(lead - 1.7)}h1.5v3.2h-1.5z`);
  }
  return out;
}

const NARROW: Airframe = { len: 19, body: 2.5, span: 18, root: 4.6, tip: 1.5, sweep: 4.2, wingAt: 6.2, tail: 7.4, tailChord: 2.6, tailSweep: 1.5, engines: [3.6] };

/**
 * Kampfjet in Draufsicht, Nase oben: spitze Nase, Flügelwurzelvorderkante weit vorn, stark gepfeilte Flügel mit der
 * Spitze hinten, eigenes Höhenleitwerk, Schubdüse. Ein geschlossener Umriss (rechte Hälfte gespiegelt).
 */
function fighter(): string {
  const right: [number, number][] = [
    [12, 1.6], [12.55, 3.6], [13, 6.2], [13.2, 8.6], [14.4, 10.6], [21.6, 15.4], [21.6, 16.9], [13.9, 16.6], [13.9, 17.4],
    [17.4, 20.3], [17.4, 21.5], [13.4, 21], [13, 22.4], [12, 22.4],
  ];
  return poly([...right, ...mirror(right.slice(1, -1)).reverse()]);
}

/** Quadrokopter in Draufsicht mit Bugmarke oben, damit die Drehung nach Kurs erkennbar bleibt */
const ROTORS: [number, number][] = [[6.2, 6.2], [17.8, 6.2], [6.2, 17.8], [17.8, 17.8]];

export const ICONS: Record<IconName, Shape> = {
  dot: { fills: [circle(12, 12, 6)] },
  square: { fills: ['M6.5 6.5h11v11h-11z'] },
  diamond: { fills: ['M12 4 20 12 12 20 4 12z'] },
  triangle: { fills: ['M12 4.5 20.2 18.5H3.8z'] },
  ring: { strokes: [circle(12, 12, 6)], width: 2.8 },
  cross: { strokes: ['M6.5 6.5l11 11M17.5 6.5l-11 11'], width: 3.2 },
  pin: { fills: [`M12 2.5c-3.9 0-7 3.1-7 7 0 5 7 12 7 12s7-7 7-12c0-3.9-3.1-7-7-7z${circle(12, 9.5, 2.6)}`] },
  star: { fills: [star(12, 12.6, 9.6, 4.1)] },
  arrow: { fills: ['M12 3 18.5 20.5 12 16.8 5.5 20.5z'] },
  note: { fills: ['M4.5 4.5h15v10.5l-4.5 4.5H4.5zM7.5 8.2h9v1.6h-9zM7.5 11.6h6v1.6h-6z'] },
  flag: { fills: ['M5 3h1.8v18.5H5z', 'M7.5 4h11.5l-3 4.2 3 4.3H7.5z'] },
  megaphone: { fills: ['M3.5 9.5v5h3.2l7.3 4.5V5L6.7 9.5z', 'M6.3 15.2l1.3 4.8h2.5l-1.3-4.8z'], strokes: ['M17 8.8a4.6 4.6 0 0 1 0 6.4M19.4 6.4a8 8 0 0 1 0 11.2'], width: 1.9 },
  flame: { fills: ['M12.4 2.2c.5 3.4 5.3 5.8 5.3 11 0 3.9-2.6 6.6-5.7 6.6S6.3 17.1 6.3 13.2c0-2.2 1-3.9 2.2-5.1.2 1.6.9 2.7 1.9 3.1-.5-3.3.3-6.7 2-9z'] },
  wave: { strokes: ['M2.5 9.6c2.1-2.6 4.2-2.6 6.3 0s4.2 2.6 6.3 0 4.2-2.6 6.4 0M2.5 15.8c2.1-2.6 4.2-2.6 6.3 0s4.2 2.6 6.3 0 4.2-2.6 6.4 0'], width: 2.6 },
  wind: { strokes: ['M12.8 19.6A2 2 0 1 0 14 16H2', 'M17.5 8a2.5 2.5 0 1 1 2 4H2', 'M9.8 4.4A2 2 0 1 1 11 8H2'], width: 2.2 },
  bolt: { fills: ['M13.8 2 4.8 13.6h5.6L9.2 22 19.2 10h-5.9z'] },
  shield: { fills: ['M12 2.2 19.8 5.3v6.2c0 4.8-3.2 8.6-7.8 10.3-4.6-1.7-7.8-5.5-7.8-10.3V5.3z'] },
  camera: { fills: ['M3.6 6.8h10.8a1.6 1.6 0 0 1 1.6 1.6v1.9l5-2.8v9l-5-2.8v1.9a1.6 1.6 0 0 1-1.6 1.6H3.6A1.6 1.6 0 0 1 2 15.6V8.4a1.6 1.6 0 0 1 1.6-1.6z'] },
  plane: { fills: aircraft(NARROW) },
  'plane-narrow': { fills: aircraft(NARROW) },
  'plane-wide': { fills: aircraft({ len: 21, body: 3.3, span: 21, root: 5.6, tip: 1.6, sweep: 5.4, wingAt: 6.4, tail: 8.6, tailChord: 3, tailSweep: 1.8, engines: [3.5, 6.6] }) },
  'plane-cargo': { fills: aircraft({ len: 20, body: 4.2, span: 20, root: 5, tip: 2.2, sweep: 2.6, wingAt: 6, tail: 9.4, tailChord: 3.2, tailSweep: 1, engines: [4.4] }) },
  'plane-turboprop': { fills: aircraft({ len: 17, body: 2.3, span: 19, root: 3, tip: 1.7, sweep: 0.5, wingAt: 5.8, tail: 7, tailChord: 2.2, tailSweep: 0.5, engines: [3.9] }) },
  'plane-prop': { fills: aircraft({ len: 13, body: 2.1, span: 16, root: 3, tip: 2.4, sweep: 0, wingAt: 3, tail: 5.6, tailChord: 2, tailSweep: 0.2 }) },
  glider: { fills: aircraft({ len: 13, body: 1.5, span: 22, root: 1.9, tip: 0.9, sweep: 0.3, wingAt: 4, tail: 4.6, tailChord: 1.4, tailSweep: 0.2 }) },
  helicopter: { fills: ['M12 5.5c1.9 0 3.2 1.6 3.2 4.2 0 2.2-.9 3.8-2.3 4.3l-.4 6h1.8v1.5H9.7V20h1.8l-.4-6c-1.4-.5-2.3-2.1-2.3-4.3 0-2.6 1.3-4.2 3.2-4.2z'], strokes: ['M4 2.7 20 16.3M20 2.7 4 16.3'], width: 1.5 },
  /** Militärluftfahrt (AIR2) */
  jet: { fills: [fighter()] },
  /** Unbemannte Luftfahrzeuge (AIR2) */
  drone: {
    fills: [circle(12, 12, 2.7), poly([[12, 2.4], [13.5, 6.3], [10.5, 6.3]])],
    strokes: [...ROTORS.map(([x, y]) => circle(x, y, 3.3)), ...ROTORS.map(([x, y]) => `M12 12L${x} ${y}`)],
    width: 1.7,
  },
  /** Militärflugplatz: Ring mit Stern (AIR2) */
  airbase: { fills: [star(12, 12.5, 6.1, 2.5)], strokes: [circle(12, 12, 9.4)], width: 2.2 },
  /** Sendemast mit Funkwellen (Weltradio); steht immer aufrecht, Sender haben keinen Kurs */
  radio: {
    fills: [circle(12, 6, 1.8)],
    strokes: [
      'M12 7.6L7.6 21.5M12 7.6L16.4 21.5', 'M10.59 12L14.67 16M13.41 12L9.33 16M9.33 16H14.67M8.39 19H15.61',
      'M15.06 3.43A4 4 0 0 1 15.06 8.57M8.94 3.43A4 4 0 0 0 8.94 8.57', 'M17.36 1.5A7 7 0 0 1 17.36 10.5M6.64 1.5A7 7 0 0 0 6.64 10.5',
    ],
    width: 1.8,
  },
  ship: { fills: ['M12 2c2.8 2.6 4.3 5.9 4.3 9.6v8.7L12 22l-4.3-1.7v-8.7C7.7 7.9 9.2 4.6 12 2z'] },
  anchor: { strokes: ['M12 22V8', 'M5 12H2a10 10 0 0 0 20 0h-3', circle(12, 5, 3)], width: 2.2 },
  building: { fills: ['M4.5 21.5V3.5h9.5v18zM7 6.5h1.8v1.8H7zM10.2 6.5H12v1.8h-1.8zM7 10h1.8v1.8H7zM10.2 10H12v1.8h-1.8zM7 13.5h1.8v1.8H7zM10.2 13.5H12v1.8h-1.8z', 'M15 21.5V9.5h4.5v12z'] },
  warning: { fills: ['M12 2.8 22 20.5H2zM11 9.3h2v5.9h-2zM11 16.7h2v2h-2z'] },
  radiation: { fills: trefoil() },
  volcano: { fills: ['M2.5 21 9.3 9.5h1.3l1.4 2.2 1.4-2.2h1.3L21.5 21z', circle(12, 5.6, 1.5), circle(15.2, 3.4, 1.1), circle(8.9, 3.6, 1)] },
  quake: { strokes: ['M2 12.5h3.8l2.2-6.5 3.7 13 3.1-10 1.7 3.5H22'], width: 2.3 },
  train: { fills: ['M7.2 3h9.6A2.7 2.7 0 0 1 19.5 5.7v9.1a2.7 2.7 0 0 1-2.7 2.7H7.2a2.7 2.7 0 0 1-2.7-2.7V5.7A2.7 2.7 0 0 1 7.2 3zM7 6.2v4.6h10V6.2z' + circle(8.6, 14.1, 1.15) + circle(15.4, 14.1, 1.15)], strokes: ['M8.2 17.8 6.2 21.3M15.8 17.8l2 3.5'], width: 1.9 },
  road: { fills: ['M8.8 3h6.4L20.5 21h-17zM11.4 5h1.2v3.2h-1.2zM11.3 10.5h1.4v3.7h-1.4zM11.2 16.5h1.6v3.3h-1.6z'] },
  people: { fills: [circle(9, 7.8, 3.1), 'M3 20c0-3.6 2.7-6 6-6s6 2.4 6 6z', circle(16.9, 8.9, 2.5), 'M15.1 14.3c.6-.2 1.2-.3 1.8-.3 2.6 0 4.6 2 4.6 5v1h-4.9c0-2.2-.5-4.1-1.5-5.7z'] },
  document: { fills: ['M5.5 2.5h8.3l4.7 4.7V21.5h-13zM8 10.7h8v1.6H8zM8 14h8v1.6H8zM8 17.3h5v1.6H8z'] },
};

export const ICON_NAMES = Object.keys(ICONS) as IconName[];
export const isIconName = (v: unknown): v is IconName => typeof v === 'string' && Object.hasOwn(ICONS, v);
/** Kennung des Bildes in MapLibre */
export const iconId = (name: IconName) => `gi-${name}`;

/** Symbol für eine Flugzeugklasse (Anforderung 14). Unbekanntes ergibt die allgemeine Silhouette. */
export function aircraftIcon(kind: string | undefined | null): IconName {
  switch ((kind ?? '').toLowerCase()) {
    case 'prop': case 'piston': case 'ga': return 'plane-prop';
    case 'turboprop': return 'plane-turboprop';
    case 'narrow': case 'narrowbody': case 'jet': return 'plane-narrow';
    case 'wide': case 'widebody': case 'heavy': return 'plane-wide';
    case 'cargo': case 'freighter': return 'plane-cargo';
    case 'helicopter': case 'rotorcraft': case 'heli': return 'helicopter';
    case 'glider': case 'sailplane': return 'glider';
    case 'military': case 'fighter': return 'jet';
    case 'drone': case 'uav': case 'unmanned': return 'drone';
    default: return 'plane';
  }
}

/* ── Abstandsfeld ─────────────────────────────────────────────────────── */
const INF = 1e20;

/** Eindimensionale quadrierte Abstandstransformation nach Felzenszwalb und Huttenlocher */
function edt1d(grid: Float64Array, offset: number, stride: number, length: number, f: Float64Array, v: Uint16Array, z: Float64Array) {
  v[0] = 0; z[0] = -INF; z[1] = INF; f[0] = grid[offset];
  for (let q = 1, k = 0, s = 0; q < length; q++) {
    f[q] = grid[offset + q * stride];
    const q2 = q * q;
    do { const r = v[k]; s = (f[q] - f[r] + q2 - r * r) / (q - r) / 2; } while (s <= z[k] && --k > -1);
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  for (let q = 0, k = 0; q < length; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    grid[offset + q * stride] = f[r] + (q - r) * (q - r);
  }
}
function edt(grid: Float64Array, width: number, height: number) {
  const size = Math.max(width, height);
  const f = new Float64Array(size), z = new Float64Array(size + 1), v = new Uint16Array(size);
  for (let x = 0; x < width; x++) edt1d(grid, x, width, height, f, v, z);
  for (let y = 0; y < height; y++) edt1d(grid, y * width, 1, width, f, v, z);
}

/**
 * Deckkraftmaske (0 bis 255) → Abstandsfeld in der Kodierung, die MapLibre für `sdf: true` erwartet:
 * Kante bei 191 (0,75), innen heller, außen dunkler; `radius` Pixel entsprechen dem vollen Wertebereich nach außen.
 */
export function alphaToSdf(alpha: ArrayLike<number>, width: number, height: number, radius = 8, cutoff = 0.25): Uint8ClampedArray {
  const n = width * height;
  const outer = new Float64Array(n), inner = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = alpha[i] / 255;
    if (a >= 1) { outer[i] = 0; inner[i] = INF; }
    else if (a <= 0) { outer[i] = INF; inner[i] = 0; }
    else { const d = 0.5 - a; outer[i] = d > 0 ? d * d : 0; inner[i] = d < 0 ? d * d : 0; }
  }
  edt(outer, width, height);
  edt(inner, width, height);
  const out = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(255 - 255 * ((Math.sqrt(outer[i]) - Math.sqrt(inner[i])) / radius + cutoff));
  return out;
}

/* ── Zeichnen ─────────────────────────────────────────────────────────── */
export const ICON_PIXEL_RATIO = 2;
const BOX = 24;
const PAD = 4;                                   // Rand in Einheiten, damit das Abstandsfeld Platz für die Kontur hat
const SIZE = (BOX + 2 * PAD) * ICON_PIXEL_RATIO; // 64 px

export interface IconImage { width: number; height: number; data: Uint8ClampedArray }

/** Zeichnet eine Form und liefert das Bild für `map.addImage(id, image, { sdf: true, pixelRatio: ICON_PIXEL_RATIO })`. Nur im Browser. */
export function renderIcon(name: IconName): IconImage {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D-Zeichenfläche nicht verfügbar');
  const shape = ICONS[name];
  ctx.setTransform(ICON_PIXEL_RATIO, 0, 0, ICON_PIXEL_RATIO, PAD * ICON_PIXEL_RATIO, PAD * ICON_PIXEL_RATIO);
  ctx.fillStyle = ctx.strokeStyle = '#000';
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = shape.width ?? 2;
  for (const d of shape.fills ?? []) ctx.fill(new Path2D(d), 'evenodd');
  for (const d of shape.strokes ?? []) ctx.stroke(new Path2D(d));
  const rgba = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const alpha = new Uint8Array(SIZE * SIZE);
  for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];
  const sdf = alphaToSdf(alpha, SIZE, SIZE);
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let i = 0; i < sdf.length; i++) data[i * 4 + 3] = sdf[i];
  return { width: SIZE, height: SIZE, data };
}

const rendered = new Map<IconName, IconImage>();
/** Wie `renderIcon`, aber je Form nur einmal gezeichnet */
export function iconImage(name: IconName): IconImage {
  let img = rendered.get(name);
  if (!img) rendered.set(name, (img = renderIcon(name)));
  return img;
}
