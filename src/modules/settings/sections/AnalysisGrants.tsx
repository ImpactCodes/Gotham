/**
 * Quellen mit eigener Erlaubnis für die Objekterkennung (`cv.analysisGrants`). Die Lizenz dieser Quellen erlaubt Bildanalyse nicht
 * allgemein; der Nutzer hat laut eigener Angabe eine Erlaubnis des Anbieters eingeholt. Je Quelle ein Schalter (widerrufen, ohne
 * die Quelle aus der Liste zu nehmen), Entfernen, Hinzufügen weiterer Kameraquellen aus dem Quellenregister (nur solche ohne
 * Lizenz-Erlaubnis) und Zurücksetzen auf den Stand vom 19.12.2026.
 *
 * Gespeichert: `cv.analysisGrants` (wirksam), dazu frei `cv.analysisGrantList` (angezeigte Quellen, auch ausgeschaltete; null =
 * Standardliste) und `cv.analysisGrantDates` (Tag der Eintragung für nachträglich hinzugefügte Quellen).
 */
import { useMemo } from 'react';
import { Handshake, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { fmtDate } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { DEFAULTS, setCustom, setSetting, useCustom, useSetting } from '@/core/settings';
import type { SourceDef } from '@/core/types';
import { Button, confirmDialog, cx, Icon, IconButton, Select, Switch, type Option } from '@/ui';
import { useCatalog, type Camera } from '@/modules/webcams/logic';

const LIST_KEY = 'cv.analysisGrantList';
const DATES_KEY = 'cv.analysisGrantDates';
const NO_LIST: string[] | null = null;
const NO_DATES: Record<string, number> = {};
/** Laut Nutzer am 19.12.2026 eingeholt: Windy, foto-webcam.eu, YouTube, SkylineWebcams (Entscheidungen in PROJECT_STATUS.md) */
const DEFAULT_GRANTED_AT = Date.UTC(2026, 11, 19, 12);
const DEFAULT_GRANTS: readonly string[] = DEFAULTS['cv.analysisGrants'];

const unique = (ids: readonly string[]) => [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0))];
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Je Quelle: geladene Kameras, davon mit Lizenz-Erlaubnis, davon nur extern (kein Bild in der App) */
interface SourceStats { cameras: number; licensed: number; external: number }

function useSourceStats(): ReadonlyMap<string, SourceStats> {
  const groups = useCatalog((s) => s.groups);
  return useMemo(() => {
    const out = new Map<string, SourceStats>();
    for (const list of Object.values(groups) as Camera[][]) {
      for (const c of list) {
        const s = out.get(c.sourceId) ?? { cameras: 0, licensed: 0, external: 0 };
        s.cameras++;
        if (c.analysisAllowed) s.licensed++;
        if (c.kind === 'external' || c.embed === 'none') s.external++;
        out.set(c.sourceId, s);
      }
    }
    return out;
  }, [groups]);
}

/** Lizenz erlaubt die Analyse für alle geladenen Kameras der Quelle */
const licensedAll = (s?: SourceStats) => !!s && s.cameras > 0 && s.licensed === s.cameras;
/** Alle geladenen Kameras der Quelle gibt es nur beim Betreiber, also kein Bild für die Analyse */
const externalAll = (s?: SourceStats) => !!s && s.cameras > 0 && s.external === s.cameras;

