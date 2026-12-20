import { ScanEye, SquareDashed } from 'lucide-react';
import { tr } from '@/core/i18n';
import { getSetting, setSetting } from '@/core/settings';
import { toast } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Objekterkennung', en: 'Object detection' };

const commands: CommandDef[] = [
  {
    id: 'cv.toggle', de: 'Lokale Objekterkennung ein- oder ausschalten', en: 'Switch local object detection on or off', icon: ScanEye, group, keywords: 'computer vision kamera analyse',
    run: () => {
      const on = !getSetting('cv.enabled');
      setSetting('cv.enabled', on);
      toast('ok', on
        ? tr('Objekterkennung eingeschaltet. Sie läuft nur bei freigegebenen Kameras und nur auf diesem Rechner.', 'Object detection switched on. It runs for cleared cameras only and only on this computer.')
        : tr('Objekterkennung ausgeschaltet.', 'Object detection switched off.'));
    },
  },
  {
    id: 'cv.boxes', de: 'Erkennungsrahmen ein- oder ausblenden', en: 'Show or hide detection boxes', icon: SquareDashed, group, keywords: 'bounding box rahmen',
    run: () => setSetting('cv.showBoxes', !getSetting('cv.showBoxes')),
  },
];
export default commands;
