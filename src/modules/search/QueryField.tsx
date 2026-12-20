/**
 * Suchfeld mit Autovervollständigung (Felder, Feldwerte, vorhandene Einträge, gespeicherte und frühere Abfragen) und
 * Vorabprüfung der Syntax. Vorschläge sind Text und werden als Text gesetzt.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Bookmark, Braces, CircleAlert, History, LoaderCircle, Search, TriangleAlert, X } from 'lucide-react';
import { useT } from '@/core/i18n';
import { cx, Icon, IconButton, Kbd } from '@/ui';
import { analyzeQuery, suggest, type QueryProblem, type Suggestion } from './logic';

const TYPE_ICON = { field: Braces, value: Braces, object: Search, saved: Bookmark, history: History } as const;

interface Props {
  value: string;
  onChange: (text: string) => void;
  onSubmit: (text: string) => void;
  /** Übernimmt eine gespeicherte Abfrage samt ihrer Filter */
  onSaved?: (savedId: string) => void;
  loading?: boolean;
  focusTick?: number;
  shortcut?: string;
}

export function QueryField({ value, onChange, onSubmit, onSaved, loading, focusTick, shortcut }: Props) {
  const t = useT();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    if (!focusTick) return;
    input.current?.focus();
    input.current?.select();
  }, [focusTick]);

  // Vorschläge nach kurzer Pause; eine ältere Antwort überschreibt keine neuere
  useEffect(() => {
    if (!focused || !value.trim()) { setItems([]); setFailed(null); return; }
    let current = true;
    const timer = setTimeout(() => {
      void suggest(value, { limit: 9 }).then((r) => {
        if (!current) return;
        setItems(r.items);
        setFailed(r.error ? r.error.message : null);
        setActive(-1);
      });
    }, 140);
    return () => { current = false; clearTimeout(timer); };
  }, [value, focused]);

  const problems = useMemo<QueryProblem[]>(() => (value.trim() ? analyzeQuery(value).problems : []), [value]);
  const open = focused && !closed && (items.length > 0 || !!failed);

  const take = (s: Suggestion) => {
    if (s.type === 'saved' && s.savedId && onSaved) { setClosed(true); onSaved(s.savedId); return; }
    onChange(s.text);
    // Ganze Abfragen laufen sofort, Bausteine werden weitergeschrieben
    if (s.type === 'history' || s.type === 'saved') { setClosed(true); onSubmit(s.text); }
    else { setClosed(false); input.current?.focus(); }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); setClosed(false); setActive((a) => (a + 1) % items.length); }
    else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); setActive((a) => (a <= 0 ? items.length - 1 : a - 1)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && active >= 0 && items[active]) take(items[active]);
      else { setClosed(true); onSubmit(value); }
    } else if (e.key === 'Tab' && open && active >= 0 && items[active]) { e.preventDefault(); take(items[active]); }
    else if (e.key === 'Escape') {
      if (open) { e.preventDefault(); e.stopPropagation(); setClosed(true); }
      else if (value) { e.preventDefault(); e.stopPropagation(); onChange(''); }
    }
  };

  const typeLabel = (s: Suggestion) => (s.detail ? t.bi(s.detail) : '');
  return (
    <div className="sr-query">
      <div className={cx('ui-search sr-query-field', problems.some((p) => p.level === 'error') && 'has-error')} role="search">
        <Icon icon={loading ? LoaderCircle : Search} className={loading ? 'ui-spin' : undefined} />
        <input
          ref={input} type="text" value={value} spellCheck={false} autoComplete="off"
          role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
          aria-label={t('Globale Suche', 'Global search')}
          aria-invalid={problems.some((p) => p.level === 'error') || undefined} aria-describedby={problems.length ? `${id}-problems` : undefined}
          placeholder={t('Suchen: Wörter, "Wortgruppe", AND OR NOT, type: country: source: location: after: before:', 'Search: words, "phrase", AND OR NOT, type: country: source: location: after: before:')}
          onChange={(e) => { setClosed(false); onChange(e.target.value); }}
          onFocus={() => { setFocused(true); setClosed(false); }}
          // Klick auf einen Vorschlag kommt vor dem Verlust des Fokus an (pointerdown im Vorschlag verhindert ihn)
          onBlur={() => setFocused(false)}
          onKeyDown={onKeyDown}
        />
        {value ? <IconButton icon={X} size="sm" label={t('Suche leeren', 'Clear search')} onClick={() => { onChange(''); input.current?.focus(); }} /> : shortcut && <Kbd keys={shortcut} />}
      </div>
      {open && (
        <div className="sr-suggest" role="listbox" id={`${id}-list`} aria-label={t('Vorschläge', 'Suggestions')} onPointerDown={(e) => e.preventDefault()}>
          {items.map((s, i) => (
            <div
              key={`${s.type}:${s.text}:${s.refId ?? ''}`} id={`${id}-${i}`} role="option" aria-selected={i === active}
              className={cx('sr-suggest-item', i === active && 'is-active')} onPointerMove={() => { if (i !== active) setActive(i); }} onClick={() => take(s)}
            >
              <Icon icon={TYPE_ICON[s.type]} size="sm" />
              <span className={cx('sr-suggest-label', (s.type === 'field' || s.type === 'value') && 'ui-mono')}>{s.label}</span>
              <span className="sr-suggest-detail">{typeLabel(s)}</span>
            </div>
          ))}
          {failed && (
            <div className="sr-suggest-error" role="status">
              <Icon icon={TriangleAlert} size="sm" />{t('Vorschläge aus dem Datenbestand nicht abrufbar', 'Suggestions from the data are unavailable')}: {failed}
            </div>
          )}
        </div>
      )}
      {problems.length > 0 && (
        <ul className="sr-problems" id={`${id}-problems`}>
          {problems.map((p, i) => (
            <li key={i} className={p.level === 'error' ? 'is-error' : 'is-warning'}>
              <Icon icon={p.level === 'error' ? CircleAlert : TriangleAlert} size="sm" />
              <span>{t.bi(p.message)}</span>
              {p.start != null && p.end != null && <code>{value.slice(p.start, Math.min(p.end, p.start + 40))}</code>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
