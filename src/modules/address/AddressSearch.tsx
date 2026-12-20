/**
 * Adress- und Umgebungssuche (Anforderung 16, AK 18) für die Ansicht `address` und das Panel `address`.
 *
 * Ablauf: Adresse suchen (nur auf Eingabetaste) → bei Namensvettern aus der Liste wählen → Karte fliegt hin → Radius und
 * Kategorien → Umgebung suchen. Ergebnisse mit Anbieter je Ort; Overpass-Ausfall und fehlender Geoapify-Schlüssel sind
 * eigene Zustände mit Einrichtungshinweis. Verzeichnisse nur als Links in den Standardbrowser, nie abgerufen.
 * U19: Adresse speichern (Bereich „Gespeichert“) und samt der sichtbaren Orte der Umkreissuche in eine Fallakte übernehmen.
 */
import './address.css';
import { useMemo, useState, type ReactNode } from 'react';
import {
  BookUser, CircleAlert, Crosshair, ExternalLink, FolderPlus, Globe, KeyRound, LocateFixed, MapPin, MapPinned, Phone, RefreshCw, Search, ShieldCheck, Star,
  Users, X,
} from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { failLabel, useSource } from '@/core/source';
import { openView } from '@/core/store';
import {
  Badge, Button, Checkbox, cx, EmptyState, ErrorState, Icon, IconButton, LoadingState, MultiSelect, NumberInput, SearchField,
  Segmented, SetupNotice, Tabs, TextInput, Tooltip, VirtualList,
} from '@/ui';
import { KeyDialog } from '@/modules/economy/KeyDialog';
import { keySetupFor } from '@/modules/economy/keys';
import {
  BUSINESSES, categoryLabel, directoryLinks, FAILURE_TEXT, failureText, isPoiCategory, LICENSED_DIRECTORIES_NOTE, MAX_RADIUS_M, MIN_RADIUS_M,
  POI_CATEGORIES, PROVIDER_NAME, providerNote, PUBLIC_FACILITIES, RADII, findSaved, useSavedAddresses, type AddressHit, type GeocodeResult,
  type NearbyResult, type Place, type PoiCategory, type PoiFailure, type ProviderRun, type SavedAddress,
} from './logic';
import { AddressDialogs } from './dialogs';
import { CATEGORY_ICON, distanceText, providerLabel, providerShort, radiusText } from './parts';
import { SavedList } from './SavedList';
import {
  cancelNearby, clearCenter, focusPlace, getCategories, nearbyBelongsTo, openDialog, openPlace, pickHit, placeMatches, searchAddress, searchNearby,
  setCategories, setRadius, takeMapCenter, useAddress, type AddressTab,
} from './state';

type T = ReturnType<typeof useT>;

/* ── Geoapify einrichten ──────────────────────────────────────────────── */
function useGeoapify(): { missing: boolean; disabled: boolean; open: () => void; dialog: ReactNode } {
  const t = useT();
  const src = useSource('geoapify');
  const [on, setOn] = useState(false);
  const setup = on ? keySetupFor('geoapify', t('Adress- und Umgebungssuche über Geoapify (zuverlässiger als Overpass)', 'Address and nearby search via Geoapify (more reliable than Overpass)')) : null;
  return {
    missing: !!src?.missingSecrets.length, disabled: !!src && !src.enabled && !src.missingSecrets.length, open: () => setOn(true),
    dialog: setup ? <KeyDialog setup={setup} onClose={() => setOn(false)} /> : null,
  };
}

/* ── Treffer der Adresssuche ──────────────────────────────────────────── */
function HitRow({ hit, selected, t }: { hit: AddressHit; selected: boolean; t: T }) {
  const where = [hit.postcode && hit.city ? `${hit.postcode} ${hit.city}` : hit.city, hit.region, hit.countryName ?? hit.country].filter(Boolean).join(' · ');
  return (
    <button type="button" className={cx('ad-hit', selected && 'is-selected')} aria-pressed={selected} onClick={() => pickHit(hit)}>
      <Icon icon={MapPin} size="sm" />
      <span className="ad-hit-text">
        <span className="ad-hit-label">{hit.label}</span>
        <span className="ad-hit-meta">{[hit.kind, where].filter(Boolean).join(' · ')}{hit.kind || where ? ' · ' : ''}<span className="ui-mono">{hit.lat.toFixed(5)}, {hit.lon.toFixed(5)}</span></span>
      </span>
      {selected && <Badge tone="accent">{t('gewählt', 'chosen')}</Badge>}
    </button>
  );
}

