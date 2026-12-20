/**
 * Objektakte (Anforderung 19 und 22): alle Teile eines Objekts, jede Angabe mit Herkunft. Belegte Aussagen, eigene
 * Angaben und KI-Vorschläge sehen verschieden aus und stehen getrennt. Dient als Fenster `entity` und als Seitenbereich
 * des Object Explorer.
 */
import './objects.css';
import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft, ArrowRight, BookOpen, Bot, Check, CircleSlash, Copy, ExternalLink, FolderPlus, GitMerge, MapPin, Merge, NotebookPen, Pencil, Plus, ScanSearch, Sparkles, Split as SplitIcon, Trash2,
  TriangleAlert, Unlink, Waypoints, X,
} from 'lucide-react';
import { askAi, openExternal } from '@/core/actions';
import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { fmtCoord, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { closeWindow, openView, toastError } from '@/core/store';
import {
  Assertion, Badge, Button, Checkbox, confirmDialog, cx, Dialog, EmptyState, ErrorState, Field, Icon, IconButton, KeyValue, LoadingState, MenuButton, Select, Tabs, TextArea, TextInput,
  type Option,
} from '@/ui';
import { openCase, removeNote } from '@/modules/cases/logic';
import {
  addAlias, addObjectNote, addProperty, endProperty, loadBackground, loadObject, PROPERTY_LABELS, removeAlias, removeObjectNote, removeProperty, setRelationshipStatus,
  type BackgroundResult, type NoteKind, type ObjectFile as ObjectFileData, type RelationView, type StatementGroup, type StatementValue,
} from './logic';
import { copyText, deleteObjectsAsk, doUnmerge, objectsInGraph, objectsOnMap, objectsToCase } from './actions';
import { BasisMark, EvidenceList, ObjectLine, openObject, originLabel, SourceLine, validityText } from './parts';
import { ObjectDialogs } from './dialogs';
import { showObjectDialog, useObjectsUi } from './state';

type T = ReturnType<typeof useT>;
type FileTab = 'overview' | 'properties' | 'relations' | 'evidence' | 'notes' | 'ai' | 'history';

const OBJECT_TABLES = new Set(['entities', 'entity_properties', 'relationships', 'claims', 'evidence', 'notes', 'case_items', 'merge_log', 'ai_proposals', 'source_records', '*']);

interface FileState { status: 'loading' | 'ok' | 'missing' | 'error'; file: ObjectFileData | null; error: string | null }

/** Lädt die Akte und hält sie nach Änderungen aktuell. Bei einem Fehler bleibt die letzte Fassung sichtbar. */
function useObjectFile(id: string | null): FileState & { reload: () => void } {
  const [state, setState] = useState<FileState>({ status: 'loading', file: null, error: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!id) { setState({ status: 'missing', file: null, error: null }); return; }
    let alive = true;
    setState((s) => (s.file && s.file.id !== id && s.file.redirectedFrom !== id ? { status: 'loading', file: null, error: null } : s));
    const load = () => loadObject(id).then(
      (file) => { if (alive) setState({ status: file ? 'ok' : 'missing', file, error: null }); },
      (e) => { if (alive) setState((s) => ({ status: 'error', file: s.file, error: e instanceof Error ? e.message : String(e) })); },
    );
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = bus.on('data:changed', (p) => { if (OBJECT_TABLES.has(p.table)) timer ??= setTimeout(() => { timer = undefined; void load(); }, 120); });
    const offCase = bus.on('case:changed', () => { timer ??= setTimeout(() => { timer = undefined; void load(); }, 120); });
    return () => { alive = false; off(); offCase(); clearTimeout(timer); };
  }, [id, tick]);
  return { ...state, reload: useCallback(() => setTick((n) => n + 1), []) };
}

/* ── Bausteine ────────────────────────────────────────────────────────── */
function Group({ title, count, actions, children }: { title: string; count?: number; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="ob-group">
      <header><h4>{title}</h4>{count !== undefined && <span className="ui-count">{fmtNum(count)}</span>}<span className="ui-spacer" />{actions}</header>
      {children}
    </section>
  );
}
const None = ({ children }: { children: React.ReactNode }) => <p className="ob-none">{children}</p>;
const run = (label: string, p: Promise<unknown>) => void p.catch((e) => toastError(label, e));

/* ── Überblick ────────────────────────────────────────────────────────── */
function Aliases({ file }: { file: ObjectFileData }) {
  const t = useT();
  const [value, setValue] = useState('');
  const add = () => { if (!value.trim()) return; run(t('Nicht gespeichert', 'Not saved'), addAlias(file.id, value).then(() => setValue(''))); };
  return (
    <Group title={t('Alternative Namen', 'Alternative names')} count={file.aliases.length}>
      <div className="ob-chips">
        {file.aliases.map((a) => (
          <span key={a} className="ob-chip"><span className="ui-selectable">{a}</span><button type="button" aria-label={t(`${a} entfernen`, `Remove ${a}`)} onClick={() => run(t('Nicht entfernt', 'Not removed'), removeAlias(file.id, a))}><Icon icon={X} size="sm" /></button></span>
        ))}
        {!file.aliases.length && <span className="ob-none">{t('Keine weiteren Schreibweisen bekannt.', 'No other spellings known.')}</span>}
      </div>
      <div className="ob-inline-form">
        <TextInput value={value} onChange={setValue} aria-label={t('Alternativen Namen hinzufügen', 'Add alternative name')} placeholder={t('Weitere Schreibweise …', 'Another spelling …')} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
        <Button size="sm" icon={Plus} disabled={!value.trim()} onClick={add}>{t('Hinzufügen', 'Add')}</Button>
      </div>
    </Group>
  );
}

