/**
 * Hafenübersicht (Panel `ports` und Reiter „Häfen" der Ansicht MARITIME): Häfen im Kartenausschnitt aus der Hafendatenbank
 * von IMF PortWatch, mit Suche über alle Häfen. Zähler sind Angaben der Quelle; ihren Bezugszeitraum nennt der Datensatz nicht,
 * deshalb nennt ihn auch die Oberfläche nicht.
 */
import './maritime.css';
import { useMemo, useState } from 'react';
import { Anchor, Crosshair, ExternalLink, FilterX, MapPinned, Ship } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { bus } from '@/core/bus';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { failLabel } from '@/core/source';
import { openView, useMap, type MenuItem } from '@/core/store';
import { HeaderSlot, usePanelFrame } from '@/shell/slots';
import { Button, DataTable, EmptyState, ErrorState, LoadingState, SearchField, type DataColumn } from '@/ui';
import { utcStamp } from '../aviation/inspector';
import { usePorts, type Port } from './logic';

const idOf = (p: Port) => p.id;
const SOURCE_ID = 'imf-portwatch';

function showPort(p: Port): void {
  if (!bus.has('map:flyTo')) openView('maritime');
  bus.emit('map:flyTo', { lon: p.lon, lat: p.lat, zoom: Math.max(10, useMap.getState().zoom), marker: true, label: p.name });
}

/** Inhalt ohne Rahmen: im Dashboard-Panel und als Reiter der Ansicht MARITIME */
export function PortsBody({ inPanel }: { inPanel?: boolean }) {
  const t = useT();
  const bbox = useMap((s) => s.bbox);
  const ready = useMap((s) => s.ready);
  const [text, setText] = useState('');
  const query = text.trim();
  // Mit Suchtext: alle Häfen; ohne: nur der Kartenausschnitt (ohne sichtbare Karte gibt es keinen Ausschnitt)
  const view = usePorts({ bbox: query || !ready ? null : bbox, text: query || undefined });
  const src = registry.sources.get(SOURCE_ID);

  const columns = useMemo((): DataColumn<Port>[] => [
    {
      id: 'name', filterable: false, header: t('Hafen', 'Port'), value: (p) => p.name, minWidth: 130, hideable: false,
      cell: (p) => <button type="button" className="sea-name" data-port={p.portId} onClick={(e) => { e.stopPropagation(); showPort(p); }} title={p.fullName ?? p.name}>{p.name}</button>,
    },
    { id: 'country', filterable: false, header: t('Land', 'Country'), value: (p) => p.country ?? '', width: 104, cell: (p) => (p.country ? <span className="ui-truncate" title={p.country}>{p.country}</span> : <span className="ui-faint">–</span>) },
    { id: 'locode', filterable: false, header: 'LOCODE', value: (p) => p.locode ?? '', width: 66, mono: true, cell: (p) => p.locode ?? <span className="ui-faint">–</span> },
    { id: 'calls', filterable: false, header: t('Anläufe', 'Calls'), type: 'number', value: (p) => p.vesselCount.total, width: 70, mono: true, align: 'end', cell: (p) => (p.vesselCount.total == null ? <span className="ui-faint">–</span> : fmtNum(p.vesselCount.total)) },
    { id: 'container', filterable: false, header: t('Cont.', 'Cont.'), type: 'number', value: (p) => p.vesselCount.container, width: 60, mono: true, align: 'end', cell: (p) => (p.vesselCount.container == null ? <span className="ui-faint">–</span> : fmtNum(p.vesselCount.container)) },
    { id: 'tanker', filterable: false, header: t('Tanker', 'Tanker'), type: 'number', value: (p) => p.vesselCount.tanker, minWidth: 60, mono: true, align: 'end', cell: (p) => (p.vesselCount.tanker == null ? <span className="ui-faint">–</span> : fmtNum(p.vesselCount.tanker)) },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t.locale]);

  const rowMenu = (p: Port): MenuItem[] => [
    { label: t('Auf der Karte zeigen', 'Show on the map'), icon: Crosshair, run: () => showPort(p) },
    { label: t('Koordinaten kopieren', 'Copy coordinates'), icon: MapPinned, run: () => void navigator.clipboard.writeText(`${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`).catch(() => {}) },
  ];

  let body: React.ReactNode;
  if (view.status === 'loading') body = <LoadingState compact={inPanel} title={t('Hafendatenbank wird geladen', 'Loading the port database')} detail="IMF PortWatch" />;
  else if (view.status === 'error') body = <div data-sea="ports-error" className="sea-fill"><ErrorState compact={inPanel} title={t('Abruf fehlgeschlagen', 'Request failed')} detail={view.error ? `${failLabel(view.error.kind)}: ${view.error.message}` : undefined} /></div>;
  else if (view.status === 'empty') {
    body = query
      ? <EmptyState compact={inPanel} icon={FilterX} title={t('Kein Hafen passt zur Suche', 'No port matches the search')} detail={t(`Durchsucht: ${fmtNum(view.total)} Häfen (Name, Land, UN/LOCODE).`, `Searched: ${fmtNum(view.total)} ports (name, country, UN/LOCODE).`)} actions={<Button size="sm" icon={FilterX} onClick={() => setText('')}>{t('Suche leeren', 'Clear search')}</Button>} />
      : <EmptyState compact={inPanel} icon={Anchor} title={t('Kein Hafen im Kartenausschnitt', 'No port in the map view')} detail={t(`Die Hafendatenbank ist geladen (${fmtNum(view.total)} Häfen weltweit); im sichtbaren Ausschnitt liegt keiner davon.`, `The port database is loaded (${fmtNum(view.total)} ports worldwide); none of them lies in the visible view.`)} />;
  } else {
    body = (
      <DataTable
        data={view.ports} columns={columns} getId={idOf} label={query ? t('Häfen zur Suche', 'Ports matching the search') : t('Häfen im Kartenausschnitt', 'Ports in the map view')} hideToolbar
        onOpen={showPort} rowMenu={rowMenu} emptyText={t('Keine Häfen', 'No ports')}
      />
    );
  }

  return (
    <div className="sea-ports" data-sea="ports" data-status={view.status}>
      <div className="sea-filter">
        <SearchField
          value={text} onChange={setText} className="sea-search" label={t('Häfen suchen', 'Search ports')}
          placeholder={t('Hafen, Land oder UN/LOCODE (alle Häfen)', 'Port, country or UN/LOCODE (all ports)')}
          trailing={view.status === 'ok' ? <span className="sea-hits">{fmtNum(view.ports.length)}{query ? '' : ` ${t('im Ausschnitt', 'in view')}`}</span> : undefined}
        />
      </div>
      <div className="sea-table">{body}</div>
      {!inPanel && <p className="sea-src" data-sea="ports-source">
        {src?.name ?? 'IMF PortWatch'}{src?.license ? ` (${src.license})` : ''}
        {view.fetchedAt ? ` · ${t('Abruf', 'fetched')} ${utcStamp(view.fetchedAt)}` : ''}{view.stale ? ` · ${t('veraltet', 'stale')}` : ''}
        {' · '}{t('Anläufe: Zähler der Quelle, Bezugszeitraum dort nicht genannt', 'Calls: counts of the source, reference period not stated there')}
        {src?.homepage && <> · <button type="button" className="sea-link" onClick={() => void openExternal(src.homepage!)}>{t('Quelle', 'Source')}<ExternalLink size={10} aria-hidden /></button></>}
      </p>}
    </div>
  );
}

