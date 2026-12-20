/**
 * Dialoge der Adresssuche (U19): Adresse speichern und bearbeiten, Adresse samt gefundener Orte in eine Fallakte übernehmen.
 *
 * Je Fenster zeigt genau ein Host die Dialoge (`useOwnsDialogs`): die zuerst eingebundene Adresssuche (Ansicht oder Panel)
 * oder ein Ortsfenster. Die Orte für die Fallakte sind immer die Liste, die der Nutzer gerade sieht (gleicher Filter wie
 * Liste und Karte), und nur, wenn die Umkreissuche wirklich um diese Adresse lief.
 */
import './address.css';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, FolderOpen, FolderPlus, MapPin, Star, Trash2 } from 'lucide-react';
import { undo } from '@/core/actions';
import { fmtCoord, fmtDate, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { openView, toast, toastError, useSelection } from '@/core/store';
import {
  Badge, Button, Checkbox, cx, Dialog, EmptyState, ErrorState, Field, Icon, LoadingState, Meter, SearchField, Segmented, TextArea, TextInput,
} from '@/ui';
import { listCases, openCase, type CaseSummary } from '@/modules/cases/logic';
import {
  addressToCase, categoryLabel, findSaved, MAX_CASE_PLACES, removeSavedAddress, saveAddress, updateSavedAddress, useSavedAddresses,
  type AddressHit, type AddressToCaseResult, type NearbyResult, type Place, type SavedAddress, type SavedSearch,
} from './logic';
import { geoProviderName, radiusText, searchText } from './parts';
import { currentSearch, nearbyBelongsTo, openDialog, useAddress, useDialogHost, visiblePlaces, type AddressDialog } from './state';

const close = () => openDialog(null);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Bezeichnung für eine neue gespeicherte Adresse: Name des Treffers, sonst der erste Teil der Anschrift */
const defaultLabel = (hit: AddressHit) => (hit.name?.trim() || hit.label.split(',')[0] || hit.label).slice(0, 300);
const sameSearch = (a?: SavedSearch, b?: SavedSearch) =>
  !!a && !!b && a.radiusM === b.radiusM && (a.text ?? '') === (b.text ?? '') && a.categories.length === b.categories.length && a.categories.every((c) => b.categories.includes(c));

/* ── Host: ein Dialog je Fenster ─────────────────────────────────────── */
let hostSeq = 0;

/** true, wenn diese Einbindung die Dialoge zeigt. Gibt der Besitzer auf, übernimmt die nächste eingebundene. */
function useOwnsDialogs(): boolean {
  const [me] = useState(() => ++hostSeq);
  const owner = useDialogHost((s) => s.owner);
  useEffect(() => {
    if (useDialogHost.getState().owner == null) useDialogHost.setState({ owner: me });
  }, [owner, me]);
  useEffect(() => () => { if (useDialogHost.getState().owner === me) useDialogHost.setState({ owner: null }); }, [me]);
  return owner === me;
}

/** Zeigt den Dialog, der gerade verlangt ist. In Adresssuche und Ortsfenster einbinden; es erscheint nur einer. */
export function AddressDialogs() {
  const owns = useOwnsDialogs();
  const d = useAddress((s) => s.dialog);
  if (!owns || !d) return null;
  return <DialogSwitch d={d} />;
}

function DialogSwitch({ d }: { d: AddressDialog }) {
  switch (d.kind) {
    case 'save': return <SaveDialog key={d.hit.id} hit={d.hit} />;
    case 'edit': return <SaveDialog key={d.saved.id} saved={d.saved} />;
    case 'case': return <ToCaseDialog key={`${d.hit.id}:${d.place?.id ?? ''}`} hit={d.hit} place={d.place} />;
  }
}

/* ── Anschrift im Dialog ──────────────────────────────────────────────── */
function AddressBox({ label, address, lat, lon, provider, fetchedAt, extra }: {
  label?: string; address: string; lat: number; lon: number; provider?: string | null; fetchedAt?: number; extra?: ReactNode;
}) {
  const t = useT();
  const by = geoProviderName(provider);
  return (
    <div className="ad-dlg-addr">
      <Icon icon={MapPin} size="sm" />
      <div className="ad-dlg-addr-text">
        {label && label !== address && <strong className="ui-selectable">{label}</strong>}
        <span className="ui-selectable">{address}</span>
        <span className="ad-dlg-addr-meta">
          <span className="ui-mono">{fmtCoord(lat, lon, 5)}</span>
          {by && <span>{t(`Anbieter: ${by}`, `Provider: ${by}`)}</span>}
          {fetchedAt != null && Number.isFinite(fetchedAt) && <span>{t(`abgerufen ${fmtDateTime(fetchedAt)}`, `retrieved ${fmtDateTime(fetchedAt)}`)}</span>}
          {extra}
        </span>
      </div>
    </div>
  );
}

/* ── Adresse speichern oder bearbeiten ───────────────────────────────── */
function SaveDialog({ hit, saved: given }: { hit?: AddressHit; saved?: SavedAddress }) {
  const t = useT();
  const list = useSavedAddresses();
  const curHit = useAddress((s) => s.hit);
  // Schon gespeichert? Dann bearbeiten statt doppelt anlegen
  const known = given ?? (hit ? findSaved(hit, list.items) : undefined);
  const waiting = !given && list.status === 'loading';
  if (waiting) {
    return (
      <Dialog title={t('Adresse speichern', 'Save address')} size="md" icon={Star} onClose={close}>
        <LoadingState compact title={t('Gespeicherte Adressen werden gelesen', 'Reading saved addresses')} />
      </Dialog>
    );
  }
  // Die aktuelle Umkreissuche gehört nur dann dazu, wenn gerade genau diese Adresse gewählt ist
  const here = !!curHit && (hit ? curHit.id === hit.id : !!known && findSaved(curHit, [known])?.id === known.id);
  return <SaveForm key={known?.id ?? 'new'} hit={hit} saved={known} search={here ? currentSearch() : undefined} listError={list.status === 'error' ? list.error ?? t('unbekannter Fehler', 'unknown error') : null} />;
}

function SaveForm({ hit, saved, search, listError }: { hit?: AddressHit; saved?: SavedAddress; search?: SavedSearch; listError: string | null }) {
  const t = useT();
  const editing = !!saved;
  const [label, setLabel] = useState(saved?.label ?? (hit ? defaultLabel(hit) : ''));
  const [note, setNote] = useState(saved?.note ?? '');
  const changedSearch = !!search && !sameSearch(search, saved?.search);
  // Neu: aktuelle Suche standardmäßig mitspeichern · Bearbeiten: nur auf Wunsch ersetzen
  const [withSearch, setWithSearch] = useState(!editing && !!search);
  // Bearbeiten: gespeicherte Suche entfernen (ohne Kategorie = keine Suche, so die Logik)
  const [dropSearch, setDropSearch] = useState(false);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Eingabefehler der Logik (SavedAddressError.field) stehen am Feld, alles andere unten
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null);
  const fail = (e: unknown) => {
    const field = (e as { field?: unknown })?.field;
    if (field === 'label' || field === 'note') { setFieldError({ field, message: errText(e) }); setError(null); }
    else { setError(errText(e)); setFieldError(null); }
  };

  const submit = async () => {
    if (busy || !label.trim()) return;
    setBusy('save');
    setError(null);
    setFieldError(null);
    try {
      if (saved) {
        const nextSearch = dropSearch && saved.search ? { radiusM: saved.search.radiusM, categories: [] } : withSearch && search ? search : undefined;
        const r = await updateSavedAddress(saved.id, { label: label.trim(), note: note.trim(), ...(nextSearch ? { search: nextSearch } : {}) });
        toast('ok', t(`Gespeicherte Adresse geändert: ${r.label}`, `Saved address updated: ${r.label}`));
      } else if (hit) {
        // Abgewählt heißt: keine Suche. Ohne Angabe behielte die Logik bei einer schon gespeicherten Dublette deren alte Suche.
        const r = await saveAddress(hit, { label: label.trim(), note: note.trim() || undefined, search: withSearch && search ? search : { radiusM: search?.radiusM ?? 1000, categories: [] } });
        toast('ok', t(`Adresse gespeichert: ${r.label}`, `Address saved: ${r.label}`), { label: t('Liste zeigen', 'Show list'), run: () => { useAddress.setState({ tab: 'saved' }); openView('address'); } });
      }
      close();
    } catch (e) {
      fail(e);
      setBusy(null);
    }
  };
  const remove = async () => {
    if (!saved || busy) return;
    setBusy('remove');
    setError(null);
    try {
      await removeSavedAddress(saved.id);
      close();
      toast('ok', t(`Entfernt: ${saved.label}. Strg+Z stellt sie wieder her.`, `Removed: ${saved.label}. Ctrl+Z restores it.`), { label: t('Rückgängig', 'Undo'), run: () => void undo() });
    } catch (e) {
      setError(errText(e));
      setBusy(null);
    }
  };

  const address = saved?.address ?? hit?.label ?? '';
  return (
    <Dialog
      title={editing ? t('Gespeicherte Adresse', 'Saved address') : t('Adresse speichern', 'Save address')} size="md" icon={Star} onClose={close} dismissable={!busy}
      description={editing
        ? t(`Gespeichert am ${fmtDate(saved.createdAt)}${saved.updatedAt !== saved.createdAt ? `, zuletzt geändert ${fmtDateTime(saved.updatedAt)}` : ''}.`, `Saved on ${fmtDate(saved.createdAt)}${saved.updatedAt !== saved.createdAt ? `, last changed ${fmtDateTime(saved.updatedAt)}` : ''}.`)
        : t('Gespeicherte Adressen stehen unter „Gespeichert“. Ein Klick öffnet sie und startet die gespeicherte Umkreissuche mit frischen Daten.', 'Saved addresses are listed under “Saved”. A click opens one and runs the saved nearby search again with fresh data.')}
      footer={(
        <>
          {editing && <Button variant="ghost" icon={Trash2} loading={busy === 'remove'} disabled={!!busy && busy !== 'remove'} onClick={() => void remove()}>{t('Entfernen', 'Remove')}</Button>}
          <span className="ui-spacer" />
          <Button onClick={close} disabled={!!busy}>{t('Abbrechen', 'Cancel')}</Button>
          <Button variant="primary" loading={busy === 'save'} disabled={!label.trim() || (!!busy && busy !== 'save')} tooltip={!label.trim() ? t('Bezeichnung fehlt', 'Label missing') : undefined} onClick={() => void submit()}>
            {editing ? t('Änderungen speichern', 'Save changes') : t('Speichern', 'Save')}
          </Button>
        </>
      )}
    >
      <div className="ad-dlg" data-ad-save>
        <AddressBox address={address} lat={saved?.lat ?? hit?.lat ?? 0} lon={saved?.lon ?? hit?.lon ?? 0} provider={saved?.provider ?? hit?.provider} fetchedAt={hit?.fetchedAt ?? saved?.hit?.fetchedAt} />
        {listError && !editing && (
          <p className="ad-note is-warn" role="status"><Icon icon={CircleAlert} size="sm" />{t(`Gespeicherte Adressen nicht lesbar (${listError}). Ob diese Adresse schon gespeichert ist, lässt sich nicht prüfen.`, `Saved addresses not readable (${listError}). Whether this address is already saved cannot be checked.`)}</p>
        )}
        <Field label={t('Bezeichnung', 'Label')} required error={fieldError?.field === 'label' ? fieldError.message : null} hint={t('Eigener Name, z. B. „Treffpunkt Nord“', 'Your own name, e.g. “Meeting point north”')}>
          {(p) => <TextInput {...p} data-autofocus="" value={label} maxLength={300} onChange={setLabel} onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />}
        </Field>
        <Field label={t('Notiz', 'Note')} error={fieldError?.field === 'note' ? fieldError.message : null} hint={t('Nur für dich, kein Beleg.', 'For yourself only, not evidence.')}>
          {(p) => <TextArea {...p} rows={3} maxLength={5000} value={note} onChange={setNote} />}
        </Field>
        <div className="ad-dlg-search">
          <span className="ui-caps ui-dim">{t('Umkreissuche', 'Nearby search')}</span>
          {editing && (
            <p className="ad-dlg-line">
              {saved.search ? <>{t('Gespeichert:', 'Saved:')} <span className="ui-mono">{searchText(saved.search, 15)}</span></> : <span className="ui-faint">{t('Keine gespeichert: Beim Öffnen fliegt nur die Karte zur Adresse.', 'None saved: opening only moves the map to the address.')}</span>}
            </p>
          )}
          {search ? (
            (!editing || changedSearch) && (
              <Checkbox
                checked={withSearch} onChange={(v) => { setWithSearch(v); if (v) setDropSearch(false); }}
                label={editing ? t('Durch die aktuelle Umkreissuche ersetzen', 'Replace with the current nearby search') : t('Aktuelle Umkreissuche mitspeichern', 'Save the current nearby search too')}
                hint={<span className="ui-mono">{searchText(search, 15)}</span>}
              />
            )
          ) : !editing && (
            <p className="ad-dlg-line ui-faint">{t('Keine Kategorie gewählt: Es wird nur die Adresse gespeichert.', 'No category chosen: only the address is saved.')}</p>
          )}
          {editing && saved.search && (
            <Checkbox
              checked={dropSearch} onChange={(v) => { setDropSearch(v); if (v) setWithSearch(false); }}
              label={t('Gespeicherte Umkreissuche entfernen', 'Remove the saved nearby search')}
              hint={t('Danach fliegt beim Öffnen nur die Karte zur Adresse.', 'Afterwards opening only moves the map to the address.')}
            />
          )}
        </div>
        {error && <ErrorState compact title={t('Nicht gespeichert', 'Not saved')} detail={error} />}
      </div>
    </Dialog>
  );
}

