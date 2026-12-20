/**
 * Schema eines Layouts zum Bearbeiten im Hauptfenster: dieselben Spalten und Anteile wie im Operations-Fenster, als Kacheln.
 * Splitter ändern die Größen, die Pfeile sortieren um; alles wird sofort gespeichert (`ops.customLayouts`).
 */
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Flag, Globe2, PanelsTopLeft, Plus, X, type LucideIcon } from 'lucide-react';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import type { MenuItem } from '@/core/store';
import { Checkbox, cx, Icon, IconButton, MenuButton, Split, type SplitItem } from '@/ui';
import {
  addSlot, areaCatalog, areaInfo, areasOf, canMove, kindName, MAX_COLUMNS, MAX_SLOTS, moveSlot, removeSlot, updateArrangement, withColumnShares,
  withSlotShares, withTicker, type AreaId, type MoveDir, type OpsArrangement, type OpsLayoutId, type TickerId,
} from './logic';

const MOVES: { dir: MoveDir; icon: LucideIcon; de: string; en: string }[] = [
  { dir: 'left', icon: ArrowLeft, de: 'Nach links', en: 'Move left' },
  { dir: 'up', icon: ArrowUp, de: 'Nach oben', en: 'Move up' },
  { dir: 'down', icon: ArrowDown, de: 'Nach unten', en: 'Move down' },
  { dir: 'right', icon: ArrowRight, de: 'Nach rechts', en: 'Move right' },
];
const TICKERS: { id: TickerId; icon: LucideIcon; de: string; en: string }[] = [
  { id: 'ticker-de', icon: Flag, de: 'Ticker Deutschland', en: 'Germany ticker' },
  { id: 'ticker-world', icon: Globe2, de: 'Ticker Welt', en: 'World ticker' },
];

function Tile({ layout, arrangement, area }: { layout: OpsLayoutId; arrangement: OpsArrangement; area: AreaId }) {
  const t = useT();
  const info = areaInfo(area);
  const name = t.bi(info);
  // Art nur nennen, wenn sie etwas sagt (bei der Karte wäre es „Karte · Karte“)
  const kind = info.available ? t.bi(kindName(info.kind)) : t('nicht in diesem Build', 'not in this build');
  return (
    <div className={cx('ops-tile', info.kind === 'map' && 'is-map', !info.available && 'is-missing')} role="group" aria-label={name}>
      <div className="ops-tile-name">{info.icon && <Icon icon={info.icon} size="sm" />}<span title={name}>{name}</span></div>
      {kind.toLowerCase() !== name.toLowerCase() && <span className={cx('ops-tile-kind', !info.available && 'is-warn')}>{kind}</span>}
      <div className="ops-tile-tools" role="toolbar" aria-label={t(`${name} anordnen`, `Arrange ${name}`)}>
        {MOVES.map((m) => (
          <IconButton
            key={m.dir} size="sm" icon={m.icon} label={t(`${name}: ${m.de}`, `${name}: ${m.en}`)} disabled={!canMove(arrangement, area, m.dir)}
            onClick={() => updateArrangement(layout, (a) => moveSlot(a, area, m.dir))}
          />
        ))}
        <IconButton size="sm" icon={X} danger label={t(`${name} entfernen`, `Remove ${name}`)} onClick={() => updateArrangement(layout, (a) => removeSlot(a, area))} />
      </div>
    </div>
  );
}

export function Schematic({ layout, arrangement }: { layout: OpsLayoutId; arrangement: OpsArrangement }) {
  const t = useT();
  const taken = areasOf(arrangement);
  const add = (area: AreaId, column?: string) => updateArrangement(layout, (a) => addSlot(a, area, column));
  const addItems = (): MenuItem[] => {
    const free = areaCatalog().filter((a) => !taken.includes(a.id));
    if (!free.length) return [{ label: t('Alle verfügbaren Bereiche sind schon im Layout', 'All available areas are already in the layout'), disabled: true }];
    return (['map', 'panel', 'side', 'main'] as const).flatMap((kind): MenuItem[] => {
      const list = free.filter((a) => a.kind === kind);
      return list.length ? [{
        label: t.bi(kindName(kind)),
        items: list.map((a): MenuItem => ({
          label: t.bi(a), icon: a.icon ?? undefined,
          items: [
            ...arrangement.columns.map((c, i): MenuItem => ({ label: t(`Spalte ${i + 1}`, `Column ${i + 1}`), disabled: c.slots.length >= MAX_SLOTS, run: () => add(a.id, c.id) })),
            { label: t('Neue Spalte rechts', 'New column on the right'), icon: Plus, disabled: arrangement.columns.length >= MAX_COLUMNS, run: () => add(a.id) },
          ],
        })),
      }] : [];
    });
  };

  const columns: SplitItem[] = arrangement.columns.map((col) => ({
    id: col.id, min: 120, share: col.share,
    node: (
      <Split
        direction="column"
        items={col.slots.map((s): SplitItem => ({ id: s.area, min: 64, share: s.share, node: <Tile layout={layout} arrangement={arrangement} area={s.area} /> }))}
        sizes={Object.fromEntries(col.slots.map((s) => [s.area, s.share]))}
        onSizes={(next) => updateArrangement(layout, (a) => withSlotShares(a, col.id, next))}
      />
    ),
  }));
  const tickerDefs = TICKERS.filter((x) => registry.panels.has(x.id));

  return (
    <div className="ops-col" style={{ gap: 'var(--sp-3)' }}>
      <div className="ops-row">
        <MenuButton size="sm" icon={Plus} label={t('Bereich hinzufügen', 'Add area')} items={addItems} />
        {tickerDefs.map((x) => (
          <Checkbox key={x.id} checked={arrangement.tickers.includes(x.id)} label={t(x.de, x.en)} onChange={(on) => updateArrangement(layout, (a) => withTicker(a, x.id, on))} />
        ))}
      </div>
      <div className="ops-schema" aria-label={t('Aufteilung des Bildschirms', 'Screen arrangement')}>
        <div className="ops-schema-grid">
          {arrangement.columns.length ? (
            <Split
              direction="row" items={columns}
              sizes={Object.fromEntries(arrangement.columns.map((c) => [c.id, c.share]))}
              onSizes={(next) => updateArrangement(layout, (a) => withColumnShares(a, next))}
            />
          ) : (
            <div className="ops-tile is-missing" style={{ justifyContent: 'center', alignItems: 'center' }}>
              <Icon icon={PanelsTopLeft} />
              <span className="ops-tile-kind">{t('Kein Bereich. „Bereich hinzufügen“ oder zurücksetzen.', 'No area. “Add area” or reset.')}</span>
            </div>
          )}
        </div>
        {arrangement.tickers.map((id) => {
          const x = TICKERS.find((k) => k.id === id)!;
          return <div key={id} className="ops-schema-ticker"><Icon icon={x.icon} size="sm" />{t(x.de, x.en)}</div>;
        })}
      </div>
      <p className="ops-note">
        {t('Trennlinien mit der Maus oder mit Pfeiltasten verschieben (Doppelklick setzt zwei Nachbarn zurück). Jede Änderung wird sofort gespeichert; ein laufender Operations Mode übernimmt sie gleich.',
          'Move the dividers with the mouse or arrow keys (double-click resets two neighbours). Every change is saved at once; a running operations mode applies it immediately.')}
      </p>
    </div>
  );
}
