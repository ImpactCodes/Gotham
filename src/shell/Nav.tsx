/** Hauptnavigation (44 px): Logo, die Bereiche aus 05.2, Menü „Mehr“, Befehlspalette und die Statusangaben aus 05.3. */
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { Command, Ellipsis, ExternalLink, Info, Keyboard, Languages, ListChecks, Maximize, Palette as PaletteIcon, Plus, Search } from 'lucide-react';
import { toggleFullscreen } from '@/core/actions';
import { fmtUsd, fmtUtc } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { setSetting, useSetting } from '@/core/settings';
import { useCombo } from '@/core/shortcuts';
import { activeView, openMenu, openView, useUi, type MenuItem } from '@/core/store';
import { cx, DENSITIES, Icon, Kbd, MenuButton, THEMES, Tooltip, useNow, useThemeVersion } from '@/ui';
import { LOGO_URL } from './brand';
import { useShellUi } from './Dialogs';
import { useAiView, useNetStatus } from './health';
import { detachArea } from './layout';
import { actionOfView, navViews, startView, type NavView } from './nav-model';


/** Pfeiltasten wandern durch die Einträge der Leiste. */
function onListKeys(e: React.KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('.sh-nav-item')];
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  const to = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (at + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
  items[to].focus();
}

function open(view: string, e?: { ctrlKey: boolean; metaKey: boolean; button?: number }) {
  openView(view, { newTab: !!e && (e.ctrlKey || e.metaKey || e.button === 1) });
}

/**
 * Eintrag der Leiste: immer nur das Symbol (Entscheidung des Nutzers, 19.12.2026). Der Name steht im Tooltip unter dem Symbol und
 * im Namen für Bildschirmleser; der aktive Bereich ist am Rahmen und an der Farbe zu erkennen.
 */
function NavItem({ v, active, measure }: { v: NavView; active: boolean; measure?: boolean }) {
  const t = useT();
  const combo = useCombo(actionOfView(v.def) ?? '');
  const name = t.bi(v.def);
  const inner = <Icon icon={v.def.icon} size="md" />;
  if (measure) return <span className={cx('sh-nav-item is-icon', active && 'is-on')}>{inner}</span>;
  const menu = (): MenuItem[] => [
    { label: t('Öffnen', 'Open'), icon: v.def.icon, shortcut: combo || undefined, run: () => open(v.def.id) },
    { label: t('In neuem Tab öffnen', 'Open in new tab'), icon: Plus, run: () => openView(v.def.id, { newTab: true }) },
    { label: t('In eigenes Fenster lösen', 'Detach to window'), icon: ExternalLink, run: () => void detachArea(`view:${v.def.id}`, name) },
  ];
  return (
    <Tooltip content={name.toUpperCase() === v.label ? v.label : `${v.label} · ${name}`} shortcut={combo || undefined} placement="bottom">
      <button
        type="button" className={cx('sh-nav-item is-icon', active && 'is-on')} aria-current={active ? 'page' : undefined} aria-label={v.label}
        onClick={(e) => open(v.def.id, e)} onAuxClick={(e) => { if (e.button === 1) open(v.def.id, e); }} onContextMenu={(e) => openMenu(e, menu())}
      >
        {inner}
      </button>
    </Tooltip>
  );
}

const Group = ({ items, active, measure }: { items: NavView[]; active: string; measure?: boolean }) => (
  <>
    {items.map((v, i) => (
      <Fragment key={v.def.id}>
        {i > 0 && items[i - 1].def.group !== v.def.group && <i className="sh-nav-sep" aria-hidden />}
        <NavItem v={v} active={v.def.id === active} measure={measure} />
      </Fragment>
    ))}
  </>
);

