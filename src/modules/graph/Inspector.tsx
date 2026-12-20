/**
 * Inspektor rechts neben dem Graphen: Objekt, Beziehung (mit Fundstellen und Prüfung von Vorschlägen), Mehrfachauswahl,
 * kürzeste Verbindung oder Überblick. Texte aus Quellen werden als Text gesetzt.
 */
import { useEffect, useMemo, useState } from 'react';
import { Bot, CircleAlert, ExternalLink, FileSearch, FileText, FolderPlus, GitCompareArrows, MapPin, Network, Radar, Route, ScanSearch, Sparkles, Trash2, Unlink } from 'lucide-react';
import { fmtDate, fmtDateTime, fmtNum } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { toastError } from '@/core/store';
import { Badge, Button, Confidence, confirmDialog, cx, ErrorState, Icon, IconButton, KeyValue, LoadingState, ProvenanceMark } from '@/ui';
import { db } from '@/core/db';
import { degrees, relationshipEvidence, type EvidenceList, type EvidenceRef } from './logic';
import {
  askAbout, compareNodes, nodesOnMap, nodesToCase, openDocument, openEvidence, openObjectFile, reviewEdge, shortest, showDocuments, showSources, typeName, typeToken,
} from './actions';
import { graphOf, select, useGraphUi } from './state';

const Swatch = ({ type }: { type: string }) => <i className="gr-swatch" style={{ background: `var(${typeToken(type)})` }} aria-hidden />;

function originText(o: string) {
  return ({ manual: tr('eigene Eingabe', 'own entry'), import: tr('Import', 'import'), source: tr('Quelle', 'source'), ai: tr('KI-Vorschlag', 'AI proposal') } as Record<string, string>)[o] ?? o;
}

function Evidence({ items, onRemove }: { items: EvidenceRef[]; onRemove?: (e: EvidenceRef) => void }) {
  const t = useT();
  if (!items.length) return <p className="gr-warnline"><Icon icon={Unlink} size="sm" />{t('Keine Fundstelle hinterlegt: nicht belegt.', 'No passage on record: not sourced.')}</p>;
  return (
    <ul className="gr-evidence">
      {items.map((e) => (
        <li key={e.id} className={cx(e.missing && 'is-missing')}>
          <div className="gr-ev-head">
            <button type="button" className="ui-link" onClick={() => openEvidence(e)} title={t('Fundstelle öffnen', 'Open passage')}>
              <Icon icon={e.kind === 'document' ? FileText : e.kind === 'url' ? ExternalLink : FileSearch} size="sm" />{e.title || t('ohne Titel', 'untitled')}
            </button>
            {e.page != null && <span className="ui-mono ui-dim">{t('S.', 'p.')} {e.page}{e.version != null ? ` · v${e.version}` : ''}</span>}
            {e.missing && <Badge tone="warn">{t('Eintrag gelöscht', 'Entry deleted')}</Badge>}
            <span className="ui-spacer" />
            {onRemove && <IconButton size="sm" icon={Trash2} danger label={t('Fundstelle entfernen', 'Remove passage')} onClick={() => onRemove(e)} />}
          </div>
          {e.quote && <blockquote className="ui-selectable">{e.quote}</blockquote>}
          <div className="gr-times">
            {e.publisher && <span>{registry.sources.get(e.publisher)?.name ?? e.publisher}</span>}
            {e.publishedAt != null && <span title={fmtDateTime(e.publishedAt)}>{t('veröffentlicht', 'published')} {fmtDate(e.publishedAt)}</span>}
            {e.fetchedAt != null && <span title={fmtDateTime(e.fetchedAt)}>{t('abgerufen', 'fetched')} {fmtDate(e.fetchedAt)}</span>}
          </div>
        </li>
      ))}
    </ul>
  );
}

function validity(from: number | null, to: number | null) {
  if (from == null && to == null) return tr('ohne Zeitangabe (gilt immer)', 'no dates (always valid)');
  if (from != null && to != null) return `${fmtDate(from)} – ${fmtDate(to)}`;
  return from != null ? tr(`seit ${fmtDate(from)}`, `since ${fmtDate(from)}`) : tr(`bis ${fmtDate(to!)}`, `until ${fmtDate(to!)}`);
}

