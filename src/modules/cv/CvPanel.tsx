/** Bedienung der lokalen Objekterkennung: Freigabe, Schalter, Schwelle, Takt, Klassen, Rechenweg und gemessene Werte. */
import './cv.css';
import { useEffect, useState } from 'react';
import { Cpu, Lock, MonitorDown, ScanEye, Settings2 } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { setCustom, setSetting, useCustom, useSetting } from '@/core/settings';
import { Button, cx, Icon, Section, Select, Slider, Switch, TelemetryGrid, type Option } from '@/ui';
import { BACKEND_NAME, CLASS_COLOR, fmtDuration, type Analysis } from './analysis';
import { basisText, desktopOnly, frameText, openGrantSettings, type PlannedFrame } from './DetectionBar';
import { countByClass, CV_CLASSES, MODEL, type AnalysisBasis, type CvClass, type FrameElement } from './logic';

const RESOLUTIONS = [320, 416, 512, 640, 800, 960, 1280];

export interface CvPanelProps {
  /** Grund, warum diese Quelle nicht analysiert werden darf; null = freigegeben */
  locked: string | null;
  /**
   * Art der Sperre: `basis` = weder Lizenz noch eigene Erlaubnis (Knopf zu den Einstellungen) · `desktop` = Bild nur über die
   * Fenstererfassung des Desktop-Programms · sonst ein fester Grund
   */
  lockKind?: 'basis' | 'desktop' | 'other';
  /** Analyse dieser Kamera läuft */
  active: boolean;
  onActive: (on: boolean) => void;
  analysis: Analysis;
  /** Worauf die Erkennung beruht und woher das Bild kommt (Freigabe der Kamera) */
  basis?: AnalysisBasis;
  frame?: PlannedFrame;
  element?: FrameElement | null;
  /** Lizenztext und Anbieter, für die Erklärung der Grundlage */
  license?: string;
  source?: string;
}

