/**
 * Konfliktakte nach Anforderung 13: Bezeichnung, Länder, öffentlich dokumentierte Parteien, Hintergrund, politische
 * Entwicklung, Ereignisse (Forschungsdaten und Medienmeldungen getrennt), humanitäre Auswirkungen, Verhandlungen,
 * Reaktionen, Quellen und Aktualisierungsstand. Jede Angabe zeigt Art, Quelle, Datenstand und Abruf; leere Abschnitte
 * nennen den Grund aus der Logik. Ereignisse erscheinen nur zusammengefasst (je Monat, Art, Provinz).
 */
import { useMemo, useState } from 'react';
import {
  AppWindow, BookOpen, Bot, CircleAlert, Crosshair, ExternalLink, FileWarning, FolderPlus, Gavel, LoaderCircle, Newspaper, Plane, RefreshCw, Swords, TriangleAlert,
} from 'lucide-react';
import { addToCase, openExternal } from '@/core/actions';
import { fmtDate, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import type { Bi } from '@/core/types';
import { Button, EmptyState, ErrorState, Icon, IconButton, LoadingState, Section, Tooltip, useNow } from '@/ui';
import { approxTokens } from './ai';
import {
  KIND_LABEL, type ConflictFile, type DataKind, type Fact, type HumanitarianFact, type MediaItem, type Party, type Reaction, type ResearchEvent, type ResearchStats, type Section as FileSection,
} from './logic';
import { FactMeta, KindMark, SourceStates, sourceName, stateLabel } from './parts';
import { askConflictReport, conflictReportRequest, openConflictWindow, showConflictOnMap, useConflictFileData, type FileState } from './state';
import { countryLabel } from './world-regions';

type T = ReturnType<typeof useT>;
const MEDIA_SHOWN = 8;
const KIND_WORD: Record<DataKind, [string, string]> = {
  media: ['Medien', 'media'], research: ['Forschung', 'research'], official: ['amtlich', 'official'], reference: ['Nachschlagewerk', 'reference'], derived: ['abgeleitet', 'derived'],
};

/* ── kleine Teile ─────────────────────────────────────────────────────── */
function Empty({ empty, t }: { empty: Bi | null; t: T }) {
  return <p className="cf-empty">{empty ? t.bi(empty) : t('Keine Angaben.', 'No information.')}</p>;
}

function MediaList({ facts, empty, busy }: { facts: Fact<MediaItem>[]; empty: Bi | null; busy?: string | null }) {
  const t = useT();
  const [all, setAll] = useState(false);
  if (!facts.length) return <>{busy && <p className="cf-empty">{busy}</p>}<Empty empty={empty} t={t} /></>;
  const shown = all ? facts : facts.slice(0, MEDIA_SHOWN);
  return (
    <>
      <ul className="cf-facts">
        {shown.map((f, i) => (
          <li key={`${f.value.url}|${i}`} className={`cf-fact is-${f.kind}`}>
            <span className="cf-fact-main">
              <button type="button" className="cf-fact-title ui-selectable" onClick={() => void openExternal(f.value.url)}>{f.value.title}</button>
            </span>
            <FactMeta
              source={{ ...f.source, name: f.value.publisher ?? f.source.name }} kind={f.kind} asOf={f.asOf} fetchedAt={f.fetchedAt} url={f.value.url}
              note={f.note ? t.bi(f.note) : f.source.id === 'gdelt-doc' || !f.value.publisher || f.value.publisher === f.source.name ? null : t(`Feed: ${f.source.name}`, `Feed: ${f.source.name}`)}
            />
          </li>
        ))}
      </ul>
      {facts.length > MEDIA_SHOWN && (
        <Button size="sm" variant="ghost" className="cf-more" onClick={() => setAll(!all)}>
          {all ? t('Weniger zeigen', 'Show fewer') : t(`Alle ${fmtNum(facts.length)} Meldungen zeigen`, `Show all ${fmtNum(facts.length)} reports`)}
        </Button>
      )}
      {busy && <p className="cf-empty">{busy}</p>}
    </>
  );
}

function Bars({ rows, label }: { rows: { key: string; label: string; value: number; extra?: string }[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="cf-bars" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          <span className="cf-bars-label" title={r.label}>{r.label}</span>
          <span className="cf-bars-track" aria-hidden><i style={{ width: `${(r.value / max) * 100}%` }} /></span>
          <b>{fmtNum(r.value)}{r.extra && <em> · {r.extra}</em>}</b>
        </li>
      ))}
    </ul>
  );
}

