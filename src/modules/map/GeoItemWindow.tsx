/**
 * Objektfenster `geoitem`: technisches Ereignisfenster für jedes Kartenobjekt ohne eigenes Fachfenster.
 * Quelle und die drei Zeiten (Ereignis, Veröffentlichung, Abruf) stehen getrennt; veraltete, historische und nicht mehr
 * gemeldete Stände sind gekennzeichnet. Alle fremden Inhalte erscheinen als Text.
 */
import { useMemo } from 'react';
import { Bot, Camera, Clock, Copy, Crosshair, ExternalLink, FolderPlus, History, MoreHorizontal, Unplug } from 'lucide-react';
import { openExternal, showOnMap } from '@/core/actions';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { useLayer } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { useSetting } from '@/core/settings';
import { openMenu } from '@/core/store';
import type { GeoItem } from '@/core/types';
import { Badge, Button, EmptyState, IconButton, KeyValue, Section, SeverityMark, SourceStamp, TelemetryGrid, useNow, type TelemetryItem } from '@/ui';
import { aiAvailable, askAboutItem, coordText, copyCoords, itemMenu, itemToCase, selectItem } from './actions';
import { Glyph } from './Glyph';
import { showState } from './LayerMenu';
import { formatCoord } from './logic';
import { useCoordFormat, useMapUi } from './state';

const QUALITY: Record<string, [string, string]> = {
  official: ['Amtlich', 'Official'], research: ['Forschung und Institutionen', 'Research and institutions'], media: ['Medienbericht', 'Media report'],
  community: ['Gemeinschaft, freiwillig gepflegt', 'Community, volunteer-maintained'], derived: ['Abgeleitet (Modell oder Berechnung)', 'Derived (model or computation)'],
};
const MAX_TEXT = 600;

