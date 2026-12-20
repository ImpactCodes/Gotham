/** Befehle der Palette: je Layout ein Befehl (startet oder schaltet das laufende Fenster um), Übersicht, Beenden. */
import { MonitorPlay, Power } from 'lucide-react';
import { tr } from '@/core/i18n';
import { IN_TAURI } from '@/core/rpc';
import { getSetting } from '@/core/settings';
import { openView, toast, toastError } from '@/core/store';
import type { CommandDef } from '@/core/types';
import { LAYOUT_LIST, startOps, stopOps, useOpsLink, type OpsLayoutDef } from './logic';
import { OPS_WINDOW_ONLY, withName } from './scope';

const group = { de: 'Operations Mode', en: 'Operations mode' };

async function start(l: OpsLayoutDef) {
  try {
    const how = await startOps(l.id, { monitor: getSetting('ops.monitor') });
    if (how === 'switched') toast('ok', tr(`Operations Mode wechselt zu ${l.label}.`, `Operations mode switches to ${l.label}.`));
    else toast('info', IN_TAURI ? tr(`${l.label} startet im Vollbild.`, `${l.label} starts in fullscreen.`) : tr(`${l.label} öffnet sich in einem neuen Fenster.`, `${l.label} opens in a new window.`));
  } catch (e) {
    toastError(tr('Operations Mode nicht gestartet', 'Operations mode not started'), e);
  }
}

export default [
  {
    id: 'ops.open', de: 'Operations Mode: Übersicht, Monitor und Layouts', en: 'Operations mode: overview, monitor and layouts', icon: MonitorPlay, group,
    keywords: 'ops vollbild zweiter monitor wand layout anpassen fullscreen second monitor wall customise',
    run: () => openView('ops'),
  },
  ...LAYOUT_LIST.map((l): CommandDef => ({
    id: `ops.layout.${l.id}`, de: `Operations Mode: ${withName(l.label, l.de)}`, en: `Operations mode: ${withName(l.label, l.en)}`, icon: l.icon, group,
    keywords: `ops vollbild monitor fullscreen ${l.de} ${l.en} ${l.brief.de} ${l.brief.en}`,
    run: () => start(l),
  })),
  {
    id: 'ops.stop', icon: Power, group,
    de: OPS_WINDOW_ONLY ? 'Operations Mode beenden (Fenster schließen)' : 'Operations Mode beenden (vorherigen Stand wiederherstellen)',
    en: OPS_WINDOW_ONLY ? 'Exit operations mode (close window)' : 'Exit operations mode (restore previous state)',
    keywords: 'ops beenden verlassen schließen exit close',
    run: () => {
      if (!useOpsLink.getState().running && !useOpsLink.getState().starting) return void toast('info', tr('Der Operations Mode läuft nicht.', 'Operations mode is not running.'));
      stopOps();
    },
  },
] satisfies CommandDef[];
