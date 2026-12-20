import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type InputHTMLAttributes, type ReactNode, type Ref, type TextareaHTMLAttributes } from 'react';
import { Check, ChevronDown, LoaderCircle, Minus, Plus, RotateCcw, Search, X } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { Icon, IconButton, Kbd, type IconType } from './controls';
import { clamp, cx } from './lib';
import { Popover } from './overlay';

/* ── Feld ──────────────────────────────────────────────────────────────── */
export interface FieldA11y { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean; 'aria-required'?: boolean }
export interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
  /** Beschriftung links neben dem Feld (Einstellungen) */
  inline?: boolean;
  /** Bekommt id und aria-Attribute für das Eingabeelement */
  children: (a11y: FieldA11y) => ReactNode;
}

export function Field({ label, hint, error, required, inline, children }: FieldProps) {
  const t = useT();
  const id = useId();
  const note = `${id}-n`;
  return (
    <div className={cx('ui-field', inline && 'is-inline', error && 'has-error')}>
      <label htmlFor={id}>{label}{required && <span className="ui-req"> {t('(Pflicht)', '(required)')}</span>}</label>
      <div className="ui-field-main">
        {children({ id, 'aria-describedby': error || hint ? note : undefined, 'aria-invalid': error ? true : undefined, 'aria-required': required || undefined })}
        {(error || hint) && <p id={note} className={error ? 'ui-field-error' : 'ui-field-hint'}>{error || hint}</p>}
      </div>
    </div>
  );
}

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'size'> {
  ref?: Ref<HTMLInputElement>;
  value: string;
  onChange: (v: string) => void;
  /** Koordinaten, Kennungen, Schlüssel */
  mono?: boolean;
}
export const TextInput = ({ value, onChange, mono, className, ...rest }: TextInputProps) => (
  <input type="text" spellCheck={false} {...rest} className={cx('ui-input', mono && 'is-mono', className)} value={value} onChange={(e) => onChange(e.target.value)} />
);

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'> { ref?: Ref<HTMLTextAreaElement>; value: string; onChange: (v: string) => void; mono?: boolean }
export const TextArea = ({ value, onChange, mono, className, ...rest }: TextAreaProps) => (
  <textarea rows={4} {...rest} className={cx('ui-input ui-textarea', mono && 'is-mono', className)} value={value} onChange={(e) => onChange(e.target.value)} />
);

export interface NumberInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'type' | 'size'> {
  value: number | null; onChange: (v: number | null) => void; min?: number; max?: number; step?: number; unit?: string;
}
/** Zahl mit Schrittknöpfen. Wird beim Verlassen übernommen und auf min/max begrenzt, leer = null. */
export function NumberInput({ value, onChange, min = -Infinity, max = Infinity, step = 1, unit, className, ...rest }: NumberInputProps) {
  const t = useT();
  const [text, setText] = useState<string | null>(null);
  const commit = (raw: string) => {
    setText(null);
    const n = Number(raw.trim().replace(',', '.'));
    if (raw.trim() === '') onChange(null);
    else if (Number.isFinite(n)) onChange(clamp(n, min, max));
  };
  const bump = (d: number) => { setText(null); onChange(clamp(Math.round(((value ?? 0) + d * step) * 1e6) / 1e6, min, max)); };
  return (
    <span className={cx('ui-number', className)}>
      <input
        inputMode="decimal" {...rest} type="text" role="spinbutton" className="ui-input is-mono"
        aria-valuenow={value ?? undefined} aria-valuemin={Number.isFinite(min) ? min : undefined} aria-valuemax={Number.isFinite(max) ? max : undefined}
        value={text ?? (value === null ? '' : String(value))}
        onChange={(e) => setText(e.target.value)} onBlur={(e) => { if (text !== null) commit(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit(e.currentTarget.value);
          else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); bump((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1)); }
        }}
      />
      {unit && <span className="ui-unit">{unit}</span>}
      <button type="button" tabIndex={-1} aria-label={t('Verringern', 'Decrease')} onClick={() => bump(-1)}><Icon icon={Minus} size="sm" /></button>
      <button type="button" tabIndex={-1} aria-label={t('Erhöhen', 'Increase')} onClick={() => bump(1)}><Icon icon={Plus} size="sm" /></button>
    </span>
  );
}