function Background({ file }: { file: ObjectFileData }) {
  const t = useT();
  const [state, setState] = useState<BackgroundResult | 'idle' | 'loading'>('idle');
  useEffect(() => { setState('idle'); }, [file.id]);
  const load = () => {
    setState('loading');
    loadBackground(file, t.locale === 'de-DE' ? 'de' : 'en').then(setState, (e) => setState({ status: 'error', kind: 'http', message: e instanceof Error ? e.message : String(e) }));
  };
  return (
    <Group title={t('Hintergrund (Wikipedia)', 'Background (Wikipedia)')} actions={state === 'idle' ? <Button size="sm" icon={BookOpen} onClick={load}>{t('Abrufen', 'Fetch')}</Button> : undefined}>
      {state === 'idle' && <None>{t('Lexikontext wird nur auf Wunsch abgerufen und nur über die Wikidata-ID zugeordnet, nie über den Namen. Er ist kein Beleg für einzelne Aussagen.', 'Encyclopaedia text is only fetched on request and only assigned through the Wikidata id, never through the name. It is not evidence for individual statements.')}</None>}
      {state === 'loading' && <LoadingState compact />}
      {typeof state === 'object' && state.status === 'none' && <None>{t.bi(state.reason)}</None>}
      {typeof state === 'object' && state.status === 'error' && <ErrorState compact title={t('Abruf fehlgeschlagen', 'Request failed')} detail={`${state.message} (${state.kind})`} onRetry={load} />}
      {typeof state === 'object' && state.status === 'ok' && (state.matchesObject === false
        ? <p className="ob-warnline"><Icon icon={TriangleAlert} size="sm" />{t('Der verknüpfte Artikel nennt eine andere Wikidata-ID und wird deshalb nicht gezeigt.', 'The linked article names a different Wikidata id and is therefore not shown.')}</p>
        : (
          <div className="ob-background">
            <strong>{state.summary.title}</strong>
            <p className="ui-selectable">{state.summary.extract}</p>
            <span className="ob-times">
              <span>{state.attribution}</span><span>{t('abgerufen', 'fetched')} {fmtDateTime(state.fetchedAt)}</span>
              {state.stale && <span className="ob-flag">{t('aus früherem Abruf', 'from an earlier fetch')}</span>}
              {state.matchesObject === null && <span className="ob-flag">{t('Zuordnung nicht über Kennung bestätigt', 'assignment not confirmed by identifier')}</span>}
            </span>
            {state.summary.url && <button type="button" className="ui-link" onClick={() => void openExternal(state.summary.url)}>{t('Artikel öffnen', 'Open article')}<Icon icon={ExternalLink} size="sm" /></button>}
          </div>
        ))}
    </Group>
  );
}

function Overview({ file }: { file: ObjectFileData }) {
  const t = useT();
  const tr = file.traceability;
  const total = tr.sourced + tr.manual + tr.ai + tr.unsourced;
  return (
    <>
      {file.partial.length > 0 && (
        <div className="ob-partial" role="alert"><Icon icon={TriangleAlert} size="sm" /><div><strong>{t('Teile der Akte konnten nicht geladen werden. Die übrigen Teile sind vollständig.', 'Parts of the file could not be loaded. The other parts are complete.')}</strong>{file.partial.map((p, i) => <p key={i}><span className="ui-mono">{p.section}</span>: {p.message}</p>)}</div></div>
      )}
      <Group title={t('Beschreibung', 'Description')}>
        {file.description ? <p className="ob-text ui-selectable">{file.description}</p> : <None>{t('Keine Beschreibung.', 'No description.')}</None>}
      </Group>
      <Group title={t('Stammdaten', 'Master data')}>
        <KeyValue items={[
          { label: t('Objekt-ID', 'Object id'), mono: true, value: file.id, copy: file.id },
          { label: t('Bezeichnung', 'Name'), value: file.name },
          { label: t('Kategorie', 'Category'), value: t.bi(file.typeLabel) },
          { label: t('Land', 'Country'), mono: true, value: file.country },
          { label: t('Koordinaten', 'Coordinates'), mono: true, value: file.lat != null && file.lon != null ? fmtCoord(file.lat, file.lon) : null },
          ...file.externalIds.map((x) => ({
            label: x.label, mono: true, copy: x.value,
            value: x.url ? <button type="button" className="ui-link" onClick={() => void openExternal(x.url as string)}>{x.value}<Icon icon={ExternalLink} size="sm" /></button> : x.value,
          })),
          { label: t('Herkunft', 'Origin'), value: originLabel(file.origin, t) },
          { label: t('Angelegt', 'Created'), mono: true, value: fmtDateTime(file.createdAt) },
          { label: t('Geändert', 'Changed'), mono: true, value: fmtDateTime(file.updatedAt) },
        ]} />
        {!file.externalIds.length && <p className="ob-warnline"><Icon icon={TriangleAlert} size="sm" />{t('Keine Registerkennung hinterlegt. Gleichnamige Objekte lassen sich dann nur über Typ, Land und Beschreibung unterscheiden.', 'No register identifier on record. Objects with the same name can then only be told apart by type, country and description.')}</p>}
      </Group>
      <Group title={t('Rückverfolgbarkeit der Angaben', 'Traceability of statements')}>
        {total === 0 ? <None>{t('Die Akte enthält noch keine Eigenschaften oder Beziehungen.', 'The file holds no properties or relationships yet.')}</None> : (
          <div className="ob-trace" data-trace>
            <span className="is-sourced"><b>{fmtNum(tr.sourced)}</b> {t('belegt', 'sourced')}</span>
            <span className="is-manual"><b>{fmtNum(tr.manual)}</b> {t('eigene Angaben ohne Beleg', 'own entries without evidence')}</span>
            <span className="is-ai"><b>{fmtNum(tr.ai)}</b> {t('KI-Vorschläge, ungeprüft', 'AI suggestions, unreviewed')}</span>
            <span className={cx('is-unsourced', tr.unsourced > 0 && 'is-on')}><b>{fmtNum(tr.unsourced)}</b> {t('Quelle fehlt', 'source missing')}</span>
          </div>
        )}
      </Group>
      <Aliases file={file} />
      <Group title={t('Zugehörige Organisationen', 'Related organisations')} count={file.organizations.length}>
        {!file.organizations.length ? <None>{t('Keine bestätigte Beziehung zu einer Organisation, einem Unternehmen oder einer Behörde.', 'No confirmed relationship to an organisation, company or authority.')}</None> : (
          <ul className="ob-list">{file.organizations.map((r) => <li key={r.id}><span className="ob-rel-type">{r.label ?? r.type}</span>{r.other && <ObjectLine object={r.other} onOpen={() => void openObject(r.other!.id)} />}</li>)}</ul>
        )}
      </Group>
      <Group title={t('In Fällen', 'In cases')} count={file.cases.length} actions={<Button size="sm" icon={FolderPlus} onClick={() => void objectsToCase([file])}>{t('Zum aktiven Fall', 'To active case')}</Button>}>
        {!file.cases.length ? <None>{t('In keinem Fall enthalten.', 'Not part of any case.')}</None> : (
          <ul className="ob-list">{file.cases.map((c) => <li key={c.id}><button type="button" className="ui-link" onClick={() => { openCase(c.id); openView('cases'); }}><span className="ui-mono">{c.caseNo}</span> {c.title}</button></li>)}</ul>
        )}
      </Group>
      <Background file={file} />
    </>
  );
}

