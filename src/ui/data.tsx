import { useEffect, useState, type ReactNode } from 'react';
import { Ban, CircleAlert, CircleCheck, CircleDashed, CircleHelp, CircleX, Clock, Copy, ExternalLink, FunctionSquare, Inbox, KeyRound, LoaderCircle, RefreshCw, Sparkles, Split as SplitIcon, WifiOff } from 'lucide-react';
import { fmtAgo, fmtDateTime, fmtNum, fmtTime } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { toast } from '@/core/store';
import type { Severity } from '@/core/types';
import { Button, Icon, IconButton, type IconType } from './controls';
import { clamp, cx } from './lib';
import { Tooltip } from './overlay';

/* ── Kleine Marken ─────────────────────────────────────────────────────── */
export type Tone = 'neutral' | 'accent' | 'live' | 'info' | 'warn' | 'critical' | 'ai';

export const Badge = ({ tone = 'neutral', icon, children, title, solid }: { tone?: Tone; icon?: IconType; children: ReactNode; title?: string; solid?: boolean }) => {
  const badge = <span className={cx('ui-badge', `is-${tone}`, solid && 'is-solid')}>{icon && <Icon icon={icon} size="sm" />}{children}</span>;
  return title ? <Tooltip content={title}>{badge}</Tooltip> : badge;
};

export interface StatusDotProps { tone: Tone; label: string; hideLabel?: boolean; /** nur bei wirklich laufender Verbindung */ pulse?: boolean }
export const StatusDot = ({ tone, label, hideLabel, pulse }: StatusDotProps) => (
  <span className={cx('ui-status', `is-${tone}`)} role={hideLabel ? 'img' : undefined} aria-label={hideLabel ? label : undefined} title={hideLabel ? label : undefined}>
    <i className={cx('ui-dot', pulse && 'is-live')} />{!hideLabel && label}
  </span>
);

export const severityLabel = (s: Severity) => [tr('Neutral', 'Neutral'), tr('Info', 'Info'), tr('Erhöht', 'Elevated'), tr('Hoch', 'High'), tr('Kritisch', 'Critical')][s];
/** Schweregrad als Balken plus Farbe: auch ohne Farbsehen unterscheidbar. */
export function SeverityMark({ level, hideLabel, label }: { level: Severity; hideLabel?: boolean; label?: string }) {
  useT();
  const text = label ?? severityLabel(level);
  return (
    <span className={cx('ui-sev', `is-${level}`)} role={hideLabel ? 'img' : undefined} aria-label={hideLabel ? text : undefined} title={hideLabel ? text : undefined}>
      <span className="ui-sev-bars" aria-hidden>{[1, 2, 3, 4].map((n) => <i key={n} className={n <= level ? 'is-on' : undefined} />)}</span>
      {!hideLabel && text}
    </span>
  );
}

export interface MeterProps { value: number; max: number; label: string; text?: string; /** Anteile, ab denen Warnung und Kritisch gelten */ warnAt?: number; critAt?: number; hideLabel?: boolean }
/** Verbrauch gegen Grenze: API-Kontingent, KI-Budget, Fortschritt. */
export function Meter({ value, max, label, text, warnAt = 0.75, critAt = 0.95, hideLabel }: MeterProps) {
  const share = max > 0 ? clamp(value / max, 0, 1) : 0;
  return (
    <div className={cx('ui-meter', share >= critAt ? 'is-critical' : share >= warnAt && 'is-warn')}>
      {!hideLabel && <span className="ui-meter-label">{label}</span>}
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-valuetext={text} className="ui-meter-bar"><i style={{ width: `${share * 100}%` }} /></div>
      <span className="ui-meter-text">{text ?? `${fmtNum(value)} / ${fmtNum(max)}`}</span>
    </div>
  );
}

/* ── Werte ─────────────────────────────────────────────────────────────── */
async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast('ok', tr('Kopiert', 'Copied'));
  } catch {
    toast('error', tr('Kopieren nicht möglich', 'Copy failed'));
  }
}
export const CopyButton = ({ value, label }: { value: string; label?: string }) => {
  const t = useT();
  return <IconButton icon={Copy} size="sm" label={label ?? t('Kopieren', 'Copy')} className="ui-copy" onClick={() => void copyText(value)} />;
};

