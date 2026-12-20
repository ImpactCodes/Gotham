/** Befehle des Flugradars für die Palette. Die Funktionen werden erst beim Ausführen geladen. */
import { BarChart3, Gauge, Plane, PlaneLanding, Power, RefreshCw, Search } from 'lucide-react';
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { getSetting } from '@/core/settings';
import { openView, toast } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Flugradar', en: 'Flight radar' };
const MODES: [id: 'eco' | 'balanced' | 'live' | 'high' | 'custom', label: string, de: string, en: string][] = [
  ['eco', 'ECO', 'alle 90 Sekunden', 'every 90 seconds'],
  ['balanced', 'BALANCED', 'alle 30 Sekunden', 'every 30 seconds'],
  ['live', 'LIVE', 'alle 10 Sekunden', 'every 10 seconds'],
  ['high', 'HIGH FREQUENCY', 'alle 5 Sekunden', 'every 5 seconds'],
  ['custom', 'CUSTOM', 'eigenes Intervall', 'custom interval'],
];

export default [
  {
    id: 'aviation.open', de: 'Flugradar öffnen (AIR TRAFFIC)', en: 'Open flight radar (AIR TRAFFIC)', icon: Plane, group, shortcut: 'view.aviation', keywords: 'flugzeuge luftverkehr adsb aircraft flights radar',
    run: () => openView('aviation'),
  },
  {
    id: 'aviation.search', de: 'Flugradar: Flugzeug suchen', en: 'Flight radar: search aircraft', icon: Search, group, keywords: 'flugnummer rufzeichen fluggesellschaft kennzeichen hex callsign airline',
    run: async () => (await import('./state')).focusAirSearch(),
  },
  ...MODES.map(([id, label, de, en]): CommandDef => ({
    id: `aviation.mode.${id}`, de: `Flugradar: Modus ${label} (${de})`, en: `Flight radar: mode ${label} (${en})`, icon: Gauge, group, keywords: 'aktualisierung intervall budget kontingent refresh interval quota',
    run: async () => (await import('./state')).chooseMode(id),
  })),
  {
    id: 'aviation.radar', de: 'Flugradar ein- oder ausschalten', en: 'Switch flight radar on or off', icon: Power, group, keywords: 'ebene live flugverkehr layer abruf',
    run: async () => {
      const s = await import('./state');
      const on = !s.trafficActive(getSetting('map.activeLayers'));
      s.setRadar(on);
      toast('info', on ? tr('Flugradar eingeschaltet', 'Flight radar switched on') : tr('Flugradar ausgeschaltet: Es wird nichts mehr abgerufen.', 'Flight radar switched off: nothing is requested any more.'));
    },
  },
  {
    id: 'aviation.refresh', de: 'Flugradar: jetzt abrufen (verbraucht einen Abruf)', en: 'Flight radar: request now (uses one request)', icon: RefreshCw, group, keywords: 'aktualisieren refresh',
    run: async () => {
      const [{ refreshLayer }, { TRAFFIC_LAYERS }] = await Promise.all([import('@/core/layer-runtime'), import('./logic')]);
      const id = TRAFFIC_LAYERS.find((l) => getSetting('map.activeLayers').includes(l));
      if (!id) return void toast('info', tr('Das Flugradar ist aus.', 'The flight radar is off.'));
      await refreshLayer(id);
    },
  },
  {
    id: 'aviation.ground', de: 'Flugradar: Flugzeuge am Boden zeigen oder ausblenden', en: 'Flight radar: show or hide aircraft on the ground', icon: PlaneLanding, group, keywords: 'boden ground rollfeld',
    run: async () => {
      const on = !getSetting('aviation.showGround');
      (await import('./logic')).setShowGround(on);
      toast('info', on ? tr('Flugzeuge am Boden werden gezeigt', 'Aircraft on the ground are shown') : tr('Flugzeuge am Boden sind ausgeblendet', 'Aircraft on the ground are hidden'));
    },
  },
  {
    id: 'aviation.stats', de: 'Luftverkehrsstatistik zeigen', en: 'Show air traffic statistics', icon: BarChart3, group, keywords: 'statistik panel klasse höhe fluggesellschaften statistics',
    run: async () => { openView('aviation'); (await import('./state')).useAirUi.setState({ tab: 'stats' }); },
  },
  {
    id: 'aviation.stats.panel', de: 'Panel „Luftverkehr“ im Dashboard zeigen', en: 'Show the “Air traffic” panel in the dashboard', icon: BarChart3, group, keywords: 'statistik panel dashboard budget',
    run: () => { openView('global'); bus.emit('panel:focus', { panelId: 'aviation-stats' }); },
  },
] satisfies CommandDef[];
