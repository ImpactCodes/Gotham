/**
 * Prüfseite der Hülle (http://127.0.0.1:1420/src/shell/dev/index.html). Sie startet die echte Hülle gegen den echten Kern,
 * registriert aber vorher Prüfansichten, Prüfpanels, ein Prüffenster und Prüfbefehle. Diese existieren nur auf dieser Seite.
 *   ?set=nav     nur die Ansichten (Navigation mit allen 22 Einträgen), keine Panels
 *   ?set=none    nichts registrieren: Zustand der Anwendung ohne Fachmodule
 */
import { createRoot } from 'react-dom/client';
import '@/ui';
import '@/shell/shell.css';
import { App, applyCachedAppearance } from '@/App';
import { registerFixtures } from './fixtures';

const set = new URLSearchParams(location.search).get('set') ?? 'all';
if (set !== 'none') registerFixtures(set === 'nav' ? 'nav' : 'all');

applyCachedAppearance();
createRoot(document.getElementById('root')!).render(<App />);
