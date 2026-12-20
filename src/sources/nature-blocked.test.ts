/** Sperrseite mit HTTP 200 und leere Antwort müssen jede Natur- und Deutschland-Ebene als Fehler erreichen, nie als „keine Treffer". */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const net = vi.hoisted(() => ({ body: '' }));
vi.mock('@/core/rpc', async (original) => {
  const real = await original<typeof import('@/core/rpc')>();
  return {
    ...real,
    rpc: async (cmd: any, args: any) => {
      const { netResponse, rpcMock } = await import('@/core/testing');
      return rpcMock({
        'net.fetch': (req) => {
          // Der Kern meldet ungültiges JSON als Fehler mit Textauszug
          if (req.responseType === 'json') throw new real.CoreError({ code: 'invalid', message: 'json', detail: { excerpt: net.body } });
          return netResponse(req.responseType === 'base64' ? btoa(net.body) : net.body);
        },
      })(cmd, args);
    },
  };
});

import { resetCore } from '@/core/testing';
import germany from '@/layers/germany-hazards.layers';
import nature from '@/layers/nature.layers';
import type { LayerDef } from '@/core/types';
import air from './air.source';
import hazards from './hazards.source';
import radiation from './radiation.source';
import seismic from './seismic.source';
import water from './water.source';
import weather from './weather.source';

const open = async (l: LayerDef): Promise<unknown> =>
  l.raster ? l.raster({ live: true, to: Date.now() }) : l.load!({ bbox: [5, 47, 15, 55], zoom: 5, from: 0, to: Date.now(), live: true, signal: new AbortController().signal });

beforeEach(() => resetCore([...air, ...hazards, ...radiation, ...seismic, ...water, ...weather]));

describe.each([...nature, ...germany].map((l) => [l.id, l] as const))('%s', (_, layer) => {
  it('meldet eine Sperrseite als gesperrt', async () => {
    net.body = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>cf-chl</body></html>';
    await expect(open(layer)).rejects.toMatchObject({ name: 'SourceError', kind: 'blocked' });
  });
  it('meldet eine leere Antwort als unbrauchbar', async () => {
    net.body = '';
    await expect(open(layer)).rejects.toMatchObject({ name: 'SourceError', kind: 'bad_payload' });
  });
});