export default function PortsPanel() {
  const t = useT();
  const bbox = useMap((s) => s.bbox);
  const ready = useMap((s) => s.ready);
  const view = usePorts({ bbox: ready ? bbox : null });
  usePanelFrame({ count: view.status === 'ok' && ready ? view.ports.length : undefined });
  const src = registry.sources.get(SOURCE_ID);
  return (
    <>
      {/* Im Dashboard ist wenig Höhe: Quelle und Abrufzeit stehen in der Kopfzeile statt unter der Liste */}
      <HeaderSlot place="meta">
        <span data-sea="ports-source" title={t('Anläufe: Zähler der Quelle, Bezugszeitraum dort nicht genannt', 'Calls: counts of the source, reference period not stated there')}>
          {src?.name ?? 'IMF PortWatch'}{view.fetchedAt ? ` · ${t('Abruf', 'fetched')} ${utcStamp(view.fetchedAt)}` : ''}{view.stale ? ` · ${t('veraltet', 'stale')}` : ''}{view.status === 'error' ? ` · ${t('Abruf fehlgeschlagen', 'request failed')}` : ''}
        </span>
      </HeaderSlot>
      <HeaderSlot>
        <Button size="sm" variant="ghost" icon={Ship} onClick={() => openView('maritime')} tooltip={t('Ansicht MARITIME öffnen', 'Open the MARITIME view')}>{t('Radar', 'Radar')}</Button>
      </HeaderSlot>
      <div className="sea-ports-panel"><PortsBody inPanel /></div>
    </>
  );
}