export function CvPanel({ locked, lockKind = 'other', active, onActive, analysis, basis, frame, element = null, license, source }: CvPanelProps) {
  const t = useT();
  const enabled = useSetting('cv.enabled');
  const showTracks = useCustom('cv.showTracks', true);
  const fps = useSetting('cv.fps');
  const confidence = useSetting('cv.confidence');
  const classes = useSetting('cv.classes');
  const resolution = useSetting('cv.resolution');
  const showBoxes = useSetting('cv.showBoxes');
  const showStats = useSetting('cv.showStats');
  const backend = useSetting('cv.backend');
  const adaptive = useCustom('cv.adaptive', true);
  const [open, setOpen] = useState(active);
  // Wer die Analyse einschaltet, sieht auch gleich Werte und Regler
  useEffect(() => { if (active) setOpen(true); }, [active]);

  if (locked) {
    const desktop = lockKind === 'desktop';
    return (
      <div className={cx('cv-lock', desktop && 'is-desktop')} role="note" data-cv="locked" data-cv-lock={lockKind}>
        <Icon icon={desktop ? MonitorDown : Lock} />
        <div>
          <strong>{desktop ? t('Objekterkennung nur im Desktop-Programm', 'Object detection in the desktop program only') : t('Objekterkennung gesperrt', 'Object detection locked')}</strong>
          <p>{locked}</p>
        </div>
        {lockKind === 'basis' && <Button size="sm" icon={Settings2} onClick={() => openGrantSettings(t)}>{t('Eigene Erlaubnis eintragen', 'Record own permission')}</Button>}
      </div>
    );
  }
  if (!enabled) {
    return (
      <div className="cv-lock" role="note" data-cv="disabled">
        <Icon icon={ScanEye} />
        <div>
          <strong>{t('Objekterkennung ist ausgeschaltet', 'Object detection is switched off')}</strong>
          <p>{t('Sie läuft vollständig auf diesem Rechner; Bilder verlassen ihn nicht.', 'It runs entirely on this computer; pictures never leave it.')}</p>
        </div>
        <Button size="sm" onClick={() => setSetting('cv.enabled', true)}>{t('Einschalten', 'Switch on')}</Button>
      </div>
    );
  }

  const all = CV_CLASSES.map((c) => c.id);
  const chosen = new Set<string>(classes.length ? classes : all);
  const toggleClass = (id: CvClass) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id); else next.add(id);
    if (!next.size) return; // mindestens eine Klasse; eine leere Liste hieße „alle"
    setSetting('cv.classes', next.size === all.length ? [] : all.filter((c) => next.has(c)));
  };
  const { result } = analysis;
  const counts = result ? countByClass(result.detections) : null;
  const backendOptions: Option<'auto' | 'webgpu' | 'wasm'>[] = [
    { value: 'auto', label: t('Automatisch', 'Automatic'), description: t('Grafikkarte, sonst Prozessor', 'Graphics card, else processor') },
    { value: 'webgpu', label: t('Nur Grafikkarte (WebGPU)', 'Graphics card only (WebGPU)') },
    { value: 'wasm', label: t('Nur Prozessor (langsam)', 'Processor only (slow)') },
  ];

  return (
    <Section
      title={t('Objekterkennung', 'Object detection')} icon={ScanEye} open={open} onToggle={setOpen}
      actions={<Switch hideLabel label={t('Diese Kamera analysieren', 'Analyse this camera')} checked={active} onChange={onActive} />}
    >
      <div className="cv-panel" data-cv="panel">
        {basis && basis !== 'none' && <BasisBlock basis={basis} frame={frame} element={element} analysis={analysis} license={license} source={source} />}
        <TelemetryGrid
          label={t('Gemessene Werte', 'Measured values')}
          items={[
            {
              label: t('Analysen je Sekunde', 'Analyses per second'), tone: 'plain',
              value: !active ? null : analysis.still ? t('je Bild einmal', 'once per image') : fmtNum(analysis.fps, 1),
              title: t('Tatsächlich gemessen, nicht der eingestellte Takt', 'Actually measured, not the configured rate'),
            },
            {
              label: t('Rechenweg', 'Backend'), tone: analysis.fallbackReason ? 'warn' : 'plain',
              value: analysis.backend ? t.bi(BACKEND_NAME[analysis.backend]) : active && analysis.loading ? t('lädt …', 'loading …') : null,
              title: analysis.fallbackReason ? t(`Die Grafikkarte ist nicht nutzbar: ${analysis.fallbackReason}`, `The graphics card cannot be used: ${analysis.fallbackReason}`) : undefined,
            },
            { label: t('Analyseauflösung', 'Analysis resolution'), tone: 'plain', value: result ? result.resolution : null, unit: 'px' },
            { label: t('Dauer je Bild', 'Time per image'), tone: 'plain', value: result ? fmtDuration(result.durationMs).value : null, unit: result ? fmtDuration(result.durationMs).unit : undefined },
          ]}
        />
        {analysis.error && (desktopOnly(analysis.error)
          ? <p className="cv-error is-desktop" role="alert"><Icon icon={MonitorDown} size="sm" /><span><b>{t('Nur im Desktop-Programm.', 'Desktop program only.')}</b> {analysis.error.message}</span></p>
          : <p className="cv-error" role="alert">{analysis.error.message} <button type="button" className="ui-link" onClick={analysis.retry}>{t('Erneut versuchen', 'Retry')}</button></p>)}
        {analysis.fallbackReason && <p className="cv-hint"><Icon icon={Cpu} size="sm" />{t('Es rechnet der Prozessor, weil die Grafikkarte nicht nutzbar ist.', 'The processor is computing because the graphics card cannot be used.')}</p>}

        <div className="cv-switches">
          <Switch label={t('Rahmen', 'Boxes')} checked={showBoxes} onChange={(v) => setSetting('cv.showBoxes', v)} />
          <Switch label={t('Szenenstatistik', 'Scene statistics')} checked={showStats} onChange={(v) => setSetting('cv.showStats', v)} />
          <Switch
            label={t('Spuren (nur live)', 'Trails (live only)')} checked={showTracks} disabled={!showBoxes} onChange={(v) => setCustom('cv.showTracks', v)}
          />
        </div>
        <Slider label={t('Konfidenzschwelle', 'Confidence threshold')} min={0.05} max={0.95} step={0.05} value={confidence} defaultValue={0.45} onChange={(v) => setSetting('cv.confidence', Math.round(v * 100) / 100)} format={(v) => `${Math.round(v * 100)} %`} />
        <Slider label={t('Analysefrequenz', 'Analysis rate')} min={0.5} max={30} step={0.5} value={fps} defaultValue={4} onChange={(v) => setSetting('cv.fps', v)} format={(v) => `${fmtNum(v, 1)}/s`} />
        <div className="cv-row">
          <span className="cv-row-label">{t('Auflösung', 'Resolution')}</span>
          <Select
            size="sm" label={t('Analyseauflösung', 'Analysis resolution')} value={String(resolution)}
            options={RESOLUTIONS.map((r) => ({ value: String(r), label: `${r} px` }))} onChange={(v) => setSetting('cv.resolution', Number(v))}
          />
          <Switch label={t('dynamisch senken', 'lower dynamically')} checked={adaptive} onChange={(v) => setCustom('cv.adaptive', v)} />
        </div>
        <div className="cv-row">
          <span className="cv-row-label">{t('Rechenweg', 'Backend')}</span>
          <Select size="sm" label={t('Rechenweg', 'Backend')} value={backend} options={backendOptions} onChange={(v) => setSetting('cv.backend', v)} />
        </div>
        <div className="cv-classes" role="group" aria-label={t('Objektklassen', 'Object classes')}>
          {CV_CLASSES.map((c) => (
            <button
              key={c.id} type="button" className={cx('cv-class', chosen.has(c.id) && 'is-on')} aria-pressed={chosen.has(c.id)}
              style={{ '--c': CLASS_COLOR[c.id] } as React.CSSProperties} onClick={() => toggleClass(c.id)}
            >
              <i />{t.bi(c)}{counts && counts[c.id] > 0 && <b>{counts[c.id]}</b>}
            </button>
          ))}
        </div>
        <p className="cv-foot">
          {MODEL.name} · {MODEL.license} · {t('lokal und flüchtig, keine Übertragung', 'local and transient, nothing is transmitted')}.{' '}
          {t('Keine Gesichts- oder Kennzeichenerkennung, keine Verfolgung über Kameras hinweg.', 'No face or licence-plate recognition, no tracking across cameras.')}
        </p>
      </div>
    </Section>
  );
}

