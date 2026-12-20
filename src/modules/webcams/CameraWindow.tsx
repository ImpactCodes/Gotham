/** Fenster `webcam`: Kamerabild mit allen Angaben aus 08.4, Favorit, Vollbild, Bild-in-Bild und optionaler Objekterkennung. */
import './webcams.css';
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Fullscreen, LayoutGrid, MapPin, Minimize, MoreHorizontal, PanelTopOpen, PictureInPicture2, RefreshCw, ScanEye, Star } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtAgo, fmtDateTime, fmtUtc } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { useSelection } from '@/core/store';
import type { Bi } from '@/core/types';
import { Button, cx, EmptyState, IconButton, LoadingState, MenuButton, Segmented, Spacer, TelemetryGrid, useNow, type TelemetryItem } from '@/ui';
import { setCvActive, useAnalysis, useCvActive } from '@/modules/cv/analysis';
import { CvPanel } from '@/modules/cv/CvPanel';
import { DetectionBar } from '@/modules/cv/DetectionBar';
import { canCaptureView, type FrameElement } from '@/modules/cv/logic';
import { DetectionOverlay } from '@/modules/cv/Overlay';
import { useFullscreen, useIdle, usePip } from '@/modules/tv/media';
import { CamDialogs } from './CamDialogs';
import { CameraMedia, type MediaInfo } from './CameraMedia';
import { CamStatus, sourceName, statusInfo, StatusDot } from './CamStatus';
import { Credit, LiveLink, liveElsewhere, sourceDisplay } from './Credit';
import { analysisPermission, cameraById, checkCamera, loadGroup, mayAnalyse, timeZoneOf, type CameraAlternative } from './logic';
import { cameraMenu } from './menu';
import { cityName, KIND } from './regions';
import { addToWall, cameraGeoItem, cameraIdOf, openCamera, showCameraOnMap, toggleCameraFavorite, useCamera, useCameraFavorites, type CameraDetailView } from './state';
import { AudioMark, audioOf } from './YoutubeControls';

const localTime = (now: number, timeZone: string, locale: string) => {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(now);
  } catch { return null; }
};

export default function CameraWindow({ props }: { windowId: string; props: unknown }) {
  const t = useT();
  const id = cameraIdOf(props);
  const camera = useCamera(id);
  const [searched, setSearched] = useState(false);

  // Eigene Kameras stehen erst nach dem Laden der Grundliste im Katalog
  useEffect(() => {
    if (!id || camera || searched) return;
    let alive = true;
    void loadGroup('base').catch(() => undefined).finally(() => { if (alive) setSearched(true); });
    return () => { alive = false; };
  }, [id, camera, searched]);

  if (!id) return <EmptyState compact title={t('Keine Kamera angegeben', 'No camera given')} />;
  if (!camera) {
    return searched
      ? <EmptyState compact title={t('Kamera nicht in der Liste', 'Camera not in the list')} detail={t(`Die Kamera „${id}“ ist nicht geladen. Listen wie Windy hängen vom Kartenausschnitt ab.`, `Camera “${id}” is not loaded. Lists like Windy depend on the map view.`)} />
      : <LoadingState compact />;
  }
  return <CameraDetail key={camera.id} camera={camera} />;
}

