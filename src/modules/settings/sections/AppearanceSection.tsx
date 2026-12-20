/**
 * Appearance: vier dunkle Farbschemata, Schriftgröße, Dichte, Skalierung, Animationen. Die Hülle (`App.tsx`) überträgt jede
 * Änderung sofort auf das Dokument, auch in abgelösten Fenstern.
 */
import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { useT } from '@/core/i18n';
import { DEFAULTS, setSetting, useSetting, useSettings } from '@/core/settings';
import { Badge, Button, DENSITIES, Icon, Kbd, Segmented, Slider, THEMES, tokenColor, useThemeVersion, type Density, type ThemeName } from '@/ui';
import { dprPercent, useScreenInfo } from '@/shell/ScaleHint';
import { Group, Row, SwitchRow } from '../parts';

const THEME_TEXT: Record<ThemeName, { name: string; de: string; en: string }> = {
  gotham: { name: 'Gotham', de: 'Standard nach der Farbpalette aus Anforderung 04.1', en: 'Default, palette from requirement 04.1' },
  graphite: { name: 'Graphite', de: 'Neutrales, etwas helleres Anthrazit', en: 'Neutral, slightly lighter anthracite' },
  midnight: { name: 'Midnight', de: 'Tiefes Blauschwarz für dunkle Räume', en: 'Deep blue-black for dark rooms' },
  contrast: { name: 'High Contrast', de: 'Schwarz mit hellen Linien und kräftigen Farben', en: 'Black with bright lines and strong colours' },
};
const DENSITY_TEXT: Record<Density, { de: string; en: string }> = {
  compact: { de: 'Kompakt', en: 'Compact' }, normal: { de: 'Normal', en: 'Normal' }, comfortable: { de: 'Großzügig', en: 'Comfortable' },
};
/** Grenzen wie `applyAppearance` (Schrift 11 bis 18 px) und die Tokens (Skalierung 0,8 bis 2) */
const FONT_MIN = 11;
const FONT_MAX = 16;
const SCALE_MIN = 0.8;
const SCALE_MAX = 2;
const SCALE_PRESETS = [1, 1.25, 1.5, 2];
const SWATCHES = ['--bg', '--panel', '--raised', '--line', '--text', '--text-2', '--accent', '--live', '--critical', '--warn', '--info', '--ai'] as const;

function ThemePicker() {
  const t = useT();
  const theme = useSetting('appearance.theme');
  const pick = (id: ThemeName) => setSetting('appearance.theme', id);
  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = THEMES[(i + d + THEMES.length) % THEMES.length];
    pick(next);
    requestAnimationFrame(() => (document.querySelector(`[data-theme-card="${next}"]`) as HTMLElement | null)?.focus());
  };
  return (
    <div className="set-themes" role="radiogroup" aria-label={t('Farbschema', 'Colour scheme')}>
      {THEMES.map((id, i) => (
        <button
          key={id} type="button" role="radio" aria-checked={theme === id} tabIndex={theme === id ? 0 : -1} data-theme-card={id}
          className="set-theme" onClick={() => pick(id)} onKeyDown={(e) => onKeyDown(e, i)}
        >
          <b>{theme === id && <Icon icon={Check} size="sm" />}{THEME_TEXT[id].name}</b>
          <span>{t(THEME_TEXT[id].de, THEME_TEXT[id].en)}</span>
        </button>
      ))}
    </div>
  );
}

