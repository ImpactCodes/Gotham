/**
 * Diagramme einer Wirtschaftsreihe (ECharts über `Chart` aus `@/ui`, Theme aus den Tokens).
 *
 * - Fehlende Werte (`missing`) stehen als Lücke in der Linie, es wird nie verbunden oder interpoliert.
 * - Prognosen des Anbieters (`projection`) erscheinen gestrichelt als eigene Reihe, nie als Ist-Wert.
 * - Werte nach „jetzt“ (Day-Ahead-Preise für morgen) trennt eine senkrechte Linie.
 */
import { useMemo } from 'react';
import { useT } from '@/core/i18n';
import { Chart, tokenColor, useThemeVersion, type ChartOption } from '@/ui';
import { periodLabel, type SeriesDef, type SeriesResult } from './logic';
import { axisText, periodStart, valueWithUnit } from './present';

type Pair = [number, number | null];

function pairs(result: SeriesResult): { actual: Pair[]; projection: Pair[] } {
  const actual: Pair[] = result.points.filter((p) => !p.projection).map((p) => [p.t, p.v]);
  const gapTimes = result.missing.map(periodStart).filter((t): t is number => t != null);
  for (const t of gapTimes) actual.push([t, null]);
  actual.sort((a, b) => a[0] - b[0]);
  const proj = result.points.filter((p) => p.projection);
  const lastActual = [...result.points].reverse().find((p) => !p.projection);
  const projection: Pair[] = proj.length ? [...(lastActual ? [[lastActual.t, lastActual.v] as Pair] : []), ...proj.map((p): Pair => [p.t, p.v])] : [];
  return { actual, projection };
}

export function SeriesChart({ def, result, height }: { def: SeriesDef; result: SeriesResult; height?: number }) {
  const t = useT();
  const theme = useThemeVersion();
  // „jetzt“ je Ergebnis festhalten, sonst baute jedes Neuzeichnen das Diagramm neu auf
  const now = useMemo(() => Date.now(), [result]);
  const option = useMemo((): ChartOption => {
    const { actual, projection } = pairs(result);
    const few = result.points.length <= 40;
    const color = tokenColor('--series-1');
    const future = result.points.some((p) => !p.projection && p.t > now);
    const label = (v: number | null) => valueWithUnit(v, def, result.unit);
    return {
      tooltip: {
        trigger: 'axis',
        formatter: (params: unknown) => {
          const list = (Array.isArray(params) ? params : [params]) as { seriesName: string; value: Pair }[];
          const first = list.find((p) => p.value);
          if (!first) return '';
          const head = periodLabel({ t: first.value[0] }, result.resolution);
          const rows = list.map((p) => `${p.seriesName}: ${p.value[1] == null ? t('kein Wert (Lücke)', 'no value (gap)') : label(p.value[1])}`);
          return [head, ...rows].join('\n');
        },
      },
      xAxis: { type: 'time' },
      yAxis: { type: 'value', scale: true, axisLabel: { formatter: (v: number) => axisText(v, def.decimals) } },
      dataZoom: [{ type: 'inside', filterMode: 'none', zoomOnMouseWheel: 'ctrl', moveOnMouseWheel: false, moveOnMouseMove: true }],
      series: [
        {
          type: 'line', name: t('Ist-Wert', 'Actual'), data: actual, connectNulls: false, showSymbol: few, symbolSize: 4,
          lineStyle: { color, width: 1.5 }, itemStyle: { color },
          areaStyle: { color: tokenColor('--series-1', 0.08) },
          ...(future ? {
            markLine: {
              silent: true, symbol: 'none', lineStyle: { color: tokenColor('--text-3'), type: 'dashed' },
              label: { formatter: t('jetzt', 'now'), color: tokenColor('--text-2') }, data: [{ xAxis: now }],
            },
          } : {}),
        },
        ...(projection.length ? [{
          type: 'line', name: t('Prognose des Anbieters', 'Provider projection'), data: projection, showSymbol: true, symbolSize: 4,
          lineStyle: { color: tokenColor('--series-3'), type: 'dashed', width: 1.5 }, itemStyle: { color: tokenColor('--series-3') },
        }] : []),
      ],
    };
    // theme: nach einem Theme-Wechsel Farben neu aus den Tokens lesen
  }, [def, result, now, t, theme]);
  const gaps = result.missing.length;
  const name = t.bi(def.name);
  return (
    <Chart
      option={option} height={height}
      label={t(
        `Verlauf ${name}, ${result.points.length} Werte${gaps ? `, ${gaps} Lücken ohne Wert` : ''}`,
        `History ${name}, ${result.points.length} values${gaps ? `, ${gaps} gaps without value` : ''}`,
      )}
    />
  );
}

/** Kleiner Verlauf für die Kacheln der Übersicht: ohne Achsen, Lücken bleiben Lücken */
export function Sparkline({ def, result }: { def: SeriesDef; result: SeriesResult }) {
  const t = useT();
  const theme = useThemeVersion();
  const option = useMemo((): ChartOption => {
    const { actual, projection } = pairs(result);
    const color = tokenColor('--series-1');
    return {
      grid: { left: 0, right: 0, top: 2, bottom: 2, containLabel: false },
      xAxis: { type: 'time', show: false },
      yAxis: { type: 'value', scale: true, show: false },
      animation: false,
      series: [
        { type: 'line', data: actual, connectNulls: false, showSymbol: false, lineStyle: { color, width: 1.2 }, areaStyle: { color: tokenColor('--series-1', 0.1) }, silent: true },
        ...(projection.length ? [{ type: 'line', data: projection, showSymbol: false, silent: true, lineStyle: { color: tokenColor('--series-3'), type: 'dashed', width: 1.2 } }] : []),
      ],
    };
  }, [result, theme]);
  return <Chart option={option} label={t(`Kurzverlauf ${t.bi(def.name)}`, `Sparkline ${t.bi(def.name)}`)} />;
}
