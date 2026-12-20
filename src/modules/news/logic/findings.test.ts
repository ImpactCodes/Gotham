/**
 * Befunde der zweiten Datenprüfung (docs/review/data-verifier-2.md, N1, N2, N11, N13) und Wünsche aus U4.
 * Jeder Block zeigt zuerst den Fehler, den der Bericht beschreibt, dann das Verhalten danach.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadGazetteer, parseFeed } from '@/core/parse';
import { priorityOf } from './categories';
import { ClusterIndex, countIndependent, type ClusterInput } from './cluster';
import { FEEDS, feedById, publisherShort } from './feeds';
import { isDateUnknown, toArticle, toClusterInput } from './ingest';
import { firstSources } from './origin';
import { placeOf, regionCodes } from './place';
import { groupArticles, present } from './query';
import type { ArticleRow } from './types';

const NOW = Date.UTC(2026, 11, 17, 21, 0, 0);
const HOUR = 3_600_000;
let n = 0;
const art = (publisher: string, title: string, summary = '', extra: Partial<ClusterInput> = {}): ClusterInput =>
  ({ id: `f${++n}`, publisher, title, summary, lang: 'de', publishedAt: NOW, ...extra });
const feed = (id: string) => FEEDS.find((f) => f.id === id)!;
const row = (o: Partial<ArticleRow>): ArticleRow => ({
  id: `r${++n}`, feed_id: 'ts-inland', publisher: 'ARD-aktuell / tagesschau.de', title: 'Titel', summary: null, url: `https://example.org/${n}`,
  published_at: NOW - HOUR, fetched_at: NOW, scope: 'DE', category: 'federal', lang: 'de', region: null, country: null,
  lat: null, lon: null, place: null, priority: 0, cluster_id: null, agency: null, ...o,
});

beforeAll(() => loadGazetteer());

/* ── N1: wortgleiche Meldung bei mehreren Verlagen ────────────────────── */
describe('N1: gemeinsame Herkunft wortgleicher Meldungen', () => {
  const title = 'Bundestag beschließt Reform der Schuldenbremse';
  it('zählt dieselbe Schlagzeile bei drei Verlagen ohne Agenturhinweis als eine Herkunft', () => {
    expect(countIndependent([art('ZDF', title), art('NDR', title), art('shz', title)])).toBe(1);
  });
  it('erkennt den gekürzten Agenturtext als Kopie des vollen', () => {
    const full = 'Der Bundestag hat am Donnerstag mit Zweidrittelmehrheit eine Lockerung der Schuldenbremse beschlossen. Künftig sollen '
      + 'Verteidigungsausgaben oberhalb von einem Prozent der Wirtschaftsleistung nicht mehr auf die Kreditobergrenze angerechnet werden. '
      + 'Zugleich richtet der Bund ein Sondervermögen von 500 Milliarden Euro für Brücken, Schienen, Schulen und Krankenhäuser ein, aus dem '
      + 'die Länder 100 Milliarden Euro erhalten. Die Opposition kritisierte das Verfahren als überhastet und kündigte eine Klage vor dem '
      + 'Bundesverfassungsgericht an. Der Bundesrat muss der Grundgesetzänderung noch zustimmen; die Abstimmung in der Länderkammer ist '
      + 'für Freitag kommender Woche angesetzt. Ökonomen erwarten von dem Paket einen deutlichen Wachstumsschub, warnen aber vor steigenden '
      + 'Zinsen und einer höheren Schuldenquote. Die Grünen hatten ihre Zustimmung an zusätzliche Mittel für den Klimaschutz geknüpft, die '
      + 'nun in Höhe von 100 Milliarden Euro in den Klima- und Transformationsfonds fließen sollen.';
    const short = `${full.slice(0, 200).trimEnd()}…`;
    expect(countIndependent([art('ZDF', 'Schuldenbremse gelockert', full), art('NDR', 'Mehr Geld für Verteidigung und Infrastruktur', short)])).toBe(1);
  });
  it('wertet kurze oder verschiedene Anrisse weiter als eigene Berichte', () => {
    expect(countIndependent([
      art('ZDF', 'Schuldenbremse: Was die Reform bedeutet', 'Der Bundestag hat die Reform beschlossen.'),
      art('NDR', 'Reform der Schuldenbremse beschlossen', 'Der Bundestag hat die Reform beschlossen. Länder dürfen künftig mehr Kredite aufnehmen, sagte Finanzminister Klingbeil im Plenum.'),
    ])).toBe(2);
  });
});

