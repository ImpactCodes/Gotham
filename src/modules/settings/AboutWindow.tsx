/** Inhalt des Info-Fensters: kompakt, Listen zugeklappt; volle Ansicht unter Einstellungen, Über. */
import './settings.css';
import { Settings2 } from 'lucide-react';
import { useT } from '@/core/i18n';
import { closeWindow } from '@/core/store';
import { Button } from '@/ui';
import { AboutContent } from './About';
import { openSettings } from './state';

export default function AboutWindow({ windowId }: { windowId: string; props: unknown }) {
  const t = useT();
  return (
    <div className="set-about-window">
      <AboutContent compact />
      <div className="set-actions set-about-foot">
        <Button size="sm" icon={Settings2} onClick={() => { openSettings('about'); closeWindow(windowId); }}>{t('In den Einstellungen öffnen', 'Open in settings')}</Button>
      </div>
    </div>
  );
}