function EdgePane({ id }: { id: string }) {
  const t = useT();
  const revision = useGraphUi((s) => s.revision);
  const g = graphOf();
  const [ev, setEv] = useState<{ status: 'loading' | 'ok' | 'error'; list?: EvidenceList; error?: string }>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setEv({ status: 'loading' });
    relationshipEvidence(id).then((list) => { if (live) setEv({ status: 'ok', list }); }, (e) => { if (live) setEv({ status: 'error', error: e instanceof Error ? e.message : String(e) }); });
    return () => { live = false; };
  }, [id, tick]);
  if (!g.hasEdge(id)) return <p className="gr-none">{t('Die Beziehung ist nicht mehr im Graphen.', 'The relationship is no longer in the graph.')}</p>;
  void revision;
  const e = g.getEdgeAttributes(id);
  const [s, d] = g.extremities(id);
  const remove = async (x: EvidenceRef) => {
    if (!(await confirmDialog({ title: t('Fundstelle entfernen?', 'Remove passage?'), text: x.quote ?? x.title, confirm: t('Entfernen', 'Remove'), danger: true }))) return;
    try { await db.remove('evidence', x.id); setTick((n) => n + 1); } catch (err) { toastError(t('Nicht entfernt', 'Not removed'), err); }
  };
  return (
    <>
      <header className="gr-in-head">
        <span className="ui-caps ui-dim">{t('Beziehung', 'Relationship')}</span>
        <div className="gr-rel">
          <button type="button" className="ui-link" onClick={() => select([s])}>{g.getNodeAttribute(s, 'label')}</button>
          <span className="gr-rel-type ui-mono">{e.label || e.relType}</span>
          <button type="button" className="ui-link" onClick={() => select([d])}>{g.getNodeAttribute(d, 'label')}</button>
        </div>
        <div className="gr-in-marks">
          <ProvenanceMark kind={e.proposed ? 'proposed' : 'confirmed'} />
          {!e.proposed && (e.evidenceCount ?? ev.list?.items.length ?? 0) === 0 && <Badge tone="warn" icon={CircleAlert}>{t('bestätigt, aber ohne Fundstelle', 'confirmed, but without passage')}</Badge>}
          <Confidence value={e.confidence} basis={t('Sicherheit der Angabe', 'Confidence of the statement')} />
        </div>
      </header>
      <KeyValue items={[
        { label: t('Art', 'Type'), value: e.relType, mono: true },
        { label: t('Gültig', 'Valid'), value: validity(e.validFrom, e.validTo) },
        { label: t('Herkunft', 'Origin'), value: originText(e.origin) },
        { label: t('Belege', 'Evidence'), value: e.evidenceCount != null ? t(`${fmtNum(e.evidenceCount)} Fundstellen, ${fmtNum(e.evidenceIndependent ?? 0)} unabhängig`, `${fmtNum(e.evidenceCount)} passages, ${fmtNum(e.evidenceIndependent ?? 0)} independent`) : null },
        { label: t('Angelegt', 'Created'), value: e.row.created_at ? fmtDateTime(e.row.created_at) : null, mono: true },
      ]} />
      {(() => {
        const twins = [...g.edges(s, d), ...g.edges(d, s)].filter((x) => x !== id);
        return twins.length > 0 && (
          <section className="gr-in-sec">
            <h4 className="ui-caps">{t('Weitere Beziehungen zwischen beiden', 'Further relationships between both')}</h4>
            <ul className="gr-list">{twins.map((x) => {
              const a = g.getEdgeAttributes(x);
              return <li key={x}><button type="button" className="ui-link" onClick={() => useGraphUi.setState({ edge: x, selected: [] })}>{a.label || a.relType}</button><span className="ui-mono ui-faint">{a.proposed ? t('vorgeschlagen', 'proposed') : t('bestätigt', 'confirmed')}</span></li>;
            })}</ul>
          </section>
        );
      })()}
      {e.rationale && (
        <div className={cx('gr-rationale', e.origin === 'ai' && 'is-ai')}>
          {e.origin === 'ai' && <Badge tone="ai" icon={Sparkles}>{t('Begründung der KI', 'AI rationale')}</Badge>}
          <p className="ui-selectable">{e.rationale}</p>
        </div>
      )}
      <section className="gr-in-sec">
        <h4 className="ui-caps">{t('Fundstellen', 'Passages')}</h4>
        {ev.status === 'loading' && <LoadingState compact />}
        {ev.status === 'error' && <ErrorState compact title={t('Fundstellen nicht lesbar', 'Passages not readable')} detail={ev.error} onRetry={() => setTick((n) => n + 1)} />}
        {ev.status === 'ok' && ev.list && (
          <>
            {ev.list.items.length > 1 && <p className="gr-hint">{t(`${ev.list.items.length} Fundstellen, davon ${ev.list.independent} unabhängig (gleiche Herkunft zählt einmal).`, `${ev.list.items.length} passages, ${ev.list.independent} independent (same origin counts once).`)}</p>}
            <Evidence items={ev.list.items} onRemove={(x) => void remove(x)} />
          </>
        )}
      </section>
      {e.proposed && (
        <section className="gr-review">
          <h4 className="ui-caps">{t('Prüfung', 'Review')}</h4>
          <p className="gr-hint">{t('Vorgeschlagene Beziehungen sind gestrichelt und zählen nicht als belegt. Erst die Fundstellen ansehen, dann entscheiden.', 'Proposed relationships are dashed and do not count as sourced. Look at the passages first, then decide.')}</p>
          <div className="gr-review-actions">
            <Button size="sm" variant="primary" disabled={ev.status !== 'ok'} onClick={() => void reviewEdge(id, 'confirmed')} tooltip={ev.list && !ev.list.items.length ? t('Ohne Fundstelle wird sie als „bestätigt, aber unbelegt“ geführt.', 'Without a passage it is kept as "confirmed, but unsourced".') : undefined}>
              {t('Nach Prüfung übernehmen', 'Accept after review')}
            </Button>
            <Button size="sm" variant="danger" onClick={() => void reviewEdge(id, 'rejected')}>{t('Verwerfen', 'Reject')}</Button>
          </div>
        </section>
      )}
    </>
  );
}

