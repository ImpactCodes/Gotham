/**
 * Websuche in Antworten von GOTHAM AI: Suchschritte (Anfrage, Treffer, „keine Treffer“, Fehler, „Ergebnis folgt“), Liste der
 * Webquellen getrennt von den Quellenverweisen aus Dokumenten und die Übernahme einer Webquelle als Vorschlag.
 *
 * Regeln: Alles aus dem Web ist fremder Inhalt und erscheint nur als Text. Links öffnen ausschließlich über `openExternal`
 * und nur, wenn die Logik eine http(s)-Adresse geprüft hat (`url !== null`). Webquellen sind nie „belegt“ oder „unbelegt“ im
 * Sinn der Dokumentprüfung und öffnen nie eine lokale Fundstelle. In Akten gelangt nichts direkt, nur über `proposeFromWeb`.
 */
import { useState } from 'react';
import { ChevronDown, ChevronRight, CircleAlert, CircleDashed, ClipboardPlus, ExternalLink, Globe, SearchX } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtDateTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { toast, useSelection } from '@/core/store';
import { Badge, Button, cx, Dialog, Field, Icon, Segmented, Select, Switch, TextArea, TextInput, type Option } from '@/ui';
import { OBJECT_TYPES } from '@/modules/objects/logic';
import { proposeFromWeb, RELATION_TYPES, toAiError, type WebEvidence, type WebResult, type WebSearchCall, type WebSource } from './logic';
import { relationLabel, webSearchStatusLabel } from './present';
import { openAiTab } from './setup';

/** Kennzeichen „aus dem Web“ an Antworten mit Suchen oder Webzitaten (zusätzlich zur Marke „KI-Text“) */
export function WebMark() {
  const t = useT();
  return (
    <Badge tone="info" icon={Globe} title={t('Diese Antwort stützt sich auf Ergebnisse der Websuche. Webinhalte sind nicht lokal geprüft und gelangen nur als Vorschlag mit URL in Akten.', 'This answer relies on web search results. Web content is not checked locally and only reaches files as a proposal with its URL.')}>
      {t('aus dem Web', 'from the web')}
    </Badge>
  );
}

/** Adresse als Link (über `openExternal`) oder, ohne geprüfte http(s)-Adresse, als reiner Text */
function UrlLink({ url, raw, className }: { url: string | null; raw: string; className?: string }) {
  const t = useT();
  if (!url) {
    return <span className={cx('ai-web-url is-dead', className)} title={t('Keine http(s)-Adresse: wird nicht verlinkt', 'No http(s) address: not linked')}>{raw || t('(keine Adresse)', '(no address)')}</span>;
  }
  return (
    <button type="button" className={cx('ai-web-url', className)} title={t(`Im Standardbrowser öffnen: ${url}`, `Open in the default browser: ${url}`)} onClick={() => void openExternal(url)}>
      <span className="ui-truncate">{url}</span>
      <Icon icon={ExternalLink} size="sm" />
    </button>
  );
}

/* ── Suchschritte ─────────────────────────────────────────────────────── */
const STATUS_ICON = { done: Globe, empty: SearchX, error: CircleAlert, pending: CircleDashed } as const;

function ResultRow({ r }: { r: WebResult }) {
  const t = useT();
  return (
    <li className="ai-web-result">
      <span className="ai-web-result-title">{r.title || r.domain || r.rawUrl}</span>
      <span className="ai-web-result-meta">
        {r.domain && <span className="ui-mono">{r.domain}</span>}
        {r.pageAge && <span title={t('Seitenstand laut Suche (Angabe des Anbieters, unverändert)', 'Page date according to the search (provider text, unchanged)')}>{t('Seitenstand', 'Page date')}: {r.pageAge}</span>}
        <span>{t('abgerufen', 'retrieved')} {fmtDateTime(r.retrievedAt)}</span>
      </span>
      <UrlLink url={r.url} raw={r.rawUrl} />
    </li>
  );
}

