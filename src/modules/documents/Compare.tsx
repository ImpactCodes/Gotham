/**
 * Versions- und Dokumentvergleich nebeneinander: links die ältere bzw. erste Fassung, rechts die neuere bzw. zweite.
 * Geänderte Absätze zeigen gelöschte und eingefügte Wörter; lange unveränderte Strecken sind eingeklappt. Gerechnet wird
 * im Worker (`compareDocuments`), die Oberfläche bleibt dabei bedienbar.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, ChevronsUpDown, GitCompareArrows } from 'lucide-react';
import { fmtDate, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { openWindow } from '@/core/store';
import { Button, cx, EmptyState, ErrorState, IconButton, LoadingState, Select, Switch, VirtualList } from '@/ui';
import { compareDocuments, isAbort, pageLabel, type DiffSpan, type TextDiff, type WordChange } from './logic';
import { type DocRow, type VersionRow } from './data';
import { db } from '@/core/db';
import type { CompareSide } from './state';

type Row =
  | { id: string; kind: 'equal' | 'delete' | 'insert' | 'change'; left?: DiffSpan; right?: DiffSpan; words?: WordChange[] }
  | { id: string; kind: 'gap'; count: number; from: number };

const CONTEXT = 1;

function toRows(diff: TextDiff, expanded: Set<number>, onlyChanges: boolean): Row[] {
  const out: Row[] = [];
  const blocks = diff.blocks;
  for (let i = 0; i < blocks.length;) {
    if (blocks[i].type !== 'equal') {
      const b = blocks[i];
      out.push({ id: `b${i}`, kind: b.type, left: 'before' in b ? b.before : undefined, right: 'after' in b ? b.after : undefined, words: b.type === 'change' ? b.words : undefined });
      i++;
      continue;
    }
    let j = i;
    while (j < blocks.length && blocks[j].type === 'equal') j++;
    const run = j - i;
    const push = (k: number) => { const b = blocks[k] as Extract<TextDiff['blocks'][number], { type: 'equal' }>; out.push({ id: `b${k}`, kind: 'equal', left: b.before, right: b.after }); };
    if (expanded.has(i) || (!onlyChanges && run <= CONTEXT * 2 + 1)) for (let k = i; k < j; k++) push(k);
    else {
      const head = onlyChanges || i === 0 ? 0 : CONTEXT;
      const tail = onlyChanges || j === blocks.length ? 0 : CONTEXT;
      for (let k = i; k < i + head; k++) push(k);
      out.push({ id: `g${i}`, kind: 'gap', count: run - head - tail, from: i });
      for (let k = j - tail; k < j; k++) push(k);
    }
    i = j;
  }
  return out;
}

function Words({ words, side }: { words: WordChange[]; side: 'left' | 'right' }) {
  return (
    <>
      {words.map((w, i) => {
        if (w.type === 'equal') return <span key={i}>{w.text}</span>;
        if (side === 'left' && w.type === 'delete') return <del key={i}>{w.text}</del>;
        if (side === 'right' && w.type === 'insert') return <ins key={i}>{w.text}</ins>;
        return null;
      })}
    </>
  );
}

interface Side extends CompareSide { title: string; meta: DocRow['meta_json'] }

export function Compare({ documents, initial, onSides }: {
  documents: DocRow[];
  initial: { a: CompareSide | null; b: CompareSide | null };
  onSides?: (a: CompareSide | null, b: CompareSide | null) => void;
}) {
  const t = useT();
  const [a, setA] = useState<CompareSide | null>(initial.a);
  const [b, setB] = useState<CompareSide | null>(initial.b);
  const [versions, setVersions] = useState<Record<string, VersionRow[]>>({});
  const [diff, setDiff] = useState<{ status: 'idle' | 'loading' | 'ok' | 'error'; data?: TextDiff; error?: string; sides?: [Side, Side] }>({ status: 'idle' });
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [onlyChanges, setOnlyChanges] = useState(false);
  const ctl = useRef<AbortController | null>(null);

  useEffect(() => { setA(initial.a); setB(initial.b); }, [initial.a, initial.b]);
  useEffect(() => { onSides?.(a, b); }, [a, b]); // eslint-disable-line react-hooks/exhaustive-deps

  // Versionen der gewählten Dokumente nachladen
  useEffect(() => {
    for (const id of [a?.documentId, b?.documentId]) {
      if (!id || versions[id]) continue;
      void db.list<VersionRow>('document_versions', { where: [['document_id', '=', id]], orderBy: [{ col: 'version', desc: true }], limit: 1000 })
        .then((rows) => setVersions((v) => ({ ...v, [id]: rows })), () => undefined);
    }
  }, [a?.documentId, b?.documentId, versions]);

  const byId = useMemo(() => new Map(documents.map((d) => [d.id, d])), [documents]);
  const docOptions = useMemo(() => documents.map((d) => ({ value: d.id, label: d.title, description: d.file_name })), [documents]);
  const versionOf = (s: CompareSide | null) => s?.version ?? byId.get(s?.documentId ?? '')?.current_version ?? null;

  const ready = !!a && !!b && byId.has(a.documentId) && byId.has(b.documentId);
  const same = ready && a!.documentId === b!.documentId && versionOf(a) === versionOf(b);
  const runKey = ready ? `${a!.documentId}@${versionOf(a)}|${b!.documentId}@${versionOf(b)}` : '';

  useEffect(() => {
    ctl.current?.abort();
    setExpanded(new Set());
    if (!ready || same) { setDiff({ status: 'idle' }); return; }
    const c = new AbortController();
    ctl.current = c;
    const left = { documentId: a!.documentId, version: versionOf(a)! };
    const right = { documentId: b!.documentId, version: versionOf(b)! };
    const sides: [Side, Side] = [
      { ...left, title: byId.get(left.documentId)!.title, meta: byId.get(left.documentId)!.meta_json },
      { ...right, title: byId.get(right.documentId)!.title, meta: byId.get(right.documentId)!.meta_json },
    ];
    setDiff({ status: 'loading', sides });
    compareDocuments(left, right, c.signal).then(
      (data) => { if (!c.signal.aborted) setDiff({ status: 'ok', data, sides }); },
      (e) => { if (!isAbort(e) && !c.signal.aborted) setDiff({ status: 'error', error: e instanceof Error ? e.message : String(e), sides }); },
    );
    return () => c.abort();
  }, [runKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => (diff.data ? toRows(diff.data, expanded, onlyChanges) : []), [diff.data, expanded, onlyChanges]);
  const versionOptions = (s: CompareSide | null) => (versions[s?.documentId ?? ''] ?? []).map((v) => ({
    value: String(v.version), label: `v${v.version} · ${fmtDate(v.created_at)}${v.version === byId.get(s!.documentId)?.current_version ? ` · ${t('aktuell', 'current')}` : ''}`,
  }));
  const open = (side: Side, span: DiffSpan) => openWindow('evidence', { documentId: side.documentId, version: side.version, page: span.page, startChar: span.start, endChar: span.end });
  const pageTag = (side: Side | undefined, span: DiffSpan | undefined) => side && span && (
    <button type="button" className="dc-diff-page ui-mono" onClick={() => open(side, span)} title={t('Fundstelle im Fenster öffnen', 'Open passage in window')}>{t.bi(pageLabel(side.meta, span.page))}</button>
  );

  const picker = (label: string, side: CompareSide | null, set: (s: CompareSide | null) => void) => (
    <div className="dc-cmp-side">
      <span className="ui-caps ui-dim">{label}</span>
      <Select size="sm" label={t('Dokument', 'Document')} placeholder={t('Dokument wählen', 'Choose document')} options={docOptions} value={side?.documentId ?? null} onChange={(id) => set({ documentId: id, version: null })} />
      <Select
        size="sm" label={t('Version', 'Version')} placeholder={t('aktuelle Version', 'current version')} options={versionOptions(side)}
        value={side?.version != null ? String(side.version) : side ? String(versionOf(side) ?? '') : null} onChange={(v) => side && set({ ...side, version: Number(v) })}
      />
    </div>
  );

  const stats = diff.data?.stats;
  const [left, right] = diff.sides ?? [];
  return (
    <div className="dc-compare">
      <div className="dc-cmp-bar">
        {picker(t('Links (vorher)', 'Left (before)'), a, setA)}
        <IconButton size="sm" icon={ArrowLeftRight} label={t('Seiten tauschen', 'Swap sides')} onClick={() => { setA(b); setB(a); }} disabled={!a && !b} />
        {picker(t('Rechts (nachher)', 'Right (after)'), b, setB)}
      </div>
      {stats && (
        <div className="dc-cmp-stats" role="status">
          <span><b>{fmtNum(Math.round(stats.similarity * 100))} %</b> {t('gleich', 'identical')}</span>
          <span className="is-change"><b>{fmtNum(stats.changed)}</b> {t('geändert', 'changed')}</span>
          <span className="is-insert"><b>{fmtNum(stats.inserted)}</b> {t('neu', 'added')}</span>
          <span className="is-delete"><b>{fmtNum(stats.deleted)}</b> {t('entfernt', 'removed')}</span>
          <span>{t(`+${fmtNum(stats.wordsInserted)} / −${fmtNum(stats.wordsDeleted)} Wörter`, `+${fmtNum(stats.wordsInserted)} / −${fmtNum(stats.wordsDeleted)} words`)}</span>
          <span className="ui-spacer" />
          <Switch checked={onlyChanges} onChange={setOnlyChanges} label={t('Nur Unterschiede', 'Differences only')} />
        </div>
      )}
      <div className="dc-cmp-body">
        {!ready && <EmptyState icon={GitCompareArrows} title={t('Zwei Fassungen wählen', 'Choose two versions')} detail={t('Links und rechts je ein Dokument und eine Version wählen. Bei Versionen desselben Dokuments steht die ältere links.', 'Choose a document and a version on each side. For versions of the same document the older one goes left.')} />}
        {ready && same && <EmptyState title={t('Beide Seiten sind dieselbe Fassung', 'Both sides are the same version')} detail={t('Eine andere Version oder ein anderes Dokument wählen.', 'Choose another version or another document.')} />}
        {diff.status === 'loading' && <LoadingState title={t('Fassungen werden verglichen', 'Comparing versions')} detail={t('Läuft im Hintergrund; die Ansicht bleibt bedienbar.', 'Runs in the background; the view stays usable.')} actions={<Button size="sm" onClick={() => ctl.current?.abort()}>{t('Abbrechen', 'Cancel')}</Button>} />}
        {diff.status === 'error' && <ErrorState title={t('Vergleich fehlgeschlagen', 'Comparison failed')} detail={diff.error} />}
        {diff.status === 'ok' && stats && stats.changed + stats.inserted + stats.deleted === 0 && (
          <EmptyState title={t('Kein inhaltlicher Unterschied', 'No difference in content')} detail={t('Der Text beider Fassungen stimmt überein. Umbrüche und Seitenwechsel zählen nicht als Änderung.', 'The text of both versions matches. Line and page breaks do not count as changes.')} />
        )}
        {diff.status === 'ok' && rows.length > 0 && (
          <>
            <div className="dc-diff-head" aria-hidden>
              <span>{left?.title} · v{left?.version}</span><span>{right?.title} · v{right?.version}</span>
            </div>
            <VirtualList
              className="dc-diff" items={rows} getId={(r) => r.id} label={t('Unterschiede', 'Differences')} estimate={48}
              renderItem={(r) => r.kind === 'gap' ? (
                <button type="button" className="dc-diff-gap" onClick={() => setExpanded((s) => new Set(s).add(r.from))}>
                  <ChevronsUpDown size={12} aria-hidden />{t(`${fmtNum(r.count)} unveränderte Absätze einblenden`, `Show ${fmtNum(r.count)} unchanged paragraphs`)}
                </button>
              ) : (
                <div className={cx('dc-diff-row', `is-${r.kind}`)}>
                  <div className="dc-diff-cell is-left">{r.left && <>{pageTag(left, r.left)}<span className="dc-diff-text">{r.words ? <Words words={r.words} side="left" /> : r.kind === 'delete' ? <del>{r.left.text}</del> : r.left.text}</span></>}</div>
                  <div className="dc-diff-cell is-right">{r.right && <>{pageTag(right, r.right)}<span className="dc-diff-text">{r.words ? <Words words={r.words} side="right" /> : r.kind === 'insert' ? <ins>{r.right.text}</ins> : r.right.text}</span></>}</div>
                </div>
              )}
            />
          </>
        )}
      </div>
    </div>
  );
}
