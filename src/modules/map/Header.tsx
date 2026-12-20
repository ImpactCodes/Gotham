/** Kopfzeile der Karte wie in der Vorlage: Datum und UTC, Kartenmodus mit ehrlichem Zustand, 2D/3D, Vollbild. */
import { useRef, useState } from 'react';
import { Building2, Check, History, Layers2, LoaderCircle, Maximize, TriangleAlert, WifiOff } from 'lucide-react';
import { toggleFullscreen } from '@/core/actions';
import { fmtUtc } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting, type MapMode } from '@/core/settings';
import { useSources } from '@/core/source';
import { useHistoric } from '@/core/store';
import { Badge, Button, cx, Icon, IconButton, Popover, Segmented, Select, Switch, useNow } from '@/ui';
import { HeaderSlot } from '@/shell/slots';
import { basemapProvider, MAP_MODES, MODE_PROVIDERS, providerFor, useEngine, type MapEngine } from './logic';

export const MODE_NAMES: Record<MapMode, string> = { tactical: 'Tactical Dark', streets: 'Dark Streets', standard: 'Standard Map', satellite: 'Satellite', terrain: 'Terrain', topographic: 'Topographic' };
const MODE_NOTE: Record<MapMode, [string, string]> = {
  tactical: ['Lokale Grundkarte, braucht kein Netz', 'Local base map, needs no network'],
  streets: ['Dunkle Straßenkarte', 'Dark street map'],
  standard: ['Helle Standardkarte', 'Light standard map'],
  satellite: ['Satellitenbild, wolkenfrei', 'Satellite imagery, cloud-free'],
  terrain: ['Geländerelief', 'Terrain relief'],
  topographic: ['Topografische Karte', 'Topographic map'],
};

