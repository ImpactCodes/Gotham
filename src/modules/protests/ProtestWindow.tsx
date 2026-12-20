/**
 * Protest-Fenster nach Anforderung 12: dunkles Informationsfenster mit Megafon, Land und Region, Anzahl der Einträge,
 * Datum und Uhrzeit, Kurzbeschreibung, Bestätigungsstatus (einer der sechs Zustände, mit Begründung), zugehörigen
 * Artikeln, letzter Aktualisierung und Schnellzugriff auf GOTHAM AI. Artikel und Veranstaltungen sind getrennt gezählt.
 * Es erscheinen keine Personen: Die Logik liefert nur Akteurstypen und Themen.
 * Props: `{ item }` von der Karte (Kartenobjekt mit `props.group`) oder `{ groupId, group }` aus Listen.
 */
import './protests.css';
import { useEffect, useState } from 'react';
import { Bot, Crosshair, ExternalLink, FolderPlus, LoaderCircle, Megaphone, ShieldCheck } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtAgo, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { isAbort } from '@/core/source';
import { Button, cx, EmptyState, ErrorState, Icon, LoadingState, Tooltip, useNow } from '@/ui';
import { KindMark } from '@/modules/conflict/parts';
import { cachedGroup, protestGroup, type ProtestGroup } from './logic';
import { StatusMark } from './ProtestList';
import { kindText, phaseText, placeText, STATUS_ICON, STATUSES, statusText, whenText } from './present';
import { askProtest, canShowOnMap, protestToCase, showProtestOnMap } from './state';

type Snapshot = Omit<ProtestGroup, 'records'> & { records?: ProtestGroup['records'] };
interface Props { item?: { props?: { group?: Snapshot; groupId?: string } }; groupId?: string; group?: Snapshot }

const PRECISION: Record<ProtestGroup['precision'], [string, string]> = { city: ['Ort', 'place'], region: ['Region', 'region'], country: ['nur Land', 'country only'] };

