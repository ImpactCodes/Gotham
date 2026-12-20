/** Dialoge der Fallverwaltung: Fall anlegen und bearbeiten, wiederherstellen, Notiz, Verweis, Objekt verknüpfen. */
import { useEffect, useRef, useState } from 'react';
import { FolderPlus, Plus, Upload } from 'lucide-react';
import { useT } from '@/core/i18n';
import { openView, toast, toastError } from '@/core/store';
import { Button, Dialog, EmptyState, ErrorState, Field, LoadingState, SearchField, Segmented, Select, TextArea, TextInput, type Option } from '@/ui';
import { queryObjects, type ObjectTableRow } from '@/modules/objects/logic';
import { ObjectLine } from '@/modules/objects/parts';
import {
  addItem, addNote, CASE_PRIORITY, CASE_STATUS, CaseInputError, createCase, HYPOTHESIS_STATUS, loadCase, NOTE_KINDS, openCase, restoreCase, updateCase, updateNote,
  type CasePriority, type CaseStatus,
} from './logic';
import { showDialog, useCasesUi, type CaseDialog, type NoteKind } from './state';

const close = () => showDialog(null);
const toDay = (t: number | null | undefined) => {
  if (t == null) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const fromDay = (s: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null;
};

/* ── Fall anlegen oder bearbeiten ─────────────────────────────────────── */
interface CaseForm { title: string; question: string; description: string; priority: CasePriority; status: CaseStatus; tags: string; from: string; to: string }
const EMPTY_FORM: CaseForm = { title: '', question: '', description: '', priority: 'normal', status: 'open', tags: '', from: '', to: '' };

function CaseFormDialog({ id }: { id?: string }) {
  const t = useT();
  const [form, setForm] = useState<CaseForm | null>(id ? null : EMPTY_FORM);
  const [caseNo, setCaseNo] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<CaseForm>) => setForm((f) => (f ? { ...f, ...patch } : f));

  useEffect(() => {
    if (!id) return;
    let alive = true;
    loadCase(id).then(
      (file) => {
        if (!alive) return;
        if (!file) return setLoadError(t('Den Fall gibt es nicht mehr.', 'The case no longer exists.'));
        const c = file.summary;
        setCaseNo(c.caseNo);
        setForm({ title: c.title, question: c.question ?? '', description: c.description ?? '', priority: c.priority as CasePriority, status: c.status as CaseStatus, tags: c.tags.join(', '), from: toDay(c.periodFrom), to: toDay(c.periodTo) });
      },
      (e) => { if (alive) setLoadError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const submit = async () => {
    if (!form || busy) return;
    setBusy(true);
    setError(null);
    const tags = form.tags.split(',').map((x) => x.trim()).filter(Boolean);
    const input = { title: form.title, question: form.question, description: form.description, priority: form.priority, tags, periodFrom: fromDay(form.from), periodTo: fromDay(form.to) };
    try {
      if (id) {
        await updateCase(id, { ...input, status: form.status });
        toast('ok', t(`${caseNo} gespeichert`, `${caseNo} saved`));
      } else {
        const row = await createCase(input);
        openCase(row.id);
        toast('ok', t(`Fall ${row.case_no} angelegt und geöffnet`, `Case ${row.case_no} created and opened`));
      }
      close();
    } catch (e) {
      if (e instanceof CaseInputError) setError({ field: e.field, message: e.message });
      else toastError(id ? t('Nicht gespeichert', 'Not saved') : t('Fall nicht angelegt', 'Case not created'), e);
      setBusy(false);
    }
  };
  const err = (field: string) => (error?.field === field ? error.message : null);
  const priorities: Option<CasePriority>[] = (Object.keys(CASE_PRIORITY) as CasePriority[]).map((value) => ({ value, label: t.bi(CASE_PRIORITY[value]) }));
  const statuses: Option<CaseStatus>[] = (Object.keys(CASE_STATUS) as CaseStatus[]).map((value) => ({ value, label: t.bi(CASE_STATUS[value]) }));

  return (
    <Dialog
      title={id ? t(`Fall ${caseNo} bearbeiten`, `Edit case ${caseNo}`) : t('Neuer Fall', 'New case')} size="md" icon={FolderPlus} onClose={close} dismissable={!busy}
      description={id ? undefined : t('Die Fallnummer vergibt der Kern (GTH-JJJJ-NNNN). Der neue Fall wird geöffnet und ist dann der aktive Fall, in den „Zum Fall hinzufügen“ ablegt.', 'The core assigns the case number (GTH-YYYY-NNNN). The new case is opened and becomes the active case that "Add to case" stores into.')}
      footer={<><Button onClick={close} disabled={busy}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" loading={busy} disabled={!form || !form.title.trim()} onClick={() => void submit()}>{id ? t('Speichern', 'Save') : t('Fall anlegen', 'Create case')}</Button></>}
    >
      {loadError ? <ErrorState title={t('Fall nicht lesbar', 'Case not readable')} detail={loadError} /> : !form ? <LoadingState /> : (
        <div className="cs-form" data-case-form>
          <Field label={t('Titel', 'Title')} required error={err('title')}>{(p) => <TextInput {...p} data-autofocus="" value={form.title} maxLength={300} onChange={(title) => set({ title })} onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />}</Field>
          <Field label={t('Recherchefrage', 'Research question')} hint={t('Was soll dieser Fall klären?', 'What is this case meant to find out?')}>{(p) => <TextArea {...p} rows={2} value={form.question} onChange={(question) => set({ question })} />}</Field>
          <Field label={t('Beschreibung', 'Description')}>{(p) => <TextArea {...p} rows={3} value={form.description} onChange={(description) => set({ description })} />}</Field>
          <div className="cs-form-row">
            <Field label={t('Priorität', 'Priority')} error={err('priority')}>{(p) => <Select {...p} label={t('Priorität', 'Priority')} options={priorities} value={form.priority} onChange={(priority) => set({ priority })} />}</Field>
            {id && <Field label={t('Bearbeitungsstatus', 'Status')} error={err('status')}>{(p) => <Select {...p} label={t('Bearbeitungsstatus', 'Status')} options={statuses} value={form.status} onChange={(status) => set({ status })} />}</Field>}
          </div>
          <Field label="Tags" hint={t('durch Komma getrennt, höchstens 30', 'separated by commas, at most 30')}>{(p) => <TextInput {...p} value={form.tags} onChange={(tags) => set({ tags })} />}</Field>
          <div className="cs-form-row">
            <Field label={t('Untersuchungszeitraum von', 'Period under review from')}>{(p) => <TextInput {...p} type="date" value={form.from} max={form.to || undefined} onChange={(from) => set({ from })} />}</Field>
            <Field label={t('bis', 'to')} error={err('periodTo')}>{(p) => <TextInput {...p} type="date" value={form.to} min={form.from || undefined} onChange={(to) => set({ to })} />}</Field>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/* ── Fall aus einem Archiv wiederherstellen ───────────────────────────── */
function RestoreDialog() {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const run = async () => {
    if (!file || busy) return;
    setBusy(true);
    setInvalid(null);
    try {
      const r = await restoreCase(file);
      if (r.status === 'invalid') { setInvalid(r.message); setBusy(false); return; }
      openCase(r.case.id);
      toast('ok', t(`Fall ${r.case.case_no} wiederhergestellt und geöffnet`, `Case ${r.case.case_no} restored and opened`));
      close();
    } catch (e) { toastError(t('Wiederherstellen fehlgeschlagen', 'Restore failed'), e); setBusy(false); }
  };
  return (
    <Dialog
      title={t('Fall wiederherstellen', 'Restore case')} size="sm" icon={Upload} onClose={close} dismissable={!busy}
      description={t('Liest ein Fallarchiv (.gcase.zip) aus einem Export oder einer Sicherung. Es entsteht immer ein neuer Fall; nichts Vorhandenes wird überschrieben. Ist die Fallnummer schon vergeben, bekommt er eine neue.', 'Reads a case archive (.gcase.zip) from an export or a backup. A new case is always created; nothing existing is overwritten. If the case number is taken, it gets a new one.')}
      footer={<><Button onClick={close} disabled={busy}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" loading={busy} disabled={!file} onClick={() => void run()}>{t('Wiederherstellen', 'Restore')}</Button></>}
    >
      <div className="cs-form">
        <input ref={input} type="file" accept=".zip,application/zip" className="ui-sr" aria-label={t('Fallarchiv wählen', 'Choose case archive')} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setInvalid(null); }} />
        <Button icon={Upload} data-autofocus="" onClick={() => input.current?.click()}>{file ? t('Andere Datei wählen', 'Choose another file') : t('Archivdatei wählen', 'Choose archive file')}</Button>
        {file && <p className="ui-mono ui-selectable">{file.name}</p>}
        {invalid && <ErrorState compact title={t('Kein brauchbares Fallarchiv', 'Not a usable case archive')} detail={<>{invalid} {t('Es wurde nichts angelegt.', 'Nothing was created.')}</>} />}
      </div>
    </Dialog>
  );
}

/* ── Notiz, Hypothese, offene Frage, Einschätzung ─────────────────────── */
function NoteDialog({ d }: { d: Extract<CaseDialog, { kind: 'note' }> }) {
  const t = useT();
  const [kind, setKind] = useState<NoteKind>(d.noteKind);
  const [title, setTitle] = useState(d.title ?? '');
  const [body, setBody] = useState(d.body ?? '');
  const [busy, setBusy] = useState(false);
  const editing = !!d.noteId;
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (d.noteId) await updateNote(d.caseId, d.noteId, { title, body });
      else await addNote(d.caseId, { kind, title, body });
      close();
    } catch (e) { toastError(t('Nicht gespeichert', 'Not saved'), e); setBusy(false); }
  };
  const hint: Record<NoteKind, string> = {
    note: t('Eigene Notiz zum Fall. Sie ist kein Beleg.', 'Your own note on the case. It is not evidence.'),
    hypothesis: t(`Vermutung, die geprüft werden soll. Sie beginnt als „${HYPOTHESIS_STATUS.open.de}“ und ist kein Beleg.`, `An assumption to be tested. It starts as "${HYPOTHESIS_STATUS.open.en}" and is not evidence.`),
    question: t('Was noch zu klären ist.', 'What still has to be clarified.'),
    assessment: t('Eigene Einschätzung. Sie steht getrennt von belegten Aussagen.', 'Your own assessment. It is kept apart from sourced statements.'),
  };
  return (
    <Dialog
      title={editing ? t(`${NOTE_KINDS[kind].de} bearbeiten`, `Edit ${NOTE_KINDS[kind].en.toLowerCase()}`) : t('Neuer Eintrag', 'New entry')} size="md" onClose={close} dismissable={!busy}
      footer={<><Button onClick={close} disabled={busy}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" loading={busy} disabled={!title.trim() && !body.trim()} onClick={() => void submit()}>{t('Speichern', 'Save')}</Button></>}
    >
      <div className="cs-form" data-note-form>
        {!editing && (
          <Segmented<NoteKind>
            label={t('Art des Eintrags', 'Kind of entry')} value={kind} onChange={setKind}
            options={(Object.keys(NOTE_KINDS) as NoteKind[]).map((value) => ({ value, label: t.bi(NOTE_KINDS[value]) }))}
          />
        )}
        <p className="ui-dim">{hint[kind]}</p>
        <Field label={t('Überschrift', 'Heading')}>{(p) => <TextInput {...p} data-autofocus="" value={title} maxLength={300} onChange={setTitle} />}</Field>
        <Field label={t('Text', 'Text')}>{(p) => <TextArea {...p} rows={6} value={body} onChange={setBody} />}</Field>
      </div>
    </Dialog>
  );
}

/* ── Verweis ──────────────────────────────────────────────────────────── */
function LinkDialog({ caseId }: { caseId: string }) {
  const t = useT();
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await addItem(caseId, { kind: 'url', refId: url.trim(), label: label.trim() || url.trim() });
      if (r.status === 'exists') { setError(t('Dieser Verweis liegt schon im Fall.', 'This link is already part of the case.')); setBusy(false); return; }
      close();
    } catch (e) {
      if (e instanceof CaseInputError) setError(e.message); else toastError(t('Nicht hinzugefügt', 'Not added'), e);
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={t('Verweis hinzufügen', 'Add link')} size="sm" onClose={close} dismissable={!busy}
      footer={<><Button onClick={close} disabled={busy}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" loading={busy} disabled={!url.trim()} onClick={() => void submit()}>{t('Hinzufügen', 'Add')}</Button></>}
    >
      <div className="cs-form">
        <Field label={t('Adresse', 'Address')} required error={error}>{(p) => <TextInput {...p} data-autofocus="" mono value={url} placeholder="https://" onChange={setUrl} onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />}</Field>
        <Field label={t('Bezeichnung', 'Label')}>{(p) => <TextInput {...p} value={label} maxLength={500} onChange={setLabel} />}</Field>
      </div>
    </Dialog>
  );
}

/* ── Vorhandenes Objekt verknüpfen ────────────────────────────────────── */
function ObjectDialog({ caseId }: { caseId: string }) {
  const t = useT();
  const [text, setText] = useState('');
  const [state, setState] = useState<{ status: 'loading' | 'ok' | 'error'; rows: ObjectTableRow[]; total: number | null; error: string | null }>({ status: 'loading', rows: [], total: null, error: null });
  const [added, setAdded] = useState<string[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      queryObjects({ filter: { nameContains: text.trim() || undefined }, pageSize: 30, sort: [{ column: text.trim() ? 'name' : 'updated_at', desc: !text.trim() }] }).then(
        (page) => { if (alive) setState({ status: 'ok', rows: page.rows, total: page.total, error: null }); },
        (e) => { if (alive) setState({ status: 'error', rows: [], total: null, error: e instanceof Error ? e.message : String(e) }); },
      );
    }, 180);
    return () => { alive = false; clearTimeout(timer); };
  }, [text, tick]);
  const link = async (row: ObjectTableRow) => {
    try {
      const r = await addItem(caseId, { kind: 'entity', refId: row.id, label: row.name });
      setAdded((a) => [...a, row.id]);
      if (r.status === 'exists') toast('info', t('Bereits in diesem Fall enthalten', 'Already part of this case'));
    } catch (e) { toastError(t('Nicht verknüpft', 'Not linked'), e); }
  };
  const create = async () => {
    close();
    const objects = await import('@/modules/objects/state');
    openView('objects');
    objects.showObjectDialog({ kind: 'create', caseId, name: text.trim() });
  };
  return (
    <Dialog
      title={t('Objekt mit dem Fall verknüpfen', 'Link an object to the case')} size="lg" onClose={close}
      description={t('Gleichnamige Objekte sind verschiedene Objekte, bis eine Kennung sie gleichsetzt. Typ, Land und Kennungen stehen deshalb in jeder Zeile.', 'Objects with the same name are different objects until an identifier equates them. Type, country and identifiers are therefore shown in every row.')}
      footer={<><Button icon={Plus} onClick={() => void create()}>{t('Neues Objekt anlegen', 'Create new object')}</Button><span className="ui-spacer" /><Button variant="primary" onClick={close}>{t('Fertig', 'Done')}</Button></>}
    >
      <div className="cs-pick" data-object-pick>
        <SearchField autoFocus value={text} onChange={setText} label={t('Objekte nach Bezeichnung suchen', 'Search objects by name')} loading={state.status === 'loading'} />
        <div className="cs-pick-list">
          {state.status === 'error' ? <ErrorState compact title={t('Objekte nicht lesbar', 'Objects not readable')} detail={state.error} onRetry={() => setTick((n) => n + 1)} />
            : state.status === 'loading' && !state.rows.length ? <LoadingState compact />
            : !state.rows.length ? <EmptyState compact title={text.trim() ? t('Kein Objekt mit dieser Bezeichnung', 'No object with this name') : t('Es gibt noch keine Objekte', 'There are no objects yet')} />
            : state.rows.map((row) => (
              <div key={row.id} className="cs-pick-row">
                <ObjectLine object={row.ref} strong />
                <Button size="sm" disabled={added.includes(row.id)} onClick={() => void link(row)}>{added.includes(row.id) ? t('Verknüpft', 'Linked') : t('Verknüpfen', 'Link')}</Button>
              </div>
            ))}
        </div>
        {state.total != null && state.total > state.rows.length && <p className="ui-faint">{t(`${state.rows.length} von ${state.total} Objekten gezeigt. Bitte die Suche eingrenzen.`, `${state.rows.length} of ${state.total} objects shown. Please narrow the search.`)}</p>}
      </div>
    </Dialog>
  );
}

/** Zeigt den Dialog, der gerade verlangt ist. Einmal je Ansicht oder Panel einbinden. */
export function CaseDialogs() {
  const d = useCasesUi((s) => s.dialog);
  if (!d) return null;
  switch (d.kind) {
    case 'new': return <CaseFormDialog />;
    case 'edit': return <CaseFormDialog key={d.id} id={d.id} />;
    case 'restore': return <RestoreDialog />;
    case 'note': return <NoteDialog d={d} />;
    case 'link': return <LinkDialog caseId={d.caseId} />;
    case 'object': return <ObjectDialog caseId={d.caseId} />;
  }
}
