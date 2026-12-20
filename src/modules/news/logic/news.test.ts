import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadGazetteer, parseFeed, type FeedItem } from '@/core/parse';
import { detectAgencies } from './agency';
import { categorize, priorityOf } from './categories';
import { ClusterIndex, countIndependent, type ClusterInput } from './cluster';
import { FEEDS } from './feeds';
import { isDateUnknown, toArticle } from './ingest';
import { foldText, normalizeUrl } from './normalize';
import { placeOf } from './place';
import { groupArticles } from './query';
import { fetchOrder } from './service';

const NOW = Date.UTC(2026, 11, 17, 21, 0, 0);
const HOUR = 3_600_000;
let n = 0;
const art = (publisher: string, title: string, summary = '', extra: Partial<ClusterInput> = {}): ClusterInput =>
  ({ id: `a${++n}`, publisher, title, summary, lang: 'de', publishedAt: NOW, ...extra });
const clusters = (...list: ClusterInput[]) => { const index = new ClusterIndex(); return list.map((a) => index.assign(a, NOW)); };
const item = (o: Partial<FeedItem>): FeedItem => ({ id: 'x', title: 'Titel', summary: '', url: 'https://example.org/a', publishedAt: NOW - HOUR, categories: [], author: null, image: null, lat: null, lon: null, ...o });
const feed = (id: string) => FEEDS.find((f) => f.id === id)!;

beforeAll(() => loadGazetteer());

describe('Feedliste', () => {
  it('enthält 155 Feeds mit eindeutiger Kennung und Adresse', () => {
    expect(FEEDS).toHaveLength(155);
    expect(new Set(FEEDS.map((f) => f.id)).size).toBe(155);
    expect(FEEDS.filter((f) => f.scope === 'DE')).toHaveLength(67);
    expect(FEEDS.every((f) => f.url.startsWith('https://') && f.terms && !/^siehe/.test(f.terms))).toBe(true);
  });
  it('verteilt die Abrufe auf die Anbieter', () => {
    const order = fetchOrder(FEEDS);
    expect(order).toHaveLength(155);
    expect(order[0].general || order[0].region === 'Schleswig-Holstein').toBe(true);
  });
});

describe('Adressen', () => {
  it('entfernt Tracking-Parameter, Fragment und Schrägstrich am Ende', () => {
    expect(normalizeUrl('https://WWW.bbc.co.uk/news/a1/?at_medium=RSS&at_campaign=KARANGA#x')).toBe('https://www.bbc.co.uk/news/a1');
    expect(normalizeUrl('https://www.dw.com/de/a-1?maca=de-rss&utm_source=x&id=7')).toBe('https://www.dw.com/de/a-1?id=7');
    expect(normalizeUrl('https://example.org/')).toBe('https://example.org');
  });
  it('behält inhaltliche Parameter und lehnt andere Schemata ab', () => {
    expect(normalizeUrl('https://example.org/?id=1')).not.toBe(normalizeUrl('https://example.org/?id=2'));
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
  });
});

describe('Textvergleich', () => {
  it('behandelt zerlegte, zusammengesetzte und ausgeschriebene Umlaute gleich', () => {
    expect(foldText('München: Stra­ße')).toBe(foldText('München: Straße'));
    expect(foldText('Muenchen')).toBe(foldText('MÜNCHEN'));
  });
});

describe('Agenturen', () => {
  it.each([
    ['Kiel (dpa/lno) - Der Landtag tagt.', ['dpa']], ['WASHINGTON (AP) — The Senate', ['AP']], ['Text. Quelle: dpa, AFP', ['dpa', 'AFP']],
    ['Laut Reuters wurde verhandelt.', ['Reuters']], ['Das berichtet die Nachrichtenagentur AFP.', ['AFP']],
  ])('%s', (text, want) => expect(detectAgencies(text as string)).toEqual(want));
  it('erkennt keine Agentur in bloßen Erwähnungen', () => {
    expect(detectAgencies('Reuters-Journalist in Haft. Die AP-Klausuren beginnen. Meldorf (ots) - Einbruch')).toEqual([]);
  });
  it('liest das Autorenfeld', () => expect(detectAgencies('Titel', 'dpa')).toEqual(['dpa']));
});