/* ── N2: Kartenort nur im Land des Feeds ──────────────────────────────── */
describe('N2: Region des Feeds als harte Grenze', () => {
  const inSh = (p: { lat: number | null; lon: number | null }) => p.lat == null || (p.lat > 53.3 && p.lat < 55.1 && p.lon! > 7.8 && p.lon! < 11.4 && !(p.lat < 53.4 && p.lon! > 9.7));
  it.each(['shz', 'kn', 'ndr-sh', 'ts-sh'])('„Unfall in Buchholz“ aus %s landet nicht in der Nordheide', (id) => {
    const p = placeOf(feed(id), 'Unfall in Buchholz: Zwei Verletzte');
    expect(p.name).not.toBe('Buchholz in der Nordheide');
    expect(inSh(p)).toBe(true);
  });
  it('„Brand in Mölln“ aus ndr-mv landet nicht in Schleswig-Holstein', () => {
    const p = placeOf(feed('ndr-mv'), 'Brand in Mölln');
    expect(p.lat == null || (p.lat > 53.5 && p.lat < 53.7 && p.lon! > 13 && p.lon! < 13.2)).toBe(true);
    // Aus Schleswig-Holstein ist dasselbe Mölln richtig
    expect(placeOf(feed('ndr-sh'), 'Brand in Mölln')).toMatchObject({ name: 'Mölln', lat: 53.621, lon: 10.687 });
  });
  it('setzt keinen Punkt außerhalb des Landes, auch nicht für bekannte Städte', () => {
    expect(placeOf(feed('ts-sh'), 'Großbrand in Hamburg-Billbrook').lat).toBeNull();
    expect(placeOf(feed('ndr-hh'), 'Großbrand in Hamburg-Billbrook').name).toBe('Hamburg');
    expect(placeOf(feed('mdr'), 'Unfall in Leipzig: Straßenbahn entgleist').name).toBe('Leipzig');
    expect(placeOf(feed('mdr'), 'Unfall in Kiel: Straßenbahn entgleist').lat).toBeNull();
  });
  it('ordnet jedem Bundesland der Feedliste den admin1-Code des Ortsverzeichnisses zu', () => {
    const names = new Map(readFileSync('src/core/data/gazetteer.txt', 'utf8').split('\n').filter((l) => l.startsWith('R\tDE.'))
      .map((l) => { const f = l.split('\t'); return [f[1], f[4].split('|')] as const; }));
    const regions = [...new Set(FEEDS.flatMap((f) => (f.region ? [f.region] : [])))];
    expect(regions.length).toBeGreaterThan(15);
    for (const region of regions) {
      const codes = regionCodes(region);
      expect([region, codes?.length]).toEqual([region, region.split('/').length]);
      region.split('/').forEach((r, i) => expect([r, names.get(codes![i])?.some((n) => n === r || n === `Land ${r}`)]).toEqual([r, true]));
    }
    expect(regionCodes('Atlantis')).toBeNull();
  });
  it.each([
    // Harburg ist ein Hamburger Bezirk
    ['pp-pol-land5', 'POL-HH: 261217-1. Hamburg / Harburg: Einbruch in Wohnung', 'Hamburg'],
    ['pp-polizei', 'POL-HH: 261217-1. Hamburg / Harburg: Einbruch in Wohnung', 'Hamburg'],
    ['pp-pol-land11', 'POL-SE: Bad Segeberg / Kreis Segeberg: Unfall auf der B206', 'Bad Segeberg'],
    // Ein Ort außerhalb des Landes zählt weiter als zweite Nennung: kein Punkt in Kiel
    ['ts-sh', 'Kiel/Hamburg: Streik bei der Bahn', null],
    ['ndr-sh', 'Zugausfälle zwischen Hamburg und Kiel', null],
    ['ndr-sh', 'Kiel: Mann aus Hamburg festgenommen', 'Kiel'],
  ])('setzt bei „Ort / Zusatz“ und mehreren Orten keinen falschen Ort: %s „%s“', (id, title, name) => {
    expect(placeOf(feed(id), title).name).toBe(name);
  });
  it.each([
    ['pp-pol-land11', 'POL-IZ: 261217.5 Burg / Dithmarschen: 11-Jährige vermisst'],
    ['pp-pol-land11', 'POL-IZ: 261217.5 Burg/Dithmarschen: 11-Jährige vermisst'],
    ['shz', 'Unfall in Burg in Dithmarschen: Radfahrer verletzt'],
    ['shz', 'Feuer in Burg / Dithmarschen'],
    ['ndr-sh', 'Großbrand in Burg (Dithmarschen)'],
  ])('erkennt Burg in Dithmarschen: %s „%s“', (id, title) => {
    expect(placeOf(feed(id), title)).toMatchObject({ name: 'Burg (Dithmarschen)', lat: 53.998, lon: 9.257 });
  });
});

