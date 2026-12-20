/**
 * Kartenebenen Internationale Sicherheitslage (Anforderung 07.2). Militärisches nur als öffentlich berichtete,
 * aggregierte Lage (Anforderung 13): Forschungsdaten mit Todesopfern (UCDP, zeitversetzt), Medienmeldungen und
 * amtliche Warnungen; keine Truppen- oder Fahrzeugpositionen.
 *
 * Dubletten: „Internationale Sicherheitswarnungen“ nutzt dieselben Kennungen wie „Reisewarnungen“ (`us-travel:<Land>`),
 * „Öffentliche Zivilschutzmeldungen“ dieselben wie „Bevölkerungswarnungen (NINA)“ (`nina:<Meldung>`); die dort
 * genannten Ebenen behalten die Objekte, wenn beide an sind. Militär- und Übungsmeldungen teilen die Kennung mit
 * „Nachrichten Welt“ (`news:<Gruppe>`), die sie dann zeigt.
 */
import { sourceInterval } from '@/core/source';
import type { LayerDef } from '@/core/types';
import {
  airspaceLayer, civilProtectionLayer, conflictEventsLayer, conflictRegionsLayer, exercisesLayer, militaryNewsLayer, peacekeepingLayer, securityWarningsLayer,
} from '@/modules/conflict/logic/layers';
import { FEEDS } from '@/modules/news/logic/feeds';

/** Medienbasierte Ebenen lesen die gespeicherten Meldungen der Welt-Feeds */
const WORLD_NEWS = [...new Set(FEEDS.filter((f) => f.scope === 'WORLD').map((f) => f.source))];

const base = { category: 'security', color: 'var(--cat-security)' } as const;
const UCDP_ATTR = 'UCDP Candidate Events Dataset, CC BY 4.0';
const NEWS: { de: string; en: string } = { de: 'Weltweit; nur Meldungen mit eindeutigem Ort im Titel, letzte 48 Stunden', en: 'Worldwide; only reports with an unambiguous place in the headline, last 48 hours' };