function SearchStep({ call }: { call: WebSearchCall }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const has = call.results.length > 0;
  return (
    <li className={cx('ai-tool ai-web-step', `is-${call.status}`)}>
      <button type="button" className="ai-tool-head" aria-expanded={has ? open : undefined} disabled={!has} onClick={() => setOpen(!open)}>
        <Icon icon={has ? (open ? ChevronDown : ChevronRight) : STATUS_ICON[call.status]} size="sm" />
        <span className="ai-tool-name">{t('Websuche', 'Web search')}</span>
        <q className="ai-web-query">{call.query ?? t('(Suchanfrage nicht übermittelt)', '(query not transmitted)')}</q>
        <span className="ai-tool-status">{webSearchStatusLabel(call)}</span>
        {call.retrievedAt != null && <time className="ui-faint ui-mono" dateTime={new Date(call.retrievedAt).toISOString()} title={t('Abrufzeit des Ergebnisses', 'Time the result was retrieved')}>{fmtDateTime(call.retrievedAt)}</time>}
      </button>
      {call.status === 'error' && <p className="ai-tool-note is-error">{call.errorText}{call.errorCode && <span className="ui-mono ui-faint"> ({call.errorCode})</span>}</p>}
      {call.status === 'pending' && <p className="ai-tool-note">{t('Das Ergebnis dieser Suche kommt mit der nächsten Antwort derselben Frage.', 'The result of this search arrives with the next answer to the same question.')}</p>}
      {call.status === 'empty' && <p className="ai-tool-note">{t('Die Suche lief, fand aber nichts.', 'The search ran but found nothing.')}</p>}
      {open && has && <ol className="ai-web-results" aria-label={t('Treffer der Suche', 'Search results')}>{call.results.map((r, i) => <ResultRow key={i} r={r} />)}</ol>}
    </li>
  );
}

export function WebSearchSteps({ calls }: { calls: WebSearchCall[] }) {
  const t = useT();
  if (!calls.length) return null;
  return <ol className="ai-tools ai-web-steps" aria-label={t('Websuchen dieser Antwort', 'Web searches of this answer')}>{calls.map((c) => <SearchStep key={c.id} call={c} />)}</ol>;
}

/* ── Webquellen ───────────────────────────────────────────────────────── */
export const webSourceDomId = (messageId: string, n: number) => `ai-web-${messageId}-${n}`;

export function webCiteTitle(s: WebSource | undefined, t: ReturnType<typeof useT>): string | null {
  if (!s) return null;
  return `${t('Webquelle', 'Web source')} W${s.n}: ${s.title || s.domain || s.rawUrl}${s.domain ? ` · ${s.domain}` : ''}${s.retrievedAt != null ? ` · ${t('abgerufen', 'retrieved')} ${fmtDateTime(s.retrievedAt)}` : ''}`;
}

export function WebSources({ sources, convId, messageId, open, onToggle }: { sources: WebSource[]; convId: string; messageId: string; open: boolean; onToggle: () => void }) {
  const t = useT();
  const [propose, setPropose] = useState<WebSource | null>(null);
  if (!sources.length) return null;
  return (
    <div className="ai-sources ai-websources">
      <button type="button" className="ai-sources-head" aria-expanded={open} onClick={onToggle}>
        <Icon icon={open ? ChevronDown : ChevronRight} size="sm" />
        <span>{t('Webquellen', 'Web sources')}</span>
        <Badge tone="info" icon={Globe}>{sources.length}</Badge>
        <span className="ai-websources-note">{t('aus der Websuche, nicht lokal geprüft', 'from web search, not checked locally')}</span>
      </button>
      {open && (
        <ol className="ai-sources-list">
          {sources.map((s) => (
            <li key={s.n} id={webSourceDomId(messageId, s.n)} tabIndex={-1} className="ai-websource">
              <span className="ai-source-n">W{s.n}</span>
              <div className="ai-source-main">
                <span className="ai-source-where">
                  <Icon icon={Globe} size="sm" />
                  <b>{t('Webquelle', 'Web source')}</b>
                  <span className="ai-websource-title">{s.title || s.domain || s.rawUrl}</span>
                  {s.domain && <span className="ui-mono">{s.domain}</span>}
                </span>
                <UrlLink url={s.url} raw={s.rawUrl} />
                {s.citedText && (
                  <figure className="ai-websource-quote">
                    <q>{s.citedText}</q>
                    <figcaption>{t('zitierter Wortlaut laut Suche, nicht lokal geprüft', 'quoted wording according to the search, not checked locally')}</figcaption>
                  </figure>
                )}
                <span className="ai-websource-meta">
                  <span>{t('abgerufen', 'retrieved')} {s.retrievedAt != null ? fmtDateTime(s.retrievedAt) : t('unbekannt', 'unknown')}</span>
                  {s.pageAge && <span>{t('Seitenstand', 'Page date')}: {s.pageAge}</span>}
                  {s.query && <span>{t('Suche', 'Search')}: „{s.query}“</span>}
                </span>
                <span className="ai-websource-actions">
                  <Button
                    size="sm" variant="ai" icon={ClipboardPlus} disabled={!s.url}
                    tooltip={s.url ? t('Legt einen offenen Vorschlag mit dieser URL als Beleg an. Übernommen wird erst in der Prüfliste.', 'Creates a pending proposal with this URL as evidence. It is only accepted in the review list.') : t('Ohne gültige http(s)-Adresse kann die Quelle kein Beleg sein.', 'Without a valid http(s) address the source cannot be evidence.')}
                    onClick={() => setPropose(s)}
                  >
                    {t('Als Vorschlag übernehmen', 'Use as proposal')}
                  </Button>
                </span>
              </div>
            </li>
          ))}
        </ol>
      )}
      {propose && <WebProposalDialog convId={convId} messageId={messageId} source={propose} onClose={() => setPropose(null)} />}
    </div>
  );
}

