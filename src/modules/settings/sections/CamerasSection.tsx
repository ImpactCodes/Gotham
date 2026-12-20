/**
 * Live Cameras: Aktualisierung der Kamerabilder (Webcam-Modul) und lokale Objekterkennung (CV-Modul). Dieselben Schlüssel
 * stellt das Analysepanel neben der Kamera ein; beide Stellen zeigen denselben Wert.
 */
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { DEFAULTS, setCustom, setSetting, useCustom, useSetting } from '@/core/settings';
import { Checkbox, Select, Slider, Switch } from '@/ui';
import { CV_CLASSES } from '@/modules/cv/logic';
import { Group, NumberRow, Row, SwitchRow } from '../parts';
import { AnalysisGrants } from './AnalysisGrants';

const RESOLUTIONS = [320, 416, 512, 640, 800, 960, 1280];

function ClassPicker() {
  const t = useT();
  const chosen = useSetting('cv.classes');
  // Leere Liste heißt „alle zehn Klassen“
  const on = new Set(chosen.length ? chosen : CV_CLASSES.map((c) => c.id));
  const toggle = (id: string, yes: boolean) => {
    const next = CV_CLASSES.map((c) => c.id).filter((c) => (c === id ? yes : on.has(c)));
    setSetting('cv.classes', next.length === CV_CLASSES.length ? [] : next);
  };
  return (
    <div className="set-checks">
      {CV_CLASSES.map((c) => <Checkbox key={c.id} label={t.bi(c)} checked={on.has(c.id)} onChange={(yes) => toggle(c.id, yes)} />)}
    </div>
  );
}

