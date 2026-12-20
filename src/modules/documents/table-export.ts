/** Export der Dokumentliste (Strg+E): eine Zeile je Dokument mit Metadaten und voller Prüfsumme. */
import { saveText, toCsv } from '@/core/export';
import { tr } from '@/core/i18n';
import { formatOf, FORMAT_LABEL, type DocRow } from './data';

export async function tableExportRows(rows: readonly DocRow[]) {
  const iso = (t: number | null | undefined) => (t == null ? '' : new Date(t).toISOString());
  const out = rows.map((r) => ({
    id: r.id, title: r.title, file_name: r.file_name, format: FORMAT_LABEL[formatOf(r)], mime: r.mime, size_bytes: r.size,
    pages: r.page_count, version: r.current_version, status: r.status, language: r.lang ?? '', sha256: r.sha256,
    imported_at: iso(r.created_at), changed_at: iso(r.updated_at), author: r.meta_json?.author ?? '',
  }));
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  await saveText(`${tr('dokumente', 'documents')}-${stamp}.csv`, toCsv(out));
}