export interface SearchFieldProps {
  value: string;
  onChange: (v: string) => void;
  label: string;
  placeholder?: string;
  onSubmit?: (v: string) => void;
  /** Wird nur angezeigt; das Kürzel selbst bindet die Hülle */
  shortcut?: string;
  loading?: boolean;
  /** Trefferzahl oder Filterknopf rechts im Feld */
  trailing?: ReactNode;
  inputRef?: Ref<HTMLInputElement>;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  className?: string;
  autoFocus?: boolean;
}
export function SearchField({ value, onChange, label, placeholder, onSubmit, shortcut, loading, trailing, inputRef, onKeyDown, className, autoFocus }: SearchFieldProps) {
  const t = useT();
  return (
    <div role="search" className={cx('ui-search', className)}>
      <Icon icon={loading ? LoaderCircle : Search} className={loading ? 'ui-spin' : undefined} />
      <input
        ref={inputRef} type="text" aria-label={label} placeholder={placeholder ?? label} value={value} spellCheck={false} autoComplete="off" data-autofocus={autoFocus ? '' : undefined}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (e.defaultPrevented) return;
          if (e.key === 'Enter') onSubmit?.(value);
          if (e.key === 'Escape' && value) { e.preventDefault(); e.stopPropagation(); onChange(''); }
        }}
      />
      {trailing}
      {value ? <IconButton icon={X} size="sm" label={t('Suche leeren', 'Clear search')} onClick={() => onChange('')} /> : shortcut && <Kbd keys={shortcut} />}
    </div>
  );
}

/* ── Schalter ──────────────────────────────────────────────────────────── */
interface ToggleProps { checked: boolean; onChange: (on: boolean) => void; label: string; hideLabel?: boolean; disabled?: boolean; hint?: ReactNode; id?: string }
export interface CheckboxProps extends ToggleProps { indeterminate?: boolean }
export type SwitchProps = ToggleProps;

const ToggleText = ({ label, hint }: { label: string; hint?: ReactNode }) => <span className="ui-check-text">{label}{hint && <small>{hint}</small>}</span>;

export function Checkbox({ checked, onChange, label, hideLabel, indeterminate, disabled, hint, id }: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!indeterminate; }, [indeterminate]);
  return (
    <label className={cx('ui-check', disabled && 'is-disabled')}>
      <input ref={ref} id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={hideLabel ? label : undefined} />
      <span className="ui-check-box"><Icon icon={indeterminate ? Minus : Check} size="sm" /></span>
      {!hideLabel && <ToggleText label={label} hint={hint} />}
    </label>
  );
}

export const Switch = ({ checked, onChange, label, hideLabel, disabled, hint, id }: SwitchProps) => (
  <label className={cx('ui-check ui-switch', disabled && 'is-disabled')}>
    <input id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={hideLabel ? label : undefined} />
    <span className="ui-switch-track"><i /></span>
    {!hideLabel && <ToggleText label={label} hint={hint} />}
  </label>
);

