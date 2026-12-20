/** Befehlspalette (Strg+K): Ansichten, Layouts, Bereiche, Befehle der Module und Aktionen, per Tastatur bedienbar. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CornerDownLeft, Search } from 'lucide-react';
import { useT } from '@/core/i18n';
import { useUi } from '@/core/store';
import { cx, Icon, Kbd } from '@/ui';
import { useLayer } from '@/ui/lib';
import { buildPaletteItems, filterItems, type PaletteItem } from './commands';

const MAX_ROWS = 80;
const PAGE = 8;

function PaletteBox({ onClose }: { onClose: () => void }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listEl = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  // Einmal je Öffnen aufbauen: Zustände wie „aktiv“ oder „an/aus“ gelten für diesen Moment
  const all = useMemo(buildPaletteItems, []);
  const hits = useMemo(() => filterItems(all, query), [all, query]);
  const rows = hits.slice(0, MAX_ROWS);
  const at = Math.min(active, Math.max(0, rows.length - 1));

  useLayer(true, box, onClose, { modal: true });
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => { if (!document.activeElement || document.activeElement === document.body) before?.focus?.({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    listEl.current?.querySelector<HTMLElement>('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [at, query]);

  const run = (item: PaletteItem | undefined, alt: boolean) => {
    if (!item) return;
    onClose();
    try { item.run(alt); } catch (e) { console.error(`Befehl ${item.id}`, e); }
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const n = rows.length;
    const move = (to: number) => { e.preventDefault(); if (n) setActive(((to % n) + n) % n); };
    if (e.key === 'ArrowDown') move(at + 1);
    else if (e.key === 'ArrowUp') move(at - 1);
    else if (e.key === 'PageDown') move(Math.min(n - 1, at + PAGE));
    else if (e.key === 'PageUp') move(Math.max(0, at - PAGE));
    else if (e.key === 'Home' && e.ctrlKey) move(0);
    else if (e.key === 'End' && e.ctrlKey) move(n - 1);
    else if (e.key === 'Enter') { e.preventDefault(); run(rows[at], e.ctrlKey || e.metaKey); }
    else if (e.key === 'Tab') e.preventDefault(); // Fokus bleibt im Eingabefeld
  };

  const grouped = !query.trim();
  return createPortal(
    <div className="sh-palette-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); onClose(); } }}>
      <div ref={box} className="sh-palette" role="dialog" aria-modal="true" aria-label={t('Befehlspalette', 'Command palette')} onKeyDown={onKeyDown}>
        <div className="sh-palette-input">
          <Icon icon={Search} />
          <input
            ref={input} type="text" role="combobox" aria-expanded="true" aria-controls="sh-palette-list" aria-autocomplete="list"
            aria-activedescendant={rows[at] ? `sh-pal-${at}` : undefined} aria-label={t('Befehl, Ansicht oder Layout suchen', 'Search command, view or layout')}
            placeholder={t('Befehl, Ansicht oder Layout suchen …', 'Search command, view or layout …')} spellCheck={false} autoComplete="off"
            value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }}
          />
          <Kbd keys="Escape" />
        </div>
        <div ref={listEl} id="sh-palette-list" role="listbox" className="sh-palette-list" aria-label={t('Treffer', 'Results')}>
          {rows.map((item, i) => (
            <div key={item.id} role="presentation">
              {grouped && (i === 0 || rows[i - 1].group !== item.group) && <div className="sh-palette-group" role="presentation">{item.group}</div>}
              <div
                id={`sh-pal-${i}`} role="option" aria-selected={i === at} className={cx('sh-palette-row', i === at && 'is-on')}
                onPointerMove={() => { if (i !== at) setActive(i); }} onClick={(e) => run(item, e.ctrlKey || e.metaKey)}
              >
                <span className="sh-palette-icon">{item.icon && <Icon icon={item.icon} />}</span>
                <span className="sh-palette-label">{item.label}</span>
                {item.hint && <span className="sh-palette-hint">{item.hint}</span>}
                {!grouped && <span className="sh-palette-hint">{item.group}</span>}
                {item.shortcut && <Kbd keys={item.shortcut} />}
              </div>
            </div>
          ))}
          {!rows.length && <div className="sh-palette-empty">{t(`Kein Befehl passt zu „${query.trim()}“.`, `No command matches “${query.trim()}”.`)}</div>}
        </div>
        <div className="sh-palette-foot">
          <span><Kbd keys="ArrowUp" /><Kbd keys="ArrowDown" /> {t('wählen', 'select')}</span>
          <span><Icon icon={CornerDownLeft} size="sm" /> {t('ausführen', 'run')}</span>
          <span><Kbd keys="Ctrl+Enter" /> {t('Ansicht in neuem Tab', 'view in new tab')}</span>
          <span className="ui-spacer" />
          <span>{hits.length > rows.length ? t(`${rows.length} von ${hits.length} Treffern, Suche eingrenzen`, `${rows.length} of ${hits.length} results, narrow the search`) : t(`${hits.length} Einträge`, `${hits.length} entries`)}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function Palette() {
  const open = useUi((s) => s.paletteOpen);
  if (!open) return null;
  return <PaletteBox onClose={() => useUi.getState().set({ paletteOpen: false })} />;
}
