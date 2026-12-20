/**
 * Weltradio: gemeinsame Aktionen von Fenster, Panel und Befehlen. Hörbar wird nur, was ein Klick oder eine Taste startet
 * (`listen`). Die Logik wird nur über `./logic` benutzt.
 */
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { setLayer } from '@/core/layer-runtime';
import { getCustom, setCustom, useCustom } from '@/core/settings';
import { activeView, openView, openWindow, toast, useMap, useUi } from '@/core/store';
import {
  radioPlayer, RADIO_LAYER, stationItem, stepStation, tunerStations, useRadioView,
  type RadioStation, type RadioStatus,
} from './logic';

/** Panel-Kennung (Ansichtsauswahl, `panel:focus`) */
export const RADIO_PANEL = 'radio';
/** Seite des Verzeichnisses (Pflichtangabe „Radio Browser“) */
export const DIRECTORY_URL = 'https://www.radio-browser.info/';

/* ── Einstellung: stumm starten ───────────────────────────────────────── */
/** Freier Schlüssel der Einstellungen; Standard: Ton an, sobald der Nutzer abspielt */
export const START_MUTED_KEY = 'radio.startMuted';
export const startMuted = (): boolean => getCustom<boolean>(START_MUTED_KEY, false);
export const useStartMuted = (): boolean => useCustom<boolean>(START_MUTED_KEY, false);
export const setStartMuted = (on: boolean): void => setCustom(START_MUTED_KEY, on);

/* ── Wiedergabe ───────────────────────────────────────────────────────── */
const ACTIVE: readonly RadioStatus[] = ['connecting', 'buffering', 'playing', 'reconnecting'];
/** Verbindung offen oder im Aufbau */
export const isActive = (status: RadioStatus): boolean => ACTIVE.includes(status);

/** Stumm, das der Nutzer vor dem Start selbst gewählt hat; gilt nur für den nächsten Start */
let presetMute: boolean | null = null;

/**
 * Spielt einen Sender. Nur aus einem Klick oder einer Taste aufrufen. Ein neuer Start ist hörbar, außer die Einstellung
 * „stumm starten“ ist an oder der Nutzer hat vorher selbst stumm geschaltet; ein Wechsel während der Wiedergabe behält Stumm.
 * Den alten Strom schließt die Wiedergabe selbst, bevor sie den neuen öffnet.
 */
export function listen(station: RadioStation): void {
  const player = radioPlayer();
  if (!isActive(player.getState().status)) player.setMuted(presetMute ?? startMuted());
  presetMute = null;
  void player.play(station);
}

/** Abspielen oder Stoppen; ohne gewählten Sender der nächste zur Kartenmitte */
export function togglePlay(): void {
  const player = radioPlayer();
  const s = player.getState();
  if (isActive(s.status)) return player.stop();
  const station = s.station ?? tunerStations()[0];
  if (!station) {
    toast('info', tr('Keine Sender im Kartenausschnitt. Die Ebene „Weltradio“ einschalten oder die Karte verschieben.', 'No stations in the map view. Switch on the “World radio” layer or move the map.'));
    return;
  }
  listen(station);
}

export function stop(): void {
  radioPlayer().stop();
}

/**
 * Nächster (1) oder vorheriger (-1) Sender im Tuner, ausgehend von `fromUuid` (Standard: der laufende). Tuner: die Sender
 * im Kartenausschnitt, nächste zur Kartenmitte zuerst. Rückgabe: der neue Sender, null ohne Sender im Ausschnitt.
 */
export function step(dir: 1 | -1, fromUuid?: string | null): RadioStation | null {
  const from = fromUuid === undefined ? radioPlayer().getState().station?.uuid : fromUuid;
  const next = stepStation(from, dir);
  if (!next) {
    toast('info', tr('Keine Sender im Kartenausschnitt für den Tuner.', 'No stations in the map view for the tuner.'));
    return null;
  }
  listen(next);
  return next;
}

export function toggleMute(): void {
  const player = radioPlayer();
  const s = player.getState();
  player.setMuted(!s.muted);
  if (!isActive(s.status)) presetMute = !s.muted;
}

/** Wer die Lautstärke aufdreht, will Ton hören: hebt Stumm auf */
export function setVolume(v: number): void {
  const player = radioPlayer();
  player.setVolume(v);
  if (v > 0 && player.getState().muted) player.setMuted(false);
  if (!isActive(player.getState().status) && v > 0) presetMute = false;
}

/* ── Fenster, Panel, Karte ────────────────────────────────────────────── */
/** Kartenobjekt eines Senders mit dem Abrufzeitpunkt der Ansicht */
export const itemOf = (station: RadioStation, fetchedAt = useRadioView.getState().view?.fetchedAt ?? Date.now()) => stationItem(station, fetchedAt);

/** Senderfenster öffnen; dieselbe Kennung wie beim Klick auf der Karte, damit kein zweites Fenster entsteht */
export function openStation(station: RadioStation, fetchedAt?: number): void {
  const item = itemOf(station, fetchedAt);
  openWindow('radio', { item }, { id: `geo:${item.id}` });
}

/** Sender auf der Karte zeigen; ohne sichtbare Karte vorher zum Dashboard */
export function showStation(station: RadioStation): void {
  if (!bus.has('map:flyTo')) openView('global');
  bus.emit('map:flyTo', { lon: station.lon, lat: station.lat, zoom: Math.max(useMap.getState().zoom, 8), marker: true, label: station.name });
}

/** Ebene einschalten und das Panel im Dashboard zeigen */
export function showRadio(): void {
  setLayer(RADIO_LAYER, true);
  if (activeView(useUi.getState()) !== 'global') openView('global');
  bus.emit('panel:focus', { panelId: RADIO_PANEL });
}
