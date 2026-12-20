/** Befehlspalette des Operations-Fensters (Strg+K): Layouts und Befehle des Operations Mode, ganz per Tastatur. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CornerDownLeft, Search } from 'lucide-react';
import { useT } from '@/core/i18n';
import { cx, Icon, Kbd, type IconType } from '@/ui';
import { useLayer } from '@/ui/lib';

export interface OpsCommand {
  id: string;
  label: string;
  group: string;
  icon?: IconType;
  /** Zustand oder Ziel rechts */
  hint?: string;
  keys?: string;
  /** Schlagwörter für die Suche, auch in der anderen Sprache */
  search?: string;
  disabled?: boolean;
  run: () => void;
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss');

/** Alle Wörter müssen vorkommen; Treffer am Anfang der Bezeichnung zuerst. */
export function filterCommands(items: OpsCommand[], query: string): OpsCommand[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  const scored: { item: OpsCommand; score: number; at: number }[] = [];
  items.forEach((item, at) => {
    const label = norm(item.label);
    const rest = norm(`${item.search ?? ''} ${item.group} ${item.hint ?? ''}`);
    let score = 0;
    for (const w of words) {
      const i = label.indexOf(w);
      if (i === 0) score += 100;
      else if (i > 0) score += 40;
      else if (rest.includes(w)) score += 10;
      else return;
    }
    scored.push({ item, score, at });
  });
  return scored.sort((a, b) => b.score - a.score || a.at - b.at).map((s) => s.item);
}

export function OpsPalette({ items, onClose }: { items: OpsCommand[]; onClose: () => void }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const rows = useMemo(() => filterCommands(items, query), [items, query]);
  const at = Math.min(active, Math.max(0, rows.length - 1));

  useLayer(true, box, onClose, { modal: true });
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => { if (!document.activeElement || document.activeElement === document.body) before?.focus?.({ preventScroll: true }); };
  }, []);
  useEffect(() => { list.current?.querySelector<HTMLElement>('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [at, query]);

  const run = (item: OpsCommand | undefined) => {
    if (!item || item.disabled) return;
    onClose();
    try { item.run(); } catch (e) { console.error(`Befehl ${item.id}`, e); }
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const n = rows.length;
    const move = (to: number) => { e.preventDefault(); if (n) setActive(((to % n) + n) % n); };
    if (e.key === 'ArrowDown') move(at + 1);
    else if (e.key === 'ArrowUp') move(at - 1);
    else if (e.key === 'Home' && e.ctrlKey) move(0);
    else if (e.key === 'End' && e.ctrlKey) move(n - 1);
    else if (e.key === 'Enter') { e.preventDefault(); run(rows[at]); }
    else if (e.key === 'Tab') e.preventDefault();
  };
  const grouped = !query.trim();

  return createPortal(
    <div className="ops-pal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); onClose(); } }}>
      <div ref={box} className="ops-pal" role="dialog" aria-modal="true" aria-label={t('Befehle des Operations Mode', 'Operations mode commands')} onKeyDown={onKeyDown}>
        <div className="ops-pal-input">
          <Icon icon={Search} />
          <input
            ref={input} type="text" role="combobox" aria-expanded="true" aria-controls="ops-pal-list" aria-autocomplete="list"
            aria-activedescendant={rows[at] ? `ops-pal-${at}` : undefined} aria-label={t('Layout oder Befehl suchen', 'Search layout or command')}
            placeholder={t('Layout oder Befehl suchen …', 'Search layout or command …')} spellCheck={false} autoComplete="off"
            value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }}
          />
          <Kbd keys="Escape" />
        </div>
        <div ref={list} id="ops-pal-list" role="listbox" className="ops-pal-list" aria-label={t('Treffer', 'Results')}>
          {rows.map((item, i) => (
            <div key={item.id} role="presentation">
              {grouped && (i === 0 || rows[i - 1].group !== item.group) && <div className="ops-pal-group" role="presentation">{item.group}</div>}
              <div
                id={`ops-pal-${i}`} role="option" aria-selected={i === at} aria-disabled={item.disabled || undefined}
                className={cx('ops-pal-row', i === at && 'is-on')} style={item.disabled ? { opacity: 0.5, cursor: 'default' } : undefined}
                onPointerMove={() => { if (i !== at) setActive(i); }} onClick={() => run(item)}
              >
                {item.icon ? <Icon icon={item.icon} /> : <span style={{ width: 'var(--icon-md)' }} />}
                <span className="ops-pal-label">{item.label}</span>
                {item.hint && <span className="ops-pal-hint">{item.hint}</span>}
                {item.keys && <Kbd keys={item.keys} />}
              </div>
            </div>
          ))}
          {!rows.length && <div className="ops-pal-empty">{t(`Nichts passt zu „${query.trim()}“.`, `Nothing matches “${query.trim()}”.`)}</div>}
        </div>
        <div className="ops-pal-foot">
          <span><Kbd keys="ArrowUp" /> <Kbd keys="ArrowDown" /> {t('wählen', 'select')}</span>
          <span><Icon icon={CornerDownLeft} size="sm" /> {t('ausführen', 'run')}</span>
          <span><Kbd keys="Alt+1" /> … <Kbd keys="Alt+9" /> {t('Layout direkt', 'layout directly')}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