function GeoResult({ geo, error, geoapify }: { geo: GeocodeResult | null; error: string | null; geoapify: ReturnType<typeof useGeoapify> }) {
  const t = useT();
  const selected = useAddress((s) => s.selectedHit);
  const [showAll, setShowAll] = useState(false);
  if (error) return <ErrorState compact title={t('Adresssuche fehlgeschlagen', 'Address search failed')} detail={error} onRetry={() => void searchAddress()} />;
  if (!geo) return null;
  if (geo.status === 'invalid') return <p className="ad-note is-warn">{geo.note ? t.bi(geo.note) : t('Eingabe ungültig.', 'Invalid input.')}</p>;
  if (geo.status === 'error') {
    return (
      <ErrorState
        compact title={t('Kein Anbieter hat geantwortet', 'No provider answered')}
        detail={geo.failures.map((f) => `${PROVIDER_NAME[f.provider]}: ${failLabel(f.kind)}${f.status ? ` (HTTP ${f.status})` : ''}${f.retryAt ? t(`, nächster Versuch ab ${fmtDateTime(f.retryAt)}`, `, next attempt from ${fmtDateTime(f.retryAt)}`) : ''}`).join(' · ')}
        onRetry={() => void searchAddress()}
      />
    );
  }
  const skippedGeoapify = geo.skipped.find((s) => s.provider === 'geoapify');
  const footer = (
    <p className="ad-provider">
      {t('Anbieter:', 'Provider:')} {providerNote(geo)}{geo.fromCache ? t(' · aus dem Zwischenspeicher', ' · from cache') : ''}
      {geo.fetchedAt ? <> · {t('abgerufen', 'retrieved')} {fmtDateTime(geo.fetchedAt)}</> : null}
      {geo.stale && <Badge tone="warn">{t('Veraltet', 'Stale')}</Badge>}
      {skippedGeoapify && (
        <Tooltip content={t.bi(skippedGeoapify.reason)}>
          <button type="button" className="ui-link" onClick={geoapify.open}><Icon icon={KeyRound} size="sm" />{t('Geoapify übersprungen', 'Geoapify skipped')}</button>
        </Tooltip>
      )}
    </p>
  );
  if (geo.status === 'empty') {
    return <>{<EmptyState compact title={t(`Keine Treffer für „${geo.query}“`, `No results for “${geo.query}”`)} detail={geo.filtered ? t(`${geo.filtered} Treffer lagen außerhalb von Deutschland.`, `${geo.filtered} results were outside Germany.`) : undefined} />}{footer}</>;
  }
  const chosen = geo.hits.find((h) => h.id === selected);
  const list = chosen && !showAll ? [chosen] : geo.hits;
  return (
    <div className="ad-hits">
      {geo.ambiguous && (!chosen || showAll) && (
        <p className="ad-note is-warn" role="status">
          <Icon icon={Users} size="sm" />
          {t(`Mehrere gleichnamige Orte (${geo.namesakes.join(', ')}). Bitte den richtigen wählen; es wird nichts automatisch festgelegt.`, `Several places with the same name (${geo.namesakes.join(', ')}). Please choose the right one; nothing is chosen automatically.`)}
        </p>
      )}
      <div className="ad-hit-list" role="list">{list.map((h) => <div role="listitem" key={h.id}><HitRow hit={h} selected={h.id === selected} t={t} /></div>)}</div>
      {chosen && geo.hits.length > 1 && (
        <button type="button" className="ui-link ad-more" onClick={() => setShowAll(!showAll)}>
          {showAll ? t('Nur die gewählte Adresse zeigen', 'Show only the chosen address') : t(`Alle ${geo.hits.length} Treffer zeigen`, `Show all ${geo.hits.length} results`)}
        </button>
      )}
      {footer}
    </div>
  );
}

