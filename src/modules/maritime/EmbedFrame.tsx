/**
 * Offiziell eingebettete Schiffskarte von VesselFinder (Betriebsart „Einbettung", Anforderung 15).
 *
 * Isolation: Geladen wird nur die eigene Seite `public/embed/vesselfinder.html` in einem Rahmen mit
 * `sandbox="allow-scripts allow-popups"`. Ohne `allow-same-origin` laufen die Seite und das Skript des Anbieters in einem
 * eigenen, leeren Ursprung: kein Zugriff auf die App, ihren Speicher oder ihre Daten. Die App liest nichts aus der Karte.
 * Einziger Rückweg sind feste Kennwörter per `postMessage` (Zustand der Einbettung), die hier nach Absender und Wortlaut geprüft werden.
 *
 * Geladen wird erst nach Zustimmung (IP-Adresse und Browserdaten gehen an VesselFinder) und nur, wenn die Quelle
 * `vesselfinder-embed` im Quellenmanager nicht abgeschaltet ist.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, MapPinned, RefreshCw, ShieldCheck, Ship } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { useT } from '@/core/i18n';
import { BlockedState, Button, ErrorState, Icon, LoadingState, useVisible } from '@/ui';
import { embedConfig, setEmbedConsent, VESSELFINDER, type EmbedConfig } from './logic';
import { chooseMode, useSeaUi } from './state';

type FrameState = 'loading' | 'frame-written' | 'loaded' | 'script-failed' | 'timeout';
const STATES: readonly string[] = ['frame-written', 'loaded', 'script-failed'];
/** So lange darf das Skript des Anbieters brauchen, bevor der Rahmen als nicht geladen gilt */
const TIMEOUT_MS = 20_000;

function useSizeOf(ref: React.RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) }));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/** Zustimmung vor dem ersten Laden */
function Consent({ config }: { config: EmbedConfig }) {
  const t = useT();
  return (
    <div className="sea-consent" role="group" aria-label={t('Zustimmung zur eingebetteten Karte', 'Consent for the embedded map')} data-sea="consent">
      <header><Icon icon={ShieldCheck} /><strong>{t('Eingebettete Schiffskarte von VesselFinder', 'Embedded vessel map by VesselFinder')}</strong></header>
      <p className="sea-consent-region">{t('Revier', 'Area')}: <b>{t.bi(config.title)}</b></p>
      <p>{t.bi(config.terms)}</p>
      <p className="sea-consent-why">
        {t('Für deutsche und dänische Gewässer gibt es keine freie Quelle für AIS-Positionen. Deshalb zeigt GOTHAM hier die offizielle Karte des Anbieters statt eigener Symbole.',
          'There is no free source of AIS positions for German and Danish waters. GOTHAM therefore shows the provider’s official map here instead of its own symbols.')}
      </p>
      <div className="sea-consent-actions">
        <Button variant="primary" icon={Ship} onClick={() => setEmbedConsent(true)} data-sea="consent-yes">{t('Zustimmen und Karte laden', 'Agree and load the map')}</Button>
        <Button icon={MapPinned} onClick={() => chooseMode('native')}>{t('Ohne Einbettung weiter', 'Continue without the embed')}</Button>
        <Button variant="ghost" icon={ExternalLink} onClick={() => void openExternal(config.docsUrl)}>{t('Seite des Anbieters', 'Provider site')}</Button>
      </div>
      <p className="sea-consent-foot">{t('Die Zustimmung lässt sich in der Seitenleiste jederzeit widerrufen.', 'Consent can be withdrawn in the side panel at any time.')}</p>
    </div>
  );
}