const monthLabel = (m: string, locale: string) => {
  const d = /^(\d{4})-(\d{2})$/.exec(m);
  return d ? new Date(Date.UTC(+d[1], +d[2] - 1, 1)).toLocaleDateString(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }) : m;
};

/* ── Ereignisse: Forschung und Medien getrennt ────────────────────────── */
function ResearchBlock({ stats, events, file }: { stats: FileSection<ResearchStats>; events: FileSection<ResearchEvent>; file: ConflictFile }) {
  const t = useT();
  const s = stats.facts[0];
  const byRegion = useMemo(() => {
    const m = new Map<string, { label: string; events: number; deaths: number }>();
    for (const f of events.facts) {
      const e = f.value;
      const label = [e.adm1 || e.place || t('ohne Provinz', 'no province'), e.country ? countryLabel(e.country, t.locale !== 'de-DE') : null].filter(Boolean).join(', ');
      const a = m.get(label) ?? { label, events: 0, deaths: 0 };
      m.set(label, { label, events: a.events + 1, deaths: a.deaths + e.deaths.best });
    }
    return [...m.values()].sort((a, b) => b.events - a.events).slice(0, 10);
  }, [events.facts, t]);
  return (
    <section className="cf-block is-research" aria-label={t.bi(KIND_LABEL.research)} data-cf="research">
      <header className="cf-block-head">
        <h4>{t('Forschungsdatensatz', 'Research dataset')}</h4>
        <KindMark kind="research" />
      </header>
      {!s ? <Empty empty={stats.empty} t={t} /> : (
        <>
          <dl className="cf-kpis">
            <div><dt>{t('Ereignisse', 'Events')}</dt><dd>{fmtNum(s.value.events)}</dd></div>
            <div><dt>{t('Todesopfer (beste Schätzung)', 'Fatalities (best estimate)')}</dt><dd>{fmtNum(s.value.deaths.best)}</dd></div>
            <div><dt>{t('Spanne', 'Range')}</dt><dd>{fmtNum(s.value.deaths.low)}–{fmtNum(s.value.deaths.high)}</dd></div>
            <div><dt>{t('Ereignisse bis', 'Events up to')}</dt><dd>{s.asOf != null ? fmtDate(s.asOf) : '–'}</dd></div>
          </dl>
          {s.value.byMonth.length > 0 && (
            <>
              <h5 className="cf-sub">{t('Verlauf je Monat (Ereignisse · Todesopfer)', 'By month (events · fatalities)')}</h5>
              <Bars label={t('Ereignisse je Monat', 'Events per month')} rows={s.value.byMonth.map((m) => ({ key: m.month, label: monthLabel(m.month, t.locale), value: m.events, extra: fmtNum(m.deaths) }))} />
            </>
          )}
          {s.value.byViolence.length > 0 && (
            <>
              <h5 className="cf-sub">{t('Nach Art der Gewalt (Ereignisse · Todesopfer)', 'By type of violence (events · fatalities)')}</h5>
              <Bars label={t('Ereignisse nach Art der Gewalt', 'Events by type of violence')} rows={s.value.byViolence.map((v) => ({ key: v.violence.en, label: t.bi(v.violence), value: v.events, extra: fmtNum(v.deaths) }))} />
            </>
          )}
          {byRegion.length > 0 && (
            <>
              <h5 className="cf-sub">{t(`Nach Provinz (neueste ${fmtNum(events.facts.length)} Ereignisse)`, `By province (latest ${fmtNum(events.facts.length)} events)`)}</h5>
              <Bars label={t('Ereignisse nach Provinz', 'Events by province')} rows={byRegion.map((r) => ({ key: r.label, label: r.label, value: r.events, extra: fmtNum(r.deaths) }))} />
            </>
          )}
          <FactMeta source={s.source} kind="research" asOf={s.asOf} fetchedAt={s.fetchedAt} url="https://ucdp.uu.se/" note={s.note ? t.bi(s.note) : null} />
          {file.summary.link === 'country' && (
            <p className="cf-block-note">
              {t('Die UCDP-Zahlen gehören zu den Ländern dieses Konflikts, nicht sicher zu ihm allein: Wikidata und UCDP haben keine gemeinsame Kennung.', 'The UCDP figures belong to the countries of this conflict, not necessarily to it alone: Wikidata and UCDP share no identifier.')}
            </p>
          )}
        </>
      )}
      <p className="cf-block-note">{t('Einzelne Ereignisorte zeigt die Akte nicht; die Karte fasst UCDP-Ereignisse je Provinz zusammen.', 'The file does not list individual event locations; the map aggregates UCDP events per province.')}</p>
    </section>
  );
}

