/** Dateien in den Exportordner des Nutzers schreiben. Alle Funktionen liefern den Pfad oder null nach gemeldetem Fehler. */
import type { Row } from './contracts';
import { bi, tr } from './i18n';
import { registry } from './registry-store';
import { IN_TAURI, rpc, shellCall } from './rpc';
import { toast, toastError } from './store';
import type { GeoItem } from './types';

/** Macht aus beliebigem Text einen unter Windows gültigen Dateinamen. */
export function safeFileName(name: string): string {
  const clean = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 150).replace(/[. ]+$/, '');
  if (!clean) return 'export';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? `_${clean}` : clean;
}

function done(path: string): string {
  toast('ok', tr(`Gespeichert: ${path}`, `Saved: ${path}`), {
    label: tr('Im Ordner zeigen', 'Show in folder'),
    run: () => void rpc('export.reveal', { path }).catch((e) => toastError(tr('Ordner nicht geöffnet', 'Folder not opened'), e)),
  });
  return path;
}
async function save(args: { fileName: string; text?: string; dataBase64?: string }): Promise<string | null> {
  try {
    return done((await rpc('export.save', args)).path);
  } catch (e) {
    toastError(tr('Export fehlgeschlagen', 'Export failed'), e);
    return null;
  }
}

/** CSV erhält eine BOM, damit Excel Umlaute richtig liest. */
export const saveText = (name: string, text: string) =>
  save({ fileName: safeFileName(name), text: /\.csv$/i.test(name) && !text.startsWith('﻿') ? `﻿${text}` : text });

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const saveBytes = (name: string, bytes: Uint8Array | ArrayBuffer) =>
  save({ fileName: safeFileName(name), dataBase64: toBase64(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)) });

/** Druckt HTML über WebView2 als PDF. Nur in der Desktop-App möglich. `html` muss bereits bereinigt sein. */
export async function savePdf(html: string, name: string): Promise<string | null> {
  if (!IN_TAURI) {
    toast('warn', tr('PDF-Ausgabe gibt es nur in der Desktop-App.', 'PDF output is only available in the desktop app.'));
    return null;
  }
  try {
    const fileName = safeFileName(/\.pdf$/i.test(name) ? name : `${name}.pdf`);
    const result = await shellCall<{ path: string }>('print_pdf', { html, fileName });
    if (!result?.path) throw new Error(tr('Die Desktop-Hülle hat keinen Pfad geliefert.', 'The desktop shell returned no path.'));
    return done(result.path);
  } catch (e) {
    toastError(tr('PDF-Ausgabe fehlgeschlagen', 'PDF output failed'), e);
    return null;
  }
}

/** CSV nach RFC 4180. Standardtrennzeichen Semikolon, weil deutsches Excel es erwartet. */
export function toCsv(rows: Row[], opts: { columns?: string[]; delimiter?: string } = {}): string {
  const delimiter = opts.delimiter ?? ';';
  const columns = opts.columns ?? [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown) => {
    let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    // Fremde Texte dürfen in Tabellenprogrammen nicht als Formel laufen
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+([.,]\d+)?$/.test(s)) s = `'${s}`;
    return /["\r\n]/.test(s) || s.includes(delimiter) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [columns, ...rows.map((r) => columns.map((c) => r[c]))].map((line) => line.map(cell).join(delimiter)).join('\r\n');
}

/** GeoJSON-Text mit Quelle und Lizenzhinweis je Objekt */
export function toGeoJson(items: GeoItem[]): string {
  const iso = (t?: number) => (t == null ? undefined : new Date(t).toISOString());
  const features = items.map((i): GeoJSON.Feature => {
    const layer = registry.layers.get(i.layerId);
    return {
      type: 'Feature',
      id: i.id,
      geometry: i.geometry ?? { type: 'Point', coordinates: [i.lon, i.lat] },
      properties: {
        ...i.props, title: i.title, summary: i.summary, category: i.category, status: i.status, severity: i.severity, value: i.value, unit: i.unit,
        country: i.country, region: i.region, url: i.url, layer: layer ? bi(layer) : i.layerId,
        eventTime: iso(i.eventTime), publishedAt: iso(i.publishedAt), fetchedAt: iso(i.fetchedAt),
        source: i.sourceName, attribution: registry.sources.get(i.sourceId)?.attribution,
      },
    };
  });
  return JSON.stringify({ type: 'FeatureCollection', features } satisfies GeoJSON.FeatureCollection, null, 2);
}