/* ── Eigenschaften ────────────────────────────────────────────────────── */
function ValueRow({ v, t, actions }: { v: StatementValue; t: T; actions?: React.ReactNode }) {
  const validity = validityText(v.validFrom, v.validTo, t);
  return (
    <li className={cx('ob-value', `is-${v.basis}`, !v.current && 'is-past')} data-basis={v.basis}>
      <div className="ob-value-main">
        <span className="ob-value-text ui-selectable">{v.value}</span>
        <BasisMark basis={v.basis} />
        {!v.current && <Badge>{t('gilt nicht mehr', 'no longer valid')}</Badge>}
        {validity && <span className="ob-validity" title={t('Gültigkeit der Angabe, nicht Abruf- oder Erfassungszeit', 'Validity of the statement, not fetch or entry time')}>{validity}</span>}
        <span className="ui-spacer" />
        {actions}
      </div>
      <div className="ob-value-origin">
        {v.source && <SourceLine source={v.source} />}
        {v.evidence && <EvidenceList items={[v.evidence]} compact />}
        {!v.source && !v.evidence && <span className="ob-times"><span>{originLabel(v.origin, t)}</span><span>{t('erfasst', 'recorded')} {fmtDateTime(v.createdAt)}</span></span>}
      </div>
    </li>
  );
}

function PropertyGroup({ file, g }: { file: ObjectFileData; g: StatementGroup }) {
  const t = useT();
  const act = (v: StatementValue) => (
    <span className="ob-value-actions">
      {v.basis === 'ai' && (
        <Button size="sm" variant="ai" icon={Check} onClick={() => void adoptAi(file.id, g.key, v, t)}>{t('Prüfen und übernehmen', 'Review and adopt')}</Button>
      )}
      {v.current && v.basis !== 'ai' && <IconButton size="sm" icon={CircleSlash} label={t('Gültigkeit heute beenden (der Wert bleibt als Vergangenheit sichtbar)', 'End validity today (the value stays visible as past)')} onClick={() => run(t('Nicht gespeichert', 'Not saved'), endProperty(v.id, Date.now()))} />}
      {(v.basis === 'manual' || v.basis === 'ai') && <IconButton size="sm" icon={Trash2} danger label={v.basis === 'ai' ? t('Vorschlag verwerfen', 'Discard suggestion') : t('Eigene Angabe löschen', 'Delete own entry')} onClick={() => run(t('Nicht gelöscht', 'Not deleted'), removeProperty(v.id))} />}
    </span>
  );
  return (
    <div className={cx('ob-prop', g.contradiction && 'has-contradiction')} data-prop={g.key}>
      <div className="ob-prop-head">
        <strong>{t.bi(g.label)}</strong>
        {g.contradiction && <Badge tone="critical" icon={SplitIcon} title={t('Für diese Angabe gilt nur ein Wert zur selben Zeit, es liegen aber mehrere verschiedene geltende Werte vor. Beide bleiben mit ihrer Herkunft stehen.', 'Only one value can hold at a time for this statement, but several different current values exist. Both stay with their origin.')}>{t('Widerspruch', 'Contradiction')}</Badge>}
      </div>
      <ul className="ob-values">
        {g.values.map((v) => <ValueRow key={v.id} v={v} t={t} actions={act(v)} />)}
      </ul>
      {g.support.length > 1 && (
        <p className="ob-support">{g.support.map((s) => `„${s.value}“: ${s.independent ? t(`${s.independent} unabhängige Quelle(n)`, `${s.independent} independent source(s)`) : s.manual ? t('nur eigene Angabe', 'own entry only') : s.ai ? t('nur KI', 'AI only') : t('ohne Quelle', 'no source')}`).join(' · ')}</p>
      )}
    </div>
  );
}

async function adoptAi(entityId: string, key: string, v: StatementValue, t: T): Promise<void> {
  const ok = await confirmDialog({
    title: t('KI-Vorschlag als eigene Angabe übernehmen?', 'Adopt AI suggestion as your own entry?'),
    text: t(`„${v.value}“ stammt von der KI und hat keinen Beleg. Nach der Übernahme steht der Wert als eigene Angabe ohne Beleg in der Akte, nicht als belegte Aussage.`, `"${v.value}" comes from the AI and has no evidence. Once adopted, the value is listed as your own entry without evidence, not as a sourced statement.`),
    confirm: t('Geprüft, übernehmen', 'Reviewed, adopt'),
  });
  if (!ok) return;
  try {
    await addProperty(entityId, { key, value: v.value, validFrom: v.validFrom, validTo: v.validTo, origin: 'manual' });
    await removeProperty(v.id);
  } catch (e) { toastError(t('Nicht übernommen', 'Not adopted'), e); }
}

