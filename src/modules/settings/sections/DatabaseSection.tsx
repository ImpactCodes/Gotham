/**
 * Database: Größe und Tabellen der lokalen SQLite-Datenbank, Aufräumen nach den Aufbewahrungsfristen (`maintenance.prune`
 * über den Aufbewahrungsdienst), Komprimieren (`maintenance.vacuum`), Suchindex neu aufbauen und die optionale
 * Verschlüsselung des Datenordners mit Windows EFS.
 */
import { useState } from 'react';
import { Eraser, FileLock2, Minimize2, SearchCode } from 'lucide-react';
import { bus } from '@/core/bus';
import { fmtBytes, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { Badge, Button, Checkbox, confirmDialog, Dialog, ErrorState, LoadingState } from '@/ui';
import { pruneArgs, pruneNow } from '@/modules/datasources/logic/service';
import { errorText, systemInfo, tableStats, useLoad } from '../data';
import { Group, Result, Row, Stats } from '../parts';

type Outcome = { tone: 'ok' | 'warn' | 'error' | 'info'; text: string } | null;

/** Deutsche Namen der Tabellen, die in der Übersicht erklärungsbedürftig sind */
const TABLE_NAME: Record<string, [string, string]> = {
  entities: ['Objekte', 'Objects'], relationships: ['Beziehungen', 'Relationships'], events: ['Ereignisse', 'Events'], news_articles: ['Meldungen', 'News articles'],
  documents: ['Dokumente', 'Documents'], document_versions: ['Dokumentfassungen', 'Document versions'], document_chunks: ['Textabschnitte', 'Text chunks'],
  cases: ['Fälle', 'Cases'], source_log: ['Abrufprotokoll', 'Fetch log'], http_cache: ['Zwischenspeicher', 'Cache'], search_docs: ['Suchindex', 'Search index'],
  aviation_records: ['Flugpositionen', 'Aircraft positions'], maritime_records: ['Schiffspositionen', 'Vessel positions'], audit_logs: ['Änderungsprotokoll', 'Change log'],
  search_history: ['Suchverlauf', 'Search history'], ai_usage: ['KI-Verbrauch', 'AI usage'], application_settings: ['Einstellungen', 'Settings'],
};

function Tables() {
  const t = useT();
  const stats = useLoad(tableStats, ['*']);
  if (stats.error) return <div className="set-pad"><ErrorState compact title={t('Tabellen nicht lesbar', 'Tables not readable')} detail={stats.error} onRetry={stats.reload} /></div>;
  if (!stats.data) return <div className="set-pad"><LoadingState compact /></div>;
  const rows = [...stats.data].sort((a, b) => b.rows - a.rows);
  const total = rows.reduce((n, r) => n + r.rows, 0);
  return (
    <div className="set-scroll">
      <table className="set-table">
        <thead><tr><th>{t('Tabelle', 'Table')}</th><th>{t('Inhalt', 'Content')}</th><th className="is-num">{t('Zeilen', 'Rows')}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.table}>
              <td className="is-mono">{r.table}</td>
              <td className="is-dim">{TABLE_NAME[r.table] ? t(...TABLE_NAME[r.table]) : ''}</td>
              <td className="is-num">{fmtNum(r.rows)}</td>
            </tr>
          ))}
        </tbody>
        <caption>{t(`${rows.length} Tabellen, zusammen ${fmtNum(total)} Zeilen. Stand beim Öffnen; aktualisiert sich nach Änderungen.`, `${rows.length} tables, ${fmtNum(total)} rows in total. As of opening; updates after changes.`)}</caption>
      </table>
    </div>
  );
}