/** Beleg eines Vorschlags aus der Websuche (Prüfliste): Marke „Webquelle“, Titel, URL, Zitat, Abrufzeit, Seitenstand, Suche */
export function WebEvidenceBlock({ web }: { web: WebEvidence }) {
  const t = useT();
  return (
    <div className="ai-ev is-web">
      <div className="ai-ev-head">
        <Icon icon={Globe} size="sm" />
        <b>{t('Webquelle', 'Web source')}</b>
        <span className="ai-ev-doc">{web.title || web.domain || web.url}</span>
        {web.domain && <span className="ui-mono">{web.domain}</span>}
      </div>
      <UrlLink url={web.url} raw={web.url} />
      {web.citedText
        ? <blockquote className="ai-ev-quote">{web.citedText}</blockquote>
        : <p className="ai-note">{t('(kein zitierter Wortlaut)', '(no quoted wording)')}</p>}
      <p className="ai-websource-meta">
        <span>{t('Webquelle, nicht lokal geprüft', 'Web source, not checked locally')}</span>
        <span>{t('abgerufen', 'retrieved')} {web.retrievedAt != null ? fmtDateTime(web.retrievedAt) : t('unbekannt', 'unknown')}</span>
        {web.pageAge && <span>{t('Seitenstand', 'Page date')}: {web.pageAge}</span>}
        {web.query && <span>{t('Suche', 'Search')}: „{web.query}“</span>}
      </p>
    </div>
  );
}

/* ── Übernahme als Vorschlag ──────────────────────────────────────────── */
type Kind = 'fact' | 'event' | 'entity' | 'relationship';

