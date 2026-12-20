/** Befehle des Weltradios für die Palette. Die Wiedergabe wird erst beim Ausführen geladen. */
import { ExternalLink, Play, RadioTower, SkipBack, SkipForward, VolumeX } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { tr } from '@/core/i18n';
import { toast } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Weltradio', en: 'World radio' };
const state = () => import('./state');

export default [
  {
    id: 'radio.open', de: 'Weltradio', en: 'World radio', icon: RadioTower, group,
    keywords: 'radio internetradio sender hören radio browser world stations listen funk',
    run: async () => (await state()).showRadio(),
  },
  {
    id: 'radio.toggle', de: 'Weltradio: Abspielen oder Stoppen', en: 'World radio: play or stop', icon: Play, group, keywords: 'radio play stop stopp',
    run: async () => (await state()).togglePlay(),
  },
  {
    id: 'radio.next', de: 'Weltradio: Nächster Sender in der Nähe', en: 'World radio: next station nearby', icon: SkipForward, group, keywords: 'radio tuner weiter',
    run: async () => { (await state()).step(1); },
  },
  {
    id: 'radio.prev', de: 'Weltradio: Vorheriger Sender in der Nähe', en: 'World radio: previous station nearby', icon: SkipBack, group, keywords: 'radio tuner zurück',
    run: async () => { (await state()).step(-1); },
  },
  {
    id: 'radio.mute', de: 'Weltradio: Ton an oder aus', en: 'World radio: toggle sound', icon: VolumeX, group, keywords: 'radio stumm mute lautstärke',
    run: async () => (await state()).toggleMute(),
  },
  {
    id: 'radio.page', de: 'Weltradio: Seite des laufenden Senders öffnen', en: "World radio: open current station's website", icon: ExternalLink, group,
    run: async () => {
      const { radioPlayer } = await import('./logic');
      const s = radioPlayer().getState().station;
      if (s?.homepage) return openExternal(s.homepage);
      toast('info', s ? tr('Das Verzeichnis nennt keine Seite dieses Senders.', 'The directory lists no website for this station.') : tr('Es ist kein Sender gewählt.', 'No station is selected.'));
    },
  },
] satisfies CommandDef[];
