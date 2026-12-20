/**
 * Bausteine, die Konfliktmonitor, Proteste und Deutschland-Ansicht gemeinsam nutzen: Art einer Angabe (Medien,
 * Forschung, amtlich, Nachschlagewerk), Herkunftszeile, Zustand je Quelle und Schalter für Kartenebenen.
 * Fremde Texte stehen immer als Text im DOM.
 */
import './conflict.css';
import { useState } from 'react';
import { Ban, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleSlash, Clock, ExternalLink, KeyRound, LoaderCircle, Lock, PowerOff, SkipForward, ZoomIn, type LucideIcon } from 'lucide-react';
import { openExternal, runCommand } from '@/core/actions';
import { fmtAgo, fmtDate, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { setLayer, useLayer } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { setCustom, useCustom, useSetting } from '@/core/settings';
import { openView } from '@/core/store';
import { cx, Icon, Tooltip, useNow } from '@/ui';
import { Glyph } from '@/modules/map/Glyph';
import { showState } from '@/modules/map/LayerMenu';
import { KIND_LABEL, type DataKind, type FetchStatus, type SourceRef } from './logic';

/* ── Art der Angabe ───────────────────────────────────────────────────── */
const KIND_SHORT: Record<DataKind, [string, string]> = {
  media: ['Medien', 'Media'], research: ['Forschung · zeitversetzt', 'Research · delayed'], official: ['Amtlich', 'Official'],
  reference: ['Nachschlagewerk', 'Reference'], derived: ['Abgeleitet', 'Derived'],
};
const KIND_EXPLAIN: Record<DataKind, [string, string]> = {
  media: ['Aktuelle Medienmeldung oder maschinell daraus kodiert; nicht geprüft.', 'Current media report or machine-coded from it; not verified.'],
  research: ['Kuratierter Forschungsdatensatz, erscheint mit Verzug von etwa ein bis zwei Monaten.', 'Curated research dataset, published with a delay of about one to two months.'],
  official: ['Angabe einer Behörde oder internationalen Organisation.', 'Information from an authority or an international organisation.'],
  reference: ['Nachschlagewerk, von Freiwilligen gepflegt (Wikidata, Wikipedia).', 'Reference work maintained by volunteers (Wikidata, Wikipedia).'],
  derived: ['Von GOTHAM aus mehreren Angaben zusammengesetzt.', 'Composed by GOTHAM from several pieces of information.'],
};

export function KindMark({ kind, short }: { kind: DataKind; short?: boolean }) {
  const t = useT();
  const label = t(...KIND_SHORT[kind]);
  return (
    <Tooltip content={`${t.bi(KIND_LABEL[kind])}: ${t(...KIND_EXPLAIN[kind])}`}>
      <span className={cx('cf-kind', `is-${kind}`)} tabIndex={0} aria-label={t.bi(KIND_LABEL[kind])}>{short ? label.split(' ·')[0] : label}</span>
    </Tooltip>
  );
}

/** Herkunft einer Angabe: Art, Quelle (Link), Datenstand und Abruf getrennt. */
export function FactMeta({ source, kind, asOf, fetchedAt, url, note }: { source: Pick<SourceRef, 'name' | 'homepage' | 'license'>; kind: DataKind; asOf: number | null; fetchedAt: number | null; url?: string | null; note?: string | null }) {
  const t = useT();
  const now = useNow(60_000);
  const link = url || source.homepage || null;
  return (
    <span className="cf-meta">
      <KindMark kind={kind} short />
      {link
        ? <button type="button" className="ui-link cf-meta-src" onClick={() => void openExternal(link)} title={source.license || undefined}>{source.name}<Icon icon={ExternalLink} size="sm" /></button>
        : <span className="cf-meta-src" title={source.license || undefined}>{source.name}</span>}
      {kind === 'media'
        ? <span title={t('Veröffentlichung der Meldung', 'Publication of the report')}>{t('veröffentlicht', 'published')} {asOf != null ? fmtDateTime(asOf) : <i>{t('ohne Datum', 'no date')}</i>}</span>
        : <span title={t('Stand der Daten (Ereignis, Veröffentlichung, Überarbeitung oder Jahr)', 'Data as of (event, publication, revision or year)')}>{t('Stand', 'As of')} {asOf != null ? fmtDate(asOf) : <i>{t('ohne Angabe', 'not given')}</i>}</span>}
      {fetchedAt != null && <span className="ui-faint" title={`${t('Abgerufen', 'Retrieved')} ${fmtDateTime(fetchedAt)}`}>{t('abgerufen', 'retrieved')} {fmtAgo(fetchedAt, Math.max(now, fetchedAt))}</span>}
      {note && <span className="cf-meta-note">{note}</span>}
    </span>
  );
}

/* ── Zustand je Quelle ────────────────────────────────────────────────── */
type State = FetchStatus['state'];
const STATE_ICON: Record<State, LucideIcon> = {
  ok: CircleCheck, empty: CircleSlash, error: CircleAlert, blocked: Ban, missing_secret: KeyRound, disabled: PowerOff, skipped: SkipForward,
};
export function stateLabel(s: State, t: ReturnType<typeof useT>): string {
  return {
    ok: t('Daten erhalten', 'Data received'), empty: t('Keine Treffer', 'No results'), error: t('Abruf fehlgeschlagen', 'Request failed'),
    blocked: t('Gesperrt', 'Blocked'), missing_secret: t('Nur mit Zugang (Schlüssel fehlt)', 'Access required (key missing)'),
    disabled: t('Nicht aktiv oder nur mit Zugang', 'Not active or access required'), skipped: t('Nicht abgefragt', 'Not requested'),
  }[s];
}
export const stateTone = (s: State) => (s === 'ok' ? 'ok' : s === 'error' ? 'error' : s === 'blocked' || s === 'missing_secret' || s === 'disabled' ? 'blocked' : 'muted');

/** Quellenname aus der Registrierung, sonst die Kennung (lokale Nachrichten, Verlauf) */
export function sourceName(id: string, t: ReturnType<typeof useT>): string {
  if (id === 'news') return t('Gespeicherte Nachrichten', 'Stored news');
  if (id === 'events') return t('Lokaler Verlauf', 'Local history');
  return registry.sources.get(id)?.name ?? id;
}

/** Öffnet den Quellenmanager (Schlüssel eintragen, Quelle einschalten). */
export const openSourceManager = () => { if (!runCommand('sources.open')) openView('sources'); };

/** Zustand aller Quellen einer Abfrage: getrennt „keine Treffer“, „Abruf fehlgeschlagen“, „gesperrt“, „nur mit Zugang“. */
export function SourceStates({ sources, compact }: { sources: readonly FetchStatus[]; compact?: boolean }) {
  const t = useT();
  const now = useNow(60_000);
  const needsSetup = sources.some((s) => s.state === 'missing_secret' || s.state === 'disabled');
  return (
    <div className={cx('cf-states', compact && 'is-compact')} role="list" aria-label={t('Zustand der Quellen', 'Source status')}>
      {sources.map((s) => {
        const tone = stateTone(s.state);
        const detail = [stateLabel(s.state, t), s.count ? t(`${fmtNum(s.count)} Einträge`, `${fmtNum(s.count)} entries`) : null, s.message, s.fetchedAt ? `${t('Abruf', 'Fetched')} ${fmtDateTime(s.fetchedAt)}` : null, s.stale ? t('aus dem Zwischenspeicher (veraltet)', 'from cache (stale)') : null].filter(Boolean).join(' · ');
        return (
          <Tooltip key={s.sourceId} content={detail}>
            <span role="listitem" tabIndex={0} className={cx('cf-state', `is-${tone}`, s.stale && 'is-stale')} data-source={s.sourceId} data-state={s.state}>
              <Icon icon={s.stale ? Clock : STATE_ICON[s.state]} size="sm" />
              <span className="cf-state-name">{sourceName(s.sourceId, t)}</span>
              <span className="cf-state-val">
                {s.state === 'ok' ? fmtNum(s.count) : s.state === 'empty' ? '0' : compact ? stateLabel(s.state, t).split(' (')[0] : stateLabel(s.state, t)}
                {s.state === 'ok' && s.fetchedAt && !compact ? <em> · {fmtAgo(s.fetchedAt, Math.max(now, s.fetchedAt))}</em> : null}
              </span>
            </span>
          </Tooltip>
        );
      })}
      {needsSetup && !compact && (
        <button type="button" className="ui-link cf-states-setup" onClick={openSourceManager}>{t('Zugänge im Quellenmanager', 'Access in the source manager')}</button>
      )}
    </div>
  );
}

/**
 * Kurzfassung in einer Zeile („3 mit Daten · 1 fehlgeschlagen · 2 nur mit Zugang“), aufklappbar zur vollen Liste.
 * Fehlgeschlagene Quellen bleiben auch zugeklappt einzeln sichtbar.
 */
export function SourceSummary({ sources }: { sources: readonly FetchStatus[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const n = (f: (s: FetchStatus) => boolean) => sources.filter(f).length;
  const ok = n((s) => s.state === 'ok'), empty = n((s) => s.state === 'empty'), failed = sources.filter((s) => s.state === 'error' || s.state === 'blocked');
  const access = n((s) => s.state === 'missing_secret' || s.state === 'disabled'), skipped = n((s) => s.state === 'skipped');
  const parts = [
    ok && t(`${ok} mit Daten`, `${ok} with data`), empty && t(`${empty} ohne Treffer`, `${empty} without results`), failed.length && t(`${failed.length} fehlgeschlagen`, `${failed.length} failed`),
    access && t(`${access} nur mit Zugang oder aus`, `${access} access required or off`), skipped && t(`${skipped} nicht abgefragt`, `${skipped} not requested`),
  ].filter(Boolean);
  return (
    <div className="cf-sum" data-open={open}>
      <button type="button" className="cf-sum-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon icon={open ? ChevronDown : ChevronRight} size="sm" />
        <span className="cf-label">{t('Quellen', 'Sources')}</span>
        <span className={cx('cf-sum-text', failed.length > 0 && 'is-error')}>{parts.join(' · ') || t('keine', 'none')}</span>
      </button>
      {open ? <SourceStates sources={sources} /> : failed.length > 0 && <SourceStates compact sources={failed} />}
    </div>
  );
}

/* ── Schalter für Kartenebenen ────────────────────────────────────────── */
/** Chip mit Zustand und Zähler sichtbar/gesamt; schaltet die Ebene der gemeinsamen Karte. */
export function LayerChip({ id, label }: { id: string; label?: string }) {
  const t = useT();
  const now = useNow(30_000);
  const active = useSetting('map.activeLayers');
  const st = useLayer(id);
  const def = registry.layers.get(id);
  if (!def) return null;
  const on = active.includes(id);
  const shown = showState(def, st, on, now, t);
  const busy = shown.status === 'loading';
  const name = label ?? t.bi(def);
  const tip = [name, shown.label, shown.reason, on && st.fetchedAt ? `${t('Abruf', 'Fetched')} ${fmtDateTime(st.fetchedAt)}` : null, t.bi(def.coverage)].filter(Boolean).join(' · ');
  return (
    <Tooltip content={tip}>
      <button
        type="button" aria-pressed={on} className={cx('cf-layer', on && 'is-on', `is-${shown.status}`)} data-layer={id}
        onClick={() => setLayer(id, !on)}
      >
        <Glyph name={def.icon} color={on ? def.color : undefined} />
        <span className="cf-layer-name">{name}</span>
        {busy ? <Icon icon={LoaderCircle} size="sm" className="ui-spin" />
          : shown.status === 'error' ? <Icon icon={CircleAlert} size="sm" />
          : shown.status === 'blocked' ? <Icon icon={Lock} size="sm" />
          : shown.status === 'zoom' ? <Icon icon={ZoomIn} size="sm" />
          : shown.status === 'stale' ? <Icon icon={Clock} size="sm" />
          : null}
        {on && (shown.status === 'ok' || shown.status === 'empty' || shown.status === 'stale') && <b className="cf-layer-count">{fmtNum(st.visible)}/{fmtNum(st.total)}</b>}
      </button>
    </Tooltip>
  );
}

/** Kurze Namen für Chips; der volle Name der Ebene steht im Tooltip */
export function LayerChips({ ids, label, labels }: { ids: readonly string[]; label: string; labels?: Record<string, string> }) {
  return <div className="cf-layers" role="group" aria-label={label}>{ids.filter((id) => registry.layers.has(id)).map((id) => <LayerChip key={id} id={id} label={labels?.[id]} />)}</div>;
}

/** Ein- und ausklappbarer Block mit Ebenen-Schaltern; Zustand je Ansicht in den Einstellungen der Oberfläche */
export function LayerBlock({ scope, ids, labels, hint, defaultOpen = true }: { scope: string; ids: readonly string[]; labels?: Record<string, string>; hint?: string; defaultOpen?: boolean }) {
  const t = useT();
  const open = useCustom<boolean>(`${scope}.ui.layersOpen`, defaultOpen);
  const active = useSetting('map.activeLayers');
  const on = ids.filter((id) => active.includes(id)).length;
  return (
    <div className="cf-maplayers" data-open={open}>
      <button type="button" className="cf-maplayers-head" aria-expanded={open} onClick={() => setCustom(`${scope}.ui.layersOpen`, !open)}>
        <Icon icon={open ? ChevronDown : ChevronRight} size="sm" />
        <span className="cf-label">{t('Kartenebenen', 'Map layers')} · {on} {t('aktiv', 'active')}</span>
        {hint && open && <span className="cf-maplayers-hint">{hint}</span>}
      </button>
      {open && <LayerChips ids={ids} labels={labels} label={t('Kartenebenen', 'Map layers')} />}
    </div>
  );
}

/* ── kleine Hilfen ────────────────────────────────────────────────────── */
/** Zeitspanne zweier Daten als Text */
export const spanText = (from: number | null | undefined, to: number | null | undefined) =>
  from != null && to != null ? `${fmtDate(from)} – ${fmtDate(to)}` : from != null ? `${fmtDate(from)} –` : to != null ? `– ${fmtDate(to)}` : '–';