/* ── In die Fallakte übernehmen ──────────────────────────────────────── */
interface CaseListLoad { status: 'loading' | 'ok' | 'error'; list: CaseSummary[]; error: string | null }
const SHOW_CASES = 100;

/** Fälle (ohne archivierte) nach Suchtext, leicht verzögert; „keine Fälle“ und „nicht lesbar“ bleiben getrennt */
function useCasePick(text: string, tick: number): CaseListLoad {
  const [state, setState] = useState<CaseListLoad>({ status: 'loading', list: [], error: null });
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, status: 'loading' }));
    const timer = setTimeout(() => {
      listCases({ text: text.trim() || undefined, archived: 'exclude', sort: 'updated' }).then(
        (list) => { if (alive) setState({ status: 'ok', list, error: null }); },
        (e) => { if (alive) setState({ status: 'error', list: [], error: errText(e) }); },
      );
    }, text ? 180 : 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [text, tick]);
  return state;
}

type Phase = { kind: 'form' } | { kind: 'running'; done: number; total: number } | { kind: 'done'; result: AddressToCaseResult } | { kind: 'error'; message: string; field: string | null };

function ToCaseDialog({ hit, place }: { hit: AddressHit; place?: Place }) {
  const t = useT();
  const near = useAddress((s) => s.near);
  const filterCats = useAddress((s) => s.filterCats);
  const filterText = useAddress((s) => s.filterText);
  const searching = useAddress((s) => s.searching);
  const activeCaseId = useSelection((s) => s.activeCaseId);

  // Orte: die sichtbare, gefilterte Liste der Umkreissuche um genau diese Adresse (oder der eine Ort aus dem Ortsfenster)
  const belongs = nearbyBelongsTo(near, hit);
  const places = useMemo(
    () => (!belongs ? [] : place ? (near!.places.some((p) => p.id === place.id) ? [place] : []) : visiblePlaces(near, filterCats, filterText)),
    [belongs, near, place, filterCats, filterText],
  );
  const total = belongs ? near!.places.length : 0;
  const effectiveCats = belongs ? (filterCats.length ? near!.categories.filter((c) => filterCats.includes(c)) : near!.categories) : [];

  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [caseText, setCaseText] = useState('');
  const [tick, setTick] = useState(0);
  const cases = useCasePick(caseText, tick);
  const [picked, setPicked] = useState<string | null>(activeCaseId);
  // Neuer Fall: Titel = Anschrift, beim einzelnen Ort dessen Name
  const [title, setTitle] = useState((place?.name?.trim() || hit.label).slice(0, 300));
  const [withPlaces, setWithPlaces] = useState(places.length > 0);
  const [note, setNote] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });

  // Ohne einen einzigen Fall gleich „Neuer Fall“
  const noCases = cases.status === 'ok' && !caseText.trim() && cases.list.length === 0;
  useEffect(() => { if (noCases) setMode('new'); }, [noCases]);
  // Der aktive Fall ist vorgewählt, aber nur, wenn er in der ungefilterten Liste steht (nicht archiviert)
  const unknownPick = cases.status === 'ok' && !caseText.trim() && !!picked && !cases.list.some((c) => c.id === picked);
  useEffect(() => { if (unknownPick) setPicked(null); }, [unknownPick]);
  const pickedCase = cases.list.find((c) => c.id === picked) ?? null;

  const running = phase.kind === 'running';
  const canRun = mode === 'new' ? !!title.trim() : !!picked;
  const placeGone = !!place && places.length === 0;
  const usePlaces = withPlaces && places.length > 0;

  const run = async () => {
    if (!canRun || running || placeGone) return;
    setPhase({ kind: 'running', done: 0, total: 1 + (usePlaces ? Math.min(places.length, MAX_CASE_PLACES) : 0) });
    try {
      const result = await addressToCase(
        {
          target: mode === 'new' ? { newCase: { title: title.trim() } } : { caseId: picked! },
          hit,
          nearby: usePlaces && near
            ? { result: near, places, radiusM: near.radiusM, categories: place ? [place.category] : effectiveCats, text: place ? undefined : filterText.trim() || undefined }
            : undefined,
          note: note.trim() || undefined,
        },
        (done, all) => setPhase({ kind: 'running', done, total: all }),
      );
      setPhase({ kind: 'done', result });
    } catch (e) {
      const field = (e as { field?: unknown })?.field;
      setPhase({ kind: 'error', message: errText(e), field: typeof field === 'string' ? field : null });
    }
  };
  const openFile = (caseId: string) => { openCase(caseId); openView('cases'); close(); };

  const titleText = place ? t('Ort zur Fallakte', 'Place to case file') : t('Adresse zur Fallakte', 'Address to case file');
  if (phase.kind === 'done') return <ToCaseDone result={phase.result} title={titleText} onOpen={openFile} />;
  const blocked = !canRun || placeGone;

  return (
    <Dialog
      title={titleText} size="md" icon={FolderPlus} onClose={close} dismissable={!running}
      description={running ? undefined : place
        ? t('Der Ort wird als Objekt in den Fall übernommen, zusammen mit der Suchadresse, um die er gefunden wurde.', 'The place is added to the case as an object, together with the search address it was found around.')
        : t('Die Adresse kommt als Objekt in den Fall, jeder Ort als eigenes Objekt mit Beziehung „in der Nähe von“ und Fundstelle. Eine Fallnotiz hält Suche, Anbieter und Abrufzeit fest. Vorhandene Objekte werden wiederverwendet, nicht doppelt angelegt.', 'The address is added to the case as an object, every place as its own object with a “near” relationship and a source record. A case note records the search, provider and retrieval time. Existing objects are reused, not created twice.')}
      footer={(
        <>
          <span className="ui-spacer" />
          <Button onClick={close} disabled={running}>{t('Abbrechen', 'Cancel')}</Button>
          <Button
            variant="primary" icon={FolderPlus} disabled={blocked} loading={running}
            tooltip={placeGone ? t('Der Ort gehört nicht mehr zur aktuellen Umkreissuche', 'The place is no longer part of the current nearby search')
              : !canRun ? (mode === 'new' ? t('Titel fehlt', 'Title missing') : t('Bitte einen Fall wählen', 'Please choose a case')) : undefined}
            onClick={() => void run()}
          >
            {mode === 'new' ? t('Fall anlegen und übernehmen', 'Create case and add') : t('In den Fall übernehmen', 'Add to the case')}
          </Button>
        </>
      )}
    >
      {running ? (
        <div className="ad-dlg ad-dlg-progress" aria-live="polite" data-ad-tocase-running>
          <LoadingState compact title={t('Wird in die Fallakte übernommen', 'Adding to the case file')} detail={t('Bitte warten, bis alle Einträge geschrieben sind.', 'Please wait until all entries are written.')} />
          <Meter value={phase.done} max={Math.max(phase.total, 1)} label={t('Fortschritt', 'Progress')} text={t(`${fmtNum(phase.done)} von ${fmtNum(phase.total)}`, `${fmtNum(phase.done)} of ${fmtNum(phase.total)}`)} warnAt={2} critAt={2} />
        </div>
      ) : (
      <div className="ad-dlg" data-ad-tocase>
        {place && (
          <div className="ad-dlg-addr is-place">
            <Icon icon={MapPin} size="sm" />
            <div className="ad-dlg-addr-text">
              <strong className="ui-selectable">{place.name ?? t('ohne Namen', 'unnamed')}</strong>
              <span className="ad-dlg-addr-meta"><span>{categoryLabel(place.category)}</span>{place.address && <span className="ui-selectable">{place.address}</span>}</span>
            </div>
          </div>
        )}
        <AddressBox address={hit.label} label={hit.name} lat={hit.lat} lon={hit.lon} provider={hit.provider} fetchedAt={hit.fetchedAt} extra={place ? <Badge>{t('Suchadresse', 'search address')}</Badge> : undefined} />

        <div className="ad-dlg-target">
          <Segmented<'existing' | 'new'>
            label={t('Ziel', 'Target')} value={mode} onChange={setMode}
            options={[{ value: 'existing', label: t('Bestehender Fall', 'Existing case') }, { value: 'new', label: t('Neuer Fall', 'New case') }]}
          />
          {mode === 'new' ? (
            <Field label={t('Titel des neuen Falls', 'Title of the new case')} required error={phase.kind === 'error' && phase.field === 'title' ? phase.message : null} hint={t('Die Fallnummer vergibt der Kern.', 'The core assigns the case number.')}>
              {(p) => <TextInput {...p} data-autofocus="" value={title} maxLength={300} onChange={setTitle} onKeyDown={(e) => { if (e.key === 'Enter') void run(); }} />}
            </Field>
          ) : (
            <CasePicker cases={cases} text={caseText} onText={setCaseText} picked={picked} onPick={setPicked} activeCaseId={activeCaseId} onRetry={() => setTick((n) => n + 1)} onNew={() => setMode('new')} />
          )}
          {mode === 'existing' && picked && !pickedCase && cases.status === 'ok' && (
            <p className="ad-dlg-line ui-faint">{t('Der gewählte Fall ist durch die Suche ausgeblendet.', 'The chosen case is hidden by the search.')}</p>
          )}
        </div>

        {!place && <PlacesOption near={belongs ? near : null} searching={searching} places={places} total={total} filtered={!!filterCats.length || !!filterText.trim()} checked={withPlaces} onChange={setWithPlaces} />}

        <Field label={t('Notiz zur Übernahme', 'Note on this addition')} error={phase.kind === 'error' && phase.field === 'note' ? phase.message : null} hint={t('Optional. Steht in der Fallnotiz zu dieser Übernahme, nicht als Beleg.', 'Optional. Kept in the case note on this addition, not as evidence.')}>
          {(p) => <TextArea {...p} rows={2} maxLength={4000} value={note} onChange={setNote} />}
        </Field>

        {placeGone && (
          <p className="ad-note is-warn" role="status"><Icon icon={CircleAlert} size="sm" />{t('Dieser Ort gehört nicht mehr zur aktuellen Umkreissuche. Bitte das Ortsfenster aus der neuen Ergebnisliste öffnen.', 'This place is no longer part of the current nearby search. Please open the place window from the new result list.')}</p>
        )}
        {phase.kind === 'error' && phase.field !== 'title' && phase.field !== 'note' && (
          <ErrorState compact title={t('Übernahme fehlgeschlagen', 'Adding failed')} detail={phase.message} onRetry={blocked ? undefined : () => void run()} />
        )}
      </div>
      )}
    </Dialog>
  );
}

