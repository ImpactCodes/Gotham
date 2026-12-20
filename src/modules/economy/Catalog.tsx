/**
 * Liste aller Reihen aus dem Katalog, nach Gruppen. Zeigt Verfügbarkeit und, soweit in dieser Sitzung schon geladen, den
 * letzten Ist-Wert. Die Liste selbst ruft nichts ab; „Alle Werte laden“ holt die Reihen nacheinander auf Wunsch.
 */
import { useMemo, useRef, useState } from 'react';
import { Ban, CircleAlert, Download, KeyRound, Star, X } from 'lucide-react';
import { useT } from '@/core/i18n';
import { isAbort } from '@/core/source';
import { Button, Checkbox, cx, EmptyState, Icon, SearchField, Select, Tooltip } from '@/ui';
import { catalog, GROUPS, series, useFavorites, type SeriesDef } from './logic';
import { defaultRange, valueWithUnit } from './present';
import { remember, useEconomyUi, type Seen } from './state';

function RowValue({ def, seen }: { def: SeriesDef; seen: Seen | undefined }) {
  const t = useT();
  if (def.availability === 'unavailable') return <span className="ec-row-tag is-blocked"><Icon icon={Ban} size="sm" />{t('nicht verfügbar', 'not available')}</span>;
  if (seen?.status === 'missing_secret') return <span className="ec-row-tag is-key"><Icon icon={KeyRound} size="sm" />{t('Schlüssel', 'key')}</span>;
  if (seen?.status === 'error' && !seen.result) return <span className="ec-row-tag is-error"><Icon icon={CircleAlert} size="sm" />{t('Fehler', 'error')}</span>;
  const latest = seen?.result?.latest;
  if (!latest || !seen?.result) return <span className="ec-row-tag ui-faint">{def.availability === 'key' ? t('mit Schlüssel', 'with key') : '–'}</span>;
  return <span className={cx('ec-row-value ui-mono', seen.status === 'error' && 'is-stale')}>{valueWithUnit(latest.v, def, seen.result.unit)}</span>;
}

export function Catalog() {
  const t = useT();
  const { query, group, favoritesOnly, selected, seen } = useEconomyUi();
  const favorites = useFavorites();
  const [loading, setLoading] = useState<{ done: number; total: number } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const all = useMemo(() => catalog(), []);

  const q = query.trim().toLowerCase();
  const shown = all.filter(({ def }) => (group === 'all' || def.group === group) && (!favoritesOnly || favorites.includes(def.id))
    && (!q || `${def.name.de} ${def.name.en} ${def.id} ${def.unit}`.toLowerCase().includes(q)));

  const loadAll = async () => {
    if (loading) { abort.current?.abort(); return; }
    const todo = shown.filter(({ def }) => def.availability === 'ok' && !seen[def.id]?.result);
    const ctrl = new AbortController();
    abort.current = ctrl;
    setLoading({ done: 0, total: todo.length });
    for (const [n, { def }] of todo.entries()) {
      if (ctrl.signal.aborted) break;
      const range = defaultRange(def.id);
      if (range) {
        try {
          const r = await series(def.id, range, { signal: ctrl.signal });
          remember(def.id, r.status, r);
        } catch (e) {
          if (isAbort(e)) break;
          remember(def.id, (e as { kind?: string }).kind === 'missing_secret' ? 'missing_secret' : 'error', null);
        }
      }
      setLoading({ done: n + 1, total: todo.length });
    }
    setLoading(null);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>('button.ec-row') ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[Math.max(0, Math.min(buttons.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) { e.preventDefault(); next.focus(); next.click(); }
  };

  return (
    <div className="ec-catalog">
      <div className="ec-catalog-tools">
        <SearchField value={query} onChange={(v) => useEconomyUi.setState({ query: v })} label={t('Reihen durchsuchen', 'Search series')} placeholder={t('Reihe suchen', 'Search series')} />
        <div className="ec-catalog-row">
          <Select
            label={t('Gruppe', 'Group')} size="sm" value={group} onChange={(v) => useEconomyUi.setState({ group: v })}
            options={[{ value: 'all', label: t('Alle Gruppen', 'All groups') }, ...GROUPS.map((g) => ({ value: g.id as string, label: t.bi(g.name) }))]}
          />
          <Checkbox checked={favoritesOnly} onChange={(v) => useEconomyUi.setState({ favoritesOnly: v })} label={t('Merkliste', 'Watch list')} />
        </div>
      </div>
      {shown.length ? (
        <ul ref={list} className="ec-rows" aria-label={t('Reihen', 'Series')} onKeyDown={onKeyDown}>
          {GROUPS.filter((g) => shown.some((s) => s.def.group === g.id)).map((g) => (
            <li key={g.id} className="ec-group">
              <span className="ec-group-name ui-caps">{t.bi(g.name)}</span>
              <ul>
                {shown.filter((s) => s.def.group === g.id).map(({ def }) => (
                  <li key={def.id}>
                    <button
                      type="button" className={cx('ec-row', selected === def.id && 'is-selected', def.availability === 'unavailable' && 'is-unavailable')}
                      aria-current={selected === def.id ? 'true' : undefined} onClick={() => useEconomyUi.setState({ selected: def.id })}
                    >
                      {favorites.includes(def.id) ? <Icon icon={Star} size="sm" className="ec-fav" /> : <span className="ec-fav-gap" />}
                      <span className="ec-row-name">{t.bi(def.name)}</span>
                      <RowValue def={def} seen={seen[def.id]} />
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState compact title={t('Keine Reihe passt', 'No series matches')} detail={favoritesOnly && !favorites.length ? t('Die Merkliste ist leer. Reihen über den Stern in der Detailansicht merken.', 'The watch list is empty. Add series with the star in the detail view.') : undefined} />
      )}
      <footer className="ec-catalog-foot">
        <Tooltip content={t('Ruft die angezeigten, noch nicht geladenen Reihen nacheinander ab (je Anbieter mit Mindestabstand).', 'Requests the shown series that are not loaded yet, one after another (with minimum spacing per provider).')}>
          <Button size="sm" icon={loading ? X : Download} onClick={() => void loadAll()}>
            {loading ? t(`${loading.done} von ${loading.total} geladen · Abbrechen`, `${loading.done} of ${loading.total} loaded · Cancel`) : t('Werte der Liste laden', 'Load values of the list')}
          </Button>
        </Tooltip>
        <span className="ui-faint">{t(`${shown.length} von ${all.length} Reihen`, `${shown.length} of ${all.length} series`)}</span>
      </footer>
    </div>
  );
}