function Clock() {
  const t = useT();
  const now = useNow(1000);
  const d = new Date(now);
  const date = new Intl.DateTimeFormat(t.locale, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(d);
  return <time className="mp-clock" dateTime={d.toISOString()}>{date}, {fmtUtc(now)} UTC</time>;
}

function ModePopover({ engine }: { engine: MapEngine }) {
  const t = useT();
  const basemap = useEngine(engine, (s) => s.basemap);
  const sources = useSources((s) => s.byId);
  const chosen = useSetting('map.providers');
  const choices = MODE_PROVIDERS[basemap.mode];

  return (
    <div className="mp-modes">
      <div role="radiogroup" aria-label={t('Kartenmodus', 'Map mode')}>
        {MAP_MODES.map((m) => {
          const on = m === basemap.mode;
          const p = providerFor(m, chosen);
          const off = p && sources[p.id] && !sources[p.id].enabled;
          const state = on ? basemap.status : null;
          return (
            <button key={m} type="button" role="radio" aria-checked={on} className={cx('mp-mode', on && 'is-on')} onClick={() => engine.setMode(m)}>
              <span className="mp-mode-mark">{on && <Icon icon={Check} size="sm" />}</span>
              <span className="mp-mode-text">
                <b>{MODE_NAMES[m]}</b>
                <small>{t(...MODE_NOTE[m])}{p ? ` · ${p.name}` : ''}</small>
              </span>
              {state === 'loading' && <Badge icon={LoaderCircle}>{t('lädt', 'loading')}</Badge>}
              {state === 'fallback' && <Badge tone="warn" icon={WifiOff}>{t('nur lokal', 'local only')}</Badge>}
              {state === 'ok' && <Badge tone="accent">{p ? t('online', 'online') : t('lokal', 'local')}</Badge>}
              {!on && off && <Badge tone="warn">{t('Quelle aus', 'source off')}</Badge>}
              {!on && !p && <Badge>{t('lokal', 'local')}</Badge>}
            </button>
          );
        })}
      </div>
      {basemap.status === 'fallback' && basemap.reason && (
        <p className="mp-modes-warn" role="status"><Icon icon={TriangleAlert} />{t.bi(basemap.reason)}</p>
      )}
      {choices.length > 1 && (
        <div className="mp-row">
          <span className="mp-row-label">{t('Anbieter', 'Provider')}</span>
          <Select
            size="sm" label={t('Kartenanbieter für diesen Modus', 'Map provider for this mode')} value={basemap.providerId ?? choices[0]}
            options={choices.map((id) => ({ value: id, label: basemapProvider(id)?.name ?? id, description: basemapProvider(id)?.license }))} onChange={(id) => engine.setProvider(basemap.mode, id)}
          />
        </div>
      )}
      <div className="mp-modes-sep" />
      <Switch checked={basemap.globe} onChange={(v) => engine.setGlobe(v)} label={t('3D-Globus', '3D globe')} hint={t('Kugelansicht statt flacher Karte.', 'Sphere instead of the flat map.')} />
      <Switch
        checked={basemap.buildings} onChange={(v) => engine.setBuildings(v)} label={t('3D-Gebäude', '3D buildings')}
        hint={basemap.buildingsNote ? <span className={basemap.buildingsStatus === 'unavailable' ? 'mp-t-warn' : undefined}>{t.bi(basemap.buildingsNote)}</span> : t('Aus OpenStreetMap über OpenFreeMap, ab Zoomstufe 14.', 'From OpenStreetMap via OpenFreeMap, from zoom level 14.')}
      />
    </div>
  );
}

function ModeButton({ engine }: { engine: MapEngine }) {
  const t = useT();
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const mode = useEngine(engine, (s) => s.basemap.mode);
  const status = useEngine(engine, (s) => s.basemap.status);
  const buildings = useEngine(engine, (s) => s.basemap.buildingsStatus);
  return (
    <>
      <Button
        ref={ref} size="sm" icon={status === 'fallback' ? TriangleAlert : buildings === 'ok' || buildings === 'zoom' ? Building2 : Layers2} caret className={cx('mp-mode-btn', status === 'fallback' && 'is-warn')}
        aria-haspopup="dialog" aria-expanded={open} tooltip={status === 'fallback' ? t('Kartenmodus: Der Anbieter liefert nichts, angezeigt wird die lokale Grundkarte', 'Map mode: the provider delivers nothing, showing the local base map') : t('Kartenmodus wählen', 'Choose map mode')}
        onClick={() => setOpen((o) => !o)}
      >{MODE_NAMES[mode]}</Button>
      {open && (
        <Popover anchor={() => ref.current} onClose={() => setOpen(false)} placement="bottom-end" label={t('Kartenmodus', 'Map mode')} className="mp-pop">
          <ModePopover engine={engine} />
        </Popover>
      )}
    </>
  );
}

export function MapHeader({ engine }: { engine: MapEngine | null }) {
  const t = useT();
  const historic = useHistoric();
  return (
    <>
      <HeaderSlot place="meta">
        <Clock />
        {historic && <Badge tone="warn" icon={History} solid>{t('Historisch', 'Historical')}</Badge>}
      </HeaderSlot>
      <HeaderSlot>
        {engine && <ModeButton engine={engine} />}
        {engine && <Projection engine={engine} />}
        <IconButton size="sm" icon={Maximize} label={t('Vollbild', 'Fullscreen')} shortcut="F11" onClick={() => void toggleFullscreen()} />
      </HeaderSlot>
    </>
  );
}

function Projection({ engine }: { engine: MapEngine }) {
  const t = useT();
  const globe = useEngine(engine, (s) => s.basemap.globe);
  return (
    <Segmented
      size="sm" label={t('Projektion', 'Projection')} value={globe ? '3d' : '2d'} onChange={(v) => engine.setGlobe(v === '3d')}
      options={[{ value: '2d', label: '2D', title: t('Flache Karte', 'Flat map') }, { value: '3d', label: '3D', title: t('3D-Globus', '3D globe') }]}
    />
  );
}