function Maintenance({ reloadInfo }: { reloadInfo: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState<null | 'prune' | 'vacuum' | 'rebuild'>(null);
  const [out, setOut] = useState<Record<string, Outcome>>({});
  const args = pruneArgs();
  const run = async (what: 'prune' | 'vacuum' | 'rebuild', fn: () => Promise<string>) => {
    setBusy(what);
    try { const text = await fn(); setOut((o) => ({ ...o, [what]: { tone: 'ok', text } })); } catch (e) { setOut((o) => ({ ...o, [what]: { tone: 'error', text: errorText(e) } })); } finally { setBusy(null); reloadInfo(); }
  };
  const prune = () => run('prune', async () => {
    const deleted = await pruneNow();
    const parts = Object.entries(deleted).filter(([, n]) => n > 0).map(([table, n]) => `${TABLE_NAME[table] ? t(...TABLE_NAME[table]) : table}: ${fmtNum(n)}`);
    return parts.length ? t(`Gelöscht: ${parts.join(', ')}.`, `Deleted: ${parts.join(', ')}.`) : t('Nichts war älter als die Fristen.', 'Nothing was older than the periods.');
  });
  const vacuum = async () => {
    if (!(await confirmDialog({ title: t('Datenbank komprimieren?', 'Compact database?'), text: t('Gibt freien Platz an das Dateisystem zurück und optimiert die Suchindizes. Bei großen Datenbanken dauert das einige Sekunden; währenddessen warten andere Zugriffe.', 'Returns free space to the file system and optimises the search indexes. Large databases take a few seconds; other access waits meanwhile.'), confirm: t('Komprimieren', 'Compact') }))) return;
    await run('vacuum', async () => { const r = await rpc('maintenance.vacuum', {}); return t(`Vorher ${fmtBytes(r.before)}, nachher ${fmtBytes(r.after)}.`, `Before ${fmtBytes(r.before)}, after ${fmtBytes(r.after)}.`); });
  };
  const rebuild = async () => {
    if (!(await confirmDialog({ title: t('Suchindex neu aufbauen?', 'Rebuild search index?'), text: t('Liest alle Objekte, Dokumente, Meldungen, Ereignisse und Fälle neu in den Suchindex. Nötig nur, wenn die Suche Einträge nicht findet, die es gibt.', 'Re-reads all objects, documents, articles, events and cases into the search index. Only needed if search misses entries that exist.'), confirm: t('Neu aufbauen', 'Rebuild') }))) return;
    await run('rebuild', async () => {
      const r = await rpc('search.rebuild', {});
      bus.emit('data:changed', { table: 'search_docs' });
      return t(`${fmtNum(r.indexed)} Einträge in ${fmtNum(r.tookMs)} ms indexiert.`, `${fmtNum(r.indexed)} entries indexed in ${fmtNum(r.tookMs)} ms.`);
    });
  };
  const hours = (h: number) => (h < 1 ? t('nichts aufheben', 'keep nothing') : `${fmtNum(h)} h`);
  return (
    <>
      <Row label={t('Nach Aufbewahrungsfristen aufräumen', 'Clean up by retention periods')} hint={t(`Flugpositionen ${hours(args.aviationHours)}, Schiffspositionen ${hours(args.maritimeHours)}, Ereignisse ${args.eventsDays} T, Meldungen ${args.newsDays} T, Protokoll und Suchverlauf ${args.logDays} T. Was ein Fall oder eine Fundstelle nennt, bleibt. Läuft sonst alle 6 Stunden von selbst.`, `Aircraft positions ${hours(args.aviationHours)}, vessel positions ${hours(args.maritimeHours)}, events ${args.eventsDays} d, articles ${args.newsDays} d, log and search history ${args.logDays} d. Anything a case or finding refers to stays. Otherwise runs every 6 hours by itself.`)}>
        <Button size="sm" icon={Eraser} loading={busy === 'prune'} onClick={() => void prune()}>{t('Jetzt aufräumen', 'Clean up now')}</Button>
        {out.prune && <Result tone={out.prune.tone}>{out.prune.text}</Result>}
      </Row>
      <Row label={t('Komprimieren', 'Compact')} hint={t('VACUUM und Optimierung der Volltextindizes.', 'VACUUM and optimisation of the full-text indexes.')}>
        <Button size="sm" icon={Minimize2} loading={busy === 'vacuum'} onClick={() => void vacuum()}>{t('Komprimieren …', 'Compact …')}</Button>
        {out.vacuum && <Result tone={out.vacuum.tone}>{out.vacuum.text}</Result>}
      </Row>
      <Row label={t('Suchindex neu aufbauen', 'Rebuild search index')}>
        <Button size="sm" icon={SearchCode} loading={busy === 'rebuild'} onClick={() => void rebuild()}>{t('Neu aufbauen …', 'Rebuild …')}</Button>
        {out.rebuild && <Result tone={out.rebuild.tone}>{out.rebuild.text}</Result>}
      </Row>
    </>
  );
}

/** Verschlüsselung des Datenordners mit Windows EFS: nur nach ausführlicher Erklärung und ausdrücklicher Bestätigung */
function EncryptDialog({ enable, onClose, onDone }: { enable: boolean; onClose: () => void; onDone: (o: Outcome) => void }) {
  const t = useT();
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await rpc('maintenance.encrypt_at_rest', { enable });
      bus.emit('data:changed', { table: '*' });
      onDone({ tone: r.encrypted === enable ? 'ok' : 'warn', text: r.encrypted ? t('Der Datenordner ist jetzt mit EFS verschlüsselt.', 'The data folder is now encrypted with EFS.') : t('Der Datenordner ist nicht verschlüsselt.', 'The data folder is not encrypted.') });
      onClose();
    } catch (e) {
      onDone({ tone: 'error', text: errorText(e) });
      onClose();
    } finally { setBusy(false); }
  };
  return (
    <Dialog
      title={enable ? t('Lokale Daten verschlüsseln', 'Encrypt local data') : t('Verschlüsselung aufheben', 'Remove encryption')} icon={FileLock2} size="md" onClose={onClose} dismissable={!busy} role="alertdialog"
      footer={<><span className="ui-spacer" /><Button onClick={onClose} disabled={busy}>{t('Abbrechen', 'Cancel')}</Button><Button variant={enable ? 'primary' : 'danger'} loading={busy} disabled={!understood} onClick={() => void run()}>{enable ? t('Verschlüsseln', 'Encrypt') : t('Entschlüsseln', 'Decrypt')}</Button></>}
    >
      <div className="dsm-form">
        {enable ? (
          <ul className="set-note">
            <li>{t('Windows verschlüsselt den ganzen Datenordner (Datenbank, Dokumente, Sicherungen, Protokolle) mit EFS. Neue Dateien darin werden automatisch verschlüsselt.', 'Windows encrypts the whole data folder (database, documents, backups, logs) with EFS. New files in it are encrypted automatically.')}</li>
            <li><b>{t('Dabei legt Windows im Benutzerkonto ein EFS-Zertifikat an, falls es noch keines gibt.', 'Windows creates an EFS certificate in the user account if none exists yet.')}</b> {t('Nur dieses Konto auf diesem Rechner kann die Daten danach lesen. Geht das Zertifikat verloren (neues Konto, Neuinstallation, zurückgesetztes Passwort), sind die Daten nicht mehr lesbar.', 'Only this account on this computer can read the data afterwards. If the certificate is lost (new account, reinstallation, reset password), the data can no longer be read.')}</li>
            <li>{t('Das Zertifikat sollte deshalb vorher oder gleich danach gesichert werden (Windows: „Dateiverschlüsselungszertifikat verwalten“).', 'The certificate should therefore be backed up before or right after (Windows: “Manage file encryption certificates”).')}</li>
            <li>{t('Nicht jede Windows-Edition kann EFS (Home nicht). Dann meldet der Kern das und ändert nichts. Während des Vorgangs ist die Datenbank kurz geschlossen.', 'Not every Windows edition supports EFS (Home does not). The core then reports it and changes nothing. The database is briefly closed during the process.')}</li>
          </ul>
        ) : (
          <p className="set-note">{t('Windows entschlüsselt den Datenordner wieder. Danach kann jedes Konto mit Zugriff auf den Ordner die Daten lesen.', 'Windows decrypts the data folder again. Afterwards every account with access to the folder can read the data.')}</p>
        )}
        <Checkbox checked={understood} onChange={setUnderstood} label={enable ? t('Ich habe verstanden, dass ein EFS-Zertifikat in meinem Windows-Konto entsteht und ich es sichern muss.', 'I understand that an EFS certificate is created in my Windows account and that I must back it up.') : t('Ich will die Verschlüsselung aufheben.', 'I want to remove the encryption.')} />
      </div>
    </Dialog>
  );
}