function Body({ g, complete, loading }: { g: ProtestGroup; complete: boolean; loading: boolean }) {
  const t = useT();
  const now = useNow(30_000);
  const official = g.records.some((r) => r.origin === 'official') || g.sources.some((s) => s.kind === 'official');
  const originalUrl = g.articles[0]?.url ?? g.records.find((r) => r.origin === 'official' && r.url)?.url ?? g.sources.find((s) => s.kind === 'official')?.homepage ?? null;
  return (
    <div className="pr-win" data-pr="window" data-status={g.status}>
      <header className={cx('pr-win-head', `is-${g.status}`)}>
        <span className="pr-mega" aria-hidden><Icon icon={Megaphone} /></span>
        <span className="pr-win-kind" title={kindText(g)}>{kindText(g)}</span>
        <StatusMark status={g.status} />
      </header>
      <h3 className={cx('pr-win-title ui-selectable', !official && g.status === 'unconfirmed' && 'is-unconfirmed')}>{g.title}</h3>

      <dl className="pr-facts">
        <dt>{t('Land / Region', 'Country / region')}</dt>
        <dd>{placeText(g)} <small>({t(...PRECISION[g.precision])})</small></dd>
        <dt>{t('Datum / Zeit', 'Date / time')}</dt>
        <dd>{whenText(g)} <small>· {phaseText(g)}</small></dd>
        {g.addresses.length > 0 && (<><dt>{t('Anschrift', 'Address')}</dt><dd className="ui-selectable">{g.addresses.join('; ')} <small>({t('laut Anzeige', 'as registered')})</small></dd></>)}
        {g.purposes.length > 0 && (<><dt>{t('Anliegen', 'Aim')}</dt><dd>{g.purposes.map((p) => t.bi(p)).join(', ')} <small>({t('laut Kodierung', 'as coded')})</small></dd></>)}
        {g.groups.length > 0 && (<><dt>{t('Beteiligte', 'Involved')}</dt><dd>{g.groups.map((p) => t.bi(p)).join(', ')} <small>({t('Gruppen laut Kodierung, keine Personen', 'groups as coded, no persons')})</small></dd></>)}
        <dt>{t('Aktualisiert', 'Updated')}</dt>
        <dd>{fmtDateTime(g.updatedAt)} <small>· {fmtAgo(g.updatedAt, Math.max(now, g.updatedAt))}{g.firstReportedAt ? ` · ${t('erste Meldung', 'first report')} ${fmtDateTime(g.firstReportedAt)}` : ''}{g.historic ? ` · ${t('aus dem lokalen Verlauf', 'from the local history')}` : ''}</small></dd>
      </dl>

      <dl className="pr-counts" data-pr="counts">
        <div><dt>{t('Einträge', 'Entries')}</dt><dd>{fmtNum(g.entries)}</dd></div>
        <div>
          <dt>{t('Artikel', 'Articles')}</dt>
          <dd>{fmtNum(g.articleCount)}{g.reportedArticles != null && <Tooltip content={t('Höchster Artikelwert einer GDELT-Zeile; Schätzung des Anbieters', 'Highest article value of a GDELT row; provider estimate')}><small>GDELT ≤ {fmtNum(g.reportedArticles)}</small></Tooltip>}</dd>
        </div>
        <div className={cx(!g.events.exact && 'is-estimate')}>
          <dt>{t('Veranstaltungen', 'Events')}</dt>
          <dd>{g.events.exact ? '' : t('mind. ', '≥ ')}{fmtNum(g.events.count)}<small>{g.events.exact ? t('amtlich', 'official') : t('geschätzt', 'estimated')}</small></dd>
        </div>
      </dl>
      <p className="pr-reason">{t.bi(g.events.basis)} · {t(`${fmtNum(g.origins)} unabhängige Herkünfte, davon ${fmtNum(g.checkableOrigins)} prüfbar.`, `${fmtNum(g.origins)} independent origins, ${fmtNum(g.checkableOrigins)} of them checkable.`)}</p>

      <section className="pr-sec" aria-label={t('Bestätigungsstatus', 'Confirmation status')}>
        <h4>{t('Bestätigungsstatus', 'Confirmation status')}</h4>
        <ol className="pr-scale">
          {STATUSES.map((s) => (
            <li key={s} className={cx(`is-${s}`, s === g.status && 'is-on')} aria-current={s === g.status ? 'true' : undefined}>
              <Icon icon={STATUS_ICON[s]} size="sm" /><span>{statusText(s)}</span>
            </li>
          ))}
        </ol>
        <p className="pr-reason">{t('Begründung:', 'Reason:')} {t.bi(g.statusReason)}</p>
      </section>

      <section className="pr-sec" aria-label={t('Zugehörige Artikel', 'Related articles')}>
        <h4>{t(`Zugehörige Artikel (${fmtNum(g.articleCount)})`, `Related articles (${fmtNum(g.articleCount)})`)} {loading && <Icon icon={LoaderCircle} size="sm" className="ui-spin" />}</h4>
        {g.articles.length ? (
          <ul className="pr-articles">
            {g.articles.map((a) => (
              <li key={a.url} className={cx(!a.title && 'is-untitled')}>
                {a.title
                  ? <button type="button" className="ui-link ui-selectable" onClick={() => void openExternal(a.url)}>{a.title}<Icon icon={ExternalLink} size="sm" /></button>
                  : <button type="button" className="ui-link pr-untitled" onClick={() => void openExternal(a.url)}>{t('Ohne Titel (GDELT-Adresse)', 'Untitled (GDELT address)')}<Icon icon={ExternalLink} size="sm" /></button>}
                <small>{[a.publisher, a.publishedAt ? fmtDateTime(a.publishedAt) : t('ohne Datum', 'no date'), a.sourceId].filter(Boolean).join(' · ')}</small>
              </li>
            ))}
          </ul>
        ) : <p className="pr-reason">{official ? t('Keine Medienartikel; die Angaben stammen aus der amtlichen Liste.', 'No media articles; the information comes from the official list.') : t('Keine Artikel mit Adresse.', 'No articles with an address.')}</p>}
        {!complete && g.articleCount > g.articles.length && <p className="pr-reason">{t(`${fmtNum(g.articleCount - g.articles.length)} weitere Artikel im vollständigen Datensatz.`, `${fmtNum(g.articleCount - g.articles.length)} more articles in the full record.`)}</p>}
      </section>

      <section className="pr-sec" aria-label={t('Quellen', 'Sources')}>
        <h4>{t('Quellen', 'Sources')}</h4>
        <ul className="pr-srcs">
          {g.sources.map((s) => (
            <li key={s.id}>
              <KindMark kind={s.kind} short />
              {s.homepage ? <button type="button" className="ui-link" onClick={() => void openExternal(s.homepage)}>{s.name}</button> : <span>{s.name}</span>}
              {(s.attribution || s.license) && <small>{[s.attribution, s.license].filter(Boolean).join(' · ')}</small>}
            </li>
          ))}
        </ul>
      </section>

      <p className="pr-privacy"><Icon icon={ShieldCheck} size="sm" />{t('Keine Angaben zu einzelnen Teilnehmenden. Beteiligte erscheinen nur als Gruppe laut Kodierung der Quelle.', 'No information on individual participants. Those involved appear only as a group as coded by the source.')}</p>

      <footer className="pr-foot">
        <Button size="sm" icon={Crosshair} disabled={!canShowOnMap(g)} tooltip={canShowOnMap(g) ? t('Auf der Karte zeigen', 'Show on the map') : t('Nur das Land ist bekannt; kein Kartenpunkt', 'Only the country is known; no map point')} onClick={() => showProtestOnMap(g)}>{t('Karte', 'Map')}</Button>
        <Button size="sm" icon={FolderPlus} tooltip={t('Im aktiven Fall ablegen', 'Add to the active case')} onClick={() => protestToCase(g)}>{t('Akte', 'Case')}</Button>
        <Button size="sm" variant="ai" icon={Bot} tooltip={t('Frage an GOTHAM AI vorbereiten; gesendet wird erst nach Bestätigung', 'Prepare a question for GOTHAM AI; nothing is sent before you confirm')} onClick={() => askProtest(g)}>GOTHAM AI</Button>
        {originalUrl && <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => void openExternal(originalUrl)}>{t('Original', 'Original')}</Button>}
      </footer>
    </div>
  );
}

