import { createRoot } from 'react-dom/client';
import '@/ui';
import '@/shell/shell.css';
import { shellCall } from '@/core/rpc';
import { App, applyCachedAppearance } from './App';

applyCachedAppearance();

// Desktop-Anwendung: kein Browser-Kontextmenü außerhalb von Textfeldern (Umschalt hält es für die Entwicklung offen)
window.addEventListener('contextmenu', (e) => {
  const el = e.target as HTMLElement | null;
  if (e.shiftKey || el?.closest('input, textarea, [contenteditable=""], [contenteditable="true"], .ui-selectable')) return;
  e.preventDefault();
});

// Ohne StrictMode: Es würde in der Entwicklung jede Karte, jeden Player und jeden Detektor doppelt aufbauen.
createRoot(document.getElementById('root')!).render(<App />);

// Tauri hält das Fenster verborgen, bis der erste Inhalt gezeichnet ist (kein weißes Aufblitzen)
requestAnimationFrame(() => requestAnimationFrame(() => { void shellCall('window_ready').catch((e) => console.error('window_ready', e)); }));
