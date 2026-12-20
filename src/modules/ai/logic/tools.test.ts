/** Begrenzter Werkzeugkatalog (23.7): genau 14 Werkzeuge, strenge Prüfung jeder Eingabe, Regel für Ausführung und Bestätigung. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRegistry, register } from '@/core/registry-store';
import type { LayerDef } from '@/core/types';
import { optionalParamCount, policyFor, STRICT_OPTIONAL_PARAMS_LIMIT, strictSelection, toolDefinitions, TOOLS, validateToolCall } from './tools';
import { mockCore } from './test-util';

const layer = (id: string, blocked: boolean = false) => ({
  id, de: id, en: id, category: 'nature', render: 'point', color: '#fff', sourceIds: [], refreshSec: 0,
  coverage: { de: '', en: '' }, quality: 'official', description: { de: '', en: '' }, ...(blocked ? { blocked: () => ({ de: 'gesperrt', en: 'blocked' }) } : {}),
}) as unknown as LayerDef;

beforeEach(() => {
  mockCore();
  clearRegistry();
  register('layers', [layer('dwd-warnings'), layer('gpsjam', true)]);
});
afterEach(() => { vi.unstubAllGlobals(); clearRegistry(); });

const NAMES = ['search_objects', 'search_documents', 'search_public_events', 'get_object_details', 'get_related_objects', 'get_source_excerpt',
  'filter_events', 'activate_map_layer', 'show_on_map', 'open_public_webcam', 'compare_documents', 'create_graph_view', 'propose_relationship', 'generate_report'];

describe('Katalog', () => {
  it('enthält genau die 14 Werkzeuge aus 23.7 und nichts für Shell, SQL, Adressen oder Pfade', () => {
    expect(TOOLS.map((t) => t.name)).toEqual(NAMES);
    const fields = JSON.stringify(TOOLS.map((t) => t.input_schema));
    for (const bad of ['"url"', '"sql"', '"command"', '"path"', '"query_sql"', '"shell"', '"script"', '"file"']) expect(fields).not.toContain(bad);
    for (const t of TOOLS) expect(t.input_schema.additionalProperties).toBe(false);
  });

  it('API-Form: strenge Werkzeuge mit Grenzen in der Beschreibung, Ebenen als erlaubte Werte, stabile Reihenfolge', () => {
    const defs = toolDefinitions();
    expect(defs.map((d) => d.name)).toEqual(NAMES);
    expect(defs.every((d) => d.eager_input_streaming === true)).toBe(true);
    const strict = defs.filter((d) => d.strict === true);
    const text = JSON.stringify(strict.map((d) => d.input_schema));
    for (const k of ['"minLength"', '"maxLength"', '"pattern"', '"minimum"', '"maximum"', '"uniqueItems"']) expect(text).not.toContain(k);
    expect(text).toContain('"additionalProperties":false');
    // ohne strict geht das volle Schema mit seinen Grenzen hinaus
    expect((defs.find((d) => d.name === 'filter_events')!.input_schema as any).properties.limit).toMatchObject({ minimum: 1, maximum: 200 });
    const layerProp = (defs.find((d) => d.name === 'activate_map_layer')!.input_schema as any).properties.layerId;
    expect(layerProp.enum).toEqual(['dwd-warnings', 'gpsjam']);
    expect((defs.find((d) => d.name === 'filter_events')!.input_schema as any).properties.layerIds.items.enum).toEqual(['dwd-warnings', 'gpsjam']);
    expect(JSON.stringify(toolDefinitions())).toBe(JSON.stringify(defs));
    // abschaltbar: dann die vollen Schemata ohne strict
    expect(toolDefinitions(false).every((d) => !('strict' in d))).toBe(true);
  });
});

/** Befund 1 des Live-Tests vom 18.12.2026: HTTP 400 „too many optional parameters (47) … (limit: 24)“ */
describe('strict und die Grenze der API für optionale Parameter', () => {
  const strictSum = (defs: ReturnType<typeof toolDefinitions>) => defs.filter((d) => d.strict === true).reduce((n, d) => n + optionalParamCount(d.input_schema), 0);
  const manyLayers = Array.from({ length: 97 }, (_, i) => `layer-${String(i).padStart(3, '0')}`);

  it('zählt wie die API: der ganze Katalog hat die 47 optionalen Parameter der Fehlermeldung', () => {
    const perTool = Object.fromEntries(toolDefinitions(false).map((d) => [d.name, optionalParamCount(d.input_schema)]));
    expect(perTool).toEqual({
      search_objects: 3, search_documents: 3, search_public_events: 7, get_object_details: 0, get_related_objects: 4, get_source_excerpt: 3,
      filter_events: 9, activate_map_layer: 0, show_on_map: 2, open_public_webcam: 6, compare_documents: 2, create_graph_view: 2,
      propose_relationship: 4, generate_report: 2,
    });
    expect(Object.values(perTool).reduce((a, b) => a + b, 0)).toBe(47);
    expect(STRICT_OPTIONAL_PARAMS_LIMIT).toBe(24);
  });

  it('Summe der strengen Werkzeuge ≤ 24 für jede Kombination aus Ebenen und Einstellungen; Liste und Reihenfolge stabil', () => {
    const layerSets: string[][] = [[], ['dwd-warnings'], ['dwd-warnings', 'gpsjam'], manyLayers];
    const settings: Record<string, unknown>[] = [{}, { 'ai.strictTools': true }, { 'ai.strictTools': false }];
    const seen = new Set<string>();
    for (const layers of layerSets) {
      for (const s of settings) {
        mockCore({ settings: s });
        clearRegistry();
        if (layers.length) register('layers', layers.map((id) => layer(id)));
        for (const arg of [undefined, true, false] as const) {
          const defs = arg === undefined ? toolDefinitions() : toolDefinitions(arg);
          const label = `${layers.length} Ebenen, ${JSON.stringify(s)}, Aufruf ${String(arg)}`;
          expect(defs.map((d) => d.name), label).toEqual(NAMES);
          expect(strictSum(defs), label).toBeLessThanOrEqual(STRICT_OPTIONAL_PARAMS_LIMIT);
          const on = arg ?? s['ai.strictTools'] !== false;
          expect(defs.some((d) => d.strict === true), label).toBe(on);
          if (on) seen.add(defs.filter((d) => d.strict).map((d) => d.name).join(','));
          expect(JSON.stringify(arg === undefined ? toolDefinitions() : toolDefinitions(arg)), label).toBe(JSON.stringify(defs));
        }
      }
    }
    // die Auswahl hängt nicht von den Ebenen ab
    expect(seen.size).toBe(1);
  });

  it('Vorrang für Werkzeuge mit Wirkung: verändernde, Vorschlag und Ansichten immer streng, lesende soweit Platz ist', () => {
    const defs = toolDefinitions(true);
    const strict = defs.filter((d) => d.strict === true).map((d) => d.name);
    for (const name of ['activate_map_layer', 'generate_report', 'propose_relationship', 'show_on_map', 'open_public_webcam', 'create_graph_view']) expect(strict).toContain(name);
    expect(strict).toEqual(['search_objects', 'search_documents', 'get_object_details', 'activate_map_layer', 'show_on_map', 'open_public_webcam', 'compare_documents', 'create_graph_view', 'propose_relationship', 'generate_report']);
    expect(defs.filter((d) => !d.strict).map((d) => d.name)).toEqual(['search_public_events', 'get_related_objects', 'get_source_excerpt', 'filter_events']);
    expect(strictSum(defs)).toBe(24);
    // gleiche Auswahl über die reine Funktion, und eine kleinere Grenze wird ebenso eingehalten
    expect([...strictSelection(TOOLS)].sort()).toEqual([...strict].sort());
    const small = strictSelection(TOOLS, 5);
    expect([...small]).toEqual(['activate_map_layer', 'generate_report', 'show_on_map', 'get_object_details']);
  });

  it('die lokale Prüfung bleibt für Werkzeuge ohne strict unverändert streng', () => {
    const v = (name: string, input: unknown) => validateToolCall(name, input);
    expect(v('filter_events', { sinceHours: 0 }).ok).toBe(false);
    expect(v('filter_events', { limit: 500 }).ok).toBe(false);
    expect(v('filter_events', { layerIds: ['nicht-da'] }).ok).toBe(false);
    expect(v('search_public_events', { query: 'x', unbekannt: 1 }).ok).toBe(false);
    expect(v('get_related_objects', { objectId: 'a', depth: 4 }).ok).toBe(false);
    expect(v('get_source_excerpt', { documentId: 'd1', page: 0 }).ok).toBe(false);
    expect(v('get_source_excerpt', { documentId: 'd1', page: 1, startChar: 5 }).ok).toBe(true);
  });
});

