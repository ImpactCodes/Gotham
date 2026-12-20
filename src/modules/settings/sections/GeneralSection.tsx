/** General: Startansicht, Sitzung, Angaben zu dieser Installation. */
import { Info } from 'lucide-react';
import { fmtBytes, fmtDateTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { Button, ErrorState, KeyValue, LoadingState } from '@/ui';
import { navViews } from '@/shell/nav-model';
import { systemInfo, useLoad } from '../data';
import { Group, SelectRow, SwitchRow } from '../parts';
import { openAbout } from '../state';

export default function GeneralSection() {
  const t = useT();
  const info = useLoad(systemInfo);
  const { main, more } = navViews();
  const views = [...main, ...more].map((v) => ({ value: v.def.id, label: `${t.bi(v.def)}`, description: v.def.nav === 'more' ? t('Menü „Mehr“', '“More” menu') : undefined }));
  const startKnown = registry.views.size > 0;

  return (
    <>
      <Group title={t('Start', 'Start')}>
        <SelectRow
          k="general.startView" label={t('Startansicht', 'Start view')} options={views}
          hint={startKnown
            ? t('Erscheint beim Start, wenn keine Sitzung wiederhergestellt wird, in neuen Arbeitsbereichen und beim Klick auf das Logo.', 'Shown at start when no session is restored, in new workspaces and when clicking the logo.')
            : t('Es sind noch keine Ansichten registriert.', 'No views are registered yet.')}
        />
        <SwitchRow
          k="general.restoreSession" label={t('Sitzung wiederherstellen', 'Restore session')}
          hint={t('Tabs, Panels, Splittergrößen und schwebende Fenster des aktiven Arbeitsbereichs beim nächsten Start wiederherstellen.', 'Restore tabs, panels, splitter sizes and floating windows of the active workspace at the next start.')}
        />
      </Group>

      <Group title={t('Diese Installation', 'This installation')} actions={<Button size="sm" icon={Info} onClick={openAbout}>{t('Über Palantir GOTHAM', 'About Palantir GOTHAM')}</Button>}>
        <div className="set-pad">
          {info.error ? <ErrorState compact title={t('Systemangaben nicht lesbar', 'System details not readable')} detail={info.error} onRetry={info.reload} />
            : !info.data ? <LoadingState compact />
            : (
              <KeyValue items={[
                { label: t('Version', 'Version'), value: info.data.appVersion, mono: true },
                { label: t('Laufzeit', 'Runtime'), value: info.data.runtime === 'tauri' ? t('Desktop-App (Tauri, WebView2)', 'Desktop app (Tauri, WebView2)') : t('Entwicklungsbrücke im Browser (gotham-dev)', 'Development bridge in the browser (gotham-dev)') },
                { label: t('Betriebssystem', 'Operating system'), value: info.data.os, mono: true },
                { label: t('Datenordner', 'Data folder'), value: info.data.dataDir, mono: true, copy: info.data.dataDir },
                { label: t('Datenbank', 'Database'), value: `${fmtBytes(info.data.dbSizeBytes)} · ${t('Schema', 'schema')} ${info.data.schemaVersion}`, mono: true },
                { label: t('Kern gestartet', 'Core started'), value: fmtDateTime(info.data.startedAt), mono: true },
              ]} />
            )}
        </div>
      </Group>
    </>
  );
}
