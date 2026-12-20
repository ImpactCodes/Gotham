/**
 * Gemeinsame Bausteine der beiden Inspektoren (Flugzeug, Schiff): zweispaltiges Telemetrieraster mit Kennzeichnung
 * abgeleiteter und geschätzter Werte, Rohdatenblock, Hinweise und die eine Verlaufslinie auf der Karte.
 * Alle fremden Inhalte erscheinen als Text.
 */
import './inspector.css';
import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { create } from 'zustand';
import { bus } from '@/core/bus';
import { useT } from '@/core/i18n';
import { toast } from '@/core/store';
import type { Bi, GeoItem } from '@/core/types';
import { cx, Icon, Tooltip, type IconType } from '@/ui';

/* ── Telemetrieraster ─────────────────────────────────────────────────── */
export interface Cell {
  /** stabile Kennung, auch als `data-field` für Prüfungen */
  key: string;
  label: string;
  /** null, undefined, '' oder „–": Quelle liefert den Wert nicht */
  value: ReactNode | null | undefined;
  /** zweite Angabe klein dahinter, z. B. die Einheit des Anbieters neben der umgerechneten */
  sub?: string | null;
  wide?: boolean;
  /** plain: Text statt Messwert (weiß) · derived: aus anderen Angaben abgeleitet · estimated: geschätzt */
  tone?: 'default' | 'plain' | 'warn' | 'critical' | 'derived' | 'estimated';
  /** Marke neben der Beschriftung; ohne Angabe bei `derived` „abgeleitet", bei `estimated` „geschätzt" */
  tag?: string | null;
  /** Erklärung im Tooltip */
  hint?: string | null;
}

const missing = (v: ReactNode | null | undefined) => v === null || v === undefined || v === '' || v === '–';

/** Zweispaltiges Raster: kleine graue Beschriftung, grüner Monospace-Wert; fehlende Werte als „–". */
export function TelemetryCells({ cells, label }: { cells: Cell[]; label: string }) {
  const t = useT();
  return (
    <dl className="ui-telemetry tin-grid" aria-label={label}>
      {cells.map((c) => {
        const none = missing(c.value);
        const tag = c.tag ?? (c.tone === 'derived' ? t('abgeleitet', 'derived') : c.tone === 'estimated' ? t('geschätzt', 'estimated') : null);
        const body = (
          <div key={c.key} data-field={c.key} className={cx(c.wide && 'is-wide', none ? 'is-missing' : c.tone && c.tone !== 'default' && `is-${c.tone}`, c.hint && 'has-hint')} tabIndex={c.hint ? 0 : undefined}>
            <dt>{c.label}{tag && !none && <em>{tag}</em>}</dt>
            <dd className="ui-selectable">{none ? '–' : c.value}{!none && c.sub && <small> {c.sub}</small>}</dd>
          </div>
        );
        return c.hint ? <Tooltip key={c.key} content={c.hint} placement="top">{body}</Tooltip> : body;
      })}
    </dl>
  );
}

/* ── Abschnitt mit Überschrift ────────────────────────────────────────── */
export function Block({ title, icon, meta, actions, children }: { title: string; icon?: IconType; meta?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="tin-block">
      <header className="tin-block-head">
        {icon && <Icon icon={icon} size="sm" />}
        <h3>{title}</h3>
        {meta && <span className="tin-block-meta">{meta}</span>}
        <span className="ui-spacer" />
        {actions}
      </header>
      {children}
    </section>
  );
}

/* ── Hinweise der Logik ───────────────────────────────────────────────── */
export function Notes({ notes }: { notes: Bi[] }) {
  const t = useT();
  if (!notes.length) return null;
  return <ul className="tin-notes">{notes.map((n) => <li key={n.de}>{t.bi(n)}</li>)}</ul>;
}

/* ── Rohdaten ─────────────────────────────────────────────────────────── */
/** Unveränderter Datensatz als JSON-Text, zum Abgleich der Telemetrie mit der Rohantwort. */
export function RawBlock({ data, caption }: { data: unknown; caption: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  let text: string;
  try { text = JSON.stringify(data, null, 1) ?? ''; } catch { text = String(data); }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { toast('warn', t('Kopieren nicht möglich.', 'Could not copy.')); }
  };
  return (
    <div className="tin-raw">
      <div className="tin-raw-head">
        <span>{caption}</span>
        <button type="button" className="tin-raw-copy" onClick={() => void copy()}>
          <Icon icon={copied ? Check : Copy} size="sm" />{copied ? t('kopiert', 'copied') : t('kopieren', 'copy')}
        </button>
      </div>
      <pre className="ui-selectable" tabIndex={0} data-raw="">{text}</pre>
    </div>
  );
}

/* ── Verlauf auf der Karte ────────────────────────────────────────────── */
/**
 * Die Karte hat genau eine Ergebnisebene (`map:highlight`). Dieser Zustand merkt, wessen Verlauf sie gerade zeigt, damit
 * Flugzeug- und Schiffsfenster sich nicht gegenseitig überschreiben, ohne es anzuzeigen.
 */
export const useMapTrack = create<{ owner: string | null }>(() => ({ owner: null }));

export function showTrack(owner: string, item: GeoItem, title: string): void {
  useMapTrack.setState({ owner });
  bus.emit('map:highlight', { items: [item], title });
}
export function hideTrack(owner?: string): void {
  if (owner && useMapTrack.getState().owner !== owner) return;
  useMapTrack.setState({ owner: null });
  bus.emit('map:highlight', { items: [] });
}

/** Linie aus Verlaufspunkten; null bei weniger als zwei Punkten */
export function trackLine(points: { lon: number; lat: number }[]): GeoJSON.LineString | null {
  const coords = points.filter((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat)).map((p) => [p.lon, p.lat]);
  return coords.length >= 2 ? { type: 'LineString', coordinates: coords } : null;
}

/** „03:12:44 UTC" */
export const utcClock = (t: number) => `${new Date(t).toISOString().slice(11, 19)} UTC`;
/** „18.12. 03:12 UTC" */
export const utcStamp = (t: number) => { const s = new Date(t).toISOString(); return `${s.slice(8, 10)}.${s.slice(5, 7)}. ${s.slice(11, 16)} UTC`; };

/** Dauer in Worten: 45 s, 90 s, 2 min 30 s, 12 min, 4 h 10 min, 2 T 3 h. Unter zehn Minuten genau, darüber auf Minuten gerundet. */
export function durationText(sec: number | null | undefined, en = false): string {
  if (sec == null || !Number.isFinite(sec)) return '–';
  const s = Math.max(0, Math.round(sec));
  if (s < 120) return `${s} s`;
  if (s < 600 && s % 60) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${String(m % 60).padStart(2, '0')} min` : `${h} h`;
  return `${Math.floor(h / 24)} ${en ? 'd' : 'T'} ${h % 24} h`;
}