/* ── N11: Senderverbund und gemeinsame Erstquelle ─────────────────────── */
describe('N11: Verbund und Erstquelle', () => {
  it('ordnet nur die eindeutigen ARD-Anstalten dem Verbund zu', () => {
    const ard = FEEDS.filter((f) => f.group === 'ARD').map((f) => f.source);
    expect(new Set(ard)).toEqual(new Set(['news-tagesschau', 'news-ndr', 'news-mdr', 'news-rbb', 'news-wdr', 'news-swr', 'news-hr']));
    for (const id of ['zdf-top', 'dlf-nach', 'dw-de2', 'shz', 'kn', 'spiegel-top']) expect(feed(id).group).toBeUndefined();
  });
  it('zählt einen NDR-Bericht, den tagesschau.de umtitelt und der MDR übernimmt, einmal', () => {
    const rows = [
      row({ feed_id: 'ndr-nds', publisher: 'NDR', title: 'Hochwasser an der Elbe: Pegel steigen weiter' }),
      row({ feed_id: 'ts-inland', publisher: 'ARD-aktuell / tagesschau.de', title: 'Elbe-Hochwasser: Lage spitzt sich zu' }),
      row({ feed_id: 'mdr', publisher: 'MDR', title: 'Pegel an der Elbe steigen: Hochwasserwarnung' }),
    ];
    expect(countIndependent(rows.map(toClusterInput))).toBe(1);
    expect(countIndependent([...rows, row({ feed_id: 'zdf-top', publisher: 'ZDF', title: 'Elbe tritt über die Ufer' })].map(toClusterInput))).toBe(2);
  });
  it('erkennt die Polizei als gemeinsame Erstquelle umformulierter Meldungen', () => {
    expect(countIndependent([
      art('Presseportal', 'POL-IZ: 261217.4 Meldorf: Einbrecher erbeuten Bargeld', 'Meldorf (ots) - In der Nacht zu Donnerstag sind Unbekannte in ein Wohnhaus eingebrochen.'),
      art('shz', 'Einbruch in Meldorf: Täter erbeuten Bargeld', 'Unbekannte sind in ein Wohnhaus in Meldorf eingebrochen, teilte die Polizei am Donnerstag mit.'),
      art('Madsack/KN', 'Meldorf: Einbrecher stehlen Bargeld aus Wohnhaus', 'Wie die Polizei mitteilte, kamen die Täter in der Nacht.'),
      art('NDR', 'Einbrecher in Meldorf unterwegs', 'Nach Angaben der Polizei entkamen die Täter unerkannt.'),
    ])).toBe(1);
  });
  it('wertet bloße Erwähnungen der Polizei nicht als Erstquelle', () => {
    expect(firstSources('Polizei sucht Zeugen nach Unfall', 'Die Polizei sperrte die Straße. Ein Reporter sprach mit Anwohnern.')).toEqual([]);
    expect(firstSources('Reform der Polizei', 'Der Landtag berät über das Polizeigesetz.')).toEqual([]);
    expect(firstSources('Unfall auf der A7', 'Zwei Menschen wurden verletzt, sagte ein Polizeisprecher.')).toEqual(['Polizei']);
    expect(firstSources('FW-SE: Feuer in Scheune', 'Bad Segeberg (ots) - Die Feuerwehr löschte.')).toEqual(['Feuerwehr']);
    expect(firstSources('Brand in Wohnhaus', 'Das Feuer brach im Keller aus, according to police.')).toEqual(['Polizei']);
    expect(countIndependent([
      art('shz', 'Unfall auf der B5: Zwei Verletzte', 'Die Polizei sperrte die Straße für drei Stunden.'),
      art('Madsack/KN', 'Schwerer Unfall bei Heide', 'Ein Reporter sprach mit Anwohnern, die den Knall hörten.'),
    ])).toBe(2);
  });
  it('nennt Redaktionen statt unabhängiger Quellen', () => {
    expect(priorityOf({ title: 'Titel', publishedAt: NOW, independent: 3 }, NOW).reason).toEqual({ de: '3 Redaktionen berichten', en: '3 newsrooms report this' });
  });
});

