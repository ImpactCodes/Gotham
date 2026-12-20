/** Zeitraum über der Karte (Anforderung 26): feste Fenster, eigener Zeitraum und die dauerhafte Kennzeichnung der historischen Ansicht. */
import { useRef, useState } from 'react';
import { ChartNoAxesColumn, History, RotateCcw } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { fmtDateTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { timeWindow, useMap, type TimePreset } from '@/core/store';
import { Button, Field, Icon, IconButton, MapPanel, Popover, Segmented, TextInput } from '@/ui';
import { usePlayback } from '@/modules/timeline/logic';
import { setTimelineOpen, useMapUi, useTimelineOpen } from './state';

const PRESETS: TimePreset[] = ['1h', '6h', '12h', '24h', '48h', '7d', '30d', 'all', 'custom'];

const pad = (n: number) => String(n).padStart(2, '0');
/** Wert für `<input type="datetime-local">` in der Ortszeit dieses Rechners */
export const toLocalInput = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const fromLocalInput = (v: string): number | null => {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? t : null;
};

function RangeForm({ onDone }: { onDone: () => void }) {
  const t = useT();
  const s = useMap.getState();
  const win = timeWindow(s);
  const [from, setFrom] = useState(() => toLocalInput(s.preset === 'custom' ? s.customFrom : win.from > 0 ? win.from : win.to - 86_400_000));
  const [to, setTo] = useState(() => toLocalInput(s.preset === 'custom' ? s.customTo : win.to));
  const a = fromLocalInput(from);
  const b = fromLocalInput(to);
  const error = a == null || b == null ? t('Bitte beide Zeitpunkte angeben.', 'Please enter both times.')
    : a >= b ? t('Der Beginn muss vor dem Ende liegen.', 'The start must be before the end.')
    : a > Date.now() ? t('Der Beginn liegt in der Zukunft.', 'The start is in the future.') : null;
  const apply = () => {
    if (error || a == null || b == null) return;
    usePlayback.getState().pause();
    useMap.getState().setTime({ preset: 'custom', customFrom: a, customTo: Math.min(b, Date.now()), playhead: null });
    onDone();
  };
  return (
    <form className="mp-range" onSubmit={(e) => { e.preventDefault(); apply(); }}>
      <strong className="ui-caps">{t('Eigener Zeitraum', 'Custom time range')}</strong>
      <Field label={t('Von', 'From')}>{(p) => <TextInput {...p} type="datetime-local" mono value={from} onChange={setFrom} max={toLocalInput(Date.now())} data-autofocus="" />}</Field>
      <Field label={t('Bis', 'To')} error={error ?? undefined}>{(p) => <TextInput {...p} type="datetime-local" mono value={to} onChange={setTo} />}</Field>
      <p className="mp-note">{t('Ortszeit dieses Rechners. Ein fester Zeitraum zeigt nur gespeicherte Daten, keine Live-Abrufe.', 'Local time of this computer. A fixed range shows stored data only, no live requests.')}</p>
      <div className="mp-range-foot">
        <Button size="sm" variant="ghost" onClick={onDone}>{t('Abbrechen', 'Cancel')}</Button>
        <Button size="sm" variant="primary" type="submit" disabled={!!error}>{t('Übernehmen', 'Apply')}</Button>
      </div>
    </form>
  );
}

export function TimeBar() {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const preset = useMap((s) => s.preset);
  const timeline = useTimelineOpen();
  const rangeOpen = useMapUi((s) => s.rangeOpen);
  const label = (p: TimePreset) => (p === 'all' ? t('Alle', 'All') : p === 'custom' ? t('Eigen', 'Custom') : p.toUpperCase());
  const title = (p: TimePreset) => (p === 'all' ? t('Alles Gespeicherte und Geladene', 'Everything stored and loaded')
    : p === 'custom' ? t('Benutzerdefinierter Zeitraum', 'Custom time range')
    : t(`Letzte ${p.replace('h', ' Stunden').replace('d', ' Tage')}`, `Last ${p.replace('h', ' hours').replace('d', ' days')}`));

  return (
    <MapPanel className="mp-time" label={t('Zeitraum', 'Time range')}>
      <span ref={ref} className="mp-time-row">
        <span className="mp-time-label">{t('Zeitraum', 'Period')}</span>
        <Segmented
          size="sm" label={t('Zeitraum', 'Time range')} value={preset}
          options={PRESETS.map((p) => ({ value: p, label: label(p), title: title(p) }))}
          onChange={(p) => {
            if (p === 'custom') return useMapUi.setState({ rangeOpen: true });
            useMap.getState().setTime({ preset: p });
          }}
        />
        <IconButton
          size="sm" icon={ChartNoAxesColumn} active={timeline} label={timeline ? t('Zeitleiste ausblenden', 'Hide timeline') : t('Zeitleiste einblenden', 'Show timeline')} shortcut="T"
          onClick={() => { if (timeline) usePlayback.getState().pause(); setTimelineOpen(!timeline); }}
        />
      </span>
      {rangeOpen && (
        <Popover anchor={() => ref.current} onClose={() => useMapUi.setState({ rangeOpen: false })} placement="bottom-start" label={t('Eigener Zeitraum', 'Custom time range')}>
          <RangeForm onDone={() => useMapUi.setState({ rangeOpen: false })} />
        </Popover>
      )}
    </MapPanel>
  );
}

/** Steht dauerhaft auf der Karte, solange sie nicht den aktuellen Stand zeigt. */
export function HistoricBar() {
  const t = useT();
  const s = useMap(useShallow((m) => ({ preset: m.preset, customFrom: m.customFrom, customTo: m.customTo, playhead: m.playhead })));
  const win = timeWindow({ ...useMap.getState(), ...s });
  if (win.live) return null;
  return (
    <div className="mp-historic" role="status">
      <Icon icon={History} />
      <strong>{t('Historische Ansicht', 'Historical view')}</strong>
      <span className="mp-historic-time">
        {s.playhead != null ? t(`Stand ${fmtDateTime(s.playhead)}`, `as of ${fmtDateTime(s.playhead)}`) : `${fmtDateTime(win.from)} – ${fmtDateTime(win.to)}`}
      </span>
      <Button size="sm" icon={RotateCcw} onClick={() => usePlayback.getState().goLive()} tooltip={t('Zurück zum aktuellen Stand', 'Back to the current state')} shortcut="J">{t('Jetzt', 'Now')}</Button>
    </div>
  );
}
