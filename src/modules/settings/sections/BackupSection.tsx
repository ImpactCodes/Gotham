/**
 * Backup & Restore (AK 29): Sicherungen der ganzen Datenbank über den Kern, optional mit Passphrase verschlüsselt.
 * Wiederherstellen fragt nach und nennt die automatische Sicherheitskopie, die der Kern vorher anlegt. Die Passphrase
 * geht nur an den Kern und bleibt nirgends stehen.
 */
import { useEffect, useState } from 'react';
import { ArchiveRestore, DatabaseBackup, Lock, RefreshCw, Trash2 } from 'lucide-react';
import { bus } from '@/core/bus';
import { fmtAgo, fmtBytes, fmtDateTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSettings } from '@/core/settings';
import { toast } from '@/core/store';
import { Badge, Button, confirmDialog, Dialog, ErrorState, Field, IconButton, LoadingState, TextInput, useNow } from '@/ui';
import { createBackup, deleteBackup, listBackups, MIN_PASSPHRASE, restoreBackup, type BackupInfo } from '@/modules/datasources/logic';
import { errorText, useLoad } from '../data';
import { Group, NotYet, Result } from '../parts';

const BACKUP_TABLE = 'backups';

function CreateForm() {
  const t = useT();
  const [note, setNote] = useState('');
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  useEffect(() => () => { setPass(''); setAgain(''); }, []);
  const short = pass.length > 0 && pass.length < MIN_PASSPHRASE;
  const mismatch = pass.length > 0 && again.length > 0 && pass !== again;
  const ready = !short && pass === again;
  const run = async () => {
    setBusy(true);
    setOut(null);
    try {
      const b = await createBackup({ passphrase: pass || undefined, note: note || undefined });
      setPass(''); setAgain(''); setNote('');
      bus.emit('data:changed', { table: BACKUP_TABLE });
      setOut({ tone: 'ok', text: t(`Angelegt: ${b.fileName} (${fmtBytes(b.size)}${b.encrypted ? ', verschlüsselt' : ''}).`, `Created: ${b.fileName} (${fmtBytes(b.size)}${b.encrypted ? ', encrypted' : ''}).`) });
    } catch (e) { setOut({ tone: 'error', text: errorText(e) }); } finally { setBusy(false); }
  };
  return (
    <form className="set-pad dsm-form" onSubmit={(e) => { e.preventDefault(); if (ready) void run(); }}>
      <div className="set-backup-grid">
        <Field label={t('Notiz (optional)', 'Note (optional)')}>{(a) => <TextInput {...a} value={note} onChange={setNote} maxLength={120} />}</Field>
        <Field label={t('Passphrase (optional)', 'Passphrase (optional)')} error={short ? t(`Mindestens ${MIN_PASSPHRASE} Zeichen.`, `At least ${MIN_PASSPHRASE} characters.`) : null} hint={t('Mit Passphrase verschlüsselt. Ohne sie lässt sich die Sicherung später nicht öffnen.', 'Encrypted with a passphrase. Without it the backup cannot be opened later.')}>
          {(a) => <input {...a} type="password" className="ui-input" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" />}
        </Field>
        <Field label={t('Passphrase wiederholen', 'Repeat passphrase')} error={mismatch ? t('Stimmt nicht überein.', 'Does not match.') : null}>
          {(a) => <input {...a} type="password" className="ui-input" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" disabled={!pass} />}
        </Field>
      </div>
      <div className="set-actions">
        <Button type="submit" variant="primary" icon={pass ? Lock : DatabaseBackup} loading={busy} disabled={!ready}>{pass ? t('Verschlüsselte Sicherung anlegen', 'Create encrypted backup') : t('Sicherung anlegen', 'Create backup')}</Button>
        {out && <Result tone={out.tone}>{out.text}</Result>}
      </div>
    </form>
  );
}

function RestoreDialog({ backup, onClose }: { backup: BackupInfo; onClose: () => void }) {
  const t = useT();
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => () => setPass(''), []);
  const run = async () => {
    setBusy(true);
    setRefused(null);
    try {
      const r = await restoreBackup(backup.fileName, backup.encrypted ? pass : undefined);
      setPass('');
      if (r.status === 'refused') { setRefused(`${t.bi(r.hint)} (${r.message})`); return; }
      await useSettings.getState().load().catch(() => {});
      bus.emit('data:changed', { table: BACKUP_TABLE });
      setDone(true);
      toast('ok', t('Sicherung wiederhergestellt.', 'Backup restored.'));
    } catch (e) {
      setRefused(errorText(e));
    } finally { setBusy(false); }
  };
  if (done) {
    return (
      <Dialog
        title={t('Wiederhergestellt', 'Restored')} icon={ArchiveRestore} size="sm" onClose={onClose}
        footer={<><span className="ui-spacer" /><Button onClick={onClose}>{t('Später', 'Later')}</Button><Button variant="primary" icon={RefreshCw} onClick={() => location.reload()}>{t('Fenster neu laden', 'Reload window')}</Button></>}
      >
        <p className="set-note">{t(`Es gilt jetzt der Stand vom ${fmtDateTime(backup.createdAt)}. Einstellungen und Quellen sind neu geladen. Damit auch Sitzung, Karten und offene Fälle den Stand zeigen, das Fenster neu laden. Der vorherige Stand liegt als automatische Sicherheitskopie in der Liste.`, `The state of ${fmtDateTime(backup.createdAt)} now applies. Settings and sources are reloaded. To make session, maps and open cases show it too, reload the window. The previous state is in the list as an automatic safety copy.`)}</p>
      </Dialog>
    );
  }
  return (
    <Dialog
      title={t('Sicherung wiederherstellen?', 'Restore backup?')} icon={ArchiveRestore} size="md" onClose={onClose} dismissable={!busy} role="alertdialog"
      footer={<><span className="ui-spacer" /><Button onClick={onClose} disabled={busy} data-autofocus="">{t('Abbrechen', 'Cancel')}</Button><Button variant="danger" loading={busy} disabled={backup.encrypted && pass.length < MIN_PASSPHRASE} onClick={() => void run()}>{t('Wiederherstellen', 'Restore')}</Button></>}
    >
      <div className="dsm-form">
        <ul className="set-note">
          <li><b>{t(`Alle Daten werden durch den Stand vom ${fmtDateTime(backup.createdAt)} ersetzt`, `All data is replaced by the state of ${fmtDateTime(backup.createdAt)}`)}</b>{t(': Fälle, Objekte, Dokumente, Meldungen, Einstellungen und Arbeitsbereiche.', ': cases, objects, documents, articles, settings and workspaces.')}</li>
          <li>{t('Vorher legt der Kern automatisch eine Sicherheitskopie des aktuellen Stands an; sie erscheint danach in dieser Liste und lässt sich genauso zurückholen.', 'Before that the core automatically creates a safety copy of the current state; it then appears in this list and can be restored the same way.')}</li>
          <li>{t('Schlüssel im Windows-Anmeldespeicher bleiben unverändert. Schlägt die Prüfung der Datei fehl, ändert sich nichts.', 'Keys in the Windows Credential Manager stay unchanged. If the file fails its check, nothing changes.')}</li>
        </ul>
        <p className="set-mono">{backup.fileName} · {fmtBytes(backup.size)}</p>
        {backup.encrypted && (
          <Field label={t('Passphrase der Sicherung', 'Backup passphrase')} required>
            {(a) => <input {...a} type="password" className="ui-input" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" />}
          </Field>
        )}
        {refused && <Result tone="error">{refused}</Result>}
      </div>
    </Dialog>
  );
}

function BackupList() {
  const t = useT();
  const now = useNow(60_000);
  const list = useLoad(listBackups, [BACKUP_TABLE, '*']);
  const [restore, setRestore] = useState<BackupInfo | null>(null);
  const remove = async (b: BackupInfo) => {
    if (!(await confirmDialog({ title: t('Sicherung löschen?', 'Delete backup?'), text: t(`${b.fileName} vom ${fmtDateTime(b.createdAt)} wird endgültig gelöscht.`, `${b.fileName} from ${fmtDateTime(b.createdAt)} is deleted permanently.`), confirm: t('Löschen', 'Delete'), danger: true }))) return;
    try { await deleteBackup(b.fileName); bus.emit('data:changed', { table: BACKUP_TABLE }); toast('ok', t('Sicherung gelöscht.', 'Backup deleted.')); } catch (e) { toast('error', `${t('Nicht gelöscht', 'Not deleted')}: ${errorText(e)}`); }
  };
  if (list.error) return <div className="set-pad"><ErrorState compact title={t('Sicherungen nicht lesbar', 'Backups not readable')} detail={list.error} onRetry={list.reload} /></div>;
  if (!list.data) return <div className="set-pad"><LoadingState compact /></div>;
  if (!list.data.length) return <p className="set-pad set-note">{t('Noch keine Sicherung vorhanden.', 'No backup yet.')}</p>;
  const folder = list.data[0].path.replace(/[\\/][^\\/]*$/, '');
  return (
    <>
      <div className="set-scroll">
        <table className="set-table">
          <thead><tr><th>{t('Angelegt', 'Created')}</th><th>{t('Datei', 'File')}</th><th className="is-num">{t('Größe', 'Size')}</th><th>{t('Schutz', 'Protection')}</th><th className="is-actions"><span className="ui-sr">{t('Aktionen', 'Actions')}</span></th></tr></thead>
          <tbody>
            {list.data.map((b) => (
              <tr key={b.fileName}>
                <td className="is-mono">{fmtDateTime(b.createdAt)}<br /><span className="is-dim">{fmtAgo(b.createdAt, now)}</span></td>
                <td className="is-mono">{b.fileName}</td>
                <td className="is-num">{fmtBytes(b.size)}</td>
                <td>{b.encrypted ? <Badge tone="accent" icon={Lock}>{t('Passphrase', 'passphrase')}</Badge> : <Badge>{t('unverschlüsselt', 'unencrypted')}</Badge>}</td>
                <td className="is-actions">
                  <Button size="sm" icon={ArchiveRestore} onClick={() => setRestore(b)}>{t('Wiederherstellen …', 'Restore …')}</Button>
                  <IconButton icon={Trash2} size="sm" danger label={t(`${b.fileName} löschen`, `Delete ${b.fileName}`)} onClick={() => void remove(b)} />
                </td>
              </tr>
            ))}
          </tbody>
          <caption>{t(`${list.data.length} Sicherungen in ${folder}`, `${list.data.length} backups in ${folder}`)}</caption>
        </table>
      </div>
      {restore && <RestoreDialog backup={restore} onClose={() => setRestore(null)} />}
    </>
  );
}

export default function BackupSection() {
  const t = useT();
  return (
    <>
      <Group title={t('Neue Sicherung', 'New backup')} note={t('Gesichert wird die ganze Datenbank: Fälle, Objekte, Dokumente samt Originaldateien, Meldungen, Ereignisse, Einstellungen und Arbeitsbereiche. Schlüssel liegen im Windows-Anmeldespeicher und gehören nicht dazu.', 'The whole database is backed up: cases, objects, documents with their original files, articles, events, settings and workspaces. Keys are kept in the Windows Credential Manager and are not included.')}>
        <CreateForm />
      </Group>
      <Group title={t('Vorhandene Sicherungen', 'Existing backups')}><BackupList /></Group>
      <NotYet items={[
        { label: t('Automatische Sicherung', 'Automatic backup'), reason: t('Die Schlüssel backup.auto, backup.intervalDays und backup.keep haben noch keinen Hintergrunddienst, der sie ausführt. Bis dahin Sicherungen hier von Hand anlegen.', 'The keys backup.auto, backup.intervalDays and backup.keep have no background service yet that runs them. Until then create backups here by hand.') },
      ]} />
    </>
  );
}
