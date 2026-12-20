/**
 * Erkennungsrahmen über einem Kamerabild: Rahmen, Beschriftungen und Spuren, sonst nichts. Zustand, Zähler und Fehler zeigt die
 * Leiste unter dem Bild (`DetectionBar`), weil die Live-Erkennung auf Playern die Fensterpixel der Bildfläche analysiert und alles
 * darin mitnähme. Die Überlagerung nimmt keine Zeigereingaben an.
 *
 * Bezugsfläche der Rahmen je nach Bildherkunft (`AnalysisResult.via`):
 * - element/core: das `<img>`/`<video>`; die Lage rechnet `placeBox` aus Quellgröße und `object-fit` um (auch im Vollbild).
 * - window: genau der erfasste Ausschnitt, also der sichtbare Teil des Players in der Bildfläche `[data-cam-view]`, `fit: 'fill'`.
 * - live-thumbnail: das Video im Player (Livestreams 16:9, eingepasst); das Vorschaubild wird darauf gelegt wie `cover`, so fallen
 *   die schwarzen Balken des 4:3-Vorschaubilds weg. Die Rahmen gehören zu diesem älteren Bild und sind deshalb gestrichelt.
 * - still: das Standbild des Anbieters eingepasst in den Player, ebenfalls gestrichelt.
 */
import './cv.css';
import { useLayoutEffect, useRef, useState } from 'react';
import { useT } from '@/core/i18n';
import { useCustom, useSetting } from '@/core/settings';
import { cx } from '@/ui';
import { CLASS_COLOR, type Analysis } from './analysis';
import { contentRect, CV_CLASSES, measureView, placeBox, type FrameElement, type FrameVia, type View } from './logic';
import { playerIn, visibleRect } from './logic/region';
import { TrackTrails, useTracks } from './Tracks';

interface Geometry { view: View; dx: number; dy: number }

const sameGeo = (a: Geometry | null, b: Geometry | null) => !!a && !!b && a.dx === b.dx && a.dy === b.dy && a.view.width === b.view.width && a.view.height === b.view.height
  && a.view.fit === b.view.fit && a.view.position?.x === b.view.position?.x && a.view.position?.y === b.view.position?.y;

/** Seitenverhältnis, in dem YouTube-Livestreams laufen; der Player passt das Video darin ein */
const LIVE_VIDEO = { width: 16, height: 9 };

/** Lage der Bezugsfläche relativ zur Überlagerung `host`, oder null, solange es keine gibt. */
export function measureGeometry(host: HTMLElement, element: FrameElement | null, via: FrameVia | undefined): Geometry | null {
  const b = host.getBoundingClientRect();
  // Bild oder Video selbst analysiert (auch über den Kern): Lage über object-fit
  if (element && via !== 'window') {
    if (!element.isConnected) return null;
    const a = element.getBoundingClientRect();
    return { view: measureView(element), dx: a.left - b.left + element.clientLeft, dy: a.top - b.top + element.clientTop };
  }
  const stage = host.closest('[data-cam-view]') ?? host.parentElement;
  const target = element ?? playerIn(stage);
  if (!target || !target.isConnected) return null;
  if (via === 'window' || !via) {
    // Wie die Erfassung: der sichtbare Teil des Players in der Bildfläche (bzw. des Videos selbst)
    const r = visibleRect(target, element ? null : stage);
    return r ? { view: { width: r.width, height: r.height, fit: 'fill' }, dx: r.left - b.left, dy: r.top - b.top } : null;
  }
  const p = target.getBoundingClientRect();
  if (p.width < 1 || p.height < 1) return null;
  if (via === 'live-thumbnail') {
    const video = contentRect(LIVE_VIDEO, { width: p.width, height: p.height, fit: 'contain' });
    return { view: { width: video.w, height: video.h, fit: 'cover' }, dx: p.left - b.left + video.x, dy: p.top - b.top + video.y };
  }
  return { view: { width: p.width, height: p.height, fit: 'contain' }, dx: p.left - b.left, dy: p.top - b.top };
}

