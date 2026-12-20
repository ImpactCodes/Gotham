/**
 * Bausteine der Einstellungsseiten. Jede Zeile ist an genau einen Schlüssel aus `src/core/settings.ts` gebunden und zeigt
 * „Standard wiederherstellen“, sobald der Wert vom Standard abweicht. Was es technisch noch nicht gibt, steht in `NotYet`
 * mit Grund, statt als Regler ohne Wirkung.
 */
import { useId, type ReactNode } from 'react';
import { CircleSlash, RotateCcw } from 'lucide-react';
import { useT } from '@/core/i18n';
import { DEFAULTS, setSetting, useSetting, type SettingKey, type SettingsShape } from '@/core/settings';
import { cx, Icon, IconButton, NumberInput, Segmented, Select, Switch, type Option } from '@/ui';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type KeysOf<T> = { [K in SettingKey]: SettingsShape[K] extends T ? K : never }[SettingKey];
export type BoolKey = KeysOf<boolean>;
export type NumKey = KeysOf<number>;
export type StrKey = KeysOf<string>;

/* ── Gruppe und Zeile ─────────────────────────────────────────────────── */
export function Group({ title, note, actions, children, className }: { title: string; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section className={cx('set-group', className)} aria-labelledby={id}>
      <header className="set-group-head">
        <h3 id={id}>{title}</h3>
        <span className="ui-spacer" />
        {actions}
      </header>
      {note && <p className="set-group-note">{note}</p>}
      <div className="set-group-body">{children}</div>
    </section>
  );
}

export interface RowProps {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  /** Schlüssel, dessen Abweichung vom Standard der Rückstellknopf anzeigt */
  k?: SettingKey;
  /** eigener Rückstellknopf, z. B. wenn ein Modul den Wert über eine Funktion setzt */
  reset?: ReactNode;
  /** Steuerelement unter der Beschriftung statt daneben (Listen, Tabellen) */
  stacked?: boolean;
  disabled?: boolean;
}

/** Beschriftung links, Steuerelement rechts. Die Gruppe des Steuerelements trägt Beschriftung und Hinweis für Screenreader. */
export function Row({ label, hint, children, k, reset, stacked, disabled }: RowProps) {
  const id = useId();
  return (
    <div className={cx('set-row', stacked && 'is-stacked', disabled && 'is-disabled')}>
      <div className="set-row-text">
        <span id={`${id}-l`} className="set-row-label">{label}</span>
        {hint && <p id={`${id}-h`} className="set-row-hint">{hint}</p>}
      </div>
      <div className="set-row-control" role="group" aria-labelledby={`${id}-l`} aria-describedby={hint ? `${id}-h` : undefined}>
        {children}
      </div>
      <div className="set-row-reset">{reset ?? (k ? <ResetButton k={k} /> : null)}</div>
    </div>
  );
}

/** Rückstellknopf: nur sichtbar, wenn der Wert vom Standard abweicht */
export function ResetButton({ k, onReset, text }: { k: SettingKey; onReset?: () => void; text?: string }) {
  const t = useT();
  const value = useSetting(k);
  if (same(value, DEFAULTS[k])) return null;
  const shown = text ?? (typeof DEFAULTS[k] === 'object' ? t('Standard', 'default') : String(DEFAULTS[k]));
  return (
    <IconButton
      icon={RotateCcw} size="sm" label={t(`Standard wiederherstellen (${shown})`, `Restore default (${shown})`)}
      onClick={() => (onReset ? onReset() : setSetting(k, DEFAULTS[k] as never))}
    />
  );
}

/* ── Fertige Zeilen für einfache Schlüssel ────────────────────────────── */
export function SwitchRow({ k, label, hint, onChange, disabled }: { k: BoolKey; label: string; hint?: ReactNode; onChange?: (on: boolean) => void; disabled?: boolean }) {
  const value = useSetting(k) as boolean;
  return (
    <Row label={label} hint={hint} k={k} disabled={disabled} reset={onChange ? <ResetButton k={k} onReset={() => onChange(DEFAULTS[k] as boolean)} /> : undefined}>
      <Switch hideLabel label={label} checked={!!value} disabled={disabled} onChange={(on) => (onChange ? onChange(on) : setSetting(k, on as never))} />
    </Row>
  );
}

export function NumberRow({ k, label, hint, min, max, step = 1, unit, integer = true }: { k: NumKey; label: string; hint?: ReactNode; min: number; max: number; step?: number; unit?: string; integer?: boolean }) {
  const value = useSetting(k) as number;
  return (
    <Row label={label} hint={hint} k={k}>
      <NumberInput
        className="set-number" aria-label={label} value={value} min={min} max={max} step={step} unit={unit}
        onChange={(v) => setSetting(k, (v == null ? DEFAULTS[k] : integer ? Math.round(v) : v) as never)}
      />
    </Row>
  );
}

export function SelectRow<V extends string>({ k, label, hint, options, onChange }: { k: StrKey; label: string; hint?: ReactNode; options: Option<V>[]; onChange?: (v: V) => void }) {
  const value = useSetting(k) as string;
  return (
    <Row label={label} hint={hint} k={k} reset={onChange ? <ResetButton k={k} onReset={() => onChange(DEFAULTS[k] as V)} /> : undefined}>
      <Select className="set-select" label={label} value={value as V} options={options} onChange={(v) => (onChange ? onChange(v) : setSetting(k, v as never))} />
    </Row>
  );
}

export function SegRow<V extends string>({ k, label, hint, options, onChange }: { k: StrKey; label: string; hint?: ReactNode; options: { value: V; label: string; title?: string }[]; onChange?: (v: V) => void }) {
  const value = useSetting(k) as string;
  return (
    <Row label={label} hint={hint} k={k} reset={onChange ? <ResetButton k={k} onReset={() => onChange(DEFAULTS[k] as V)} /> : undefined}>
      <Segmented size="sm" label={label} value={value as V} options={options} onChange={(v) => (onChange ? onChange(v) : setSetting(k, v as never))} />
    </Row>
  );
}

/* ── Ehrliche Lücken ──────────────────────────────────────────────────── */
/** Einstellungen, die es geben soll, die aber noch keine Wirkung hätten. Kein Regler, sondern der Grund. */
export function NotYet({ items }: { items: { label: string; reason: string }[] }) {
  const t = useT();
  if (!items.length) return null;
  return (
    <div className="set-notyet" role="note">
      <header><Icon icon={CircleSlash} size="sm" /><span>{t('Noch nicht einstellbar', 'Not adjustable yet')}</span></header>
      <ul>{items.map((i) => <li key={i.label}><b>{i.label}</b><span>{i.reason}</span></li>)}</ul>
    </div>
  );
}

/* ── Kleine Anzeigen ──────────────────────────────────────────────────── */
export interface StatItem { label: string; value: ReactNode; tone?: 'ok' | 'warn' | 'critical' | 'muted'; title?: string }
export const Stats = ({ items, label }: { items: StatItem[]; label: string }) => (
  <dl className="set-stats" aria-label={label}>
    {items.map((i) => <div key={i.label} className={cx(i.tone && `is-${i.tone}`)} title={i.title}><dt>{i.label}</dt><dd>{i.value}</dd></div>)}
  </dl>
);

/** Ergebniszeile nach einer Aktion: Erfolg, Hinweis oder Fehler, mit Rolle für Screenreader */
export const Result = ({ tone, children }: { tone: 'ok' | 'warn' | 'error' | 'info'; children: ReactNode }) => (
  <p className={cx('set-result', `is-${tone}`)} role={tone === 'error' ? 'alert' : 'status'}>{children}</p>
);
