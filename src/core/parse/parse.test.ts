import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { ParseError, countryToIso2, csvRows, fipsToIso2, htmlToText, iso3ToIso2, parseCsv, parseCsvObjects, parseDate, parseFeed, unzip } from './index';

const DIR = 'docs/research/samples/';
const sample = (name: string) => readFileSync(DIR + name, 'utf8');
const utc = (iso: string) => Date.parse(iso);

describe('parseFeed mit echten Antworten', () => {
  const feeds = readdirSync(DIR).filter((f) => /^feed_.*\.xml$|\.rss$|Atom\.xml$|rss_head\.xml$/.test(f));
  it.each(feeds)('%s', (name) => {
    const items = parseFeed(sample(name));
    // Die Proben sind gekürzt; was vollständig ankam, wird gelesen
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) {
      expect(i.id).toBeTruthy();
      expect(i.title).toBeTruthy();
      expect(`${i.title}${i.summary}`).not.toMatch(/<\/?[a-z]+[ >]|&(amp|#\d+|quot|lt);/);
      if (i.url) expect(i.url).toMatch(/^https?:\/\//);
      // Dem letzten Guardian-Eintrag fehlt in der gekürzten Probe das Datum
      if (name.includes('guardian') && i === items.at(-1)) expect(i.publishedAt).toBeNull();
      else if (!/berlin|gvp/.test(name)) expect(i.publishedAt).toBeGreaterThan(utc('2026-12-01'));
    }
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  });

  it('liest Felder samt Koordinaten', () => {
    const [quake] = parseFeed(sample('feed_usgs_atom.xml'));
    expect(quake).toMatchObject({ title: 'M 4.8 - South Sandwich Islands region', lat: -58.9473, lon: -25.6355, publishedAt: utc('2026-12-17T19:27:58.040Z') });
    expect(quake.categories).toContain('Magnitude 4');
    expect(parseFeed(sample('feed_gdacs.xml')).some((i) => i.lat != null && i.image)).toBe(true);
    expect(parseFeed(sample('tsunami_PAAQAtom.xml'))[0]).toMatchObject({ lat: 51.9, lon: 178.2 });
    const [heise] = parseFeed(sample('feed_heise_atom.xml'));
    expect(heise).toMatchObject({ author: 'Marie-Claire Koch', publishedAt: utc('2026-12-17T21:40:00+01:00'), id: 'http://heise.de/-11559846' });
    expect(parseFeed(sample('feed_aljazeera.xml'))[0].summary).toMatch(/^Bruce's removal/);
    expect(parseFeed(sample('feed_euronews.xml'))[0].image).toMatch(/^https:\/\/images\.euronews/);
  });
  it('löst relative Links auf und erfindet kein Datum', () => {
    const [item] = parseFeed(sample('berlin_versammlungen.rss'));
    expect(item.url).toBe('https://www.berlin.de/polizei/service/versammlungsbehoerde/versammlungen-aufzuege/index.php/index.html?id=3683&q=');
    expect(item.publishedAt).toBeNull();
  });
});

describe('parseFeed, gekürzte Proben (Wunsch U4)', () => {
  /** Rohtext je Eintrag, an den Anfangstags getrennt */
  const blocks = (xml: string) => xml.split(/<(?:item|entry)[\s>]/).slice(1);
  it('liest alle drei Guardian-Einträge, jeden mit seinem eigenen Datum und seinen Schlagwörtern', () => {
    const items = parseFeed(sample('feed_guardian_world.xml'));
    expect(items.map((i) => i.url?.split('/').at(-1))).toEqual([
      'musevenis-son-calls-for-repeal-of-ugandas-draconian-anti-gay-laws',
      'uk-diplomats-united-nations-report-uae-sudan-civil-war',
      'survivors-struggle-to-find-help-as-sexual-violence-surges-in-drc-doctors-report',
    ]);
    expect(items.map((i) => i.publishedAt)).toEqual([utc('2026-12-17T09:45:09Z'), utc('2026-12-16T16:31:39Z'), null]);
    expect(items[0].categories).toContain('Uganda');
    expect(items[0].categories).not.toContain('Sudan');
    expect(items[1].categories).toEqual(expect.arrayContaining(['Sudan', 'United Nations']));
    expect(items[0].image).toMatch(/^https:\/\/i\.guim\.co\.uk\/.*width=140/);
    // Anrisse ohne Ende zählen nicht (abgeschnitten), Titel und Adresse schon
    expect(items.every((i) => i.summary === '' && i.title)).toBe(true);
  });
  it.each(readdirSync(DIR).filter((f) => /^feed_.*\.xml$/.test(f)))('%s: kein Eintrag geht verloren, jedes vollständige Datum wird gelesen', (name) => {
    const xml = sample(name);
    const raw = blocks(xml);
    const items = parseFeed(xml);
    expect(items).toHaveLength(raw.length);
    raw.forEach((block, k) => {
      const date = /<(pubDate|published|updated|dc:date)>([^<]+)<\/\1>/.exec(block)?.[2];
      if (date) expect([k, items[k].publishedAt]).toEqual([k, parseDate(date)]);
      const title = /<title[^>]*>(?:<!\[CDATA\[)?\s*([^<\]]{12})/.exec(block)?.[1];
      if (title) expect(items[k].title.startsWith(htmlToText(title).slice(0, 8))).toBe(true);
    });
  });
  it('überspringt Tags, die mitten im Attribut abbrechen, und verliert den nächsten Eintrag nicht', () => {
    const rss = `<rss version="2.0"><channel>
      <item><title>Eins</title><link>https://x.test/1</link><description>Anriss ohne Ende…
        <pubDate>Thu, 17 Dec 2026 09:45:09 GMT</pubDate><enclosure url="https://x.test/b
      <item><title>Zwei</title><link>https://x.test/2</link><pubDate>Thu, 17 Dec 2026 10:00:00 GMT</pubDate></alertscor
      <item><title>Drei</title><link>https://x.test/3</link></item></channel></rss>`;
    const items = parseFeed(rss);
    expect(items.map((i) => [i.title, i.url, i.publishedAt])).toEqual([
      ['Eins', 'https://x.test/1', utc('2026-12-17T09:45:09Z')],
      ['Zwei', 'https://x.test/2', utc('2026-12-17T10:00:00Z')],
      ['Drei', 'https://x.test/3', null],
    ]);
    // HTML-Text behält „<“ in Attributen, wie Browser es lesen
    expect(htmlToText('<a title="a<b">x</a>')).toBe('x');
  });
});

describe('parseFeed, Sonderfälle', () => {
  const rss = (body: string, ns = '') => `<rss version="2.0"${ns}><channel><link>https://x.test/a/</link>${body}</channel></rss>`;
  it('unterscheidet leeren Feed und Fehlerseite', () => {
    expect(parseFeed(rss(''))).toEqual([]);
    for (const bad of ['', 'Too many requests', '<!DOCTYPE html><html><body>Just a moment...</body></html>', '{"a":1}']) expect(() => parseFeed(bad)).toThrow(ParseError);
  });
  it('erkennt Namensräume unabhängig vom Präfix', () => {
    const [i] = parseFeed(rss('<item><title>A</title><d:creator>Ann</d:creator><g:point>1.5 2.5</g:point></item>', ' xmlns:d="http://purl.org/dc/elements/1.1/" xmlns:g="http://www.georss.org/georss"'));
    expect(i).toMatchObject({ author: 'Ann', lat: 1.5, lon: 2.5, url: null, publishedAt: null, image: null });
  });
  it('verwirft gefährliche Links und löst keine eigenen Entities auf', () => {
    const [i] = parseFeed(`<!DOCTYPE rss [<!ENTITY x "boom">]>${rss('<item><title>A &x; &amp; B</title><link>javascript:alert(1)</link></item>')}`);
    expect(i.url).toBeNull();
    expect(i.title).toBe('A &x; & B');
  });
  it('vergibt ohne guid eine stabile Kennung', () => {
    const xml = rss('<item><title>Nur Titel</title></item>');
    expect(parseFeed(xml)[0].id).toBe(parseFeed(xml)[0].id);
  });
});

describe('parseDate', () => {
  it.each([
    ['Thu, 17 Dec 2026 19:31:39 +0100', '2026-12-17T18:31:39Z'],
    ['Thu, 17 Dec 2026 20:55:28 GMT', '2026-12-17T20:55:28Z'],
    ['Thu, 17 Dec 2026 07:00:00 -0500', '2026-12-17T12:00:00Z'],
    ['Thu, 17 Dec 2026 20:00:00 -0000', '2026-12-17T20:00:00Z'],
    ['Thu, 17 Dec 26 10:00:00 +0100', '2026-12-17T09:00:00Z'],
    ['Thu, 17 Dec 2026 07:49:45 Z', '2026-12-17T07:49:45Z'],
    ['2026-12-17T20:55:19Z', '2026-12-17T20:55:19Z'],
    ['2026-12-17T21:40:00+01:00', '2026-12-17T20:40:00Z'],
    ['2026-12-17T17:11:44.040Z', '2026-12-17T17:11:44.040Z'],
    ['2026-12-17 18:57:20 UTC', '2026-12-17T18:57:20Z'],
    ['2026.12.16 21:21:21 UTC', '2026-12-16T21:21:21Z'],
    ['20261217210000', '2026-12-17T21:00:00Z'],
    ['20261216T211500Z', '2026-12-16T21:15:00Z'],
    ['202612172100', '2026-12-17T21:00:00Z'],
    ['2026121721', '2026-12-17T21:00:00Z'],
    ['20261217', '2026-12-17T00:00:00Z'],
    ['1797541085000', new Date(1797541085000).toISOString()],
    ['Fri, 11 Dec 2026', '2026-12-11T00:00:00Z'],
    ['17.12.2026', '2026-12-17T00:00:00Z'],
    ['Do, 17. Dez 2026 10:00 MEZ', '2026-12-17T09:00:00Z'],
  ])('%s', (input, expected) => expect(parseDate(input)).toBe(utc(expected)));
  it('deutet fehlende Zonen nicht stillschweigend', () => {
    expect(parseDate('2026-12-17 21:00:00')).toBeNull();
    const zone = 'Europe/Berlin';
    expect(parseDate('2026-12-17 21:00:00', { zone })).toBe(utc('2026-12-17T20:00:00Z'));
    expect(parseDate('17.07.2026 21:00 Uhr', { zone })).toBe(utc('2026-07-17T19:00:00Z'));
    expect(parseDate('2026-10-25 02:30:00', { zone })).toBe(utc('2026-10-25T00:30:00Z'));
    expect(parseDate('2026-03-29 02:30:00', { zone })).toBe(utc('2026-03-29T01:30:00Z'));
    expect(parseDate('2026-12-17T21:00:00Z', { zone })).toBe(utc('2026-12-17T21:00:00Z'));
  });
  it.each(['', 'gestern', '2026-02-31', '2026-12-17T25:00:00Z', 'Thu, 17 Foo 2026 10:00:00 GMT', 'Thu, 17 Dec 2026 10:00:00 XYZ'])('null für „%s“', (s) => expect(parseDate(s)).toBeNull());
  it('liest das IAEA-Format JJ-MM-TT hh:mm nur mit Zone', () => {
    const zone = 'Europe/Vienna';
    expect(parseDate('26-12-17  13:52', { zone })).toBe(utc('2026-12-17T12:52:00Z'));
    expect(parseDate('26-07-01 08:05', { zone })).toBe(utc('2026-07-01T06:05:00Z'));
    expect(parseDate('26-12-17 13:52:30', { zone })).toBe(utc('2026-12-17T12:52:30Z'));
    expect(parseDate('26-12-17  13:52')).toBeNull();
    const [item] = parseFeed('<rss version="2.0"><channel><item><title>A</title><pubDate>26-12-17  13:52</pubDate></item></channel></rss>', { zone });
    expect(item.publishedAt).toBe(utc('2026-12-17T12:52:00Z'));
  });
  it('liest mit dem IAEA-Format nichts anderes neu oder anders', () => {
    const zone = 'Europe/Berlin';
    // ohne Uhrzeit, ungültige Teile, vierstelliges Jahr hinten oder Punkte bleiben, wie sie waren
    for (const s of ['26-12-17', '17-12-2026 13:52', '26-13-17 10:00', '26-02-30 10:00', '26-12-17 24:30', '26/12/17 13:52', '26-12-17T13:52', '126-12-17 13:52']) {
      expect(parseDate(s, { zone }), s).toBeNull();
    }
    expect(parseDate('17.12.26 13:52', { zone })).toBe(utc('2026-12-17T12:52:00Z'));
    expect(parseDate('2026-12-17 13:52', { zone })).toBe(utc('2026-12-17T12:52:00Z'));
  });
});

describe('parseCsv', () => {
  it('beachtet Anführungszeichen, Zeilenumbrüche und BOM', () =>
    expect(parseCsv('\ufeffa,b\r\n"x, ""y""","1\n2"\r\n\r\n,\n3,')).toEqual([['a', 'b'], ['x, "y"', '1\n2'], ['', ''], ['3', '']]));
  it('liest GDELT ohne Anführungszeichenregel', () => expect(parseCsv('a\t"b\tc\n', { delimiter: '\t', quote: '' })).toEqual([['a', '"b', 'c']]));
  it('meldet ein offenes Anführungszeichen', () => expect(() => parseCsv('a,"b\nc,d')).toThrow(ParseError));
  it('liest echte Dateien', () => {
    expect(parseCsvObjects(sample('ourairports_airports_head.csv'))[0]).toMatchObject({ ident: '00A', iso_country: 'US' });
    expect(parseCsvObjects(sample('hk_traffic_cameras_head.tsv'), { delimiter: '\t' })[0].key).toBe('H429F');
    expect(parseCsvObjects(sample('ecb_exr.csv'))[0].TITLE_COMPL).toContain(', Japanese yen/Euro,');
  });
  it('schafft große Dateien', () => {
    const line = '1,"Text, mit Komma",abc,2026-12-17\n';
    let n = 0;
    for (const row of csvRows(line.repeat(300_000))) n += row.length;
    expect(n).toBe(1_200_000);
  }, 15_000);
});

describe('weitere Hilfen', () => {
  it('unzip', async () => {
    const zip = new JSZip();
    zip.file('a.csv', 'ä\t1');
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const [file] = await unzip(bytes);
    expect([file.name, file.text()]).toEqual(['a.csv', 'ä\t1']);
    await expect(unzip(bytes, { maxBytes: 1 })).rejects.toThrow(ParseError);
    await expect(unzip(new TextEncoder().encode('<html>'))).rejects.toThrow(ParseError);
  });
  it('htmlToText', () => {
    expect(htmlToText('<p>A &amp; B</p><script>alert("x")</script><style>p{}</style><p title="a>b">C&nbsp;D<br>E</p>')).toBe('A & B\nC D\nE');
    expect(htmlToText('1 < 2 &lt;b&gt; <img src="x')).toBe('1 < 2 <b>');
  });
  it('Ländercodes', () => {
    expect([fipsToIso2('GM'), fipsToIso2('UP'), fipsToIso2('GZ'), fipsToIso2('CH'), fipsToIso2('SZ'), fipsToIso2('??')]).toEqual(['DE', 'UA', 'PS', 'CN', 'CH', null]);
    expect([iso3ToIso2('DEU'), iso3ToIso2('pse'), iso3ToIso2('XKX'), iso3ToIso2('ABC')]).toEqual(['DE', 'PS', 'XK', null]);
    expect(['Deutschland', 'Germany', 'Türkei', 'Turkey', 'Elfenbeinküste', 'DR Kongo', 'the Netherlands', 'Atlantis'].map(countryToIso2)).toEqual(['DE', 'DE', 'TR', 'TR', 'CI', 'CD', 'NL', null]);
  });
});