/* ── Radius und Kategorien ────────────────────────────────────────────── */
function RadiusPicker() {
  const t = useT();
  const { radius, customRadius } = useAddress();
  const options = [...RADII.map((r) => ({ value: String(r), label: radiusText(r) })), { value: 'custom', label: t('Eigener', 'Custom') }];
  const value = customRadius || !(RADII as readonly number[]).includes(radius) ? 'custom' : String(radius);
  return (
    <div className="ad-radius">
      <Segmented size="sm" variant="chips" label={t('Radius', 'Radius')} value={value} options={options} onChange={(v) => (v === 'custom' ? setRadius(radius, true) : setRadius(Number(v)))} />
      {value === 'custom' && (
        <NumberInput
          aria-label={t('Eigener Radius in Metern', 'Custom radius in metres')} value={radius} min={MIN_RADIUS_M} max={MAX_RADIUS_M} step={50} unit="m"
          onChange={(v) => { if (v != null) setRadius(v, true); }}
        />
      )}
    </div>
  );
}

function CategoryPicker() {
  const t = useT();
  useSetting('address.categories'); // neu zeichnen bei Änderung
  const cats = getCategories();
  const options = POI_CATEGORIES.map((c) => ({ value: c.id, label: t.bi(c), icon: CATEGORY_ICON[c.id], group: c.kind === 'public' ? t('Öffentliche Einrichtungen', 'Public facilities') : c.kind === 'business' ? t('Gewerbe', 'Businesses') : c.kind === 'transport' ? t('Verkehr', 'Transport') : t('Kameras', 'Cameras') }));
  const preset = (list: PoiCategory[]) => setCategories(list);
  const same = (a: PoiCategory[], b: PoiCategory[]) => a.length === b.length && a.every((x) => b.includes(x));
  return (
    <div className="ad-cats">
      <MultiSelect size="sm" label={t('Kategorien', 'Categories')} value={cats} options={options} onChange={(v) => setCategories(v.filter(isPoiCategory))} placeholder={t('Kategorien wählen', 'Choose categories')} />
      <div className="ad-presets" role="group" aria-label={t('Vorauswahl', 'Presets')}>
        <Button size="sm" variant="ghost" active={same(cats, PUBLIC_FACILITIES)} onClick={() => preset(PUBLIC_FACILITIES)}>{t('Einrichtungen', 'Facilities')}</Button>
        <Button size="sm" variant="ghost" active={same(cats, BUSINESSES)} onClick={() => preset(BUSINESSES)}>{t('Gewerbe', 'Businesses')}</Button>
        <Button size="sm" variant="ghost" active={same(cats, POI_CATEGORIES.map((c) => c.id))} onClick={() => preset(POI_CATEGORIES.map((c) => c.id))}>{t('Alle 15', 'All 15')}</Button>
      </div>
    </div>
  );
}

/* ── Ergebnis der Umgebungssuche ──────────────────────────────────────── */
/**
 * Zusatzangaben eines Laufs, soweit die Logik sie liefert (Ausweichkette mehrerer Overpass-Instanzen, Teilersatz über
 * Photon, Zwischenspeicher). Bewusst lose gelesen, damit die Anzeige auch ohne diese Felder funktioniert.
 */
type RunExtra = { label?: { de: string; en: string }; host?: string; partial?: boolean; fromCache?: boolean; tried?: { host: string; status: string; failure?: PoiFailure; status_http?: number; reason?: { de: string; en: string } }[] };

