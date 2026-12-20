import { Component, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { tr } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { ErrorState, LoadingState } from '@/ui';

interface Props {
  /** Bezeichnung des Bereichs für Meldung und Protokoll */
  name: string;
  /** einzeilige Meldung für schmale Flächen (Ticker, Kopfzeilen) */
  compact?: boolean;
  /** Ohne Meldung: Der Teil fehlt dann einfach (Zusätze in Kopfzeilen). */
  silent?: boolean;
  children: ReactNode;
}

/**
 * Fehlergrenze je Ansicht, Panel und Fenster: Stürzt ein Modul ab oder lässt es sich nicht laden, bleibt der Rest der
 * Anwendung bedienbar. „Erneut versuchen“ baut nur diesen Bereich neu auf.
 */
export class Boundary extends Component<Props, { error: Error | null; round: number }> {
  state = { error: null as Error | null, round: 0 };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`Bereich „${this.props.name}“ abgestürzt`, error, info.componentStack);
    void rpc('system.log', { level: 'error', scope: 'ui', message: `${this.props.name}: ${error.message}`.slice(0, 2000) }).catch(() => {});
  }

  render() {
    const { error, round } = this.state;
    const { name, compact, silent, children } = this.props;
    if (error) {
      if (silent) return null;
      return (
        <ErrorState
          compact={compact}
          title={tr(`${name} ist abgestürzt`, `${name} crashed`)}
          detail={error.message || tr('Unbekannter Fehler', 'Unknown error')}
          onRetry={() => this.setState({ error: null, round: round + 1 })}
        />
      );
    }
    return <Suspense key={round} fallback={silent ? null : <LoadingState compact={compact} />}>{children}</Suspense>;
  }
}