function MediaBlock({ section, media }: { section: FileSection<MediaItem>; media: FileState['media'] }) {
  const t = useT();
  const busy = media === 'loading' ? t('GDELT-Suche läuft (gedrosselte Schnittstelle, kann bis zu einer Minute dauern) …', 'GDELT search running (throttled interface, may take up to a minute) …') : null;
  return (
    <section className="cf-block is-media" aria-label={t.bi(KIND_LABEL.media)} data-cf="media">
      <header className="cf-block-head">
        <h4>{t('Aktuelle Medienmeldungen', 'Current media reports')}</h4>
        <KindMark kind="media" />
        {media === 'loading' && <Icon icon={LoaderCircle} size="sm" className="ui-spin" />}
      </header>
      <p className="cf-block-note">{t('Aktuell, aber ungeprüft. Zuordnung über Ländernamen im Titel und die GDELT-Suche; eine Meldung ist keine Bestätigung.', 'Current but unverified. Matched by country names in the headline and the GDELT search; a report is not a confirmation.')}</p>
      <MediaList facts={section.facts} empty={section.empty} busy={busy} />
    </section>
  );
}

/* ── Abschnitte ───────────────────────────────────────────────────────── */
const REACTION_ICON: Record<Reaction['type'], typeof Gavel> = { sanctions: Gavel, travel: TriangleAlert, airspace: Plane, news: Newspaper };

function Reactions({ section }: { section: FileSection<Reaction> }) {
  const t = useT();
  if (!section.facts.length) return <Empty empty={section.empty} t={t} />;
  const label: Record<Reaction['type'], string> = { sanctions: t('Sanktionen', 'Sanctions'), travel: t('Reisewarnung', 'Travel advisory'), airspace: t('Luftraum', 'Airspace'), news: t('Meldung', 'Report') };
  return (
    <ul className="cf-facts">
      {section.facts.map((f, i) => (
        <li key={`${f.value.type}|${f.value.title}|${i}`} className={`cf-fact is-${f.kind}`}>
          <span className="cf-fact-main">
            <Tooltip content={label[f.value.type]}><span><Icon icon={REACTION_ICON[f.value.type]} size="sm" /></span></Tooltip>{' '}
            {f.url ? <button type="button" className="cf-fact-title ui-selectable" onClick={() => void openExternal(f.url!)}>{f.value.title}</button> : <span className="ui-selectable">{f.value.title}</span>}
            {f.value.detail && <span className="ui-dim"> · {f.value.detail}</span>}
          </span>
          <FactMeta source={f.source} kind={f.kind} asOf={f.asOf} fetchedAt={f.fetchedAt} url={f.url} note={f.note ? t.bi(f.note) : null} />
        </li>
      ))}
    </ul>
  );
}

