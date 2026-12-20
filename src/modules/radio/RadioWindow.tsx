/**
 * Fenster `radio`: ein Sender der Ebene „Weltradio“. Öffnet sich beim Klick auf der Karte (`LayerDef.inspector`) mit dem
 * Kartenobjekt `{ item }`. Ton gibt es erst nach „Abspielen“; vor/zurück schaltet über die Sender im Kartenausschnitt.
 * Pflichtangaben: Link zur Seite des Senders und „Quelle: Radio Browser“.
 */
import './radio.css';
import { useMemo } from 'react';
import { Crosshair, ExternalLink, Play, Radio, RadioTower, SkipBack, SkipForward, Square } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtAgo, fmtBytes, fmtCoord, fmtDateTime, fmtNum, fmtTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { useWindows } from '@/core/store';
import type { GeoItem } from '@/core/types';
import { BlockedState, Button, EmptyState, Icon, IconButton, KeyValue, ProvenanceMark, SourceStamp, Tooltip, useNow, type KeyValueItem } from '@/ui';
import {
  CATEGORY_COLOR, formatText, placeText, radioSupported, stationOf, tunerStations, useRadioPlayer, useRadioView, type RadioStation,
} from './logic';
import { CategoryTag, ErrorNotice, lookOf, NowPlaying, StatusLine, VolumeControl } from './parts';
import { DIRECTORY_URL, isActive, itemOf, listen, showRadio, showStation, step, stop } from './state';

const SOURCE_ID = 'radio-browser';

function Running({ startedAt, bytes }: { startedAt: number; bytes: number }) {
  const t = useT();
  const now = useNow(5000);
  return (
    <span className="rd-run ui-mono" data-rd="running">
      {t(`seit ${fmtTime(startedAt)}`, `since ${fmtTime(startedAt)}`)} · {fmtAgo(startedAt, now).replace(/^vor /, '')} · {fmtBytes(bytes)} {t('empfangen', 'received')}
    </span>
  );
}

