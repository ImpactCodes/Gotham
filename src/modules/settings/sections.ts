/**
 * Die 20 Bereiche der Einstellungen in der Reihenfolge aus Anforderung 36. `name` steht im Wortlaut der Anforderung, `de`/`en`
 * erscheinen je nach Sprache. `keywords` machen einen Bereich über die Suche auffindbar (beide Sprachen, Schlüsselnamen).
 */
import {
  Activity, Bell, Camera, CircleDollarSign, Database, DatabaseBackup, Gauge, Info, Keyboard, Languages, LayoutDashboard, Map as MapIcon,
  Palette, Plane, PlugZap, Settings2, Ship, ShieldCheck, Sparkles, Tv,
  type LucideIcon,
} from 'lucide-react';
import type { SectionId } from './state';

export interface SectionDef {
  id: SectionId;
  /** Name laut Anforderung 36 */
  name: string;
  de: string; en: string;
  icon: LucideIcon;
  /** Ein Satz unter der Überschrift: wofür der Bereich da ist */
  about: { de: string; en: string };
  keywords: string;
}

export const SECTIONS: readonly SectionDef[] = [
  {
    id: 'general', name: 'General', de: 'Allgemein', en: 'General', icon: Settings2,
    about: { de: 'Startansicht, Sitzung und Angaben zu dieser Installation.', en: 'Start view, session and details of this installation.' },
    keywords: 'start startansicht sitzung session version datenordner pfad installation',
  },
  {
    id: 'appearance', name: 'Appearance', de: 'Darstellung', en: 'Appearance', icon: Palette,
    about: { de: 'Farbschema, Schriftgröße, Informationsdichte und Skalierung. Jede Änderung wirkt sofort in allen Fenstern.', en: 'Colour scheme, font size, information density and scaling. Every change applies immediately in all windows.' },
    keywords: 'theme farbschema dunkel kontrast schrift schriftgröße dichte kompakt skalierung zoom animation bewegung',
  },
  {
    id: 'language', name: 'Language', de: 'Sprache', en: 'Language', icon: Languages,
    about: { de: 'Sprache der Oberfläche sowie Datums- und Zahlenformat.', en: 'Interface language and date and number format.' },
    keywords: 'sprache deutsch englisch language datum zahlenformat',
  },
  {
    id: 'workspace', name: 'Workspace', de: 'Arbeitsbereiche', en: 'Workspace', icon: LayoutDashboard,
    about: { de: 'Gespeicherte Arbeitslayouts mit Tabs, Panels und Fenstern, dazu die beiden Ticker.', en: 'Saved work layouts with tabs, panels and windows, plus the two tickers.' },
    keywords: 'workspace layout arbeitsbereich tabs panels ticker sitzung wiederherstellen zurücksetzen',
  },
  {
    id: 'map', name: 'Map Providers', de: 'Kartenanbieter', en: 'Map providers', icon: MapIcon,
    about: { de: 'Grundkarten je Kartenmodus mit Lizenz und Pflichtangabe, dazu Kartendarstellung und Einheiten.', en: 'Base maps per map mode with licence and attribution, plus map display and units.' },
    keywords: 'karte kartenmodus anbieter grundkarte openfreemap basemap eox satellit gelände topographie globus beschriftung gitternetz cluster einheiten',
  },
  {
    id: 'sources', name: 'Data Sources', de: 'Datenquellen', en: 'Data sources', icon: PlugZap,
    about: { de: 'Zugangsdaten je Quelle, eigene Schlüssel und Hosts sowie Abrufintervalle. Einzelne Quellen verwaltet der Quellenmanager.', en: 'Credentials per source, own keys and hosts, and fetch intervals. Individual sources are managed in the source manager.' },
    keywords: 'quellen schlüssel api key zugangsdaten secret token host freigabe custom feed gdelt nachrichten intervall cache zwischenspeicher',
  },
  {
    id: 'cameras', name: 'Live Cameras', de: 'Live-Kameras', en: 'Live cameras', icon: Camera,
    about: { de: 'Aktualisierung der Kamerabilder, lokale Objekterkennung und Quellen mit eigener Erlaubnis.', en: 'Camera image refresh, local object detection and sources with own permission.' },
    keywords: 'webcam kamera kamerawand objekterkennung computer vision cv konfidenz bildrate klassen webgpu wasm erlaubnis eigene erlaubnis genehmigung freigabe permission grant analysis lizenz license widerrufen quellen windy youtube foto-webcam skylinewebcams spuren tracking rahmen zähler',
  },
  {
    id: 'tv', name: 'Television', de: 'Fernsehen', en: 'Television', icon: Tv,
    about: { de: 'Wiedergabequalität, Lautstärke und sichtbare Sender.', en: 'Playback quality, volume and visible channels.' },
    keywords: 'tv fernsehen sender stream qualität lautstärke youtube',
  },
  {
    id: 'aviation', name: 'Aviation', de: 'Luftfahrt', en: 'Aviation', icon: Plane,
    about: { de: 'Aktualisierungsmodus und Tageskontingent des Flugradars, Anbieter, Darstellung und Speicherdauer.', en: 'Refresh mode and daily quota of the flight radar, provider, display and retention.' },
    keywords: 'flug flugradar luftfahrt adsb opensky modus eco balanced live kontingent budget interpolation boden speicherdauer',
  },
  {
    id: 'maritime', name: 'Maritime', de: 'Schifffahrt', en: 'Maritime', icon: Ship,
    about: { de: 'Betriebsart des Schiffsradars, Einbettung, Kategorien, Abrufintervall und Speicherdauer.', en: 'Ship radar operating mode, embed, categories, fetch interval and retention.' },
    keywords: 'schiff schiffsradar ais digitraffic vesselfinder einbettung region kategorie speicherdauer',
  },
  {
    id: 'ai', name: 'Claude AI', de: 'Claude AI', en: 'Claude AI', icon: Sparkles,
    about: { de: 'Anthropic-API-Schlüssel, Verhalten beim Senden und Modelle von GOTHAM AI.', en: 'Anthropic API key, sending behaviour and models of GOTHAM AI.' },
    keywords: 'ki ai claude anthropic schlüssel modell senden bestätigung offline werkzeuge caching',
  },
  {
    id: 'usage', name: 'API Usage', de: 'API-Verbrauch', en: 'API usage', icon: CircleDollarSign,
    about: { de: 'Budgets und Verbrauch der KI sowie Tageskontingente der Datenquellen.', en: 'AI budgets and usage plus daily quotas of the data sources.' },
    keywords: 'kosten budget verbrauch usd tokens kontingent quota rate limit abrufe',
  },
  {
    id: 'notifications', name: 'Notifications', de: 'Benachrichtigungen', en: 'Notifications', icon: Bell,
    about: { de: 'Desktop-Meldungen für Watchlist-Alarme.', en: 'Desktop notifications for watchlist alerts.' },
    keywords: 'benachrichtigung meldung desktop alarm watchlist priorität',
  },
  {
    id: 'database', name: 'Database', de: 'Datenbank', en: 'Database', icon: Database,
    about: { de: 'Größe und Tabellen der lokalen Datenbank, Aufräumen, Suchindex und Verschlüsselung.', en: 'Size and tables of the local database, clean-up, search index and encryption.' },
    keywords: 'datenbank sqlite tabellen größe aufräumen vacuum suchindex verschlüsselung efs',
  },
  {
    id: 'privacy', name: 'Privacy', de: 'Privatsphäre', en: 'Privacy', icon: ShieldCheck,
    about: { de: 'Aufbewahrungsfristen, Zustimmungen zu eingebetteten Drittanbietern, Discord-Status und Suchverlauf.', en: 'Retention periods, consents to embedded third parties, Discord status and search history.' },
    keywords: 'datenschutz privatsphäre aufbewahrung löschen frist zustimmung youtube vesselfinder suchverlauf telemetrie discord status aktivität opsec windy blickfix skylinewebcams livespotting ipcamlive feratel wetter zustimmung',
  },
  {
    id: 'shortcuts', name: 'Keyboard Shortcuts', de: 'Tastenkürzel', en: 'Keyboard shortcuts', icon: Keyboard,
    about: { de: 'Alle Aktionen mit ihrer Tastenkombination. Neu belegen erkennt Konflikte, jede Belegung lässt sich zurücksetzen.', en: 'All actions with their key combination. Re-assigning detects conflicts, every binding can be reset.' },
    keywords: 'tastenkürzel tastatur shortcut kombination strg belegen',
  },
  {
    id: 'performance', name: 'Performance', de: 'Leistung', en: 'Performance', icon: Gauge,
    about: { de: 'Obergrenze der Kartenobjekte, Pausieren im Hintergrund und gedrosselte Aktualisierung.', en: 'Map object limit, pausing in the background and reduced refresh.' },
    keywords: 'leistung performance marker objekte pause hintergrund speicher cpu',
  },
  {
    id: 'backup', name: 'Backup & Restore', de: 'Sicherung', en: 'Backup & restore', icon: DatabaseBackup,
    about: { de: 'Sicherungen der ganzen Datenbank anlegen, optional mit Passphrase, und wiederherstellen.', en: 'Create backups of the whole database, optionally with a passphrase, and restore them.' },
    keywords: 'sicherung backup wiederherstellen restore passphrase verschlüsselt',
  },
  {
    id: 'diagnostics', name: 'Diagnostics', de: 'Diagnose', en: 'Diagnostics', icon: Activity,
    about: { de: 'Systemangaben, Protokoll des Kerns, Zustand der Quellen und Diagnosebericht.', en: 'System details, core log, source states and diagnostic report.' },
    keywords: 'diagnose protokoll log fehler system speicher version bericht registry',
  },
  {
    id: 'about', name: 'About', de: 'Über', en: 'About', icon: Info,
    about: { de: 'Version, Kennzeichnung der unabhängigen Entwicklung, Pflichtangaben der Daten und Lizenzen der Drittsoftware.', en: 'Version, notice of independent development, data attributions and third-party licences.' },
    keywords: 'info über version lizenz lizenzen pflichtangabe attribution geonames palantir unabhängig',
  },
];

export const sectionDef = (id: SectionId): SectionDef => SECTIONS.find((s) => s.id === id) ?? SECTIONS[0];

/** Bereiche, die zu allen Wörtern des Suchtexts passen (Name in beiden Sprachen, Anforderungsname, Stichwörter) */
export function matchSections(query: string): SectionDef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...SECTIONS];
  return SECTIONS.filter((s) => {
    const hay = `${s.name} ${s.de} ${s.en} ${s.about.de} ${s.about.en} ${s.keywords}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
