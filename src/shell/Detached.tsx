/** Inhalt eines abgelösten Fensters (`?window=panel:live-tv`, `view:map`, `ops:germany`): ein Bereich ohne Navigation und Tabs. */
import { useEffect } from 'react';
import { PanelsTopLeft } from 'lucide-react';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { Button, EmptyState, ErrorState, LoadingState } from '@/ui';
import { AreaFrame } from './Area';
import { retryBoot, useBoot } from './boot';
import { APP_NAME } from './brand';
import { closeThisWindow, TICKERS } from './layout';
import { TickerRow } from './Tickers';
import { Windows } from './Windows';
import { ViewHost } from './Workspace';

/** Zerlegt `art:kennung`. Unbekannte Arten (z. B. `ops`) gelten als Ansicht mit dieser Kennung. */
export function parseTarget(target: string): { kind: 'panel' | 'view'; id: string } {
  const at = target.indexOf(':');
  const kind = at < 0 ? target : target.slice(0, at);
  const id = at < 0 ? '' : target.slice(at + 1);
  if (kind === 'panel') return { kind, id };
  if (kind === 'view') return { kind, id };
  return { kind: 'view', id: kind };
}

/** Braucht dieses Fenster die Ebenenlaufzeit? Nur, wenn eine Karte darin vorkommen kann. */
export function targetNeedsLayers(target: string): boolean {
  const { kind } = parseTarget(target);
  return kind === 'view';
}

function Content({ target }: { target: string }) {
  const t = useT();
  const { kind, id } = parseTarget(target);
  const panel = kind === 'panel' ? registry.panels.get(id) : undefined;
  const view = kind === 'view' ? registry.views.get(id) : undefined;
  const title = panel ? t.bi(panel) : view ? t.bi(view) : null;

  useEffect(() => { document.title = title ? `${title} – ${APP_NAME}` : APP_NAME; }, [title]);

  if (panel) {
    if (TICKERS.some((x) => x.id === panel.id)) return <TickerRow def={panel} detached />;
    return (
      <AreaFrame id={panel.id} title={t.bi(panel)} icon={panel.icon} HeaderExtra={panel.headerExtra} detached>
        <panel.Component detached />
      </AreaFrame>
    );
  }
  if (view) return <ViewHost viewId={view.id} detached />;
  return (
    <EmptyState
      icon={PanelsTopLeft}
      title={t('Dieses Fenster hat kein Ziel', 'This window has no target')}
      detail={t(`„${target}“ ist in diesem Build weder als Panel noch als Ansicht registriert.`, `“${target}” is registered neither as panel nor as view in this build.`)}
      actions={<Button onClick={closeThisWindow}>{t('Fenster schließen', 'Close window')}</Button>}
    />
  );
}

export function Detached({ target }: { target: string }) {
  const t = useT();
  const phase = useBoot((s) => s.phase);
  const entered = useBoot((s) => s.entered);
  const failed = useBoot((s) => s.steps.find((x) => x.status === 'failed'));

  useEffect(() => { document.getElementById('boot')?.remove(); }, []);

  return (
    <div className="sh-detached">
      <div className="sh-detached-body">
        {entered ? <Content target={target} />
          : phase === 'failed' ? (
            <ErrorState
              title={t('Start unvollständig', 'Startup incomplete')}
              detail={failed ? `${failed.label}: ${failed.error}` : undefined}
              onRetry={() => void retryBoot()}
            />
          ) : <LoadingState />}
        <Windows />
      </div>
    </div>
  );
}