function NodePane({ id }: { id: string }) {
  const t = useT();
  const revision = useGraphUi((s) => s.revision);
  const inspect = useGraphUi((s) => s.inspect);
  const view = useGraphUi((s) => s.view);
  const g = view.graph;
  const deg = useMemo(() => (g.hasNode(id) ? degrees(g, { includeProposed: false }).get(id) : undefined), [g, id, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!g.hasNode(id)) return <p className="gr-none">{t('Das Objekt ist nicht mehr im Graphen.', 'The object is no longer in the graph.')}</p>;
  const a = g.getNodeAttributes(id);
  const ids = (a.row.external_ids_json ?? {}) as Record<string, string>;
  const neighbors = g.neighbors(id).slice(0, 60);
  const proposedEdges = g.edges(id).filter((e) => g.getEdgeAttribute(e, 'proposed')).length;
  return (
    <>
      <header className="gr-in-head">
        <span className="gr-in-type"><Swatch type={a.entityType} />{typeName(a.entityType)}</span>
        <h3 className="ui-selectable">{a.label}</h3>
        <div className="gr-in-marks">
          {a.country && <Badge>{a.country}</Badge>}
          <Badge tone={a.origin === 'ai' ? 'ai' : 'neutral'}>{originText(a.origin)}</Badge>
          {a.fixed && <Badge tone="info">{t('fixiert', 'pinned')}</Badge>}
          {a.manual && <Badge>{t('von Hand gesetzt', 'placed by hand')}</Badge>}
        </div>
      </header>
      {a.row.description && <p className="gr-desc ui-selectable">{a.row.description}</p>}
      <KeyValue items={[
        ...Object.entries(ids).slice(0, 6).map(([k, v]) => ({ label: k, value: String(v), mono: true, copy: String(v) })),
        { label: t('Beziehungen', 'Relationships'), value: deg ? t(`${fmtNum(deg.total)} belegt geführt (${fmtNum(deg.out)} ausgehend, ${fmtNum(deg.in)} eingehend)${proposedEdges ? `, ${proposedEdges} vorgeschlagen` : ''}`, `${fmtNum(deg.total)} kept as confirmed (${fmtNum(deg.out)} out, ${fmtNum(deg.in)} in)${proposedEdges ? `, ${proposedEdges} proposed` : ''}`) : null },
        { label: t('Koordinaten', 'Coordinates'), value: a.lat != null && a.lon != null ? `${a.lat.toFixed(4)}, ${a.lon.toFixed(4)}` : null, mono: true },
      ]} />
      <div className="gr-in-actions">
        <Button size="sm" icon={ScanSearch} onClick={() => openObjectFile(id)}>{t('Objektakte', 'Object file')}</Button>
        <Button size="sm" icon={Radar} onClick={() => useGraphUi.setState({ dialog: { kind: 'around', ids: [id] } })}>Search Around</Button>
        <Button size="sm" icon={FileSearch} onClick={() => void showSources(id)}>{t('Quellen', 'Sources')}</Button>
        <Button size="sm" icon={FileText} onClick={() => void showDocuments(id)}>{t('Dokumente', 'Documents')}</Button>
        <Button size="sm" icon={FolderPlus} onClick={() => void nodesToCase([id])}>{t('In den Fall', 'Add to case')}</Button>
        <Button size="sm" icon={MapPin} disabled={a.lat == null} onClick={() => nodesOnMap([id])}>{t('Karte', 'Map')}</Button>
        <Button size="sm" variant="ai" icon={Bot} onClick={() => askAbout([id])}>GOTHAM AI</Button>
      </div>
      {inspect?.nodeId === id && inspect.kind === 'sources' && (
        <section className="gr-in-sec">
          <h4 className="ui-caps">{t('Quellen des Objekts', 'Sources of the object')}</h4>
          {inspect.status === 'loading' && <LoadingState compact />}
          {inspect.status === 'error' && <ErrorState compact title={t('Quellen nicht lesbar', 'Sources not readable')} detail={inspect.error} />}
          {inspect.status === 'ok' && inspect.list && <Evidence items={inspect.list.items} />}
        </section>
      )}
      {inspect?.nodeId === id && inspect.kind === 'documents' && (
        <section className="gr-in-sec">
          <h4 className="ui-caps">{t('Dokumente mit Fundstellen', 'Documents with passages')}</h4>
          {inspect.status === 'loading' && <LoadingState compact />}
          {inspect.status === 'error' && <ErrorState compact title={t('Dokumente nicht lesbar', 'Documents not readable')} detail={inspect.error} />}
          {inspect.status === 'ok' && (inspect.rows?.length
            ? <ul className="gr-list">{inspect.rows.map((r) => <li key={r.id}><button type="button" className="ui-link" onClick={() => openDocument(r as { id: string })}><Icon icon={FileText} size="sm" />{r.title}</button><span className="ui-mono ui-faint">{r.file_name}</span></li>)}</ul>
            : <p className="gr-none">{t('Kein Dokument belegt dieses Objekt oder seine Beziehungen.', 'No document backs this object or its relationships.')}</p>)}
        </section>
      )}
      <section className="gr-in-sec">
        <h4 className="ui-caps">{t(`Nachbarn im Graphen (${g.neighbors(id).length})`, `Neighbours in the graph (${g.neighbors(id).length})`)}</h4>
        <ul className="gr-list">
          {neighbors.map((n) => (
            <li key={n}><Swatch type={g.getNodeAttribute(n, 'entityType')} /><button type="button" className="ui-link" onClick={() => select([n])}>{g.getNodeAttribute(n, 'label')}</button></li>
          ))}
        </ul>
      </section>
    </>
  );
}

function PathPane() {
  const t = useT();
  const path = useGraphUi((s) => s.path)!;
  const g = graphOf();
  return (
    <section className={cx('gr-path', path.found ? (path.usesProposed || path.temporalOverlap === false ? 'is-warn' : 'is-ok') : 'is-none')}>
      <h4 className="ui-caps"><Icon icon={Route} size="sm" />{t('Kürzeste Verbindung', 'Shortest connection')}</h4>
      <p>{path.fromLabel} → {path.toLabel}</p>
      {path.found ? (
        <>
          <p className="ui-mono">{t(`${path.edges.length} Schritte`, `${path.edges.length} steps`)}</p>
          <ol className="gr-path-steps">{path.nodes.map((n) => <li key={n}><button type="button" className="ui-link" onClick={() => select([n])}>{g.hasNode(n) ? g.getNodeAttribute(n, 'label') : n}</button></li>)}</ol>
          {path.usesProposed && <p className="gr-warnline"><Icon icon={CircleAlert} size="sm" />{path.confirmedExhausted ? t('Der Weg nutzt ungeprüfte Vorschläge; über bestätigte Beziehungen gibt es keinen.', 'The path uses unreviewed proposals; there is none over confirmed relationships.') : t('Der Weg nutzt ungeprüfte Vorschläge; über bestätigte Beziehungen wurde bis zur Suchtiefe keiner gefunden.', 'The path uses unreviewed proposals; none over confirmed relationships was found within the search depth.')}</p>}
          {path.temporalOverlap === false && <p className="gr-warnline"><Icon icon={CircleAlert} size="sm" />{t('Die Beziehungen dieses Wegs galten nie gleichzeitig.', 'The relationships of this path were never valid at the same time.')}</p>}
        </>
      ) : <p>{path.exhausted ? t('Es gibt keine Verbindung.', 'There is no connection.') : t('Bis zur Suchtiefe 8 keine Verbindung gefunden; eine längere kann es geben.', 'No connection found within search depth 8; a longer one may exist.')}</p>}
      <Button size="sm" variant="ghost" onClick={() => useGraphUi.setState({ path: null })}>{t('Markierung entfernen', 'Clear highlight')}</Button>
    </section>
  );
}

export function Inspector({ stats }: { stats: { nodes: number; edges: number; proposed: number; hiddenByFilter: number; undated: number } }) {
  const t = useT();
  const selected = useGraphUi((s) => s.selected);
  const edge = useGraphUi((s) => s.edge);
  const path = useGraphUi((s) => s.path);
  const view = useGraphUi((s) => s.view);
  const truncated = view.graph.getAttribute('truncated');
  return (
    <aside className="gr-inspector" aria-label={t('Inspektor', 'Inspector')}>
      {path && <PathPane />}
      {edge ? <EdgePane id={edge} /> : selected.length === 1 ? <NodePane id={selected[0]} /> : selected.length > 1 ? (
        <>
          <header className="gr-in-head"><span className="ui-caps ui-dim">{t('Auswahl', 'Selection')}</span><h3>{t(`${selected.length} Objekte`, `${selected.length} objects`)}</h3></header>
          <ul className="gr-list">{selected.slice(0, 50).map((n) => view.graph.hasNode(n) && <li key={n}><Swatch type={view.graph.getNodeAttribute(n, 'entityType')} /><button type="button" className="ui-link" onClick={() => select([n])}>{view.graph.getNodeAttribute(n, 'label')}</button></li>)}</ul>
          <div className="gr-in-actions">
            {selected.length === 2 && <Button size="sm" icon={Route} onClick={() => void shortest(selected[0], selected[1])}>{t('Kürzeste Verbindung', 'Shortest connection')}</Button>}
            <Button size="sm" icon={GitCompareArrows} onClick={() => void compareNodes(selected)}>Compare Objects</Button>
            <Button size="sm" icon={Network} onClick={() => useGraphUi.setState({ dialog: { kind: 'around', ids: selected } })}>Search Around</Button>
            <Button size="sm" icon={FolderPlus} onClick={() => void nodesToCase(selected)}>{t('In den Fall', 'Add to case')}</Button>
            <Button size="sm" variant="ai" icon={Bot} onClick={() => askAbout(selected)}>GOTHAM AI</Button>
          </div>
        </>
      ) : (
        <>
          <header className="gr-in-head"><span className="ui-caps ui-dim">{t('Überblick', 'Overview')}</span></header>
          <KeyValue items={[
            { label: t('Objekte', 'Objects'), value: fmtNum(stats.nodes), mono: true },
            { label: t('Beziehungen', 'Relationships'), value: fmtNum(stats.edges), mono: true },
            { label: t('davon vorgeschlagen', 'of which proposed'), value: fmtNum(stats.proposed), mono: true },
            { label: t('durch Filter verborgen', 'hidden by filter'), value: fmtNum(stats.hiddenByFilter), mono: true },
            { label: t('ohne Zeitangabe', 'without dates'), value: stats.undated ? fmtNum(stats.undated) : null, mono: true },
          ]} />
          {truncated && <p className="gr-warnline"><Icon icon={CircleAlert} size="sm" />{t(`Gekürzt: Der Kern hat ${fmtNum(view.graph.getAttribute('omitted') ?? 0)} Nachbarn am Limit ausgelassen.`, `Truncated: the core left out ${fmtNum(view.graph.getAttribute('omitted') ?? 0)} neighbours at the limit.`)}</p>}
          <ul className="gr-help">
            <li>{t('Klick wählt, Strg+Klick ergänzt die Auswahl, Doppelklick lädt Nachbarn.', 'Click selects, Ctrl+click adds, double-click loads neighbours.')}</li>
            <li>{t('Rechtsklick auf ein Objekt: Search Around und mehr.', 'Right-click an object: Search Around and more.')}</li>
            <li>{t('Klick auf eine Beziehung öffnet ihre Fundstelle.', 'Clicking a relationship opens its passage.')}</li>
            <li>{t('Objekte ziehen ordnet von Hand; Layouts lassen sie dann stehen.', 'Dragging objects arranges by hand; layouts keep them in place.')}</li>
          </ul>
        </>
      )}
    </aside>
  );
}
