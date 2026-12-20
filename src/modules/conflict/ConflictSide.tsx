/**
 * Seitenleiste der Ansicht CONFLICT MONITOR: Stand der Liste, Kartenebenen, Reiter für Konfliktliste, Akte, Hotspots,
 * Proteste und Quellen. Die Ansicht schaltet Konfliktzonen und Konfliktregionen beim Öffnen ein und beim Verlassen
 * wieder aus, sofern sie sie selbst eingeschaltet hat.
 */
import './conflict.css';
import { useState } from 'react';
import { FileText, Flame, ListChecks, Megaphone, MoreHorizontal, RefreshCw, ShieldCheck, Swords } from 'lucide-react';
import { fmtAgo, fmtDate, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { failLabel, useSources } from '@/core/source';
import { BlockedState, cx, EmptyState, ErrorState, Icon, IconButton, LoadingState, MenuButton, Tabs, Tooltip, useNow } from '@/ui';
import { ProtestList } from '@/modules/protests/ProtestList';
import { setAutoLayersEnabled, useAutoLayers, useAutoLayersEnabled } from './auto-layers';
import { ConflictFileView } from './ConflictFile';
import { ConflictList } from './ConflictList';
import { HotspotList } from './HotspotList';
import { KindMark, LayerBlock, openSourceManager, SourceStates } from './parts';
import { setConflictTab, useConflicts, useConflictUi, type ConflictTab } from './state';

/** Ebenen, die die Ansicht beim Öffnen einschaltet: nur zusammengefasste Darstellungen */
export const CONFLICT_AUTO_LAYERS = ['conflict-zones', 'conflict-regions'] as const;
const MAP_LAYERS = ['conflict-zones', 'conflict-regions', 'travel-advisories', 'airspace-restrictions', 'humanitarian-crises', 'displacement', 'sanctions', 'peacekeeping', 'intel-hotspots'];
const layerLabels = (t: ReturnType<typeof useT>): Record<string, string> => ({
  'conflict-zones': t('Konfliktzonen', 'Conflict zones'), 'conflict-regions': t('Regionen (UCDP)', 'Regions (UCDP)'), 'travel-advisories': t('Reisewarnungen', 'Travel advisories'),
  'airspace-restrictions': t('Luftraum', 'Airspace'), 'humanitarian-crises': t('Humanitär', 'Humanitarian'), displacement: t('Flucht', 'Displacement'),
  sanctions: t('Sanktionen', 'Sanctions'), peacekeeping: t('UN-Missionen', 'UN missions'), 'intel-hotspots': 'Hotspots',
});
/** Quellen des Konfliktmonitors mit Zugangsart (Reiter „Quellen“) */
const MONITOR_SOURCES = ['conflict-wikidata', 'ucdp', 'ucdp-api', 'acled', 'reliefweb', 'conflict-wikipedia', 'unhcr', 'hdx', 'gdelt-doc', 'gdelt-events', 'us-travel', 'easa-czib', 'eu-sanctionsmap', 'berlin-versammlungen'];

function SourceAccess() {
  const t = useT();
  const byId = useSources((s) => s.byId);
  return (
    <ul className="cf-facts" data-cf="access">
      {MONITOR_SOURCES.map((id) => {
        const def = registry.sources.get(id);
        if (!def) return null;
        const st = byId[id];
        const missing = st?.missingSecrets.length ? st.missingSecrets : [];
        const state = def.access === 'unavailable' ? t('nicht nutzbar', 'not usable')
          : missing.length ? t(`nur mit Zugang · Schlüssel fehlt (${missing.join(', ')})`, `access required · key missing (${missing.join(', ')})`)
          : st && !st.enabled ? t('abgeschaltet', 'switched off')
          : st?.lastErrAt && (!st.lastOkAt || st.lastErrAt > st.lastOkAt) ? `${t('zuletzt fehlgeschlagen', 'last request failed')} ${fmtAgo(st.lastErrAt)}: ${st.lastError ?? (st.lastKind ? failLabel(st.lastKind) : t('ohne Angabe', 'no detail'))}`
          : st?.lastOkAt ? t(`aktiv · zuletzt erfolgreich ${fmtAgo(st.lastOkAt)}`, `active · last success ${fmtAgo(st.lastOkAt)}`)
          : t('aktiv · noch nicht abgerufen', 'active · not fetched yet');
        const blocked = def.access === 'unavailable' || missing.length > 0 || (st && !st.enabled);
        return (
          <li key={id} className={cx('cf-fact', blocked ? 'is-research' : 'is-official')} data-source={id}>
            <span className="cf-fact-main"><b>{def.name}</b> <span className="ui-dim">· {def.publisher}</span></span>
            <span className="cf-meta">
              <span>{def.access === 'free' ? t('frei', 'free') : def.access === 'key' ? t('mit Schlüssel', 'with key') : def.access === 'paid' ? t('kostenpflichtig', 'paid') : t('nicht verfügbar', 'unavailable')}</span>
              <span className={blocked ? 'cf-src is-research' : 'cf-src'}>{state}</span>
              {def.license && <span className="ui-faint">{def.license}</span>}
            </span>
            {def.accessNote && <span className="cf-meta-note">{t.bi(def.accessNote)}</span>}
          </li>
        );
      })}
    </ul>
  );
}

export default function ConflictSide() {
  const t = useT();
  const now = useNow(60_000);
  useAutoLayers('conflict', CONFLICT_AUTO_LAYERS);
  const autoOn = useAutoLayersEnabled('conflict');
  const { list, loading, error, reload } = useConflicts();
  const tab = useConflictUi((s) => s.tab);
  const selected = useConflictUi((s) => s.selected);
  const [protestCount, setProtestCount] = useState<number | undefined>(undefined);

  const conflicts = list?.conflicts ?? [];
  const failed = list?.sources.filter((s) => s.state === 'error' || s.state === 'blocked') ?? [];
  const wd = list?.sources.find((s) => s.sourceId === 'conflict-wikidata');
  const fetchedAt = Math.max(0, ...(list?.sources.map((s) => s.fetchedAt ?? 0) ?? [0])) || null;
  const badge = loading && !list ? { tone: '', text: t('LÄDT', 'LOADING') }
    : error && !list ? { tone: 'is-critical', text: t('FEHLER', 'ERROR') }
    : list && !conflicts.length && failed.length ? { tone: 'is-critical', text: t('ABRUF FEHLGESCHLAGEN', 'REQUEST FAILED') }
    : failed.length ? { tone: 'is-warn', text: t('TEILWEISE', 'PARTIAL') }
    : { tone: 'is-ok', text: t(`${fmtNum(conflicts.length)} KONFLIKTE`, `${fmtNum(conflicts.length)} CONFLICTS`) };

  const tabs = [
    { id: 'list', label: t('Konflikte', 'Conflicts'), icon: Swords, count: list ? conflicts.length : undefined },
    { id: 'file', label: t('Akte', 'File'), icon: FileText },
    { id: 'hotspots', label: t('Hotspots', 'Hotspots'), icon: Flame },
    { id: 'protests', label: t('Proteste', 'Protests'), icon: Megaphone, count: protestCount },
    { id: 'sources', label: t('Quellen', 'Sources'), icon: ListChecks },
  ];

  let body;
  if (tab === 'list') {
    if (error && !list) body = <div className="cf-fill"><ErrorState detail={error} onRetry={reload} /></div>;
    else if (!list) body = <div className="cf-fill"><LoadingState title={t('Konfliktliste wird geladen', 'Loading the conflict list')} detail={t('Wikidata (laufende Konflikte) und UCDP Candidate (Forschungsdaten)', 'Wikidata (ongoing conflicts) and UCDP Candidate (research data)')} /></div>;
    else if (!conflicts.length && failed.length) body = <div className="cf-fill"><ErrorState detail={failed.map((s) => `${s.sourceId}: ${s.message ?? ''}`).join(' · ')} onRetry={reload} /></div>;
    else if (!conflicts.length) body = <div className="cf-fill"><EmptyState icon={Swords} title={t('Keine Konflikte', 'No conflicts')} detail={t('Wikidata und UCDP melden derzeit keine Einträge.', 'Wikidata and UCDP currently report no entries.')} /></div>;
    else body = <ConflictList conflicts={conflicts} />;
  } else if (tab === 'file') {
    body = selected
      ? <div className="cf-scroll"><ConflictFileView key={selected} id={selected} variant="side" /></div>
      : <div className="cf-fill"><EmptyState icon={FileText} title={t('Keine Akte geöffnet', 'No file open')} detail={t('Einen Konflikt in der Liste oder auf der Karte wählen.', 'Choose a conflict in the list or on the map.')} /></div>;
  } else if (tab === 'hotspots') body = <HotspotList />;
  else if (tab === 'protests') body = <ProtestList onCount={setProtestCount} />;
  else {
    body = (
      <div className="cf-scroll">
        <div className="cf-sec" style={{ paddingTop: 'var(--sp-4)' }}>
          {list && <SourceStates sources={list.sources} />}
          <p className="cf-block-note">{t('ACLED, ReliefWeb und die UCDP-API brauchen einen eigenen Zugang. Ohne ihn fehlen kuratierte Protestdaten (ACLED), humanitäre Lageberichte (ReliefWeb) und ältere UCDP-Ereignisse; die Oberfläche zeigt dann „nur mit Zugang“ statt leerer Felder.', 'ACLED, ReliefWeb and the UCDP API need your own access. Without it, curated protest data (ACLED), humanitarian situation reports (ReliefWeb) and older UCDP events are missing; the interface then shows “access required” instead of empty fields.')}</p>
          {(!registry.sources.size) ? <BlockedState compact title={t('Quellen nicht geladen', 'Sources not loaded')} /> : <SourceAccess />}
        </div>
      </div>
    );
  }

  return (
    <div className="cf-side" data-cf="side" data-tab={tab}>
      <header className="ui-panel-head cf-head">
        <Icon icon={Swords} />
        <h2>{t('Konfliktmonitor', 'Conflict monitor')}</h2>
        <span className={cx('cf-badge', badge.tone)} data-cf="state"><i className="ui-dot" />{badge.text}</span>
        <span className="ui-spacer" />
        <IconButton size="sm" icon={RefreshCw} loading={loading} label={t('Liste neu laden', 'Reload the list')} onClick={reload} />
        <MenuButton
          iconOnly icon={MoreHorizontal} label={t('Weitere Aktionen', 'More actions')} size="sm" variant="ghost"
          items={[
            { label: t('Ebenen beim Öffnen einschalten', 'Switch layers on when opening'), checked: autoOn, run: () => setAutoLayersEnabled('conflict', !autoOn) },
            { label: t('Quellenmanager öffnen', 'Open source manager'), icon: ListChecks, run: openSourceManager },
          ]}
        />
      </header>
      <div className="cf-status" data-cf="status">
        <span><i>{t('Liste', 'List')}</i><b>{list ? fmtNum(conflicts.length) : '–'}</b> <em>{t('Wikidata', 'Wikidata')} {wd ? fmtNum(wd.count) : '–'} · UCDP {list ? fmtNum(conflicts.filter((c) => c.origin === 'ucdp').length) : '–'}</em></span>
        {list?.ucdp && (
          <Tooltip content={t('Forschungsdatensatz: monatlich, etwa 1–2 Monate nach Monatsende veröffentlicht; nur Ereignisse mit Todesopfern.', 'Research dataset: monthly, published about 1–2 months after the month ends; only events with fatalities.')}>
            <span tabIndex={0} className="is-research"><i>UCDP</i>{list.ucdp.versions.join(', ') || '–'} <em className="is-research">{t('bis', 'to')} {list.ucdp.coversTo ? fmtDate(list.ucdp.coversTo) : '–'}{list.ucdp.guessed ? t(' (Dateiname erschlossen)', ' (file name inferred)') : ''}</em></span>
          </Tooltip>
        )}
        <span><i>{t('Abruf', 'Fetched')}</i>{fetchedAt ? fmtAgo(fetchedAt, Math.max(now, fetchedAt)) : '–'}</span>
        <span><KindMark kind="reference" short /> <KindMark kind="research" short /></span>
      </div>
      {failed.length > 0 && <div className="cf-banner is-critical"><span>{t('Teilweise ausgefallen:', 'Partly failed:')}</span><SourceStates compact sources={failed} /></div>}
      <LayerBlock
        scope="conflict" ids={MAP_LAYERS} labels={layerLabels(t)}
        hint={autoOn ? t('Zonen und Regionen folgen der Ansicht', 'zones and regions follow the view') : undefined}
      />
      <Tabs variant="line" label={t('Inhalt der Seitenleiste', 'Side panel content')} value={tab} onChange={(id) => setConflictTab(id as ConflictTab)} items={tabs} />
      <div className="cf-body">{body}</div>
      <footer className="cf-foot">
        <Icon icon={ShieldCheck} size="sm" />
        <span>{t('Nur öffentlich dokumentierte, zusammengefasste Angaben. Forschungsdaten (UCDP) erscheinen zeitversetzt und gestrichelt, Medienmeldungen sind ungeprüft.', 'Only publicly documented, aggregated information. Research data (UCDP) is delayed and shown dashed; media reports are unverified.')}</span>
      </footer>
    </div>
  );
}
