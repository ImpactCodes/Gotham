/**
 * Map Providers: Grundkarte je Kartenmodus (`map.providers`) mit Lizenz, Pflichtangabe und echtem Zustand der Quelle, dazu
 * Startmodus und Darstellung. Die Karte liest alle Schlüssel laufend (`map/logic/engine.ts`).
 */
import { useT } from '@/core/i18n';
import type { MapMode } from '@/core/settings';
import { setSetting, useSetting } from '@/core/settings';
import { Select } from '@/ui';
import { useSourceList } from '@/modules/datasources/logic';
import { CheckButton, HealthMark } from '@/modules/datasources/present';
import { basemapProvider, BUILDINGS_MIN_ZOOM, DETAIL_PROVIDER, LOCAL_ATTRIBUTION, MAP_MODES, MODE_PROVIDERS, providerFor } from '@/modules/map/logic';
import { Group, ResetButton, SegRow, SelectRow, SwitchRow } from '../parts';

const MODE_NAMES: Record<MapMode, string> = { tactical: 'Tactical Dark', streets: 'Dark Streets', standard: 'Standard Map', satellite: 'Satellite', terrain: 'Terrain', topographic: 'Topographic' };

function ProviderTable() {
  const t = useT();
  const chosen = useSetting('map.providers');
  const { sources, status, error } = useSourceList();
  const byId = new Map(sources.map((s) => [s.id, s]));
  const choose = (mode: MapMode, id: string) => {
    const next = { ...chosen };
    if (id === MODE_PROVIDERS[mode][0]) delete next[mode]; else next[mode] = id;
    setSetting('map.providers', next);
  };
  return (
    <table className="set-table">
      <thead>
        <tr>
          <th>{t('Modus', 'Mode')}</th><th>{t('Anbieter', 'Provider')}</th><th>{t('Lizenz und Pflichtangabe', 'Licence and attribution')}</th>
          <th>{t('Zustand', 'State')}</th><th className="is-actions"><span className="ui-sr">{t('Test', 'Test')}</span></th>
        </tr>
      </thead>
      <tbody>
        {MAP_MODES.map((mode) => {
          const options = MODE_PROVIDERS[mode];
          const p = providerFor(mode, chosen);
          const source = p ? byId.get(p.id) : undefined;
          return (
            <tr key={mode}>
              <td><b>{MODE_NAMES[mode]}</b></td>
              <td>
                {!options.length ? <span className="is-dim">{t('lokal, ohne Anbieter', 'local, no provider')}</span>
                  : options.length === 1 ? basemapProvider(options[0])?.name ?? options[0]
                  : <Select size="sm" label={t(`Anbieter für ${MODE_NAMES[mode]}`, `Provider for ${MODE_NAMES[mode]}`)} value={p?.id ?? options[0]} options={options.map((id) => ({ value: id, label: basemapProvider(id)?.name ?? id }))} onChange={(id) => choose(mode, id)} />}
              </td>
              <td>
                {p ? <><span>{p.license}</span><br /><span className="is-dim">{p.attribution}</span></> : <span className="is-dim">{LOCAL_ATTRIBUTION.join(' · ')}</span>}
              </td>
              <td>
                {!p ? <span className="is-dim">{t('braucht kein Netz', 'needs no network')}</span>
                  : source ? <HealthMark health={source.health} />
                  : status === 'error' ? <span className="is-dim" title={error?.message}>{t('Zustand nicht lesbar', 'State not readable')}</span>
                  : status === 'loading' ? <span className="is-dim">…</span>
                  : <span className="is-dim">{t('Quelle nicht registriert', 'Source not registered')}</span>}
              </td>
              <td className="is-actions">{source && <CheckButton source={source} label={t('Testen', 'Test')} />}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function MapSection() {
  const t = useT();
  const detail = basemapProvider(DETAIL_PROVIDER);
  return (
    <>
      <Group title={t('Kartenmodus', 'Map mode')}>
        <SelectRow
          k="map.mode" label={t('Aktueller Kartenmodus', 'Current map mode')} options={MAP_MODES.map((m) => ({ value: m, label: MODE_NAMES[m] }))}
          hint={t('Derselbe Wert wie die Modusleiste der Weltkarte; er gilt auch nach dem Neustart.', 'The same value as the mode bar of the world map; it also applies after a restart.')}
        />
      </Group>

      <Group
        title={t('Anbieter je Modus', 'Provider per mode')} actions={<ResetButton k="map.providers" />}
        note={<>{t('Fällt ein Anbieter aus, zeichnet die Karte die lokale Grundkarte und nennt den Grund in der Kopfzeile. ', 'If a provider fails, the map draws the local base map and states the reason in its header. ')}{detail && t(`Beschriftungen und 3D-Gebäude kommen in allen Modi zusätzlich von ${detail.name} (${detail.license}).`, `Labels and 3D buildings come additionally from ${detail.name} (${detail.license}) in all modes.`)}</>}
      >
        <ProviderTable />
      </Group>

      <Group title={t('Darstellung', 'Display')}>
        <SwitchRow k="map.globe" label={t('Globus', 'Globe')} hint={t('Kugelprojektion statt flacher Karte.', 'Globe projection instead of a flat map.')} />
        <SwitchRow k="map.labels" label={t('Beschriftungen', 'Labels')} hint={t('Länder-, Orts- und Straßennamen in der Sprache der Oberfläche.', 'Country, place and street names in the interface language.')} />
        <SwitchRow k="map.graticule" label={t('Gradnetz', 'Graticule')} />
        <SwitchRow k="map.clustering" label={t('Objekte bündeln', 'Cluster objects')} hint={t('Nahe Symbole werden zu einer Zahl zusammengefasst, bis man hineinzoomt.', 'Nearby symbols merge into a number until you zoom in.')} />
        <SwitchRow k="map.buildings3d" label={t('3D-Gebäude', '3D buildings')} hint={t(`Ab Zoomstufe ${BUILDINGS_MIN_ZOOM}, Daten von OpenStreetMap über OpenFreeMap.`, `From zoom level ${BUILDINGS_MIN_ZOOM}, data from OpenStreetMap via OpenFreeMap.`)} />
        <SegRow
          k="map.units" label={t('Einheiten', 'Units')} hint={t('Für Messwerkzeuge, Maßstab, Flughöhen und Geschwindigkeiten.', 'For measuring tools, scale, altitudes and speeds.')}
          options={[{ value: 'metric', label: t('Metrisch', 'Metric') }, { value: 'nautical', label: t('Nautisch', 'Nautical') }, { value: 'imperial', label: t('Imperial', 'Imperial') }]}
        />
      </Group>
    </>
  );
}
