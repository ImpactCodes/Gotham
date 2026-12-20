/**
 * Dialoge des Object Explorer: Objekt anlegen und bearbeiten, vergleichen, verschmelzen, aus Wikidata oder GLEIF
 * importieren. Verschmolzen wird nie automatisch: Der Dialog zeigt vorher, was bleibt und was nicht, und verlangt bei
 * Widersprüchen eine ausdrückliche Bestätigung.
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { ArrowLeftRight, Check, Download, ExternalLink, GitCompareArrows, Merge, Search, Split as SplitIcon, TriangleAlert } from 'lucide-react';
import { addToCase, openExternal } from '@/core/actions';
import { fmtDate, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { toast, toastError, useSelection } from '@/core/store';
import {
  Badge, BlockedState, Button, Checkbox, cx, Dialog, EmptyState, ErrorState, Field, Icon, LoadingState, NumberInput, OfflineState, Segmented, Select, TextArea, TextInput, type Option,
} from '@/ui';
import {
  applyImport, compare, confirmMerge, createObject, expectedConflicts, isLei, isWikidataId, loadObject, mergeObjects, OBJECT_TYPES, ObjectInputError, objectTypeLabel, previewImport,
  propertyLabel, searchRegister, updateObject,
  type CandidateResult, type Comparison, type CompareRow, type ImportDraft, type ImportOutcome, type MergeConflict, type MergeOutcome, type ObjectFile, type ObjectRef, type RegisterSource,
} from './logic';
import { doUnmerge } from './actions';
import { ObjectLine, openObject, originLabel } from './parts';
import { clearSelection, showObjectDialog, useObjectsUi, type ObjectDialog } from './state';

const close = () => showObjectDialog(null);
type T = ReturnType<typeof useT>;

/* ── Objekt anlegen oder bearbeiten ───────────────────────────────────── */
interface Form { name: string; type: string; country: string; description: string; aliases: string; wikidata: string; lei: string; lat: number | null; lon: number | null }
const EMPTY: Form = { name: '', type: 'organization', country: '', description: '', aliases: '', wikidata: '', lei: '', lat: null, lon: null };