/**
 * Misst die Bezugsfläche bei jedem Ergebnis, jeder Größenänderung (auch Vollbild) und beim Verschieben neu. Bei der
 * Fenstererfassung zählt nur der sichtbare Teil; deshalb auch bei Bewegungen der Seite (Scrollen, verschobene Fenster).
 */
function useGeometry(root: React.RefObject<HTMLDivElement | null>, element: FrameElement | null, via: FrameVia | undefined, on: boolean, tick: unknown): Geometry | null {
  const [geo, setGeo] = useState<Geometry | null>(null);
  useLayoutEffect(() => {
    const host = root.current;
    if (!on || !host) { setGeo(null); return; }
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      const next = measureGeometry(host, element, via);
      setGeo((old) => (sameGeo(old, next) ? old : next));
    };
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read); };
    read();
    const ro = new ResizeObserver(later);
    ro.observe(host);
    const target = element ?? playerIn(host.closest('[data-cam-view]') ?? host.parentElement);
    if (target) ro.observe(target);
    const events = ['load', 'loadedmetadata', 'resize'];
    if (element) events.forEach((name) => element.addEventListener(name, later));
    document.addEventListener('fullscreenchange', later);
    window.addEventListener('resize', later);
    // Verschobene Fenster und gescrollte Bereiche ändern den sichtbaren Teil, ohne die Größe zu ändern
    window.addEventListener('scroll', later, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      if (element) events.forEach((name) => element.removeEventListener(name, later));
      document.removeEventListener('fullscreenchange', later);
      window.removeEventListener('resize', later);
      window.removeEventListener('scroll', later, { capture: true });
    };
  }, [root, element, via, on, tick]);
  return geo;
}

export interface DetectionOverlayProps {
  element: FrameElement | null;
  analysis: Analysis;
}

/** Rahmen, Beschriftungen und Spuren. Liegt in der Bildfläche der Kamera (`[data-cam-view]`), über Bild oder Player. */
export function DetectionOverlay({ element, analysis }: DetectionOverlayProps) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const { result, error } = analysis;
  const via = result?.via;
  const geo = useGeometry(root, element, via, analysis.on && !!result, result);
  const showBoxes = useSetting('cv.showBoxes');
  const showTracks = useCustom('cv.showTracks', true);
  // Spuren nur bei laufendem Bild: Fensterpixel eines Players oder Video
  const live = via === 'window' || (via === 'element' && element instanceof HTMLVideoElement);
  const tracks = useTracks(result?.detections ?? null, analysis.resultAt, analysis.on && showBoxes && showTracks && live);
  if (!analysis.on) return null;

  // Rahmen eines älteren Bildes über einem laufenden Player (Vorschaubild, Standbild des Anbieters) sehen anders aus
  const late = via === 'live-thumbnail' || via === 'still';
  const boxes = showBoxes && result && geo
    ? result.detections.flatMap((d, i) => {
      const box = placeBox(d.box, result.source, geo.view);
      if (!box) return [];
      const name = CV_CLASSES.find((c) => c.id === d.cls);
      const tagInside = geo.dy + box.y < 15;
      return [(
        <div
          key={i} className={cx('cv-box', tagInside && 'is-in')} data-cv-box={d.cls}
          style={{ left: geo.dx + box.x, top: geo.dy + box.y, width: box.w, height: box.h, '--c': CLASS_COLOR[d.cls] } as React.CSSProperties}
        >
          <span className="cv-tag">{(name ? t.bi(name) : d.cls).toUpperCase()} · {Math.round(d.confidence * 100)}&nbsp;%</span>
        </div>
      )];
    })
    : null;

  return (
    <div
      ref={root} className={cx('cv-overlay', late && 'is-late')} aria-hidden
      data-cv-state={error ? 'error' : analysis.loading ? 'loading' : result ? 'ok' : analysis.state} data-cv-via={via ?? 'none'}
    >
      {showBoxes && showTracks && result && geo && <TrackTrails tracks={tracks} source={result.source} view={geo.view} dx={geo.dx} dy={geo.dy} />}
      {boxes}
    </div>
  );
}
