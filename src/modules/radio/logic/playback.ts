/** Weltradio: die eine Wiedergabe dieses Fensters und ihr Zustand für die Oberfläche. */
import { create } from 'zustand';
import { stepStation } from './catalog';
import { radioCore } from './core';
import { createRadioPlayer, type RadioPlayer, type RadioPlayerState } from './player';
import type { RadioStation } from './types';

let shared: RadioPlayer | null = null;

/** Die Wiedergabe dieses Fensters (ein `<audio>`-Element außerhalb des DOM, läuft beim Ansichtswechsel weiter) */
export function radioPlayer(): RadioPlayer {
  if (!shared) {
    shared = createRadioPlayer({ audio: new Audio(), core: radioCore });
    shared.subscribe((s) => useRadioPlayer.setState(s, true));
  }
  return shared;
}

/** Zustand der Wiedergabe: `useRadioPlayer((s) => s.status)` */
export const useRadioPlayer = create<RadioPlayerState>(() => radioPlayer().getState());

/** Spielt einen Sender. Nur aus einer Nutzeraktion aufrufen (Klick, Taste). */
export const playStation = (station: RadioStation) => radioPlayer().play(station);

/** Nächster (1) oder vorheriger (-1) Sender im Tuner, nächstgelegene zur Kartenmitte zuerst. false: keine Sender in der Ansicht. */
export function tune(dir: 1 | -1): boolean {
  const next = stepStation(radioPlayer().getState().station?.uuid, dir);
  if (!next) return false;
  void radioPlayer().play(next);
  return true;
}
