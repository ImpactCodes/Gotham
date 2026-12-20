/**
 * Seitenleiste der Ansicht DEUTSCHLAND: Gebiet (Deutschland bis Flensburger Förde), Themen nach 07.7 mit ihren Ebenen,
 * Reiter für Lage, Verkehr, Nachrichten, Proteste, Hotspots und Medien. Die Ansicht schaltet die Grundebenen beim Öffnen
 * ein und beim Verlassen wieder aus, sofern sie sie selbst eingeschaltet hat.
 */
import './germany.css';
import { useMemo } from 'react';
import { CloudLightning, Flag, Flame, ListChecks, Megaphone, MoreHorizontal, Newspaper, Route, ShieldCheck, Tv } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { cx, Icon, MenuButton, Segmented, Tabs } from '@/ui';
import { setAutoLayersEnabled, useAutoLayers, useAutoLayersEnabled } from '@/modules/conflict/auto-layers';
import { HotspotList } from '@/modules/conflict/HotspotList';
import { openSourceManager } from '@/modules/conflict/parts';
import type { Hotspot } from '@/modules/hotspots/logic';
import { ProtestList } from '@/modules/protests/ProtestList';
import { LageTab } from './LageTab';
import { useGermanySummary } from './logic';
import { MediaTab } from './MediaTab';
import { NewsTab } from './NewsTab';
import { REGIONS, type Region, type RegionId } from './regions';
import { GERMANY_AUTO_LAYERS, setGermanyTab, setRegion, useGermanyUi, useRegion, type GermanyTab } from './state';
import { TopicGrid } from './TopicGrid';
import { TrafficTab } from './TrafficTab';

const overlaps = (a: [number, number, number, number], b: [number, number, number, number]) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const hotspotFilter = (r: Region) => (h: Hotspot) =>
  h.country === 'DE' && (r.id === 'de' ? true : h.kind === 'area' && !!h.bbox && overlaps(h.bbox, r.bbox));

export default function GermanySide() {
  const t = useT();
  useAutoLayers('germany', GERMANY_AUTO_LAYERS);
  const autoOn = useAutoLayersEnabled('germany');
  const summary = useGermanySummary();
  const region = useRegion();
  const tab = useGermanyUi((s) => s.tab);
  const filter = useMemo(() => hotspotFilter(region), [region]);

  const badge = summary.failed ? { tone: 'is-warn', text: t(`${summary.active} EBENEN · ${summary.failed} GESTÖRT`, `${summary.active} LAYERS · ${summary.failed} FAILING`) }
    : summary.active ? { tone: 'is-ok', text: t(`${summary.active} EBENEN AKTIV`, `${summary.active} LAYERS ACTIVE`) }
    : { tone: '', text: t('KEINE EBENE AKTIV', 'NO LAYER ACTIVE') };

  const tabs = [
    { id: 'lage', label: t('Lage', 'Situation'), icon: CloudLightning },
    { id: 'verkehr', label: t('Verkehr', 'Traffic'), icon: Route },
    { id: 'news', label: t('Nachrichten', 'News'), icon: Newspaper },
    { id: 'protests', label: t('Proteste', 'Protests'), icon: Megaphone },
    { id: 'hotspots', label: 'Hotspots', icon: Flame },
    { id: 'media', label: t('Medien', 'Media'), icon: Tv },
  ];

  let body;
  if (tab === 'lage') body = <LageTab region={region} />;
  else if (tab === 'verkehr') body = <TrafficTab region={region} summary={summary} />;
  else if (tab === 'news') body = <NewsTab region={region} />;
  else if (tab === 'protests') body = <ProtestList country="DE" bbox={region.id === 'de' ? null : region.bbox} areaLabel={t.bi(region)} />;
  else if (tab === 'hotspots') {
    body = <HotspotList filter={filter} emptyText={t(`Keine hervorgehobene Region in ${t.bi(region)} im gewählten Zeitraum.`, `No highlighted region in ${t.bi(region)} in the selected period.`)} />;
  } else body = <MediaTab region={region} />;

  return (
    <div className="de-side" data-de="side" data-region={region.id} data-tab={tab}>
      <header className="ui-panel-head cf-head">
        <Icon icon={Flag} />
        <h2>{t('Deutschland', 'Germany')}</h2>
        <span className={cx('cf-badge', badge.tone)} data-de="state"><i className="ui-dot" />{badge.text}</span>
        <span className="ui-spacer" />
        <MenuButton
          iconOnly icon={MoreHorizontal} label={t('Weitere Aktionen', 'More actions')} size="sm" variant="ghost"
          items={[
            { label: t('Grundebenen beim Öffnen einschalten', 'Switch base layers on when opening'), checked: autoOn, run: () => setAutoLayersEnabled('germany', !autoOn) },
            { label: t('Quellenmanager öffnen', 'Open source manager'), icon: ListChecks, run: openSourceManager },
          ]}
        />
      </header>
      <div className="de-regions">
        <Segmented<RegionId>
          size="sm" variant="chips" label={t('Gebiet', 'Area')} value={region.id} onChange={(id) => setRegion(id)}
          options={REGIONS.map((r) => ({ value: r.id, label: t.bi(r.short), title: t.bi(r) }))}
        />
        <span className="de-region-name">{t('Gebiet', 'Area')}: <b>{t.bi(region)}</b>{region.states.length ? ` · ${region.states.join(', ')}` : ''}</span>
      </div>
      <TopicGrid topics={summary.topics} />
      <Tabs variant="line" label={t('Inhalt der Seitenleiste', 'Side panel content')} value={tab} onChange={(id) => setGermanyTab(id as GermanyTab)} items={tabs} />
      <div className="cf-body">{body}</div>
      <footer className="cf-foot">
        <Icon icon={ShieldCheck} size="sm" />
        <span>
          {t('Amtliche Warnungen (DWD, NINA, PEGELONLINE, Autobahn GmbH) und Medienmeldungen stehen getrennt; Bahnmeldungen stammen aus Nachrichten.', 'Official warnings (DWD, NINA, PEGELONLINE, Autobahn GmbH) and media reports are kept apart; rail notices come from news.')}
          {autoOn && ` ${t(`${fmtNum(GERMANY_AUTO_LAYERS.length)} Grundebenen folgen der Ansicht.`, `${fmtNum(GERMANY_AUTO_LAYERS.length)} base layers follow the view.`)}`}
        </span>
      </footer>
    </div>
  );
}
