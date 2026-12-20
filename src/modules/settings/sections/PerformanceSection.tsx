/**
 * Performance: Obergrenze gezeichneter Kartenobjekte je Ebene, Pausieren im Hintergrund, gedrosselte Aktualisierung
 * (Planer verdoppelt Intervalle, die Karte zeichnet seltener) und Messwerte des laufenden Prozesses.
 */
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { ErrorState, LoadingState, Meter } from '@/ui';
import { systemInfo, useLoad } from '../data';
import { Group, NumberRow, Stats, SwitchRow } from '../parts';

/** Nur Chromium und WebView2 kennen diese Angabe */
const heapMb = (): number | null => {
  const m = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return m ? Math.round(m.usedJSHeapSize / 1048576) : null;
};

function Measures() {
  const t = useT();
  const info = useLoad(systemInfo);
  const heap = heapMb();
  if (info.error) return <div className="set-pad"><ErrorState compact detail={info.error} onRetry={info.reload} /></div>;
  if (!info.data) return <div className="set-pad"><LoadingState compact /></div>;
  const d = info.data;
  return (
    <>
      <Stats label={t('Messwerte', 'Measurements')} items={[
        { label: t('Kern (RAM)', 'Core (RAM)'), value: `${fmtNum(d.processMemMb)} MB` },
        { label: t('Oberfläche (JS-Heap)', 'Interface (JS heap)'), value: heap == null ? '–' : `${fmtNum(heap)} MB`, title: heap == null ? t('In diesem Browser nicht messbar', 'Not measurable in this browser') : undefined },
        { label: t('Prozessorkerne', 'CPU cores'), value: fmtNum(d.cpuCount) },
      ]} />
      <div className="set-pad">
        <Meter label={t('Arbeitsspeicher des Rechners', 'Computer memory')} value={d.memUsedMb} max={d.memTotalMb} text={`${fmtNum(d.memUsedMb)} / ${fmtNum(d.memTotalMb)} MB`} />
        <p className="set-note">
          <button type="button" className="ui-link" onClick={info.reload}>{t('Neu messen', 'Measure again')}</button>
        </p>
      </div>
    </>
  );
}

export default function PerformanceSection() {
  const t = useT();
  return (
    <>
      <Group title={t('Karte', 'Map')}>
        <NumberRow k="performance.maxMarkers" label={t('Höchstens gezeichnete Objekte je Ebene', 'Maximum drawn objects per layer')} min={500} max={200_000} step={500} hint={t('Darüber zeichnet die Karte nur einen Teil der Objekte; geladen und gezählt werden alle.', 'Above this the map draws only part of the objects; all of them are loaded and counted.')} />
        <SwitchRow k="performance.reducedRefresh" label={t('Gedrosselte Aktualisierung', 'Reduced refresh')} hint={t('Alle Abrufintervalle doppelt so lang, die Karte zeichnet bewegte Objekte seltener. Spart Netz, Kontingente und Rechenzeit.', 'All fetch intervals twice as long, the map redraws moving objects less often. Saves network, quotas and computing time.')} />
        <SwitchRow k="performance.pauseHidden" label={t('Im Hintergrund pausieren', 'Pause in the background')} hint={t('Ist das Fenster minimiert oder verdeckt, ruhen Abrufe und Videos. Nachrichtenfeeds, Watchlists und Aufbewahrung laufen weiter.', 'While the window is minimised or hidden, requests and videos rest. News feeds, watchlists and retention keep running.')} />
        <SwitchRow k="appearance.animations" label={t('Übergangsanimationen', 'Transition animations')} hint={t('Gleicher Schalter wie unter Darstellung.', 'Same switch as under Appearance.')} />
      </Group>
      <Group title={t('Laufender Prozess', 'Running process')}><Measures /></Group>
    </>
  );
}