function AddProperty({ file }: { file: ObjectFileData }) {
  const t = useT();
  const [key, setKey] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const [value, setValue] = useState('');
  const options: Option[] = [...Object.entries(PROPERTY_LABELS).map(([k, label]) => ({ value: k, label: t.bi(label) })).sort((a, b) => a.label.localeCompare(b.label)), { value: '::custom', label: t('Anderer Schlüssel …', 'Other key …') }];
  const effective = key === '::custom' ? custom : key ?? '';
  const save = () => run(t('Nicht gespeichert', 'Not saved'), addProperty(file.id, { key: effective, value }).then(() => setValue('')));
  return (
    <div className="ob-add" data-add-property>
      <span className="ui-caps">{t('Eigene Angabe hinzufügen', 'Add own entry')}</span>
      <div className="ob-inline-form">
        <Select size="sm" label={t('Eigenschaft', 'Property')} placeholder={t('Eigenschaft wählen', 'Choose property')} options={options} value={key} onChange={setKey} />
        {key === '::custom' && <TextInput mono value={custom} onChange={setCustom} aria-label={t('Schlüssel', 'Key')} placeholder={t('schlüssel', 'key')} />}
        <TextInput value={value} onChange={setValue} aria-label={t('Wert', 'Value')} placeholder={t('Wert', 'Value')} onKeyDown={(e) => { if (e.key === 'Enter' && effective && value.trim()) save(); }} />
        <Button size="sm" icon={Plus} disabled={!effective.trim() || !value.trim()} onClick={save}>{t('Hinzufügen', 'Add')}</Button>
      </div>
      <p className="ob-none">{t('Eigene Angaben erscheinen als „Eigene Angabe, ohne Beleg“. Vorhandene Werte werden nie überschrieben.', 'Own entries appear as "Own entry, no evidence". Existing values are never overwritten.')}</p>
    </div>
  );
}

/* ── Beziehungen ──────────────────────────────────────────────────────── */
function RelationHead({ r, t }: { r: RelationView; t: T }) {
  const validity = validityText(r.validFrom, r.validTo, t);
  return (
    <div className="ob-rel-head">
      <Icon icon={r.direction === 'out' ? ArrowRight : ArrowLeft} size="sm" />
      <span className="ob-rel-type">{r.label ?? r.type}</span>
      {r.other ? <ObjectLine object={r.other} strong onOpen={() => void openObject(r.other!.id)} /> : <span className="ob-none">{t('(Objekt gelöscht)', '(object deleted)')}</span>}
      {!r.current && <Badge>{t('gilt nicht mehr', 'no longer valid')}</Badge>}
      {validity && <span className="ob-validity">{validity}</span>}
    </div>
  );
}

function ReviewDialog({ r, onClose }: { r: RelationView; onClose: () => void }) {
  const t = useT();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const decide = async (status: 'confirmed' | 'rejected') => {
    setBusy(true);
    try { await setRelationshipStatus(r.id, status); onClose(); } catch (e) { toastError(t('Nicht gespeichert', 'Not saved'), e); setBusy(false); }
  };
  return (
    <Dialog
      title={t('Vorschlag prüfen', 'Review suggestion')} size="md" icon={ScanSearch} onClose={onClose} dismissable={!busy}
      description={t('Ein Vorschlag wird erst nach Ihrer Prüfung zur bestätigten Beziehung. Verworfenes bleibt gespeichert und kommt nicht erneut als Vorschlag.', 'A suggestion only becomes a confirmed relationship after your review. Rejected ones stay stored and are not suggested again.')}
      footer={<>
        <Button variant="danger" disabled={busy} onClick={() => void decide('rejected')}>{t('Verwerfen', 'Reject')}</Button>
        <span className="ui-spacer" />
        <Button onClick={onClose} disabled={busy}>{t('Abbrechen', 'Cancel')}</Button>
        <Button variant="primary" loading={busy} disabled={!checked} tooltip={checked ? undefined : t('Erst die Prüfung bestätigen', 'Confirm the review first')} onClick={() => void decide('confirmed')}>{t('Als bestätigt übernehmen', 'Adopt as confirmed')}</Button>
      </>}
    >
      <div className="ob-review" data-review>
        <Assertion kind={r.origin === 'ai' ? 'proposed' : 'unconfirmed'} confidence={r.confidence}>
          <RelationHead r={r} t={t} />
          {r.rationale && <p className="ob-text ui-selectable"><span className="ui-caps">{t('Begründung', 'Rationale')}</span> {r.rationale}</p>}
          <span className="ob-times"><span>{t('Herkunft', 'Origin')}: {originLabel(r.origin, t)}</span><span>{t('erfasst', 'recorded')} {fmtDateTime(r.row.created_at)}</span></span>
        </Assertion>
        <EvidenceList items={r.evidence} independent={r.independent} />
        <Checkbox
          checked={checked} onChange={setChecked}
          label={r.evidence.length ? t('Ich habe die Fundstellen geprüft: Sie stützen diese Beziehung.', 'I have checked the passages: they support this relationship.') : t('Ich übernehme die Beziehung, obwohl keine Fundstelle hinterlegt ist. Sie wird als „bestätigt, ohne Fundstelle“ geführt.', 'I adopt the relationship although no passage is on record. It will be listed as "confirmed, no passage".')}
        />
      </div>
    </Dialog>
  );
}