function WebProposalDialog({ convId, messageId, source, onClose }: { convId: string; messageId: string; source: WebSource; onClose: () => void }) {
  const t = useT();
  const caseId = useSelection((s) => s.activeCaseId);
  const [kind, setKind] = useState<Kind>('fact');
  const [value, setValue] = useState(source.citedText);
  const [category, setCategory] = useState('');
  const [name, setName] = useState('');
  const [entityType, setEntityType] = useState('organization');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [relation, setRelation] = useState<string>('related_to');
  const [rationale, setRationale] = useState('');
  const [toCase, setToCase] = useState(!!caseId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const typeOptions: Option[] = Object.entries(OBJECT_TYPES).map(([id, l]) => ({ value: id, label: t.bi(l) }));
  const relOptions: Option[] = RELATION_TYPES.map((r) => ({ value: r, label: relationLabel(r), description: r }));
  const ready = kind === 'entity' ? !!name.trim() : kind === 'relationship' ? !!from.trim() && !!to.trim() : !!value.trim();

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await proposeFromWeb({
        convId, messageId, source: source.n, kind,
        ...(kind === 'fact' || kind === 'event' ? { value: value.trim(), ...(category.trim() ? { category: category.trim() } : {}) } : {}),
        ...(kind === 'entity' ? { name: name.trim(), entityType } : {}),
        ...(kind === 'relationship' ? { from: from.trim(), to: to.trim(), relation } : {}),
        ...(rationale.trim() ? { rationale: rationale.trim() } : {}),
        caseId: toCase ? caseId : null,
      });
      onClose();
      toast('ok', t('In der Prüfliste; Übernahme dort einzeln.', 'In the review list; accept it there individually.'), { label: t('Prüfliste öffnen', 'Open review list'), run: () => openAiTab('proposals') });
    } catch (e) {
      setError(toAiError(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('Webquelle als Vorschlag übernehmen', 'Use web source as proposal')} icon={ClipboardPlus} size="md" onClose={onClose}
      description={t('Es entsteht nur ein offener Vorschlag mit der URL als Beleg. In die Akte gelangt er erst, wenn du ihn in der Prüfliste übernimmst.', 'Only a pending proposal with the URL as evidence is created. It reaches the file only when you accept it in the review list.')}
      footer={
        <>
          <span className="ui-spacer" />
          <Button onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button>
          <Button variant="ai" icon={ClipboardPlus} loading={busy} disabled={!ready} onClick={() => void submit()}>{t('Vorschlag anlegen', 'Create proposal')}</Button>
        </>
      }
    >
      <form className="ai-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="ai-web-origin">
          <Icon icon={Globe} size="sm" />
          <div>
            <b>W{source.n} · {source.title || source.domain || source.rawUrl}</b>
            <UrlLink url={source.url} raw={source.rawUrl} />
            <small>{t('abgerufen', 'retrieved')} {source.retrievedAt != null ? fmtDateTime(source.retrievedAt) : t('unbekannt', 'unknown')}{source.pageAge ? ` · ${t('Seitenstand', 'page date')}: ${source.pageAge}` : ''}</small>
          </div>
        </div>
        <Segmented<Kind>
          size="sm" label={t('Art des Vorschlags', 'Kind of proposal')} value={kind} onChange={setKind}
          options={[
            { value: 'fact', label: t('Aussage', 'Statement') }, { value: 'event', label: t('Ereignis', 'Event') },
            { value: 'entity', label: t('Objekt', 'Object') }, { value: 'relationship', label: t('Beziehung', 'Relationship') },
          ]}
        />
        {(kind === 'fact' || kind === 'event') && (
          <>
            <Field label={kind === 'fact' ? t('Aussage', 'Statement') : t('Ereignis', 'Event')} required hint={t('Vorbelegt mit dem zitierten Wortlaut der Suche; bitte prüfen und kürzen.', 'Prefilled with the quoted wording from the search; please check and shorten.')}>
              {(a) => <TextArea {...a} value={value} onChange={setValue} rows={4} maxLength={1000} data-autofocus="" />}
            </Field>
            <Field label={t('Art der Aussage (optional)', 'Kind of statement (optional)')} hint={t('Leer: „web“.', 'Empty: “web”.')}>
              {(a) => <TextInput {...a} value={category} onChange={setCategory} maxLength={80} />}
            </Field>
          </>
        )}
        {kind === 'entity' && (
          <div className="ai-form-grid">
            <Field label={t('Name', 'Name')} required>{(a) => <TextInput {...a} value={name} onChange={setName} maxLength={300} data-autofocus="" />}</Field>
            <Field label={t('Objekttyp', 'Object type')}>{(a) => <Select {...a} label={t('Objekttyp', 'Object type')} options={typeOptions} value={entityType} onChange={setEntityType} />}</Field>
          </div>
        )}
        {kind === 'relationship' && (
          <div className="ai-form-grid">
            <Field label={t('Von (Name)', 'From (name)')} required>{(a) => <TextInput {...a} value={from} onChange={setFrom} maxLength={300} data-autofocus="" />}</Field>
            <Field label={t('Art der Beziehung', 'Relationship type')}>{(a) => <Select {...a} label={t('Art der Beziehung', 'Relationship type')} options={relOptions} value={relation} onChange={setRelation} />}</Field>
            <Field label={t('Nach (Name)', 'To (name)')} required hint={t('Die Objekte wählst du bei der Übernahme in der Prüfliste.', 'You pick the objects when accepting in the review list.')}>{(a) => <TextInput {...a} value={to} onChange={setTo} maxLength={300} />}</Field>
          </div>
        )}
        <Field label={t('Begründung (optional)', 'Rationale (optional)')} hint={t('Leer: Titel, Domain und Abrufzeit der Webquelle.', 'Empty: title, domain and retrieval time of the web source.')}>
          {(a) => <TextArea {...a} value={rationale} onChange={setRationale} rows={2} maxLength={600} />}
        </Field>
        <Switch checked={toCase && !!caseId} disabled={!caseId} onChange={setToCase} label={t('Dem aktiven Fall zuordnen', 'Assign to the active case')} hint={caseId ? undefined : t('Kein Fall aktiv.', 'No case active.')} />
        {error && <p className="ai-note is-warn" role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}
