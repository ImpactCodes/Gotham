/** Startbildschirm (03.4): schwarz, Logo, Schriftzug, dünner Fortschritt und die tatsächlichen Schritte aus boot.ts. */
import { useEffect, useState } from 'react';
import { Check, CircleAlert, LoaderCircle, Minus, TriangleAlert } from 'lucide-react';
import { useT } from '@/core/i18n';
import { Button, cx, Icon } from '@/ui';
import { bootProgress, continueWithoutCore, retryBoot, useBoot, type BootStep } from './boot';
import { LOGO_URL } from './brand';

const MARK = { pending: Minus, running: LoaderCircle, done: Check, warn: TriangleAlert, failed: CircleAlert, skipped: Minus } as const;

/** Liste der Schritte mit Ergebnis und gemessener Dauer. Auch im Startprotokoll verwendet. */
export function BootSteps({ steps }: { steps: BootStep[] }) {
  const t = useT();
  return (
    <ol className="sh-boot-steps">
      {steps.map((s) => (
        <li key={s.id} className={`is-${s.status}`}>
          <Icon icon={MARK[s.status]} size="sm" className={s.status === 'running' ? 'ui-spin' : undefined} />
          <span className="sh-boot-label">{s.label}</span>
          <span className="sh-boot-detail">
            {s.status === 'failed' ? s.error : s.status === 'skipped' ? t('übersprungen, weil ein früherer Schritt fehlt', 'skipped because an earlier step is missing') : s.detail ? t.bi(s.detail) : ''}
          </span>
          <span className="sh-boot-ms">{s.ms != null && s.status !== 'skipped' ? `${s.ms} ms` : ''}</span>
        </li>
      ))}
    </ol>
  );
}

export function Splash() {
  const t = useT();
  const { steps, phase, splash } = useBoot();
  const [gone, setGone] = useState(false);

  // Der statische Vorab-Splash aus index.html wird abgelöst, sobald React gezeichnet hat
  useEffect(() => { document.getElementById('boot')?.remove(); }, []);
  useEffect(() => {
    if (splash) return setGone(false);
    const timer = setTimeout(() => setGone(true), 200);
    return () => clearTimeout(timer);
  }, [splash]);
  if (gone && !splash) return null;

  const failed = phase === 'failed';
  const coreDown = steps.find((s) => s.id === 'database')?.status === 'failed';
  const current = steps.find((s) => s.status === 'running') ?? steps.findLast((s) => s.status !== 'pending');
  return (
    <div className={cx('sh-splash', !splash && 'is-leaving')} role="status" aria-live="polite" aria-label={t('Palantir GOTHAM wird gestartet', 'Palantir GOTHAM is starting')}>
      <img className="sh-splash-logo" src={LOGO_URL} alt="" draggable={false} />
      <div className="sh-splash-body">
        <div className="sh-splash-word">Palantir <b>GOTHAM</b></div>
        <div className={cx('sh-splash-bar', failed && 'is-failed')} role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={Math.round(bootProgress(steps) * steps.length)} aria-valuetext={current?.label}>
          <i style={{ width: `${bootProgress(steps) * 100}%` }} />
        </div>
        <BootSteps steps={steps} />
        {failed && (
          <div className="sh-splash-fail" role="alert">
            <strong>{coreDown ? t('Der lokale Kern ist nicht erreichbar', 'The local core is not reachable') : t('Der Start ist unvollständig', 'Startup is incomplete')}</strong>
            <p>
              {coreDown
                ? t(
                  'Ohne ihn gibt es keine Datenbank: Einstellungen, Sitzung, Datenquellen und Suche fehlen, Änderungen werden nicht gespeichert. Die Oberfläche lässt sich trotzdem öffnen; sobald der Kern antwortet, wird der Start nachgeholt.',
                  'Without it there is no database: settings, session, data sources and search are missing and changes are not saved. The interface can still be opened; once the core responds, startup is completed.',
                )
                : t('Die markierten Schritte sind fehlgeschlagen. Alles andere ist bereit.', 'The marked steps failed. Everything else is ready.')}
            </p>
            <div className="sh-splash-actions">
              <Button variant="primary" onClick={() => void retryBoot()} data-autofocus="">{t('Erneut versuchen', 'Retry')}</Button>
              <Button onClick={continueWithoutCore}>{coreDown ? t('Ohne Kern fortfahren', 'Continue without core') : t('Trotzdem fortfahren', 'Continue anyway')}</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
