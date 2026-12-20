/**
 * Workspace: gespeicherte Arbeitslayouts (Tabelle `workspaces`) mit denselben Funktionen wie das Menü der Hülle, dazu die
 * beiden Ticker und das Zurücksetzen der Anordnung. Die Sitzung speichert Tabs, Panels und Fenster je Arbeitsbereich.
 */
import { useEffect, useState } from 'react';
import { Copy, FolderInput, LayoutTemplate, Pencil, Plus, Trash2 } from 'lucide-react';
import { fmtDateTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { Badge, Button, confirmDialog, ErrorState, IconButton } from '@/ui';
import { promptText } from '@/shell/Dialogs';
import { resetLayout } from '@/shell/layout';
import { createWorkspace, deleteWorkspace, loadWorkspaces, openWorkspace, renameWorkspace, useWorkspaces } from '@/shell/workspaces';
import { errorText } from '../data';
import { Group, SwitchRow } from '../parts';

export default function WorkspaceSection() {
  const t = useT();
  const active = useSetting('workspace.active');
  const { list, loaded } = useWorkspaces();
  const [error, setError] = useState<string | null>(null);
  const reload = () => loadWorkspaces().then(() => setError(null), (e) => setError(errorText(e)));
  useEffect(() => { void reload(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (copy: boolean) => {
    const name = await promptText({ title: copy ? t('Layout als neuen Arbeitsbereich speichern', 'Save layout as new workspace') : t('Neuer leerer Arbeitsbereich', 'New empty workspace'), label: t('Name', 'Name'), confirm: t('Anlegen', 'Create') });
    if (name) await createWorkspace(name, copy);
  };
  const rename = async (id: string, current: string) => {
    const name = await promptText({ title: t('Arbeitsbereich umbenennen', 'Rename workspace'), label: t('Name', 'Name'), initial: current, confirm: t('Umbenennen', 'Rename') });
    if (name && name !== current) await renameWorkspace(id, name);
  };
  const remove = async (id: string, name: string) => {
    const ok = await confirmDialog({
      title: t(`„${name}“ löschen?`, `Delete “${name}”?`), danger: true, confirm: t('Löschen', 'Delete'),
      text: t('Gelöscht werden nur Anordnung, Tabs und Fenster dieses Arbeitsbereichs. Fälle, Dokumente und andere Daten bleiben unberührt.', 'Only the arrangement, tabs and windows of this workspace are deleted. Cases, documents and other data stay untouched.'),
    });
    if (ok) await deleteWorkspace(id);
  };

  return (
    <>
      <Group
        title={t('Arbeitsbereiche', 'Workspaces')}
        actions={<>
          <Button size="sm" icon={Copy} onClick={() => void create(true)}>{t('Aktuelles Layout speichern als …', 'Save current layout as …')}</Button>
          <Button size="sm" icon={Plus} onClick={() => void create(false)}>{t('Neu', 'New')}</Button>
        </>}
        note={t('Ein Arbeitsbereich merkt sich Tabs, Panels, Splittergrößen und schwebende Fenster. Änderungen speichert die Sitzung laufend.', 'A workspace keeps tabs, panels, splitter sizes and floating windows. The session saves changes continuously.')}
      >
        {error ? <div className="set-pad"><ErrorState compact title={t('Arbeitsbereiche nicht lesbar', 'Workspaces not readable')} detail={error} onRetry={() => void reload()} /></div> : (
          <table className="set-table">
            <thead><tr><th>{t('Name', 'Name')}</th><th>{t('Zuletzt gespeichert', 'Last saved')}</th><th className="is-actions"><span className="ui-sr">{t('Aktionen', 'Actions')}</span></th></tr></thead>
            <tbody>
              {list.map((w) => (
                <tr key={w.id} className={w.id === active ? 'is-active' : undefined}>
                  <td>{w.name} {w.id === active && <Badge tone="accent">{t('aktiv', 'active')}</Badge>}</td>
                  <td className="is-mono is-dim">{w.updatedAt ? fmtDateTime(w.updatedAt) : t('noch nicht gespeichert', 'not saved yet')}</td>
                  <td className="is-actions">
                    <IconButton icon={FolderInput} size="sm" label={t(`„${w.name}“ öffnen`, `Open “${w.name}”`)} disabled={w.id === active} onClick={() => void openWorkspace(w.id)} />
                    <IconButton icon={Pencil} size="sm" label={t(`„${w.name}“ umbenennen`, `Rename “${w.name}”`)} onClick={() => void rename(w.id, w.name)} />
                    <IconButton icon={Trash2} size="sm" danger label={list.length < 2 ? t('Der letzte Arbeitsbereich bleibt bestehen', 'The last workspace stays') : t(`„${w.name}“ löschen`, `Delete “${w.name}”`)} disabled={list.length < 2} onClick={() => void remove(w.id, w.name)} />
                  </td>
                </tr>
              ))}
            </tbody>
            {!loaded && <caption>{t('Liste wird gelesen …', 'Reading list …')}</caption>}
          </table>
        )}
      </Group>

      <Group title={t('Anordnung', 'Arrangement')}>
        <SwitchRow k="news.tickerEnabledDe" label={t('Deutschland-Ticker', 'Germany ticker')} hint={t('Laufband unter jeder Ansicht.', 'Ticker below every view.')} />
        <SwitchRow k="news.tickerEnabledWorld" label={t('Welt-Ticker', 'World ticker')} hint={t('Laufband unter jeder Ansicht.', 'Ticker below every view.')} />
        <div className="set-pad set-actions">
          <Button
            icon={LayoutTemplate}
            onClick={async () => {
              if (await confirmDialog({ title: t('Anordnung zurücksetzen?', 'Reset arrangement?'), text: t('Alle Bereiche werden wieder eingeblendet, Größen und Reihenfolge im aktiven Arbeitsbereich wie nach dem ersten Start. Tabs und Fenster bleiben.', 'All areas are shown again, sizes and order in the active workspace as after the first start. Tabs and windows stay.'), confirm: t('Zurücksetzen', 'Reset') })) resetLayout();
            }}
          >
            {t('Anordnung des aktiven Arbeitsbereichs zurücksetzen', 'Reset arrangement of the active workspace')}
          </Button>
        </div>
      </Group>
    </>
  );
}