function Humanitarian({ section, file }: { section: FileSection<HumanitarianFact>; file: ConflictFile }) {
  const t = useT();
  const en = t.locale !== 'de-DE';
  const relief = file.sources.find((s) => s.ref.id === 'reliefweb')?.status;
  const reliefNote = relief && relief.state !== 'ok' && relief.state !== 'empty' && relief.state !== 'skipped'
    ? <p className="cf-block-note"><Icon icon={FileWarning} size="sm" /> {t('ReliefWeb-Lageberichte', 'ReliefWeb situation reports')}: {stateLabel(relief.state, t)}{relief.message ? ` (${relief.message})` : ''}</p>
    : null;
  if (!section.facts.length) return <><Empty empty={section.empty} t={t} />{reliefNote}</>;
  const numbers = section.facts.filter((f) => typeof f.value.value === 'number');
  const docs = section.facts.filter((f) => typeof f.value.value !== 'number');
  return (
    <>
      <ul className="cf-facts">
        {numbers.map((f, i) => (
          <li key={`n${i}`} className={`cf-fact is-${f.kind}`}>
            <span className="cf-fact-main">
              {t.bi(f.value.label)}{f.value.country ? ` · ${countryLabel(f.value.country, en)}` : ''}: <span className="cf-v">{fmtNum(f.value.value as number)}</span>{f.value.unit ? ` ${t.bi(f.value.unit)}` : ''}
            </span>
            <FactMeta source={f.source} kind={f.kind} asOf={f.asOf} fetchedAt={f.fetchedAt} url={f.url} note={f.note ? t.bi(f.note) : null} />
          </li>
        ))}
        {docs.map((f, i) => (
          <li key={`d${i}`} className={`cf-fact is-${f.kind}`}>
            <span className="cf-fact-main">
              <span className="ui-dim">{t.bi(f.value.label)}: </span>
              {f.url ? <button type="button" className="cf-fact-title ui-selectable" onClick={() => void openExternal(f.url!)}>{String(f.value.value)}</button> : <span className="ui-selectable">{String(f.value.value)}</span>}
            </span>
            <FactMeta source={f.source} kind={f.kind} asOf={f.asOf} fetchedAt={f.fetchedAt} url={f.url} note={f.note ? t.bi(f.note) : null} />
          </li>
        ))}
      </ul>
      {reliefNote}
    </>
  );
}

function Parties({ section }: { section: FileSection<Party> }) {
  const t = useT();
  const groups = useMemo(() => {
    const m = new Map<string, Fact<Party>[]>();
    for (const f of section.facts) {
      const key = `${f.source.id}|${f.note?.de ?? ''}`;
      m.set(key, [...(m.get(key) ?? []), f]);
    }
    return [...m.values()];
  }, [section.facts]);
  if (!section.facts.length) return <Empty empty={section.empty} t={t} />;
  return (
    <ul className="cf-facts">
      {groups.map((list) => {
        const f = list[0];
        return (
          <li key={`${f.source.id}|${f.note?.de ?? ''}`} className={`cf-fact is-${f.kind}`}>
            <span className="cf-chips">
              {list.map((p) => (
                <span key={`${p.value.name}|${p.value.side ?? ''}`} className={`cf-party is-${p.kind}`}>
                  {p.value.side && <small>{t('Seite', 'Side')} {p.value.side.toUpperCase()}</small>}
                  <span className="ui-selectable">{p.value.name}</span>
                </span>
              ))}
            </span>
            <FactMeta source={f.source} kind={f.kind} asOf={f.asOf} fetchedAt={f.fetchedAt} note={f.note ? t.bi(f.note) : null} />
          </li>
        );
      })}
    </ul>
  );
}

