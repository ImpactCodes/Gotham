/** Hinweis auf der Bildfläche eines Players: Symbol, kurzer Zustand, bei genug Platz Begründung und Schaltflächen. */
import type { ReactNode } from 'react';
import { cx, Icon, type IconType, type Tone } from '@/ui';

export interface MediaNoteProps {
  icon: IconType;
  /** Kurzer Zustand in Versalien, immer sichtbar */
  label: string;
  tone?: Tone;
  /** Begründung; erscheint erst, wenn die Fläche groß genug ist */
  detail?: ReactNode;
  actions?: ReactNode;
  spin?: boolean;
  /** corner: kleines Etikett oben links über dem laufenden Bild · center: füllt die Fläche */
  place?: 'center' | 'corner';
}

export function MediaNote({ icon, label, tone = 'neutral', detail, actions, spin, place = 'center' }: MediaNoteProps) {
  return (
    <div className={cx('md-note', `is-${place}`, `is-${tone}`)} role="status">
      <Icon icon={icon} size={place === 'corner' ? 'sm' : 'lg'} className={spin ? 'ui-spin' : undefined} />
      <strong className="md-note-label">{label}</strong>
      {place === 'center' && detail && <p className="md-note-detail">{detail}</p>}
      {place === 'center' && actions && <div className="md-note-actions">{actions}</div>}
    </div>
  );
}