export function EmbedFrame({ config }: { config: EmbedConfig }) {
  const t = useT();
  // unsichtbar (neben einem maximierten Bereich): Rahmen aushängen, damit nichts weiterlädt
  const [wrap, visible] = useVisible<HTMLDivElement>();
  const size = useSizeOf(wrap);
  const frame = useRef<HTMLIFrameElement>(null);
  const reload = useSeaUi((s) => s.embedReload);
  const [state, setState] = useState<FrameState>('loading');

  const bigEnough = size.w >= config.minWidth && size.h >= config.minHeight;
  // Höhe in Pixeln mitgeben (das Skript des Anbieters wertet Prozent nicht aus); auf 20 px gerundet, damit Ziehen am Splitter nicht dauernd neu lädt
  const height = Math.max(config.minHeight, Math.floor(size.h / 20) * 20);
  const src = useMemo(
    () => (config.region ? embedConfig(config.region, { height: String(height), names: config.vars.names }) : embedConfig(config.center, { height: String(height), names: config.vars.names })).pageUrl,
    // Region, Mittelpunkt und Höhe bestimmen die Adresse
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [config.region?.id, config.center.lat, config.center.lon, config.center.zoom, config.vars.names, height],
  );
  const show = config.enabled && config.consent && bigEnough && visible;
  const key = `${src}#${reload}`;

  // Zustand der Einbettung: nur feste Kennwörter aus genau diesem Rahmen
  useEffect(() => {
    if (!show) return;
    setState('loading');
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const d = e.data as { source?: unknown; provider?: unknown; state?: unknown } | null;
      if (!d || d.source !== 'gotham-embed' || d.provider !== 'vesselfinder' || typeof d.state !== 'string' || !STATES.includes(d.state)) return;
      setState((prev) => (prev === 'loaded' && d.state === 'frame-written' ? prev : (d.state as FrameState)));
    };
    window.addEventListener('message', onMessage);
    const timer = setTimeout(() => setState((s) => (s === 'loading' ? 'timeout' : s)), TIMEOUT_MS);
    return () => { window.removeEventListener('message', onMessage); clearTimeout(timer); };
  }, [show, key]);

  let body: React.ReactNode;
  if (!config.enabled) {
    body = <BlockedState title={t('Einbettung abgeschaltet', 'Embed switched off')} detail={t('Die Quelle „VesselFinder (Einbettung)“ ist im Quellenmanager abgeschaltet. Es wird nichts geladen.', 'The source “VesselFinder (embed)” is switched off in the source manager. Nothing is loaded.')} />;
  } else if (!config.consent) {
    body = <Consent config={config} />;
  } else if (size.w > 0 && !bigEnough) {
    body = <BlockedState title={t('Fläche zu klein für die Einbettung', 'Area too small for the embed')} detail={t(`Der Anbieter verlangt mindestens ${config.minWidth} × ${config.minHeight} px, verfügbar sind ${size.w} × ${size.h} px. Bitte den Kartenbereich vergrößern.`, `The provider requires at least ${config.minWidth} × ${config.minHeight} px, available are ${size.w} × ${size.h} px. Please enlarge the map area.`)} />;
  } else if (!visible) {
    body = null;   // unsichtbar: Rahmen ausgehängt, es wird nichts geladen
  } else {
    body = (
      <>
        <iframe
          key={key} ref={frame} src={src} className="sea-embed-frame" data-sea="embed-frame" data-state={state}
          title={t(`VesselFinder, eingebettete Schiffskarte: ${t.bi(config.title)}`, `VesselFinder, embedded vessel map: ${t.bi(config.title)}`)}
          sandbox="allow-scripts allow-popups" referrerPolicy="origin" loading="eager" allow=""
        />
        {state === 'loading' && <div className="sea-embed-cover"><LoadingState title={t('Karte von VesselFinder wird geladen', 'Loading the VesselFinder map')} detail={t.bi(config.title)} /></div>}
        {(state === 'script-failed' || state === 'timeout') && (
          <div className="sea-embed-cover" data-sea="embed-failed">
            <ErrorState
              title={t('Abruf fehlgeschlagen', 'Request failed')}
              detail={state === 'script-failed'
                ? t('Das Skript des Anbieters (www.vesselfinder.com/aismap.js) wurde nicht geladen. Keine Verbindung, vom Netz gesperrt oder vom Anbieter abgelehnt.', 'The provider script (www.vesselfinder.com/aismap.js) was not loaded. No connection, blocked by the network or refused by the provider.')
                : t(`Die Einbettung hat sich nach ${TIMEOUT_MS / 1000} s nicht gemeldet. Ob die Karte lädt, ist unbekannt.`, `The embed did not report after ${TIMEOUT_MS / 1000} s. Whether the map loads is unknown.`)}
              onRetry={() => useSeaUi.setState((s) => ({ embedReload: s.embedReload + 1 }))}
            />
          </div>
        )}
      </>
    );
  }

  return (
    <div className="sea-embed" ref={wrap} data-sea="embed" data-state={show ? state : !config.enabled ? 'disabled' : !config.consent ? 'consent' : !bigEnough ? 'too-small' : 'hidden'}>
      {body}
    </div>
  );
}

/** Zeile über der Einbettung: Was hier zu sehen ist, von wem, und wie man zurückkommt */
export function EmbedBar({ config }: { config: EmbedConfig }) {
  const t = useT();
  return (
    <div className="sea-embed-bar" data-sea="embed-bar">
      <span className="sea-embed-tag">{t('EINGEBETTETE KARTE', 'EMBEDDED MAP')}</span>
      <strong>{t.bi(config.title)}</strong>
      <span className="sea-embed-by">{t('Inhalt, Daten und Werbung: VesselFinder. GOTHAM liest nichts aus der Karte.', 'Content, data and ads: VesselFinder. GOTHAM reads nothing from the map.')}</span>
      <span className="ui-spacer" />
      {config.consent && config.enabled && (
        <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => useSeaUi.setState((s) => ({ embedReload: s.embedReload + 1 }))} tooltip={t('Eingebettete Karte neu laden', 'Reload the embedded map')}>{t('Neu laden', 'Reload')}</Button>
      )}
      <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => void openExternal(VESSELFINDER.docsUrl)} tooltip={VESSELFINDER.docsUrl}>VesselFinder</Button>
      <Button size="sm" icon={MapPinned} onClick={() => chooseMode('native')} data-sea="to-native" tooltip={t('Eigene Karte mit nativen Symbolen zeigen (nur finnische Gewässer haben Daten)', 'Show the own map with native symbols (only Finnish waters have data)')}>{t('Eigene Karte', 'Own map')}</Button>
    </div>
  );
}
