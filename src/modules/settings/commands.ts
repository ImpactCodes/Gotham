/** Befehle der Einstellungen für die Palette: jeder Bereich einzeln, dazu das Info-Fenster. */
import { Info } from 'lucide-react';
import type { CommandDef } from '@/core/types';
import { SECTIONS } from './sections';
import { openAbout, openSettings } from './state';

const group = { de: 'Einstellungen', en: 'Settings' };

export default [
  {
    id: 'app.about', de: 'Über Palantir GOTHAM (Version, Lizenzen, Pflichtangaben)', en: 'About Palantir GOTHAM (version, licences, attributions)', icon: Info, group,
    keywords: 'info about version lizenz lizenzen attribution pflichtangabe palantir unabhängig',
    run: () => { openAbout(); },
  },
  ...SECTIONS.map((s): CommandDef => ({
    id: `settings.${s.id}`, de: `Einstellungen: ${s.de}`, en: `Settings: ${s.en}`, icon: s.icon, group, keywords: `${s.name} ${s.keywords}`,
    run: () => openSettings(s.id),
  })),
] satisfies CommandDef[];
