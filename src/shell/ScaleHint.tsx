/**
 * Einmaliger Hinweis auf die Skalierung (Befund V-B1): Auf sehr großen Flächen ohne Windows-Skalierung (z. B. 3840×2160 bei 100 %)
 * ist die Schrift sehr klein, und die App vergrößert sich nicht von selbst. Erscheint, wenn das Fenster mindestens 3000 CSS-Pixel
 * breit ist, `devicePixelRatio` höchstens 1,25 beträgt und die App-Skalierung noch auf 100 % (oder darunter) steht.
 *
 * „Gesehen“ steht in `localStorage` (`gotham.hint.largeScreenScale`), nicht in den Einstellungen: Es gibt kein vorhandenes
 * Einstellungsmuster für „Hinweis gesehen“, und ein neuer Schlüssel in `src/core/settings.ts` gehört nicht zur Oberfläche.
 */
import { useEffect, useState } from 'react';
import { Maximize2, X } from 'lucide-react';
import { runCommand } from '@/core/actions';
import { useT } from '@/core/i18n';
import { useSetting, useSettings } from '@/core/settings';
import { Button, Icon, IconButton } from '@/ui';

/** Ab dieser Fensterbreite in CSS-Pixeln gilt die Fläche als sehr groß */
export const LARGE_SCREEN_MIN_WIDTH = 3000;
/** Bis zu diesem Verhältnis (Windows-Skalierung 125 %) gilt die Fläche als „nicht skaliert“ */
export const LARGE_SCREEN_MAX_DPR = 1.25;
const SEEN_KEY = 'gotham.hint.largeScreenScale';
/** Markierung der Skalierung in „Darstellung“, damit der Knopf dorthin springen kann */
export const SCALE_CONTROL_ATTR = 'data-scale-control';

export interface ScreenInfo { width: number; height: number; dpr: number; large: boolean }

const measure = (): ScreenInfo => {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  return { width, height, dpr, large: width >= LARGE_SCREEN_MIN_WIDTH && dpr <= LARGE_SCREEN_MAX_DPR };
};

/** Fenstergröße und Pixelverhältnis, folgt Größenänderungen und dem Wechsel auf einen anderen Monitor */
export function useScreenInfo(): ScreenInfo {
  const [info, setInfo] = useState(measure);
  useEffect(() => {
    let frame = 0;
    const update = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => setInfo((old) => { const next = measure(); return old.width === next.width && old.height === next.height && old.dpr === next.dpr ? old : next; })); };
    window.addEventListener('resize', update);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', update); };
  }, []);
  return info;
}

/** Windows-Skalierung in Prozent, z. B. 100 */
export const dprPercent = (dpr: number) => Math.round(dpr * 100);

const readSeen = (): boolean => { try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return false; } };
const writeSeen = () => { try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* Speicher nicht verfügbar: Hinweis gilt nur für diese Sitzung als gesehen */ } };

/** Öffnet Einstellungen → Darstellung und setzt den Fokus auf die Skalierung, sobald der Bereich geladen ist */
export function goToScale(): void {
  runCommand('settings.appearance');
  const until = Date.now() + 4000;
  const find = () => {
    const box = document.querySelector<HTMLElement>(`[${SCALE_CONTROL_ATTR}]`);
    if (box) {
      box.scrollIntoView({ block: 'center' });
      box.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
      return;
    }
    if (Date.now() < until) requestAnimationFrame(find);
  };
  requestAnimationFrame(find);
}

export function ScaleHint() {
  const t = useT();
  const loaded = useSettings((s) => s.loaded);
  const scale = useSetting('appearance.scale');
  const screen = useScreenInfo();
  const [seen, setSeen] = useState(readSeen);
  const show = loaded && !seen && screen.large && scale <= 1;

  const dismiss = () => { writeSeen(); setSeen(true); };
  if (!show) return null;
  return (
    <div
      className="sh-scalehint" role="status" data-hint="large-screen" aria-labelledby="sh-scalehint-title" aria-describedby="sh-scalehint-text"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); dismiss(); } }}
    >
      <Icon icon={Maximize2} />
      <div className="sh-scalehint-body">
        <strong id="sh-scalehint-title">{t('Große Auflösung erkannt', 'Large resolution detected')}</strong>
        <p id="sh-scalehint-text">
          {t('Unter Einstellungen → Darstellung → Skalierung kannst du alles größer stellen.', 'Under Settings → Appearance → Scaling you can make everything larger.')}
        </p>
        <p className="sh-scalehint-facts">
          {t(`Fenster ${screen.width} × ${screen.height} Pixel, Windows-Skalierung ${dprPercent(screen.dpr)} %, App-Skalierung ${Math.round(scale * 100)} %`,
            `Window ${screen.width} × ${screen.height} pixels, Windows scaling ${dprPercent(screen.dpr)} %, app scaling ${Math.round(scale * 100)} %`)}
        </p>
        <div className="sh-scalehint-actions">
          <Button size="sm" variant="primary" onClick={() => { dismiss(); goToScale(); }}>{t('Zur Skalierung', 'Go to scaling')}</Button>
          <Button size="sm" variant="ghost" onClick={dismiss}>{t('Nicht mehr zeigen', 'Don’t show again')}</Button>
        </div>
      </div>
      <IconButton icon={X} size="sm" label={t('Hinweis schließen (erscheint nicht wieder)', 'Close hint (won’t appear again)')} onClick={dismiss} />
    </div>
  );
}