describe('Gruppen', () => {
  it('trennt zwei verschiedene Unfälle in derselben Stadt', () => {
    const [a, b, c] = clusters(
      art('NDR', 'Unfall in Kiel: Radfahrer schwer verletzt', 'Ein Radfahrer ist am Donnerstag am Theodor-Heuss-Ring von einem Lkw erfasst worden.', { place: 'Kiel' }),
      art('shz', 'Unfall in Kiel: Fußgänger schwer verletzt', 'Ein Fußgänger ist am Donnerstag in der Holtenauer Straße von einem Auto angefahren worden.', { place: 'Kiel' }),
      art('KN', 'Schwerer Unfall in Kiel: Zwei Verletzte', 'Auf der B76 sind am Donnerstag zwei Autos zusammengestoßen.', { place: 'Kiel' }),
    );
    expect(new Set([a, b, c]).size).toBe(3);
  });
  it('trennt gleich lautende Titel mit abweichendem Alter', () => {
    const [a, b] = clusters(art('NDR', 'Kiel: 34-Jähriger nach Messerangriff am Hauptbahnhof gestorben'), art('shz', 'Kiel: 58-Jähriger nach Messerangriff am Hauptbahnhof gestorben'));
    expect(a).not.toBe(b);
  });
  it('bildet aus gemeinsamen Schlagwörtern keine Gruppe', () => {
    const [a, b] = clusters(art('ZDF', 'Krieg in der Ukraine: Selenskyj trifft Macron in Paris'), art('NDR', 'Krieg in der Ukraine: Selenskyj fordert mehr Patriot-Raketen'));
    expect(a).not.toBe(b);
  });
  it('führt dieselbe Nachricht verschiedener Verlage zusammen', () => {
    const [a, b] = clusters(
      art('ZDF', 'Bundestag beschließt Reform der Schuldenbremse', 'Der Bundestag hat die Reform der Schuldenbremse mit Zweidrittelmehrheit beschlossen.'),
      art('DER SPIEGEL', 'Bundestag beschließt Reform der Schuldenbremse mit großer Mehrheit', 'Mit Zweidrittelmehrheit hat der Bundestag die Schuldenbremse reformiert.'),
    );
    expect(a).toBe(b);
  });
  it('trennt gleiche Titel mit großem Zeitabstand und verschiedene Berichte einer Dienststelle', () => {
    const t = 'Landesweiter Warntag: Sirenen heulen Probe in Schleswig-Holstein';
    const [a, b] = clusters(art('NDR', t, '', { publishedAt: NOW - 72 * HOUR }), art('shz', t));
    expect(a).not.toBe(b);
    const [c, d] = clusters(art('Presseportal', 'POL-IZ: 261217.4 Meldorf: Einbrecher erbeuten Bargeld'), art('Presseportal', 'POL-IZ: 261217.5 Meldorf: Einbrecher erbeuten Schmuck'));
    expect(c).not.toBe(d);
  });
});

describe('Unabhängige Bestätigungen', () => {
  const title = 'Bundestag beschließt Reform der Schuldenbremse';
  it('zählt dieselbe Agenturmeldung einmal', () => {
    expect(countIndependent([art('ZDF', title, '', { agency: 'dpa' }), art('NDR', title, '', { agency: 'dpa' }), art('shz', title, '', { agency: 'dpa,AFP' }), art('KN', title, '', { agency: 'AFP' })])).toBe(1);
  });
  it('zählt eigene Berichte getrennt, denselben Verlag nur einmal', () => {
    expect(countIndependent([art('ZDF', title), art('ZDF', title), art('NDR', 'Schuldenbremse: Bundestag stimmt Reform zu'), art('shz', 'Reform der Schuldenbremse ist beschlossen', '', { agency: 'dpa' })])).toBe(3);
  });
  it('zählt denselben Beitrag bei tagesschau.de und der Landesrundfunkanstalt einmal', () => {
    const t = 'Berlin: Zwei neue Brücken am Knotenpunkt Marzahn freigegeben';
    expect(countIndependent([art('tagesschau', t), art('rbb', t)])).toBe(1);
  });
  it('erkennt wortgleiche Übernahmen ohne Agenturhinweis', () => {
    const text = 'Das Parlament hat die Reform der Schuldenbremse verabschiedet. Künftig dürfen Länder zusätzliche Kredite für Schulen, Brücken und Krankenhäuser aufnehmen.';
    expect(countIndependent([art('ZDF', title, text), art('NDR', title, text)])).toBe(1);
  });
});

describe('Priorität', () => {
  const p = (title: string, publishedAt: number | null = NOW - HOUR, extra = {}) => priorityOf({ title, publishedAt, ...extra }, NOW).level;
  it('nur bei Kennzeichnung durch die Redaktion', () => {
    expect(p('Eilmeldung: Regierung tritt zurück')).toBe(2);
    expect(p('+++ EIL +++ Regierung tritt zurück')).toBe(2);
    expect(p('Regierung tritt zurück', NOW - HOUR, { tags: ['Breaking News'] })).toBe(2);
  });
  it('nicht bei Reizwörtern, ohne Datum oder bei alten Meldungen', () => {
    expect(p('Eilmeldung im Radio verwirrt Hörer')).toBe(0);
    expect(p('Explosion, Terror, Alarm: So entstehen Schlagzeilen')).toBe(0);
    expect(p('Breaking Bad: Serie kehrt zurück')).toBe(0);
    expect(p('Eilmeldung: Regierung tritt zurück', null)).toBe(0);
    expect(p('Eilmeldung: Regierung tritt zurück', NOW - 5 * HOUR)).toBe(0);
  });
  it('wichtig ab drei unabhängigen Quellen', () => {
    expect(p('Titel', NOW, { independent: 2 })).toBe(0);
    expect(p('Titel', NOW, { independent: 3 })).toBe(1);
  });
});

