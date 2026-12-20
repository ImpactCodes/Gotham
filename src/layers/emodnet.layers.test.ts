/** EMODnet-Ebenen (SEA2): Dichte als Raster mit Jahrgang, Hafenstatistik mit Bezugsjahr, Windparks, Öl und Gas, Wracks. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { DEFAULTS, useSettings } from '@/core/settings';
import { netResponse, resetCore, rpcMock } from '@/core/testing';
import type { BBox, LayerDef } from '@/core/types';
import { useDensityInfo, usePortTrafficInfo } from '@/modules/maritime/logic/emodnet';
import { isIconName } from '@/modules/map/logic/icons';
import sources from '@/sources/emodnet.source';
import layers from './emodnet.layers';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const PNG = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13));
const KIEL_BAY: BBox = [9.5, 54, 11.5, 55];

const byId = (id: string) => layers.find((l) => l.id === id)!;
const load = (l: LayerDef, bbox: BBox = KIEL_BAY, zoom = 9) => l.load!({ bbox, zoom, from: 0, to: Date.now(), live: true, signal: new AbortController().signal });
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);

function net(req: NetRequest) {
  const u = req.url;
  if (u.includes('request=GetCapabilities')) return netResponse(sample('emodnet_wms_capabilities_density.xml'));
  if (u.includes('request=GetMap')) return netResponse(PNG);
  if (u.includes('windfarmspoly')) return netResponse(JSON.parse(sample('emodnet_wfs_windfarmspoly.json')));
  if (u.includes('platforms')) return netResponse(JSON.parse(sample('emodnet_wfs_platforms.json')));
  if (u.includes('wwshipwrecks')) return netResponse(JSON.parse(sample('emodnet_wfs_wrecks.json')));
  if (u.includes('portvesselsbytype')) return netResponse(JSON.parse(sample('emodnet_wfs_portvessels.json')));
  return netResponse('');
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  rpc.mockReset();
  rpc.mockImplementation(rpcMock({ 'net.fetch': net }));
  resetCore(sources);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useDensityInfo.setState({ info: null });
  usePortTrafficInfo.setState({ year: null, partialYear: null, totals: [] });
});

describe('Definitionen', () => {
  it('fünf Ebenen der Schifffahrt, zeitlos, mit Quelle, Nachweis und Datenstand in der Beschreibung', () => {
    expect(layers.map((l) => [l.id, l.de, l.render])).toEqual([
      ['maritime-density-annual', 'Schiffsverkehrsdichte (Jahresmittel)', 'raster'],
      ['maritime-port-traffic', 'Hafenstatistiken EU (Schiffsankünfte)', 'point'],
      ['maritime-windfarms', 'Offshore-Windparks', 'area'],
      ['maritime-oil-gas', 'Offshore-Öl- und Gasanlagen', 'point'],
      ['maritime-wrecks', 'Schiffswracks', 'point'],
    ]);
    for (const l of layers) {
      expect(l).toMatchObject({ category: 'maritime', sourceIds: ['emodnet-human-activities'], timeless: true, quality: 'official' });
      expect(l.attribution, l.id).toMatch(/EMODnet Human Activities \(CC BY 4\.0\)/);
      expect(l.description.de && l.description.en && l.coverage.de, l.id).toBeTruthy();
      expect(isIconName(l.icon), l.id).toBe(true);
    }
    expect(byId('maritime-density-annual').description.de).toMatch(/Jahr.*Keine Live-Positionen/);
    expect(byId('maritime-wrecks')).toMatchObject({ bboxDependent: true, minZoom: 8, attribution: expect.stringMatching(/Open Government Licence v3\.0/) });
  });
});

describe('Schiffsverkehrsdichte', () => {
  it('Kacheln des jüngsten Jahrgangs ohne genannte Lücke (2023), Probekachel vorher, Legende mit Jahrgang', async () => {
    const spec = await byId('maritime-density-annual').raster!({ live: true, to: Date.now() });
    expect(spec.tiles).toEqual([expect.stringContaining('layers=vesseldensity_allavg')]);
    expect(spec.tiles[0]).toContain('time=2023-01-01T00:00:00.000Z&bbox={bbox-epsg-3857}');
    expect(spec).toMatchObject({ tileSize: 256, attribution: expect.stringMatching(/Vessel Density 2023 \(Jahresmittel\), CC BY 4\.0/) });
    expect(spec.bounds![1]).toBeGreaterThanOrEqual(-85);
    expect(spec.bounds![3]).toBeLessThanOrEqual(85);
    expect(fetches().map((f) => f.expect)).toEqual(['xml', 'bytes']);
    expect(useDensityInfo.getState().info).toMatchObject({ year: 2023, flagged: [2024] });
  });
  it('liefert der Dienst statt der Probekachel eine Fehlermeldung, gibt es keine Kacheln', async () => {
    rpc.mockImplementation(rpcMock({ 'net.fetch': (req) => (req.url.includes('GetMap') ? netResponse(btoa(sample('emodnet_wms_exception.xml'))) : net(req)) }));
    await expect(byId('maritime-density-annual').raster!({ live: true, to: Date.now() })).rejects.toMatchObject({ kind: 'bad_payload' });
  });
});

describe('Vektordaten', () => {
  it('Hafenstatistik: Bezugsjahr 2024, Teiljahr 2025 im Text, ein Punkt je Hafen', async () => {
    const items = await load(byId('maritime-port-traffic'));
    expect(items).toHaveLength(6);
    const ham = items.find((i) => i.id === 'emodnet-human-activities:port:DEHAM')!;
    expect(ham).toMatchObject({ layerId: 'maritime-port-traffic', value: 6785, country: 'DE', title: 'Hamburg: 6.785 Schiffsankünfte (2024)' });
    expect(ham.summary).toMatch(/2025 bisher 1\.622 \(teilweise gemeldet\)/);
    expect(ham.props).toMatchObject({ icon: 'anchor', referenceYear: 2024, partialYear: 2025 });
    expect(usePortTrafficInfo.getState()).toMatchObject({ year: 2024, partialYear: 2025 });
    const url = decodeURIComponent(fetches()[0].url);
    expect(url).toMatch(/cql_filter=vesseltype='Total' AND year>=\d{4}/);
    expect(url).toContain('propertyName=port,port_id,country,year,nofvessels,gross_tonnage__gt_thousand,the_geom');
  });
  it('Windparks als Flächen mit Status-Farbe; Öl und Gas als Punkte mit Flammensymbol', async () => {
    const wind = await load(byId('maritime-windfarms'));
    expect(wind.map((w) => [w.title, w.status])).toContainEqual(['Alpha Ventus', 'Production']);
    const alpha = wind.find((w) => w.title === 'Alpha Ventus')!;
    expect(alpha).toMatchObject({ geometry: { type: 'MultiPolygon' }, color: 'var(--series-3)', value: 30, unit: 'MW', summary: expect.stringMatching(/^In Betrieb · 30 MW · 6 Anlagen · ab 2009/) });
    expect(new Set(wind.map((w) => w.id)).size).toBe(wind.length);
    const oil = await load(byId('maritime-oil-gas'));
    const mittelplate = oil.find((p) => p.title === 'Mittelplate A')!;
    expect(mittelplate).toMatchObject({ props: { icon: 'flame' }, summary: expect.stringMatching(/In Betrieb · Erdöl/) });
    for (const i of oil) expect(isIconName(i.props?.icon), i.id).toBe(true);
  });
  it('Wracks im Ausschnitt mit Obergrenze und nur den benötigten Feldern; Name, sonst Kategorie als Titel', async () => {
    const wrecks = await load(byId('maritime-wrecks'));
    expect(wrecks).toHaveLength(6);
    expect(wrecks.find((w) => w.id === 'emodnet-human-activities:wreck:30558')).toMatchObject({ title: 'AMICA', summary: expect.stringMatching(/Gefährliches Wrack · yacht · gesunken 1976-10-05/) });
    expect(wrecks[0]).toMatchObject({ title: 'Gefährliches Wrack', color: 'var(--critical)', props: { icon: 'cross' } });
    const url = decodeURIComponent(fetches()[0].url);
    expect(url).toContain('bbox=9.5,54,11.5,55,CRS:84');
    expect(url).toContain('count=5000');
    expect(url).toContain('propertyName=wreck_id,');
  });
});