/* ── N13: Herkunft des Feeds, ganze Gruppe, Ketten ────────────────────── */
describe('N13: Herkunft des Feeds getrennt vom Ort des Inhalts', () => {
  it('führt Herkunft des Feeds und Land des Geschehens getrennt', () => {
    const p = placeOf(feed('shz'), 'Großbrand in Kopenhagen: Börse in Flammen');
    // Gespeicherte Felder wie bisher (die Oberfläche liest sie als Region des Feeds)
    expect(p).toMatchObject({ country: 'DE', region: 'Schleswig-Holstein', lat: null });
    expect(p).toMatchObject({ feedCountry: 'DE', feedRegion: 'Schleswig-Holstein', sceneCountry: 'DK' });
    expect(placeOf(feed('ts-sh'), 'Großbrand in Kiel: Lagerhalle zerstört')).toMatchObject({ sceneCountry: 'DE', feedRegion: 'Schleswig-Holstein' });
    expect(placeOf(feed('mdr'), 'Landtag berät Haushalt')).toMatchObject({ feedRegion: 'Sachsen/Sachsen-Anhalt/Thüringen', region: null, sceneCountry: null });
    expect(placeOf(feed('bbc-world'), 'Explosion in Kharkiv')).toMatchObject({ country: 'UA', feedCountry: null, feedRegion: null, sceneCountry: 'UA' });
  });
  it('zeigt die Herkunft an jeder Meldung', () => {
    const a = present(row({ feed_id: 'shz', publisher: 'Schleswig-Holsteinischer Zeitungsverlag', country: 'DE', region: 'Schleswig-Holstein' }), NOW);
    expect(a.feedOrigin).toEqual({ country: 'DE', region: 'Schleswig-Holstein' });
    expect(a.scene).toEqual({ country: null, region: null });
    const kiel = present(row({ feed_id: 'ts-sh', country: 'DE', region: 'Schleswig-Holstein', place: 'Kiel', lat: 54.3, lon: 10.1 }), NOW);
    expect(kiel.scene).toEqual({ country: 'DE', region: 'Schleswig-Holstein' });
    const world = present(row({ feed_id: 'bbc-world', publisher: 'BBC News', scope: 'WORLD', country: 'UA' }), NOW);
    expect([world.feedOrigin, world.scene]).toEqual([{ country: null, region: null }, { country: 'UA', region: null }]);
  });
  it('verkettet täglich gleich lautende Titel eines Verlags nicht über Tage', () => {
    const index = new ClusterIndex();
    const t = 'Wetter in Schleswig-Holstein: Sonne, Wolken und Nordwestwind an der Küste';
    const ids = [72, 48, 24, 0].map((h) => index.assign(art('NDR', t, '', { publishedAt: NOW - h * HOUR }), NOW));
    expect(new Set(ids).size).toBe(4);
    // Dieselbe Meldung unter zweiter Adresse kurz darauf gehört weiter dazu
    const again = new ClusterIndex();
    const [a, b] = [3, 0].map((h) => again.assign(art('NDR', t, '', { publishedAt: NOW - h * HOUR }), NOW));
    expect(a).toBe(b);
  });
});