function Relations({ file }: { file: ObjectFileData }) {
  const t = useT();
  const [review, setReview] = useState<RelationView | null>(null);
  const { confirmed, proposed, rejectedCount } = file.relationships;
  return (
    <>
      <Group title={t('Belegte Beziehungen', 'Confirmed relationships')} count={confirmed.length} actions={<Button size="sm" icon={Waypoints} onClick={() => objectsInGraph([file])}>{t('Im Graphen', 'In graph')}</Button>}>
        {!confirmed.length && <None>{t('Keine bestätigte Beziehung.', 'No confirmed relationship.')}</None>}
        <ul className="ob-rels">
          {confirmed.map((r) => (
            <li key={r.id} className={cx('ob-rel', r.unsupported && 'is-unsupported')} data-rel={r.id}>
              <RelationHead r={r} t={t} />
              {r.unsupported
                ? <p className="ob-noevidence"><Icon icon={Unlink} size="sm" />{t('Als bestätigt geführt, aber ohne Fundstelle: bestätigt sagt, wer entschieden hat, nicht, was es belegt.', 'Listed as confirmed, but without a passage: confirmed says who decided, not what backs it.')}</p>
                : <EvidenceList items={r.evidence} independent={r.independent} compact />}
              <span className="ob-times"><span>{t('Herkunft', 'Origin')}: {originLabel(r.origin, t)}</span></span>
            </li>
          ))}
        </ul>
      </Group>
      <Group title={t('Ungeprüfte Vorschläge', 'Unreviewed suggestions')} count={proposed.length}>
        {!proposed.length && <None>{t('Kein offener Vorschlag.', 'No open suggestion.')}</None>}
        <div className="ob-proposals">
          {proposed.map((r) => (
            <Assertion
              key={r.id} kind={r.origin === 'ai' ? 'proposed' : 'unconfirmed'} confidence={r.confidence}
              actions={<><Button size="sm" icon={ScanSearch} onClick={() => setReview(r)}>{t('Prüfen …', 'Review …')}</Button><Button size="sm" variant="ghost" onClick={() => run(t('Nicht gespeichert', 'Not saved'), setRelationshipStatus(r.id, 'rejected'))}>{t('Verwerfen', 'Reject')}</Button></>}
            >
              <RelationHead r={r} t={t} />
              {r.rationale && <p className="ob-text ui-selectable">{r.rationale}</p>}
              <span className="ob-times"><span>{t('Herkunft', 'Origin')}: {originLabel(r.origin, t)}</span><span>{r.evidence.length ? t(`${r.evidence.length} Fundstelle(n)`, `${r.evidence.length} passage(s)`) : t('ohne Fundstelle', 'no passage')}</span></span>
            </Assertion>
          ))}
        </div>
        {rejectedCount > 0 && <p className="ob-none">{t(`${rejectedCount} verworfene Vorschläge sind gespeichert und werden nicht erneut vorgeschlagen.`, `${rejectedCount} rejected suggestions are stored and will not be suggested again.`)}</p>}
      </Group>
      <Group title={t('Aussagen', 'Claims')} count={file.claims.length}>
        {!file.claims.length && <None>{t('Keine Aussage nennt dieses Objekt.', 'No claim names this object.')}</None>}
        <div className="ob-proposals">
          {file.claims.map((c) => (
            <Assertion key={c.id} kind={c.status === 'rejected' ? 'rejected' : c.status === 'disputed' ? 'disputed' : c.origin === 'ai' && c.status !== 'supported' ? 'proposed' : c.status === 'supported' && c.independent > 0 ? 'confirmed' : 'unconfirmed'} confidence={c.confidence}>
              <p className="ob-text ui-selectable">{c.role === 'subject' ? file.name : c.object?.name ?? '?'} <em>{c.predicate}</em> {c.value ?? (c.role === 'subject' ? c.object?.name : file.name) ?? ''}</p>
              <EvidenceList items={c.evidence} independent={c.independent} compact />
            </Assertion>
          ))}
        </div>
      </Group>
      {review && <ReviewDialog r={review} onClose={() => setReview(null)} />}
    </>
  );
}

/* ── Belege ───────────────────────────────────────────────────────────── */
function EvidenceTab({ file }: { file: ObjectFileData }) {
  const t = useT();
  return (
    <>
      <Group title={t('Quellen', 'Sources')} count={file.sources.length}>
        {!file.sources.length ? <None>{t('Keine Angabe dieser Akte stützt sich auf einen Quellendatensatz.', 'No statement in this file rests on a source record.')}</None> : <ul className="ob-list">{file.sources.map((s) => <li key={s.recordId}><SourceLine source={s} /></li>)}</ul>}
      </Group>
      <Group title={t('Fundstellen zum Objekt', 'Passages on the object')} count={file.evidence.length}>
        {file.evidence.length ? <EvidenceList items={file.evidence} /> : <None>{t('Keine Fundstelle belegt das Objekt selbst.', 'No passage backs the object itself.')}</None>}
      </Group>
      <Group title={t('Dokumente', 'Documents')} count={file.documents.length}>
        {!file.documents.length ? <None>{t('Kein Dokument nennt dieses Objekt als Fundstelle.', 'No document names this object as a passage.')}</None> : (
          <ul className="ob-list">{file.documents.map((d) => <li key={d.id}><span>{d.title || t('ohne Titel', 'untitled')}</span><span className="ob-times">{d.page != null && <span>{t('Seite', 'page')} {d.page}</span>}<span>{d.via === 'note' ? t('über eine Notiz', 'via a note') : t('über eine Fundstelle', 'via a passage')}</span>{d.missing && <span className="ob-flag">{t('Dokument gelöscht', 'document deleted')}</span>}</span></li>)}</ul>
        )}
      </Group>
      <Group title={t('Ereignisse', 'Events')} count={file.events.length}>
        {!file.events.length ? <None>{t('Kein Ereignis ist mit diesem Objekt verknüpft.', 'No event is linked to this object.')}</None> : (
          <ul className="ob-list">{file.events.map((e) => (
            <li key={e.id}><span>{e.title || e.id}</span><span className="ob-times">
              {e.eventTime != null ? <span>{t('Ereignis', 'event')} {fmtDateTime(e.eventTime)}</span> : e.publishedAt != null ? <span>{t('veröffentlicht', 'published')} {fmtDateTime(e.publishedAt)}</span> : e.firstSeenAt != null ? <span>{t('zuerst abgerufen', 'first fetched')} {fmtDateTime(e.firstSeenAt)}</span> : <span>{t('ohne Zeitangabe', 'no time given')}</span>}
              {e.sourceId && <span>{registry.sources.get(e.sourceId)?.name ?? e.sourceId}</span>}{e.missing && <span className="ob-flag">{t('Ereignis gelöscht', 'event deleted')}</span>}
            </span></li>
          ))}</ul>
        )}
      </Group>
      <Group title={t('Meldungen', 'News reports')} count={file.articles.length}>
        {!file.articles.length ? <None>{t('Keine Meldung dient als Fundstelle.', 'No news report serves as a passage.')}</None> : (
          <ul className="ob-list">{file.articles.map((a) => (
            <li key={a.id}>{a.url ? <button type="button" className="ui-link" onClick={() => void openExternal(a.url as string)}>{a.title}<Icon icon={ExternalLink} size="sm" /></button> : <span>{a.title}</span>}
              <span className="ob-times">{a.publisher && <span>{a.publisher}</span>}<span>{a.publishedAt != null ? `${t('veröffentlicht', 'published')} ${fmtDateTime(a.publishedAt)}` : t('ohne Veröffentlichungszeit', 'no publication time')}</span></span></li>
          ))}</ul>
        )}
      </Group>
    </>
  );
}

