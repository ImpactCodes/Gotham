/**
 * Bausteine, die Objektakte und Fallakte gemeinsam nutzen: Fundstellen, Belegart, Objektverweis mit
 * Unterscheidungsmerkmalen. Alle Texte aus Quellen werden als Kindelemente gesetzt, nie als HTML.
 */
import './objects.css';
import { BookText, CircleDashed, CircleHelp, ExternalLink, FileText, Link2, Newspaper, PenLine, ShieldCheck, Sparkles, Unlink } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtDate, fmtDateTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openWindow } from '@/core/store';
import { Badge, cx, Icon, Tooltip, type IconType } from '@/ui';
import type { Basis, EvidenceRef, ObjectRef, SourceRef } from './logic';

/** Öffnet die Objektakte als Fenster; je Objekt gibt es ein Fenster. */
export const openObject = (id: string) => openWindow('entity', { id }, { id: `entity:${id}` });

/** Belegart einer Angabe. Nur „belegt“ ist eine belegte Aussage; alles andere ist als solches beschriftet. */
export function BasisMark({ basis }: { basis: Basis }) {
  const t = useT();
  switch (basis) {
    case 'sourced': return <Badge tone="accent" icon={ShieldCheck} title={t('Quelle oder Fundstelle ist hinterlegt', 'A source or passage is on record')}>{t('Belegt', 'Sourced')}</Badge>;
    case 'ai': return <Badge tone="ai" icon={Sparkles} title={t('Von der KI vorgeschlagen, nicht geprüft', 'Suggested by AI, not reviewed')}>{t('KI-Vorschlag', 'AI suggestion')}</Badge>;
    case 'manual': return <Badge icon={PenLine} title={t('Eigene Eingabe ohne Beleg: eine Einschätzung, keine belegte Aussage', 'Own entry without evidence: an assessment, not a sourced statement')}>{t('Eigene Angabe, ohne Beleg', 'Own entry, no evidence')}</Badge>;
    default: return <Badge tone="warn" icon={CircleHelp} title={t('Als Import gekennzeichnet, aber der Quellendatensatz fehlt', 'Marked as import, but the source record is missing')}>{t('Quelle fehlt', 'Source missing')}</Badge>;
  }
}

/** Gültigkeit einer Angabe; leer, wenn nichts bekannt ist. Das ist nicht die Abruf- oder Erfassungszeit. */
export function validityText(from: number | null, to: number | null, t: (de: string, en: string) => string): string {
  if (from == null && to == null) return '';
  if (from != null && to != null) return `${fmtDate(from)} – ${fmtDate(to)}`;
  return from != null ? t(`seit ${fmtDate(from)}`, `since ${fmtDate(from)}`) : t(`bis ${fmtDate(to as number)}`, `until ${fmtDate(to as number)}`);
}

/** Objektname mit den Merkmalen, die gleichnamige Objekte auseinanderhalten (Typ, Land, Kennung). */
export function ObjectLine({ object, onOpen, strong }: { object: ObjectRef; onOpen?: () => void; strong?: boolean }) {
  const name = strong ? <strong>{object.name}</strong> : <span>{object.name}</span>;
  return (
    <span className="ob-ref">
      {onOpen ? <button type="button" className="ob-ref-name ui-link" onClick={onOpen}>{name}</button> : <span className="ob-ref-name">{name}</span>}
      <span className="ob-ref-marks">{object.distinction.map((d, i) => <span key={i}>{d}</span>)}</span>
    </span>
  );
}

/** Quellendatensatz: Anbieter, Kennung, Stand beim Anbieter, Abrufzeit, Lizenz. */
export function SourceLine({ source }: { source: SourceRef }) {
  const t = useT();
  const name = <>{source.sourceName} <span className="ui-mono">{source.nativeId}</span></>;
  return (
    <span className="ob-source">
      <Icon icon={BookText} size="sm" />
      {source.url ? <button type="button" className="ui-link" onClick={() => void openExternal(source.url as string)}>{name}<Icon icon={ExternalLink} size="sm" /></button> : <span>{name}</span>}
      <span className="ob-times">
        {source.publishedAt != null && <span title={t('Stand des Datensatzes beim Anbieter', 'State of the record at the provider')}>{t('Stand', 'as of')} {fmtDate(source.publishedAt)}</span>}
        {source.fetchedAt != null && <span title={fmtDateTime(source.fetchedAt)}>{t('abgerufen', 'fetched')} {fmtDate(source.fetchedAt)}</span>}
        {source.license && <span>{source.license}</span>}
      </span>
    </span>
  );
}

