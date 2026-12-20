/**
 * Fenster `poi`: alle Angaben eines Orts aus der Umgebungssuche, je Angabe mit Anbieter. Was GOTHAM selbst rechnet
 * (Entfernung, Zuordnung zur Kategorie), ist als berechnet gekennzeichnet. Öffnen: `openWindow('poi', { place })`.
 */
import './address.css';
import { BookUser, Crosshair, ExternalLink, FolderPlus, Mail, Phone, Video } from 'lucide-react';
import { addToCase, openExternal } from '@/core/actions';
import { fmtCoord } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openWindow } from '@/core/store';
import { Button, EmptyState, Icon, IconButton, ProvenanceMark, SourceStamp } from '@/ui';
import { categoryLabel, isPoiCategory, placeItem, type Place } from './logic';
import { CATEGORY_ICON, distanceText, providerLabel } from './parts';
import { AddressDialogs } from './dialogs';
import { focusPlace, nearbyBelongsTo, openDialog, prepareDirectory, useAddress } from './state';

/** Ort aus den Fenster-Props; auch ein Kartenobjekt der Umgebungssuche (`{ item }`) wird gelesen */
function placeOf(props: unknown): Place | null {
  const p = props as { place?: Place; item?: { id: string; lat: number; lon: number; title: string; fetchedAt: number; sourceId: string; sourceName: string; props?: Record<string, any> } } | null;
  if (p?.place && isPoiCategory(p.place.category)) return p.place;
  const i = p?.item;
  const x = i?.props;
  if (!i || !x || !isPoiCategory(x.category)) return null;
  return {
    id: i.id, osmKey: null, name: i.title, category: x.category, lat: i.lat, lon: i.lon, distanceM: x.distanceM ?? null, address: x.address ?? null,
    openingHours: x.openingHours ?? null, website: x.website ?? null, phone: x.phone ?? null, email: x.email ?? null, operator: x.operator ?? null,
    cuisine: x.cuisine ?? null, provider: x.provider ?? 'overpass', sourceId: i.sourceId, sourceName: i.sourceName, attribution: x.attribution ?? i.sourceName,
    fetchedAt: i.fetchedAt, stale: !!x.stale, osmUrl: x.osmUrl ?? null, cameraId: x.cameraId, cameraStatus: x.cameraStatus,
  };
}

/** Quelle für den Stempel: Name der Quelle, Anbieter nur, wenn er dort nicht schon steht (Photon, Overpass) */
const stampSource = (by: string, provider: string) => (!by ? provider : by === provider || by.startsWith(provider.split(' ')[0]) ? by : `${by} (${provider})`);

/** Ort aus der Adresszeile: Text nach der Postleitzahl */
const cityOf = (address: string | null) => address?.match(/\b\d{5}\s+([^,]+)/)?.[1]?.trim() ?? '';

