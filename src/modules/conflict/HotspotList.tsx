/**
 * Hotspots (Anforderung 25) aus der Logik des Hotspot-Pakets: Medienaufmerksamkeit und Gefahrenlage stehen getrennt
 * nebeneinander, jede mit eigenem Wert und eigener Grundlage. Auf Wunsch die Faktoren der Aufmerksamkeit mit Rohwert,
 * Gewicht und Beitrag, die amtlichen Warnungen und die beitragenden Meldungen. Ohne belastbare Baseline steht das dabei.
 */
import { useMemo, useState } from 'react';
import { Bot, ChevronDown, ChevronRight, Crosshair, ExternalLink, Flame, Info, RefreshCw } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtAgo, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { Button, cx, EmptyState, ErrorState, Icon, IconButton, LoadingState, Segmented, Tooltip, useNow } from '@/ui';
import { ATTENTION_LABEL, HAZARD_LABEL, type Hotspot, type HotspotResult } from '@/modules/hotspots/logic';
import { LayerChip, SourceStates } from './parts';
import { askHotspot, showHotspotOnMap, useHotspots, type HotspotRangeId } from './state';

type T = ReturnType<typeof useT>;
type Sort = 'attention' | 'hazard';

function Score({ kind, score, level, note }: { kind: 'attention' | 'hazard'; score: number; level: string; note: string }) {
  const t = useT();
  const high = kind === 'hazard' && (level === 'severe' || level === 'extreme');
  const label = kind === 'attention' ? t('Medienaufmerksamkeit', 'Media attention') : t('Gefahrenlage (amtlich)', 'Hazard (official)');
  return (
    <div className={cx('cf-score', `is-${kind}`, kind === 'hazard' && level === 'none' && 'is-none', high && 'is-high')} role="group" aria-label={`${label}: ${Math.round(score)} von 100, ${note}`}>
      <span className="cf-score-label">{label}</span>
      <span className="cf-score-val">{Math.round(score)}<small>/100 · {note}</small></span>
      <span className="cf-score-track" aria-hidden><i style={{ width: `${Math.max(0, Math.min(100, score))}%` }} /></span>
    </div>
  );
}

function unusualText(h: Hotspot, t: T): string {
  return h.attention.unusual == null ? t('Veränderung nicht bewertet (Baseline nicht belastbar)', 'Change not assessed (baseline not reliable)')
    : h.attention.unusual ? t('ungewöhnlich hoch gegenüber dem üblichen Aufkommen', 'unusually high compared with the usual volume')
    : t('im üblichen Rahmen', 'within the usual range');
}

