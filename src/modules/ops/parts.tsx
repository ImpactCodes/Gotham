/** Bausteine für Operations-Fenster und Startseite: Uhr, Stadtwahl, Monitorwahl. */
import { useEffect, useMemo, useState } from 'react';
import { Building2, LocateFixed, Monitor } from 'lucide-react';
import { fmtNum, fmtUtc } from '@/core/format';
import { useT } from '@/core/i18n';
import { loadGazetteer, locate } from '@/core/parse';
import { isAbort } from '@/core/source';
import { Button, cx, Dialog, EmptyState, ErrorState, LoadingState, SearchField, useNow } from '@/ui';
import { geocode, MIN_QUERY_LENGTH, PROVIDER_NAME, providerNote, type GeocodeResult } from '@/modules/address/logic';
import type { OpsCity, OpsMonitor } from './logic';

/* ── Uhr: UTC und deutsche Ortszeit (wie in der Navigation) ─────────── */
const berlinTime = new Map<string, Intl.DateTimeFormat>();
function berlin(locale: string) {
  let f = berlinTime.get(locale);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short' });
    berlinTime.set(locale, f);
  }
  return f;
}
export function OpsClock() {
  const t = useT();
  const now = useNow(1000);
  const parts = berlin(t.locale).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return (
    <div className="ops-clock" role="group" aria-label={t('Uhrzeit', 'Time')}>
      <span><small>UTC</small>{fmtUtc(now)}</span>
      <span><small>DE {part('timeZoneName')}</small>{`${part('hour')}:${part('minute')}:${part('second')}`}</span>
    </div>
  );
}

/* ── Stadtwahl ────────────────────────────────────────────────────────── */
/** Priorisierte deutsche Städte aus Anforderung 08.3; Koordinaten aus dem lokalen Ortsverzeichnis (GeoNames) */
const PRIORITY_DE = ['Flensburg', 'Schleswig', 'Kiel', 'Lübeck', 'Hamburg', 'Bremen', 'Rostock', 'Hannover', 'Berlin', 'Frankfurt am Main', 'Köln', 'Düsseldorf', 'München', 'Stuttgart', 'Leipzig', 'Dresden'];

type Gazetteer = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ok'; cities: OpsCity[]; missing: string[] };

function usePriorityCities(): Gazetteer {
  const [state, setState] = useState<Gazetteer>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    loadGazetteer().then(
      () => {
        if (!alive) return;
        const cities: OpsCity[] = [];
        const missing: string[] = [];
        for (const name of PRIORITY_DE) {
          const hit = locate(name, { country: 'DE' });
          if (hit && hit.precision === 'city') cities.push({ name: name === 'Frankfurt am Main' ? 'Frankfurt' : name, lat: hit.lat, lon: hit.lon });
          else missing.push(name);
        }
        setState({ status: 'ok', cities, missing });
      },
      (e: unknown) => { if (alive) setState({ status: 'error', message: e instanceof Error ? e.message : String(e) }); },
    );
    return () => { alive = false; };
  }, []);
  return state;
}

const sameCity = (a: OpsCity, b: OpsCity) => a.name === b.name && Math.abs(a.lat - b.lat) < 0.01 && Math.abs(a.lon - b.lon) < 0.01;
export const cityText = (c: OpsCity) => `${c.name} · ${c.lat.toFixed(3)}, ${c.lon.toFixed(3)}`;