describe('Datum', () => {
  it('kennzeichnet fehlende und künftige Daten als unbekannt', async () => {
    const missing = (await toArticle(item({ publishedAt: null }), feed('ts-inland'), NOW))!.row;
    expect(isDateUnknown(missing)).toBe(true);
    expect(groupArticles([missing], NOW)[0].lead.dateUnknown).toBe(true);
    expect(isDateUnknown((await toArticle(item({ publishedAt: NOW + 48 * HOUR }), feed('ts-inland'), NOW))!.row)).toBe(true);
  });
  it('verwechselt ein Datum gleich dem Abrufzeitpunkt nicht mit „unbekannt"', async () => {
    const row = (await toArticle(item({ publishedAt: NOW }), feed('ts-inland'), NOW))!.row;
    expect([isDateUnknown(row), row.published_at]).toEqual([false, NOW]);
  });
  it('verwirft Einträge ohne Titel oder Adresse', async () => {
    expect(await toArticle(item({ title: ' ' }), feed('ts-inland'), NOW)).toBeNull();
    expect(await toArticle(item({ url: null }), feed('ts-inland'), NOW)).toBeNull();
  });
});

describe('Ort', () => {
  const at = (id: string, title: string) => placeOf(feed(id), title);
  it('übernimmt eindeutige Ortsangaben aus dem Titel', () => {
    expect(at('ts-sh', 'Großbrand in Kiel: Lagerhalle zerstört')).toMatchObject({ name: 'Kiel', country: 'DE', region: 'Schleswig-Holstein' });
    expect(at('pp-pol-land11', 'POL-IZ: 261217.4 Meldorf: Einbrecher erbeuten Bargeld').name).toBe('Meldorf');
    expect(at('ts-ausland', 'Angriff der Huthi-Miliz auf Riad: Wolkenkratzer getroffen')).toMatchObject({ name: 'Riad', country: 'SA' });
    const burg = at('pp-pol-land11', 'POL-IZ: 261217.5 Burg (Dithmarschen): 11-Jährige vermisst');
    // Burg gibt es mehrfach: der richtige Ort oder keiner
    if (burg.lat != null) { expect(burg.lat).toBeCloseTo(54, 0); expect(burg.lon).toBeCloseTo(9.3, 0); }
  });
  it('setzt im Zweifel keinen Ort', () => {
    for (const title of ['Berlin kritisiert Moskau', 'Treffen in Paris, Protest in Berlin', 'Krieg in der Ukraine dauert an', 'M 4.8 - 94 km N of Ruteng, Indonesia', 'Neue Sanktionen beschlossen', 'Marburger Bund will 5,5 Prozent mehr Geld', 'So will Thales die Google-Cloud absichern', 'Reiten und Hockey droht das Aus bei Olympia 2032']) {
      expect([title, at('ts-ausland', title).lat]).toEqual([title, null]);
    }
    expect(at('ts-sh', 'Ministerpräsident spricht in Berlin').lat).toBeNull();
    expect(at('ts-mv', 'Hansa Rostock: Fehlende Konstanz und enttäuschte Erwartungen').name).not.toBe('Konstanz');
  });
  it('kennt bei reiner Landesangabe nur das Land', () => {
    expect(at('ts-ausland', 'Krieg in der Ukraine dauert an')).toMatchObject({ country: 'UA', lat: null });
  });
});

describe('Kategorien', () => {
  it('ordnet Dienststellen und eindeutige Titel zu', () => {
    expect(categorize(feed('pp-pol-land11'), 'FW-KI: Feuer in Wohnhaus')).toBe('fire');
    expect(categorize(feed('pp-pol-land11'), 'POL-KI: 261217.1 Kiel: Zeugen gesucht')).toBe('police');
    expect(categorize(feed('ts-inland'), 'Bundestag beschließt Haushalt')).toBe('parliament');
    expect(categorize(feed('ts-sh'), 'Vollsperrung auf der A7')).toBe('traffic');
    expect(categorize(feed('bbc-world'), 'Storm warning')).toBe('politics');
  });
});

describe('echte Beispielantworten', () => {
  it.each([['feed_tagesschau_inland.xml', 'ts-inland'], ['feed_presseportal_polizei_sh.xml', 'pp-pol-land11'], ['feed_heise_atom.xml', 'heise'], ['feed_aljazeera.xml', 'aj'], ['feed_bbc_world.xml', 'bbc-world']])('%s', async (file, id) => {
    const items = parseFeed(readFileSync(`docs/research/samples/${file}`, 'utf8'), { baseUrl: feed(id).url });
    const rows = (await Promise.all(items.map((i) => toArticle(i, feed(id), NOW + 4 * HOUR)))).flatMap((d) => d?.row ?? []);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) { expect(r.id).toMatch(/^[0-9a-f]{40}$/); expect(r.url).not.toMatch(/at_medium|utm_/); expect(isDateUnknown(r)).toBe(false); }
  });
});
