import { lazy, Suspense, type ReactNode } from 'react';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { useT } from '@/core/i18n';
import { EmptyState, ErrorState, LoadingState } from './data';

const Core = lazy(() => import('./chart-core'));

export type ChartOption = EChartsCoreOption;
export interface ChartProps {
  /** ECharts-Option. Farben, Schriften und Achsen kommen aus dem Theme. Mit useMemo stabil halten. */
  option: ChartOption;
  /** Pflicht: beschreibt den Inhalt für Screenreader */
  label: string;
  /** Höhe in px bei Skalierung 1; ohne: füllt den Elternbereich */
  height?: number;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  empty?: boolean;
  emptyText?: string;
  /** Quelle und Zeit, in der Regel <SourceStamp/> */
  footer?: ReactNode;
  onPick?: (p: { seriesName?: string; name: string; dataIndex: number; value: unknown }) => void;
  /** Zugriff auf die Instanz, etwa für getDataURL beim Export */
  onReady?: (chart: ECharts) => void;
}

/** ECharts wird erst mit dem ersten Diagramm geladen. Enthalten: Linie, Balken, Punkte, Kreis, Heatmap, Kerzen. */
export function Chart({ option, label, height, loading, error, onRetry, empty, emptyText, footer, onPick, onReady }: ChartProps) {
  const t = useT();
  return (
    <figure className="ui-chart">
      <div className="ui-chart-area" style={height ? { height: `calc(${height} * var(--u))` } : undefined}>
        {error ? <ErrorState detail={error} onRetry={onRetry} />
          : loading ? <LoadingState />
          : empty ? <EmptyState title={emptyText ?? t('Keine Werte im Zeitraum', 'No values in this period')} />
          : <Suspense fallback={<LoadingState />}><Core option={option} label={label} onPick={onPick} onReady={onReady} /></Suspense>}
      </div>
      {footer && <figcaption>{footer}</figcaption>}
    </figure>
  );
}