const EVIDENCE_ICON: Record<EvidenceRef['kind'], IconType> = { document: FileText, article: Newspaper, record: BookText, url: Link2, none: CircleDashed };

function openEvidence(e: EvidenceRef): (() => void) | null {
  if (e.kind === 'article' && e.articleId && registry.windows.has('article')) return () => void openWindow('article', { id: e.articleId }, { id: `article:${e.articleId}` });
  if (e.kind === 'document' && e.documentId && registry.windows.has('evidence')) return () => void openWindow('evidence', { documentId: e.documentId, version: e.version, page: e.page, startChar: e.startChar, endChar: e.endChar });
  if (e.url) return () => void openExternal(e.url as string);
  return null;
}

/** Fundstellen einer Aussage. Gleiche Herkunft zählt als eine Bestätigung; das steht ausdrücklich dabei. */
export function EvidenceList({ items, independent, compact }: { items: EvidenceRef[]; independent?: number; compact?: boolean }) {
  const t = useT();
  if (!items.length) return <p className="ob-noevidence"><Icon icon={Unlink} size="sm" />{t('Keine Fundstelle hinterlegt: nicht belegt', 'No passage on record: not sourced')}</p>;
  return (
    <div className={cx('ob-evidence', compact && 'is-compact')}>
      {independent !== undefined && items.length > 1 && (
        <p className="ob-evidence-count">
          {t(`${items.length} Fundstellen, davon ${independent} unabhängig`, `${items.length} passages, ${independent} of them independent`)}
          {independent < items.length && <Tooltip content={t('Fundstellen mit gemeinsamer Herkunft (dieselbe Agenturmeldung, derselbe Registerdatensatz) zählen als eine Bestätigung.', 'Passages sharing an origin (the same agency report, the same register record) count as one confirmation.')}><span className="ob-hint" tabIndex={0}><Icon icon={CircleHelp} size="sm" /></span></Tooltip>}
        </p>
      )}
      <ul>
        {items.map((e) => {
          const open = openEvidence(e);
          const title = e.title || t('ohne Titel', 'untitled');
          return (
            <li key={e.id} className={cx(e.missing && 'is-missing')}>
              <Icon icon={EVIDENCE_ICON[e.kind]} size="sm" />
              <div>
                <div className="ob-evidence-head">
                  {open ? <button type="button" className="ui-link" onClick={open}>{title}</button> : <span>{title}</span>}
                  {e.page != null && <span className="ui-mono">{t('S.', 'p.')} {e.page}</span>}
                  {e.missing && <Badge tone="warn">{t('Eintrag gelöscht', 'Entry deleted')}</Badge>}
                </div>
                {e.quote && <blockquote className="ui-selectable">{e.quote}</blockquote>}
                <div className="ob-times">
                  {e.publisher && <span>{registry.sources.get(e.publisher)?.name ?? e.publisher}</span>}
                  {e.publishedAt != null && <span title={fmtDateTime(e.publishedAt)}>{t('veröffentlicht', 'published')} {fmtDate(e.publishedAt)}</span>}
                  {e.fetchedAt != null && <span title={fmtDateTime(e.fetchedAt)}>{t('abgerufen', 'fetched')} {fmtDate(e.fetchedAt)}</span>}
                  {e.publishedAt == null && e.fetchedAt == null && <span>{t('ohne Zeitangabe', 'no time given')}</span>}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Wer etwas eingetragen hat: Nutzer, KI oder ein Import. */
export function originLabel(origin: string, t: (de: string, en: string) => string): string {
  return ({ manual: t('eigene Eingabe', 'own entry'), import: t('Import', 'import'), source: t('Quelle', 'source'), ai: t('KI', 'AI') } as Record<string, string>)[origin] ?? origin;
}