export default [
  {
    ...base, id: 'conflict-regions', de: 'Öffentlich dokumentierte Konfliktregionen', en: 'Documented conflict regions', order: 10, render: 'point', icon: 'ring', color: 'var(--sev-4)',
    label: true, sourceIds: ['ucdp'], get refreshSec() { return sourceInterval('ucdp', 86_400); }, timeless: true, relatedTo: ['conflict-events'],
    coverage: { de: 'Weltweit; Provinzen mit Ereignissen organisierter Gewalt in den zwei neuesten veröffentlichten Monaten', en: 'Worldwide; provinces with events of organised violence in the two latest published months' },
    quality: 'research', attribution: UCDP_ATTR,
    description: {
      de: 'Aggregiert je Provinz: Zahl der Ereignisse und Todesopfer (beste Schätzung) aus dem UCDP-Forschungsdatensatz. Zeitversetzt um 1–2 Monate, nur Ereignisse mit Todesopfern; die Zeitleiste filtert diese Ebene nicht.',
      en: 'Aggregated per province: number of events and fatalities (best estimate) from the UCDP research dataset. Delayed by 1–2 months, only events with fatalities; the timeline does not filter this layer.',
    },
    load: (ctx) => conflictRegionsLayer(ctx),
  },
  {
    ...base, id: 'conflict-events', de: 'Historische Konfliktereignisse', en: 'Historical conflict events', order: 20, render: 'point', icon: 'cross', color: 'var(--sev-3)',
    sourceIds: ['ucdp'], get refreshSec() { return sourceInterval('ucdp', 86_400); }, timeless: true,
    coverage: { de: 'Weltweit; zwei neueste Candidate-Monate, nur Orte bis Provinzgenauigkeit', en: 'Worldwide; two latest candidate months, only places down to province level' },
    quality: 'research', attribution: UCDP_ATTR,
    description: {
      de: 'Einzelereignisse organisierter Gewalt mit Todesopfern laut UCDP, mit Konfliktpaar, Gewaltart, Spanne der Todesopfer und den Medien, auf die UCDP sich stützt. Forschungsdatensatz, 1–2 Monate alt, kein Lagebild. Ereignisse nur mit Landesangabe erscheinen nicht.',
      en: 'Single events of organised violence with fatalities per UCDP, with dyad, type of violence, fatality range and the media UCDP relies on. Research dataset, 1–2 months old, not a live picture. Events with only a country are not shown.',
    },
    load: (ctx) => conflictEventsLayer(ctx),
  },
  {
    ...base, id: 'military-news', de: 'Militärpolitische Nachrichten', en: 'Military and security news', order: 30, render: 'point', icon: 'shield', color: 'var(--series-2)',
    sourceIds: WORLD_NEWS, refreshSec: 120, timeFiltered: true, inspector: 'article', coverage: NEWS, quality: 'media', attribution: 'Nachrichtenfeeds (siehe Meldung)',
    description: {
      de: 'Gespeicherte Meldungen mit eindeutigem Ort, deren Titel Militär, Verteidigung, Waffen oder Bündnisse nennt (Stichwortsuche). Öffentliche Berichterstattung, keine Positionsdaten. Übungen stehen in eigener Ebene.',
      en: 'Stored reports with an unambiguous place whose headline mentions the military, defence, weapons or alliances (keyword search). Public reporting, no position data. Exercises have their own layer.',
    },
    load: (ctx) => militaryNewsLayer(ctx),
  },
  {
    ...base, id: 'exercises', de: 'Öffentlich angekündigte Übungen', en: 'Publicly announced exercises', order: 40, render: 'point', icon: 'triangle', color: 'var(--series-8)',
    sourceIds: WORLD_NEWS, refreshSec: 120, timeFiltered: true, inspector: 'article', coverage: NEWS, quality: 'media', attribution: 'Nachrichtenfeeds (siehe Meldung)',
    description: {
      de: 'Meldungen über Manöver und Militärübungen mit eindeutigem Ort (Stichwortsuche). NATO und Bundeswehr bieten keinen nutzbaren Feed (404); amtliche Übungsankündigungen gibt es deshalb nicht.',
      en: 'Reports on manoeuvres and military exercises with an unambiguous place (keyword search). NATO and the Bundeswehr offer no usable feed (404), so there are no official exercise announcements.',
    },
    load: (ctx) => exercisesLayer(ctx),
  },
  {
    ...base, id: 'airspace-restrictions', de: 'Veröffentlichte Luftraumbeschränkungen', en: 'Published airspace restrictions', order: 50, render: 'point', icon: 'plane', color: 'var(--sev-3)',
    label: true, sourceIds: ['easa-czib'], get refreshSec() { return sourceInterval('easa-czib', 86_400); }, persist: true, relatedTo: ['aviation-notices'],
    coverage: { de: 'Lufträume mit aktivem EASA-Bulletin; Meeresgebiete ohne Land stehen nur in der Liste', en: 'Airspaces with an active EASA bulletin; sea areas without a country are only in the list' },
    quality: 'official', attribution: 'European Union Aviation Safety Agency (EASA)',
    description: {
      de: 'Aktive Conflict Zone Information Bulletins der EASA mit Nummer, Revision und Gültigkeit; Punkt am Landesmittelpunkt, kein Flugverbotsgebiet im Detail. Zurückgezogene Bulletins erhalten im Verlauf einen Endzustand. Europäische NOTAM gibt es nur mit Konto.',
      en: 'Active EASA Conflict Zone Information Bulletins with number, revision and validity; point at the country centre, not a detailed restricted area. Withdrawn bulletins receive an end state in the history. European NOTAMs require an account.',
    },
    load: (ctx) => airspaceLayer(ctx),
  },
  {
    ...base, id: 'security-warnings', de: 'Internationale Sicherheitswarnungen', en: 'International security warnings', order: 60, render: 'point', icon: 'warning', color: 'var(--sev-4)',
    sourceIds: ['us-travel'], get refreshSec() { return sourceInterval('us-travel', 21_600); }, timeless: true, relatedTo: ['travel-advisories'],
    coverage: { de: 'Länder mit US-Reisewarnung ab Stufe 3 wegen Konflikt, Terrorismus, Unruhen, Entführung oder willkürlicher Haft', en: 'Countries with a US travel advisory of level 3 or above due to conflict, terrorism, unrest, kidnapping or wrongful detention' },
    quality: 'official', attribution: 'U.S. Department of State, travel.state.gov',
    description: {
      de: 'Auswahl der Reisewarnungen mit Sicherheitsgefahr. Gleiche Objekte wie „Reisewarnungen“: Sind beide an, zeigt sie nur jene Ebene. Weitere amtliche Sicherheitswarnungen (Auswärtiges Amt) sind gesperrt.',
      en: 'Selection of travel advisories with a security risk. Same objects as "Travel advisories": with both on, only that layer shows them. Further official security warnings (German Foreign Office) are blocked.',
    },
    load: (ctx) => securityWarningsLayer(ctx),
  },
  {
    ...base, id: 'gnss-interference', de: 'Regionale GPS- und GNSS-Störungen', en: 'Regional GPS and GNSS interference', order: 70, render: 'point', icon: 'radiation', color: 'var(--sev-2)',
    sourceIds: ['gpsjam'], refreshSec: 0, coverage: { de: 'Nicht verfügbar', en: 'Not available' }, quality: 'community', attribution: 'GPSJAM.org (nicht verwendet)',
    description: {
      de: 'Nicht verfügbar: Die einzige freie Quelle (GPSJam) nennt keine Lizenz; nach Entscheidung des Nutzers wird sie bis zu einer Erlaubnis des Betreibers nicht verwendet. Es werden keine Ersatzdaten angezeigt.',
      en: 'Not available: the only free source (GPSJam) states no licence; by user decision it is not used until the operator grants permission. No substitute data is shown.',
    },
    blocked: () => ({
      de: 'GPSJam wird ohne Lizenz oder Erlaubnis des Betreibers nicht verwendet (Entscheidung des Nutzers). Eine andere freie Quelle gibt es nicht.',
      en: 'GPSJam is not used without a licence or permission from the operator (user decision). There is no other free source.',
    }),
  },
  {
    ...base, id: 'peacekeeping', de: 'Friedensmissionen', en: 'Peace missions', order: 80, render: 'point', icon: 'shield', color: 'var(--info)', label: true,
    sourceIds: ['conflict-wikidata'], get refreshSec() { return sourceInterval('conflict-wikidata', 86_400); }, timeless: true,
    coverage: { de: 'Laufende UN-Friedensmissionen, soweit Wikidata sie als solche führt', en: 'Ongoing UN peace missions as far as Wikidata lists them as such' },
    quality: 'community', attribution: 'Wikidata (CC0)',
    description: {
      de: 'UN-Friedensmissionen ohne Enddatum laut Wikidata, am hinterlegten Ort oder am Landesmittelpunkt des Einsatzlandes. Die UN veröffentlicht keine Schnittstelle; Vollständigkeit hängt von Wikidata ab. Nicht live geprüft.',
      en: 'UN peace missions without an end date according to Wikidata, at the stored location or the centre of the host country. The UN publishes no interface; completeness depends on Wikidata. Not checked live.',
    },
    load: (ctx) => peacekeepingLayer(ctx),
  },
  {
    ...base, id: 'civil-protection', de: 'Öffentliche Zivilschutzmeldungen', en: 'Public civil protection alerts', order: 90, render: 'area', icon: 'megaphone', color: 'var(--cat-germany)',
    sourceIds: ['nina'], get refreshSec() { return sourceInterval('nina', 300); }, relatedTo: ['civil-warnings'],
    coverage: { de: 'Nur Deutschland (MoWaS, KATWARN); für andere Länder gibt es keine freie Quelle', en: 'Germany only (MoWaS, KATWARN); there is no free source for other countries' },
    quality: 'official', attribution: 'Quelle: BBK / NINA',
    description: {
      de: 'Dieselben Meldungen wie „Bevölkerungswarnungen (NINA)“ unter Deutschland; sind beide an, erscheint jede Meldung nur dort. Ersetzt keine Warn-App.',
      en: 'The same messages as "Civil protection warnings (NINA)" under Germany; with both on, each message appears only there. Not a replacement for a warning app.',
    },
    load: (ctx) => civilProtectionLayer(ctx),
  },
] satisfies LayerDef[] as LayerDef[];