export default function RadioWindow({ windowId, props }: { windowId: string; props: unknown }) {
  const t = useT();
  const item = (props as { item?: GeoItem } | null)?.item ?? null;
  const station = stationOf(item);
  const player = useRadioPlayer();
  const view = useRadioView((s) => s.view);
  const tuner = useMemo(() => tunerStations(view), [view]);

  if (!station || !item) {
    return (
      <EmptyState
        icon={Radio} title={t('Kein Sender', 'No station')}
        detail={t('Dieses Fenster gehört zu keinem Sender der Ebene „Weltradio“. Bitte den Sender auf der Karte erneut anklicken.', 'This window does not belong to a station of the “World radio” layer. Please click the station on the map again.')}
        actions={<Button icon={Radio} onClick={showRadio}>{t('Weltradio zeigen', 'Show world radio')}</Button>}
      />
    );
  }

  const current = player.station?.uuid === station.uuid;
  const look = lookOf(player, t, station.uuid);
  const active = current && isActive(player.status);
  const other = !current && player.station && isActive(player.status) ? player.station : null;
  const supported = radioSupported();
  const at = tuner.findIndex((s) => s.uuid === station.uuid);
  const category = station.categories[0] ?? 'other';
  const license = registry.sources.get(SOURCE_ID)?.license;

  /** Vor/zurück: Nachbar im Tuner spielen, das Fenster zeigt ihn dann */
  const go = (dir: 1 | -1) => {
    const next = step(dir, station.uuid);
    if (next) useWindows.getState().update(windowId, { props: { item: itemOf(next, view?.fetchedAt) } });
  };
  const play = (s: RadioStation) => listen(s);
  const noTuner = t('Keine Sender im Kartenausschnitt: Ebene „Weltradio“ einschalten oder die Karte verschieben', 'No stations in the map view: switch on the “World radio” layer or move the map');

  const facts: KeyValueItem[] = [
    {
      label: t('Format', 'Format'), mono: true,
      value: <>{formatText(station)}{current && player.format && <span className="ui-faint"> · {t(`spielt als ${player.format.toUpperCase()}`, `playing as ${player.format.toUpperCase()}`)}</span>}</>,
    },
    { label: t('Sprache', 'Language'), value: station.languages.length ? station.languages.join(', ') : null },
    {
      label: t('Rubrik', 'Category'),
      value: (
        <span className="rd-facts-cats">
          {station.categories.map((c) => <CategoryTag key={c} category={c} />)}
          <ProvenanceMark kind="derived" hideLabel />
        </span>
      ),
    },
    { label: t('Schlagwörter', 'Tags'), value: station.tags.length ? <span className="ui-selectable">{station.tags.slice(0, 14).join(', ')}{station.tags.length > 14 ? ' …' : ''}</span> : null },
    {
      label: t('Beliebtheit', 'Popularity'),
      value: (
        <span className="ui-mono">
          {t(`${fmtNum(station.clicks)} ${station.clicks === 1 ? 'Abruf' : 'Abrufe'} in 24 h · ${fmtNum(station.votes)} ${station.votes === 1 ? 'Stimme' : 'Stimmen'}`,
            `${fmtNum(station.clicks)} ${station.clicks === 1 ? 'play' : 'plays'} in 24 h · ${fmtNum(station.votes)} ${station.votes === 1 ? 'vote' : 'votes'}`)}
        </span>
      ),
    },
    {
      label: t('Geprüft', 'Checked'),
      value: station.lastCheckOkAt ? <span className="ui-mono">{fmtDateTime(station.lastCheckOkAt)} <span className="ui-faint">{t('vom Verzeichnis', 'by the directory')}</span></span> : null,
    },
    ...(current && player.streamHost ? [{ label: t('Ton von', 'Sound from'), mono: true, value: player.streamHost, copy: player.streamHost }] : []),
    ...(current && player.icyName && player.icyName !== station.name ? [{ label: t('Name laut Sender', 'Name per station'), value: <span className="ui-selectable">{player.icyName}</span> }] : []),
    {
      label: t('Standort', 'Location'),
      value: <span className="rd-facts-loc"><span className="ui-mono">{fmtCoord(station.lat, station.lon, 3)}</span><ProvenanceMark kind="unconfirmed" hideLabel /></span>,
    },
  ];

  return (
    <div className="rd-win" data-rd="window" data-uuid={station.uuid} data-current={current || undefined}>
      <header className="rd-win-head">
        <span className="rd-win-icon" style={{ color: CATEGORY_COLOR[category] }}><Icon icon={RadioTower} size="lg" /></span>
        <div className="rd-win-title">
          <strong className="ui-selectable" data-rd="name">{station.name}</strong>
          <span className="ui-dim ui-truncate">{placeText(station) || t('Ort nicht angegeben', 'Place not given')}{station.countryCode ? ` · ${station.countryCode}` : ''}</span>
        </div>
      </header>

      <div className="rd-win-state">
        <StatusLine look={look} state={player} />
        {current && player.status === 'playing' && player.startedAt && <Running startedAt={player.startedAt} bytes={player.receivedBytes} />}
      </div>

      {other && (
        <p className="rd-hint" data-rd="other">
          {t('Es spielt gerade', 'Now playing')} <b>{other.name}</b>. {t('„Abspielen“ schaltet hierher um; der andere Strom wird geschlossen.', '“Play” switches here; the other stream is closed.')}
        </p>
      )}
      {current && player.error && (player.status === 'error' || player.error.kind === 'replaced') && (
        <ErrorNotice error={player.error} onRetry={() => play(station)} onNext={tuner.length ? () => go(1) : undefined} />
      )}
      {current && (active || player.title) && <NowPlaying title={player.title} />}

      {supported ? (
        <div className="rd-transport" role="group" aria-label={t('Wiedergabe', 'Playback')}>
          <IconButton icon={SkipBack} label={tuner.length ? t('Vorheriger Sender in der Nähe', 'Previous station nearby') : noTuner} disabled={!tuner.length} onClick={() => go(-1)} data-rd="prev" />
          {active
            ? <Button icon={Square} onClick={stop} data-rd="stop">{t('Stopp', 'Stop')}</Button>
            : <Button variant="primary" icon={Play} onClick={() => play(station)} data-rd="play">{t('Abspielen', 'Play')}</Button>}
          <IconButton icon={SkipForward} label={tuner.length ? t('Nächster Sender in der Nähe', 'Next station nearby') : noTuner} disabled={!tuner.length} onClick={() => go(1)} data-rd="next" />
          <VolumeControl state={player} />
        </div>
      ) : (
        <BlockedState compact title={t('Wiedergabe hier nicht möglich', 'Playback not possible here')} detail={t('Diesem Fenster fehlt MediaSource für MP3 und AAC.', 'This window lacks MediaSource for MP3 and AAC.')} />
      )}
      <p className="rd-tuner-note">
        {tuner.length
          ? at >= 0
            ? t(`Tuner: ${fmtNum(at + 1)} von ${fmtNum(tuner.length)} Sendern im Kartenausschnitt (nächste zur Kartenmitte zuerst)`, `Tuner: ${fmtNum(at + 1)} of ${fmtNum(tuner.length)} stations in the map view (nearest to the map centre first)`)
            : t(`Tuner: ${fmtNum(tuner.length)} Sender im Kartenausschnitt (nächste zur Kartenmitte zuerst); dieser liegt außerhalb`, `Tuner: ${fmtNum(tuner.length)} stations in the map view (nearest to the map centre first); this one is outside`)
          : noTuner + '.'}
      </p>

      <KeyValue items={facts} />

      <div className="rd-win-links">
        {station.homepage
          ? <Button size="sm" icon={ExternalLink} onClick={() => void openExternal(station.homepage!)} data-rd="homepage">{t('Seite des Senders', "Station's website")}</Button>
          : <Tooltip content={t('Das Verzeichnis nennt keine Seite des Senders.', 'The directory lists no website for this station.')}><span className="rd-nolink" tabIndex={0}>{t('Keine Seite angegeben', 'No website given')}</span></Tooltip>}
        <IconButton size="sm" variant="outline" icon={Crosshair} label={t('Auf der Karte zeigen', 'Show on the map')} onClick={() => showStation(station)} />
        <IconButton size="sm" variant="outline" icon={Radio} label={t('Panel „Weltradio“ zeigen', 'Show the “World radio” panel')} onClick={showRadio} />
      </div>

      <footer className="rd-win-foot" data-rd="credit">
        <span className="rd-foot-src">{t('Quelle', 'Source')}: <SourceStamp source="Radio Browser" onOpen={() => void openExternal(DIRECTORY_URL)} fetchedAt={item.fetchedAt} /></span>
        <span>{t('Programm und Ton: der jeweilige Sender.', 'Programme and sound: the respective station.')}{license ? ` ${t('Lizenz', 'Licence')}: ${license}.` : ''}</span>
        <span className="ui-faint">{t('Standort, Sprache und Schlagwörter tragen Nutzer des Verzeichnisses ein, sie sind nicht geprüft. Beim Abspielen sehen Radio Browser und der Sender die IP-Adresse dieses Rechners.', 'Location, language and tags are entered by directory users and not verified. During playback Radio Browser and the station see this computer’s IP address.')}</span>
      </footer>
    </div>
  );
}
