/** Einstieg je Fenster: Hauptfenster mit Hülle und Startbildschirm oder ein abgelöster Bereich (`?window=`). */
import { useEffect, useLayoutEffect } from 'react';
import { useSetting, useSettings } from '@/core/settings';
import { applyAppearance, UiHost, type Appearance } from '@/ui';
import { startBoot, useBoot } from '@/shell/boot';
import { Detached, targetNeedsLayers } from '@/shell/Detached';
import { WINDOW_TARGET } from '@/shell/layout';
import { Shell } from '@/shell/Shell';
import { Splash } from '@/shell/Splash';

const APPEARANCE_CACHE = 'gotham.appearance';

/** Letzte Darstellung sofort anwenden, damit der Start nicht erst im Standard-Theme erscheint. Aufruf vor dem ersten Zeichnen. */
export function applyCachedAppearance() {
  try {
    const cached = JSON.parse(localStorage.getItem(APPEARANCE_CACHE) ?? 'null') as Partial<Appearance> | null;
    if (cached && typeof cached === 'object') applyAppearance(cached);
  } catch { /* beschädigter Eintrag: Standarddarstellung */ }
}

/** Verbindet `appearance.*` und die Sprache mit dem Dokument. */
function useAppearance() {
  const loaded = useSettings((s) => s.loaded);
  const theme = useSetting('appearance.theme');
  const density = useSetting('appearance.density');
  const fontSize = useSetting('appearance.fontSize');
  const scale = useSetting('appearance.scale');
  const animations = useSetting('appearance.animations');
  const language = useSetting('general.language');

  useLayoutEffect(() => {
    if (!loaded) return; // bis dahin gilt die zuletzt gespeicherte Darstellung
    const appearance: Appearance = { theme, density, fontSize, scale, animations };
    applyAppearance(appearance);
    try { localStorage.setItem(APPEARANCE_CACHE, JSON.stringify(appearance)); } catch { /* Speicher nicht verfügbar */ }
  }, [loaded, theme, density, fontSize, scale, animations]);
  useEffect(() => { document.documentElement.lang = language; }, [language]);
}

function MainWindow() {
  const entered = useBoot((s) => s.entered);
  return (
    <>
      {entered && <Shell />}
      <Splash />
    </>
  );
}

export function App() {
  useAppearance();
  useEffect(() => {
    void startBoot(WINDOW_TARGET ? 'detached' : 'main', WINDOW_TARGET ? targetNeedsLayers(WINDOW_TARGET) : true);
  }, []);
  return (
    <>
      {WINDOW_TARGET ? <Detached target={WINDOW_TARGET} /> : <MainWindow />}
      <UiHost />
    </>
  );
}
