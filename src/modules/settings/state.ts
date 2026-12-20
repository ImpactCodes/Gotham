/**
 * Zustand der Einstellungsansicht außerhalb der Komponenten: gewählter Bereich und Suchtext. Befehle der Palette und andere
 * Module öffnen einen Bereich über `openSettings('backup')`, auch bevor die Ansicht geladen ist.
 */
import { create } from 'zustand';
import { tr } from '@/core/i18n';
import { getCustom, setCustom } from '@/core/settings';
import { openView, openWindow } from '@/core/store';

/** Info-Fenster (Anforderung 03.3): schwebt über jeder Ansicht, höchstens einmal offen */
export const openAbout = () => openWindow('about', {}, { id: 'about', title: tr('Über Palantir GOTHAM', 'About Palantir GOTHAM'), x: Math.max(40, Math.round(window.innerWidth / 2 - 330)), y: 70 });

export type SectionId =
  | 'general' | 'appearance' | 'language' | 'workspace' | 'map' | 'sources' | 'cameras' | 'tv' | 'aviation' | 'maritime'
  | 'ai' | 'usage' | 'notifications' | 'database' | 'privacy' | 'shortcuts' | 'performance' | 'backup' | 'diagnostics' | 'about';

export const SECTION_IDS: readonly SectionId[] = [
  'general', 'appearance', 'language', 'workspace', 'map', 'sources', 'cameras', 'tv', 'aviation', 'maritime',
  'ai', 'usage', 'notifications', 'database', 'privacy', 'shortcuts', 'performance', 'backup', 'diagnostics', 'about',
];
const isSection = (v: unknown): v is SectionId => typeof v === 'string' && (SECTION_IDS as readonly string[]).includes(v);

/** Freier Schlüssel: zuletzt geöffneter Bereich, damit die Ansicht nach einem Neustart dort weitermacht */
const LAST_KEY = 'settings.lastSection';

interface SettingsUi {
  section: SectionId | null;
  query: string;
  /** Zähler: der Inhalt springt nach oben, sobald ein Befehl einen Bereich öffnet */
  jump: number;
}
export const useSettingsUi = create<SettingsUi>(() => ({ section: null, query: '', jump: 0 }));

/** Gewählter Bereich; ohne Wahl der zuletzt geöffnete */
export function currentSection(s: SettingsUi = useSettingsUi.getState()): SectionId {
  if (s.section) return s.section;
  const last = getCustom<string>(LAST_KEY, 'general');
  return isSection(last) ? last : 'general';
}

export function selectSection(id: SectionId): void {
  useSettingsUi.setState((s) => ({ section: id, jump: s.jump + 1 }));
  if (getCustom<string>(LAST_KEY, '') !== id) setCustom(LAST_KEY, id);
}

/** Öffnet die Einstellungen, optional auf einem Bereich. Ein offener Suchtext wird geleert, damit der Bereich sichtbar ist. */
export function openSettings(section?: SectionId): void {
  if (section) {
    useSettingsUi.setState({ query: '' });
    selectSection(section);
  }
  openView('settings');
}
