/** Gespeicherte Berichte in `reports` mit Bezug zum Fall (Spalte `case_id` und Eintrag in `case_items`). */
import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { CoreError } from '@/core/rpc';
import { parseReportModel } from './render';
import type { ReportModel } from './types';

export interface ReportInfo { id: string; title: string; caseId: string | null; createdAt: number; updatedAt: number }

const info = (r: Row): ReportInfo => ({ id: r.id, title: r.title, caseId: r.case_id ?? null, createdAt: r.created_at, updatedAt: r.updated_at });

/**
 * Speichert den Bericht (neu oder als neue Fassung desselben Eintrags, wenn `model.id` gesetzt ist) und legt ihn in der Akte ab.
 * Liefert das Modell mit Kennung.
 */
export async function saveReport(model: ReportModel): Promise<ReportModel> {
  const saved = await db.save('reports', { ...(model.id ? { id: model.id } : {}), title: model.title, case_id: model.caseId, content_json: { ...model, id: null } });
  const out: ReportModel = { ...model, id: saved.id };
  if (!model.id) {
    try {
      await db.save('case_items', { case_id: model.caseId, kind: 'report', ref_id: saved.id, label: `Bericht: ${model.title}` });
    } catch (e) {
      // schon abgelegt (eindeutiger Index je Fall, Art und Kennung)
      if (!(e instanceof CoreError && e.code === 'conflict')) throw e;
    }
  }
  return out;
}

export async function listReports(caseId?: string): Promise<ReportInfo[]> {
  const rows = await db.list('reports', { where: caseId ? [['case_id', '=', caseId]] : [], orderBy: [{ col: 'updated_at', desc: true }], limit: 1000 });
  return rows.map(info);
}

/** Gespeicherten Bericht lesen; null, wenn es ihn nicht gibt. Wirft bei beschädigtem Inhalt. */
export async function loadReport(id: string): Promise<ReportModel | null> {
  const row = await db.get('reports', id);
  if (!row) return null;
  return { ...parseReportModel(row.content_json), id: row.id };
}

/** Entfernt den Bericht und seinen Eintrag in der Akte. */
export async function deleteReport(id: string): Promise<void> {
  const items = await db.list('case_items', { where: [['kind', '=', 'report'], ['ref_id', '=', id]], limit: 100 });
  for (const item of items) await db.remove('case_items', item.id);
  await db.remove('reports', id);
}
