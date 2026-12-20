/**
 * Darstellung von Quellenzuständen, gemeinsam für Quellenmanager und Einstellungen: Zustandsmarke, Zugangsmarke, Intervall,
 * Verbindungstest mit Ergebnis. „Abruf fehlgeschlagen“, „Schlüssel fehlt“, „nicht nutzbar“ und „keine Treffer“ sind getrennt.
 */
import './sources.css';
import { useState } from 'react';
import { PlugZap, UserRound } from 'lucide-react';
import { fmtAgo, fmtNum } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import type { Bi } from '@/core/types';
import { Badge, Button, cx, Icon, StatusDot, Tooltip, useNow, type Tone } from '@/ui';
import { checkSource, HEALTH_LABEL, type CheckResult, type SourceAccess, type SourceChoice, type SourceHealth, type SourceView } from './logic';

export const HEALTH_TONE: Record<SourceHealth, Tone> = {
  ok: 'accent', idle: 'neutral', stale: 'warn', error: 'critical', quota: 'warn', paused: 'warn', needs_key: 'info', disabled: 'neutral', unavailable: 'neutral',
};
export const ACCESS_TONE: Record<SourceAccess, Tone> = { free: 'accent', key: 'info', paid: 'warn', unavailable: 'neutral' };
/** Kurzform für Tabellen und Filter */
export const ACCESS_SHORT: Record<SourceAccess, { de: string; en: string }> = {
  free: { de: 'frei', en: 'free' }, key: { de: 'Schlüssel', en: 'key' }, paid: { de: 'kostenpflichtig', en: 'paid' }, unavailable: { de: 'nicht nutzbar', en: 'not usable' },
};

export function HealthMark({ health, hideLabel }: { health: SourceHealth; hideLabel?: boolean }) {
  const t = useT();
  return <StatusDot tone={HEALTH_TONE[health]} label={t.bi(HEALTH_LABEL[health])} hideLabel={hideLabel} />;
}

export function AccessBadge({ access }: { access: SourceAccess }) {
  const t = useT();
  return <Badge tone={ACCESS_TONE[access]}>{t.bi(ACCESS_SHORT[access])}</Badge>;
}

/* ── Wer den Schalter gesetzt hat (`sources.enabled_by`) ───────────────────── */
/** `user`: von Hand geschaltet, bleibt auch gegen einen geänderten Standard; `default`: folgt dem Standard der App; `unknown`: älterer Kern ohne Vermerk */
export type ChoiceKind = 'user' | 'default' | 'unknown';
export const choiceKind = (by: SourceChoice | undefined): ChoiceKind => (by === 'user' ? 'user' : by === 'legacy' ? 'unknown' : 'default');
export const CHOICE_LABEL: Record<ChoiceKind, Bi> = {
  user: { de: 'Eigene Wahl', en: 'Own choice' }, default: { de: 'Standard', en: 'Default' }, unknown: { de: 'Unbekannt', en: 'Unknown' },
};
/** Erklärung in einem Satz; `std` ist der Standard der Quelle in Worten (an/aus) */
export function choiceText(kind: ChoiceKind, std: string): string {
  return kind === 'user'
    ? tr(`Von Hand geschaltet. Die Wahl bleibt, auch wenn sich der Standard der App ändert (Standard: ${std}).`, `Switched by hand. The choice stays even if the app default changes (default: ${std}).`)
    : kind === 'default'
      ? tr(`Folgt dem Standard der App (${std}). Ändert sich der Standard, schaltet die Quelle mit.`, `Follows the app default (${std}). If the default changes, the source follows.`)
      : tr('Der Kern vermerkt nicht, wer geschaltet hat (älterer Kern ohne diese Angabe).', 'The core does not record who switched it (older core without this field).');
}