function CasePicker({ cases, text, onText, picked, onPick, activeCaseId, onRetry, onNew }: {
  cases: CaseListLoad; text: string; onText: (v: string) => void; picked: string | null; onPick: (id: string) => void; activeCaseId: string | null;
  onRetry: () => void; onNew: () => void;
}) {
  const t = useT();
  const shown = cases.list.slice(0, SHOW_CASES);
  let body: ReactNode;
  if (cases.status === 'error') body = <ErrorState compact title={t('Fälle nicht lesbar', 'Cases not readable')} detail={cases.error} onRetry={onRetry} />;
  else if (cases.status === 'loading' && !cases.list.length) body = <LoadingState compact title={t('Fälle werden gelesen', 'Reading cases')} />;
  else if (!cases.list.length) {
    body = text.trim()
      ? <EmptyState compact title={t(`Kein Fall passt zu „${text.trim()}“`, `No case matches “${text.trim()}”`)} detail={t('Archivierte Fälle stehen hier nicht.', 'Archived cases are not listed here.')} />
      : <EmptyState compact title={t('Es gibt noch keinen Fall', 'There is no case yet')} actions={<Button size="sm" icon={FolderPlus} onClick={onNew}>{t('Neuer Fall', 'New case')}</Button>} />;
  } else {
    body = (
      <div className="ad-case-list" role="radiogroup" aria-label={t('Fall wählen', 'Choose case')}>
        {shown.map((c) => (
          <label key={c.id} className={cx('ad-case-row', c.id === picked && 'is-picked')}>
            <input type="radio" name="ad-case" className="ui-sr" checked={c.id === picked} onChange={() => onPick(c.id)} />
            <span className="ad-case-radio" aria-hidden />
            <span className="ad-case-main">
              <span className="ad-case-head">
                <span className="ui-mono ad-case-no">{c.caseNo}</span>
                <span className="ad-case-title">{c.title}</span>
              </span>
              <span className="ad-case-meta">
                <span>{t.bi(c.statusLabel)}</span>
                <span>{t.bi(c.priorityLabel)}</span>
                <span>{t(`geändert ${fmtDate(c.updatedAt)}`, `changed ${fmtDate(c.updatedAt)}`)}</span>
                {c.id === activeCaseId && <Badge tone="accent">{t('aktiv', 'active')}</Badge>}
              </span>
            </span>
          </label>
        ))}
      </div>
    );
  }
  return (
    <div className="ad-case-pick">
      <SearchField autoFocus value={text} onChange={onText} label={t('Fälle durchsuchen (Titel, Nummer, Frage)', 'Search cases (title, number, question)')} loading={cases.status === 'loading'} />
      {body}
      {cases.list.length > SHOW_CASES && <p className="ad-dlg-line ui-faint">{t(`${SHOW_CASES} von ${fmtNum(cases.list.length)} Fällen gezeigt. Bitte die Suche eingrenzen.`, `${SHOW_CASES} of ${fmtNum(cases.list.length)} cases shown. Please narrow the search.`)}</p>}
    </div>
  );
}

