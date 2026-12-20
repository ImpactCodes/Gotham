/** Befehle der Zeitleiste für die Palette. Wiedergabe und Zeitpunkt gelten gemeinsam für Karte und Zeitleiste. */
import { ChartGantt, Pause, Play, RotateCcw } from 'lucide-react';
import { openView } from '@/core/store';
import type { CommandDef } from '@/core/types';
// Statisch: map/commands.ts lädt die Wiedergabe beim Start ohnehin
import { usePlayback } from './logic';

const group = { de: 'Zeitleiste', en: 'Timeline' };
const playback = () => usePlayback.getState();

export default [
  { id: 'timeline.open', de: 'Zeitleiste öffnen', en: 'Open timeline', icon: ChartGantt, group, keywords: 'zeit timeline verlauf historie histogramm', run: () => openView('timeline') },
  { id: 'timeline.play', de: 'Zeitleiste: Wiedergabe starten', en: 'Timeline: start playback', icon: Play, group, keywords: 'abspielen play wiedergabe', run: () => playback().play() },
  { id: 'timeline.pause', de: 'Zeitleiste: Wiedergabe anhalten', en: 'Timeline: pause playback', icon: Pause, group, keywords: 'pause anhalten', run: () => playback().pause() },
  { id: 'timeline.live', de: 'Zeitleiste: zurück zu Jetzt', en: 'Timeline: back to now', icon: RotateCcw, group, keywords: 'jetzt live aktuell', run: () => playback().goLive() },
] satisfies CommandDef[];