/* ── Parser bis zur gespeicherten Zeile (Wunsch U4, K1) ───────────────── */
describe('Proben bis zur Zeile', () => {
  const SAMPLES: [string, string][] = [
    ['aljazeera', 'aj'], ['bbc_world', 'bbc-world'], ['dlf', 'dlf-nach'], ['dw_en_top', 'dw-en-top'], ['euronews', 'euronews-en'],
    ['france24', 'f24-en'], ['gdacs', 'gdacs'], ['guardian_world', 'guardian-world'], ['heise_atom', 'heise'], ['ndr_sh_rdf', 'ndr-sh'],
    ['presseportal_polizei_sh', 'pp-pol-land11'], ['tagesschau_inland', 'ts-inland'], ['tagesschau_sh', 'ts-sh'], ['un_news', 'un-world'],
    ['usgs_atom', 'usgs-eq'], ['zdfheute', 'zdf-top'],
  ];
  it.each(SAMPLES)('feed_%s.xml: jeder Eintrag wird eine Zeile, jedes vollständige Datum bleibt erhalten', async (file, id) => {
    const xml = readFileSync(`docs/research/samples/feed_${file}.xml`, 'utf8');
    const blocks = xml.split(/<(?:item|entry)[\s>]/).slice(1);
    const rows = (await Promise.all(parseFeed(xml, { baseUrl: feed(id).url }).map((i) => toArticle(i, feed(id), NOW + 4 * HOUR)))).flatMap((d) => d?.row ?? []);
    expect(rows).toHaveLength(blocks.length);
    blocks.forEach((b, k) => expect([k, isDateUnknown(rows[k])]).toEqual([k, !/<(pubDate|published|updated|dc:date)>[^<]+<\/\1>/.test(b)]));
  });
});

/* ── Wünsche aus U4 ───────────────────────────────────────────────────── */
describe('U4: feste Reihenfolge und Kurznamen', () => {
  it('wählt bei gleicher Zeit immer dieselbe Leitmeldung und Reihenfolge', () => {
    const rows = ['c', 'a', 'b'].map((id) => row({ id, cluster_id: 'g', publisher: id }));
    const one = groupArticles(rows, NOW)[0];
    const two = groupArticles([...rows].reverse(), NOW)[0];
    expect(one.lead.id).toBe(two.lead.id);
    expect(one.articles.map((a) => a.id)).toEqual(two.articles.map((a) => a.id));
    const clusters = [row({ id: 'x', cluster_id: 'x' }), row({ id: 'y', cluster_id: 'y' })];
    expect(groupArticles(clusters, NOW).map((c) => c.id)).toEqual(groupArticles([...clusters].reverse(), NOW).map((c) => c.id));
  });
  it('hat einen Kurznamen je Feed', () => {
    expect(['ts-sh', 'shz', 'kn', 'dlf-nach', 'guardian-world', 'gdacs', 'ndr-sh'].map((id) => feedById(id)?.short))
      .toEqual(['tagesschau', 'shz', 'KN', 'DLF', 'Guardian', 'GDACS', 'NDR']);
    expect(FEEDS.every((f) => f.short && f.short.length <= 16)).toBe(true);
    expect(publisherShort('Unbekannter Verlag')).toBe('Unbekannter Verlag');
  });
});
