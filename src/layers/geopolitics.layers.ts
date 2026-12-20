/**
 * Kartenebenen Geopolitik (Anforderung 07.1).
 *
 * „Intelligence Hotspots“ legt das Hotspot-Paket (L-ANA, `hotspots.layers.ts`) an; Daten dafür liefert
 * `conflictSignals()` aus `@/modules/conflict/logic`. Dubletten: Diplomatie zeigt Meldungen mit derselben Kennung wie
 * „Nachrichten Welt“ (`news:<Gruppe>`) und steht davor, behält sie also; Humanitäre Krisen teilen GDACS-Kennungen mit
 * „Katastrophenlage“, die sie dann behält. Die drei Protest-Ebenen teilen sich keine Gruppe.
 */
import { sourceInterval } from '@/core/source';
import type { Bi, GeoItem, LayerDef } from '@/core/types';
import {
  aggregateGdelt, conflictZonesLayer, crisesLayer, diplomacyNewsLayer, displacementLayer, DIPLOMATIC_ROOTS, gdeltLayer, humanitarianLayer, POLITICAL_ROOTS, sanctionsLayer, travelLayer,
} from '@/modules/conflict/logic/layers';
import { protestLayer } from '@/modules/protests/logic/load';
import { gdeltWindow, gdeltWindowHours } from '@/sources/gdelt.source';
import { isAbort } from '@/core/source';

const WORLD: Bi = { de: 'Weltweit', en: 'Worldwide' };
const GDELT_COVERAGE: Bi = {
  de: 'Weltweit, soweit Online-Medien berichten; englischsprachige Länder überrepräsentiert. Nur Orte mit Stadt- oder Regionsangabe, die letzten Stunden des Exports (gdelt.windowHours, Standard 6).',
  en: 'Worldwide as far as online media report; English-speaking countries over-represented. Only places with a city or region, the last hours of the export (gdelt.windowHours, default 6).',
};
const GDELT_ATTR = 'Data: The GDELT Project (gdeltproject.org)';
const base = { category: 'geopolitics', color: 'var(--cat-geopolitics)' } as const;
const PROTESTS = ['protest-reports', 'demo-announcements', 'strikes'];

/** Diplomatie: Meldungen der Nachrichtendatenbank und kodierte Konsultationen; fällt eine Hälfte aus, bleibt die andere */
async function diplomacy(ctx: Parameters<NonNullable<LayerDef['load']>>[0]): Promise<GeoItem[]> {
  const [news, coded] = await Promise.allSettled([
    diplomacyNewsLayer(ctx),
    gdeltWindow(gdeltWindowHours(), ctx.signal).then((w) => aggregateGdelt(w.rows, DIPLOMATIC_ROOTS, 'diplomacy', 'dip', w.fetchedAt)),
  ]);
  for (const r of [news, coded]) if (r.status === 'rejected' && isAbort(r.reason)) throw r.reason;
  const items = [...(news.status === 'fulfilled' ? news.value : []), ...(coded.status === 'fulfilled' ? coded.value : [])];
  // Ein Ausfall ohne andere Treffer ist „Abruf fehlgeschlagen“, nicht „keine Treffer“
  if (!items.length && coded.status === 'rejected') throw coded.reason;
  if (!items.length && news.status === 'rejected') throw news.reason;
  return items;
}