function CameraDetail({ camera }: { camera: CameraDetailView }) {
  const t = useT();
  const now = useNow(1000);
  const favorites = useCameraFavorites();
  const favorite = favorites.has(camera.id);
  const surface = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<FrameElement | null>(null);
  const [info, setInfo] = useState<MediaInfo>({ phase: 'idle' });
  const [preset, setPreset] = useState(camera.presets?.[0]?.id ?? '');
  const [checking, setChecking] = useState(false);
  const fs = useFullscreen(surface);
  const idle = useIdle(surface, fs.active);
  const pip = usePip(frame instanceof HTMLVideoElement ? frame : null);
  useSetting('cv.enabled'); // Sperre und Freigabe folgen der Einstellung sofort
  useSetting('cv.analysisGrants'); // ebenso die eigene Erlaubnis
  const permission = analysisPermission(camera);
  const allowed = mayAnalyse(camera);
  const cvOn = useCvActive((s) => !!s.ids[camera.id]) && allowed;
  const analysis = useAnalysis(allowed ? { id: camera.id, analysisAllowed: camera.analysisAllowed } : null, frame, cvOn);

  // Beim Öffnen prüfen und auf der Karte als gewählt kennzeichnen
  useEffect(() => {
    let alive = true;
    setChecking(true);
    void checkCamera(camera.id).finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, [camera.id]);
  useEffect(() => {
    const own = `webcam:${camera.id}`;
    useSelection.getState().select({ kind: 'webcam', id: own, label: camera.name, item: cameraGeoItem(camera) });
    return () => { if (useSelection.getState().items.some((i) => i.id === own)) useSelection.getState().select(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera.id]);

  const recheck = () => {
    setChecking(true);
    void checkCamera(camera.id, { fresh: true }).finally(() => setChecking(false));
  };
  const onInfo = (next: MediaInfo) => setInfo((old) => (
    old.phase === next.phase && old.width === next.width && old.height === next.height && old.loadedAt === next.loadedAt && old.detail === next.detail && old.title === next.title ? old : next
  ));

  const presetNow = camera.presets?.find((p) => p.id === preset);
  const zone = timeZoneOf(camera);
  const local = zone ? localTime(now, zone, t.locale) : null;
  const shotAt = presetNow?.imageAt ?? camera.shownImageAt;
  const video = camera.kind === 'live' || camera.embed === 'hls' || camera.embed === 'youtube' || camera.embed === 'iframe';
  const embedded = camera.embed === 'youtube' || camera.embed === 'iframe';
  const audio = audioOf(camera);
  const liveAt = !!liveElsewhere(camera);
  const status = statusInfo(t, camera, now);

  // Warum die Erkennung hier nicht geht: keine Grundlage (Lizenz/eigene Erlaubnis), Player nur im Desktop-Programm oder kein Bild
  const lock = ((): { text: string; kind: 'basis' | 'desktop' | 'other' } | null => {
    if (permission.allowed) return null;
    if (permission.basis === 'none') {
      return {
        kind: 'basis',
        text: t(`Die Lizenz dieser Quelle erlaubt keine Bildanalyse (${camera.license || 'keine Angabe'}), und für ${sourceName(camera.sourceId)} ist keine eigene Erlaubnis eingetragen. Hast du eine Erlaubnis des Anbieters, trage sie in den Einstellungen ein.`, `This source's licence does not allow image analysis (${camera.license || 'not stated'}), and no own permission is recorded for ${sourceName(camera.sourceId)}. If you have the provider's permission, record it in the settings.`),
      };
    }
    if (camera.embed === 'iframe' && !canCaptureView()) {
      return { kind: 'desktop', text: t('Live-Erkennung auf eingebetteten Playern gibt es nur im Desktop-Programm: Dort analysiert die App die eigenen Fensterpixel des Players. Im Browser gibt es zu diesem Player kein Bild, das sich analysieren lässt.', 'Live detection on embedded players is only available in the desktop program, where the app analyses the player’s own window pixels. In the browser there is no analysable picture for this player.') };
    }
    if (camera.embed === 'youtube') return { kind: 'other', text: t('Die Video-Kennung fehlt; ohne Player gibt es kein Bild, das sich analysieren lässt.', 'The video ID is missing; without a player there is no analysable picture.') };
    return { kind: 'other', text: t('Diese Kamera zeigt in der App kein Bild; analysiert wird nur, was die App selbst anzeigt.', 'This camera shows no picture in the app; only what the app itself displays is analysed.') };
  })();
  // Objekterkennung global aus: zeigt das Panel selbst
  const lockReason = allowed || !lock ? null : lock.text;
  const cvTip = lockReason ?? (!allowed ? t('Objekterkennung ist ausgeschaltet', 'Object detection is switched off') : cvOn ? t('Objekterkennung beenden', 'Stop object detection') : t('Objekterkennung starten (lokal)', 'Start object detection (local)'));
  // Der YouTube-Player nimmt hier keine Eingaben an (eigene Leiste), sein Menü ist also nicht erreichbar
  const pipTip = !(frame instanceof HTMLVideoElement) ? (camera.embed === 'youtube' ? t('Bild-in-Bild gibt es bei YouTube-Kameras nur auf YouTube selbst', 'For YouTube cameras picture-in-picture is only available on YouTube itself')
    : embedded ? t('Bild-in-Bild: über das Menü des eingebetteten Players', 'Picture-in-picture: via the menu of the embedded player') : t('Bild-in-Bild gibt es nur für Livevideo', 'Picture-in-picture is available for live video only'))
    : !pip.supported ? t('Bild-in-Bild wird hier nicht unterstützt', 'Picture-in-picture is not supported here') : null;

  const connection = ((): { text: string; tone: TelemetryItem['tone'] } => {
    const base = status.label;
    switch (info.phase) {
      case 'ok': return { text: video ? t('Verbunden, Bild läuft', 'Connected, picture running') : t('Bild geladen', 'Image loaded'), tone: 'default' };
      case 'stale': return { text: t('Aktualisierung fehlgeschlagen, älteres Bild', 'Refresh failed, older image'), tone: 'warn' };
      case 'loading': return { text: t('Verbindet …', 'Connecting …'), tone: 'plain' };
      case 'error': return { text: info.detail ?? t('Kein Bild erhalten', 'No picture received'), tone: 'critical' };
      case 'offline': return { text: t('Keine Netzverbindung', 'No network connection'), tone: 'warn' };
      case 'consent': return { text: t('Wartet auf Zustimmung', 'Waiting for consent'), tone: 'plain' };
      case 'expired': return { text: t('Adresse abgelaufen', 'Address expired'), tone: 'warn' };
      case 'external': return { text: t('Nicht einbettbar', 'Not embeddable'), tone: 'plain' };
      case 'unknown': return { text: info.detail ?? t('Zustand unbekannt', 'State unknown'), tone: 'warn' };
      case 'paused': case 'limit': case 'small': return { text: t('Angehalten', 'Paused'), tone: 'plain' };
      default: return { text: base, tone: 'plain' };
    }
  })();

  const items: TelemetryItem[] = [
    { label: t('Ort', 'Location'), tone: 'plain', value: [cityName(camera.city), camera.country].filter(Boolean).join(' · ') || null },
    { label: t('Betreiber', 'Operator'), tone: 'plain', value: camera.operator || null },
    { label: t('Ortszeit', 'Local time'), value: local, title: zone ?? t('Die Zeitzone lässt sich aus Land und Länge nicht sicher bestimmen.', 'The time zone cannot be determined reliably from country and longitude.') },
    { label: 'UTC', value: fmtUtc(now) },
    {
      label: video ? t('Bild seit', 'Picture since') : t('Aufnahme laut Anbieter', 'Capture per provider'), tone: 'plain',
      value: video ? (info.phase === 'ok' ? t('läuft', 'running') : null) : shotAt ? <>{fmtDateTime(shotAt)} <small>{fmtAgo(shotAt, now)}</small></> : camera.check?.state === 'ok' ? <span className="cam-win-none">{t('keine Angabe des Anbieters', 'not stated by the provider')}</span> : null,
      title: video ? undefined : shotAt ? undefined : camera.check?.reason ? t.bi(camera.check.reason) : t('Der Anbieter nennt keine Aufnahmezeit.', 'The provider gives no capture time.'),
    },
    {
      label: t('In der App geladen', 'Loaded in the app'), tone: 'plain',
      value: info.loadedAt && !video ? <>{fmtDateTime(info.loadedAt)} <small>{fmtAgo(info.loadedAt, now)}</small></> : null,
      title: video ? t('Livevideo wird fortlaufend geladen.', 'Live video is loaded continuously.') : undefined,
    },
    {
      label: t('Auflösung', 'Resolution'), tone: 'plain', value: info.width && info.height ? `${info.width} × ${info.height}` : null, unit: info.width ? 'px' : undefined,
      title: embedded ? t('Im eingebetteten Player nicht auslesbar.', 'Cannot be read from an embedded player.') : undefined,
    },
    { label: t('Art', 'Type'), tone: 'plain', value: `${t.bi(KIND[camera.kind])}${!video && camera.refreshSec ? ` · ${t('alle', 'every')} ${camera.refreshSec >= 120 ? `${Math.round(camera.refreshSec / 60)} min` : `${camera.refreshSec} s`}` : ''}` },
    { label: t('Verbindung', 'Connection'), wide: true, tone: connection.tone, value: connection.text },
    ...(info.title ? [{ label: t('Titel laut Player', 'Title per player'), wide: true, tone: 'plain' as const, value: info.title }] : []),
    ...(audio ? [{
      label: t('Ton', 'Sound'), wide: true, tone: 'plain' as const,
      value: audio === 'yes' ? t('Ja, laut Quelle', 'Yes, per source') : audio === 'no' ? t('Nein, laut Quelle', 'No, per source') : t('Möglich, nicht geprüft (YouTube-Übertragung)', 'Possible, not verified (YouTube stream)'),
      title: audio === 'maybe' ? t('Ob die Übertragung Ton hat, sagt erst der Player: „Ton einschalten“ in der Leiste unter dem Bild.', 'Only the player tells whether the stream has sound: “Unmute” in the bar below the picture.') : undefined,
    }] : []),
  ];

  return (
    <div className="cam-win" data-cam-window={camera.id}>
      <CameraMedia
        camera={camera} size="window" surfaceRef={surface} className={cx('cam-win-media', idle && 'is-idle')} url={presetNow?.url}
        onFrame={setFrame} onInfo={onInfo}
        overlay={<DetectionOverlay element={frame} analysis={analysis} />}
        strip={analysis.on ? <DetectionBar analysis={analysis} basis={permission.basis} frame={permission.frame} element={frame} license={camera.license} source={sourceName(camera.sourceId)} /> : null}
      >
        <div className="md-fsbar">
          <span className="md-fsbar-title">{camera.name}</span>
          <span className="cam-status"><StatusDot info={status} />{status.label}</span>
          <Spacer />
          <IconButton icon={ScanEye} label={cvTip} active={cvOn} disabled={!allowed} onClick={() => setCvActive(camera.id, !cvOn)} />
          <IconButton icon={Minimize} label={t('Vollbild verlassen', 'Leave fullscreen')} onClick={fs.toggle} />
        </div>
      </CameraMedia>

      {(camera.display?.credit || camera.display?.clickTo) && (
        <div className={cx('cam-win-credit', liveAt && 'has-live')} data-cam="window-credit">
          <Credit display={sourceDisplay(camera)} />
          {liveAt && <LiveLink camera={camera} />}
          {camera.display?.clickTo && <span className="cam-win-credit-hint">{liveAt ? t('In GOTHAM nur das offizielle Standbild (alle 2 Minuten neu). Klick aufs Bild öffnet ebenfalls die Kameraseite.', 'GOTHAM only shows the official still image (renewed every 2 minutes). Clicking the image also opens the camera page.') : t('Klick aufs Bild öffnet die Kameraseite des Anbieters.', "Clicking the image opens the provider's camera page.")}</span>}
        </div>
      )}

      <div className="cam-win-bar">
        <CamStatus camera={camera} now={now} focusable />
        <span className={cx('cam-kind is-inline', `is-${camera.kind}`)}>{t.bi(KIND[camera.kind])}</span>
        <AudioMark camera={camera} />
        <Spacer />
        <IconButton icon={Star} className={cx(favorite && 'cam-fav-on')} active={favorite} label={favorite ? t('Aus Favoriten entfernen', 'Remove from favourites') : t('Als Favorit merken', 'Add to favourites')} onClick={() => toggleCameraFavorite(camera.id, !favorite)} data-cam="favorite" />
        <IconButton icon={MapPin} label={t('Auf Karte zeigen', 'Show on map')} onClick={() => showCameraOnMap(camera)} />
        <IconButton icon={LayoutGrid} label={t('Zur Kamerawand hinzufügen', 'Add to camera wall')} disabled={camera.kind === 'external'} onClick={() => addToWall(camera.id, camera.name)} />
        <IconButton icon={ScanEye} label={cvTip} active={cvOn} disabled={!allowed} onClick={() => setCvActive(camera.id, !cvOn)} data-cam="cv" />
        <IconButton icon={PictureInPicture2} label={pipTip ?? (pip.active ? t('Bild-in-Bild beenden', 'Leave picture-in-picture') : t('Bild-in-Bild', 'Picture-in-picture'))} active={pip.active} disabled={!!pipTip} onClick={pip.toggle} />
        <IconButton icon={Fullscreen} label={t('Vollbild', 'Fullscreen')} disabled={!fs.supported || camera.kind === 'external'} onClick={fs.toggle} data-cam="fullscreen" />
        <IconButton icon={RefreshCw} label={t('Status neu prüfen', 'Re-check status')} loading={checking} onClick={recheck} />
        <MenuButton iconOnly icon={MoreHorizontal} label={t('Weitere Aktionen', 'More actions')} placement="bottom-end" items={() => cameraMenu(camera, favorite, { open: false })} />
      </div>

      {camera.presets && camera.presets.length > 1 && (
        <div className="cam-win-presets">
          <span className="ui-caps ui-faint">{t('Blickrichtung', 'View')}</span>
          <Segmented size="sm" label={t('Blickrichtung', 'View')} value={preset} onChange={setPreset} options={camera.presets.map((p, i) => ({ value: p.id, label: String(i + 1), title: p.id }))} />
        </div>
      )}

      <TelemetryGrid label={t('Angaben zur Kamera', 'Camera details')} items={items} />

      <div className="cam-win-source">
        <span className="ui-caps ui-faint">{t('Lizenz', 'Licence')}</span>
        <span className="cam-win-license ui-selectable">{camera.license || t('Lizenz nicht angegeben', 'Licence not stated')}</span>
        <Button size="sm" variant="ghost" icon={ExternalLink} disabled={!camera.pageUrl} onClick={() => void openExternal(camera.pageUrl)}>{t('Seite des Betreibers', "Operator's site")}</Button>
      </div>

      {camera.duplicateOf && <DuplicateNote shownId={camera.duplicateOf} note={camera.alternativeNote} />}
      {!!camera.alternatives?.length && <Alternatives list={camera.alternatives} />}

      <CvPanel
        locked={lockReason} lockKind={lock?.kind} active={cvOn} onActive={(on) => setCvActive(camera.id, on)} analysis={analysis}
        basis={permission.basis} frame={permission.frame} element={frame} license={camera.license} source={sourceName(camera.sourceId)}
      />
      <CamDialogs />
    </div>
  );
}

/** Diese Kamera ist eine ausgeblendete Dublette; die Liste und die Karte zeigen eine andere Quelle derselben Kamera. */
function DuplicateNote({ shownId, note }: { shownId: string; note?: Bi }) {
  const t = useT();
  const shown = cameraById(shownId);
  return (
    <div className="cam-win-dupe" role="note" data-cam="duplicate-of">
      <span>{t('Als Dublette ausgeblendet. Liste und Karte zeigen dieselbe Kamera aus einer anderen Quelle:', 'Hidden as a duplicate. List and map show the same camera from another source:')}</span>
      <Button size="sm" variant="ghost" icon={PanelTopOpen} onClick={() => openCamera(shownId)}>{shown ? `${shown.name} · ${shown.operator}` : shownId}</Button>
      {note && <p className="cam-win-note" data-cam="alternative-note"><b>{t('Warum nur weitere Quelle:', 'Why only a further source:')}</b> {t.bi(note)}</p>}
    </div>
  );
}

/** Grund der Zusammenführung ohne die Begründung der Variante, die `dedupe.ts` angehängt hat (sie steht eigens darunter) */
function mergeReason(reason: Bi, note: Bi | undefined, locale: 'de' | 'en'): string {
  const text = reason[locale];
  const tail = note ? `; ${note[locale]}` : '';
  return tail && text.endsWith(tail) ? text.slice(0, -tail.length) : text;
}

/** Weitere Quellen derselben Kamera (Dubletten), mit dem Grund der Zusammenführung; jede bleibt einzeln erreichbar. */
function Alternatives({ list }: { list: CameraAlternative[] }) {
  const t = useT();
  return (
    <section className="cam-win-alts" aria-label={t('Weitere Quellen derselben Kamera', 'Other sources of the same camera')} data-cam="alternatives">
      <h3 className="ui-caps ui-faint">{t(`Weitere Quelle${list.length === 1 ? '' : 'n'} derselben Kamera (${list.length})`, `Other source${list.length === 1 ? '' : 's'} of the same camera (${list.length})`)}</h3>
      <ul>
        {list.map((a) => {
          const variant = cameraById(a.id);
          const loaded = !!variant;
          const note = variant?.alternativeNote;
          return (
            <li key={a.id} className="cam-win-alt">
              <div className="cam-win-alt-main">
                <span className="cam-win-alt-name ui-truncate">{a.name}</span>
                <span className="cam-win-alt-meta">{[a.operator, t.bi(KIND[a.kind])].filter(Boolean).join(' · ')}</span>
                <span className="cam-win-alt-why">{t('Zusammengeführt:', 'Merged:')} {mergeReason(a.reason, note, t.locale.startsWith('en') ? 'en' : 'de')}</span>
                {note && <span className="cam-win-alt-note" data-cam="alternative-note">{t('Nur weitere Quelle, weil', 'Only a further source because')}: {t.bi(note)}</span>}
              </div>
              {loaded && <IconButton size="sm" icon={PanelTopOpen} label={t(`„${a.name}“ aus dieser Quelle öffnen`, `Open “${a.name}” from this source`)} onClick={() => openCamera(a.id)} />}
              <IconButton size="sm" icon={ExternalLink} label={t('Seite dieser Quelle öffnen', "Open this source's page")} disabled={!a.pageUrl} onClick={() => void openExternal(a.pageUrl)} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