export interface TelemetryItem {
  label: string;
  /** null/undefined: Quelle liefert den Wert nicht, es erscheint „–“ */
  value: ReactNode | null | undefined;
  unit?: string;
  /** über beide Spalten */
  wide?: boolean;
  tone?: 'default' | 'warn' | 'critical' | 'plain';
  title?: string;
}
/** Zweispaltiges Messwertraster der Inspektoren: kleine graue Beschriftung, grüner Monospace-Wert. */
export const TelemetryGrid = ({ items, label }: { items: TelemetryItem[]; label?: string }) => (
  <dl className="ui-telemetry" aria-label={label}>
    {items.map((i) => {
      const missing = i.value === null || i.value === undefined || i.value === '';
      return (
        <div key={i.label} className={cx(i.wide && 'is-wide', missing ? 'is-missing' : i.tone && `is-${i.tone}`)} title={i.title}>
          <dt>{i.label}</dt>
          <dd>{missing ? '–' : <>{i.value}{i.unit && <small> {i.unit}</small>}</>}</dd>
        </div>
      );
    })}
  </dl>
);

export interface KeyValueItem { label: string; value: ReactNode | null | undefined; mono?: boolean; /** Text für den Kopierknopf */ copy?: string }
/** Beschriftung links, Wert rechts. Für Stammdaten und Detailansichten. */
export const KeyValue = ({ items }: { items: KeyValueItem[] }) => (
  <dl className="ui-kv">
    {items.map((i) => (
      <div key={i.label}>
        <dt>{i.label}</dt>
        <dd className={i.mono ? 'is-mono' : undefined}>{i.value ?? <span className="ui-faint">–</span>}{i.copy && <CopyButton value={i.copy} />}</dd>
      </div>
    ))}
  </dl>
);

/* ── Zustände ──────────────────────────────────────────────────────────── */
export type StateKind = 'loading' | 'empty' | 'error' | 'offline' | 'blocked';
export interface StateViewProps {
  title?: string;
  detail?: ReactNode;
  icon?: IconType;
  onRetry?: () => void;
  retrying?: boolean;
  actions?: ReactNode;
  /** einzeilig, für schmale Flächen */
  compact?: boolean;
}

function StateView({ kind, title, detail, icon, onRetry, retrying, actions, compact }: StateViewProps & { kind: StateKind }) {
  const t = useT();
  const preset: Record<StateKind, [IconType, string]> = {
    loading: [LoaderCircle, t('Wird geladen', 'Loading')],
    empty: [Inbox, t('Keine Treffer', 'No results')],
    error: [CircleAlert, t('Abruf fehlgeschlagen', 'Request failed')],
    offline: [WifiOff, t('Keine Verbindung', 'Offline')],
    blocked: [Ban, t('Zugriff gesperrt', 'Access blocked')],
  };
  return (
    <div className={cx('ui-state', `is-${kind}`, compact && 'is-compact')} role={kind === 'error' || kind === 'blocked' ? 'alert' : 'status'}>
      <Icon icon={icon ?? preset[kind][0]} size={compact ? 'md' : 'xl'} className={kind === 'loading' ? 'ui-spin' : undefined} />
      <div className="ui-state-text">
        <strong>{title ?? preset[kind][1]}</strong>
        {detail && <p>{detail}</p>}
      </div>
      {(onRetry || actions) && (
        <div className="ui-state-actions">
          {onRetry && <Button size={compact ? 'sm' : 'md'} icon={RefreshCw} loading={retrying} onClick={onRetry}>{t('Erneut versuchen', 'Retry')}</Button>}
          {actions}
        </div>
      )}
    </div>
  );
}
export const LoadingState = (p: StateViewProps) => <StateView kind="loading" {...p} />;
/** Abruf war erfolgreich, es gibt nur nichts. Nie für Fehler verwenden. */
export const EmptyState = (p: StateViewProps) => <StateView kind="empty" {...p} />;
/** Abruf ist gescheitert: `detail` nennt den Grund (Zeitüberschreitung, HTTP 503). */
export const ErrorState = (p: StateViewProps) => <StateView kind="error" {...p} />;
export const OfflineState = (p: StateViewProps) => <StateView kind="offline" {...p} />;
/** Anbieter verweigert den Zugriff oder die Funktion ist hier nicht erlaubt. */
export const BlockedState = (p: StateViewProps) => <StateView kind="blocked" {...p} />;

/** Platzhalterzeilen, solange der erste Abruf läuft. */
export const Skeleton = ({ rows = 4 }: { rows?: number }) => (
  <div className="ui-skeleton" aria-hidden>{Array.from({ length: rows }, (_, i) => <i key={i} style={{ width: `${92 - ((i * 17) % 40)}%` }} />)}</div>
);