/** Tabellenzelle: Eigene Wahl oder Standard, Erklärung in der Kurzinfo */
export function ChoiceMark({ source }: { source: Pick<SourceView, 'access' | 'defaultEnabled' | 'enabledBy'> }) {
  const t = useT();
  const kind = choiceKind(source.enabledBy);
  if (source.access === 'unavailable') return <span className="ui-faint">–</span>;
  return (
    <Tooltip content={choiceText(kind, source.defaultEnabled ? t('an', 'on') : t('aus', 'off'))}>
      <span className={cx('dsm-choice', `is-${kind}`)} data-choice={kind}>
        {kind === 'user' && <Icon icon={UserRound} size="sm" />}
        {t.bi(CHOICE_LABEL[kind])}
      </span>
    </Tooltip>
  );
}

/** Sekunden als „30 s“, „5 min“, „2 h“, „1 T“; 0 = nur auf Anforderung */
export function fmtInterval(sec: number | null | undefined): string {
  if (sec == null) return '–';
  if (sec <= 0) return tr('auf Anforderung', 'on demand');
  if (sec < 120) return `${fmtNum(sec)} s`;
  if (sec < 7200) return `${fmtNum(Math.round(sec / 60))} min`;
  if (sec < 172_800) return `${fmtNum(Math.round(sec / 3600))} h`;
  return tr(`${fmtNum(Math.round(sec / 86_400))} T`, `${fmtNum(Math.round(sec / 86_400))} d`);
}

/** Ergebnis eines Verbindungstests in Worten; die Meldung der Quelle bleibt Text */
export function CheckLine({ result }: { result: CheckResult }) {
  const t = useT();
  const now = useNow(30_000);
  const tone = result.state === 'ok' ? 'is-ok' : result.state === 'empty' ? 'is-info' : result.state === 'skipped' ? 'is-info' : 'is-error';
  const head = {
    ok: t('Verbindung in Ordnung', 'Connection OK'), empty: t('Erreichbar, keine Treffer', 'Reachable, no results'),
    failed: result.kindLabel ?? t('Abruf fehlgeschlagen', 'Request failed'), skipped: t('Nicht geprüft', 'Not checked'),
  }[result.state];
  return (
    <p className={cx('dsm-check', tone)} role={result.state === 'failed' ? 'alert' : 'status'}>
      <b>{head}</b>
      {result.count != null && result.state !== 'skipped' && <span className="ui-mono">{fmtNum(result.count)} {t('Datensätze', 'records')}</span>}
      {result.durationMs > 0 && <span className="ui-mono">{fmtNum(result.durationMs)} ms</span>}
      <span className="ui-faint">{fmtAgo(result.at, now)}</span>
      <span className="dsm-check-msg">{result.message}</span>
    </p>
  );
}

/**
 * Echter Verbindungstest einer Quelle (`SourceDef.test` über den Kern). Nicht nutzbare Quellen und Quellen ohne Schlüssel
 * fragt die Logik nie ab; sie kommen als „nicht geprüft“ mit Grund zurück.
 */
export function CheckButton({ source, size = 'sm', label, onResult }: { source: Pick<SourceView, 'id' | 'name' | 'access'>; size?: 'sm' | 'md'; label?: string; onResult?: (r: CheckResult) => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CheckResult | null>(null);
  const run = async () => {
    setBusy(true);
    try {
      const r = await checkSource(source.id);
      setResult(r);
      onResult?.(r);
    } finally { setBusy(false); }
  };
  const unusable = source.access === 'unavailable';
  return (
    <div className="dsm-checkbox">
      <Button
        size={size} icon={PlugZap} loading={busy} disabled={unusable} onClick={() => void run()}
        tooltip={unusable ? t('Nicht nutzbare Quellen werden nicht abgefragt.', 'Unusable sources are never requested.') : t(`Ruft ${source.name} jetzt mit wenig Daten ab und meldet, was ankam.`, `Requests ${source.name} now with little data and reports what arrived.`)}
      >
        {label ?? t('Verbindung testen', 'Test connection')}
      </Button>
      {result && !onResult && <CheckLine result={result} />}
    </div>
  );
}