/** Rohwert als Text; Verschachteltes als JSON, lange Werte gekürzt. */
function rawText(v: unknown, t: ReturnType<typeof useT>): string | null {
  if (v == null || v === '') return null;
  if (typeof v === 'boolean') return v ? t('ja', 'yes') : t('nein', 'no');
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : null;
  let s: string;
  try { s = typeof v === 'string' ? v : JSON.stringify(v); } catch { return null; }
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)} …` : s;
}

function Body({ snapshot }: { snapshot: GeoItem }) {
  const t = useT();
  const now = useNow(30_000);
  const format = useCoordFormat();
  const active = useSetting('map.activeLayers');
  const st = useLayer(snapshot.layerId);
  const engine = useMapUi((s) => s.engine);
  const def = registry.layers.get(snapshot.layerId);
  const live = useMemo(() => st.items.find((i) => i.id === snapshot.id), [st.items, snapshot.id]);
  const item = live ?? snapshot;
  const on = active.includes(snapshot.layerId);
  const shown = def ? showState(def, st, on, now, t) : null;
  const source = registry.sources.get(item.sourceId);
  const estimated = item.props?.estimated === true;
  const raw = Object.entries(item.props ?? {}).filter(([k]) => !k.startsWith('$')).map(([k, v]) => ({ label: k, value: rawText(v, t), mono: true })).filter((r) => r.value != null);

  // Woher der gezeigte Stand stammt: nur ein Objekt, das die Ebene gerade führt, gilt als aktuell
  const origin = live
    ? (st.historic ? { tone: 'warn' as const, icon: History, text: t('Historisch', 'Historical'), why: t('Stand aus dem gespeicherten Verlauf, nicht aus einem aktuellen Abruf.', 'State from the stored history, not from a current request.') }
      : shown?.status === 'stale' || shown?.status === 'error' ? { tone: 'warn' as const, icon: Clock, text: t('Veraltet', 'Stale'), why: shown.reason ?? '' } : null)
    : !on ? { tone: 'neutral' as const, icon: Unplug, text: t('Momentaufnahme', 'Snapshot'), why: t('Die Ebene ist ausgeschaltet. Gezeigt wird der Stand beim Öffnen des Fensters.', 'The layer is switched off. Showing the state when the window was opened.') }
    : st.status === 'loading' ? null
    : { tone: 'warn' as const, icon: Camera, text: t('Nicht mehr gemeldet', 'No longer reported'), why: t('Die Ebene führt dieses Objekt im gewählten Zeitraum nicht mehr. Gezeigt wird der Stand beim Öffnen des Fensters.', 'The layer no longer lists this object in the selected period. Showing the state when the window was opened.') };

  const facts: TelemetryItem[] = [];
  if (item.value != null) facts.push({ label: t('Wert', 'Value'), value: fmtNum(item.value, Number.isInteger(item.value) ? 0 : 2), unit: item.unit, tone: item.severity && item.severity >= 4 ? 'critical' : item.severity && item.severity >= 2 ? 'warn' : 'default' });
  if (item.status) facts.push({ label: 'Status', value: item.status, tone: 'plain' });
  if (item.category) facts.push({ label: t('Kategorie', 'Category'), value: item.category, tone: 'plain' });
  if (item.country || item.region) facts.push({ label: t('Land / Region', 'Country / region'), value: [item.country, item.region].filter(Boolean).join(' · '), tone: 'plain' });
  // Ungerade Zahl schmaler Felder: das letzte über die ganze Breite, sonst bleibt eine leere Zelle
  if (facts.length % 2) facts[facts.length - 1].wide = true;
  facts.push({ label: estimated ? t('Position (geschätzt)', 'Position (estimated)') : t('Position', 'Position'), value: formatCoord([item.lon, item.lat], format, t.locale), wide: true, tone: estimated ? 'warn' : 'default', title: estimated ? t('Aus Kurs und Geschwindigkeit fortgeschrieben, keine gemeldete Position.', 'Extrapolated from track and speed, not a reported position.') : undefined });

  return (
    <div className="mp-obj">
      <header className="mp-obj-head">
        <span className="mp-obj-layer">
          <Glyph name={(item.props?.icon as string) ?? def?.icon} color={item.color ?? def?.color} />
          <span className="ui-truncate">{def ? t.bi(def) : item.layerId}</span>
        </span>
        {!!item.severity && <SeverityMark level={item.severity} />}
        {origin && <Badge tone={origin.tone} icon={origin.icon} title={origin.why}>{origin.text}</Badge>}
        {estimated && <Badge tone="warn" title={t('Die Position ist geschätzt.', 'The position is estimated.')}>{t('geschätzt', 'estimated')}</Badge>}
      </header>
      <h3 className="mp-obj-title ui-selectable">{item.title}</h3>
      {item.summary && <p className="mp-obj-sum ui-selectable">{item.summary}</p>}
      <TelemetryGrid items={facts} label={t('Angaben zum Objekt', 'Object details')} />
      <div className="mp-obj-part">
        <SourceStamp
          variant="full" source={item.sourceName} onOpen={item.url ? () => void openExternal(item.url!) : undefined}
          eventTime={item.eventTime ?? null} publishedAt={item.publishedAt ?? null} fetchedAt={item.fetchedAt}
          stale={!!live && (shown?.status === 'stale' || shown?.status === 'error')} license={source?.license}
        />
        <KeyValue items={[
          ...(def ? [{ label: t('Datenqualität', 'Data quality'), value: def.sourceIds.length ? t(...QUALITY[def.quality]) : t('Eigene Angabe', 'Own entry') }] : []),
          ...(source?.attribution || def?.attribution ? [{ label: t('Quellenangabe', 'Attribution'), value: source?.attribution ?? def?.attribution }] : []),
          { label: t('Kennung', 'Identifier'), value: item.id, mono: true, copy: item.id },
        ]} />
      </div>
      {raw.length > 0 && (
        <Section title={t('Rohfelder der Quelle', 'Raw source fields')} count={raw.length} defaultOpen={false}>
          <div className="mp-obj-raw"><KeyValue items={raw} /></div>
        </Section>
      )}
      <footer className="mp-obj-foot">
        {item.url && <Button size="sm" icon={ExternalLink} onClick={() => void openExternal(item.url!)} tooltip={t('Original im Browser öffnen', 'Open the original in the browser')}>{t('Original', 'Original')}</Button>}
        <Button size="sm" icon={Crosshair} tooltip={t('Auf der Karte zeigen', 'Show on the map')} onClick={() => { selectItem(item); if (engine) engine.flyTo({ lon: item.lon, lat: item.lat, zoom: Math.max(engine.state.getState().view.zoom, 8) }); else showOnMap([item]); }}>{t('Karte', 'Map')}</Button>
        <Button size="sm" icon={FolderPlus} tooltip={t('Im aktiven Fall ablegen', 'Add to the active case')} onClick={() => void itemToCase(item)}>{t('Akte', 'Case')}</Button>
        {aiAvailable() && <Button size="sm" variant="ai" icon={Bot} tooltip={t('Frage an GOTHAM AI vorbereiten', 'Prepare a question for GOTHAM AI')} onClick={() => askAboutItem(item)}>AI</Button>}
        <span className="ui-spacer" />
        <IconButton size="sm" icon={Copy} label={t(`Koordinaten kopieren (${coordText([item.lon, item.lat])})`, `Copy coordinates (${coordText([item.lon, item.lat])})`)} onClick={() => void copyCoords([item.lon, item.lat])} />
        <IconButton size="sm" icon={MoreHorizontal} label={t('Weitere Aktionen', 'More actions')} aria-haspopup="menu" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openMenu({ clientX: r.left, clientY: r.bottom + 2 }, itemMenu(engine, item, def).slice(1)); }} />
      </footer>
    </div>
  );
}

export default function GeoItemWindow({ props }: { windowId: string; props: { item?: GeoItem } | null }) {
  const t = useT();
  const item = props?.item;
  if (!item || typeof item.id !== 'string' || !Number.isFinite(item.lat) || !Number.isFinite(item.lon)) {
    return <EmptyState compact title={t('Kein Kartenobjekt', 'No map object')} detail={t('Dieses Fenster wurde ohne Objekt geöffnet.', 'This window was opened without an object.')} />;
  }
  return <Body snapshot={item} />;
}