function Card({ h, result }: { h: Hotspot; result: HotspotResult | null }) {
  const t = useT();
  const now = useNow(60_000);
  const [open, setOpen] = useState(false);
  return (
    <li className="cf-hs-card" data-hotspot={h.id}>
      <div className="cf-hs-top">
        <h4 title={h.label}>{h.label}</h4>
        <small>{h.kind === 'country' ? t('Land', 'Country') : t('Gebiet 0,5°', 'Area 0.5°')}</small>
      </div>
      <div className="cf-hs-scores">
        <Score kind="attention" score={h.attention.score} level={h.attention.level} note={t.bi(ATTENTION_LABEL[h.attention.level])} />
        <Score kind="hazard" score={h.hazard.score} level={h.hazard.level} note={h.hazard.items.length ? `${t.bi(HAZARD_LABEL[h.hazard.level])} · ${fmtNum(h.hazard.items.length)}` : t.bi(HAZARD_LABEL[h.hazard.level])} />
      </div>
      <span className="cf-score-note">
        {unusualText(h, t)} · {fmtNum(h.counts.articles)} {t('Meldungen', 'reports')} · {fmtNum(h.counts.independentSources)} {t('unabhängige Quellen', 'independent sources')} · {fmtNum(h.counts.preciseStories)} {t('mit Ort', 'with place')}
      </span>
      <div className="cf-hs-actions">
        <Button size="sm" variant="ghost" icon={open ? ChevronDown : ChevronRight} onClick={() => setOpen(!open)} aria-expanded={open}>{t('Faktoren und Meldungen', 'Factors and reports')}</Button>
        <Button size="sm" icon={Crosshair} onClick={() => showHotspotOnMap(h)}>{t('Karte', 'Map')}</Button>
        <Button size="sm" variant="ai" icon={Bot} onClick={() => askHotspot(h, result)} tooltip={t('GOTHAM AI erklärt die Hervorhebung; gesendet wird erst nach Bestätigung', 'GOTHAM AI explains the highlight; nothing is sent before you confirm')}>{t('Erklären', 'Explain')}</Button>
      </div>
      {open && (
        <>
          <table className="cf-factors">
            <caption className="ui-sr">{t('Faktoren der Medienaufmerksamkeit', 'Factors of media attention')}</caption>
            <thead><tr><th>{t('Faktor', 'Factor')}</th><th>{t('Gewicht', 'Weight')}</th><th>{t('Beitrag', 'Points')}</th><th>{t('Grundlage', 'Basis')}</th></tr></thead>
            <tbody>
              {h.attention.factors.map((f) => (
                <tr key={f.id} className={cx(f.value == null && 'is-null')}>
                  <td>{t.bi(f.label)}</td>
                  <td className="is-num">{fmtNum(f.weight * 100)} %</td>
                  <td className="is-num">{f.value == null ? '–' : fmtNum(f.contribution, 1)}</td>
                  <td className="is-note">{f.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {h.hazard.items.length > 0 && (
            <>
              <h5 className="cf-sub">{t('Amtliche Warnungen und Forschungssignale', 'Official warnings and research signals')}</h5>
              <ul className="cf-stories">
                {h.hazard.items.slice(0, 6).map((w) => (
                  <li key={w.id}>
                    {w.url ? <button type="button" className="ui-link" onClick={() => void openExternal(w.url!)}>{w.title}<Icon icon={ExternalLink} size="sm" /></button> : <span>{w.title}</span>}
                    <small>{w.source} · {w.basis === 'official' ? t('amtlich', 'official') : t('Forschungsdaten, zeitversetzt', 'research data, delayed')}{w.at ? ` · ${fmtDateTime(w.at)}` : ''}</small>
                  </li>
                ))}
                {h.hazard.items.length > 6 && <li><small>{t(`und ${fmtNum(h.hazard.items.length - 6)} weitere`, `and ${fmtNum(h.hazard.items.length - 6)} more`)}</small></li>}
              </ul>
            </>
          )}
          {h.stories.length > 0 && (
            <>
              <h5 className="cf-sub">{t('Beitragende Meldungen', 'Contributing reports')}</h5>
              <ul className="cf-stories">
                {h.stories.slice(0, 6).map((s) => (
                  <li key={s.clusterId}>
                    <button type="button" className="ui-link" onClick={() => void openExternal(s.url)}>{s.title}<Icon icon={ExternalLink} size="sm" /></button>
                    <small>{s.publisher}{s.publishedAt ? ` · ${fmtAgo(s.publishedAt, Math.max(now, s.publishedAt))}` : ''} · {s.independent} {t('unabh.', 'indep.')} · {s.precision === 'city' ? (s.place ?? t('Ort', 'place')) : t('nur Land', 'country only')}</small>
                  </li>
                ))}
              </ul>
            </>
          )}
          {h.explanation.length > 0 && (
            <>
              <h5 className="cf-sub">{t('Begründung', 'Reasoning')}</h5>
              <ul className="cf-hs-why">{h.explanation.map((line, i) => <li key={i}>{line}</li>)}</ul>
            </>
          )}
        </>
      )}
    </li>
  );
}

export function HotspotList({ filter, emptyText, limit = 30 }: { filter?: (h: Hotspot) => boolean; emptyText?: string; limit?: number }) {
  const t = useT();
  const now = useNow(60_000);
  const { result, loading, error, range, at, signalSources, reload } = useHotspots();
  const [sort, setSort] = useState<Sort>('attention');
  const list = useMemo(() => {
    const all = (result?.hotspots ?? []).filter((h) => !filter || filter(h));
    return [...all].sort((a, b) => (sort === 'attention' ? b.attention.score - a.attention.score : b.hazard.score - a.hazard.score)).slice(0, limit);
  }, [result, filter, sort, limit]);
  const failedSignals = signalSources.filter((s) => s.state !== 'ok' && s.state !== 'empty');

  return (
    <div className="cf-hs" data-cf="hotspots">
      <div className="cf-hs-tools">
        <Segmented<HotspotRangeId>
          size="sm" label={t('Zeitraum', 'Period')} value={range} onChange={(r) => reload(r)}
          options={[{ value: '24h', label: '24 H' }, { value: '48h', label: '48 H' }, { value: '7d', label: t('7 T', '7 D') }]}
        />
        <Segmented<Sort>
          size="sm" label={t('Sortierung', 'Sort order')} value={sort} onChange={setSort}
          options={[{ value: 'attention', label: t('Aufmerksamkeit', 'Attention') }, { value: 'hazard', label: t('Gefahrenlage', 'Hazard') }]}
        />
        <IconButton size="sm" icon={RefreshCw} loading={loading} label={t('Neu berechnen', 'Recompute')} onClick={() => reload()} />
        <LayerChip id="intel-hotspots" label={t('Hotspot-Ebene', 'Hotspot layer')} />
      </div>
      <Tooltip content={t('Medienaufmerksamkeit misst Berichterstattung in den gespeicherten Feeds, nicht die tatsächliche Lage. Die Gefahrenlage stammt nur aus amtlichen Warnungen (DWD, NINA, GDACS, USGS) und UCDP-Forschungsdaten (zeitversetzt).', 'Media attention measures coverage in the stored feeds, not the actual situation. Hazard comes only from official warnings (DWD, NINA, GDACS, USGS) and UCDP research data (delayed).')}>
        <div className="cf-banner is-info" tabIndex={0}>
          <Icon icon={Info} size="sm" />
          <span>
            {t('Aufmerksamkeit ≠ Gefahrenlage: Berichte zählen nur für die Aufmerksamkeit, amtliche Warnungen nur für die Gefahrenlage.', 'Attention ≠ hazard: reports count only for attention, official warnings only for hazard.')}
            {at && ` ${t('Berechnet', 'Computed')} ${fmtAgo(at, Math.max(now, at))}.`}
          </span>
        </div>
      </Tooltip>
      {result && result.baseline.status !== 'ok' && (
        <div className="cf-banner"><Icon icon={Flame} size="sm" /><span>{result.baseline.note}</span></div>
      )}
      {failedSignals.length > 0 && (
        <div className="cf-hs-tools"><span className="cf-label">{t('Länder-Signale', 'Country signals')}</span><SourceStates compact sources={failedSignals} /></div>
      )}
      <div className="cf-hs-list">
        {error ? <ErrorState detail={error} onRetry={() => reload()} />
          : !result && loading ? <LoadingState title={t('Hotspots werden berechnet', 'Computing hotspots')} detail={t('aus gespeicherten Meldungen und amtlichen Warnungen', 'from stored reports and official warnings')} />
          : !list.length ? <EmptyState title={t('Keine Hotspots', 'No hotspots')} detail={emptyText ?? t('Im gewählten Zeitraum hebt sich keine Region hervor.', 'No region stands out in the selected period.')} />
          : <ol>{list.map((h) => <Card key={h.id} h={h} result={result} />)}</ol>}
      </div>
    </div>
  );
}
