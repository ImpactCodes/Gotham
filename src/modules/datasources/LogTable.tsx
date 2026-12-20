/** Fehlerprotokoll aller Quellen (`source_log`), neueste zuerst, in der virtualisierten Tabelle. Meldungen laufen durch `scrub`. */
import { useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { Button, DataTable, Segmented, type DataColumn } from '@/ui';
import { sourceLog, type LogEntry } from './logic';
import { useLoad } from './load';
import { useSourcesUi } from './state';

type Scope = 'problems' | 'all';
const LIMIT = 2000;

export function LogTable() {
  const t = useT();
  const [scope, setScope] = useState<Scope>('problems');
  const log = useLoad(() => sourceLog({ problemsOnly: scope === 'problems', limit: LIMIT }));
  const { reload } = log;
  const first = useState({ done: false })[0];
  useEffect(() => { if (first.done) reload(); first.done = true; }, [scope]); // eslint-disable-line react-hooks/exhaustive-deps
  const columns = useMemo<DataColumn<LogEntry>[]>(() => [
    { id: 'at', header: t('Zeit', 'Time'), type: 'time', value: (e) => e.at, width: 150 },
    { id: 'level', header: t('Stufe', 'Level'), type: 'enum', value: (e) => e.level, width: 80, cell: (e) => <span className={`dsm-lv lv-${e.level}`}>{e.level.toUpperCase()}</span> },
    { id: 'source', header: t('Quelle', 'Source'), type: 'enum', value: (e) => e.sourceName, width: 200 },
    { id: 'status', header: 'HTTP', type: 'number', value: (e) => e.status, width: 70 },
    { id: 'duration', header: t('Dauer', 'Duration'), type: 'number', value: (e) => e.durationMs, format: (v) => `${fmtNum(v)} ms`, width: 90 },
    { id: 'count', header: t('Datensätze', 'Records'), type: 'number', value: (e) => e.count, width: 96 },
    { id: 'message', header: t('Meldung', 'Message'), value: (e) => e.message ?? '', width: 360, grow: true },
  ], [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const data = log.data ?? EMPTY;
  return (
    <div className="dsm-tablewrap is-full">
      <DataTable
        data={data} columns={columns} getId={(e) => String(e.id)} label={t('Fehlerprotokoll der Quellen', 'Error log of the sources')}
        loading={log.loading && !log.data} error={log.error} onRetry={log.reload}
        emptyText={scope === 'problems' ? t('Keine Fehler protokolliert.', 'No errors logged.') : t('Noch kein Abruf protokolliert.', 'No request logged yet.')}
        rowTone={(e) => (e.level === 'error' ? 'var(--critical)' : e.level === 'warn' ? 'var(--warn)' : null)}
        onOpen={(e) => useSourcesUi.setState({ tab: 'sources', selectedId: e.sourceId, access: 'all', problemsOnly: false })}
        toolbar={<>
          <Segmented<Scope> size="sm" label={t('Umfang', 'Scope')} value={scope} onChange={setScope} options={[{ value: 'problems', label: t('Fehler und Warnungen', 'Errors and warnings') }, { value: 'all', label: t('Alle Abrufe', 'All requests') }]} />
          <Button size="sm" icon={RefreshCw} loading={log.loading} onClick={log.reload}>{t('Neu laden', 'Reload')}</Button>
        </>}
        footer={data.length >= LIMIT ? <span className="dsm-muted">{t(`Die neuesten ${fmtNum(LIMIT)} Einträge; ältere löscht die Aufbewahrungsfrist.`, `The newest ${fmtNum(LIMIT)} entries; older ones are removed by the retention period.`)}</span> : undefined}
      />
    </div>
  );
}
const EMPTY: LogEntry[] = [];