export default function PoiWindow({ props }: { windowId: string; props: unknown }) {
  const t = useT();
  const hit = useAddress((s) => s.hit);
  const near = useAddress((s) => s.near);
  const p = placeOf(props);
  // Gehört der Ort zur aktuellen Umkreissuche um eine gesuchte Adresse, wählt ein Dialog den Fall (bestehend oder neu)
  const searchHit = p && hit && nearbyBelongsTo(near, hit) && near!.places.some((x) => x.id === p.id) ? hit : null;
  if (!p) return <EmptyState title={t('Keine Angaben', 'No details')} detail={t('Dieser Ort ist nicht mehr bekannt. Bitte die Umgebungssuche erneut ausführen.', 'This place is no longer known. Please run the nearby search again.')} />;
  const by = p.sourceName;
  const license = registry.sources.get(p.sourceId)?.license;
  const rows: { label: string; value: React.ReactNode; source: React.ReactNode }[] = [
    {
      label: t('Kategorie', 'Category'), value: categoryLabel(p.category),
      source: p.provider === 'webcams' ? providerLabel(p.provider) : <span className="ad-derived"><ProvenanceMark kind="derived" hideLabel />{t(`GOTHAM, aus Merkmalen von ${by}`, `GOTHAM, from tags of ${by}`)}</span>,
    },
    { label: t('Entfernung', 'Distance'), value: <span className="ui-mono">{distanceText(p.distanceM)}</span>, source: <span className="ad-derived"><ProvenanceMark kind="derived" hideLabel />{t('GOTHAM, Großkreis zum Suchmittelpunkt', 'GOTHAM, great circle to the origin')}</span> },
    { label: t('Adresse', 'Address'), value: p.address, source: by },
    { label: t('Öffnungszeiten', 'Opening hours'), value: p.openingHours && <span className="ui-mono">{p.openingHours}</span>, source: by },
    { label: t('Website', 'Website'), value: p.website && <button type="button" className="ui-link" onClick={() => void openExternal(p.website!)}>{p.website.replace(/^https?:\/\//, '')}<Icon icon={ExternalLink} size="sm" /></button>, source: by },
    { label: t('Telefon', 'Phone'), value: p.phone && <button type="button" className="ui-link" onClick={() => void openExternal(`tel:${p.phone!.replace(/[^\d+]/g, '')}`)}><Icon icon={Phone} size="sm" />{p.phone}</button>, source: by },
    { label: t('E-Mail', 'Email'), value: p.email && <button type="button" className="ui-link" onClick={() => void openExternal(`mailto:${p.email}`)}><Icon icon={Mail} size="sm" />{p.email}</button>, source: by },
    { label: t('Betreiber', 'Operator'), value: p.operator, source: by },
    ...(p.cuisine ? [{ label: t('Küche', 'Cuisine'), value: p.cuisine, source: by }] : []),
    { label: t('Koordinaten', 'Coordinates'), value: <span className="ui-mono">{fmtCoord(p.lat, p.lon, 5)}</span>, source: by },
  ];
  return (
    <div className="ad-poi">
      <header className="ad-poi-head">
        <Icon icon={CATEGORY_ICON[p.category]} />
        <div className="ad-poi-title">
          <span className="ui-caps ui-dim">{categoryLabel(p.category)}</span>
          <strong className={p.name ? undefined : 'is-unnamed'}>{p.name ?? t('ohne Namen', 'unnamed')}</strong>
        </div>
      </header>
      <table className="ad-poi-table">
        <thead><tr><th>{t('Angabe', 'Field')}</th><th>{t('Wert', 'Value')}</th><th>{t('Anbieter', 'Provider')}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <th scope="row">{r.label}</th>
              <td>{r.value ?? <span className="ui-faint">{t('vom Anbieter nicht angegeben', 'not given by provider')}</span>}</td>
              <td className="ad-poi-src">{r.value ? r.source : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {p.provider === 'photon' && (
        <p className="ad-note is-warn">{t('Teilergebnis über Photon (komoot): Dieser Ersatzweg liefert nur Name und Anschrift, Öffnungszeiten und Kontakt fehlen deshalb.', 'Partial result via Photon (komoot): this fallback only delivers name and address, so opening hours and contact are missing.')}</p>
      )}
      <p className="ad-note">{t('Kontaktdaten nur, wie sie der Ort öffentlich angibt; keine Mobilnummern.', 'Contact details only as the place publishes them; no mobile numbers.')}</p>
      <SourceStamp variant="full" source={stampSource(by, providerLabel(p.provider))} fetchedAt={p.fetchedAt} stale={p.stale} license={license ? `${license} · ${p.attribution}` : p.attribution} />
      <div className="ad-poi-actions">
        <Button size="sm" icon={Crosshair} onClick={() => focusPlace(p)}>{t('Auf der Karte', 'On the map')}</Button>
        {searchHit
          ? <Button size="sm" icon={FolderPlus} onClick={() => openDialog({ kind: 'case', hit: searchHit, place: p })}>{t('Zur Fallakte …', 'To case file …')}</Button>
          : <IconButton size="sm" variant="outline" icon={FolderPlus} label={t('In den aktiven Fall', 'Add to the active case')} onClick={() => void addToCase({ kind: 'geoitem', id: p.id, label: p.name ?? categoryLabel(p.category), data: placeItem(p) })} />}
        {p.name && <IconButton size="sm" variant="outline" icon={BookUser} label={t('In Verzeichnissen suchen (Browser)', 'Search directories (browser)')} onClick={() => prepareDirectory(p.name!, cityOf(p.address))} />}
        {p.cameraId && registry.windows.has('webcam') && <IconButton size="sm" variant="outline" icon={Video} label={t('Kamera öffnen', 'Open camera')} onClick={() => openWindow('webcam', { cameraId: p.cameraId }, { id: `geo:webcam:${p.cameraId}` })} />}
        {p.osmUrl && <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => void openExternal(p.osmUrl!)}>{t('Bei OpenStreetMap', 'At OpenStreetMap')}</Button>}
      </div>
      <AddressDialogs />
    </div>
  );
}