export default function CamerasSection() {
  const t = useT();
  const fps = useSetting('cv.fps');
  const confidence = useSetting('cv.confidence');
  const resolution = useSetting('cv.resolution');
  const backend = useSetting('cv.backend');
  const showBoxes = useSetting('cv.showBoxes');
  const showTracks = useCustom('cv.showTracks', true);
  return (
    <>
      <Group title={t('Kamerabilder', 'Camera images')}>
        <SwitchRow k="cams.autoRefresh" label={t('Standbilder automatisch erneuern', 'Refresh still images automatically')} hint={t('Gilt für Kameras, die Einzelbilder liefern. Videostreams laufen ohnehin weiter.', 'Applies to cameras that deliver still images. Video streams keep running anyway.')} />
        <NumberRow k="cams.refreshSec" label={t('Abstand der Standbilder', 'Still image interval')} min={10} max={600} step={5} unit="s" hint={t('Kürzer als der Anbieter sein Bild erneuert, bringt nichts Neues.', 'Shorter than the provider updates its image brings nothing new.')} />
        <NumberRow k="cams.maxConcurrent" label={t('Gleichzeitig geladene Kameras', 'Cameras loaded at once')} min={1} max={16} hint={t('Obergrenze für Kamerawand und Panel; schont Netz und Arbeitsspeicher.', 'Limit for camera wall and panel; spares network and memory.')} />
      </Group>

      <Group title={t('Objekterkennung (lokal)', 'Object detection (local)')} note={t('Die Erkennung läuft ausschließlich auf diesem Rechner (YOLOX-S). Bilder verlassen die App dafür nicht. Analysiert werden nur Quellen, deren Lizenz es erlaubt (etwa Digitraffic, TfL, Bretten), und Quellen mit eigener Erlaubnis des Anbieters (Liste unten).', 'Detection runs only on this computer (YOLOX-S). Images do not leave the app for it. Only sources whose licence allows it (such as Digitraffic, TfL, Bretten) and sources with the provider’s own permission (list below) are analysed.')}>
        <SwitchRow k="cv.enabled" label={t('Objekterkennung anbieten', 'Offer object detection')} />
        <Row label={t('Rechenweg', 'Backend')} k="cv.backend" hint={t('Automatisch nimmt WebGPU, falls vorhanden, sonst WebAssembly.', 'Automatic uses WebGPU if available, otherwise WebAssembly.')}>
          <Select className="set-select" label={t('Rechenweg', 'Backend')} value={backend} onChange={(v) => setSetting('cv.backend', v)} options={[{ value: 'auto', label: t('Automatisch', 'Automatic') }, { value: 'webgpu', label: 'WebGPU' }, { value: 'wasm', label: 'WebAssembly' }]} />
        </Row>
        <Row label={t('Analysefrequenz', 'Analysis rate')} k="cv.fps">
          <div className="set-scale"><Slider hideLabel label={t('Analysefrequenz', 'Analysis rate')} min={0.5} max={30} step={0.5} value={fps} defaultValue={DEFAULTS['cv.fps']} onChange={(v) => setSetting('cv.fps', v)} format={(v) => `${fmtNum(v, 1)}/s`} /></div>
        </Row>
        <Row label={t('Konfidenzschwelle', 'Confidence threshold')} k="cv.confidence" hint={t('Erkennungen darunter werden verworfen.', 'Detections below are discarded.')}>
          <div className="set-scale"><Slider hideLabel label={t('Konfidenzschwelle', 'Confidence threshold')} min={0.05} max={0.95} step={0.05} value={confidence} defaultValue={DEFAULTS['cv.confidence']} onChange={(v) => setSetting('cv.confidence', Math.round(v * 100) / 100)} format={(v) => `${Math.round(v * 100)} %`} /></div>
        </Row>
        <Row label={t('Eingangsauflösung', 'Input resolution')} k="cv.resolution" hint={t('Höher erkennt kleine Objekte besser und braucht mehr Rechenzeit.', 'Higher detects small objects better and needs more computing time.')}>
          <Select className="set-select" label={t('Eingangsauflösung', 'Input resolution')} value={String(resolution)} onChange={(v) => setSetting('cv.resolution', Number(v))} options={RESOLUTIONS.map((r) => ({ value: String(r), label: `${r} px` }))} />
        </Row>
        <Row label={t('Erkannte Klassen', 'Detected classes')} k="cv.classes" stacked hint={t('„Zug“ ist ab Werk aus: Auf Straßenkameras meldete das Modell Züge auf leerer Straße.', '“Train” is off by default: on road cameras the model reported trains on empty roads.')}>
          <ClassPicker />
        </Row>
        <SwitchRow k="cv.showBoxes" label={t('Erkennungsrahmen zeigen', 'Show detection boxes')} />
        <SwitchRow k="cv.showStats" label={t('Zähler zeigen', 'Show counts')} hint={t('In der Leiste unter dem Bild, nie im Bild selbst: Die Live-Erkennung auf Playern analysiert die Bildfläche, Einblendungen darin würden mitanalysiert.', 'In the bar below the picture, never in the picture itself: live detection on players analyses the picture area, overlays in it would be analysed too.')} />
        <Row
          label={t('Bewegungsspuren zeigen', 'Show motion trails')} disabled={!showBoxes}
          hint={t('Nur bei Livebildern. Verbindet Rahmen derselben Klasse von Bild zu Bild (vereinfachte Zuordnung, keine Wiedererkennung, nichts wird gespeichert); gestrichelt, weil abgeleitet.', 'Live pictures only. Connects boxes of the same class from frame to frame (simplified matching, no re-identification, nothing is stored); dashed because derived.')}
        >
          <Switch hideLabel label={t('Bewegungsspuren zeigen', 'Show motion trails')} checked={showTracks} disabled={!showBoxes} onChange={(on) => setCustom('cv.showTracks', on)} />
        </Row>
        <SwitchRow k="cv.adaptive" label={t('Bildrate bei Last senken', 'Lower frame rate under load')} hint={t('Hält die Oberfläche flüssig, wenn die Analyse zu lange braucht.', 'Keeps the interface smooth when analysis takes too long.')} />
      </Group>

      <Group
        title={t('Quellen mit eigener Erlaubnis', 'Sources with own permission')} className="set-grants-group"
        note={t('Für diese Kameraquellen erlaubt die Lizenz keine Bildanalyse; die Objekterkennung läuft nur, weil du eine Erlaubnis des Anbieters eingeholt hast. Die Lizenzangaben der Kameras bleiben unverändert. Ausschalten widerruft die Erlaubnis sofort, auch in offenen Kamerafenstern.', 'For these camera sources the licence does not allow image analysis; object detection runs only because you obtained the provider’s permission. The cameras’ licence details stay unchanged. Switching off revokes the permission immediately, also in open camera windows.')}
      >
        <AnalysisGrants />
      </Group>
    </>
  );
}
