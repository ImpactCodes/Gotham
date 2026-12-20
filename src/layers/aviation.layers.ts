/**
 * Kartenebenen Luftfahrt (Anforderung 07.3 und 14, dazu AIR2: Militärluftfahrt, Drohnen, Militärflugplätze).
 *
 * Alle zivilen Flugzeug-Ebenen und „Drohnen (UAV)" teilen sich einen Abruf je Intervall (`modules/aviation/logic/feed.ts`) und
 * laden nur bei sichtbarer Karte und mit einem Ausschnitt, den ein Abruf abdeckt (`trafficGate`). Dieselben Flugzeuge liefern
 * „Live-Flugverkehr" und die Fachebenen mit derselben Kennung (`quelle:hex`); über `relatedTo` behalten die Fachebenen ihre
 * Flugzeuge, „Live-Flugverkehr" zeigt den Rest.
 *
 * Militärisch gekennzeichnete Flugzeuge (`dbFlags` Bit 1) erscheinen nur in „Militärluftfahrt" (weltweit über `/v2/mil`, eigenes
 * Intervall, `military.ts`), nie in den zivilen Ebenen. Zivile Ebenen nennen „Militärluftfahrt" in `relatedTo`, damit mit
 * OpenSky (ohne Kennzeichnung) über den gemeinsamen Schlüssel `icao24:<hex>` keine Dublette entsteht.
 * Militärflugplätze tragen dieselbe Kennung wie in „Flughäfen"/„Flugplätze" und bleiben bei aktiver Ebene nur dort.
 */
import { sourceInterval } from '@/core/source';
import type { Bi, LayerDef } from '@/core/types';
import { aviationIntervalSec, MILITARY_LAYER, militaryIntervalSec } from '@/modules/aviation/logic/budget';
import {
  airportLayer, densityLayer, droneLayer, faaLayer, metarLayer, militaryAirfieldLayer, militaryGate, militaryLayer, trafficGate, trafficLayer,
} from '@/modules/aviation/logic/layers';

const WORLD: Bi = { de: 'Weltweit', en: 'Worldwide' };
const RECEIVERS: Bi = {
  de: 'Wo Empfänger der Gemeinschaft stehen: dicht über Europa und Nordamerika, lückenhaft über Meeren, Afrika und Teilen Asiens. Höchstens 250 NM um die Kartenmitte je Abruf.',
  en: 'Where community receivers exist: dense over Europe and North America, patchy over oceans, Africa and parts of Asia. At most 250 NM around the map centre per request.',
};
const USA: Bi = { de: 'Nur Flughäfen in den USA', en: 'US airports only' };
const MILITARY_COVERAGE: Bi = {
  de: 'Weltweit, soweit Empfänger der Gemeinschaft die Flugzeuge hören. Nur was ADS-B oder Mode S sendet: Viele Militärflugzeuge, besonders Kampfflugzeuge im Einsatz, senden nicht oder ohne Position.',
  en: 'Worldwide, as far as community receivers hear the aircraft. Only what transmits ADS-B or Mode S: many military aircraft, especially fighters on missions, do not transmit or send no position.',
};

const traffic = {
  category: 'aviation', render: 'point', cluster: false, label: true, sourceIds: ['adsblol', 'opensky'] as string[], bboxDependent: true,
  coverage: RECEIVERS, quality: 'community', inspector: 'aircraft', attribution: 'adsb.lol (ODbL 1.0) · OpenSky Network', blocked: trafficGate,
} as const;

const DRONES = 'aviation-drones';
const MILITARY_AIRFIELDS = 'military-airfields';
const SPECIALISED = ['aviation-passenger', 'aviation-cargo', 'aviation-helicopters', 'aviation-ga', DRONES];