export default [
  {
    ...base, id: 'conflict-zones', de: 'Konfliktzonen', en: 'Conflict zones', order: 1, render: 'point', icon: 'cross', color: 'var(--sev-4)', label: true,
    sourceIds: ['conflict-wikidata'], get refreshSec() { return sourceInterval('conflict-wikidata', 86_400); }, timeless: true, relatedTo: ['conflict-regions'],
    coverage: { de: 'Weltweit; nur Konflikte mit Koordinaten in Wikidata (etwa die Hälfte), alle stehen im Konfliktmonitor', en: 'Worldwide; only conflicts with coordinates in Wikidata (about half), all are listed in the conflict monitor' },
    quality: 'community', attribution: 'Wikidata (CC0)', inspector: 'conflict',
    description: {
      de: 'Laufende bewaffnete Konflikte seit 2000 laut Wikidata (ohne Enddatum). Von Freiwilligen gepflegt: Ein fehlendes Enddatum heißt nicht sicher, dass gekämpft wird. Der Punkt ist der in Wikidata hinterlegte Ort, kein Frontverlauf.',
      en: 'Ongoing armed conflicts since 2000 according to Wikidata (no end date). Maintained by volunteers: a missing end date does not reliably mean fighting continues. The point is the location stored in Wikidata, not a front line.',
    },
    load: (ctx) => conflictZonesLayer(ctx),
  },
  {
    ...base, id: 'political-events', de: 'Politische Ereignisse', en: 'Political events', order: 2, render: 'point', icon: 'diamond', color: 'var(--series-3)',
    sourceIds: ['gdelt-events'], get refreshSec() { return sourceInterval('gdelt-events', 900); }, timeFiltered: true, persist: true, relatedTo: ['diplomacy'],
    coverage: GDELT_COVERAGE, quality: 'media', attribution: GDELT_ATTR,
    description: {
      de: 'Maschinell aus Nachrichten kodierte Erklärungen, Appelle, Forderungen, Kritik und Drohungen (CAMEO 01–03, 10–13), je Ort und Tag zusammengefasst; nur Orte mit mindestens zwei Artikeln. Nicht geprüft: unbestätigte Medienhinweise.',
      en: 'Statements, appeals, demands, criticism and threats machine-coded from news (CAMEO 01–03, 10–13), combined per place and day; only places with at least two articles. Not verified: unconfirmed media reports.',
    },
    load: (ctx) => gdeltLayer('political-events', POLITICAL_ROOTS, 'pol', ctx),
  },
  {
    ...base, id: 'protest-reports', de: 'Protestmeldungen', en: 'Protest reports', order: 3, render: 'point', icon: 'megaphone', color: 'var(--warn)', label: true,
    sourceIds: ['gdelt-events', 'acled', 'gdelt-gkg'], get refreshSec() { return sourceInterval('gdelt-events', 900); }, timeFiltered: true, persist: true,
    relatedTo: PROTESTS.filter((id) => id !== 'protest-reports'),
    coverage: GDELT_COVERAGE, quality: 'media', attribution: `${GDELT_ATTR} · Nachrichtenfeeds · ACLED (nur mit Zugang)`, inspector: 'protest',
    description: {
      de: 'Medienberichte über Demonstrationen, Blockaden und gewaltsame Proteste, gruppiert nach Tag, Ort und Art. Unbestätigter Medienhinweis, bis ACLED, eine Polizeimeldung oder zwei unabhängige Redaktionen berichten (gleiche Agentur, Verlag oder Verbund zählt einmal). Artikelzahl und Zahl der Veranstaltungen stehen getrennt. Keine Teilnehmernamen.',
      en: 'Media reports on demonstrations, blockades and violent protests, grouped by day, place and type. Unconfirmed media report until ACLED, a police release or two independent newsrooms report it (same agency, publisher or network counts once). Article count and event count are kept apart. No participant names.',
    },
    load: (ctx) => protestLayer('protest-reports', ctx),
  },
  {
    ...base, id: 'demo-announcements', de: 'Demonstrationsankündigungen', en: 'Announced demonstrations', order: 4, render: 'point', icon: 'megaphone', color: 'var(--info)', label: true,
    sourceIds: ['berlin-versammlungen'], get refreshSec() { return sourceInterval('gdelt-events', 900); }, timeFiltered: true, persist: true,
    relatedTo: PROTESTS.filter((id) => id !== 'demo-announcements'),
    coverage: { de: 'Amtlich nur Berlin (nächste 14 Tage, Punkt in der Stadtmitte, Anschrift im Eintrag); sonst Ankündigungen aus Nachrichten', en: 'Official data for Berlin only (next 14 days, point at the city centre, address in the entry); elsewhere announcements from news' },
    quality: 'official', attribution: 'Polizei Berlin, Versammlungsbehörde · Nachrichtenfeeds', inspector: 'protest',
    description: {
      de: 'Bei der Berliner Versammlungsbehörde angezeigte Versammlungen (Status „Angemeldet“) und in Meldungen angekündigte Demonstrationen („Angekündigt“). Gleiches Thema am selben Tag ist eine Gruppe; gleiche Zeit und Anschrift zählt als eine Veranstaltung. Nach dem Termin „Beendet“, vor dem Termin aus der Liste verschwunden „Abgesagt“.',
      en: 'Assemblies registered with the Berlin assembly authority (status "Registered") and demonstrations announced in news ("Announced"). Same topic on the same day is one group; same time and address count as one event. After the date "Ended", removed from the list before the date "Cancelled".',
    },
    load: (ctx) => protestLayer('demo-announcements', ctx),
  },
  {
    ...base, id: 'strikes', de: 'Streiks', en: 'Strikes', order: 5, render: 'point', icon: 'people', color: 'var(--series-5)', label: true,
    sourceIds: ['gdelt-events'], get refreshSec() { return sourceInterval('gdelt-events', 900); }, timeFiltered: true, persist: true,
    relatedTo: PROTESTS.filter((id) => id !== 'strikes'),
    coverage: GDELT_COVERAGE, quality: 'media', attribution: `${GDELT_ATTR} · Nachrichtenfeeds`, inspector: 'protest',
    description: {
      de: 'Streiks und Boykotte aus GDELT (CAMEO 143) und Meldungen mit „Streik“, „Warnstreik“ oder „strike action“ im Titel. Gewerkschaften veröffentlichen keine Feeds; deshalb ohne amtliche Ankündigungen. Status wie bei Protestmeldungen.',
      en: 'Strikes and boycotts from GDELT (CAMEO 143) and reports with "strike" or "walkout" in the headline. Unions publish no feeds, so there are no official announcements. Status as for protest reports.',
    },
    load: (ctx) => protestLayer('strikes', ctx),
  },
  {
    ...base, id: 'sanctions', de: 'Sanktionen', en: 'Sanctions', order: 6, render: 'point', icon: 'square', color: 'var(--series-6)',
    sourceIds: ['eu-sanctionsmap'], get refreshSec() { return sourceInterval('eu-sanctionsmap', 86_400); }, timeless: true,
    coverage: { de: 'Länder mit Sanktionsregimen der EU und der UN; thematische Regime (Terrorismus, Cyber) ohne Land fehlen auf der Karte', en: 'Countries with EU and UN sanctions regimes; thematic regimes (terrorism, cyber) without a country are not on the map' },
    quality: 'official', attribution: 'EU Sanctions Map (sanctionsmap.eu)',
    description: {
      de: 'Ein Punkt je Land (Landesmittelpunkt, kein Ereignisort) mit allen geltenden Regimen, wer sie beschlossen hat und dem Stand der letzten Änderung. Einzelne gelistete Personen zeigt die Karte nicht.',
      en: 'One point per country (country centre, not an event location) with all regimes in force, who adopted them and the date of the last amendment. The map does not show individual listed persons.',
    },
    load: (ctx) => sanctionsLayer(ctx),
  },
  {
    ...base, id: 'international-crises', de: 'Internationale Krisen', en: 'International crises', order: 7, render: 'point', icon: 'warning', color: 'var(--sev-4)',
    sourceIds: ['us-travel', 'easa-czib'], get refreshSec() { return sourceInterval('us-travel', 21_600); }, timeless: true, relatedTo: ['travel-advisories', 'airspace-restrictions'],
    coverage: WORLD, quality: 'derived', attribution: 'U.S. Department of State · EASA',
    description: {
      de: 'Abgeleitet, keine eigene Bewertung: Länder mit amtlichem Warnsignal höchster Stufe, also US-Reisewarnung Stufe 4 („Do not travel“) oder aktives EASA-Bulletin zum Luftraum. Jedes Signal steht mit Quelle und Stand im Eintrag.',
      en: 'Derived, no own assessment: countries with an official warning of the highest level, i.e. US travel advisory level 4 ("Do not travel") or an active EASA airspace bulletin. Each signal is listed with source and date.',
    },
    load: (ctx) => crisesLayer(ctx),
  },
  {
    ...base, id: 'diplomacy', de: 'Diplomatische Entwicklungen', en: 'Diplomatic developments', order: 8, render: 'point', icon: 'document', color: 'var(--series-1)',
    sourceIds: ['gdelt-events', 'news-un', 'news-eu-commission', 'news-eu-council', 'news-uk-fcdo'], get refreshSec() { return sourceInterval('gdelt-events', 900); },
    timeFiltered: true, inspector: 'article',
    coverage: { de: 'Weltweit; Meldungen nur mit eindeutigem Ort im Titel', en: 'Worldwide; reports only with an unambiguous place in the headline' }, quality: 'media',
    attribution: `Nachrichtenfeeds (UN, EU, FCDO, Agenturen) · ${GDELT_ATTR}`,
    description: {
      de: 'Meldungen der Feeds von UN, EU-Kommission, EU-Rat und britischem Außenministerium sowie Nachrichten über Gipfel, Verhandlungen und Abkommen mit eindeutigem Ort, dazu maschinell kodierte Konsultationen und Abbruch von Beziehungen (GDELT CAMEO 04, 05, 16). Sind „Nachrichten Welt“ und diese Ebene an, erscheint jede Meldung nur hier.',
      en: 'Reports from the UN, EU Commission, EU Council and UK foreign office feeds and news about summits, talks and agreements with an unambiguous place, plus machine-coded consultations and reduced relations (GDELT CAMEO 04, 05, 16). With "World news" also on, each report appears only here.',
    },
    load: (ctx) => diplomacy(ctx),
  },
  {
    ...base, id: 'travel-advisories', de: 'Reisewarnungen', en: 'Travel advisories', order: 11, render: 'point', icon: 'warning', color: 'var(--sev-3)',
    sourceIds: ['us-travel'], get refreshSec() { return sourceInterval('us-travel', 21_600); }, timeless: true,
    coverage: { de: 'Rund 200 Länder; Sicht des US-Außenministeriums (das Auswärtige Amt ist automatisch nicht abrufbar)', en: 'About 200 countries; view of the US Department of State (the German Foreign Office cannot be fetched automatically)' },
    quality: 'official', attribution: 'U.S. Department of State, travel.state.gov',
    description: {
      de: 'Reisewarnstufe 1 bis 4 je Land mit den genannten Gefahren (bewaffneter Konflikt, Terrorismus, Unruhen …). Punkt am Landesmittelpunkt, Farbe nach Stufe. Teilgebiete mit höherer Stufe nennt der verlinkte Hinweis.',
      en: 'Travel advisory level 1 to 4 per country with the named risks (armed conflict, terrorism, unrest …). Point at the country centre, colour by level. Sub-regions with a higher level are named in the linked advisory.',
    },
    load: (ctx) => travelLayer(ctx),
  },
  {
    ...base, id: 'humanitarian-crises', de: 'Humanitäre Krisen', en: 'Humanitarian crises', order: 12, render: 'point', icon: 'ring', color: 'var(--series-4)',
    sourceIds: ['gdacs', 'reliefweb'], get refreshSec() { return sourceInterval('gdacs', 900); }, relatedTo: ['disasters'],
    coverage: WORLD, quality: 'official', attribution: 'GDACS (EC JRC / UN OCHA) · ReliefWeb (UN OCHA, nur mit Appname)',
    description: {
      de: 'Laufende Katastrophen mit GDACS-Alarmstufe Orange oder Rot; mit ReliefWeb-Appname zusätzlich alle laufenden Krisen aus ReliefWeb, auch komplexe Notlagen und Konflikte. Ohne Appname fehlen Krisen ohne Naturereignis.',
      en: 'Ongoing disasters with GDACS alert level orange or red; with a ReliefWeb appname also all current crises from ReliefWeb, including complex emergencies and conflicts. Without an appname, crises without a natural hazard are missing.',
    },
    load: (ctx) => humanitarianLayer(ctx),
  },
  {
    ...base, id: 'displacement', de: 'Regionale Fluchtbewegungen', en: 'Regional displacement', order: 13, render: 'point', icon: 'people', color: 'var(--series-7)',
    sourceIds: ['unhcr'], get refreshSec() { return sourceInterval('unhcr', 86_400); }, timeless: true,
    coverage: { de: 'Herkunftsländer mit mindestens 1.000 Geflüchteten, Asylsuchenden oder Binnenvertriebenen', en: 'Countries of origin with at least 1,000 refugees, asylum seekers or IDPs' },
    quality: 'official', attribution: 'UNHCR Refugee Population Statistics Database',
    description: {
      de: 'Jahresbestand je Herkunftsland (Geflüchtete, Asylsuchende, Binnenvertriebene) laut UNHCR, neuestes verfügbares Jahr. Keine laufenden Bewegungen: Es gibt keine freie Quelle für aktuelle Fluchtrouten.',
      en: 'Annual stock per country of origin (refugees, asylum seekers, IDPs) according to UNHCR, latest available year. No ongoing movements: there is no free source for current flight routes.',
    },
    load: (ctx) => displacementLayer(ctx),
  },
] satisfies LayerDef[] as LayerDef[];
