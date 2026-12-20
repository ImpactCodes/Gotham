/** Befehle der Adress- und Umgebungssuche für die Palette. */
import { BookUser, Crosshair, FolderPlus, MapPinned, Star } from 'lucide-react';
import { bus } from '@/core/bus';
import { openView } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Adresse', en: 'Address' };

export default [
  {
    id: 'address.open', de: 'Adresse und Umgebung suchen', en: 'Search address and nearby', icon: MapPinned, group,
    keywords: 'adresse address geocoding umgebung nearby apotheke krankenhaus polizei restaurant tankstelle hotel haltestelle bahnhof radius',
    run: async () => { (await import('./state')).useAddress.setState({ tab: 'nearby' }); openView('address'); },
  },
  {
    id: 'address.mapcenter', de: 'Umgebung der Kartenmitte durchsuchen', en: 'Search around the map centre', icon: Crosshair, group, keywords: 'kartenmitte umkreis radius umgebung',
    run: async () => { const s = await import('./state'); s.takeMapCenter(); s.useAddress.setState({ tab: 'nearby' }); openView('address'); },
  },
  {
    id: 'address.save', de: 'Adresse speichern', en: 'Save address', icon: Star, group,
    keywords: 'adresse speichern merken favorit lesezeichen stern gespeicherte adressen save bookmark favourite',
    run: async () => { (await import('./state')).requestAddressDialog('save'); },
  },
  {
    id: 'address.tocase', de: 'Adresse zur Fallakte', en: 'Address to case file', icon: FolderPlus, group,
    keywords: 'adresse fall fallakte akte übernehmen umkreissuche orte case file add nearby places',
    run: async () => { (await import('./state')).requestAddressDialog('case'); },
  },
  {
    id: 'address.saved', de: 'Gespeicherte Adressen zeigen', en: 'Show saved addresses', icon: Star, group,
    keywords: 'gespeicherte adressen favoriten lesezeichen merkliste saved addresses bookmarks',
    run: async () => { (await import('./state')).useAddress.setState({ tab: 'saved' }); openView('address'); },
  },
  {
    id: 'address.directories', de: 'Verzeichnissuche (Telefonbuch, Gelbe Seiten, Register) im Browser', en: 'Directory search (phone books, yellow pages, registers) in the browser', icon: BookUser, group,
    keywords: 'telefonbuch örtliche gelbe seiten handelsregister unternehmensregister northdata verzeichnis',
    run: async () => { (await import('./state')).useAddress.setState({ tab: 'directory' }); openView('address'); },
  },
  {
    id: 'address.panel', de: 'Panel „Adresse und Umgebung“ im Dashboard zeigen', en: 'Show the “Address and nearby” panel on the dashboard', icon: MapPinned, group, keywords: 'panel dashboard adresse',
    run: () => { openView('global'); bus.emit('panel:focus', { panelId: 'address' }); },
  },
] satisfies CommandDef[];
