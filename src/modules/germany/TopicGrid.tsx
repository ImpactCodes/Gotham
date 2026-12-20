/**
 * Themen der Anforderung 07.7 mit je genau einer Kartenebene: Schalter, Zustand und Zähler (im Kartenausschnitt / geladen).
 * Polizei und Feuerwehr teilen sich eine Ebene; beide Schalter wirken auf sie, gezählt wird je Kategorie.
 */
import { ChevronDown, ChevronRight, CircleAlert, Clock, LoaderCircle, Lock, ZoomIn } from 'lucide-react';
import { fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { setLayer, useLayer } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { setCustom, useCustom, useSetting } from '@/core/settings';
import { cx, Icon, Tooltip, useNow } from '@/ui';
import { Glyph } from '@/modules/map/Glyph';
import { showState } from '@/modules/map/LayerMenu';
import { GERMANY_EXTRA_LAYERS, type TopicSummary } from './logic';

type T = ReturnType<typeof useT>;
const EXTRA_LABEL: Record<string, [string, string]> = {
  'civil-warnings': ['NINA', 'NINA'], 'dwd-radar': ['Radar', 'Radar'], 'air-quality': ['Luft', 'Air'], radiation: ['Strahlung', 'Radiation'],
};
const EXTRA_FULL: Record<string, [string, string]> = {
  'civil-warnings': ['Bevölkerungswarnungen (NINA)', 'Civil warnings (NINA)'], 'dwd-radar': ['Niederschlagsradar (DWD)', 'Precipitation radar (DWD)'],
  'air-quality': ['Luftqualität', 'Air quality'], radiation: ['Ortsdosisleistung (BfS)', 'Ambient dose rate (BfS)'],
};
/** Kurze Namen für die Schalter; der Wortlaut aus 07.7 steht im Tooltip */
const SHORT: Record<string, [string, string]> = {
  police: ['Polizei', 'Police'], fire: ['Feuerwehr', 'Fire'], dwd: ['DWD', 'DWD'], flood: ['Hochwasser', 'Floods'], pegel: ['Pegel', 'Gauges'],
  news: ['Regional', 'Regional'], traffic: ['Verkehr', 'Traffic'], roadworks: ['Baustellen', 'Roadworks'], rail: ['Bahn', 'Rail'],
  facilities: ['Einrichtungen', 'Facilities'], business: ['Gewerbe', 'Businesses'], webcams: ['Webcams', 'Webcams'],
};

function Chip({ layerId, label, full, total, visible, shared, origin, partial }: {
  layerId: string; label: string; full: string; total?: number; visible?: number; shared?: string; origin?: string | null; partial?: boolean;
}) {
  const t = useT();
  const now = useNow(30_000);
  const active = useSetting('map.activeLayers');
  const st = useLayer(layerId);
  const def = registry.layers.get(layerId);
  if (!def) return null;
  const on = active.includes(layerId);
  const shown = showState(def, st, on, now, t);
  const tip = [
    full, shown.label, shown.reason, on && st.fetchedAt ? `${t('Abruf', 'Fetched')} ${fmtDateTime(st.fetchedAt)}` : null,
    origin ? `${t('Herkunft', 'Origin')}: ${origin}` : null, partial ? t('nicht vollständig (Teilausfall oder Höchstzahl)', 'incomplete (partial failure or limit reached)') : null,
    shared, t.bi(def.coverage),
  ].filter(Boolean).join(' · ');
  const raster = def.render === 'raster';
  const counts = on && !raster && (shown.status === 'ok' || shown.status === 'empty' || shown.status === 'stale')
    ? `${fmtNum(visible ?? st.visible)}/${fmtNum(total ?? st.total)}` : null;
  return (
    <Tooltip content={tip}>
      <button type="button" className={cx('de-topic', `is-${shown.status}`)} aria-pressed={on} aria-label={full} data-layer={layerId} onClick={() => setLayer(layerId, !on)}>
        <Glyph name={def.icon} color={on ? def.color : undefined} />
        <span className="de-topic-name">{label}</span>
        <span className="de-topic-val">
          {shown.status === 'loading' ? <Icon icon={LoaderCircle} size="sm" className="ui-spin" />
            : shown.status === 'error' ? <Icon icon={CircleAlert} size="sm" />
            : shown.status === 'blocked' ? <Icon icon={Lock} size="sm" />
            : shown.status === 'zoom' ? <Icon icon={ZoomIn} size="sm" />
            : shown.status === 'stale' ? <Icon icon={Clock} size="sm" /> : null}
          {counts}{counts && partial ? '+' : ''}
          {on && raster && shown.status === 'ok' && t('an', 'on')}
        </span>
      </button>
    </Tooltip>
  );
}

const labelOf = (topic: TopicSummary, t: T) => t(topic.de, topic.en);

export function TopicGrid({ topics }: { topics: readonly TopicSummary[] }) {
  const t = useT();
  const open = useCustom<boolean>('germany.ui.topicsOpen', true);
  const active = useSetting('map.activeLayers');
  const ids = [...new Set([...topics.map((x) => x.layerId), ...GERMANY_EXTRA_LAYERS])];
  const on = ids.filter((id) => active.includes(id)).length;
  return (
    <div className="cf-maplayers" data-open={open} data-de="topics">
      <button type="button" className="cf-maplayers-head" aria-expanded={open} onClick={() => setCustom('germany.ui.topicsOpen', !open)}>
        <Icon icon={open ? ChevronDown : ChevronRight} size="sm" />
        <span className="cf-label">{t('Themen und Kartenebenen', 'Topics and map layers')} · {on} {t('aktiv', 'active')}</span>
        {open && <span className="cf-maplayers-hint">{t('Zähler: im Ausschnitt / geladen', 'counts: in view / loaded')}</span>}
      </button>
      {open && (
        <div className="de-topics" role="group" aria-label={t('Themen Deutschland', 'Germany topics')}>
          {topics.map((topic) => {
            // Herkunft und Vollständigkeit liefert die Logik nur für Einrichtungen und Gewerbe (Felder optional gelesen)
            const extra = topic as TopicSummary & { origin?: { de: string; en: string } | null; partial?: boolean };
            return (
            <Chip
              key={topic.id} layerId={topic.layerId} label={SHORT[topic.id] ? t(...SHORT[topic.id]) : labelOf(topic, t)} full={labelOf(topic, t)} total={topic.total} visible={topic.visible}
              origin={extra.origin ? t.bi(extra.origin) : null} partial={!!extra.partial}
              shared={topic.layerId === 'news-police' ? t('Polizei und Feuerwehr teilen sich eine Ebene; der Schalter wirkt auf beide.', 'Police and fire share one layer; the switch affects both.') : undefined}
            />
            );
          })}
          {GERMANY_EXTRA_LAYERS.map((id) => <Chip key={id} layerId={id} label={t(...(EXTRA_LABEL[id] ?? [id, id]))} full={t(...(EXTRA_FULL[id] ?? [id, id]))} />)}
        </div>
      )}
    </div>
  );
}