/**
 * Worauf die Erkennung beruht (Lizenz oder eigene Erlaubnis) und woher das Bild kommt. Vor dem ersten Ergebnis gilt der geplante
 * Weg laut Freigabe der Kamera, danach der tatsächliche (`result.via`), etwa der Rückfall auf das Vorschaubild.
 */
function BasisBlock({ basis, frame, element, analysis, source }: {
  basis: AnalysisBasis; frame?: PlannedFrame; element: FrameElement | null; analysis: Analysis; license?: string; source?: string;
}) {
  const t = useT();
  // Der Lizenztext steht im Fenster direkt darüber; hier nur die Grundlage
  const why = basisText(t, basis, undefined, source);
  const origin = frameText(t, analysis.on ? analysis.result?.via : undefined, frame, element, analysis.resultAt);
  return (
    <dl className="cv-basis" data-cv="basis-block">
      <div className={cx('cv-basis-row', `is-${basis}`)} data-cv-basis={basis}>
        <dt>{t('Grundlage', 'Basis')}</dt>
        <dd>
          <Icon icon={why.icon} size="sm" />
          <span className="cv-basis-text"><b>{why.long}</b><small>{why.tip}</small></span>
          {basis === 'grant' && <Button size="sm" variant="ghost" icon={Settings2} onClick={() => openGrantSettings(t)}>{t('Einstellungen', 'Settings')}</Button>}
        </dd>
      </div>
      <div className={cx('cv-basis-row', `is-${origin.kind}`)} data-cv-frame={analysis.result?.via ?? frame ?? 'none'}>
        <dt>{t('Bild', 'Picture')}</dt>
        <dd>
          <Icon icon={origin.icon} size="sm" />
          <span className="cv-basis-text"><b>{origin.long}</b><small>{origin.tip}</small></span>
        </dd>
      </div>
    </dl>
  );
}