export default [
  {
    ...traffic, id: 'aviation-live', de: 'Live-Flugverkehr', en: 'Live air traffic', order: 10, icon: 'plane', color: 'var(--cat-aviation)',
    get refreshSec() { return aviationIntervalSec(); }, relatedTo: [...SPECIALISED, MILITARY_LAYER],
    description: {
      de: 'Ziviler Flugverkehr aus ADS-B und MLAT. Abrufintervall nach Modus (ECO 90 s bis HIGH FREQUENCY 5 s); dazwischen rechnet die Karte die Position aus Kurs und Geschwindigkeit weiter und kennzeichnet Schätzungen. Ohne Schlüssel 500 Abrufe am Tag. Militärisch gekennzeichnete Flugzeuge stehen in „Militärluftfahrt".',
      en: 'Civil air traffic from ADS-B and MLAT. Request interval by mode (ECO 90 s to HIGH FREQUENCY 5 s); in between the map extrapolates from track and speed and marks estimates. Without a key 500 requests per day. Aircraft flagged as military are in "Military aviation".',
    },
    load: (ctx) => trafficLayer('aviation-live', ctx),
  },
  {
    ...traffic, id: 'aviation-passenger', de: 'Passagierflugzeuge', en: 'Passenger aircraft', order: 20, icon: 'plane', color: 'var(--series-2)',
    get refreshSec() { return aviationIntervalSec(); }, relatedTo: [MILITARY_LAYER],
    description: {
      de: 'Flüge mit Rufzeichen eines Linien- oder Charterbetreibers (z. B. DLH400) und passendem Muster. Frachtbetreiber stehen in eigener Ebene.',
      en: 'Flights with the call sign of an airline or charter operator (e.g. DLH400) and a matching type. Cargo operators have their own layer.',
    },
    load: (ctx) => trafficLayer('aviation-passenger', ctx, (a) => a.group === 'passenger'),
  },
  {
    ...traffic, id: 'aviation-cargo', de: 'Frachtflugzeuge', en: 'Cargo aircraft', order: 30, icon: 'plane', color: 'var(--series-8)',
    get refreshSec() { return aviationIntervalSec(); }, relatedTo: [MILITARY_LAYER],
    description: {
      de: 'Flüge reiner Frachtbetreiber (FedEx, UPS, DHL, Lufthansa Cargo, Cargolux …), erkannt am Rufzeichen. Fracht im Passagierflugzeug ist nicht erkennbar.',
      en: 'Flights of dedicated cargo operators (FedEx, UPS, DHL, Lufthansa Cargo, Cargolux …), identified by call sign. Cargo on passenger aircraft cannot be identified.',
    },
    load: (ctx) => trafficLayer('aviation-cargo', ctx, (a) => a.group === 'cargo'),
  },
  {
    ...traffic, id: 'aviation-helicopters', de: 'Zivilhubschrauber', en: 'Civil helicopters', order: 40, icon: 'plane', color: 'var(--series-6)',
    get refreshSec() { return aviationIntervalSec(); }, relatedTo: [MILITARY_LAYER],
    description: {
      de: 'Hubschrauber nach Emitterkategorie (A7) oder Muster. Viele fliegen tief und sind nur nahe einem Empfänger sichtbar.',
      en: 'Helicopters by emitter category (A7) or type. Many fly low and are only visible near a receiver.',
    },
    load: (ctx) => trafficLayer('aviation-helicopters', ctx, (a) => a.group === 'helicopter'),
  },
  {
    ...traffic, id: 'aviation-ga', de: 'Allgemeine Luftfahrt', en: 'General aviation', order: 50, icon: 'plane', color: 'var(--series-7)',
    get refreshSec() { return aviationIntervalSec(); }, relatedTo: [MILITARY_LAYER],
    description: {
      de: 'Privat- und Geschäftsflugzeuge, Segelflugzeuge, Ultraleichte: alles ohne Rufzeichen eines Betreibers. Viele kleine Flugzeuge senden kein ADS-B.',
      en: 'Private and business aircraft, gliders, ultralights: everything without an operator call sign. Many small aircraft do not transmit ADS-B.',
    },
    load: (ctx) => trafficLayer('aviation-ga', ctx, (a) => a.group === 'ga'),
  },
  {
    id: MILITARY_LAYER, de: 'Militärluftfahrt', en: 'Military aviation', category: 'aviation', order: 52, render: 'point', cluster: false, label: true,
    icon: 'jet', color: 'var(--critical)', sourceIds: ['adsblol'], bboxDependent: false, relatedTo: [DRONES], inspector: 'aircraft',
    // Neu gezeichnet im Takt der zivilen Ebenen (Ziele im Ausschnitt ohne eigenen Abruf), weltweit abgerufen nur im eigenen Intervall
    get refreshSec() { return Math.min(aviationIntervalSec(), militaryIntervalSec()); },
    coverage: MILITARY_COVERAGE, quality: 'community', attribution: 'adsb.lol (ODbL 1.0)', blocked: militaryGate,
    description: {
      de: 'Flugzeuge, die adsb.lol in seiner Datenbank als militärisch kennzeichnet (dbFlags Bit 1), weltweit in einem Abruf (/v2/mil), standardmäßig alle 5 Minuten (12 Abrufe je Stunde aus dem Tageskontingent von adsb.lol); im Kartenausschnitt der zivilen Ebenen zusätzlich in deren Takt ohne weiteren Abruf. Kampfjet-Symbol, Hubschrauber als Hubschrauber, Drohnen als Drohne. Keine Vermutung aus Rufzeichen oder Adressbereichen: Fehlt die Kennzeichnung, erscheint ein Flugzeug in den zivilen Ebenen. Nur öffentlich gesendete Daten.',
      en: 'Aircraft that adsb.lol flags as military in its database (dbFlags bit 1), worldwide in one request (/v2/mil), every 5 minutes by default (12 requests per hour from the adsb.lol daily quota); within the view of the civil layers also at their pace without an extra request. Fighter-jet symbol, helicopters as helicopters, drones as drones. No guessing from call signs or address ranges: without the flag an aircraft appears in the civil layers. Publicly transmitted data only.',
    },
    load: (ctx) => militaryLayer(ctx),
  },
  {
    ...traffic, id: DRONES, de: 'Drohnen (UAV)', en: 'Drones (UAV)', order: 54, icon: 'drone', color: 'var(--series-4)',
    get refreshSec() { return aviationIntervalSec(); },
    coverage: {
      de: 'Wie die zivilen Flugzeug-Ebenen: höchstens 250 NM um die Kartenmitte je Abruf, nur wo Empfänger stehen. Die meisten Drohnen senden kein ADS-B; die Ebene zeigt nur, was sendet.',
      en: 'Like the civil aircraft layers: at most 250 NM around the map centre per request, only where receivers exist. Most drones do not transmit ADS-B; the layer only shows what does.',
    },
    description: {
      de: 'Unbemannte Luftfahrzeuge im Ausschnitt: Emitterkategorie B6 („Unmanned Aerial Vehicle") oder ein Drohnenmuster laut ICAO Doc 8643 (z. B. Q4 RQ-4 Global Hawk/Triton, Q9 MQ-9 Reaper, HRON Heron, BTB2 Bayraktar TB2). Aus demselben Abruf wie die zivilen Ebenen, ohne zusätzliches Kontingent; militärische Drohnen im Ausschnitt erscheinen hier, außerhalb in „Militärluftfahrt". Kleine Verbraucherdrohnen senden kein ADS-B (in der EU senden sie Remote ID, das nicht über diese Netze läuft).',
      en: 'Unmanned aircraft in view: emitter category B6 ("Unmanned Aerial Vehicle") or a drone type per ICAO Doc 8643 (e.g. Q4 RQ-4 Global Hawk/Triton, Q9 MQ-9 Reaper, HRON Heron, BTB2 Bayraktar TB2). From the same request as the civil layers, without extra quota; military drones in view appear here, elsewhere in "Military aviation". Small consumer drones do not transmit ADS-B (in the EU they transmit Remote ID, which does not run over these networks).',
    },
    load: (ctx) => droneLayer(ctx),
  },
  {
    id: 'airports', de: 'Flughäfen', en: 'Airports', category: 'aviation', order: 60, render: 'point', icon: 'square', color: 'var(--text-2)',
    label: true, sourceIds: ['ourairports'], refreshSec: 0, timeless: true, relatedTo: [MILITARY_AIRFIELDS],
    coverage: WORLD, quality: 'community', attribution: 'OurAirports (Public Domain)',
    description: {
      de: 'Große und mittlere Verkehrsflughäfen aus OurAirports, mit ICAO- und IATA-Kennung. Die Liste wird wöchentlich neu geladen.',
      en: 'Large and medium airports from OurAirports with ICAO and IATA codes. The list is reloaded weekly.',
    },
    load: (ctx) => airportLayer('airports', ctx, true),
  },
  {
    id: 'airfields', de: 'Flugplätze', en: 'Airfields', category: 'aviation', order: 70, render: 'point', icon: 'dot', color: 'var(--text-2)',
    label: true, sourceIds: ['ourairports'], refreshSec: 0, timeless: true, bboxDependent: true, minZoom: 7, relatedTo: ['airports', MILITARY_AIRFIELDS],
    coverage: WORLD, quality: 'community', attribution: 'OurAirports (Public Domain)',
    description: {
      de: 'Kleine Flugplätze, Hubschrauber- und Wasserlandeplätze aus OurAirports. Wegen der Menge erst ab Zoomstufe 7. Angaben werden von Freiwilligen gepflegt.',
      en: 'Small airfields, heliports and seaplane bases from OurAirports. Because of their number only from zoom level 7. Maintained by volunteers.',
    },
    load: (ctx) => airportLayer('airfields', ctx, false),
  },
  {
    id: MILITARY_AIRFIELDS, de: 'Militärflugplätze', en: 'Military airfields', category: 'aviation', order: 75, render: 'point', icon: 'airbase',
    color: 'var(--critical)', label: true, sourceIds: ['wikidata-airbases', 'ourairports'], refreshSec: 0, timeless: true,
    coverage: {
      de: 'Weltweit, soweit Wikidata und OurAirports übereinstimmen (Stand 19.12.2026: 521 Plätze, 29 in Deutschland). Plätze ohne ICAO-Kennung und gemeinsam zivil genutzte Flughäfen ohne militärischen Namen fehlen.',
      en: 'Worldwide where Wikidata and OurAirports agree (as of 19 Dec 2026: 521 airfields, 29 in Germany). Airfields without an ICAO code and joint civil airports without a military name are missing.',
    },
    quality: 'community', attribution: 'Wikidata (CC0) · OurAirports (Public Domain)',
    description: {
      de: 'Aktive Militärflugplätze: Wikidata führt den Platz als Militärflugplatz (ohne Schließdatum), OurAirports kennt ihn unter derselben ICAO-Kennung höchstens 10 km entfernt als nicht geschlossen und nennt ihn heute militärisch (Air Base, Army Airfield, RAF, Naval Air Station …; in Deutschland genügt die militärische Kennung ET..). Lieber weniger, aber belegte Einträge: Aufgelassene Plätze wie Hahn, Bitburg oder Eggebek fallen heraus. Lage aus OurAirports, Namen und Betreiber aus Wikidata; Quelle und Lizenz je Eintrag.',
      en: 'Active military airfields: Wikidata lists the airfield as military (without closing date), OurAirports lists it under the same ICAO code within 10 km as not closed and names it as military today (Air Base, Army Airfield, RAF, Naval Air Station …; in Germany the military code ET.. suffices). Fewer but substantiated entries: abandoned airfields such as Hahn, Bitburg or Eggebek are left out. Location from OurAirports, names and operator from Wikidata; source and licence per entry.',
    },
    load: (ctx) => militaryAirfieldLayer(ctx),
  },
  {
    ...traffic, id: 'aviation-density', de: 'Flugverkehrsdichte', en: 'Air traffic density', order: 80, render: 'heat', label: false, inspector: undefined,
    icon: 'dot', color: 'var(--cat-aviation)', get refreshSec() { return aviationIntervalSec(); },
    description: {
      de: 'Zahl der Flugzeuge in der Luft je Rasterzelle (1°, 0,5° oder 0,25° nach Zoom) aus demselben Abruf wie die Flugzeug-Ebenen, ohne zusätzliches Kontingent. Momentaufnahme, kein Tagesmittel.',
      en: 'Number of airborne aircraft per grid cell (1°, 0.5° or 0.25° by zoom) from the same request as the aircraft layers, without extra quota. Snapshot, not a daily average.',
    },
    load: (ctx) => densityLayer(ctx),
  },
  {
    id: 'airport-delays', de: 'Flughafenverspätungen', en: 'Airport delays', category: 'aviation', order: 90, render: 'point', icon: 'warning',
    color: 'var(--warn)', label: true, sourceIds: ['faa-nas', 'ourairports'], get refreshSec() { return sourceInterval('faa-nas', 300); },
    persist: true, coverage: USA, quality: 'official', attribution: 'FAA NAS Status',
    description: {
      de: 'Bodenverzögerungen, Bodenstopps und Verspätungen der US-Luftfahrtbehörde FAA. Für Europa gibt es keine freie Quelle; dort bleibt die Ebene leer.',
      en: 'Ground delay programs, ground stops and delays from the US FAA. There is no free source for Europe; the layer stays empty there.',
    },
    load: (ctx) => faaLayer('airport-delays', ctx, ['ground-delay', 'ground-stop', 'delay', 'other']),
  },
  {
    id: 'aviation-notices', de: 'Öffentliche Luftfahrtmeldungen', en: 'Public aviation notices', category: 'aviation', order: 100, render: 'point',
    icon: 'document', color: 'var(--sev-3)', label: true, sourceIds: ['faa-nas', 'ourairports'], get refreshSec() { return sourceInterval('faa-nas', 300); },
    persist: true, coverage: USA, quality: 'official', attribution: 'FAA NAS Status',
    description: {
      de: 'Flughafensperrungen aus NOTAMs, die die FAA veröffentlicht, mit Gültigkeit. Europäische NOTAMs gibt es nur mit Konto (EAD) und sind nicht angebunden; Luftraumwarnungen der EASA stehen unter Sicherheitslage.',
      en: 'Airport closures from NOTAMs published by the FAA, with validity. European NOTAMs require an account (EAD) and are not connected; EASA airspace bulletins are under security.',
    },
    load: (ctx) => faaLayer('aviation-notices', ctx, ['closure']),
  },
  {
    id: 'aviation-weather', de: 'Flugwetter', en: 'Aviation weather', category: 'aviation', order: 110, render: 'point', icon: 'wind',
    color: 'var(--info)', label: true, sourceIds: ['aviationweather'], get refreshSec() { return sourceInterval('aviationweather', 600); },
    bboxDependent: true, minZoom: 6, coverage: WORLD, quality: 'official', attribution: 'NOAA/NWS Aviation Weather Center',
    description: {
      de: 'Aktuelle METAR der Wetterstationen an Flughäfen im Ausschnitt, gefärbt nach Flugwetterkategorie (VFR, MVFR, IFR, LIFR). TAF im Flughafenfenster. Ab Zoomstufe 6.',
      en: 'Current METAR of airport weather stations in view, coloured by flight category (VFR, MVFR, IFR, LIFR). TAF in the airport window. From zoom level 6.',
    },
    load: (ctx) => metarLayer(ctx),
  },
] satisfies LayerDef[] as LayerDef[];