function ObjectFormDialog({ d }: { d: Extract<ObjectDialog, { kind: 'create' | 'edit' }> }) {
  const t = useT();
  const editId = d.kind === 'edit' ? d.id : null;
  const [form, setForm] = useState<Form | null>(editId ? null : { ...EMPTY, name: d.kind === 'create' ? d.name ?? '' : '' });
  const [others, setOthers] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  const [exists, setExists] = useState<{ register: string; existing: ObjectRef } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));

  useEffect(() => {
    if (!editId) return;
    let alive = true;
    loadObject(editId).then(
      (file) => {
        if (!alive) return;
        if (!file) return setLoadError(t('Das Objekt gibt es nicht mehr.', 'The object no longer exists.'));
        const id = (register: string) => file.externalIds.find((x) => x.register === register)?.value ?? '';
        setOthers(Object.fromEntries(file.externalIds.filter((x) => x.register !== 'wikidata' && x.register !== 'lei').map((x) => [x.register, x.value])));
        setForm({ name: file.name, type: file.type, country: file.country ?? '', description: file.description ?? '', aliases: file.aliases.join(', '), wikidata: id('wikidata'), lei: id('lei'), lat: file.lat, lon: file.lon });
      },
      (e) => { if (alive) setLoadError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId]);

  const submit = async () => {
    if (!form || busy) return;
    setBusy(true); setError(null); setExists(null);
    const externalIds: Record<string, string> = { ...others };
    if (form.wikidata.trim()) externalIds.wikidata = form.wikidata.trim();
    if (form.lei.trim()) externalIds.lei = form.lei.trim();
    const input = {
      type: form.type, name: form.name, country: form.country.trim() || null, description: form.description, lat: form.lat, lon: form.lon,
      aliases: form.aliases.split(',').map((a) => a.trim()).filter(Boolean), externalIds,
    };
    try {
      if (editId) {
        await updateObject(editId, input);
        toast('ok', t(`„${form.name.trim()}“ gespeichert`, `"${form.name.trim()}" saved`));
      } else {
        const r = await createObject(input);
        if (r.status === 'exists') { setExists(r); setBusy(false); return; }
        useObjectsUi.setState({ activeId: r.object.id });
        if (d.kind === 'create' && d.caseId) await addToCase({ kind: 'entity', id: r.object.id, label: r.object.name }, d.caseId);
        else toast('ok', t(`Objekt „${r.object.name}“ angelegt`, `Object "${r.object.name}" created`));
      }
      close();
    } catch (e) {
      if (e instanceof ObjectInputError) setError({ field: e.field, message: e.message });
      else toastError(editId ? t('Nicht gespeichert', 'Not saved') : t('Objekt nicht angelegt', 'Object not created'), e);
      setBusy(false);
    }
  };
  const err = (...fields: string[]) => (error && fields.includes(error.field) ? error.message : null);
  const types = useMemo<Option[]>(() => Object.entries(OBJECT_TYPES).map(([value, label]) => ({ value, label: t.bi(label) })), [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Dialog
      title={editId ? t('Objekt bearbeiten', 'Edit object') : t('Neues Objekt', 'New object')} size="md" onClose={close} dismissable={!busy}
      description={editId ? undefined : t('Eigene Eingaben gelten als „eigene Angabe“. Trägt das Objekt eine LEI oder Wikidata-ID, die es hier schon gibt, wird nichts angelegt.', 'Your own entries count as "own entry". If the object carries an LEI or Wikidata id that already exists here, nothing is created.')}
      footer={<><Button onClick={close} disabled={busy}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" loading={busy} disabled={!form || !form.name.trim()} onClick={() => void submit()}>{editId ? t('Speichern', 'Save') : t('Objekt anlegen', 'Create object')}</Button></>}
    >
      {loadError ? <ErrorState title={t('Objekt nicht lesbar', 'Object not readable')} detail={loadError} /> : !form ? <LoadingState /> : (
        <div className="ob-form" data-object-form>
          <Field label={t('Bezeichnung', 'Name')} required error={err('name')}>{(p) => <TextInput {...p} data-autofocus="" value={form.name} maxLength={500} onChange={(name) => set({ name })} />}</Field>
          <div className="ob-form-row">
            <Field label={t('Kategorie', 'Category')} required error={err('type')}>{(p) => <Select {...p} label={t('Kategorie', 'Category')} options={types} value={form.type} onChange={(type) => set({ type })} />}</Field>
            <Field label={t('Land (ISO, zwei Buchstaben)', 'Country (ISO, two letters)')} error={err('country')}>{(p) => <TextInput {...p} mono maxLength={2} value={form.country} placeholder="DE" onChange={(country) => set({ country: country.toUpperCase() })} />}</Field>
          </div>
          <Field label={t('Beschreibung', 'Description')}>{(p) => <TextArea {...p} rows={2} value={form.description} onChange={(description) => set({ description })} />}</Field>
          <Field label={t('Alternative Namen', 'Alternative names')} hint={t('durch Komma getrennt', 'separated by commas')}>{(p) => <TextInput {...p} value={form.aliases} onChange={(aliases) => set({ aliases })} />}</Field>
          <div className="ob-form-row">
            <Field label="Wikidata-ID" error={err('externalIds.wikidata')}>{(p) => <TextInput {...p} mono value={form.wikidata} placeholder="Q…" onChange={(wikidata) => set({ wikidata })} />}</Field>
            <Field label="LEI" error={err('externalIds.lei')}>{(p) => <TextInput {...p} mono maxLength={20} value={form.lei} placeholder={t('20 Zeichen', '20 characters')} onChange={(lei) => set({ lei: lei.toUpperCase() })} />}</Field>
          </div>
          <div className="ob-form-row">
            <Field label={t('Breite', 'Latitude')} error={err('lat')}>{(p) => <NumberInput {...p} value={form.lat} min={-90} max={90} step={0.01} unit="°" onChange={(lat) => set({ lat })} />}</Field>
            <Field label={t('Länge', 'Longitude')}>{(p) => <NumberInput {...p} value={form.lon} min={-180} max={180} step={0.01} unit="°" onChange={(lon) => set({ lon })} />}</Field>
          </div>
          {exists && (
            <div className="ob-notice is-warn" role="alert" data-exists>
              <Icon icon={TriangleAlert} size="sm" />
              <div>
                <strong>{t(`Es gibt schon ein Objekt mit dieser Kennung (${exists.register}). Es wurde nichts angelegt.`, `An object with this identifier (${exists.register}) already exists. Nothing was created.`)}</strong>
                <ObjectLine object={exists.existing} onOpen={() => { close(); void openObject(exists.existing.id); }} />
              </div>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

/* ── Vergleich ────────────────────────────────────────────────────────── */
const GROUP_TITLE: Record<CompareRow['group'], { de: string; en: string }> = {
  core: { de: 'Stammdaten', en: 'Master data' }, ids: { de: 'Kennungen', en: 'Identifiers' }, properties: { de: 'Eigenschaften (geltende Werte, ohne KI-Vorschläge)', en: 'Properties (current values, without AI suggestions)' }, counts: { de: 'Umfang der Akte', en: 'Size of the file' },
};

function compareValue(row: CompareRow, value: string, t: T): string {
  if (row.id === 'field:type') return t.bi(objectTypeLabel(value));
  if (row.id === 'field:origin') return originLabel(value, t);
  return value;
}

function StateMark({ row }: { row: CompareRow }) {
  const t = useT();
  if (row.rulesOutIdentity) return <Badge tone="critical" icon={SplitIcon} title={t('Das Register vergibt je Objekt genau eine Kennung. Verschiedene Werte heißen: verschiedene Objekte.', 'The register assigns exactly one identifier per object. Different values mean: different objects.')}>{t('schließt Identität aus', 'rules out identity')}</Badge>;
  if (row.group === 'counts') return null;
  if (row.state === 'same') return <Badge tone="accent">{t('gleich', 'same')}</Badge>;
  if (row.state === 'different') return <Badge tone="warn">{t('verschieden', 'different')}</Badge>;
  if (row.state === 'partial') return <Badge>{t('nicht bei allen angegeben', 'not given for all')}</Badge>;
  return null;
}

function CompareDialog({ ids }: { ids: string[] }) {
  const t = useT();
  const [state, setState] = useState<{ status: 'loading' | 'ok' | 'error'; data: Comparison | null; error: string | null }>({ status: 'loading', data: null, error: null });
  const [tick, setTick] = useState(0);
  const key = ids.join('|');
  useEffect(() => {
    let alive = true;
    setState({ status: 'loading', data: null, error: null });
    compare(key.split('|')).then(
      (data) => { if (alive) setState({ status: 'ok', data, error: null }); },
      (e) => { if (alive) setState({ status: 'error', data: null, error: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { alive = false; };
  }, [key, tick]);
  const c = state.data;
  const nameOf = (id: string) => c?.objects.find((o) => o.id === id)?.name ?? id.slice(0, 8);
  const groups = (['core', 'ids', 'properties', 'counts'] as const).map((g) => ({ g, rows: c?.rows.filter((r) => r.group === g) ?? [] })).filter((x) => x.rows.length);
  return (
    <Dialog
      title={t('Objekte vergleichen', 'Compare objects')} size="xl" icon={GitCompareArrows} onClose={close}
      footer={<>
        {c && c.objects.length === 2 && <Button icon={Merge} onClick={() => showObjectDialog({ kind: 'merge', winnerId: c.objects[0].id, loserId: c.objects[1].id })}>{t('Verschmelzen …', 'Merge …')}</Button>}
        <span className="ui-spacer" /><Button variant="primary" onClick={close}>{t('Schließen', 'Close')}</Button>
      </>}
    >
      {state.status === 'loading' && <LoadingState />}
      {state.status === 'error' && <ErrorState title={t('Vergleich fehlgeschlagen', 'Comparison failed')} detail={state.error} onRetry={() => setTick((n) => n + 1)} />}
      {c && (
        <div className="ob-compare" data-compare>
          {c.missing.length > 0 && <p className="ob-warnline"><Icon icon={TriangleAlert} size="sm" />{t(`${c.missing.length} der gewählten Objekte gibt es nicht mehr.`, `${c.missing.length} of the selected objects no longer exist.`)}</p>}
          <div className={cx('ob-notice', c.distinctForSure ? 'is-critical' : 'is-neutral')} role="status" data-distinct={c.distinctForSure}>
            <Icon icon={c.distinctForSure ? SplitIcon : GitCompareArrows} size="sm" />
            <div>{c.distinctForSure
              ? <strong>{t('Mindestens eine eindeutige Kennung unterscheidet sich: Das sind sicher verschiedene Objekte.', 'At least one unique identifier differs: these are certainly different objects.')}</strong>
              : <strong>{t('Kein Merkmal schließt aus, dass es dasselbe Objekt ist. Das beweist es nicht: Gleiche Namen allein sind kein Beleg.', 'No attribute rules out that this is the same object. That does not prove it: equal names alone are no evidence.')}</strong>}</div>
          </div>
          <div className="ob-compare-scroll">
            <table className="ob-compare-table">
              <thead>
                <tr>
                  <th>{t('Merkmal', 'Attribute')}</th>
                  {c.objects.map((o) => <th key={o.id}><ObjectLine object={o.ref} strong onOpen={() => { close(); void openObject(o.id); }} /></th>)}
                  <th>{t('Befund', 'Finding')}</th>
                </tr>
              </thead>
              {groups.map(({ g, rows }) => (
                <tbody key={g}>
                  <tr className="ob-compare-group"><th colSpan={c.objects.length + 2}>{t.bi(GROUP_TITLE[g])}</th></tr>
                  {rows.map((row) => (
                    <tr key={row.id} className={cx(`is-${row.state}`, row.rulesOutIdentity && 'is-ruled-out')} data-row={row.id} data-state={row.state}>
                      <th scope="row">{t.bi(row.label)}</th>
                      {row.values.map((v, i) => <td key={i} className="ui-selectable">{v.length ? v.map((x) => compareValue(row, x, t)).join(' · ') : <span className="ui-faint">{t('keine Angabe', 'not given')}</span>}</td>)}
                      <td><StateMark row={row} /></td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
          <div className="ob-shared">
            <div><span className="ui-caps">{t('Gemeinsame Nachbarn', 'Shared neighbours')} · {c.sharedNeighbors.length}</span>
              {c.sharedNeighbors.length ? c.sharedNeighbors.map((n) => <p key={n.object.id}><ObjectLine object={n.object} /> <span className="ui-faint">{n.linkedTo.map(nameOf).join(', ')}</span></p>) : <p className="ob-none">{t('keine', 'none')}</p>}</div>
            <div><span className="ui-caps">{t('Gemeinsame Dokumente', 'Shared documents')} · {c.sharedDocuments.length}</span>
              {c.sharedDocuments.length ? c.sharedDocuments.map((x) => <p key={x.id}>{x.title || x.id}</p>) : <p className="ob-none">{t('keine', 'none')}</p>}</div>
            <div><span className="ui-caps">{t('Gemeinsame Quellen', 'Shared sources')} · {c.sharedSources.length}</span>
              {c.sharedSources.length ? c.sharedSources.map((x) => <p key={x.sourceId}>{x.sourceName}</p>) : <p className="ob-none">{t('keine', 'none')}</p>}
              {c.sharedSources.length > 0 && <p className="ob-none">{t('Gemeinsame Herkunft ist keine unabhängige Bestätigung.', 'A shared origin is not an independent confirmation.')}</p>}</div>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/* ── Verschmelzen ─────────────────────────────────────────────────────── */
const pseudoRow = (f: ObjectFile) => ({ id: f.id, type: f.type, external_ids_json: Object.fromEntries(f.externalIds.map((x) => [x.register, x.value])) });
const conflictKey = (c: MergeConflict) => `${c.field}\u0000${c.winner}\u0000${c.loser}`;
const fold = (s: string) => s.trim().toLowerCase();

function MergeDialog({ d }: { d: Extract<ObjectDialog, { kind: 'merge' }> }) {
  const t = useT();
  const [pair, setPair] = useState({ winnerId: d.winnerId, loserId: d.loserId });
  const [files, setFiles] = useState<{ w: ObjectFile; l: ObjectFile } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<MergeConflict[]>([]);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Extract<MergeOutcome, { status: 'merged' }> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setFiles(null); setLoadError(null); setAccepted(false); setProblem(null);
    Promise.all([loadObject(pair.winnerId), loadObject(pair.loserId)]).then(
      ([w, l]) => {
        if (!alive) return;
        if (!w || !l) return setLoadError(t('Eines der Objekte gibt es nicht mehr.', 'One of the objects no longer exists.'));
        if (w.id === l.id) return setLoadError(t('Beide Kennungen gehören inzwischen zum selben Objekt. Es gibt nichts zu verschmelzen.', 'Both ids now belong to the same object. There is nothing to merge.'));
        setFiles({ w, l });
        setConflicts(expectedConflicts(pseudoRow(w), pseudoRow(l)));
      },
      (e) => { if (alive) setLoadError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pair.winnerId, pair.loserId]);

  const merge = async () => {
    if (!files || busy) return;
    setBusy(true); setProblem(null);
    try {
      let m = await mergeObjects(files.w.id, files.l.id);
      if (m.status === 'conflict') {
        const shown = new Set(conflicts.map(conflictKey));
        const fresh = m.decision.conflicts.some((c) => !shown.has(conflictKey(c)));
        // Erzwungen wird nur, was auf dem Bildschirm stand und bestätigt wurde
        if (fresh || !accepted) { setConflicts(m.decision.conflicts); setAccepted(false); setBusy(false); if (fresh) setProblem(t('Der Kern meldet Widersprüche, die hier noch nicht standen. Bitte erneut prüfen.', 'The core reports contradictions that were not shown yet. Please review again.')); return; }
        m = await confirmMerge(m.decision);
        if (m.status === 'conflict') { setConflicts(m.decision.conflicts); setAccepted(false); setBusy(false); setProblem(t('Seit der Prüfung ist ein Widerspruch dazugekommen. Bitte erneut prüfen.', 'A contradiction has been added since the review. Please review again.')); return; }
      }
      if (m.status === 'merged') { setResult(m); useObjectsUi.setState({ activeId: m.winnerId }); clearSelection(); }
      else setProblem(m.status === 'already_merged' ? t('Eines der Objekte ist bereits verschmolzen.', 'One of the objects is already merged.') : m.message);
    } catch (e) { toastError(t('Verschmelzen fehlgeschlagen', 'Merge failed'), e); }
    setBusy(false);
  };
  const undo = async () => { if (result && (await doUnmerge(result.mergeId))) close(); };

  if (result && files) {
    return (
      <Dialog title={t('Verschmolzen', 'Merged')} size="md" icon={Check} onClose={close}
        footer={<><Button icon={SplitIcon} onClick={() => void undo()}>{t('Wieder trennen', 'Unmerge again')}</Button><span className="ui-spacer" /><Button variant="primary" data-autofocus="" onClick={() => { close(); void openObject(result.winnerId); }}>{t('Akte öffnen', 'Open file')}</Button></>}>
        <div className="ob-merge-result" data-merge-result>
          <p>{t(`„${files.l.name}“ ist in „${files.w.name}“ aufgegangen. Der aufgegangene Datensatz bleibt gespeichert; „Trennen“ in der Akte unter „Verlauf“ stellt beide wieder her.`, `"${files.l.name}" was merged into "${files.w.name}". The merged record stays stored; "Unmerge" under "History" in the file restores both.`)}</p>
          {result.storedOnWinner.length > 0 && (
            <div><span className="ui-caps">{t('Zusätzlich am Objekt behalten', 'Kept additionally on the object')}</span>
              <ul>{result.storedOnWinner.map((k) => <li key={k.storedAs}><span className="ui-mono">{k.storedAs}</span>: {k.loser} <span className="ui-faint">({t('neben', 'next to')} {k.winner})</span></li>)}</ul></div>
          )}
          {result.leftOnLoser.length > 0 && (
            <div><span className="ui-caps">{t('Nicht übernommen (bleibt am aufgegangenen Datensatz)', 'Not adopted (stays on the merged record)')}</span>
              <ul>{result.leftOnLoser.map((k) => <li key={k.field}><span className="ui-mono">{k.field}</span>: {k.loser} <span className="ui-faint">({t('am Objekt gilt', 'on the object')} {k.winner})</span></li>)}</ul></div>
          )}
          {!result.storedOnWinner.length && !result.leftOnLoser.length && <p className="ob-none">{t('Es gab keine abweichenden Kennungen.', 'There were no differing identifiers.')}</p>}
        </div>
      </Dialog>
    );
  }

  const w = files?.w;
  const l = files?.l;
  const blocking = conflicts.some((c) => c.blocking);
  let kept: [string, string][] = [];
  let taken: string[] = [];
  let dropped: string[] = [];
  if (w && l) {
    const has = (name: string) => fold(w.name) === fold(name) || w.aliases.some((a) => fold(a) === fold(name));
    const newAliases = [l.name, ...l.aliases].filter((a, i, all) => !has(a) && all.findIndex((x) => fold(x) === fold(a)) === i);
    const between = [...l.relationships.confirmed, ...l.relationships.proposed].filter((r) => r.other?.id === w.id).length;
    const relCount = l.relationships.confirmed.length + l.relationships.proposed.length + l.relationships.rejectedCount - between;
    const propCount = l.properties.reduce((n, g) => n + g.values.length, 0);
    const newIds = l.externalIds.filter((x) => !w.externalIds.some((o) => o.register === x.register));
    kept = [
      [t('Bezeichnung', 'Name'), w.name], [t('Kategorie', 'Category'), t.bi(w.typeLabel)],
      [t('Land', 'Country'), w.country ?? (l.country ? `${l.country} (${t('vom aufgehenden Datensatz, weil hier leer', 'from the merged record, because empty here')})` : '–')],
      [t('Beschreibung', 'Description'), w.description ?? (l.description ? `${l.description} (${t('vom aufgehenden Datensatz, weil hier leer', 'from the merged record, because empty here')})` : '–')],
      ...w.externalIds.map((x): [string, string] => [x.label, x.value]),
    ];
    taken = [
      newAliases.length ? t(`Als alternative Namen: ${newAliases.join(', ')}`, `As alternative names: ${newAliases.join(', ')}`) : '',
      propCount ? t(`${propCount} Eigenschaften, jede mit ihrer Herkunft`, `${propCount} properties, each with its origin`) : '',
      relCount > 0 ? t(`${relCount} Beziehungen`, `${relCount} relationships`) : '',
      l.evidence.length ? t(`${l.evidence.length} Fundstellen`, `${l.evidence.length} passages`) : '',
      l.claims.length ? t(`${l.claims.length} Aussagen`, `${l.claims.length} claims`) : '',
      l.notes.length + l.assessments.length + l.hypotheses.length + l.openQuestions.length ? t(`${l.notes.length + l.assessments.length + l.hypotheses.length + l.openQuestions.length} Notizen und Einschätzungen`, `${l.notes.length + l.assessments.length + l.hypotheses.length + l.openQuestions.length} notes and assessments`) : '',
      l.cases.length ? t(`Zugehörigkeit zu ${l.cases.length} Fällen`, `Membership in ${l.cases.length} cases`) : '',
      ...newIds.map((x) => `${x.label} ${x.value}`),
    ].filter(Boolean);
    dropped = [
      t(`„${l.name}“ als eigenständiges Objekt: Es erscheint nicht mehr in Tabelle und Suche.`, `"${l.name}" as a separate object: it no longer appears in table and search.`),
      w.description && l.description && fold(w.description) !== fold(l.description) ? t(`Beschreibung des aufgehenden Datensatzes: „${l.description.slice(0, 120)}“`, `Description of the merged record: "${l.description.slice(0, 120)}"`) : '',
      w.country && l.country && w.country !== l.country ? t(`Land des aufgehenden Datensatzes: ${l.country}`, `Country of the merged record: ${l.country}`) : '',
      w.lat != null && l.lat != null && (w.lat !== l.lat || w.lon !== l.lon) ? t('Koordinaten des aufgehenden Datensatzes', 'Coordinates of the merged record') : '',
      between ? t(`${between} Beziehungen zwischen den beiden (sie würden auf sich selbst zeigen)`, `${between} relationships between the two (they would point to themselves)`) : '',
      ...conflicts.map((c) => (c.blocking
        ? t(`${c.label.de} ${c.field === 'type' ? t.bi(objectTypeLabel(c.loser)) : c.loser}: bleibt nur am aufgegangenen Datensatz, am Objekt gilt ${c.field === 'type' ? t.bi(objectTypeLabel(c.winner)) : c.winner}`, `${c.label.en} ${c.loser}: stays on the merged record only, on the object ${c.winner} applies`)
        : '')),
    ].filter(Boolean);
  }

  return (
    <Dialog
      title={t('Objekte verschmelzen', 'Merge objects')} size="lg" icon={Merge} onClose={close} dismissable={!busy}
      description={t('Nichts wird automatisch verschmolzen. Geprüft wird, was bleibt und was nicht; rückgängig über „Trennen“.', 'Nothing is merged automatically. Check what stays and what does not; undo with "Unmerge".')}
      footer={<>
        <Button onClick={close} disabled={busy}>{t('Abbrechen', 'Cancel')}</Button>
        <Button variant={conflicts.length ? 'danger' : 'primary'} icon={Merge} loading={busy} disabled={!files || (conflicts.length > 0 && !accepted)} tooltip={conflicts.length > 0 && !accepted ? t('Erst die Widersprüche bestätigen', 'Confirm the contradictions first') : undefined} onClick={() => void merge()}>
          {conflicts.length ? t('Trotz Widerspruch verschmelzen', 'Merge despite contradiction') : t('Verschmelzen', 'Merge')}
        </Button>
      </>}
    >
      {loadError ? <ErrorState title={t('Verschmelzen nicht möglich', 'Merge not possible')} detail={loadError} /> : !w || !l ? <LoadingState /> : (
        <div className="ob-merge-dialog" data-merge>
          <div className="ob-merge-pair">
            <div className="ob-merge-side is-winner"><span className="ui-caps">{t('Bleibt bestehen', 'Stays')}</span><ObjectLine object={w.ref} strong /></div>
            <Button icon={ArrowLeftRight} disabled={busy} onClick={() => setPair({ winnerId: pair.loserId, loserId: pair.winnerId })} tooltip={t('Richtung tauschen: das andere Objekt bleibt bestehen', 'Swap direction: the other object stays')}>{t('Tauschen', 'Swap')}</Button>
            <div className="ob-merge-side is-loser"><span className="ui-caps">{t('Geht darin auf', 'Is merged into it')}</span><ObjectLine object={l.ref} strong /></div>
          </div>
          {conflicts.length > 0 && (
            <div className="ob-notice is-critical" role="alert" data-conflicts={conflicts.length}>
              <Icon icon={TriangleAlert} size="sm" />
              <div>
                <strong>{blocking ? t('Die Datensätze widersprechen sich. Wahrscheinlich sind es zwei verschiedene Objekte.', 'The records contradict each other. These are probably two different objects.') : t('Die Datensätze nennen verschiedene Werte im selben Register.', 'The records give different values in the same register.')}</strong>
                <table className="ob-conflicts">
                  <thead><tr><th>{t('Merkmal', 'Attribute')}</th><th>{t('bleibt', 'stays')}</th><th>{t('geht auf', 'is merged')}</th><th>{t('Folge', 'Consequence')}</th></tr></thead>
                  <tbody>{conflicts.map((c) => (
                    <tr key={conflictKey(c)}>
                      <td>{t.bi(c.label)}</td>
                      <td className="ui-mono">{c.field === 'type' ? t.bi(objectTypeLabel(c.winner)) : c.winner}</td>
                      <td className="ui-mono">{c.field === 'type' ? t.bi(objectTypeLabel(c.loser)) : c.loser}</td>
                      <td>{c.blocking ? t('Der Wert des bleibenden Objekts gilt. Der andere bleibt nur am aufgegangenen Datensatz.', 'The value of the remaining object applies. The other stays on the merged record only.') : t('Beide Werte stehen danach am Objekt (zweiter als „(2)“).', 'Both values are on the object afterwards (the second as "(2)").')}</td>
                    </tr>
                  ))}</tbody>
                </table>
                <Checkbox checked={accepted} onChange={setAccepted} label={t('Ich habe die Widersprüche geprüft: Es ist dasselbe Objekt, und ich will trotzdem verschmelzen.', 'I have checked the contradictions: it is the same object, and I want to merge anyway.')} />
              </div>
            </div>
          )}
          {problem && <p className="ob-warnline" role="alert"><Icon icon={TriangleAlert} size="sm" />{problem}</p>}
          <div className="ob-merge-cols">
            <section data-kept><h4>{t('Bleibt, wie es ist', 'Stays as it is')}</h4><dl>{kept.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="ui-selectable">{v}</dd></div>)}</dl></section>
            <section data-taken><h4>{t('Kommt vom aufgehenden Datensatz dazu', 'Is added from the merged record')}</h4>{taken.length ? <ul>{taken.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="ob-none">{t('Der aufgehende Datensatz bringt nichts Zusätzliches mit.', 'The merged record brings nothing additional.')}</p>}</section>
            <section data-dropped><h4>{t('Entfällt oder gilt nicht mehr', 'Is dropped or no longer applies')}</h4><ul>{dropped.map((x) => <li key={x}>{x}</li>)}</ul></section>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/* ── Import aus Wikidata und GLEIF ────────────────────────────────────── */
const SOURCE_NAME: Record<RegisterSource, string> = { wikidata: 'Wikidata', gleif: 'GLEIF' };

function FailState({ kind, message, onRetry }: { kind: string; message: string; onRetry?: () => void }) {
  const t = useT();
  const detail = `${message} (${kind})`;
  if (kind === 'blocked') return <BlockedState compact title={t('Der Anbieter sperrt den Zugriff', 'The provider blocks access')} detail={detail} onRetry={onRetry} />;
  if (kind === 'offline' || kind === 'timeout') return <OfflineState compact title={t('Anbieter nicht erreichbar', 'Provider not reachable')} detail={detail} onRetry={onRetry} />;
  return <ErrorState compact title={t('Abruf fehlgeschlagen', 'Request failed')} detail={<>{detail} {t('Das heißt nicht, dass es den Eintrag nicht gibt.', 'This does not mean the entry does not exist.')}</>} onRetry={onRetry} />;
}

type PreviewState = { status: 'loading' } | { status: 'ok'; draft: ImportDraft; existing: ObjectRef | null } | Extract<ImportOutcome, { status: 'not_found' | 'invalid_id' | 'error' }>;

function DraftView({ draft, existing, into, type, onType }: { draft: ImportDraft; existing: ObjectRef | null; into: ObjectFile | null; type: string; onType: (v: string) => void }) {
  const t = useT();
  const types = Object.entries(OBJECT_TYPES).map(([value, label]) => ({ value, label: t.bi(label) }));
  const target = into ? into.ref : existing;
  return (
    <div className="ob-draft" data-draft={draft.nativeId}>
      <div className="ob-draft-source">
        <strong>{SOURCE_NAME[draft.source]} <span className="ui-mono">{draft.nativeId}</span></strong>
        <button type="button" className="ui-link" onClick={() => void openExternal(draft.url)}>{t('Datensatz beim Anbieter', 'Record at the provider')}<Icon icon={ExternalLink} size="sm" /></button>
        <span className="ob-times">
          <span>{t('Fassung', 'Version')} {draft.version}</span>
          {draft.publishedAt != null && <span>{t('Stand beim Anbieter', 'State at the provider')} {fmtDate(draft.publishedAt)}</span>}
          <span>{t('abgerufen', 'fetched')} {fmtDateTime(draft.fetchedAt)}</span>
          {draft.stale && <span className="ob-flag">{t('Abruf schlug fehl: letzte gespeicherte Antwort', 'request failed: last stored answer')}</span>}
        </span>
      </div>
      <div className={cx('ob-notice', target ? 'is-warn' : 'is-neutral')}>
        <div>{target
          ? <><strong>{into ? t('Wird in dieses Objekt übernommen:', 'Will be added to this object:') : t('Diese Kennung gibt es hier schon. Das vorhandene Objekt wird ergänzt:', 'This identifier already exists here. The existing object is extended:')}</strong> <ObjectLine object={target} /><p>{t('Vorhandene Werte werden nie überschrieben. Abweichungen stehen danach nebeneinander, jede mit ihrer Herkunft.', 'Existing values are never overwritten. Differences are listed side by side afterwards, each with its origin.')}</p></>
          : <><strong>{t('Es entsteht ein neues Objekt.', 'A new object is created.')}</strong> <span>{draft.name}</span></>}</div>
      </div>
      {!target && (
        <Field label={t('Kategorie', 'Category')} hint={`${t('Vorschlag aus dem Datensatz', 'Suggestion from the record')}: ${t.bi(objectTypeLabel(draft.suggestedType))}. ${t.bi(draft.typeBasis)}`}>
          {(p) => <Select {...p} label={t('Kategorie', 'Category')} options={types} value={type} onChange={onType} />}
        </Field>
      )}
      <table className="ob-draft-table">
        <thead><tr><th>{t('Angabe', 'Statement')}</th><th>{t('Wert laut Quelle', 'Value according to source')}</th><th>{t('Gültigkeit', 'Validity')}</th></tr></thead>
        <tbody>
          {draft.aliases.length > 0 && <tr><td>{t('Alternative Namen', 'Alternative names')}</td><td colSpan={2}>{draft.aliases.join(' · ')}</td></tr>}
          {draft.description && <tr><td>{t('Beschreibung', 'Description')}</td><td colSpan={2}>{draft.description}</td></tr>}
          {Object.entries(draft.externalIds).map(([k, v]) => <tr key={`id:${k}`}><td>{t('Kennung', 'Identifier')} {k}</td><td className="ui-mono" colSpan={2}>{v}</td></tr>)}
          {draft.statements.map((s, i) => (
            <tr key={i}><td>{t.bi(propertyLabel(s.key))}</td><td className="ui-selectable">{s.value}</td><td className="ui-mono">{s.validFrom != null || s.validTo != null ? `${s.validFrom != null ? fmtDate(s.validFrom) : '…'} – ${s.validTo != null ? fmtDate(s.validTo) : '…'}` : ''}</td></tr>
          ))}
        </tbody>
      </table>
      {draft.links.length > 0 && <p className="ob-none">{t(`${draft.links.length} Beziehungen nennt der Datensatz. Angelegt werden nur Beziehungen zu Objekten, die es hier schon gibt; es entstehen keine Objekte nebenbei.`, `The record names ${draft.links.length} relationships. Only relationships to objects that already exist here are created; no objects are created on the side.`)}</p>}
      {draft.notes.map((n, i) => <p key={i} className="ob-warnline"><Icon icon={TriangleAlert} size="sm" />{t.bi(n)}</p>)}
    </div>
  );
}

function ImportDialog({ d }: { d: Extract<ObjectDialog, { kind: 'import' }> }) {
  const t = useT();
  const activeCase = useSelection((s) => s.activeCaseId);
  const [source, setSource] = useState<RegisterSource>(d.source ?? 'wikidata');
  const [text, setText] = useState(d.query ?? '');
  const [found, setFound] = useState<CandidateResult | 'idle' | 'loading'>('idle');
  const [preview, setPreview] = useState<{ id: string; state: PreviewState } | null>(null);
  const [into, setInto] = useState<ObjectFile | null>(null);
  const [type, setType] = useState('organization');
  const [toCase, setToCase] = useState(!!d.caseId);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const caseId = d.caseId ?? activeCase ?? undefined;

  useEffect(() => { if (d.intoEntityId) void loadObject(d.intoEntityId).then(setInto, () => setInto(null)); }, [d.intoEntityId]);

  const isId = (v: string) => (source === 'gleif' ? isLei(v.trim().toUpperCase()) : isWikidataId(v.trim().toUpperCase()));
  const show = async (id: string) => {
    setPreview({ id, state: { status: 'loading' } }); setOutcome(null);
    try {
      const r = await previewImport(source, id);
      setPreview({ id, state: r });
      if (r.status === 'ok') setType(r.draft.suggestedType);
    } catch (e) { setPreview({ id, state: { status: 'error', source, kind: 'http', message: e instanceof Error ? e.message : String(e) } }); }
  };
  const search = async () => {
    const q = text.trim();
    if (!q) return;
    setPreview(null); setOutcome(null);
    if (isId(q)) { setFound('idle'); return show(q); }
    setFound('loading');
    try { setFound(await searchRegister(source, q, { limit: 20 })); } catch (e) { setFound({ status: 'error', kind: 'http', message: e instanceof Error ? e.message : String(e) }); }
  };
  const run = async () => {
    if (preview?.state.status !== 'ok' || busy) return;
    setBusy(true);
    try {
      const existing = preview.state.existing;
      setOutcome(await applyImport(preview.state.draft, { intoEntityId: d.intoEntityId, type: !d.intoEntityId && !existing ? type : undefined, caseId: toCase ? caseId : undefined }));
    } catch (e) { toastError(t('Import fehlgeschlagen', 'Import failed'), e); }
    setBusy(false);
  };
  const done = outcome && (outcome.status === 'imported' || outcome.status === 'updated' || outcome.status === 'unchanged') ? outcome : null;

  let body: React.ReactNode;
  if (done) {
    const a = done.added;
    body = (
      <div className="ob-import-result" data-import-result={done.status}>
        <div className="ob-notice is-ok"><Icon icon={Check} size="sm" /><div>
          <strong>{done.status === 'imported' ? t('Neues Objekt angelegt', 'New object created') : done.status === 'updated' ? t('Vorhandenes Objekt ergänzt', 'Existing object extended') : t('Nichts Neues: Der Datensatz war in dieser Fassung schon übernommen', 'Nothing new: this version of the record had already been imported')}</strong>
          <ObjectLine object={done.object} />
        </div></div>
        <p>{t(`${a.properties} Angaben übernommen, ${a.ended} beendet, ${a.aliases} alternative Namen, ${a.relationships} Beziehungen${a.externalIds.length ? `, Kennungen: ${a.externalIds.join(', ')}` : ''}. Jede Angabe verweist auf den Quellendatensatz ${SOURCE_NAME[done.source]} ${done.nativeId}.`, `${a.properties} statements adopted, ${a.ended} ended, ${a.aliases} alternative names, ${a.relationships} relationships${a.externalIds.length ? `, identifiers: ${a.externalIds.join(', ')}` : ''}. Every statement refers to the source record ${SOURCE_NAME[done.source]} ${done.nativeId}.`)}</p>
        <p className="ob-times"><span>{done.publishedAt != null ? `${t('Stand beim Anbieter', 'State at the provider')} ${fmtDate(done.publishedAt)}` : t('Stand beim Anbieter unbekannt', 'state at the provider unknown')}</span><span>{t('abgerufen', 'fetched')} {fmtDateTime(done.fetchedAt)}</span>{done.stale && <span className="ob-flag">{t('aus früherem Abruf', 'from an earlier fetch')}</span>}<span>{t('ein Schritt für Strg+Z', 'one step for Ctrl+Z')}</span></p>
        {done.conflicts.length > 0 && (
          <div className="ob-notice is-warn"><Icon icon={TriangleAlert} size="sm" /><div>
            <strong>{t('Abweichungen zu vorhandenen Angaben: Beide Werte stehen jetzt mit ihrer Herkunft in der Akte.', 'Differences to existing statements: both values are now in the file with their origin.')}</strong>
            <ul>{done.conflicts.map((c, i) => <li key={i}><span className="ui-mono">{c.field}</span>: {t('vorhanden', 'existing')} „{c.existing}“ · {t('laut Quelle', 'per source')} „{c.imported}“</li>)}</ul>
          </div></div>
        )}
        {done.notes.map((n, i) => <p key={i} className="ob-none">{t.bi(n)}</p>)}
      </div>
    );
  } else if (outcome?.status === 'conflict') {
    body = (
      <div className="ob-notice is-critical" role="alert" data-import-result="conflict"><Icon icon={TriangleAlert} size="sm" /><div>
        <strong>{t.bi(outcome.message)}</strong> <ObjectLine object={outcome.object} />
        <ul>{outcome.conflicts.map((c, i) => <li key={i}><span className="ui-mono">{c.field}</span>: {t('vorhanden', 'existing')} „{c.existing}“ · {t('laut Quelle', 'per source')} „{c.imported}“</li>)}</ul>
        <p>{t('Es wurde nichts geschrieben.', 'Nothing was written.')}</p>
      </div></div>
    );
  } else if (preview) {
    const s = preview.state;
    body = s.status === 'loading' ? <LoadingState title={t('Datensatz wird abgerufen', 'Fetching record')} />
      : s.status === 'ok' ? <DraftView draft={s.draft} existing={s.existing} into={into} type={type} onType={setType} />
      : s.status === 'not_found' ? <EmptyState title={t('Im Register nicht gefunden', 'Not found in the register')} detail={t(`${SOURCE_NAME[source]} kennt keinen Eintrag ${s.id}. Der Abruf selbst hat funktioniert.`, `${SOURCE_NAME[source]} has no entry ${s.id}. The request itself worked.`)} />
      : s.status === 'invalid_id' ? <ErrorState title={t('Ungültige Kennung', 'Invalid identifier')} detail={t.bi(s.message)} />
      : <FailState kind={s.kind} message={s.message} onRetry={() => void show(preview.id)} />;
  } else if (found === 'idle') {
    body = <EmptyState icon={Search} title={t('Register durchsuchen', 'Search the register')} detail={t('Name oder Kennung eingeben (Wikidata: Q…, GLEIF: 20-stellige LEI). Nichts wird geschrieben, bevor die Vorschau bestätigt ist.', 'Enter a name or identifier (Wikidata: Q…, GLEIF: 20-character LEI). Nothing is written before the preview is confirmed.')} />;
  } else if (found === 'loading') body = <LoadingState title={t('Register wird abgefragt', 'Querying the register')} />;
  else if (found.status === 'error') body = <FailState kind={found.kind} message={found.message} onRetry={() => void search()} />;
  else if (!found.candidates.length) body = <EmptyState title={t('Kein Eintrag im Register', 'No entry in the register')} detail={t('Die Abfrage lief fehlerfrei, das Register nennt nichts zu diesem Namen.', 'The query ran without error, the register lists nothing for this name.')} />;
  else {
    body = (
      <div className="ob-candidates" data-candidates>
        <p className="ob-none">{t('Gleichnamige Einträge sind verschiedene Einträge, bis eine Kennung sie gleichsetzt.', 'Entries with the same name are different entries until an identifier equates them.')}{found.total != null && found.total > found.candidates.length ? ` ${t(`Gezeigt: ${found.candidates.length} von ${fmtNum(found.total)}.`, `Shown: ${found.candidates.length} of ${fmtNum(found.total)}.`)}` : ''}{found.stale ? ` ${t('Aus einem früheren Abruf.', 'From an earlier request.')}` : ''}</p>
        {found.candidates.map((c) => (
          <div key={c.id} className="ob-candidate">
            <div>
              <strong>{c.name}</strong>
              <span className="ob-ref-marks">{c.distinction.map((x, i) => <span key={i}>{x}</span>)}</span>
              {c.existing && <span className="ob-times"><span className="ob-flag">{t('hier schon vorhanden:', 'already exists here:')}</span><span>{c.existing.name}</span></span>}
            </div>
            <Button size="sm" onClick={() => void show(c.id)}>{t('Vorschau', 'Preview')}</Button>
          </div>
        ))}
      </div>
    );
  }

  const ready = preview?.state.status === 'ok' && !outcome;
  return (
    <Dialog
      title={into ? t(`Aus einem Register ergänzen: ${into.name}`, `Add from a register: ${into.name}`) : t('Aus Register importieren', 'Import from a register')} size="lg" icon={Download} onClose={close} dismissable={!busy}
      footer={<>
        {(preview || outcome) && <Button disabled={busy} onClick={() => { setPreview(null); setOutcome(null); }}>{t('Zurück zur Suche', 'Back to search')}</Button>}
        {ready && caseId && <Checkbox checked={toCase} onChange={setToCase} label={t('zusätzlich in den aktiven Fall legen', 'also put into the active case')} />}
        <span className="ui-spacer" />
        {done ? <Button variant="primary" data-autofocus="" onClick={() => { useObjectsUi.setState({ activeId: done.entityId }); close(); void openObject(done.entityId); }}>{t('Akte öffnen', 'Open file')}</Button>
          : <><Button onClick={close} disabled={busy}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" icon={Download} loading={busy} disabled={!ready} onClick={() => void run()}>{t('Importieren', 'Import')}</Button></>}
      </>}
    >
      <div className="ob-import" data-import>
        <div className="ob-import-bar">
          <Segmented<RegisterSource> label={t('Register', 'Register')} value={source} onChange={(v) => { setSource(v); setFound('idle'); setPreview(null); setOutcome(null); }} options={[{ value: 'wikidata', label: 'Wikidata' }, { value: 'gleif', label: 'GLEIF (LEI)' }]} />
          <TextInput data-autofocus="" value={text} onChange={setText} aria-label={t('Name oder Kennung', 'Name or identifier')} placeholder={source === 'gleif' ? t('Firmenname oder LEI', 'Company name or LEI') : t('Name oder Q-Kennung', 'Name or Q id')} onKeyDown={(e) => { if (e.key === 'Enter') void search(); }} />
          <Button icon={Search} loading={found === 'loading'} disabled={!text.trim()} onClick={() => void search()}>{t('Suchen', 'Search')}</Button>
        </div>
        <div className="ob-import-body">{body}</div>
      </div>
    </Dialog>
  );
}

/** Zeigt den verlangten Dialog. Mehrfach eingehängt (Ansicht und Aktenfenster) zeichnet nur der erste Gastgeber. */
export function ObjectDialogs() {
  const id = useId();
  const d = useObjectsUi((s) => s.dialog);
  const first = useObjectsUi((s) => s.hosts[0] === id);
  useEffect(() => {
    useObjectsUi.setState((s) => ({ hosts: [...s.hosts, id] }));
    return () => useObjectsUi.setState((s) => ({ hosts: s.hosts.filter((h) => h !== id) }));
  }, [id]);
  if (!d || !first) return null;
  switch (d.kind) {
    case 'create': return <ObjectFormDialog d={d} />;
    case 'edit': return <ObjectFormDialog key={d.id} d={d} />;
    case 'compare': return <CompareDialog ids={d.ids} />;
    case 'merge': return <MergeDialog key={`${d.winnerId}:${d.loserId}`} d={d} />;
    case 'import': return <ImportDialog key={`${d.source}:${d.intoEntityId}`} d={d} />;
  }
}
