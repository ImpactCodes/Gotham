import { ICONS, type IconName } from './logic';

/** Kartensymbol als SVG, aus denselben Formen, die die Karte zeichnet (Ebenenmenü, Legende, Objektfenster). */
export function Glyph({ name, color, className }: { name?: string | null; color?: string; className?: string }) {
  const shape = ICONS[(name && Object.hasOwn(ICONS, name) ? name : 'dot') as IconName];
  return (
    <svg viewBox="0 0 24 24" className={className ? `mp-glyph ${className}` : 'mp-glyph'} style={color ? { color } : undefined} aria-hidden focusable="false">
      {shape.fills?.map((d, i) => <path key={`f${i}`} d={d} fill="currentColor" fillRule="evenodd" />)}
      {shape.strokes?.map((d, i) => <path key={`s${i}`} d={d} fill="none" stroke="currentColor" strokeWidth={shape.width ?? 2} strokeLinecap="round" strokeLinejoin="round" />)}
    </svg>
  );
}
