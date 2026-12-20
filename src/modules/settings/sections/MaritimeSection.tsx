/**
 * Maritime: Betriebsart (automatisch nach Abdeckung, native Symbole, VesselFinder-Einbettung), Region und Zustimmung der
 * Einbettung, Kategorien, Weiterrechnen, Abrufintervall und Speicherdauer. Geschrieben wird über die Schiffsradar-Logik,
 * die die Kartenebenen danach neu zeichnet.
 */
import { useT } from '@/core/i18n';
import { useCustom, useSetting } from '@/core/settings';
import { Checkbox, Segmented, Select } from '@/ui';
import { useSourceList } from '@/modules/datasources/logic';
import { HealthMark } from '@/modules/datasources/present';
import {
  CATEGORY_LABEL, configuredProvider, EMBED_REGIONS, setCategories, setEmbedConsent, setEmbedRegion, setInterpolate, setMode, type ModeChoice, type VesselCategory,
} from '@/modules/maritime/logic';
import { Group, NumberRow, ResetButton, Row } from '../parts';

const FOLLOW = '__follow';

export default function MaritimeSection() {
  const t = useT();
  const auto = useCustom<boolean>('maritime.modeAuto', true);
  const mode = useSetting('maritime.mode');
  const region = useSetting('maritime.embedRegion');
  const consent = useSetting('privacy.embedConsent');
  const categories = useSetting('maritime.categories') as VesselCategory[];
  const interpolate = useCustom<boolean>('maritime.interpolate', true);
  useSetting('maritime.provider');
  const { sources } = useSourceList();
  const digitraffic = sources.find((s) => s.id === 'digitraffic-ais');
  const configured = configuredProvider();
  const choice: ModeChoice = auto ? 'auto' : mode === 'embed' ? 'embed' : 'native';
  const all = (Object.keys(CATEGORY_LABEL) as VesselCategory[]).filter((c) => c !== 'military');
  const shown = new Set(categories.length ? categories : all);
  const toggle = (c: VesselCategory, on: boolean) => {
    const next = all.filter((x) => (x === c ? on : shown.has(x)));
    setCategories(next.length === all.length ? [] : next);
  };

  return (
    <>
      <Group title={t('Betriebsart', 'Operating mode')} note={t('Freie Live-Positionen gibt es nur für finnische Gewässer (Digitraffic). Vor Deutschland zeigt die App standardmäßig die eingebettete Karte von VesselFinder (Entscheidung des Nutzers).', 'Free live positions exist only for Finnish waters (Digitraffic). Off Germany the app shows the embedded VesselFinder map by default (user decision).')}>
        <Row label={t('Betriebsart', 'Mode')} hint={t('Automatisch folgt der Abdeckung des Kartenausschnitts.', 'Automatic follows the coverage of the map section.')}>
          <Segmented<ModeChoice> size="sm" label={t('Betriebsart', 'Mode')} value={choice} onChange={setMode} options={[{ value: 'auto', label: t('Automatisch', 'Automatic') }, { value: 'native', label: t('Native Symbole', 'Native symbols') }, { value: 'embed', label: t('VesselFinder-Karte', 'VesselFinder map') }]} />
        </Row>
        <Row label={t('Anbieter nativer Positionen', 'Provider of native positions')} hint={configured !== 'digitraffic' ? t(`Eingestellt ist „${configured}“; nutzbar ist derzeit nur Digitraffic, deshalb gilt Digitraffic.`, `“${configured}” is configured; only Digitraffic is usable at present, so Digitraffic applies.`) : t('AISHub, die VesselFinder-API und BarentsWatch sind nicht nutzbar (Gründe im Quellenmanager).', 'AISHub, the VesselFinder API and BarentsWatch are not usable (reasons in the source manager).')}>
          <span>Digitraffic (Fintraffic)</span>
          {digitraffic && <HealthMark health={digitraffic.health} />}
        </Row>
        <Row label={t('Region der Einbettung', 'Embed region')} k="maritime.embedRegion" reset={<ResetButton k="maritime.embedRegion" onReset={() => setEmbedRegion(null)} />}>
          <Select className="set-select" label={t('Region der Einbettung', 'Embed region')} value={region || FOLLOW} onChange={(v) => setEmbedRegion(v === FOLLOW ? null : v)} options={[{ value: FOLLOW, label: t('Dem Kartenausschnitt folgen', 'Follow the map section') }, ...EMBED_REGIONS.map((r) => ({ value: r.id, label: t.bi(r) }))]} />
        </Row>
        <Row label={t('VesselFinder laden', 'Load VesselFinder')} hint={t('Die eingebettete Karte läuft abgeschottet ohne Zugriff auf die App. Beim Laden gehen IP-Adresse und Browserdaten an VesselFinder.', 'The embedded map runs isolated without access to the app. Loading it sends IP address and browser data to VesselFinder.')}>
          <Checkbox label={t('Zustimmung erteilt', 'Consent given')} checked={consent.vesselfinder === true} onChange={setEmbedConsent} />
        </Row>
      </Group>

      <Group title={t('Native Symbole', 'Native symbols')}>
        <NumberRow k="maritime.refreshSec" label={t('Abrufintervall der Positionen', 'Position fetch interval')} min={30} max={3600} step={10} unit="s" hint={t('Nie unter 30 s (Vorgabe der Quelle).', 'Never below 30 s (source limit).')} />
        <Row label={t('Positionen zwischen Abrufen weiterrechnen', 'Extrapolate positions between requests')} hint={t('Geschätzte Positionen sind gekennzeichnet.', 'Estimated positions are marked.')}>
          <Checkbox label={t('Weiterrechnen', 'Extrapolate')} checked={interpolate} onChange={setInterpolate} />
        </Row>
        <Row label={t('Gezeigte Kategorien', 'Shown categories')} k="maritime.categories" stacked reset={<ResetButton k="maritime.categories" text={t('alle', 'all')} onReset={() => setCategories([])} />} hint={t('Als militärisch markierte Schiffe filtert die App immer heraus.', 'Ships marked as military are always filtered out.')}>
          <div className="set-checks">{all.map((c) => <Checkbox key={c} label={t.bi(CATEGORY_LABEL[c])} checked={shown.has(c)} onChange={(on) => toggle(c, on)} />)}</div>
        </Row>
        <NumberRow k="maritime.retentionHours" label={t('Schiffsverläufe speichern', 'Store vessel tracks')} min={0} max={720} unit="h" hint={t('0 = nichts aufheben. Ältere Positionen löscht der Aufbewahrungsdienst alle 6 Stunden.', '0 = keep nothing. The retention service deletes older positions every 6 hours.')} />
      </Group>
    </>
  );
}
