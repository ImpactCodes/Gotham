/** Statusleiste (24 px). Jeder Wert stammt aus dem laufenden System; fehlt er, steht dort „–“. */
import { TriangleAlert } from 'lucide-react';
import { fmtAgo, fmtBytes, fmtCoord, fmtNum, fmtTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { useLayerSummary } from '@/core/layer-runtime';
import { useLeader } from '@/core/leader';
import { registry } from '@/core/registry';
import { useSetting } from '@/core/settings';
import { openMenu, openView, useMap, useUi } from '@/core/store';
import { cx, Icon, Tooltip, useNow } from '@/ui';
import { useBoot } from './boot';
import { useShellUi } from './Dialogs';
import { useHealth, useSourceSummary } from './health';
import { useAreaMenu } from './TabsBar';
import { activeWorkspaceName, useWorkspaces } from './workspaces';

function Item({ label, title, tone, onClick, grow, children }: { label?: string; title: string; tone?: 'ok' | 'warn' | 'critical'; onClick?: () => void; grow?: boolean; children: React.ReactNode }) {
  const body = (
    <>
      {label && <span className="sh-status-k">{label}</span>}
      <span className="sh-status-v">{children}</span>
    </>
  );
  const className = cx('sh-status-item', tone && `is-${tone}`, grow && 'is-grow');
  return (
    <Tooltip content={title} placement="top">
      {onClick ? <button type="button" className={className} onClick={onClick}>{body}</button> : <div className={className} tabIndex={0}>{body}</div>}
    </Tooltip>
  );
}

function Updated({ at }: { at: number | null }) {
  const t = useT();
  const now = useNow(5000);
  return (
    <Item label={t('AKTUALISIERT', 'UPDATED')} title={t('Letzter erfolgreicher Abruf einer Datenquelle oder Ebene', 'Last successful request of a data source or layer')}>
      {at ? `${fmtTime(at, true)} · ${fmtAgo(at, Math.max(now, at))}` : '–'}
    </Item>
  );
}

function Coordinates() {
  const t = useT();
  const ready = useMap((s) => s.ready);
  const cursor = useMap((s) => s.cursor);
  const center = useMap((s) => s.center);
  const zoom = useMap((s) => s.zoom);
  if (!ready) return <Item label={t('KARTE', 'MAP')} title={t('Keine Karte geladen', 'No map loaded')}>–</Item>;
  const [lon, lat] = cursor ?? center;
  return (
    <Item label={cursor ? t('ZEIGER', 'CURSOR') : t('MITTE', 'CENTRE')} title={cursor ? t('Koordinaten unter dem Mauszeiger', 'Coordinates under the pointer') : t('Koordinaten der Kartenmitte', 'Coordinates of the map centre')}>
      {fmtCoord(lat, lon)} · Z {zoom.toFixed(1)}
    </Item>
  );
}

export function StatusBar() {
  const t = useT();
  const active = useSetting('workspace.active');
  const workspaces = useWorkspaces((s) => s.list);
  const tabs = useUi((s) => s.tabs.length);
  const sources = useSourceSummary();
  const layers = useLayerSummary();
  const health = useHealth();
  const leader = useLeader((s) => s.leader);
  const degraded = useBoot((s) => s.degraded);
  const warned = useBoot((s) => s.steps.some((x) => x.status === 'warn'));
  const areaMenu = useAreaMenu();
  const toSources = registry.views.has('sources') ? () => openView('sources') : undefined;
  const updatedAt = Math.max(layers.fetchedAt ?? 0, sources.lastOkAt ?? 0) || null;
  const info = health.info;

  return (
    <footer className="sh-status" aria-label={t('Systemstatus', 'System status')} onContextMenu={(e) => openMenu(e, areaMenu())}>
      <Item label="WORKSPACE" title={t(`Aktiver Workspace mit ${tabs} Tabs`, `Active workspace with ${tabs} tabs`)}>{activeWorkspaceName(workspaces, active)}</Item>
      <Item
        label={t('QUELLEN', 'SOURCES')} onClick={toSources} tone={sources.failed ? 'warn' : undefined}
        title={t(
          `${sources.enabled} von ${sources.total} Datenquellen aktiv: ${sources.ok} zuletzt erfolgreich, ${sources.failed} gestört, ${sources.untried} noch ohne Abruf.`,
          `${sources.enabled} of ${sources.total} data sources active: ${sources.ok} last succeeded, ${sources.failed} failing, ${sources.untried} not requested yet.`,
        )}
      >
        {sources.enabled}/{sources.total} {t('AKTIV', 'ACTIVE')}{sources.failed ? ` · ${sources.failed} ${t('GESTÖRT', 'FAILING')}` : ''}
      </Item>
      <Item
        label={t('EBENEN', 'LAYERS')} tone={layers.failed ? 'warn' : undefined}
        title={t(`${layers.active} aktive Kartenebenen, davon ${layers.failed} gestört oder gesperrt.`, `${layers.active} active map layers, ${layers.failed} of them failing or blocked.`)}
      >
        {layers.active}{layers.failed ? ` · ${layers.failed} ${t('GESTÖRT', 'FAILING')}` : ''}
      </Item>
      <Item label={t('OBJEKTE', 'OBJECTS')} title={t(`${fmtNum(layers.objects)} geladene Objekte in aktiven Ebenen, ${fmtNum(layers.visible)} im Zeitraum und Kartenausschnitt.`, `${fmtNum(layers.objects)} loaded objects in active layers, ${fmtNum(layers.visible)} within period and map extent.`)}>
        {fmtNum(layers.objects)}
      </Item>
      <Updated at={updatedAt} />
      <span className="ui-spacer" />
      {(degraded || warned) && (
        <Item tone={degraded ? 'critical' : 'warn'} onClick={() => useShellUi.setState({ bootLog: true })} title={t('Startprotokoll öffnen', 'Open startup log')}>
          <Icon icon={TriangleAlert} size="sm" />{degraded ? t('START UNVOLLSTÄNDIG', 'STARTUP INCOMPLETE') : t('STARTHINWEIS', 'STARTUP NOTE')}
        </Item>
      )}
      <Coordinates />
      <Item
        label={t('KERN', 'CORE')} tone={health.core === 'ok' ? 'ok' : health.core === 'down' ? 'critical' : undefined} onClick={() => useShellUi.setState({ bootLog: true })}
        title={health.core === 'ok' && info
          ? t(
            `Verbunden (${info.runtime === 'tauri' ? 'Desktop' : 'Dev-Core'}), Antwortzeit ${health.latencyMs} ms, Datenbank ${fmtBytes(info.dbSizeBytes)}, Schema ${info.schemaVersion}. ${leader ? 'Dieses Fenster führt die Hintergrunddienste.' : 'Hintergrunddienste laufen in einem anderen Fenster.'}`,
            `Connected (${info.runtime === 'tauri' ? 'desktop' : 'dev core'}), response time ${health.latencyMs} ms, database ${fmtBytes(info.dbSizeBytes)}, schema ${info.schemaVersion}. ${leader ? 'This window runs the background services.' : 'Background services run in another window.'}`,
          )
          : health.core === 'down' ? t(`Keine Antwort: ${health.error ?? ''}`, `No response: ${health.error ?? ''}`) : t('Noch nicht geprüft', 'Not checked yet')}
      >
        <i className="ui-dot sh-dot" aria-hidden />
        {health.core === 'ok' ? `${t('VERBUNDEN', 'CONNECTED')} · ${health.latencyMs} ms` : health.core === 'down' ? t('GETRENNT', 'DISCONNECTED') : '–'}
      </Item>
      {info && <Item title={t('Version der Anwendung', 'Application version')}>v{info.appVersion}</Item>}
    </footer>
  );
}