function SourcesTable({ file }: { file: ConflictFile }) {
  const t = useT();
  const updated = new Map(file.updated.map((u) => [u.sourceId, u]));
  return (
    <>
      <SourceStates sources={file.sources.map((s) => s.status)} />
      <table className="cf-srctable">
        <thead><tr><th>{t('Quelle', 'Source')}</th><th>{t('Art', 'Kind')}</th><th>{t('Abruf', 'Fetched')}</th><th>{t('Datenstand', 'Data as of')}</th></tr></thead>
        <tbody>
          {file.sources.map((s) => {
            const u = updated.get(s.ref.id);
            return (
              <tr key={s.ref.id} data-source={s.ref.id}>
                <td>
                  {s.ref.homepage ? <button type="button" className="ui-link" onClick={() => void openExternal(s.ref.homepage)}>{sourceName(s.ref.id, t)}</button> : sourceName(s.ref.id, t)}
                  <div className="ui-faint">{stateLabel(s.status.state, t)}{s.status.message ? ` · ${s.status.message}` : ''}{s.ref.license ? ` · ${s.ref.license}` : ''}</div>
                  {u?.delay && <div className="is-delay">{t.bi(u.delay)}</div>}
                </td>
                <td><KindMark kind={s.ref.kind} short /></td>
                <td className="ui-mono">{u?.fetchedAt ? fmtDateTime(u.fetchedAt) : '–'}</td>
                <td className="ui-mono">{u?.asOf ? fmtDate(u.asOf) : '–'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

/* ── Akte ─────────────────────────────────────────────────────────────── */
const SECTIONS_FOR_COUNT = (f: ConflictFile) => [f.name, f.countries, f.parties, f.background, f.political, f.events.media, f.events.research, f.humanitarian, f.negotiations, f.reactions] as FileSection<unknown>[];

export function ConflictFileBody({ data, variant }: { data: FileState & { reload: () => void }; variant: 'side' | 'window' }) {
  const t = useT();
  const now = useNow(60_000);
  const { file, media } = data;
  const report = useMemo(() => (file ? conflictReportRequest(file) : null), [file]);
  const perspectives = useMemo(() => {
    const m = new Map<DataKind, number>();
    if (file) for (const s of SECTIONS_FOR_COUNT(file)) for (const f of s.facts) m.set(f.kind, (m.get(f.kind) ?? 0) + 1);
    return [...m];
  }, [file]);

  if (data.loading && !file) {
    return <div className="cf-fill"><LoadingState title={t('Akte wird zusammengestellt', 'Compiling the file')} detail={t('Wikidata, UCDP, Wikipedia, UNHCR, HDX, Sanktionen, Reisewarnungen, Luftraum und gespeicherte Nachrichten', 'Wikidata, UCDP, Wikipedia, UNHCR, HDX, sanctions, travel advisories, airspace and stored news')} /></div>;
  }
  if (data.error) return <div className="cf-fill"><ErrorState detail={data.error} onRetry={data.reload} /></div>;
  if (data.missing || !file) {
    return <div className="cf-fill"><EmptyState icon={Swords} title={t('Konflikt nicht gefunden', 'Conflict not found')} detail={t('Er steht nicht mehr in der aktuellen Liste (Wikidata oder UCDP).', 'It is no longer in the current list (Wikidata or UCDP).')} /></div>;
  }

  const s = file.summary;
  const en = t.locale !== 'de-DE';
  const ucdp = file.updated.find((u) => u.sourceId === 'ucdp');
  const wikiUrl = s.wiki.de ? `https://de.wikipedia.org/wiki/${encodeURIComponent(s.wiki.de.replace(/ /g, '_'))}` : s.wiki.en ? `https://en.wikipedia.org/wiki/${encodeURIComponent(s.wiki.en.replace(/ /g, '_'))}` : null;
  const toCase = () => void addToCase({
    kind: 'geoitem', id: `conflict:${file.id}`, label: t(`Konflikt: ${s.name}`, `Conflict: ${s.name}`),
    data: { type: 'conflict', id: file.id, name: s.name, countries: s.countries, parties: s.parties, ucdp: s.ucdp, link: s.link, generatedAt: file.generatedAt, sources: file.sources.map((x) => ({ id: x.ref.id, state: x.status.state, fetchedAt: x.status.fetchedAt })) },
  });
  const mediaWord = media === 'loading' ? <span className="is-busy">{t('GDELT-Suche läuft', 'GDELT search running')}</span>
    : media === 'failed' ? <span className="is-failed">{t('GDELT-Suche fehlgeschlagen', 'GDELT search failed')}</span>
    : media === 'done' ? (() => {
      const g = file.sources.find((x) => x.ref.id === 'gdelt-doc')?.status;
      return g && g.state !== 'ok' && g.state !== 'empty' ? <span className="is-failed">GDELT: {stateLabel(g.state, t)}</span> : <span>{t('GDELT-Suche ergänzt', 'GDELT search added')}</span>;
    })() : null;

  return (
    <article className="cf-file" data-cf="file" data-conflict={file.id}>
      <header className="cf-file-head">
        <div className="cf-file-top">
          <h3 className="cf-file-title ui-selectable">{s.name}</h3>
          <IconButton size="sm" icon={RefreshCw} loading={data.loading || media === 'loading'} onClick={data.reload} label={t('Akte neu zusammenstellen', 'Rebuild the file')} />
        </div>
        {s.description && <p className="cf-file-desc ui-selectable">{s.description}</p>}
        <div className="cf-file-tags">
          {s.countries.map((c) => <span key={c} className="cf-tag">{countryLabel(c, en)} <b>{c}</b></span>)}
          {s.start != null && <span className="cf-tag">{t('seit', 'since')} <b>{new Date(s.start).getUTCFullYear()}</b></span>}
          {s.violence.map((v) => <span key={v.en} className="cf-tag">{t.bi(v)}</span>)}
          {s.sources.map((r) => <KindMark key={r.id} kind={r.kind} />)}
        </div>
        <div className="cf-file-stand" data-cf="stand">
          <span>{t('Akte erstellt', 'File compiled')} <b>{fmtDateTime(file.generatedAt)}</b></span>
          {ucdp?.asOf != null && <span className="is-research">{t('UCDP-Ereignisse bis', 'UCDP events up to')} <b>{fmtDate(ucdp.asOf)}</b> ({t('zeitversetzt', 'delayed')})</span>}
          {mediaWord}
        </div>
        <div className="cf-file-actions">
          <Button size="sm" variant="ai" icon={Bot} onClick={() => askConflictReport(file)} tooltip={t('Bereitet den Auftrag im KI-Bereich vor. Umfang und Kosten erscheinen dort vor dem Senden.', 'Prepares the request in the AI area. Scope and cost are shown there before sending.')}>
            {t('Lagebericht mit GOTHAM AI', 'Situation report with GOTHAM AI')}
          </Button>
          <Button size="sm" icon={Crosshair} onClick={() => showConflictOnMap(s)} tooltip={t('Betroffene Länder auf der Karte zeigen', 'Show the affected countries on the map')}>{t('Karte', 'Map')}</Button>
          <Button size="sm" icon={FolderPlus} onClick={toCase} tooltip={t('Im aktiven Fall ablegen', 'Add to the active case')}>{t('Akte', 'Case')}</Button>
          <span className="ui-spacer" />
          {variant === 'side' && <IconButton size="sm" icon={AppWindow} onClick={() => openConflictWindow(file.id, s.name)} label={t('Akte als eigenes Fenster öffnen', 'Open the file as a separate window')} />}
          {s.qid && <IconButton size="sm" icon={ExternalLink} onClick={() => void openExternal(`https://www.wikidata.org/wiki/${s.qid}`)} label={t(`Wikidata-Eintrag ${s.qid} öffnen`, `Open Wikidata item ${s.qid}`)} />}
          {wikiUrl && <IconButton size="sm" icon={BookOpen} onClick={() => void openExternal(wikiUrl)} label={t('Wikipedia-Artikel öffnen', 'Open the Wikipedia article')} />}
        </div>
        {report && (
          <Tooltip content={t('Gesendet wird erst nach Bestätigung im KI-Bereich; dort stehen Umfang und Kosten noch einmal.', 'Nothing is sent before you confirm in the AI area; scope and cost are shown there again.')}>
            <p className="cf-scope" data-cf="scope" tabIndex={0}>
              {t('Umfang für GOTHAM AI:', 'Scope for GOTHAM AI:')} <b>{fmtNum(report.refs.length)} {t(report.refs.length === 1 ? 'Teil' : 'Teile', report.refs.length === 1 ? 'part' : 'parts')}</b> · {fmtNum(report.chars)} {t('Zeichen', 'chars')} (≈ {fmtNum(approxTokens(report.chars))} Tokens)
              {report.dropped > 0 && ` · ${t(`${fmtNum(report.dropped)} Zeichen gekürzt`, `${fmtNum(report.dropped)} chars cut`)}`}
              {perspectives.length > 0 && ` · ${perspectives.map(([k, n]) => `${t(...KIND_WORD[k])} ${fmtNum(n)}`).join(' · ')}`}
            </p>
          </Tooltip>
        )}
      </header>

      <Section title={t('Bezeichnung und betroffene Länder', 'Name and affected countries')} count={file.countries.facts.length}>
        <div className="cf-sec">
          <ul className="cf-facts">
            {file.name.facts.map((f, i) => (
              <li key={`n${i}`} className={`cf-fact is-${f.kind}`}>
                <span className="cf-fact-main ui-selectable">{f.value}</span>
                <FactMeta source={f.source} kind={f.kind} asOf={f.asOf} fetchedAt={f.fetchedAt} url={f.url} note={f.note ? t.bi(f.note) : null} />
              </li>
            ))}
            {file.countries.facts.length > 0 && (
              <li className={`cf-fact is-${file.countries.facts[0].kind}`}>
                <span className="cf-chips">{file.countries.facts.map((f) => <span key={f.value.iso2} className="cf-party">{f.value.name ? t.bi(f.value.name) : f.value.iso2} <small>{f.value.iso2}</small></span>)}</span>
                <FactMeta source={file.countries.facts[0].source} kind={file.countries.facts[0].kind} asOf={file.countries.facts[0].asOf} fetchedAt={file.countries.facts[0].fetchedAt} />
              </li>
            )}
          </ul>
          {!file.countries.facts.length && <Empty empty={file.countries.empty} t={t} />}
        </div>
      </Section>

      <Section title={t('Öffentlich dokumentierte Konfliktparteien', 'Publicly documented parties')} count={file.parties.facts.length}>
        <div className="cf-sec">
          <Parties section={file.parties} />
          <p className="cf-block-note">{t('Staaten, Streitkräfte und Organisationen laut Quelle; keine Einzelpersonen.', 'States, armed forces and organisations according to the source; no individuals.')}</p>
        </div>
      </Section>

      <Section title={t('Historischer Hintergrund', 'Historical background')} count={file.background.facts.length}>
        <div className="cf-sec">
          {file.background.facts.length ? file.background.facts.map((f, i) => (
            <div key={i} className={`cf-fact is-${f.kind}`}>
              <p className="cf-extract ui-selectable" lang={f.value.lang}>{f.value.extract}</p>
              <FactMeta source={f.source} kind={f.kind} asOf={f.asOf} fetchedAt={f.fetchedAt} url={f.url} note={f.note ? t.bi(f.note) : null} />
            </div>
          )) : <Empty empty={file.background.empty} t={t} />}
        </div>
      </Section>

      <Section title={t('Politische Entwicklung', 'Political development')} count={file.political.facts.length}>
        <div className="cf-sec"><MediaList facts={file.political.facts} empty={file.political.empty} /></div>
      </Section>

      <Section title={t('Veröffentlichte Ereignisse', 'Published events')} count={(file.events.researchStats.facts[0]?.value.events ?? 0) + file.events.media.facts.length}>
        <div className="cf-sec">
          <p className="cf-block-note">
            {t('Forschungsdaten und Medienmeldungen stehen getrennt: UCDP veröffentlicht geprüfte Ereignisse mit Todesopfern etwa ein bis zwei Monate nach Monatsende, Medienmeldungen sind aktuell, aber ungeprüft.', 'Research data and media reports are kept apart: UCDP publishes verified events with fatalities about one to two months after the month ends; media reports are current but unverified.')}
          </p>
          <div className="cf-split">
            <ResearchBlock stats={file.events.researchStats} events={file.events.research} file={file} />
            <MediaBlock section={file.events.media} media={media} />
          </div>
        </div>
      </Section>

      <Section title={t('Humanitäre Auswirkungen', 'Humanitarian impact')} count={file.humanitarian.facts.length}>
        <div className="cf-sec"><Humanitarian section={file.humanitarian} file={file} /></div>
      </Section>

      <Section title={t('Diplomatische Verhandlungen', 'Diplomatic negotiations')} count={file.negotiations.facts.length}>
        <div className="cf-sec"><MediaList facts={file.negotiations.facts} empty={file.negotiations.empty} /></div>
      </Section>

      <Section title={t('Internationale Reaktionen', 'International reactions')} count={file.reactions.facts.length}>
        <div className="cf-sec"><Reactions section={file.reactions} /></div>
      </Section>

      <Section title={t('Quellen und Aktualisierungsstand', 'Sources and update status')} count={file.sources.length}>
        <div className="cf-sec"><SourcesTable file={file} /></div>
      </Section>

      <Section title={t('Grenzen dieser Akte', 'Limits of this file')} defaultOpen={false}>
        <div className="cf-sec">
          <ul className="cf-hs-why">
            <li>{t('Es gibt keinen erzeugten Fließtext: Jede Zeile stammt aus einer Quelle.', 'There is no generated prose: every line comes from a source.')}</li>
            <li>{t('Medienmeldungen sind über Stichwörter auf Politik, Verhandlungen, Reaktionen und Ereignisse verteilt; die Zuordnung kann danebenliegen.', 'Media reports are sorted into politics, negotiations, reactions and events by keywords; the assignment can be wrong.')}</li>
            <li>{t('Militärische Angaben beschränken sich auf öffentlich berichtete, zusammengefasste Zahlen.', 'Military information is limited to publicly reported, aggregated figures.')}</li>
            <li>{t(`Stand der Anzeige: ${fmtDateTime(now)}.`, `Display time: ${fmtDateTime(now)}.`)}</li>
          </ul>
        </div>
      </Section>
    </article>
  );
}

/** Akte zu einer Kennung, mit Laden in zwei Schritten (ohne, dann mit GDELT). */
export function ConflictFileView({ id, variant }: { id: string; variant: 'side' | 'window' }) {
  const data = useConflictFileData(id);
  return <ConflictFileBody data={data} variant={variant} />;
}

/** Hinweis für Fenster ohne gültige Kennung */
export function NoConflict() {
  const t = useT();
  return <EmptyState compact icon={CircleAlert} title={t('Kein Konflikt gewählt', 'No conflict selected')} detail={t('Dieses Fenster wurde ohne Konfliktkennung geöffnet.', 'This window was opened without a conflict identifier.')} />;
}
