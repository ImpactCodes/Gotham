/** Dialoge des Graphen: Search Around mit Einstellungen, Objekte hinzufügen, Ansicht speichern, Ansichten öffnen. */
import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, Plus, Radar, Save, Trash2 } from 'lucide-react';
import { addToCase } from '@/core/actions';
import { fmtDateTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSelection } from '@/core/store';
import { Button, Checkbox, Dialog, EmptyState, ErrorState, Field, IconButton, LoadingState, MultiSelect, SearchField, Segmented, Switch, TextInput } from '@/ui';
import { facets, listGraphViews, OBJECT_TYPES, type GraphViewInfo } from './logic';
import { around, findEntities, openEntities, openView_, removeView, saveView, typeName, typeToken } from './actions';
import { useGraphUi } from './state';

const close = () => useGraphUi.setState({ dialog: null });

function AroundDialog({ ids }: { ids: string[] }) {
  const t = useT();
  const view = useGraphUi((s) => s.view);
  const [depth, setDepth] = useState<'1' | '2' | '3'>('1');
  const [types, setTypes] = useState<string[]>([]);
  const [rels, setRels] = useState<string[]>([]);
  const [proposed, setProposed] = useState(useGraphUi.getState().includeProposed);
  const relOptions = useMemo(() => Object.entries(facets(view.graph).relTypes).map(([value, n]) => ({ value, label: value, count: n })), [view]);
  const names = ids.map((id) => (view.graph.hasNode(id) ? view.graph.getNodeAttribute(id, 'label') : id));
  return (
    <Dialog
      title="Search Around" icon={Radar} onClose={close} size="md"
      description={t(`Nachbarn von ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` und ${names.length - 3} weiteren` : ''} laden. Vorhandene Objekte bleiben, wo sie sind.`, `Load neighbours of ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}. Existing objects stay where they are.`)}
      footer={<><Button variant="ghost" onClick={close}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" icon={Radar} data-autofocus="" onClick={() => { close(); void around(ids, { depth: Number(depth), entityTypes: types.length ? types : undefined, relTypes: rels.length ? rels : undefined, includeProposed: proposed }); }}>{t('Suchen', 'Search')}</Button></>}
    >
      <div className="gr-form">
        <Field label={t('Tiefe', 'Depth')} hint={t('Jede Stufe kann die Zahl der Objekte vervielfachen; die Höchstzahl gilt für die ganze Abfrage.', 'Each level can multiply the number of objects; the limit applies to the whole query.')}>
          {() => <Segmented size="sm" label={t('Tiefe', 'Depth')} value={depth} onChange={setDepth} options={[{ value: '1', label: '1' }, { value: '2', label: '2' }, { value: '3', label: '3' }]} />}
        </Field>
        <MultiSelect label={t('Objekttypen', 'Object types')} placeholder={t('Alle Objekttypen', 'All object types')} value={types} onChange={setTypes} options={Object.keys(OBJECT_TYPES).map((v) => ({ value: v, label: typeName(v), color: `var(${typeToken(v)})` }))} />
        <MultiSelect label={t('Beziehungstypen', 'Relationship types')} placeholder={relOptions.length ? t('Alle Beziehungstypen', 'All relationship types') : t('Noch keine im Graphen', 'None in the graph yet')} value={rels} onChange={setRels} options={relOptions} />
        <Switch checked={proposed} onChange={setProposed} label={t('Vorgeschlagene Beziehungen mitladen (gestrichelt)', 'Also load proposed relationships (dashed)')} />
      </div>
    </Dialog>
  );
}

function AddDialog() {
  const t = useT();
  const [q, setQ] = useState('');
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'ok' | 'error'; rows: Record<string, any>[]; error?: string }>({ status: 'idle', rows: [] });
  const [expand, setExpand] = useState(true);
  useEffect(() => {
    if (q.trim().length < 2) { setState({ status: 'idle', rows: [] }); return; }
    let live = true;
    setState((s) => ({ ...s, status: 'loading' }));
    const timer = setTimeout(() => {
      findEntities(q).then((rows) => { if (live) setState({ status: 'ok', rows }); }, (e) => { if (live) setState({ status: 'error', rows: [], error: e instanceof Error ? e.message : String(e) }); });
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);
  return (
    <Dialog title={t('Objekte in den Graphen holen', 'Bring objects into the graph')} icon={Plus} onClose={close} size="md" footer={<Button variant="ghost" onClick={close}>{t('Schließen', 'Close')}</Button>}>
      <div className="gr-form">
        <SearchField value={q} onChange={setQ} label={t('Objekt suchen', 'Search object')} placeholder={t('Name enthält …', 'Name contains …')} autoFocus />
        <Checkbox checked={expand} onChange={setExpand} label={t('Direkte Nachbarn mitladen', 'Also load direct neighbours')} />
        <div className="gr-add-list">
          {state.status === 'idle' && <p className="gr-none">{t('Mindestens zwei Zeichen eingeben.', 'Enter at least two characters.')}</p>}
          {state.status === 'loading' && <LoadingState compact />}
          {state.status === 'error' && <ErrorState compact title={t('Suche fehlgeschlagen', 'Search failed')} detail={state.error} />}
          {state.status === 'ok' && !state.rows.length && <EmptyState compact title={t('Keine Treffer', 'No hits')} detail={t('Objekte legt man im Object Explorer an.', 'Objects are created in the Object Explorer.')} />}
          {state.status === 'ok' && state.rows.length > 0 && (
            <ul className="gr-list">
              {state.rows.map((r) => (
                <li key={r.id}>
                  <i className="gr-swatch" style={{ background: `var(${typeToken(r.type)})` }} aria-hidden />
                  <span className="gr-add-name">{r.name}</span>
                  <span className="ui-mono ui-faint">{typeName(r.type)}{r.country ? ` · ${r.country}` : ''}</span>
                  <span className="ui-spacer" />
                  <Button size="sm" icon={Plus} onClick={() => void openEntities([r.id], { expand })}>{t('Hinzufügen', 'Add')}</Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Dialog>
  );
}

function SaveDialog() {
  const t = useT();
  const saved = useGraphUi((s) => s.saved);
  const title = useGraphUi((s) => s.title);
  const activeCase = useSelection((s) => s.activeCaseId);
  const [name, setName] = useState(saved?.name ?? title ?? '');
  const [asNew, setAsNew] = useState(!saved);
  const [intoCase, setIntoCase] = useState(false);
  const run = async () => {
    const info = await saveView(name.trim(), { asNew, caseId: intoCase ? activeCase : undefined });
    if (info && intoCase && activeCase) await addToCase({ kind: 'graph_view', id: info.id, label: info.name });
    if (info) close();
  };
  return (
    <Dialog
      title={t('Graphansicht speichern', 'Save graph view')} icon={Save} onClose={close} size="sm"
      description={t('Gespeichert werden Anordnung, Fixierungen, Ausgeblendetes, Gruppierung und Filter. Objekte und Beziehungen werden beim Öffnen frisch gelesen.', 'Saved are arrangement, pins, hidden objects, grouping and filter. Objects and relationships are read fresh when opened.')}
      footer={<><Button variant="ghost" onClick={close}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" icon={Save} disabled={!name.trim()} onClick={() => void run()}>{t('Speichern', 'Save')}</Button></>}
    >
      <div className="gr-form">
        <Field label={t('Name', 'Name')} required>{(p) => <TextInput {...p} value={name} onChange={setName} data-autofocus="" />}</Field>
        {saved && <Checkbox checked={asNew} onChange={setAsNew} label={t(`Als neue Ansicht (nicht „${saved.name}“ überschreiben)`, `As a new view (do not overwrite "${saved.name}")`)} />}
        {activeCase && <Checkbox checked={intoCase} onChange={setIntoCase} label={t('Auch in den aktiven Fall legen', 'Also put into the active case')} />}
      </div>
    </Dialog>
  );
}

function OpenDialog() {
  const t = useT();
  const [state, setState] = useState<{ status: 'loading' | 'ok' | 'error'; list: GraphViewInfo[]; error?: string }>({ status: 'loading', list: [] });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    listGraphViews().then((list) => { if (live) setState({ status: 'ok', list }); }, (e) => { if (live) setState({ status: 'error', list: [], error: e instanceof Error ? e.message : String(e) }); });
    return () => { live = false; };
  }, [tick]);
  return (
    <Dialog title={t('Gespeicherte Graphansichten', 'Saved graph views')} icon={FolderOpen} onClose={close} size="md" footer={<Button variant="ghost" onClick={close}>{t('Schließen', 'Close')}</Button>}>
      {state.status === 'loading' && <LoadingState compact />}
      {state.status === 'error' && <ErrorState compact title={t('Ansichten nicht lesbar', 'Views not readable')} detail={state.error} onRetry={() => setTick((n) => n + 1)} />}
      {state.status === 'ok' && !state.list.length && <EmptyState compact title={t('Keine gespeicherte Ansicht', 'No saved view')} detail={t('Über „Ansicht speichern“ entsteht die erste.', 'The first one is created via "Save view".')} />}
      {state.status === 'ok' && state.list.length > 0 && (
        <ul className="gr-list gr-views">
          {state.list.map((v) => (
            <li key={v.id}>
              <span className="gr-add-name">{v.name}</span>
              <span className="ui-mono ui-faint">{fmtDateTime(v.updatedAt)}{v.caseId ? ` · ${t('Fall', 'case')}` : ''}</span>
              <span className="ui-spacer" />
              <Button size="sm" icon={FolderOpen} onClick={() => { close(); void openView_(v.id); }}>{t('Öffnen', 'Open')}</Button>
              <IconButton size="sm" icon={Trash2} danger label={t('Ansicht löschen', 'Delete view')} onClick={() => void removeView(v.id).then(() => setTick((n) => n + 1))} />
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

export function GraphDialogs() {
  const dialog = useGraphUi((s) => s.dialog);
  if (!dialog) return null;
  switch (dialog.kind) {
    case 'around': return <AroundDialog ids={dialog.ids} />;
    case 'add': return <AddDialog />;
    case 'save': return <SaveDialog />;
    case 'open': return <OpenDialog />;
  }
}