describe('Validierung', () => {
  const rejected = (name: string, input: unknown) => {
    const v = validateToolCall(name, input);
    expect(v.ok, JSON.stringify(input)).toBe(false);
    return v.ok ? '' : v.message;
  };

  it('nimmt gültige Eingaben an', () => {
    expect(validateToolCall('search_objects', { query: 'Hafen Kiel', types: ['company'], country: 'DE', limit: 5 }).ok).toBe(true);
    expect(validateToolCall('filter_events', { layerIds: ['dwd-warnings'], region: 'DE-SH', sinceHours: 24, minSeverity: 2 }).ok).toBe(true);
    expect(validateToolCall('show_on_map', { items: [{ lat: 54.3, lon: 10.1, title: 'Kiel' }] }).ok).toBe(true);
  });

  it('lehnt unbekannte Werkzeuge ab, auch Shell-, SQL- und Abrufwerkzeuge', () => {
    for (const name of ['run_shell', 'bash', 'execute_sql', 'fetch_url', 'web_fetch', 'read_file', '__proto__', 'constructor']) {
      expect(rejected(name, { command: 'rm -rf /' })).toMatch(/Unbekanntes Werkzeug/);
    }
  });

  it('lehnt unbekannte Felder, falsche Typen und fehlende Pflichtfelder ab, ohne umzudeuten', () => {
    expect(rejected('search_objects', { query: 'x', sql: 'DROP TABLE entities' })).toMatch(/sql: unbekanntes Feld/);
    expect(rejected('search_objects', { query: 'x', limit: '5' })).toMatch(/limit: muss eine Zahl sein/);
    expect(rejected('search_objects', { query: 'x', limit: 5.5 })).toMatch(/ganze Zahl/);
    expect(rejected('search_objects', { query: 'x', limit: 500 })).toMatch(/größer als 50/);
    expect(rejected('search_objects', {})).toMatch(/query: fehlt/);
    expect(rejected('search_objects', { query: 'a\u0000b' })).toMatch(/Steuerzeichen/);
    expect(rejected('search_objects', { query: 'x', types: ['person'] })).toMatch(/unzulässiger Wert/);
    expect(rejected('search_objects', { query: 'x', country: 'deu' })).toMatch(/verlangte Form/);
    expect(rejected('search_objects', null)).toMatch(/Objekt/);
    expect(rejected('search_objects', ['query'])).toMatch(/Objekt/);
    expect(rejected('search_objects', Object.assign(Object.create({ evil: 1 }), { query: 'x' }))).toMatch(/einfaches Objekt/);
  });

  it('Kennungen nehmen keine Pfade, Adressen oder Platzhalter an', () => {
    for (const id of ['../../etc/passwd', 'C:\\Windows\\x', 'https://evil.example/x', '{{secret:anthropic}}', 'a b', '']) {
      expect(rejected('get_object_details', { objectId: id })).toMatch(/objectId/);
    }
  });

  it('Zusatzregeln: Ebenen, Rechteck, Gebiet, Zeichenbereich, verschiedene Objekte', () => {
    expect(rejected('activate_map_layer', { layerId: 'nicht-da', active: true })).toMatch(/unbekannte Ebene/);
    expect(rejected('activate_map_layer', { layerId: 'gpsjam', active: true })).toMatch(/nicht nutzbar/);
    expect(validateToolCall('activate_map_layer', { layerId: 'gpsjam', active: false }).ok).toBe(true);
    expect(rejected('filter_events', { bbox: [10, 55, 9, 54] })).toMatch(/West < Ost/);
    expect(rejected('filter_events', { region: 'DE-SH', place: 'Kiel' })).toMatch(/nur eines/);
    expect(rejected('filter_events', { region: 'DE-XX' })).toMatch(/unzulässiger Wert/);
    expect(rejected('get_source_excerpt', { documentId: 'd1', page: 1, startChar: 10, endChar: 5 })).toMatch(/größer als startChar/);
    expect(rejected('propose_relationship', { fromId: 'a', toId: 'a', type: 'owned_by', rationale: 'weil es so ist' })).toMatch(/zwei verschiedene/);
    expect(rejected('propose_relationship', { fromId: 'a', toId: 'b', type: 'is_friend', rationale: 'weil es so ist' })).toMatch(/unzulässiger Wert/);
    expect(rejected('open_public_webcam', {})).toMatch(/cameraId, query oder place/);
    expect(rejected('generate_report', { caseId: 'c1', format: 'exe' })).toMatch(/unzulässiger Wert/);
  });
});