export default function ProtestWindow({ props }: { windowId: string; props: Props | null }) {
  const t = useT();
  const snapshot = props?.group ?? props?.item?.props?.group ?? null;
  const id = props?.groupId ?? props?.item?.props?.groupId ?? snapshot?.id ?? null;
  const [full, setFull] = useState<ProtestGroup | null>(() => (id ? cachedGroup(id) : null));
  const [state, setState] = useState<'idle' | 'loading' | 'missing' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    const hit = cachedGroup(id);
    if (hit) { setFull(hit); setState('idle'); return; }
    const run = new AbortController();
    setState('loading');
    protestGroup(id, { signal: run.signal }).then(
      (g) => { if (run.signal.aborted) return; if (g) { setFull(g); setState('idle'); } else setState('missing'); },
      (e) => { if (isAbort(e)) return; setError(e instanceof Error ? e.message : String(e)); setState('error'); },
    );
    return () => run.abort();
  }, [id]);

  if (!id) return <EmptyState compact title={t('Keine Protestgruppe', 'No protest group')} detail={t('Dieses Fenster wurde ohne Gruppe geöffnet.', 'This window was opened without a group.')} />;
  const g: ProtestGroup | null = full ?? (snapshot ? { ...snapshot, records: snapshot.records ?? [] } : null);
  if (!g) {
    if (state === 'error') return <ErrorState detail={error ?? undefined} />;
    if (state === 'missing') return <EmptyState compact title={t('Gruppe nicht mehr vorhanden', 'Group no longer available')} detail={t('Die Quellen melden diese Gruppe für ihren Tag nicht mehr.', 'The sources no longer report this group for its day.')} />;
    return <LoadingState title={t('Gruppe wird geladen', 'Loading group')} />;
  }
  return <Body g={g} complete={!!full} loading={state === 'loading'} />;
}