export interface SliderProps {
  value: number; onChange: (v: number) => void; min: number; max: number; step?: number; label: string;
  /** Nach dem Loslassen, für teure Folgen */
  onCommit?: (v: number) => void;
  format?: (v: number) => string;
  /** Doppelklick oder Rückgängig-Knopf setzt hierauf zurück */
  defaultValue?: number;
  hideLabel?: boolean; disabled?: boolean;
}
export function Slider({ value, onChange, min, max, step = 1, label, onCommit, format = String, defaultValue, hideLabel, disabled }: SliderProps) {
  const t = useT();
  const id = useId();
  const pct = ((clamp(value, min, max) - min) / (max - min || 1)) * 100;
  const reset = () => { if (defaultValue !== undefined) { onChange(defaultValue); onCommit?.(defaultValue); } };
  return (
    <div className={cx('ui-slider', disabled && 'is-disabled')}>
      {!hideLabel && <label htmlFor={id}>{label}</label>}
      <input
        id={id} type="range" min={min} max={max} step={step} value={value} disabled={disabled} aria-label={hideLabel ? label : undefined} aria-valuetext={format(value)}
        style={{ '--pct': `${pct}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={reset}
        onPointerUp={(e) => onCommit?.(Number(e.currentTarget.value))} onKeyUp={(e) => onCommit?.(Number(e.currentTarget.value))}
      />
      <output htmlFor={id}>{format(value)}</output>
      {defaultValue !== undefined && <IconButton icon={RotateCcw} size="sm" label={t('Standardwert', 'Reset to default')} disabled={disabled || value === defaultValue} onClick={reset} />}
    </div>
  );
}

/* ── Auswahllisten ─────────────────────────────────────────────────────── */
export interface Option<V extends string = string> { value: V; label: string; description?: string; icon?: IconType; color?: string; group?: string; count?: number; disabled?: boolean }

export interface OptionListProps<V extends string> {
  options: Option<V>[]; selected: ReadonlySet<string>; multiple?: boolean; onPick: (v: V) => void; searchable?: boolean; label: string; emptyText?: string;
}

/** Liste mit Suche und Tastatur. Grundlage von Select, MultiSelect und Tabellenfiltern. */
export function OptionList<V extends string>({ options, selected, multiple, onPick, searchable, label, emptyText }: OptionListProps<V>) {
  const t = useT();
  const id = useId();
  const [query, setQuery] = useState('');
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => `${o.label} ${o.description ?? ''}`.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => selected.has(o.value))));
  const typed = useRef({ text: '', at: 0 });
  const at = clamp(active, 0, shown.length - 1);
  const go = (i: number) => { setActive(i); document.getElementById(`${id}-${i}`)?.scrollIntoView({ block: 'nearest' }); };
  useEffect(() => { document.getElementById(`${id}-${at}`)?.scrollIntoView({ block: 'nearest' }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const step = (from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < shown.length; i += dir) if (!shown[i].disabled) return go(i);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') step(at, 1);
    else if (e.key === 'ArrowUp') step(at, -1);
    else if (e.key === 'Home' && !searchable) step(-1, 1);
    else if (e.key === 'End' && !searchable) step(shown.length, -1);
    else if (e.key === 'PageDown') go(clamp(at + 10, 0, shown.length - 1));
    else if (e.key === 'PageUp') go(clamp(at - 10, 0, shown.length - 1));
    else if (e.key === 'Enter' || (e.key === ' ' && !searchable)) { const o = shown[at]; if (o && !o.disabled) onPick(o.value); }
    else if (!searchable && e.key.length === 1 && !e.ctrlKey && !e.altKey) {
      const s = typed.current;
      s.text = Date.now() - s.at < 600 ? s.text + e.key.toLowerCase() : e.key.toLowerCase();
      s.at = Date.now();
      const hit = shown.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(s.text));
      if (hit >= 0) go(hit);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const activeId = shown.length ? `${id}-${at}` : undefined;
  return (
    <div className="ui-options" onKeyDown={onKeyDown}>
      {searchable && (
        <div className="ui-search is-flat">
          <Icon icon={Search} />
          <input data-autofocus="" role="combobox" aria-expanded aria-controls={`${id}-l`} aria-activedescendant={activeId} aria-label={t('Liste durchsuchen', 'Search list')} placeholder={t('Suchen', 'Search')} value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} />
        </div>
      )}
      <div
        role="listbox" id={`${id}-l`} aria-label={label} aria-multiselectable={multiple || undefined} className="ui-options-list"
        data-autofocus={searchable ? undefined : ''} tabIndex={searchable ? -1 : 0} aria-activedescendant={searchable ? undefined : activeId}
      >
        {shown.map((o, i) => (
          <div key={o.value} role="presentation">
            {o.group && o.group !== shown[i - 1]?.group && <div className="ui-options-group">{o.group}</div>}
            <div
              id={`${id}-${i}`} role="option" aria-selected={selected.has(o.value)} aria-disabled={o.disabled || undefined}
              className={cx('ui-option', i === at && 'is-active', selected.has(o.value) && 'is-selected')}
              onPointerMove={() => { if (i !== at) setActive(i); }} onClick={() => { if (!o.disabled) onPick(o.value); }}
            >
              {multiple ? <span className="ui-check-box">{selected.has(o.value) && <Icon icon={Check} size="sm" />}</span> : <span className="ui-option-mark">{selected.has(o.value) && <Icon icon={Check} size="sm" />}</span>}
              {o.color && <i className="ui-dot" style={{ background: o.color }} />}
              {o.icon && <Icon icon={o.icon} />}
              <span className="ui-option-text">{o.label}{o.description && <small>{o.description}</small>}</span>
              {o.count !== undefined && <span className="ui-option-count">{fmtNum(o.count)}</span>}
            </div>
          </div>
        ))}
        {!shown.length && <p className="ui-options-empty">{emptyText ?? t('Keine passenden Einträge', 'No matching entries')}</p>}
      </div>
    </div>
  );
}

interface SelectBase<V extends string> extends Partial<FieldA11y> {
  options: Option<V>[];
  label: string;
  placeholder?: string;
  /** Standard: ab 12 Einträgen */
  searchable?: boolean;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}
export interface SelectProps<V extends string> extends SelectBase<V> { value: V | null; onChange: (v: V) => void }
export interface MultiSelectProps<V extends string> extends SelectBase<V> { value: V[]; onChange: (v: V[]) => void }

function SelectShell<V extends string>({ text, muted, selected, multiple, onPick, options, label, searchable, disabled, size = 'md', className, ...aria }: Omit<SelectBase<V>, 'placeholder'> & {
  text: string; muted: boolean; selected: ReadonlySet<string>; multiple?: boolean; onPick: (v: V) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={ref} type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-label={`${label}: ${text}`} disabled={disabled} {...aria}
        className={cx('ui-select', `is-${size}`, className)}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (!open && ['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); setOpen(true); } }}
      >
        <span className={cx('ui-select-text', muted && 'is-placeholder')}>{text}</span>
        <Icon icon={ChevronDown} size="sm" />
      </button>
      {open && (
        <Popover anchor={() => ref.current} onClose={() => setOpen(false)} matchWidth className="is-list" role="presentation">
          <OptionList options={options} selected={selected} multiple={multiple} label={label} searchable={searchable ?? options.length >= 12} onPick={(v) => { onPick(v); if (!multiple) setOpen(false); }} />
        </Popover>
      )}
    </>
  );
}

export function Select<V extends string>({ value, onChange, placeholder, ...rest }: SelectProps<V>) {
  const t = useT();
  const current = rest.options.find((o) => o.value === value);
  return <SelectShell {...rest} text={current?.label ?? placeholder ?? t('Auswählen', 'Select')} muted={!current} selected={new Set(value === null ? [] : [value])} onPick={onChange} />;
}

export function MultiSelect<V extends string>({ value, onChange, placeholder, ...rest }: MultiSelectProps<V>) {
  const t = useT();
  const selected = new Set<string>(value);
  const names = rest.options.filter((o) => selected.has(o.value)).map((o) => o.label);
  return (
    <SelectShell
      {...rest} multiple muted={!names.length} selected={selected}
      text={!names.length ? placeholder ?? t('Alle', 'All') : names.length < 3 ? names.join(', ') : t(`${names.length} ausgewählt`, `${names.length} selected`)}
      onPick={(v) => onChange(selected.has(v) ? value.filter((x) => x !== v) : [...value, v])}
    />
  );
}