/* ── Notizen ──────────────────────────────────────────────────────────── */
const NOTE_LABEL: Record<NoteKind, { de: string; en: string }> = {
  note: { de: 'Notiz', en: 'Note' }, assessment: { de: 'Einschätzung', en: 'Assessment' }, hypothesis: { de: 'Hypothese', en: 'Hypothesis' }, question: { de: 'Offene Frage', en: 'Open question' },
};

function NotesTab({ file }: { file: ObjectFileData }) {
  const t = useT();
  const [kind, setKind] = useState<NoteKind>('note');
  const [body, setBody] = useState('');
  const save = () => run(t('Nicht gespeichert', 'Not saved'), addObjectNote(file.id, { kind, body }).then(() => setBody('')));
  const list = (title: string, rows: Row[], k: NoteKind, empty: string) => (
    <Group title={title} count={rows.length}>
      {!rows.length && <None>{empty}</None>}
      <ul className="ob-notes">
        {rows.map((n) => (
          <li key={n.id} className={cx('ob-note', `is-${k}`)}>
            {n.title && <strong>{n.title}</strong>}
            <p className="ob-text ui-selectable">{n.body}</p>
            <span className="ob-times">
              <span>{k === 'note' ? t('eigene Notiz', 'own note') : t(`${NOTE_LABEL[k].de}, kein Beleg`, `${NOTE_LABEL[k].en.toLowerCase()}, not evidence`)}</span>
              <span>{fmtDateTime(n.created_at)}</span>
              <button type="button" className="ui-link" onClick={() => run(t('Nicht gelöscht', 'Not deleted'), n.case_id ? removeNote(n.case_id, n.id) : removeObjectNote(file.id, n.id))}>{t('löschen', 'delete')}</button>
            </span>
          </li>
        ))}
      </ul>
    </Group>
  );
  return (
    <>
      <div className="ob-add" data-add-note>
        <span className="ui-caps">{t('Eintrag hinzufügen', 'Add entry')}</span>
        <div className="ob-inline-form">
          <Select size="sm" label={t('Art', 'Kind')} options={(Object.keys(NOTE_LABEL) as NoteKind[]).map((value) => ({ value, label: t.bi(NOTE_LABEL[value]) }))} value={kind} onChange={setKind} />
          <Button size="sm" icon={NotebookPen} disabled={!body.trim()} onClick={save}>{t('Speichern', 'Save')}</Button>
        </div>
        <TextArea rows={2} value={body} onChange={setBody} aria-label={t('Text des Eintrags', 'Text of the entry')} placeholder={t('Notiz, Einschätzung, Hypothese oder offene Frage …', 'Note, assessment, hypothesis or open question …')} />
      </div>
      {list(t('Offene Fragen', 'Open questions'), file.openQuestions, 'question', t('Keine offene Frage.', 'No open question.'))}
      {list(t('Notizen', 'Notes'), file.notes, 'note', t('Keine Notiz.', 'No note.'))}
      {list(t('Eigene Einschätzungen', 'Own assessments'), file.assessments, 'assessment', t('Keine Einschätzung. Einschätzungen stehen getrennt von belegten Aussagen.', 'No assessment. Assessments are kept apart from sourced statements.'))}
      {list(t('Hypothesen', 'Hypotheses'), file.hypotheses, 'hypothesis', t('Keine Hypothese.', 'No hypothesis.'))}
    </>
  );
}