/** Kontrollkästchen „Gefundene Orte mitspeichern“ mit ehrlichen Hinweisen zu Filter, Teilergebnis und Höchstzahl */
function PlacesOption({ near, searching, places, total, filtered, checked, onChange }: {
  near: NearbyResult | null; searching: boolean; places: Place[]; total: number; filtered: boolean; checked: boolean; onChange: (v: boolean) => void;
}) {
  const t = useT();
  const n = places.length;
  if (!near) {
    return (
      <div className="ad-dlg-places">
        <Checkbox checked={false} disabled onChange={() => undefined} label={t('Gefundene Orte der Umkreissuche mitspeichern', 'Also store the places found by the nearby search')} />
        <p className="ad-dlg-line ui-faint">
          {searching ? t('Die Umkreissuche läuft noch. Ohne ihr Ergebnis wird nur die Adresse übernommen.', 'The nearby search is still running. Without its result only the address is added.')
            : t('Für diese Adresse liegt keine Umkreissuche vor; es wird nur die Adresse übernommen. Erst „Umgebung suchen“, dann übernehmen.', 'There is no nearby search for this address; only the address is added. Run “Search nearby” first, then add.')}
        </p>
      </div>
    );
  }
  const failedCats = [...new Set(near.failures.flatMap((f) => f.categories))];
  const truncated = Object.values(near.truncated).reduce((a, b) => a + (b ?? 0), 0);
  const over = n > MAX_CASE_PLACES;
  return (
    <div className="ad-dlg-places">
      <Checkbox
        checked={checked && n > 0} disabled={n === 0} onChange={onChange}
        label={t(`Gefundene Orte der Umkreissuche mitspeichern (${fmtNum(n)})`, `Also store the places found by the nearby search (${fmtNum(n)})`)}
        hint={t(
          `Umkreis ${radiusText(near.radiusM)}, abgerufen ${fmtDateTime(near.fetchedAt)}${filtered ? `; es zählt die gefilterte Liste: ${fmtNum(n)} von ${fmtNum(total)} Orten` : ''}. Jeder Ort behält Anbieter und Abrufzeit.`,
          `Radius ${radiusText(near.radiusM)}, retrieved ${fmtDateTime(near.fetchedAt)}${filtered ? `; the filtered list counts: ${fmtNum(n)} of ${fmtNum(total)} places` : ''}. Every place keeps its provider and retrieval time.`,
        )}
      />
      {searching && <p className="ad-dlg-line ui-faint">{t('Eine neue Umkreissuche läuft gerade; übernommen wird das bisherige Ergebnis.', 'A new nearby search is running; the previous result is used.')}</p>}
      {n === 0 && <p className="ad-dlg-line ui-faint">{filtered ? t('Kein Ort passt zum aktuellen Filter.', 'No place matches the current filter.') : t('Die Umkreissuche hat keine Orte gefunden.', 'The nearby search found no places.')}</p>}
      {over && checked && (
        <p className="ad-note is-warn" role="status"><Icon icon={CircleAlert} size="sm" />{t(
          `Höchstens ${fmtNum(MAX_CASE_PLACES)} Orte je Übernahme: Übernommen werden die ${fmtNum(MAX_CASE_PLACES)} nächstgelegenen, ${fmtNum(n - MAX_CASE_PLACES)} entfallen. Mit dem Filter (Kategorie, Text) lässt sich gezielt wählen.`,
          `At most ${fmtNum(MAX_CASE_PLACES)} places per addition: the ${fmtNum(MAX_CASE_PLACES)} closest are added, ${fmtNum(n - MAX_CASE_PLACES)} are left out. Use the filter (category, text) to choose.`,
        )}</p>
      )}
      {checked && n > 0 && (near.status === 'partial' || near.subset.length > 0 || truncated > 0 || near.stale) && (
        <p className="ad-note is-warn" role="status"><Icon icon={CircleAlert} size="sm" /><span>
          {near.status === 'partial' && failedCats.length > 0 && t(`Teilergebnis: Für ${failedCats.map(categoryLabel).join(', ')} hat kein Anbieter geantwortet. `, `Partial result: no provider answered for ${failedCats.map(categoryLabel).join(', ')}. `)}
          {near.subset.length > 0 && t(`Für ${near.subset.map(categoryLabel).join(', ')} nur Teilergebnis über Photon. `, `Only a partial result via Photon for ${near.subset.map(categoryLabel).join(', ')}. `)}
          {truncated > 0 && t(`${fmtNum(truncated)} Orte lagen über der Höchstzahl je Kategorie und fehlen auch in der Akte. `, `${fmtNum(truncated)} places were beyond the per-category limit and are missing from the case too. `)}
          {near.stale && t('Die Orte stammen aus einem früheren Abruf. ', 'The places come from an earlier retrieval. ')}
          {t('Fehlende Orte heißen nicht, dass es dort keine gibt.', 'Missing places do not mean there are none.')}
        </span></p>
      )}
    </div>
  );
}

