/**
 * Liste „Gespeicherte Adressen“ (U19) im Bereich „Gespeichert“ der Adresssuche (Ansicht und Panel).
 *
 * Eingabetaste oder Klick öffnet die Adresse und startet die gespeicherte Umkreissuche erneut (frische Daten). Je Eintrag:
 * Bezeichnung, Anschrift, Datum, gespeicherte Suche, verknüpfter Fall, Notiz; Bearbeiten, zur Fallakte, Entfernen (Strg+Z).
 */
import './address.css';
import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, FolderPlus, MapPin, MapPinned, Pencil, Search, Star, Trash2 } from 'lucide-react';
import { undo } from '@/core/actions';
import { bus } from '@/core/bus';
import { fmtDate, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { openMenu, openView, toast, toastError } from '@/core/store';
import { Button, cx, EmptyState, ErrorState, Icon, IconButton, LoadingState, SearchField, Segmented, Tooltip, VirtualList } from '@/ui';
import { listCases, openCase } from '@/modules/cases/logic';
import { findSaved, removeSavedAddress, savedToHit, type SavedAddress } from './logic';
import { geoProviderName, geoProviderShort, searchText } from './parts';
import { openDialog, openSaved, useAddress } from './state';

/** Ab so vielen Einträgen erscheinen Suche und Sortierung */
const TOOLS_FROM = 6;

type CaseName = { caseNo: string; title: string; archived: boolean };

/**
 * Fallnummer und Titel zu den verknüpften Fällen; lädt nur, wenn es Verknüpfungen gibt, und folgt Änderungen an Fällen.
 * null = wird gelesen · 'error' = nicht lesbar (dann ohne Namen, aber weiter zum Öffnen)
 */
function useCaseNames(ids: string[]): Map<string, CaseName> | null | 'error' {
  const [names, setNames] = useState<Map<string, CaseName> | null | 'error'>(null);
  const want = ids.length > 0;
  useEffect(() => {
    if (!want) return;
    let alive = true;
    const load = () => listCases({ archived: 'include' }).then(
      (list) => { if (alive) setNames(new Map(list.map((c) => [c.id, { caseNo: c.caseNo, title: c.title, archived: c.status === 'archived' }]))); },
      () => { if (alive) setNames('error'); },
    );
    void load();
    const off = [bus.on('case:changed', () => void load()), bus.on('data:changed', (p) => { if (p.table === 'cases' || p.table === '*') void load(); })];
    return () => { alive = false; off.forEach((stop) => stop()); };
  }, [want]);
  return names;
}

async function remove(s: SavedAddress, t: ReturnType<typeof useT>): Promise<void> {
  try {
    await removeSavedAddress(s.id);
    toast('ok', t(`Entfernt: ${s.label}. Strg+Z stellt sie wieder her.`, `Removed: ${s.label}. Ctrl+Z restores it.`), { label: t('Rückgängig', 'Undo'), run: () => void undo() });
  } catch (e) {
    toastError(t('Nicht entfernt', 'Not removed'), e);
  }
}

const openFile = (caseId: string) => { openCase(caseId); openView('cases'); };

/** caseName: Name des Falls · null = Fall gibt es nicht mehr · undefined = (noch) unbekannt */
function SavedRow({ s, current, caseName, t }: { s: SavedAddress; current: boolean; caseName: CaseName | null | undefined; t: ReturnType<typeof useT> }) {
  const by = geoProviderShort(s.provider);
  return (
    <div className={cx('ad-saved-row', current && 'is-current')} data-saved-id={s.id}>
      <Icon icon={Star} size="sm" className="ad-saved-star" />
      <div className="ad-saved-main">
        <div className="ad-saved-head">
          <span className="ad-saved-label">{s.label}</span>
          {current && <span className="ad-saved-now">{t('gewählt', 'chosen')}</span>}
          <Tooltip content={t(`Gespeichert ${fmtDateTime(s.createdAt)}${s.updatedAt !== s.createdAt ? `, geändert ${fmtDateTime(s.updatedAt)}` : ''}`, `Saved ${fmtDateTime(s.createdAt)}${s.updatedAt !== s.createdAt ? `, changed ${fmtDateTime(s.updatedAt)}` : ''}`)}>
            <span className="ad-saved-date ui-mono">{fmtDate(s.updatedAt)}</span>
          </Tooltip>
        </div>
        <div className="ad-saved-addr" title={s.address}>{s.address}</div>
        <div className="ad-saved-meta">
          {s.search
            ? <span className="ad-chip ui-mono" title={searchText(s.search, 15)}><Icon icon={MapPinned} size="sm" />{searchText(s.search)}</span>
            : <span className="ui-faint">{t('ohne Umkreissuche', 'no nearby search')}</span>}
          {s.caseId && (
            <button
              type="button" className="ad-chip is-case" onClick={() => openFile(s.caseId!)}
              title={caseName ? `${caseName.caseNo} ${caseName.title}` : undefined}
              aria-label={caseName ? t(`Fall ${caseName.caseNo} „${caseName.title}“ öffnen`, `Open case ${caseName.caseNo} “${caseName.title}”`) : t('Verknüpften Fall öffnen', 'Open linked case')}
            >
              <Icon icon={FolderOpen} size="sm" />
              {caseName === undefined ? t('Verknüpfter Fall', 'Linked case') : caseName === null ? t('Fall nicht mehr vorhanden', 'case no longer exists') : <><span className="ui-mono">{caseName.caseNo}</span><span className="ui-truncate">{caseName.title}</span></>}
              {caseName?.archived && <span className="ui-faint">{t('archiviert', 'archived')}</span>}
            </button>
          )}
          <span className="ui-spacer" />
          {by && <span className="ad-src" title={t(`Adresse von ${geoProviderName(s.provider)}`, `Address from ${geoProviderName(s.provider)}`)}>{by}</span>}
        </div>
        {s.note && <p className="ad-saved-note">{s.note}</p>}
      </div>
      <div className="ad-saved-actions">
        <IconButton size="sm" icon={Pencil} label={t('Bezeichnung und Notiz bearbeiten', 'Edit label and note')} onClick={() => openDialog({ kind: 'edit', saved: s })} />
        <IconButton size="sm" icon={FolderPlus} label={t('Zur Fallakte …', 'To case file …')} onClick={() => openDialog({ kind: 'case', hit: savedToHit(s) })} />
        <IconButton size="sm" icon={Trash2} danger label={t('Entfernen (Strg+Z stellt wieder her)', 'Remove (Ctrl+Z restores)')} onClick={() => void remove(s, t)} />
      </div>
    </div>
  );
}

export function SavedList({ list }: { list: { items: SavedAddress[]; status: 'loading' | 'ok' | 'error'; error?: string; reload: () => void } }) {
  const t = useT();
  const text = useAddress((s) => s.savedText);
  const sort = useAddress((s) => s.savedSort);
  const hit = useAddress((s) => s.hit);
  const { items, status, error, reload } = list;
  const currentId = hit ? findSaved(hit, items)?.id : undefined;
  const caseIds = useMemo(() => [...new Set(items.map((s) => s.caseId).filter((x): x is string => !!x))], [items]);
  const names = useCaseNames(caseIds);
  const shown = useMemo(() => {
    const q = text.trim().toLowerCase();
    const hitList = q ? items.filter((s) => `${s.label} ${s.address} ${s.note ?? ''}`.toLowerCase().includes(q)) : items;
    return [...hitList].sort((a, b) => (sort === 'name' ? a.label.localeCompare(b.label) : b.updatedAt - a.updatedAt));
  }, [items, text, sort]);

  if (status === 'loading' && !items.length) return <LoadingState title={t('Gespeicherte Adressen werden gelesen', 'Reading saved addresses')} />;
  if (status === 'error' && !items.length) return <ErrorState title={t('Gespeicherte Adressen nicht lesbar', 'Saved addresses not readable')} detail={error} onRetry={reload} />;
  if (!items.length) {
    return (
      <EmptyState
        icon={Star} title={t('Noch keine gespeicherten Adressen', 'No saved addresses yet')}
        detail={t(
          'Adresse suchen und wählen, dann „Adresse speichern“. Gespeichert werden Anschrift, Koordinaten, eine eigene Bezeichnung, eine Notiz und auf Wunsch die Umkreissuche (Radius, Kategorien, Suchtext). Ein Klick hier öffnet die Adresse und startet die Suche mit frischen Daten erneut.',
          'Search for and choose an address, then “Save address”. Stored are the address, coordinates, your own label, a note and, if you like, the nearby search (radius, categories, search text). A click here opens the address and runs the search again with fresh data.',
        )}
        actions={<Button size="sm" icon={Search} onClick={() => useAddress.setState({ tab: 'nearby' })}>{t('Adresse suchen', 'Search address')}</Button>}
      />
    );
  }
  const caseName = (id: string | null | undefined) => (!id || names === null || names === 'error' ? undefined : names.get(id) ?? null);
  const rowMenu = (s: SavedAddress, e: React.MouseEvent) => openMenu(e, [
    { label: t('Öffnen und Umgebung suchen', 'Open and search nearby'), icon: MapPinned, run: () => void openSaved(s) },
    { label: t('Nur auf der Karte zeigen', 'Show on the map only'), icon: MapPin, run: () => void openSaved(s, false) },
    { separator: true },
    { label: t('Bearbeiten …', 'Edit …'), icon: Pencil, run: () => openDialog({ kind: 'edit', saved: s }) },
    { label: t('Zur Fallakte …', 'To case file …'), icon: FolderPlus, run: () => openDialog({ kind: 'case', hit: savedToHit(s) }) },
    ...(s.caseId ? [{ label: t('Verknüpften Fall öffnen', 'Open linked case'), icon: FolderOpen, run: () => openFile(s.caseId!) }] : []),
    { separator: true },
    { label: t('Entfernen', 'Remove'), icon: Trash2, danger: true, run: () => void remove(s, t) },
  ]);

  return (
    <div className="ad-saved" data-ad-saved>
      {items.length >= TOOLS_FROM && (
        <div className="ad-saved-bar">
          <SearchField value={text} onChange={(v) => useAddress.setState({ savedText: v })} label={t('Gespeicherte Adressen durchsuchen', 'Search saved addresses')} placeholder={t('Bezeichnung, Anschrift, Notiz', 'Label, address, note')} />
          <Segmented<'updated' | 'name'>
            size="sm" label={t('Sortierung', 'Sort')} value={sort} onChange={(v) => useAddress.setState({ savedSort: v })}
            options={[{ value: 'updated', label: t('Zuletzt', 'Recent') }, { value: 'name', label: t('Name', 'Name') }]}
          />
        </div>
      )}
      {status === 'error' && <p className="ad-note is-warn" role="alert">{t(`Neu laden fehlgeschlagen (${error ?? '–'}); die Liste zeigt den letzten Stand.`, `Reload failed (${error ?? '–'}); the list shows the last state.`)} <button type="button" className="ui-link" onClick={reload}>{t('Erneut versuchen', 'Try again')}</button></p>}
      <div className="ad-saved-body">
        {shown.length ? (
          <VirtualList
            className="ad-saved-list" items={shown} getId={(s) => s.id} estimate={84} label={t('Gespeicherte Adressen', 'Saved addresses')}
            onOpen={(s) => void openSaved(s)} onContextMenu={rowMenu}
            renderItem={(s) => <SavedRow s={s} current={s.id === currentId} caseName={caseName(s.caseId)} t={t} />}
          />
        ) : (
          <EmptyState compact title={t(`Keine gespeicherte Adresse passt zu „${text.trim()}“`, `No saved address matches “${text.trim()}”`)} actions={<Button size="sm" onClick={() => useAddress.setState({ savedText: '' })}>{t('Suche leeren', 'Clear search')}</Button>} />
        )}
      </div>
      <footer className="ad-results-foot">
        <span className="ui-mono">{text.trim() ? t(`${fmtNum(shown.length)} von ${fmtNum(items.length)} gespeicherten Adressen`, `${fmtNum(shown.length)} of ${fmtNum(items.length)} saved addresses`) : items.length === 1 ? t('1 gespeicherte Adresse', '1 saved address') : t(`${fmtNum(items.length)} gespeicherte Adressen`, `${fmtNum(items.length)} saved addresses`)}</span>
        <span className="ui-spacer" />
        <span className="ui-faint">{t('Eingabetaste öffnet und sucht erneut', 'Enter opens and searches again')}</span>
      </footer>
    </div>
  );
}