/* ── KI ───────────────────────────────────────────────────────────────── */
function AiTab({ file }: { file: ObjectFileData }) {
  const t = useT();
  const payloadText = (p: unknown) => { try { return typeof p === 'string' ? p : JSON.stringify(p, null, 1).replace(/[{}"\[\]]/g, '').replace(/\n\s*\n/g, '\n').trim(); } catch { return String(p); } };
  return (
    <>
      <Group title={t('KI-Zusammenfassung', 'AI summary')} actions={<Button size="sm" variant="ai" icon={Bot} onClick={() => askAi(t(`Fasse zusammen, was über „${file.name}“ belegt ist, und nenne die Fundstellen.`, `Summarise what is sourced about "${file.name}" and name the passages.`), [{ kind: 'entity', id: file.id, label: file.name }])}>{t('KI fragen', 'Ask AI')}</Button>}>
        {file.aiSummary ? (
          <div className="ob-ai" data-ai-summary>
            <span className="ob-ai-tag"><Icon icon={Sparkles} size="sm" />{t('KI-Text, kein Beleg', 'AI text, not evidence')}</span>
            <p className="ob-text ui-selectable">{file.aiSummary.text}</p>
          </div>
        ) : <None>{t('Keine KI-Zusammenfassung vorhanden.', 'No AI summary available.')}</None>}
      </Group>
      <Group title={t('KI-Vorschläge zu diesem Objekt', 'AI suggestions on this object')} count={file.aiProposals.length}>
        {!file.aiProposals.length && <None>{t('Kein ungeprüfter KI-Vorschlag nennt dieses Objekt.', 'No unreviewed AI suggestion names this object.')}</None>}
        <div className="ob-proposals">
          {file.aiProposals.map((p) => (
            <Assertion key={p.id} kind="proposed">
              <span className="ob-rel-type">{p.kind}</span>
              <pre className="ob-payload ui-selectable">{payloadText(p.payload_json)}</pre>
              {p.quote && <blockquote className="ob-quote ui-selectable">{p.quote}</blockquote>}
              {p.rationale && <p className="ob-text ui-selectable"><span className="ui-caps">{t('Begründung', 'Rationale')}</span> {p.rationale}</p>}
              <span className="ob-times"><span>{t('vorgeschlagen', 'suggested')} {fmtDateTime(p.created_at)}</span>{p.page != null && <span>{t('Seite', 'page')} {p.page}</span>}<span>{t('Übernahme nur nach Prüfung in GOTHAM AI', 'adopted only after review in GOTHAM AI')}</span></span>
            </Assertion>
          ))}
        </div>
      </Group>
    </>
  );
}

/* ── Verlauf ──────────────────────────────────────────────────────────── */
const short = (v: unknown) => { const s = v == null ? '–' : typeof v === 'string' ? v : JSON.stringify(v); return s.length > 90 ? `${s.slice(0, 90)}…` : s; };

function HistoryTab({ file }: { file: ObjectFileData }) {
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const actor: Record<string, string> = { user: t('Nutzer', 'User'), ai: 'KI', system: 'System' };
  const action: Record<string, string> = { insert: t('angelegt', 'created'), update: t('geändert', 'changed'), delete: t('gelöscht', 'deleted'), merge: t('verschmolzen', 'merged'), unmerge: t('getrennt', 'unmerged') };
  const unmerge = async (mergeId: string) => { setBusy(mergeId); await doUnmerge(mergeId); setBusy(null); };
  return (
    <>
      <Group title={t('Verschmelzungen', 'Merges')} count={file.merges.length}>
        {!file.merges.length && <None>{t('Dieses Objekt wurde nie mit einem anderen verschmolzen.', 'This object was never merged with another.')}</None>}
        <ul className="ob-list" data-merges>
          {file.merges.map((m) => (
            <li key={m.mergeId} className="ob-merge">
              <div>
                <span><Icon icon={GitMerge} size="sm" /> {m.role === 'winner' ? t(`„${m.other.name ?? m.other.id}“ ging in diesem Objekt auf`, `"${m.other.name ?? m.other.id}" was merged into this object`) : t(`Dieses Objekt ging in „${m.other.name ?? m.other.id}“ auf`, `This object was merged into "${m.other.name ?? m.other.id}"`)}</span>
                <span className="ob-times"><span>{fmtDateTime(m.at)}</span>{m.undoneAt != null && <span>{t('getrennt am', 'undone on')} {fmtDateTime(m.undoneAt)}</span>}</span>
                {m.otherIds.length > 0 && <span className="ob-times"><span>{t('Nur am aufgegangenen Datensatz:', 'Only on the merged record:')}</span>{m.otherIds.map((x) => <span key={x.register}>{x.label} {x.value}</span>)}</span>}
              </div>
              {m.undoneAt == null && <Button size="sm" icon={SplitIcon} loading={busy === m.mergeId} onClick={() => void unmerge(m.mergeId)}>{t('Trennen', 'Unmerge')}</Button>}
            </li>
          ))}
        </ul>
      </Group>
      <Group title={t('Historische Änderungen', 'Change history')} count={file.history.length}>
        {!file.history.length && <None>{t('Noch keine Änderung protokolliert.', 'No change logged yet.')}</None>}
        <ul className="ob-history" data-history>
          {file.history.map((h) => (
            <li key={h.id} className={cx(h.undone && 'is-undone')}>
              <div className="ob-history-head"><span className="ui-mono">{fmtDateTime(h.at)}</span><span>{actor[h.actor] ?? h.actor}</span><span>{action[h.action] ?? h.action}</span><span className="ui-mono ui-faint">{h.table}</span>{h.undone && <Badge>{t('rückgängig gemacht', 'undone')}</Badge>}</div>
              {h.changes.slice(0, 8).map((c) => <div key={c.field} className="ob-change"><span className="ui-mono">{c.field}</span><span className="ob-before">{short(c.before)}</span><Icon icon={ArrowRight} size="sm" /><span className="ob-after">{short(c.after)}</span></div>)}
              {!h.changes.length && h.label && <div className="ob-change"><span>{h.label}</span></div>}
            </li>
          ))}
        </ul>
      </Group>
    </>
  );
}

/* ── Akte ─────────────────────────────────────────────────────────────── */
export function ObjectFile({ id, onClose }: { id: string; onClose?: () => void }) {
  const t = useT();
  const { status, file, error, reload } = useObjectFile(id);
  const [tab, setTab] = useState<FileTab>('overview');

  if (status === 'loading' && !file) return <LoadingState title={t('Objektakte wird geladen', 'Loading object file')} />;
  if (status === 'missing') return <EmptyState title={t('Objekt nicht gefunden', 'Object not found')} detail={t('Das Objekt gibt es nicht mehr. Es wurde gelöscht oder stammt aus einer anderen Datenbank.', 'The object no longer exists. It was deleted or comes from another database.')} />;
  if (!file) return <ErrorState title={t('Objektakte nicht lesbar', 'Object file not readable')} detail={error} onRetry={reload} />;

  const propCount = file.properties.reduce((n, g) => n + g.values.length, 0);
  const contradictions = file.properties.filter((g) => g.contradiction).length;
  const tabs: { id: FileTab; label: string; count?: number }[] = [
    { id: 'overview', label: t('Überblick', 'Overview') },
    { id: 'properties', label: t('Eigenschaften', 'Properties'), count: propCount },
    { id: 'relations', label: t('Beziehungen', 'Relations'), count: file.relationships.confirmed.length + file.relationships.proposed.length },
    { id: 'evidence', label: t('Belege', 'Evidence'), count: file.sources.length + file.evidence.length + file.documents.length + file.events.length + file.articles.length },
    { id: 'notes', label: t('Notizen', 'Notes'), count: file.notes.length + file.assessments.length + file.hypotheses.length + file.openQuestions.length },
    { id: 'ai', label: 'KI', count: file.aiProposals.length + (file.aiSummary ? 1 : 0) },
    { id: 'history', label: t('Verlauf', 'History'), count: file.history.length },
  ];
  const remove = async () => { if (await deleteObjectsAsk([file])) onClose?.(); };

  return (
    <div className="ob-file" data-object-file={file.id}>
      <header className="ob-file-head">
        <div className="ob-file-title">
          <h3 className="ui-selectable">{file.name}</h3>
          <span className="ob-ref-marks">{file.ref.distinction.map((d, i) => <span key={i}>{d}</span>)}</span>
          {contradictions > 0 && <Badge tone="critical" icon={SplitIcon}>{t(`${contradictions} Widerspruch`, `${contradictions} contradiction`)}</Badge>}
          {status === 'error' && <Badge tone="critical" title={error ?? undefined}>{t('Stand veraltet: Nachladen fehlgeschlagen', 'Stale: reload failed')}</Badge>}
        </div>
        {file.redirectedFrom && <p className="ob-warnline"><Icon icon={GitMerge} size="sm" />{t('Der angefragte Datensatz wurde verschmolzen. Gezeigt wird das Objekt, in dem er aufging.', 'The requested record was merged. Shown is the object it was merged into.')} <span className="ui-mono">{file.redirectedFrom.slice(0, 8)}</span></p>}
        <div className="ob-file-tools">
          <Button size="sm" icon={Pencil} onClick={() => showObjectDialog({ kind: 'edit', id: file.id })}>{t('Bearbeiten', 'Edit')}</Button>
          <Button size="sm" icon={FolderPlus} onClick={() => void objectsToCase([file])}>{t('Zum Fall', 'To case')}</Button>
          {file.lat != null && file.lon != null && <Button size="sm" icon={MapPin} onClick={() => objectsOnMap([file])}>{t('Karte', 'Map')}</Button>}
          <MenuButton
            size="sm" label={t('Mehr', 'More')} placement="bottom-end"
            items={() => [
              { label: t('Im Graphen öffnen', 'Open in graph'), icon: Waypoints, run: () => objectsInGraph([file]) },
              { label: t('GOTHAM AI dazu fragen', 'Ask GOTHAM AI about it'), icon: Bot, run: () => askAi(t(`Was ist über „${file.name}“ bekannt?`, `What is known about "${file.name}"?`), [{ kind: 'entity', id: file.id, label: file.name }]) },
              { separator: true },
              { label: t('Mögliche Dubletten suchen', 'Look for possible duplicates'), icon: Merge, run: () => findDuplicatesFor(file.id) },
              { label: t('Aus Wikidata ergänzen …', 'Add from Wikidata …'), icon: BookOpen, run: () => showObjectDialog({ kind: 'import', source: 'wikidata', intoEntityId: file.id, query: file.name }) },
              { label: t('Aus GLEIF ergänzen …', 'Add from GLEIF …'), icon: BookOpen, run: () => showObjectDialog({ kind: 'import', source: 'gleif', intoEntityId: file.id, query: file.name }) },
              { separator: true },
              { label: t('Objekt-ID kopieren', 'Copy object id'), icon: Copy, run: () => void copyText(file.id) },
              { label: t('Objekt löschen', 'Delete object'), icon: Trash2, danger: true, run: () => void remove() },
            ]}
          />
        </div>
      </header>
      <div className="ob-file-tabs"><Tabs variant="line" label={t('Teile der Objektakte', 'Parts of the object file')} items={tabs} value={tab} onChange={(next) => setTab(next as FileTab)} /></div>
      <div className="ob-file-body" role="tabpanel" data-tab={tab}>
        {tab === 'overview' && <Overview file={file} />}
        {tab === 'properties' && (
          <>
            {!file.properties.length && <None>{t('Noch keine strukturierte Eigenschaft. Importe aus Wikidata und GLEIF bringen sie mit Quellenangabe mit.', 'No structured property yet. Imports from Wikidata and GLEIF bring them with their source.')}</None>}
            {file.properties.map((g) => <PropertyGroup key={g.key} file={file} g={g} />)}
            <AddProperty file={file} />
          </>
        )}
        {tab === 'relations' && <Relations file={file} />}
        {tab === 'evidence' && <EvidenceTab file={file} />}
        {tab === 'notes' && <NotesTab file={file} />}
        {tab === 'ai' && <AiTab file={file} />}
        {tab === 'history' && <HistoryTab file={file} />}
      </div>
      <ObjectDialogs />
    </div>
  );
}

/** Öffnet den Object Explorer mit den Verdachtsfällen zu diesem Objekt. */
function findDuplicatesFor(id: string) {
  useObjectsUi.setState({ tab: 'duplicates', duplicatesFor: id });
  openView('objects');
}

/** Fenster `entity`: Props `{ id }` mit der Objekt-ID. */
export default function EntityWindow({ windowId, props }: { windowId: string; props: { id?: string } | null }) {
  const t = useT();
  const close = () => closeWindow(windowId);
  if (!props?.id) return <EmptyState title={t('Kein Objekt angegeben', 'No object given')} />;
  return <ObjectFile id={props.id} onClose={close} />;
}