function RunLine({ run, t }: { run: ProviderRun; t: T }) {
  const x = run as ProviderRun & RunExtra;
  const cats = run.categories.map(categoryLabel).join(', ');
  const tone = run.status === 'error' ? 'is-error' : run.status === 'skipped' ? 'is-skipped' : run.status === 'empty' ? 'is-empty' : 'is-ok';
  const text = run.status === 'ok' ? t(`${fmtNum(run.count)} Treffer${run.limitReached ? ' (Höchstzahl erreicht, es kann mehr geben)' : ''}`, `${fmtNum(run.count)} results${run.limitReached ? ' (limit reached, there may be more)' : ''}`)
    : run.status === 'empty' ? t('geantwortet, keine Treffer', 'answered, no results')
    : run.status === 'skipped' ? (run.reason ? t.bi(run.reason) : t('übersprungen', 'skipped'))
    : run.failure ? t.bi(failureText(run.failure, run.retryAt)) : t('ausgefallen', 'failed');
  const failedHosts = (x.tried ?? []).filter((a) => a.status !== 'ok');
  return (
    <li className={cx('ad-run', tone)}>
      <span className="ad-run-name">{x.label ? t.bi(x.label) : providerLabel(run.provider)}{run.fallbackFrom ? t(' (Ausweichweg)', ' (fallback)') : ''}</span>
      <span className="ad-run-text">
        {text}{run.attempts && run.attempts > 1 ? t(` · ${run.attempts} Versuche`, ` · ${run.attempts} attempts`) : ''}
        {x.partial && <Badge tone="warn">{t('Teilergebnis', 'partial')}</Badge>}
        {x.fromCache && <span className="ui-faint">{t(' · aus dem Zwischenspeicher', ' · from cache')}</span>}
      </span>
      <Tooltip content={cats}><span className="ad-run-cats ui-mono" tabIndex={0}>{t(`${run.categories.length} Kat.`, `${run.categories.length} cat.`)}</span></Tooltip>
      {failedHosts.length > 0 && (
        <ul className="ad-tried">
          {failedHosts.map((a, i) => (
            <li key={`${a.host}-${i}`} className="ui-mono">
              {a.host}: {a.reason ? t.bi(a.reason) : a.failure ? t.bi(FAILURE_TEXT[a.failure]) : t('ausgefallen', 'failed')}{a.status_http ? ` (HTTP ${a.status_http})` : ''}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function PlaceRow({ p, active, t }: { p: Place; active: boolean; t: T }) {
  return (
    <div className={cx('ad-place', active && 'is-active')}>
      <Icon icon={CATEGORY_ICON[p.category]} size="sm" className="ad-place-icon" />
      <div className="ad-place-main">
        <div className="ad-place-head">
          <span className={cx('ad-place-name', !p.name && 'is-unnamed')}>{p.name ?? t('ohne Namen', 'unnamed')}</span>
          <span className="ad-place-dist ui-mono">{distanceText(p.distanceM)}</span>
        </div>
        <div className="ad-place-meta">
          <span>{categoryLabel(p.category)}</span>
          {p.address && <span className="ui-truncate">{p.address}</span>}
        </div>
        <div className="ad-place-extra">
          {p.openingHours && <span className="ad-chip ui-mono" title={p.openingHours}>{p.openingHours}</span>}
          {p.website && <span className="ad-chip"><Icon icon={Globe} size="sm" />{t('Website', 'Website')}</span>}
          {p.phone && <span className="ad-chip"><Icon icon={Phone} size="sm" />{t('Telefon', 'Phone')}</span>}
          <span className="ui-spacer" />
          <span className="ad-src">{providerShort(p.provider)}</span>
          {p.stale && <Badge tone="warn">{t('Veraltet', 'Stale')}</Badge>}
        </div>
      </div>
    </div>
  );
}

function NearbyResults({ near, geoapify }: { near: NearbyResult; geoapify: ReturnType<typeof useGeoapify> }) {
  const t = useT();
  const { filterCats, filterText, sort, activePlace, hit } = useAddress();
  const ownHit = hit && nearbyBelongsTo(near, hit) ? hit : null;
  const shown = useMemo(() => {
    const list = near.places.filter((p) => placeMatches(p, filterCats, filterText));
    return sort === 'name' ? [...list].sort((a, b) => (a.name ?? '\uffff').localeCompare(b.name ?? '\uffff')) : list;
  }, [near, filterCats, filterText, sort]);
  const overpassDown = near.runs.find((r) => r.provider === 'overpass' && r.status === 'error');
  const geoSkipped = near.runs.find((r) => r.provider === 'geoapify' && r.status === 'skipped');
  const truncated = Object.values(near.truncated).reduce((a, b) => a + (b ?? 0), 0);
  const failedCats = [...new Set(near.failures.flatMap((f) => f.categories))];
  // `subset` (Teilergebnis über einen Ersatzanbieter) liefert die Logik nur in neueren Ständen; lose gelesen
  const subset = ((near as NearbyResult & { subset?: PoiCategory[] }).subset ?? []).filter(isPoiCategory);
  const catOptions = near.categories.map((c) => ({ value: c, label: `${categoryLabel(c)} (${near.counts[c] ?? 0})`, icon: CATEGORY_ICON[c] }));

  const setupHint = (geoSkipped || overpassDown) && geoapify.missing && (
    <SetupNotice
      compact title={t('Mit Geoapify-Schlüssel zuverlässiger', 'More reliable with a Geoapify key')} provider="Geoapify GmbH"
      cost={t('kostenloser Schlüssel, GOTHAM begrenzt auf 1.000 Abrufe am Tag', 'free key, GOTHAM limits to 1,000 requests a day')}
      steps={[]} onSetup={geoapify.open}
    />
  );

  let body: ReactNode;
  if (near.status === 'error') {
    body = (
      <ErrorState
        title={overpassDown ? t('Overpass nicht verfügbar', 'Overpass unavailable') : t('Umgebungssuche fehlgeschlagen', 'Nearby search failed')}
        detail={<>{near.failures.map((f) => `${providerLabel(f.provider)}: ${t.bi(failureText(f.failure, f.retryAt))}`).join(' ')}{geoapify.missing ? t(' Ohne Geoapify-Schlüssel gibt es keinen Ausweichweg.', ' Without a Geoapify key there is no fallback.') : ''}</>}
        onRetry={() => void searchNearby()}
      />
    );
  } else if (near.status === 'empty') {
    body = <EmptyState title={t('Keine Treffer im Umkreis', 'No results in the radius')} detail={t(`Alle Anbieter haben geantwortet. Im Umkreis von ${radiusText(near.radiusM)} gibt es zu den gewählten Kategorien keinen Eintrag.`, `All providers answered. There is no entry for the chosen categories within ${radiusText(near.radiusM)}.`)} />;
  } else if (!shown.length) {
    body = <EmptyState compact title={t('Kein Ort passt zum Filter', 'No place matches the filter')} actions={<Button size="sm" onClick={() => useAddress.setState({ filterCats: [], filterText: '' })}>{t('Filter zurücksetzen', 'Reset filter')}</Button>} />;
  } else {
    body = (
      <VirtualList
        className="ad-places" items={shown} getId={(p) => p.id} estimate={62} label={t('Orte im Umkreis', 'Places nearby')}
        onOpen={(p) => { focusPlace(p); openPlace(p); }}
        renderItem={(p) => <PlaceRow p={p} active={p.id === activePlace} t={t} />}
      />
    );
  }

  return (
    <div className="ad-results">
      <ul className="ad-runs" aria-label={t('Anbieter dieser Suche', 'Providers of this search')}>{near.runs.map((r, i) => <RunLine key={`${r.provider}-${i}`} run={r} t={t} />)}</ul>
      {near.status === 'partial' && failedCats.length > 0 && (
        <p className="ad-note is-warn" role="alert">
          <Icon icon={CircleAlert} size="sm" />
          {t(`Teilergebnis: Für ${failedCats.map(categoryLabel).join(', ')} hat kein Anbieter geantwortet. Fehlende Orte heißen nicht, dass es dort keine gibt.`, `Partial result: no provider answered for ${failedCats.map(categoryLabel).join(', ')}. Missing places do not mean there are none.`)}
        </p>
      )}
      {subset.length > 0 && (
        <p className="ad-note is-warn" role="status">
          <Icon icon={CircleAlert} size="sm" />
          {t(
            `Nur Teilergebnis über Photon für ${subset.map(categoryLabel).join(', ')}: höchstens 50 nächste Orte je Kategorie und Abruf, nur Name und Anschrift; keine Overpass-Instanz erreichbar. Weitere Orte im Umkreis sind möglich.`,
            `Partial result via Photon only for ${subset.map(categoryLabel).join(', ')}: at most 50 nearest places per category and request, name and address only; no Overpass instance reachable. More places within the radius are possible.`,
          )}
        </p>
      )}
      {near.origin && (
        <p className="ad-origin-line" data-ad="origin">
          <span className="ui-caps ui-dim">{t('Herkunft', 'Origin')}</span>
          <span>{t.bi(near.origin.label)}</span>
          {near.origin.partial && <Badge tone="warn">{t('Teilergebnis', 'partial result')}</Badge>}
        </p>
      )}
      {setupHint}
      {near.places.length > 0 && (
        <div className="ad-filter">
          <SearchField value={filterText} onChange={(v) => useAddress.setState({ filterText: v })} label={t('Ergebnisse filtern', 'Filter results')} placeholder={t('Name, Adresse', 'Name, address')} />
          <MultiSelect size="sm" label={t('Kategorie', 'Category')} value={filterCats} options={catOptions} onChange={(v) => useAddress.setState({ filterCats: v.filter(isPoiCategory) })} placeholder={t('Alle Kategorien', 'All categories')} />
          <Segmented size="sm" label={t('Sortierung', 'Sort')} value={sort} onChange={(v) => useAddress.setState({ sort: v })} options={[{ value: 'distance', label: t('Nähe', 'Distance') }, { value: 'name', label: t('Name', 'Name') }]} />
        </div>
      )}
      <div className="ad-results-body">{body}</div>
      <footer className="ad-results-foot">
        {near.places.length > 0 && (
          <Button
            size="sm" icon={FolderPlus} disabled={!ownHit || !shown.length}
            tooltip={!ownHit ? t('Nur mit einer gesuchten Adresse als Mittelpunkt, nicht mit der Kartenmitte', 'Only with a searched address as origin, not with the map centre')
              : !shown.length ? t('Kein Ort passt zum Filter', 'No place matches the filter')
              : t(`Adresse und die ${fmtNum(shown.length)} sichtbaren Orte in eine Fallakte übernehmen`, `Add the address and the ${fmtNum(shown.length)} visible places to a case file`)}
            onClick={() => { if (ownHit) openDialog({ kind: 'case', hit: ownHit }); }}
          >
            {t(`Zur Fallakte (${fmtNum(shown.length)}) …`, `To case file (${fmtNum(shown.length)}) …`)}
          </Button>
        )}
        <span className="ui-mono">{t(`${fmtNum(shown.length)} von ${fmtNum(near.places.length)} Orten · ${radiusText(near.radiusM)}`, `${fmtNum(shown.length)} of ${fmtNum(near.places.length)} places · ${radiusText(near.radiusM)}`)}</span>
        {near.dropped.private > 0 && (
          <Tooltip content={t('Nicht öffentliche Einträge und Wohnhäuser ohne Gewerbemerkmal werden nicht gezeigt (Datenschutzregel).', 'Non-public entries and residential buildings without a business tag are not shown (privacy rule).')}>
            <span className="ad-foot-tag" tabIndex={0}><Icon icon={ShieldCheck} size="sm" />{t(`${near.dropped.private} privat ausgeblendet`, `${near.dropped.private} private hidden`)}</span>
          </Tooltip>
        )}
        {truncated > 0 && <span className="ad-foot-tag is-warn">{t(`${truncated} über der Höchstzahl je Kategorie weggelassen`, `${truncated} beyond the per-category limit omitted`)}</span>}
        <span className="ui-spacer" />
        <span className="ui-faint">{t('Entfernung selbst berechnet (Großkreis)', 'Distance computed locally (great circle)')}</span>
      </footer>
    </div>
  );
}

/* ── Verzeichnissuche ─────────────────────────────────────────────────── */
function Directories() {
  const t = useT();
  const { dirName, dirPlace } = useAddress();
  const links = directoryLinks(dirName, dirPlace);
  const kindLabel = (k: string) => (k === 'phonebook' ? t('Telefonbuch', 'Phone book') : k === 'business' ? t('Branchen und Firmen', 'Businesses and companies') : t('Amtliches Register', 'Official register'));
  return (
    <div className="ad-dir">
      <p className="ad-note">
        <Icon icon={ShieldCheck} size="sm" />
        {t('Die Links öffnen die Suche des Anbieters im Standardbrowser. GOTHAM ruft diese Verzeichnisse nicht ab, speichert nichts daraus und erstellt keine Personen- oder Einwohnerlisten.', 'The links open the provider search in your default browser. GOTHAM does not query these directories, stores nothing from them and creates no lists of persons or residents.')}
      </p>
      <div className="ad-dir-form">
        <label className="ad-dir-field"><span className="ui-caps">{t('Name oder Firma', 'Name or company')}</span><TextInput value={dirName} onChange={(v) => useAddress.setState({ dirName: v })} maxLength={120} /></label>
        <label className="ad-dir-field"><span className="ui-caps">{t('Ort (optional)', 'Place (optional)')}</span><TextInput value={dirPlace} onChange={(v) => useAddress.setState({ dirPlace: v })} maxLength={120} /></label>
      </div>
      {!dirName.trim() && <p className="ad-note">{t('Ohne Namen gibt es nur die Suchformulare der Register.', 'Without a name only the register search forms are available.')}</p>}
      <ul className="ad-dir-list">
        {links.map((l) => (
          <li key={l.id}>
            <div className="ad-dir-head">
              <strong>{l.label}</strong>
              <span className="ad-dir-kind">{kindLabel(l.kind)}</span>
              <span className="ui-spacer" />
              {!l.verified && <Tooltip content={t('Suchadresse nur aus der Dokumentation des Anbieters, nicht im Browser geprüft.', 'Search address from provider documentation only, not checked in a browser.')}><span className="ad-dir-unverified" tabIndex={0}>{t('ungeprüft', 'unverified')}</span></Tooltip>}
              <Button size="sm" icon={ExternalLink} onClick={() => void openExternal(l.url)}>{l.mode === 'form' ? t('Formular öffnen', 'Open form') : t('Im Browser suchen', 'Search in browser')}</Button>
            </div>
            <p className="ad-dir-note">{t.bi(l.note)}</p>
          </li>
        ))}
      </ul>
      <p className="ad-note">{t.bi(LICENSED_DIRECTORIES_NOTE)}</p>
    </div>
  );
}

/* ── Mittelpunkt mit Aktionen: speichern, zur Fallakte ────────────────── */
function Origin({ saved }: { saved: SavedAddress | undefined }) {
  const t = useT();
  const center = useAddress((s) => s.center);
  const hit = useAddress((s) => s.hit);
  const noHit = t('Nur für eine gesuchte Adresse, nicht für die Kartenmitte', 'Only for a searched address, not for the map centre');
  return (
    <div className="ad-origin-block">
      <div className={cx('ad-origin', !center && 'is-empty')}>
        <Icon icon={center ? LocateFixed : MapPin} size="sm" />
        <span className="ad-origin-text">
          {saved && <span className="ad-origin-saved"><Icon icon={Star} size="sm" className="ad-saved-star" />{saved.label}</span>}
          <span className="ui-truncate" title={center?.label}>{center ? center.label : t('Kein Mittelpunkt: Adresse wählen oder Kartenmitte nehmen.', 'No origin: choose an address or take the map centre.')}</span>
        </span>
        {center && <IconButton size="sm" icon={X} label={t('Mittelpunkt entfernen', 'Clear origin')} onClick={clearCenter} />}
      </div>
      {center && (
        <div className="ad-origin-actions" role="group" aria-label={t('Aktionen zur Adresse', 'Address actions')}>
          <Button
            size="sm" variant="ghost" icon={Star} className={cx('ad-save-btn', saved && 'is-saved')} disabled={!hit}
            tooltip={!hit ? noHit : saved ? t(`Gespeichert als „${saved.label}“: bearbeiten oder entfernen`, `Saved as “${saved.label}”: edit or remove`) : t('Adresse mit Bezeichnung, Notiz und Umkreissuche speichern', 'Save the address with label, note and nearby search')}
            onClick={() => { if (hit) openDialog(saved ? { kind: 'edit', saved } : { kind: 'save', hit }); }}
          >
            {saved ? t('Gespeichert', 'Saved') : t('Adresse speichern', 'Save address')}
          </Button>
          <Button
            size="sm" variant="ghost" icon={FolderPlus} disabled={!hit}
            tooltip={!hit ? noHit : t('Adresse (und gefundene Orte) in einen bestehenden oder neuen Fall übernehmen', 'Add the address (and the places found) to an existing or new case')}
            onClick={() => { if (hit) openDialog({ kind: 'case', hit }); }}
          >
            {t('Zur Fallakte …', 'To case file …')}
          </Button>
        </div>
      )}
    </div>
  );
}

/* ── Gesamtansicht ────────────────────────────────────────────────────── */
export function AddressSearch({ compact }: { compact?: boolean }) {
  const t = useT();
  const { query, onlyGermany, geocoding, geo, geoError, center, hit, searching, near, nearError, radius, tab } = useAddress();
  const geoapify = useGeoapify();
  const savedList = useSavedAddresses();
  const saved = hit ? findSaved(hit, savedList.items) : undefined;
  useSetting('address.categories');
  const cats = getCategories();

  return (
    <div className={cx('ad-root', compact && 'is-compact')}>
      <Tabs
        label={t('Bereiche der Adresssuche', 'Sections of the address search')} value={tab} onChange={(v) => useAddress.setState({ tab: v as AddressTab })}
        items={[
          { id: 'nearby', label: t('Adresssuche', 'Address search'), icon: MapPinned },
          { id: 'saved', label: t('Gespeichert', 'Saved'), icon: Star, count: savedList.items.length || undefined },
          { id: 'directory', label: t('Verzeichnisse', 'Directories'), icon: BookUser },
        ]}
      />
      {tab === 'directory' ? <div className="ad-scroll"><Directories /></div> : tab === 'saved' ? <SavedList list={savedList} /> : (
        <div className="ad-main">
          <div className="ad-controls">
            <div className="ad-search-row">
              <SearchField
                value={query} onChange={(v) => useAddress.setState({ query: v })} onSubmit={() => void searchAddress()} loading={geocoding}
                label={t('Adresse oder Ort suchen (Eingabetaste)', 'Search address or place (Enter)')} placeholder={t('Adresse oder Ort, Eingabetaste', 'Address or place, Enter')}
              />
              <Button icon={Search} variant="primary" loading={geocoding} disabled={query.trim().length < 3} tooltip={query.trim().length < 3 ? t('Mindestens 3 Zeichen', 'At least 3 characters') : undefined} onClick={() => void searchAddress()}>{t('Suchen', 'Search')}</Button>
            </div>
            <div className="ad-opt-row">
              <Checkbox checked={onlyGermany} onChange={(v) => useAddress.setState({ onlyGermany: v })} label={t('Nur Deutschland', 'Germany only')} />
              <span className="ui-spacer" />
              <Button size="sm" variant="ghost" icon={Crosshair} onClick={takeMapCenter}>{t('Kartenmitte als Mittelpunkt', 'Map centre as origin')}</Button>
            </div>
            <GeoResult geo={geo} error={geoError} geoapify={geoapify} />

            <Origin saved={saved} />
            <RadiusPicker />
            <CategoryPicker />
            <div className="ad-go-row">
              {searching
                ? <Button icon={X} onClick={cancelNearby}>{t('Abbrechen', 'Cancel')}</Button>
                : (
                  <Button
                    variant="primary" icon={RefreshCw} disabled={!center || !cats.length}
                    tooltip={!center ? t('Zuerst einen Mittelpunkt wählen', 'Choose an origin first') : !cats.length ? t('Mindestens eine Kategorie wählen', 'Choose at least one category') : undefined}
                    onClick={() => void searchNearby()}
                  >
                    {t(`Umgebung suchen (${radiusText(radius)}, ${cats.length} Kat.)`, `Search nearby (${radiusText(radius)}, ${cats.length} cat.)`)}
                  </Button>
                )}
              {geoapify.missing && (
                <Tooltip content={t('Ohne Schlüssel laufen alle Kategorien über Overpass, das oft ausgelastet ist.', 'Without a key all categories go through Overpass, which is often at capacity.')}>
                  <button type="button" className="ui-link ad-key-link" onClick={geoapify.open}><Icon icon={KeyRound} size="sm" />{t('Geoapify fehlt', 'Geoapify missing')}</button>
                </Tooltip>
              )}
              {geoapify.disabled && <button type="button" className="ui-link ad-key-link" onClick={() => openView('sources')}>{t('Geoapify abgeschaltet', 'Geoapify switched off')}</button>}
            </div>
          </div>
          <div className="ad-output">
            {nearError ? <ErrorState compact title={t('Umgebungssuche nicht gestartet', 'Nearby search not started')} detail={nearError} />
              : searching ? <LoadingState title={t('Umgebung wird abgefragt', 'Querying nearby')} detail={t('Overpass kann bei Last bis zu 30 Sekunden brauchen; bei Überlast folgt ein Versuch nach 4 Sekunden.', 'Overpass can take up to 30 seconds under load; when overloaded one retry follows after 4 seconds.')} />
              : near ? <NearbyResults near={near} geoapify={geoapify} />
              : (
                <div className="ad-intro">
                  <p>{t('Ergebnisse nennen Name, Kategorie, Entfernung, Adresse, Öffnungszeiten, Website und öffentlich angegebene geschäftliche Kontaktdaten, soweit der Anbieter sie führt. Private Einträge werden nicht gezeigt.', 'Results list name, category, distance, address, opening hours, website and publicly listed business contact details where the provider has them. Private entries are not shown.')}</p>
                  {near === null && geoapify.missing && <p className="ui-faint">{t('Hinweis: Ohne Geoapify-Schlüssel kommt alles aus OpenStreetMap über Overpass.', 'Note: without a Geoapify key everything comes from OpenStreetMap via Overpass.')}</p>}
                </div>
              )}
          </div>
        </div>
      )}
      {geoapify.dialog}
      <AddressDialogs />
    </div>
  );
}

