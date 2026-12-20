import { KeyRound, LayoutGrid, Plus, Video } from 'lucide-react';
import { bus } from '@/core/bus';
import { openView } from '@/core/store';
import type { CommandDef } from '@/core/types';
import { useCamUi } from './state';

const group = { de: 'Kameras', en: 'Cameras' };

const commands: CommandDef[] = [
  { id: 'cams.wall', de: 'Kamerawand öffnen', en: 'Open camera wall', icon: LayoutGrid, group, keywords: 'webcam wall kameras tabelle liste', run: () => openView('cameras') },
  { id: 'cams.panel', de: 'Live-Webcams im Dashboard zeigen', en: 'Show live webcams on the dashboard', icon: Video, group, run: () => { openView('global'); bus.emit('panel:focus', { panelId: 'webcams' }); } },
  { id: 'cams.wall-panel', de: 'Kamerawand als Bereich im Dashboard zeigen', en: 'Show camera wall as dashboard area', icon: LayoutGrid, group, run: () => { openView('global'); bus.emit('panel:focus', { panelId: 'camera-wall' }); } },
  { id: 'cams.own', de: 'Eigene Kamera hinzufügen', en: 'Add own camera', icon: Plus, group, keywords: 'webcam freigegeben hls', run: () => { openView('cameras'); useCamUi.setState({ own: {} }); } },
  { id: 'cams.windy', de: 'Windy Webcams einrichten', en: 'Set up Windy webcams', icon: KeyRound, group, keywords: 'schlüssel key api', run: () => { openView('cameras'); useCamUi.setState({ windyKey: true }); } },
];
export default commands;