export default function DatabaseSection() {
  const t = useT();
  const info = useLoad(systemInfo, ['*']);
  const [dialog, setDialog] = useState<null | boolean>(null);
  const [encOut, setEncOut] = useState<Outcome>(null);
  return (
    <>
      <Group title={t('Datei', 'File')}>
        {info.error ? <div className="set-pad"><ErrorState compact title={t('Systemangaben nicht lesbar', 'System details not readable')} detail={info.error} onRetry={info.reload} /></div>
          : !info.data ? <div className="set-pad"><LoadingState compact /></div>
          : (
            <>
              <Stats label={t('Datenbank', 'Database')} items={[
                { label: t('Größe', 'Size'), value: fmtBytes(info.data.dbSizeBytes) },
                { label: t('Schema', 'Schema'), value: String(info.data.schemaVersion) },
                { label: t('Verschlüsselt', 'Encrypted'), value: info.data.encryptedAtRest ? t('ja (EFS)', 'yes (EFS)') : t('nein', 'no'), tone: info.data.encryptedAtRest ? 'ok' : 'muted' },
              ]} />
              <p className="set-pad set-mono">{info.data.dbPath}</p>
            </>
          )}
      </Group>

      <Group title={t('Pflege', 'Maintenance')}><Maintenance reloadInfo={info.reload} /></Group>

      <Group title={t('Tabellen', 'Tables')}><Tables /></Group>

      <Group title={t('Verschlüsselung', 'Encryption')} note={t('Optional. Schlüssel liegen unabhängig davon immer im Windows-Anmeldespeicher, nie in der Datenbank.', 'Optional. Keys are always kept in the Windows Credential Manager regardless, never in the database.')}>
        <Row label={t('Datenordner mit Windows EFS verschlüsseln', 'Encrypt data folder with Windows EFS')} hint={info.data?.runtime === 'devserver' ? t('Gilt für den Datenordner des laufenden Kerns (hier die Entwicklungsbrücke).', 'Applies to the data folder of the running core (here the development bridge).') : undefined}>
          {info.data && <Badge tone={info.data.encryptedAtRest ? 'accent' : 'neutral'}>{info.data.encryptedAtRest ? t('verschlüsselt', 'encrypted') : t('nicht verschlüsselt', 'not encrypted')}</Badge>}
          <Button size="sm" icon={FileLock2} disabled={!info.data} onClick={() => setDialog(!info.data?.encryptedAtRest)}>{info.data?.encryptedAtRest ? t('Aufheben …', 'Remove …') : t('Verschlüsseln …', 'Encrypt …')}</Button>
          {encOut && <Result tone={encOut.tone}>{encOut.text}</Result>}
        </Row>
      </Group>
      {dialog !== null && <EncryptDialog enable={dialog} onClose={() => setDialog(null)} onDone={(o) => { setEncOut(o); info.reload(); }} />}
    </>
  );
}
