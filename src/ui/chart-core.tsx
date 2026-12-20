import { useEffect, useRef } from 'react';
import { init, use, type ECharts, type EChartsCoreOption } from 'echarts/core';
import { BarChart, CandlestickChart, HeatmapChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import { AriaComponent, DataZoomComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent, TooltipComponent, VisualMapComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useEvent } from './lib';
import { tokenColor as c, tokenPx, useThemeVersion } from './theme';
import type { ChartProps } from './chart';

use([
  LineChart, BarChart, ScatterChart, PieChart, HeatmapChart, CandlestickChart,
  GridComponent, TooltipComponent, LegendComponent, DataZoomComponent, VisualMapComponent, MarkLineComponent, MarkAreaComponent, MarkPointComponent, AriaComponent, CanvasRenderer,
]);

/** ECharts-Theme aus den Design-Tokens. */
function chartTheme() {
  const css = getComputedStyle(document.documentElement);
  const mono = css.getPropertyValue('--font-mono').trim();
  const small = tokenPx('--fs-xs');
  const axis = {
    axisLine: { show: true, lineStyle: { color: c('--line-strong') } },
    axisTick: { show: false },
    axisLabel: { color: c('--text-2'), fontFamily: mono, fontSize: small },
    splitLine: { show: true, lineStyle: { color: c('--line-soft') } },
    splitArea: { show: false },
    nameTextStyle: { color: c('--text-2'), fontFamily: mono, fontSize: small },
  };
  return {
    color: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => c(`--series-${n}`)),
    backgroundColor: 'transparent',
    textStyle: { fontFamily: css.getPropertyValue('--font-ui').trim(), fontSize: tokenPx('--fs-sm'), color: c('--text-2') },
    categoryAxis: { ...axis, splitLine: { show: false } }, valueAxis: axis, logAxis: axis, timeAxis: { ...axis, splitLine: { show: false } },
    legend: { textStyle: { color: c('--text-2'), fontFamily: mono, fontSize: small }, inactiveColor: c('--line-strong'), itemWidth: 10, itemHeight: 8, icon: 'rect' },
    tooltip: {
      backgroundColor: c('--raised'), borderColor: c('--line-strong'), borderWidth: 1, borderRadius: 3, padding: [6, 8], shadowBlur: 0,
      textStyle: { color: c('--text'), fontFamily: mono, fontSize: small },
      axisPointer: { lineStyle: { color: c('--text-3') }, crossStyle: { color: c('--text-3') }, label: { backgroundColor: c('--raised'), color: c('--text') } },
    },
    dataZoom: {
      borderColor: c('--line'), backgroundColor: c('--sunken'), fillerColor: c('--accent', 0.14), handleStyle: { color: c('--raised'), borderColor: c('--accent') },
      moveHandleStyle: { color: c('--line-strong') }, dataBackground: { lineStyle: { color: c('--line-strong') }, areaStyle: { color: c('--line') } }, textStyle: { color: c('--text-2') },
    },
    visualMap: { textStyle: { color: c('--text-2') }, inRange: { color: [0, 1, 2, 3, 4, 5].map((n) => c(`--heat-${n}`)) } },
    line: { symbol: 'none', lineStyle: { width: 1.5 }, smooth: false },
    bar: { itemStyle: { borderRadius: 1 } },
    candlestick: { itemStyle: { color: c('--pos'), color0: c('--neg'), borderColor: c('--pos'), borderColor0: c('--neg') } },
    markLine: { label: { color: c('--text-2') }, lineStyle: { color: c('--text-3') } },
  };
}

/**
 * Tooltips zeichnet ECharts hier immer auf die Leinwand (richText). Der HTML-Modus würde Texte aus
 * fremden Quellen als HTML einsetzen.
 */
const safe = (option: EChartsCoreOption): EChartsCoreOption => {
  const tip = option.tooltip as object | object[] | undefined;
  const fix = (x: object) => ({ ...x, renderMode: 'richText', confine: true });
  return {
    animationDuration: 200, grid: { left: 8, right: 10, top: 12, bottom: 6, containLabel: true }, ...option,
    ...(tip ? { tooltip: Array.isArray(tip) ? tip.map(fix) : fix(tip) } : {}),
  };
};

export default function ChartCore({ option, label, onPick, onReady }: Pick<ChartProps, 'option' | 'label' | 'onPick' | 'onReady'>) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  const version = useThemeVersion();
  const pick = useEvent((p: any) => onPick?.({ seriesName: p.seriesName, name: p.name, dataIndex: p.dataIndex, value: p.value }));
  const ready = useEvent((e: ECharts) => onReady?.(e));

  useEffect(() => {
    if (!el.current) return;
    const inst = init(el.current, chartTheme(), { renderer: 'canvas' });
    chart.current = inst;
    inst.on('click', pick);
    ready(inst);
    const ro = new ResizeObserver(() => inst.resize());
    ro.observe(el.current);
    return () => { ro.disconnect(); inst.dispose(); chart.current = null; };
  }, [pick, ready]);
  useEffect(() => { if (version) chart.current?.setTheme(chartTheme()); }, [version]);
  useEffect(() => {
    const still = document.documentElement.dataset.motion === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    chart.current?.setOption({ ...safe(option), ...(still ? { animation: false } : {}) }, { notMerge: true });
  }, [option]);

  return <div ref={el} role="img" aria-label={label} className="ui-chart-canvas" />;
}