/** Wie viele Symbole von links her in die Leiste passen; was übersteht, wandert ins Menü „Mehr“. */
function useNavFit(items: NavView[], active: string) {
  const list = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(items.length);
  const count = items.length;

  useLayoutEffect(() => {
    const el = list.current;
    const pr = probe.current;
    if (!el || !pr) return;
    const update = () => {
      const avail = el.clientWidth;
      const row = pr.querySelector<HTMLElement>('[data-mode=icon]');
      const kids = [...(row?.children ?? [])] as HTMLElement[];
      const right = (k: HTMLElement) => k.offsetLeft + k.offsetWidth;
      // Wie viele Einträge passen von links her vollständig hinein
      let fits = 0;
      for (const k of kids) { if (k.classList.contains('sh-nav-item') && right(k) <= avail) fits++; }
      const next = Math.max(1, fits);
      setVisible((old) => (old === next ? old : next));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    for (const row of pr.children) ro.observe(row);
    return () => ro.disconnect();
  }, [count, active]);

  return { list, probe, visible };
}

const formats = new Map<string, Intl.DateTimeFormat>();
function berlin(locale: string, kind: 'date' | 'weekday' | 'time'): Intl.DateTimeFormat {
  const key = `${locale}/${kind}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, kind === 'time'
      ? { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short' }
      : { timeZone: 'Europe/Berlin', weekday: kind === 'weekday' ? 'short' : undefined, day: '2-digit', month: '2-digit', year: 'numeric' });
    formats.set(key, f);
  }
  return f;
}

function Clock({ compact }: { compact: boolean }) {
  const t = useT();
  const now = useNow(1000);
  const date = berlin(t.locale, compact ? 'date' : 'weekday').format(now);
  const parts = berlin(t.locale, 'time').formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const zone = part('timeZoneName');
  return (
    <>
      <Stat label={t('DATUM', 'DATE')} title={t('Datum in deutscher Ortszeit', 'Date in German local time')}>{date}</Stat>
      <Stat label="UTC" title={t('Koordinierte Weltzeit', 'Coordinated Universal Time')}>{fmtUtc(now)}</Stat>
      <Stat label={`DE ${zone}`} title={t(`Deutsche Ortszeit (${zone})`, `German local time (${zone})`)}>{`${part('hour')}:${part('minute')}:${part('second')}`}</Stat>
    </>
  );
}

function Stat({ label, title, onClick, tone, children }: { label: string; title: string; onClick?: () => void; tone?: string; children: React.ReactNode }) {
  const body = (
    <>
      <span className="sh-stat-k">{label}</span>
      <span className="sh-stat-v">{children}</span>
    </>
  );
  return (
    <Tooltip content={title}>
      {onClick
        ? <button type="button" className={cx('sh-stat', tone && `is-${tone}`)} onClick={onClick}>{body}</button>
        : <div className={cx('sh-stat', tone && `is-${tone}`)} tabIndex={0}>{body}</div>}
    </Tooltip>
  );
}

const Dot = ({ tone, pulse }: { tone: string; pulse?: boolean }) => <i className={cx('ui-dot', 'sh-dot', `t-${tone}`, pulse && 'is-live')} aria-hidden />;

function Status({ roomy }: { roomy: boolean }) {
  const t = useT();
  const net = useNetStatus();
  const ai = useAiView();
  const budget = useSetting('ai.budgetDailyUsd');
  const toSources = registry.views.has('sources') ? () => openView('sources') : undefined;
  const toSettings = registry.views.has('settings') ? () => openView('settings') : undefined;
  return (
    <div className="sh-stats" role="group" aria-label={t('Systemstatus', 'System status')}>
      <Stat label={t('NETZ', 'NETWORK')} title={net.title} onClick={toSources}><Dot tone={net.tone} pulse={net.pulse} />{net.label}</Stat>
      <Stat label="CLAUDE" title={ai.title} onClick={toSettings}><Dot tone={ai.tone} />{ai.label}</Stat>
      <Stat label={t('MODELL', 'MODEL')} title={ai.modelFull ?? t('Für den Standardmodus ist kein Modell gewählt.', 'No model is selected for the default mode.')} onClick={toSettings}>
        <span className="sh-stat-model">{ai.model}</span>
      </Stat>
      <Stat label={t('API HEUTE', 'API TODAY')} title={ai.usageTitle} tone={ai.usageTone} onClick={toSettings}>
        {ai.usage}{roomy && ai.usage !== '–' && <span className="sh-stat-dim"> / {fmtUsd(budget)}</span>}
      </Stat>
      <i className="sh-nav-sep" aria-hidden />
      <Clock compact={!roomy} />
    </div>
  );
}

export function Nav() {
  const t = useT();
  const root = useRef<HTMLElement>(null);
  const active = useUi(activeView);
  const theme = useSetting('appearance.theme');
  const density = useSetting('appearance.density');
  const language = useSetting('general.language');
  const paletteCombo = useCombo('palette.open');
  const fullscreenCombo = useCombo('window.fullscreen');
  const { main, more } = navViews();
  const { list, probe, visible } = useNavFit(main, active);
  const [width, setWidth] = useState(1920);
  const appearance = useThemeVersion(); // Skalierung ändert die nutzbare Breite

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const read = () => {
      const unit = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--scale')) || 1;
      setWidth(Math.round(el.clientWidth / unit));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [appearance]);
  const compact = width < 1560;
  const wide = width >= 2200;

  // Was nicht mehr in die Leiste passt, steht im Menü. Der aktive Eintrag bleibt immer sichtbar.
  let shown = main;
  let overflow: NavView[] = [];
  if (visible < main.length) {
    shown = main.slice(0, visible);
    overflow = main.slice(visible);
    const at = overflow.findIndex((v) => v.def.id === active);
    if (at >= 0 && shown.length) { const [act] = overflow.splice(at, 1); overflow.unshift(shown.pop()!); shown.push(act); }
  }

  const about = registry.commands.get('app.about');
  const viewItem = (v: NavView): MenuItem => ({ label: t.bi(v.def), icon: v.def.icon, checked: v.def.id === active ? true : undefined, run: () => open(v.def.id) });
  const moreItems = (): MenuItem[] => {
    const views = [...overflow, ...more].map(viewItem);
    return [
      ...views,
      ...(views.length ? [{ separator: true }] : []),
      { label: t('Befehlspalette', 'Command palette'), icon: Command, shortcut: paletteCombo || undefined, run: () => useUi.getState().set({ paletteOpen: true }) },
      { label: t('Tastenkürzel', 'Keyboard shortcuts'), icon: Keyboard, run: () => useUi.getState().set({ helpOpen: true }) },
      { label: t('Vollbild', 'Fullscreen'), icon: Maximize, shortcut: fullscreenCombo || undefined, run: () => void toggleFullscreen() },
      { separator: true },
      {
        label: t('Darstellung', 'Appearance'), icon: PaletteIcon, items: [
          ...THEMES.map((id): MenuItem => ({ label: THEME_NAME[id], checked: theme === id, run: () => setSetting('appearance.theme', id) })),
          { separator: true },
          ...DENSITIES.map((id): MenuItem => ({ label: t(DENSITY_NAME[id].de, DENSITY_NAME[id].en), checked: density === id, run: () => setSetting('appearance.density', id) })),
        ],
      },
      {
        label: t('Sprache', 'Language'), icon: Languages, items: [
          { label: 'Deutsch', checked: language === 'de', run: () => setSetting('general.language', 'de') },
          { label: 'English', checked: language === 'en', run: () => setSetting('general.language', 'en') },
        ],
      },
      { label: t('Startprotokoll', 'Startup log'), icon: ListChecks, run: () => useShellUi.setState({ bootLog: true }) },
      // Info-Fenster des Moduls „Einstellungen“ (Version, Lizenzen, Pflichtangaben); fehlt es in diesem Build, entfällt der Eintrag
      ...(about ? [{ separator: true } as MenuItem, { label: t('Über Palantir GOTHAM', 'About Palantir GOTHAM'), icon: Info, run: () => void about.run() }] : []),
    ];
  };

  return (
    <header ref={root} className={cx('sh-nav', compact && 'is-compact')}>
      <Tooltip content={t('Zur Startansicht', 'Go to start view')}>
        <button type="button" className="sh-brand" aria-label="Palantir GOTHAM" onClick={() => openView(startView())}>
          <img src={LOGO_URL} alt="" draggable={false} />
          <span className="sh-wordmark">Palantir <b>GOTHAM</b></span>
        </button>
      </Tooltip>

      <nav ref={list} className="sh-nav-list" aria-label={t('Hauptnavigation', 'Main navigation')} onKeyDown={onListKeys}>
        <Group items={shown} active={active} />
      </nav>
      <div className="sh-nav-more">
        <MenuButton label={t('MEHR', 'MORE')} icon={Ellipsis} iconOnly={compact} variant="ghost" size="sm" placement="bottom-end" items={moreItems} />
      </div>
      <div ref={probe} className="sh-nav-probe" aria-hidden>
        <div data-mode="icon"><Group items={main} active={active} measure /></div>
      </div>

      <Tooltip content={t('Befehle, Ansichten und Layouts suchen', 'Search commands, views and layouts')} shortcut={paletteCombo || undefined}>
        <button type="button" className={cx('sh-nav-search', wide && 'is-wide')} aria-label={t('Befehlspalette', 'Command palette')} onClick={() => useUi.getState().set({ paletteOpen: true })}>
          <Icon icon={Search} />
          {wide && <span>{t('Suchen, Befehle …', 'Search, commands …')}</span>}
          {wide && paletteCombo && <Kbd keys={paletteCombo} />}
        </button>
      </Tooltip>
      <Status roomy={wide} />
    </header>
  );
}

const THEME_NAME: Record<string, string> = { gotham: 'Gotham', graphite: 'Graphite', midnight: 'Midnight', contrast: 'High Contrast' };
const DENSITY_NAME: Record<string, { de: string; en: string }> = {
  compact: { de: 'Dichte: kompakt', en: 'Density: compact' },
  normal: { de: 'Dichte: normal', en: 'Density: normal' },
  comfortable: { de: 'Dichte: komfortabel', en: 'Density: comfortable' },
};