export function AnalysisGrants() {
  const t = useT();
  const grants = useSetting('cv.analysisGrants');
  const list = useCustom<string[] | null>(LIST_KEY, NO_LIST);
  const dates = useCustom<Record<string, number>>(DATES_KEY, NO_DATES);
  const stats = useSourceStats();
  const granted = useMemo(() => new Set(unique(Array.isArray(grants) ? grants : [])), [grants]);
  const rows = useMemo(() => unique([...(list ?? DEFAULT_GRANTS), ...granted]), [list, granted]);

  const candidates = useMemo((): Option[] => [...registry.sources.values()]
    .filter((d) => d.category === 'webcam' && d.access !== 'unavailable' && !rows.includes(d.id) && !licensedAll(stats.get(d.id)) && !externalAll(stats.get(d.id)))
    .sort((a, b) => a.name.localeCompare(b.name, t.locale))
    .map((d) => ({ value: d.id, label: d.name, description: t(`Lizenz: ${d.license}`, `Licence: ${d.license}`) })), [rows, stats, t]);

  const changed = !same(unique(grants), DEFAULT_GRANTS) || list !== null || Object.keys(dates).length > 0;
  const setGrant = (id: string, on: boolean) => {
    const next = on ? unique([...grants, id]) : grants.filter((g) => g !== id);
    setSetting('cv.analysisGrants', next);
  };
  const add = async (id: string) => {
    const def = registry.sources.get(id);
    const name = def?.name ?? id;
    const today = Date.now();
    const ok = await confirmDialog({
      title: t(`Eigene Erlaubnis für ${name} eintragen?`, `Record own permission for ${name}?`),
      text: t(
        `Die Lizenz dieser Quelle erlaubt Bildanalyse nicht allgemein (${def?.license ?? 'keine Angabe'}). Trage sie nur ein, wenn dir der Anbieter die Objekterkennung erlaubt hat. Vermerkt wird: laut dir eingeholt, eingetragen am ${fmtDate(today)}. Widerrufen geht jederzeit hier.`,
        `This source's licence does not generally allow image analysis (${def?.license ?? 'not stated'}). Only add it if the provider has allowed object detection. Recorded: obtained according to you, entered on ${fmtDate(today)}. You can revoke it here at any time.`),
      confirm: t('Erlaubnis liegt vor, eintragen', 'Permission given, record it'),
    });
    if (!ok) return;
    setCustom(LIST_KEY, unique([...rows, id]));
    setCustom(DATES_KEY, { ...dates, [id]: today });
    setSetting('cv.analysisGrants', unique([...grants, id]));
  };
  const remove = async (id: string) => {
    const name = registry.sources.get(id)?.name ?? id;
    if (granted.has(id)) {
      const ok = await confirmDialog({
        title: t(`${name} aus der Liste entfernen?`, `Remove ${name} from the list?`),
        text: t('Die eigene Erlaubnis gilt dann nicht mehr; die Objekterkennung läuft für diese Quelle nur noch, wenn ihre Lizenz es erlaubt.', 'The own permission then no longer applies; object detection runs for this source only if its licence allows it.'),
        confirm: t('Entfernen', 'Remove'), danger: true,
      });
      if (!ok) return;
    }
    const { [id]: _gone, ...rest } = dates;
    setCustom(LIST_KEY, rows.filter((r) => r !== id));
    setCustom(DATES_KEY, Object.keys(rest).length ? rest : null);
    setSetting('cv.analysisGrants', grants.filter((g) => g !== id));
  };
  const reset = async () => {
    const names = DEFAULT_GRANTS.map((id) => registry.sources.get(id)?.name ?? id).join(', ');
    const ok = await confirmDialog({
      title: t('Liste zurücksetzen?', 'Reset the list?'),
      text: t(`Die eigene Erlaubnis gilt dann wieder genau für: ${names} (laut dir eingeholt am ${fmtDate(DEFAULT_GRANTED_AT)}). Hinzugefügte Quellen werden entfernt.`, `The own permission then applies again exactly to: ${names} (obtained according to you on ${fmtDate(DEFAULT_GRANTED_AT)}). Added sources are removed.`),
      confirm: t('Zurücksetzen', 'Reset'),
    });
    if (!ok) return;
    setSetting('cv.analysisGrants', [...DEFAULT_GRANTS]);
    setCustom(LIST_KEY, null);
    setCustom(DATES_KEY, null);
  };

  return (
    <div className="set-grants" data-set="analysis-grants">
      {rows.length === 0 ? (
        <p className="set-grants-empty">{t('Keine Quelle mit eigener Erlaubnis. Analysiert werden nur Quellen, deren Lizenz es erlaubt.', 'No source with own permission. Only sources whose licence allows it are analysed.')}</p>
      ) : (
        <ul className="set-grants-list" aria-label={t('Quellen mit eigener Erlaubnis', 'Sources with own permission')}>
          {rows.map((id) => (
            <GrantRow
              key={id} id={id} def={registry.sources.get(id)} on={granted.has(id)} stats={stats.get(id)}
              at={dates[id] ?? (DEFAULT_GRANTS.includes(id) ? DEFAULT_GRANTED_AT : undefined)} onToggle={(on) => setGrant(id, on)} onRemove={() => void remove(id)}
            />
          ))}
        </ul>
      )}
      <div className="set-grants-foot">
        <Icon icon={Plus} size="sm" />
        <Select
          className="set-select" label={t('Kameraquelle hinzufügen', 'Add camera source')} value={null} options={candidates} disabled={!candidates.length}
          placeholder={candidates.length ? t('Kameraquelle hinzufügen …', 'Add camera source …') : t('Keine weitere Kameraquelle ohne Lizenz-Erlaubnis', 'No further camera source without licence permission')}
          onChange={(id) => void add(id)}
        />
        <span className="ui-spacer" />
        {changed && <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => void reset()}>{t('Zurücksetzen', 'Reset')}</Button>}
      </div>
    </div>
  );
}