/** Farben des aktiven Themes, aus den Tokens gelesen */
function Swatches() {
  const t = useT();
  useThemeVersion();
  const NAMES: Record<string, [string, string]> = {
    '--bg': ['Hauptfenster', 'Main window'], '--panel': ['Panels', 'Panels'], '--raised': ['Erhöht', 'Raised'], '--line': ['Trennlinien', 'Dividers'],
    '--text': ['Primärtext', 'Primary text'], '--text-2': ['Sekundärtext', 'Secondary text'], '--accent': ['Auswahl', 'Selection'], '--live': ['Live', 'Live'],
    '--critical': ['Kritisch', 'Critical'], '--warn': ['Warnung', 'Warning'], '--info': ['Information', 'Information'], '--ai': ['KI-Akzent', 'AI accent'],
  };
  return (
    <div className="set-swatches" aria-label={t('Farben des aktiven Farbschemas', 'Colours of the active scheme')}>
      {SWATCHES.map((v) => (
        <span key={v} className="set-swatch">
          <i style={{ background: `var(${v})` }} aria-hidden />
          {t(NAMES[v][0], NAMES[v][1])}
          <code>{hex(tokenColor(v))}</code>
        </span>
      ))}
    </div>
  );
}
const hex = (rgba: string) => {
  const m = /rgba\((\d+),(\d+),(\d+)/.exec(rgba);
  return m ? `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : rgba;
};

/** Skalierung: während des Ziehens nur lokal, übernommen beim Loslassen (sonst richtet sich die ganze Oberfläche bei jedem Schritt neu aus) */
function ScaleControl() {
  const t = useT();
  const scale = useSetting('appearance.scale');
  const [draft, setDraft] = useState(scale);
  useEffect(() => setDraft(scale), [scale]);
  const commit = (v: number) => setSetting('appearance.scale', Math.round(Math.min(SCALE_MAX, Math.max(SCALE_MIN, v)) * 100) / 100);
  return (
    <div className="set-scale" data-scale-control="">
      <Slider
        label={t('Skalierung', 'Scaling')} hideLabel min={SCALE_MIN} max={SCALE_MAX} step={0.05} value={draft} onChange={setDraft} onCommit={commit}
        format={(v) => `${Math.round(v * 100)} %`}
      />
      {SCALE_PRESETS.map((p) => <Button key={p} size="sm" active={Math.abs(scale - p) < 0.001} onClick={() => commit(p)}>{`${Math.round(p * 100)} %`}</Button>)}
    </div>
  );
}

/** Erklärung zur Skalierung; auf sehr großer Fläche ohne Windows-Skalierung mit den gemessenen Werten (Befund V-B1) */
function ScaleHintText() {
  const t = useT();
  const screen = useScreenInfo();
  const scale = useSetting('appearance.scale');
  const base = t('Vergrößert die ganze Oberfläche, zusätzlich zur Skalierung von Windows. Übernommen beim Loslassen.', 'Enlarges the whole interface, in addition to Windows scaling. Applied on release.');
  if (!screen.large) return <>{base}</>;
  return (
    <>
      {base}
      <span className="set-note is-large-screen" data-hint="large-screen-row" style={{ display: 'block', marginTop: 'var(--sp-2)' }}>
        {scale <= 1
          ? t(`Große Auflösung erkannt: Fenster ${screen.width} × ${screen.height} Pixel bei Windows-Skalierung ${dprPercent(screen.dpr)} %. Damit die Schrift gut lesbar ist, hier 150 % bis 200 % wählen.`,
            `Large resolution detected: window ${screen.width} × ${screen.height} pixels at Windows scaling ${dprPercent(screen.dpr)} %. For readable text, choose 150 % to 200 % here.`)
          : t(`Große Auflösung: Fenster ${screen.width} × ${screen.height} Pixel bei Windows-Skalierung ${dprPercent(screen.dpr)} %.`,
            `Large resolution: window ${screen.width} × ${screen.height} pixels at Windows scaling ${dprPercent(screen.dpr)} %.`)}
      </span>
    </>
  );
}

export default function AppearanceSection() {
  const t = useT();
  const fontSize = useSetting('appearance.fontSize');
  const density = useSetting('appearance.density');
  return (
    <>
      <Group title={t('Farbschema', 'Colour scheme')} note={t('Alle vier Schemata sind dunkel. Kontraste halten mindestens 4,5:1 für Text ein.', 'All four schemes are dark. Text contrast is at least 4.5:1.')}>
        <Row label={t('Schema', 'Scheme')} k="appearance.theme" stacked><ThemePicker /></Row>
        <Row label={t('Farben des aktiven Schemas', 'Colours of the active scheme')} stacked><Swatches /></Row>
      </Group>

      <Group title={t('Schrift, Dichte, Skalierung', 'Font, density, scaling')}>
        <Row label={t('Schriftgröße', 'Font size')} hint={t('Grundschrift der Oberfläche. Technische Beschriftungen wachsen anteilig mit.', 'Base font of the interface. Technical labels grow proportionally.')} k="appearance.fontSize">
          <div className="set-scale">
            <Slider label={t('Schriftgröße', 'Font size')} hideLabel min={FONT_MIN} max={FONT_MAX} step={1} value={fontSize} onChange={(v) => setSetting('appearance.fontSize', v)} format={(v) => `${v} px`} />
          </div>
        </Row>
        <Row label={t('Informationsdichte', 'Information density')} hint={t('Höhe von Zeilen, Feldern und Kopfzeilen. Kompakt zeigt am meisten auf einmal.', 'Height of rows, fields and headers. Compact shows the most at once.')} k="appearance.density">
          <Segmented<Density> size="sm" label={t('Informationsdichte', 'Information density')} value={density} onChange={(v) => setSetting('appearance.density', v)} options={DENSITIES.map((d) => ({ value: d, label: t(DENSITY_TEXT[d].de, DENSITY_TEXT[d].en) }))} />
        </Row>
        <Row label={t('Skalierung', 'Scaling')} hint={<ScaleHintText />} k="appearance.scale">
          <ScaleControl />
        </Row>
        <SwitchRow k="appearance.animations" label={t('Übergangsanimationen', 'Transition animations')} hint={t('Aus: keine Übergänge, kein Laufband-Gleiten der Ticker, Kartenflüge springen direkt.', 'Off: no transitions, no ticker scrolling, map flights jump directly.')} />
      </Group>

      <Group title={t('Vorschau', 'Preview')}>
        <div className="set-pad">
          <div className="set-preview">
            <small>{t('Überschrift technisch', 'Technical heading')}</small>
            <p>{t('Standardtext der Oberfläche in der gewählten Größe und Dichte.', 'Standard interface text at the chosen size and density.')} <span className="ui-mono">{t('Technische Werte in IBM Plex Mono', 'Technical values in IBM Plex Mono')}</span></p>
            <div className="set-actions">
              <Button size="sm" variant="primary">{t('Primär', 'Primary')}</Button>
              <Button size="sm">{t('Standard', 'Default')}</Button>
              <Badge tone="accent">{t('Bestätigt', 'Confirmed')}</Badge>
              <Badge tone="warn">{t('Warnung', 'Warning')}</Badge>
              <Badge tone="critical">{t('Kritisch', 'Critical')}</Badge>
              <Badge tone="ai">{t('KI-Text', 'AI text')}</Badge>
              <Kbd keys="Ctrl+K" />
            </div>
          </div>
        </div>
      </Group>
      <p className="set-inline-note">
        {t('Standard: ', 'Default: ')}{THEME_TEXT[DEFAULTS['appearance.theme']].name}, {DEFAULTS['appearance.fontSize']} px, {t(DENSITY_TEXT[DEFAULTS['appearance.density']].de, DENSITY_TEXT[DEFAULTS['appearance.density']].en)}, 100 %.
        {' '}<ResetAll />
      </p>
    </>
  );
}

const APPEARANCE_KEYS = ['appearance.theme', 'appearance.fontSize', 'appearance.density', 'appearance.scale', 'appearance.animations'] as const;
function ResetAll() {
  const t = useT();
  const changed = useSettings((s) => APPEARANCE_KEYS.some((k) => s.values[k] !== DEFAULTS[k]));
  if (!changed) return null;
  return <Button size="sm" variant="ghost" onClick={() => APPEARANCE_KEYS.forEach((k) => setSetting(k, DEFAULTS[k] as never))}>{t('Darstellung auf Standard zurücksetzen', 'Reset appearance to default')}</Button>;
}
