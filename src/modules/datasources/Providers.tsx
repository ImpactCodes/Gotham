/** Die Anbieter aus Anforderung 29 und was die App daraus macht: vorhandene Quellen oder der Grund, warum nicht. */
import { useMemo } from 'react';
import { useT } from '@/core/i18n';
import { Badge, type Tone } from '@/ui';
import { providerTable, useSourceList, type ProviderRow } from './logic';
import { ACCESS_SHORT, ACCESS_TONE } from './present';
import { useSourcesUi } from './state';

const STATUS_TONE = (s: ProviderRow['status']): Tone => (s === 'missing' ? 'critical' : ACCESS_TONE[s]);

export function Providers() {
  const t = useT();
  // Zustände der Quellen ändern die Tabelle nicht, ihr Register schon (Neuladen nach dem Start)
  const { sources } = useSourceList();
  const rows = useMemo(() => providerTable(), [sources.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = rows.reduce<Record<string, number>>((n, r) => ({ ...n, [r.status]: (n[r.status] ?? 0) + 1 }), {});
  return (
    <div className="dsm-providers">
      <p className="dsm-muted dsm-pad">
        {t(`${rows.length} Anbieter aus Anforderung 29: ${counts.free ?? 0} frei, ${counts.key ?? 0} nur mit Schlüssel, ${counts.paid ?? 0} kostenpflichtig, ${counts.unavailable ?? 0} nicht nutzbar, ${counts.missing ?? 0} nicht eingebaut. Die Zuordnung prüft das tatsächliche Register.`,
          `${rows.length} providers of requirement 29: ${counts.free ?? 0} free, ${counts.key ?? 0} key only, ${counts.paid ?? 0} paid, ${counts.unavailable ?? 0} not usable, ${counts.missing ?? 0} not built in. The mapping checks the actual registry.`)}
      </p>
      <table className="dsm-table">
        <thead><tr><th>{t('Anbieter', 'Provider')}</th><th>{t('Zweck', 'Purpose')}</th><th>{t('Stand', 'Status')}</th><th>{t('Quellen in der App', 'Sources in the app')}</th><th>{t('Grund oder Einschränkung', 'Reason or limitation')}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.provider}>
              <td><b>{r.provider}</b></td>
              <td>{t.bi(r.purpose)}</td>
              <td><Badge tone={STATUS_TONE(r.status)}>{r.status === 'missing' ? t('nicht eingebaut', 'not built in') : t.bi(ACCESS_SHORT[r.status])}</Badge></td>
              <td className="dsm-provider-sources">
                {r.sources.length > 8
                  ? <span>{t(`${r.sources.length} Quellen (${r.sources.filter((s) => s.access === 'free').length} frei)`, `${r.sources.length} sources (${r.sources.filter((s) => s.access === 'free').length} free)`)}</span>
                  : r.sources.map((s) => (
                    <button key={s.id} type="button" className="ui-link" onClick={() => useSourcesUi.setState({ tab: 'sources', selectedId: s.id, access: 'all', problemsOnly: false })}>
                      {s.name}{s.access !== 'free' && <small> · {t.bi(ACCESS_SHORT[s.access])}</small>}
                    </button>
                  ))}
                {!r.sources.length && <span className="ui-faint">–</span>}
              </td>
              <td className="dsm-reason">{r.reason ? t.bi(r.reason) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