/** Auswahl der Stadt für das Layout CITY: priorisierte Städte oder freie Suche (Adresssuche der App, nur auf Eingabetaste) */
export function CityPicker({ value, onPick, onClose }: { value: OpsCity; onPick: (c: OpsCity) => void; onClose: () => void }) {
  const t = useT();
  const gaz = usePriorityCities();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<GeocodeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ctrl, setCtrl] = useState<AbortController | null>(null);
  useEffect(() => () => ctrl?.abort(), [ctrl]);

  const search = async (q: string) => {
    if (q.trim().length < MIN_QUERY_LENGTH || busy) return;
    ctrl?.abort();
    const c = new AbortController();
    setCtrl(c);
    setBusy(true);
    setError(null);
    try {
      setResult(await geocode(q, { signal: c.signal, limit: 8 }));
    } catch (e) {
      if (!isAbort(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const pick = (c: OpsCity) => { onPick(c); onClose(); };

  return (
    <Dialog title={t('Stadt für CITY wählen', 'Choose city for CITY')} icon={Building2} size="md" onClose={onClose}
      description={t(`Aktuell: ${cityText(value)}`, `Current: ${cityText(value)}`)}>
      <div className="ops-card-body" style={{ padding: 0 }}>
        <h4 className="ops-h4">{t('Priorisierte Städte (Anforderung 08.3)', 'Prioritised cities (requirement 08.3)')}</h4>
        {gaz.status === 'loading' && <LoadingState compact title={t('Ortsverzeichnis wird geladen', 'Loading gazetteer')} />}
        {gaz.status === 'error' && <ErrorState compact title={t('Ortsverzeichnis nicht geladen', 'Gazetteer not loaded')} detail={gaz.message} />}
        {gaz.status === 'ok' && (
          <>
            <div className="ops-cities" role="group" aria-label={t('Priorisierte Städte', 'Prioritised cities')}>
              {gaz.cities.map((c) => (
                <Button key={c.name} size="sm" active={sameCity(c, value)} onClick={() => pick(c)}>{c.name}</Button>
              ))}
            </div>
            <p className="ops-note">
              {t('Stadtmitte laut lokalem Ortsverzeichnis. Ortsdaten: GeoNames (CC BY 4.0), bearbeitet.', 'City centre from the local gazetteer. Place data: GeoNames (CC BY 4.0), edited.')}
              {gaz.missing.length > 0 && ` ${t(`Nicht im Verzeichnis: ${gaz.missing.join(', ')}.`, `Not in the gazetteer: ${gaz.missing.join(', ')}.`)}`}
            </p>
          </>
        )}

        <h4 className="ops-h4">{t('Andere Stadt suchen', 'Search another city')}</h4>
        <SearchField
          value={query} onChange={setQuery} onSubmit={(q) => void search(q)} loading={busy} autoFocus
          label={t('Ort suchen (Eingabetaste)', 'Search place (Enter)')} placeholder={t('Ort eingeben, Eingabetaste sucht …', 'Type a place, Enter searches …')}
        />
        <p className="ops-note">{t('Gesucht wird erst mit der Eingabetaste, über die Adresssuche der App (Geoapify mit Schlüssel, sonst Nominatim).', 'The search runs only on Enter, via the app’s address search (Geoapify with key, otherwise Nominatim).')}</p>
        {error && <ErrorState compact title={t('Suche fehlgeschlagen', 'Search failed')} detail={error} onRetry={() => void search(query)} />}
        {result && <CityHits result={result} onPick={pick} onRetry={() => void search(query)} />}
      </div>
    </Dialog>
  );
}

function CityHits({ result, onPick, onRetry }: { result: GeocodeResult; onPick: (c: OpsCity) => void; onRetry: () => void }) {
  const t = useT();
  if (result.status === 'invalid') return <p className="ops-note is-warn">{result.note ? t.bi(result.note) : t('Ungültige Eingabe', 'Invalid input')}</p>;
  if (result.status === 'error') {
    const detail = result.failures.map((f) => `${PROVIDER_NAME[f.provider]}: ${f.message}`).join(' · ');
    return <ErrorState compact title={t('Abruf fehlgeschlagen', 'Request failed')} detail={detail || undefined} onRetry={onRetry} />;
  }
  if (result.status === 'empty' || !result.hits.length) return <EmptyState compact title={t(`Keine Treffer für „${result.query}“`, `No results for “${result.query}”`)} detail={providerNote(result)} />;
  return (
    <>
      <ul className="ops-hits" aria-label={t('Treffer', 'Results')}>
        {result.hits.map((h) => (
          <li key={h.id}>
            <button type="button" onClick={() => onPick({ name: h.name ?? h.city ?? h.label.split(',')[0], lat: h.lat, lon: h.lon })}>
              <b>{h.label}</b>
              <span>{[h.kind, h.countryName ?? h.country, `${h.lat.toFixed(4)}, ${h.lon.toFixed(4)}`].filter(Boolean).join(' · ')}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="ops-note">
        {t(`Quelle: ${providerNote(result)}`, `Source: ${providerNote(result)}`)}
        {result.hits[0]?.attribution ? ` · ${result.hits[0].attribution}` : ''}
        {result.fromCache ? ` · ${t('aus dem Zwischenspeicher', 'from cache')}` : ''}
      </p>
    </>
  );
}

/* ── Monitorwahl ──────────────────────────────────────────────────────── */
export type MonitorState = { status: 'browser' } | { status: 'loading' } | { status: 'error'; message: string } | { status: 'ok'; list: OpsMonitor[] };

export const monitorLabel = (m: OpsMonitor, t: ReturnType<typeof useT>) =>
  `${t('Monitor', 'Monitor')} ${m.index + 1} · ${fmtNum(m.width)} × ${fmtNum(m.height)}${m.primary ? t(' · Hauptmonitor', ' · primary') : ''}`;

/** Monitore als maßstäbliches Schema; Klick oder Pfeiltasten wählen. `value` null = automatisch. */
export function MonitorPicker({ state, value, onChange, onRetry }: { state: MonitorState; value: number | null; onChange: (v: number | null) => void; onRetry: () => void }) {
  const t = useT();
  const layout = useMemo(() => {
    if (state.status !== 'ok' || !state.list.length) return null;
    const xs = state.list.flatMap((m) => [m.x, m.x + m.width]);
    const ys = state.list.flatMap((m) => [m.y, m.y + m.height]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return { x0, y0, w: x1 - x0 || 1, h: y1 - y0 || 1 };
  }, [state]);

  if (state.status === 'browser') {
    return (
      <p className="ops-note is-warn">
        {t('Im Browser öffnet sich ein neues Fenster, Vollbild dort mit F11. Monitorwahl und automatisches Vollbild gibt es nur in der Desktop-App.',
          'In the browser a new window opens, fullscreen there via F11. Monitor choice and automatic fullscreen exist only in the desktop app.')}
      </p>
    );
  }
  if (state.status === 'loading') return <LoadingState compact title={t('Monitore werden gelesen', 'Reading monitors')} />;
  if (state.status === 'error') return <ErrorState compact title={t('Monitore nicht gelesen', 'Monitors not read')} detail={state.message} onRetry={onRetry} />;
  if (!state.list.length || !layout) return <EmptyState compact icon={Monitor} title={t('Kein Monitor gemeldet', 'No monitor reported')} actions={<Button size="sm" onClick={onRetry}>{t('Erneut lesen', 'Read again')}</Button>} />;

  const options: (number | null)[] = [null, ...state.list.map((m) => m.index)];
  const onKey = (e: React.KeyboardEvent) => {
    const at = options.indexOf(value);
    const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? at - 1 : null;
    if (next === null) return;
    e.preventDefault();
    onChange(options[(next + options.length) % options.length]);
  };
  const auto = state.list.find((m) => !m.primary) ?? state.list[0];
  return (
    <div className="ops-col" style={{ gap: 'var(--sp-3)' }}>
      <div className="ops-monitors" role="radiogroup" aria-label={t('Monitor für den Operations Mode', 'Monitor for operations mode')} onKeyDown={onKey}>
        {state.list.map((m) => (
          <button
            key={m.index} type="button" role="radio" aria-checked={value === m.index} tabIndex={value === m.index || (value === null && m.index === 0) ? 0 : -1}
            className={cx('ops-monitor', m.primary && 'is-main')} aria-label={monitorLabel(m, t)} title={m.name ?? undefined}
            style={{
              left: `calc(${((m.x - layout.x0) / layout.w) * 100}% + 4px)`, top: `calc(${((m.y - layout.y0) / layout.h) * 100}% + 4px)`,
              width: `calc(${(m.width / layout.w) * 100}% - 8px)`, height: `calc(${(m.height / layout.h) * 100}% - 8px)`,
            }}
            onClick={() => onChange(m.index)}
          >
            <b>{m.index + 1}</b>
            <span>{fmtNum(m.width)} × {fmtNum(m.height)}</span>
          </button>
        ))}
      </div>
      <div className="ops-row">
        <Button size="sm" icon={LocateFixed} active={value === null} onClick={() => onChange(null)}>{t('Automatisch', 'Automatic')}</Button>
        <span className="ops-note">
          {value === null
            ? t(`Automatisch: ${monitorLabel(auto, t)}${state.list.length === 1 ? ' (nur ein Monitor angeschlossen)' : ''}`, `Automatic: ${monitorLabel(auto, t)}${state.list.length === 1 ? ' (only one monitor connected)' : ''}`)
            : state.list.find((m) => m.index === value) ? monitorLabel(state.list.find((m) => m.index === value)!, t) : t('Gewählter Monitor ist nicht mehr angeschlossen; es gilt „Automatisch“.', 'The chosen monitor is no longer connected; “Automatic” applies.')}
        </span>
      </div>
    </div>
  );
}
