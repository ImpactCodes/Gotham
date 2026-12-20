/** Befehle der Deutschland-Ansicht für die Palette: Ansicht und Gebiete (Schleswig-Holstein und Norddeutschland vorn). */
import { CloudLightning, Flag, MapPin, Route } from 'lucide-react';
import type { CommandDef } from '@/core/types';

const group = { de: 'Deutschland', en: 'Germany' };
const state = () => import('./state');

const AREAS = [
  { id: 'sh', de: 'Schleswig-Holstein', en: 'Schleswig-Holstein', keywords: 'sh kiel flensburg lübeck nord' },
  { id: 'north', de: 'Norddeutschland', en: 'Northern Germany', keywords: 'nord hamburg bremen niedersachsen mecklenburg' },
  { id: 'kiel', de: 'Kiel und Kieler Förde', en: 'Kiel and Kiel Fjord', keywords: 'kiel förde' },
  { id: 'flensburg', de: 'Flensburg und Flensburger Förde', en: 'Flensburg and Flensburg Fjord', keywords: 'flensburg förde glücksburg' },
  { id: 'luebeck', de: 'Lübeck und Lübecker Bucht', en: 'Lübeck and Lübeck Bay', keywords: 'lübeck luebeck travemünde' },
  { id: 'hh', de: 'Hamburg', en: 'Hamburg', keywords: 'hamburg hafen' },
  { id: 'de', de: 'ganz Deutschland', en: 'all of Germany', keywords: 'deutschland bund' },
] as const;

export default [
  {
    id: 'germany.open', de: 'Deutschland-Ansicht öffnen', en: 'Open Germany view', icon: Flag, group, keywords: 'deutschland lage warnungen dwd nina verkehr germany',
    run: async () => (await state()).openGermany(),
  },
  {
    id: 'germany.warnings', de: 'Warnungen in Deutschland zeigen (DWD, NINA, Hochwasser)', en: 'Show warnings in Germany (DWD, NINA, floods)', icon: CloudLightning, group,
    keywords: 'unwetter wetterwarnung hochwasser pegel nina katwarn',
    run: async () => (await state()).openGermany(undefined, 'lage'),
  },
  {
    id: 'germany.traffic', de: 'Verkehr in Deutschland zeigen (Autobahn, Bahn)', en: 'Show traffic in Germany (motorways, rail)', icon: Route, group,
    keywords: 'stau sperrung baustelle autobahn bahn störung',
    run: async () => (await state()).openGermany(undefined, 'verkehr'),
  },
  ...AREAS.map((a) => ({
    id: `germany.region.${a.id}`, de: `Deutschland-Ansicht: ${a.de}`, en: `Germany view: ${a.en}`, icon: MapPin, group, keywords: a.keywords,
    run: async () => (await state()).openGermany(a.id),
  })),
] satisfies CommandDef[];