function GrantRow({ id, def, on, stats, at, onToggle, onRemove }: {
  id: string; def?: SourceDef; on: boolean; stats?: SourceStats; at?: number; onToggle: (on: boolean) => void; onRemove: () => void;
}) {
  const t = useT();
  const name = def?.name ?? id;
  const when = at !== undefined ? fmtDate(at) : null;
  const added = at !== undefined && at !== DEFAULT_GRANTED_AT;
  return (
    <li className={cx('set-grant', !on && 'is-off')} data-grant={id}>
      <Switch hideLabel label={t(`Eigene Erlaubnis für ${name}`, `Own permission for ${name}`)} checked={on} onChange={onToggle} />
      <div className="set-grant-main">
        <span className="set-grant-name">
          <Icon icon={Handshake} size="sm" />
          <b>{name}</b>
          {def && def.publisher !== name && <span className="set-grant-pub">{def.publisher}</span>}
          {!on && <span className="set-grant-state">{t('widerrufen', 'revoked')}</span>}
        </span>
        <span className="set-grant-text">
          {t('Analyse nur mit Erlaubnis des Anbieters; ', 'Analysis only with the provider’s permission; ')}
          {when
            ? added ? t(`laut dir eingeholt, eingetragen am ${when}`, `obtained according to you, recorded on ${when}`) : t(`laut dir eingeholt am ${when}`, `obtained according to you on ${when}`)
            : t('laut dir eingeholt', 'obtained according to you')}
        </span>
        <span className="set-grant-meta">
          {def ? t(`Lizenz: ${def.license}`, `Licence: ${def.license}`) : t('Nicht im Quellenregister; die Erlaubnis greift, sobald die Quelle Kameras liefert.', 'Not in the source registry; the permission applies once the source delivers cameras.')}
          {stats && stats.cameras > 0 && <> · {t(`${stats.cameras} Kameras geladen`, `${stats.cameras} cameras loaded`)}</>}
          {licensedAll(stats) && <> · {t('Die Lizenz erlaubt die Analyse bereits; die eigene Erlaubnis wird nicht gebraucht.', 'The licence already allows analysis; the own permission is not needed.')}</>}
        </span>
      </div>
      <IconButton size="sm" icon={Trash2} label={t(`${name} aus der Liste entfernen`, `Remove ${name} from the list`)} onClick={onRemove} />
    </li>
  );
}