function ToCaseDone({ result: r, title, onOpen }: { result: AddressToCaseResult; title: string; onOpen: (caseId: string) => void }) {
  const t = useT();
  const skipped = r.skipped.filter((s) => s.count > 0);
  const reason = (x: unknown) => (typeof x === 'string' ? x : x && typeof x === 'object' && 'de' in x && 'en' in x ? t.bi(x as { de: string; en: string }) : String(x));
  return (
    <Dialog
      title={title} size="md" icon={CircleCheck} onClose={close}
      footer={<><span className="ui-spacer" /><Button onClick={close}>{t('Schließen', 'Close')}</Button><Button variant="primary" icon={FolderOpen} data-autofocus="" onClick={() => onOpen(r.caseId)}>{t('Fallakte öffnen', 'Open case file')}</Button></>}
    >
      <div className="ad-dlg ad-dlg-result" role="status" data-ad-tocase-done>
        <p className="ad-dlg-done"><Icon icon={CircleCheck} size="sm" /><span>{t('Übernommen in', 'Added to')} <strong className="ui-selectable">{r.caseTitle}</strong></span></p>
        <ul className="ad-dlg-counts">
          <li><span className="ui-mono">{fmtNum(r.created)}</span>{t('neu angelegt', 'newly created')}</li>
          <li><span className="ui-mono">{fmtNum(r.reused)}</span>{t('schon vorhanden, wiederverwendet', 'already present, reused')}</li>
          <li><span className="ui-mono">{fmtNum(r.linked)}</span>{t('mit dem Fall verknüpft', 'linked to the case')}</li>
        </ul>
        {skipped.length > 0 && (
          <div className="ad-dlg-skipped">
            <span className="ui-caps ui-dim">{t('Nicht übernommen', 'Not added')}</span>
            <ul>{skipped.map((s, i) => <li key={i}><span className="ui-mono">{fmtNum(s.count)}</span> {reason(s.reason)}</li>)}</ul>
          </div>
        )}
        <p className="ad-dlg-line ui-dim">{t('Mit Strg+Z rückgängig.', 'Undo with Ctrl+Z.')}</p>
      </div>
    </Dialog>
  );
}