describe('Ausführungsregel', () => {
  const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
  it('lesend direkt, verändernd nur mit Bestätigung, nach fremden Inhalten auch Ansichten und Vorschläge', () => {
    expect(policyFor(tool('filter_events'), { tainted: true, ownDataAllowed: false })).toEqual({ run: 'direct' });
    expect(policyFor(tool('activate_map_layer'), { tainted: false, ownDataAllowed: true }).run).toBe('confirm');
    expect(policyFor(tool('generate_report'), { tainted: false, ownDataAllowed: true }).run).toBe('confirm');
    expect(policyFor(tool('show_on_map'), { tainted: false, ownDataAllowed: false }).run).toBe('direct');
    expect(policyFor(tool('show_on_map'), { tainted: true, ownDataAllowed: false }).run).toBe('confirm');
    expect(policyFor(tool('propose_relationship'), { tainted: true, ownDataAllowed: true }).run).toBe('confirm');
  });
  it('eigene Inhalte nur mit Datenfreigabe', () => {
    for (const name of ['search_documents', 'get_source_excerpt', 'get_object_details', 'search_objects', 'compare_documents']) {
      expect(policyFor(tool(name), { tainted: false, ownDataAllowed: false }).run).toBe('deny');
      expect(policyFor(tool(name), { tainted: false, ownDataAllowed: true }).run).toBe('direct');
    }
  });
});