export interface SetupNoticeProps {
  /** Was nach der Einrichtung möglich ist */
  title: string;
  /** Anbieter, bei dem der Schlüssel zu holen ist */
  provider?: string;
  steps: ReactNode[];
  /** Kosten in Worten, etwa „kostenlos, 1.000 Abrufe am Tag“ */
  cost?: string;
  onSetup: () => void;
  setupLabel?: string;
  onDocs?: () => void;
  compact?: boolean;
}
/** Funktion ist da, es fehlt nur ein Schlüssel oder eine Einstellung. */
export function SetupNotice({ title, provider, steps, cost, onSetup, setupLabel, onDocs, compact }: SetupNoticeProps) {
  const t = useT();
  return (
    <div className={cx('ui-setup', compact && 'is-compact')} role="note">
      <header><Icon icon={KeyRound} /><strong>{title}</strong></header>
      {(provider || cost) && <p className="ui-setup-meta">{provider}{provider && cost && ' · '}{cost}</p>}
      {!compact && <ol>{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
      <div className="ui-state-actions">
        <Button variant="primary" onClick={onSetup}>{setupLabel ?? t('Schlüssel eintragen', 'Add key')}</Button>
        {onDocs && <Button variant="ghost" icon={ExternalLink} onClick={onDocs}>{t('Seite des Anbieters', 'Provider site')}</Button>}
      </div>
    </div>
  );
}

/* ── Herkunft und Vertrauen ────────────────────────────────────────────── */
/**
 * confirmed: belegt · unconfirmed: gemeldet, nicht bestätigt · disputed: Quellen widersprechen sich ·
 * proposed: Vorschlag der KI, ungeprüft · derived: berechnet · rejected: verworfen
 */
export type Provenance = 'confirmed' | 'unconfirmed' | 'disputed' | 'proposed' | 'derived' | 'rejected';

export function provenanceInfo(p: Provenance): { label: string; explain: string; icon: IconType; tone: Tone } {
  switch (p) {
    case 'confirmed': return { icon: CircleCheck, tone: 'accent', label: tr('Bestätigt', 'Confirmed'), explain: tr('Durch mindestens eine Quelle belegt', 'Backed by at least one source') };
    case 'unconfirmed': return { icon: CircleDashed, tone: 'warn', label: tr('Unbestätigt', 'Unconfirmed'), explain: tr('Gemeldet, aber nicht unabhängig bestätigt', 'Reported, not independently confirmed') };
    case 'disputed': return { icon: SplitIcon, tone: 'critical', label: tr('Umstritten', 'Disputed'), explain: tr('Quellen widersprechen sich', 'Sources contradict each other') };
    case 'proposed': return { icon: Sparkles, tone: 'ai', label: tr('KI-Vorschlag', 'AI suggestion'), explain: tr('Von der KI vorgeschlagen, noch nicht geprüft', 'Suggested by AI, not reviewed yet') };
    case 'derived': return { icon: FunctionSquare, tone: 'info', label: tr('Berechnet', 'Derived'), explain: tr('Aus anderen Daten berechnet, keine eigene Meldung', 'Computed from other data, not a report') };
    case 'rejected': return { icon: CircleX, tone: 'neutral', label: tr('Verworfen', 'Rejected'), explain: tr('Geprüft und verworfen', 'Reviewed and rejected') };
  }
}

export function ProvenanceMark({ kind, hideLabel }: { kind: Provenance; hideLabel?: boolean }) {
  useT();
  const p = provenanceInfo(kind);
  return (
    <Tooltip content={hideLabel ? `${p.label}: ${p.explain}` : p.explain}>
      <span className={cx('ui-prov', `is-${kind}`)} role={hideLabel ? 'img' : undefined} aria-label={hideLabel ? p.label : undefined}><Icon icon={p.icon} size="sm" />{!hideLabel && p.label}</span>
    </Tooltip>
  );
}

/** Rahmt eine Aussage nach ihrem Status: gesichert durchgezogen, alles andere gestrichelt und beschriftet. */
export const Assertion = ({ kind, confidence, children, actions }: { kind: Provenance; confidence?: number | null; children: ReactNode; actions?: ReactNode }) => (
  <div className={cx('ui-assertion', `is-${kind}`)}>
    <div className="ui-assertion-main">{children}</div>
    <div className="ui-assertion-foot"><ProvenanceMark kind={kind} />{confidence !== undefined && <Confidence value={confidence} />}<span className="ui-spacer" />{actions}</div>
  </div>
);

/** Vertrauenswert 0 bis 1. null: die Quelle macht keine Angabe, das ist etwas anderes als 0. */
export function Confidence({ value, basis }: { value: number | null | undefined; /** Worauf der Wert beruht */ basis?: string }) {
  const t = useT();
  if (value === null || value === undefined) {
    return <Tooltip content={basis ?? t('Zu dieser Angabe liegt kein Vertrauenswert vor', 'No confidence value available')}><span className="ui-conf is-none"><Icon icon={CircleHelp} size="sm" />{t('ohne Angabe', 'not rated')}</span></Tooltip>;
  }
  const v = clamp(value, 0, 1);
  const level = v >= 0.8 ? 3 : v >= 0.5 ? 2 : 1;
  const word = [t('gering', 'low'), t('mittel', 'medium'), t('hoch', 'high')][level - 1];
  const mark = (
    <span className={cx('ui-conf', `is-${level}`)}>
      <span className="ui-conf-bar" aria-hidden><i style={{ width: `${v * 100}%` }} /></span>
      {Math.round(v * 100)} % {word}
    </span>
  );
  return <Tooltip content={basis ?? t('Vertrauenswert', 'Confidence')}>{mark}</Tooltip>;
}

export interface SourceStampProps {
  source: string;
  /** Öffnet das Original, in der Regel openExternal(url) */
  onOpen?: () => void;
  /** Wann es passiert ist · veröffentlicht wurde · wir es abgerufen haben. Nie vermischen. */
  eventTime?: number | null;
  publishedAt?: number | null;
  fetchedAt?: number | null;
  /** Daten stammen aus dem Zwischenspeicher oder sind älter als das Aktualisierungsintervall */
  stale?: boolean;
  confidence?: number | null;
  provenance?: Provenance;
  license?: string;
  /** inline: eine Zeile mit den Zeiten im Tooltip · full: alle Angaben untereinander */
  variant?: 'inline' | 'full';
}

/** Herkunft eines Werts: Quelle, drei getrennte Zeiten, Aktualität, Vertrauen. Gehört an jeden Live-Wert. */
export function SourceStamp({ source, onOpen, eventTime, publishedAt, fetchedAt, stale, confidence, provenance, license, variant = 'inline' }: SourceStampProps) {
  const t = useT();
  const now = useNow(30_000);
  const times: [string, string, number | null | undefined][] = [
    [t('Ereignis', 'Event'), 'E', eventTime], [t('Veröffentlicht', 'Published'), 'V', publishedAt], [t('Abgerufen', 'Retrieved'), 'A', fetchedAt],
  ];
  const name = onOpen
    ? <button type="button" className="ui-link" onClick={onOpen}>{source}<Icon icon={ExternalLink} size="sm" /></button>
    : <span className="ui-stamp-source">{source}</span>;
  const staleBadge = stale && <Badge tone="warn" icon={Clock} title={t('Stammt aus einem früheren Abruf', 'From an earlier request')}>{t('Veraltet', 'Stale')}</Badge>;

  if (variant === 'full') {
    return (
      <div className="ui-stamp is-full">
        <KeyValue items={[
          { label: t('Quelle', 'Source'), value: <>{name}{staleBadge}</> },
          ...times.filter(([, , v]) => v !== undefined).map(([label, , v]) => ({ label, mono: true, value: v == null ? <span className="ui-faint">{t('nicht angegeben', 'not given')}</span> : <>{fmtDateTime(v)} <span className="ui-faint">{fmtAgo(v, now)}</span></> })),
          ...(provenance ? [{ label: 'Status', value: <ProvenanceMark kind={provenance} /> }] : []),
          ...(confidence !== undefined ? [{ label: t('Vertrauen', 'Confidence'), value: <Confidence value={confidence} /> }] : []),
          ...(license ? [{ label: t('Lizenz', 'License'), value: license }] : []),
        ]} />
      </div>
    );
  }
  const given = times.filter(([, , v]) => v != null) as [string, string, number][];
  return (
    <span className={cx('ui-stamp', stale && 'is-stale')}>
      {name}
      {!!given.length && (
        <Tooltip content={<span className="ui-stamp-tip">{given.map(([label, , v]) => <span key={label}><b>{label}</b>{fmtDateTime(v)}</span>)}</span>}>
          <span className="ui-stamp-times" tabIndex={0}>
            {given.map(([label, short, v]) => <span key={label}><abbr aria-label={label}>{short}</abbr> {now - v < 86_400_000 && now >= v ? (short === 'A' ? fmtAgo(v, now) : fmtTime(v)) : fmtDateTime(v)}</span>)}
          </span>
        </Tooltip>
      )}
      {staleBadge}
      {provenance && provenance !== 'confirmed' && <ProvenanceMark kind={provenance} />}
      {confidence !== undefined && <Confidence value={confidence} />}
    </span>
  );
}

/** Aktuelle Zeit, die die Komponente im angegebenen Takt neu zeichnet. Steht still, solange das Fenster verdeckt ist. */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}
