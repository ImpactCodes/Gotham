/**
 * Antworten für Tests (wird nur aus *.test.ts importiert). Echte Proben kommen aus docs/research/samples; was hier steht,
 * ist nach der Dokumentation des Anbieters nachgebaut und so benannt.
 */
import { readFileSync } from 'node:fs';

export const sampleJson = (name: string) => JSON.parse(readFileSync(`docs/research/samples/${name}`, 'utf8'));
/** Der eine LEI-Datensatz der Probe (Siemens Aktiengesellschaft), als Antwort von `/lei-records/{LEI}` */
export const gleifRecordSample = () => ({ data: sampleJson('gleif_lei.json').data[0] });

/** Nachgebaut nach der Dokumentation der Wikibase-API (`wbgetentities`); keine echte Antwort. */
export const WIKIDATA_ENTITY_REBUILT = {
  entities: {
    Q81230: {
      type: 'item', id: 'Q81230', lastrevid: 2400000001, modified: '2026-12-10T08:15:00Z',
      labels: { de: { language: 'de', value: 'Siemens' }, en: { language: 'en', value: 'Siemens' } },
      descriptions: { en: { language: 'en', value: 'German multinational conglomerate company' } },
      aliases: { de: [{ language: 'de', value: 'Siemens AG' }], en: [{ language: 'en', value: 'Siemens AG' }, { language: 'en', value: 'Siemens Aktiengesellschaft' }] },
      claims: {
        P31: [{ id: 'Q81230$a', rank: 'normal', mainsnak: { snaktype: 'value', property: 'P31', datavalue: { type: 'wikibase-entityid', value: { 'entity-type': 'item', 'numeric-id': 4830453, id: 'Q4830453' } } }, references: [{}] }],
        P17: [{ id: 'Q81230$b', rank: 'normal', mainsnak: { snaktype: 'value', property: 'P17', datavalue: { type: 'wikibase-entityid', value: { id: 'Q183' } } } }],
        P1278: [{ id: 'Q81230$c', rank: 'normal', mainsnak: { snaktype: 'value', property: 'P1278', datavalue: { type: 'string', value: 'W38RGI023J3WT1HWRP32' } }, references: [{}, {}] }],
        P571: [{ id: 'Q81230$d', rank: 'normal', mainsnak: { snaktype: 'value', property: 'P571', datavalue: { type: 'time', value: { time: '+1847-10-01T00:00:00Z', precision: 11 } } } }],
        P159: [
          { id: 'Q81230$e', rank: 'normal', mainsnak: { snaktype: 'value', property: 'P159', datavalue: { type: 'wikibase-entityid', value: { id: 'Q64' } } },
            qualifiers: { P580: [{ snaktype: 'value', datavalue: { type: 'time', value: { time: '+1847-00-00T00:00:00Z', precision: 9 } } }], P582: [{ snaktype: 'value', datavalue: { type: 'time', value: { time: '+1949-00-00T00:00:00Z', precision: 9 } } }] } },
          { id: 'Q81230$f', rank: 'preferred', mainsnak: { snaktype: 'value', property: 'P159', datavalue: { type: 'wikibase-entityid', value: { id: 'Q1726' } } },
            qualifiers: { P580: [{ snaktype: 'value', datavalue: { type: 'time', value: { time: '+1949-00-00T00:00:00Z', precision: 9 } } }] } },
        ],
        P856: [{ id: 'Q81230$g', rank: 'normal', mainsnak: { snaktype: 'value', property: 'P856', datavalue: { type: 'string', value: 'https://www.siemens.com/' } } }],
        P625: [{ id: 'Q81230$h', rank: 'normal', mainsnak: { snaktype: 'value', property: 'P625', datavalue: { type: 'globecoordinate', value: { latitude: 48.1375, longitude: 11.575 } } } }],
        P1128: [{ id: 'Q81230$i', rank: 'deprecated', mainsnak: { snaktype: 'value', property: 'P1128', datavalue: { type: 'quantity', value: { amount: '+1', unit: '1' } } } }],
        P999: [{ id: 'Q81230$j', rank: 'normal', mainsnak: { snaktype: 'novalue', property: 'P999' } }],
      },
      sitelinks: { dewiki: { site: 'dewiki', title: 'Siemens' }, enwiki: { site: 'enwiki', title: 'Siemens' } },
    },
    Q999999999: { id: 'Q999999999', missing: '' },
  },
  success: 1,
};
