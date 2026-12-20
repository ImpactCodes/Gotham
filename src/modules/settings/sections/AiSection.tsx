/**
 * Claude AI: Schlüssel (gleiches Verfahren wie im Arbeitsbereich GOTHAM AI: Passwortfeld, nur `secrets.set`, Anzeige der
 * letzten vier Zeichen), kostenloser Verbindungstest, Verhalten beim Senden, Modelle. Modellzuweisung und Preise bleiben im
 * Arbeitsbereich GOTHAM AI, weil sie die Modellliste der API brauchen.
 */
import { useEffect, useMemo, useState } from 'react';
import { BrainCircuit, KeyRound } from 'lucide-react';
import { runCommand } from '@/core/actions';
import { fmtUsd } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { Badge, Button, ErrorState, LoadingState, NumberInput, TextArea } from '@/ui';
import {
  assignment, DEFAULT_WEB_MAX_USES, MAX_BLOCKED_DOMAINS, MAX_WEB_MAX_USES, MODES, priceLabel, priceOf, setWebSearchPrice, setWebSearchSettings, toAiError, useModels,
  WEB_SEARCH_PRICE_DATE, WEB_SEARCH_USD_PER_SEARCH, webSearchPrice, webSearchSettings, type AiMode,
} from '@/modules/ai/logic';
import { useSourceList } from '@/modules/datasources/logic';
import { CheckButton, HealthMark } from '@/modules/datasources/present';
import { SecretDialog, SecretState, useSecrets } from '@/modules/datasources/Secrets';
import { Group, NumberRow, Result, Row, SegRow, SwitchRow } from '../parts';

const AI_SECRET = 'anthropic';

function KeyRow() {
  const t = useT();
  const secrets = useSecrets();
  const { sources } = useSourceList();
  const [open, setOpen] = useState(false);
  const row = secrets.data?.find((s) => s.name === AI_SECRET);
  const source = sources.find((s) => s.id === AI_SECRET);
  return (
    <Row label={t('Anthropic-API-Schlüssel', 'Anthropic API key')} hint={t('Liegt im Windows-Anmeldespeicher und geht nur an api.anthropic.com. Der Test lädt die Modellliste: keine Modellausgabe, keine Kosten.', 'Kept in the Windows Credential Manager and only sent to api.anthropic.com. The test loads the model list: no model output, no cost.')}>
      {secrets.error ? <ErrorState compact title={t('Status nicht lesbar', 'Status not readable')} detail={secrets.error} onRetry={secrets.reload} />
        : !row ? <LoadingState compact />
        : (
          <>
            <SecretState row={row} />
            <Button size="sm" icon={KeyRound} onClick={() => setOpen(true)}>{row.present ? t('Ändern …', 'Change …') : t('Eintragen …', 'Enter …')}</Button>
            {source && <HealthMark health={source.health} />}
            {source && row.present && <CheckButton source={source} label={t('Verbindung testen (kostenlos)', 'Test connection (free)')} />}
          </>
        )}
      {open && <SecretDialog name={AI_SECRET} onClose={() => setOpen(false)} />}
    </Row>
  );
}

function Models() {
  const t = useT();
  useModels((s) => s.loadedAt);
  useSetting('ai.model.fast'); useSetting('ai.model.standard'); useSetting('ai.model.deep'); useSetting('ai.prices');
  const state: Record<string, string> = { ok: t('verfügbar', 'available'), deprecated: t('abgekündigt', 'deprecated'), unavailable: t('nicht verfügbar', 'not available'), retired: t('abgeschaltet', 'retired'), unverified: t('ungeprüft', 'unverified') };
  return (
    <table className="set-table">
      <thead><tr><th>{t('Modus', 'Mode')}</th><th>{t('Modell', 'Model')}</th><th>{t('Laut Modellliste', 'Per model list')}</th><th>{t('Preis (USD je 1 Mio. Tokens)', 'Price (USD per 1M tokens)')}</th></tr></thead>
      <tbody>
        {MODES.map((m) => {
          const a = assignment(m.id as AiMode);
          const price = priceOf(a.modelId);
          return (
            <tr key={m.id}>
              <td><b>{t.bi(m)}</b><br /><span className="is-dim">{t.bi(m.use)}</span></td>
              <td className="is-mono">{a.modelId}{a.isDefault && <> <Badge>{t('Vorschlag', 'suggestion')}</Badge></>}</td>
              <td><Badge tone={a.availability === 'ok' ? 'accent' : a.availability === 'unverified' ? 'neutral' : 'warn'}>{state[a.availability] ?? a.availability}</Badge></td>
              <td className={price ? undefined : 'is-dim'}>{priceLabel(price)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/* ── Websuche ─────────────────────────────────────────────────────────── */
const isoDay = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
};

/** Gesperrte Domains: eine je Zeile; gespeichert wird nur eine vollständig gültige Liste (sonst Fehler je Zeile) */
function BlockedDomains() {
  const t = useT();
  const stored = useSetting('ai.webSearch.blockedDomains');
  const current = useMemo(() => webSearchSettings(), [stored]); // eslint-disable-line react-hooks/exhaustive-deps
  const initial = useMemo(() => [...current.blockedDomains, ...current.invalidDomains.map((d) => d.entry)].join('\n'), [current]);
  const [text, setText] = useState(initial);
  const [errors, setErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  useEffect(() => { setText(initial); }, [initial]);
  const dirty = text.trim() !== initial.trim();
  const save = () => {
    setSaved(false);
    try {
      setWebSearchSettings({ blockedDomains: text.split(/\r?\n/) });
      setErrors([]);
      setSaved(true);
    } catch (e) {
      const detail = (e as { detail?: { invalid?: unknown } }).detail;
      setErrors(Array.isArray(detail?.invalid) ? detail.invalid.map(String) : [toAiError(e).message]);
    }
  };
  return (
    <Row
      stacked label={t('Gesperrte Domains', 'Blocked domains')}
      hint={t(`Eine Domain je Zeile, ohne https:// (z. B. example.com oder example.com/pfad). Diese Seiten liefert die Websuche nie. Höchstens ${MAX_BLOCKED_DOMAINS}. Eine Liste erlaubter Domains gibt es bewusst nicht.`, `One domain per line, without https:// (e.g. example.com or example.com/path). Web search never returns these sites. At most ${MAX_BLOCKED_DOMAINS}. There is deliberately no list of allowed domains.`)}
    >
      <div className="set-websearch-domains">
        <TextArea
          aria-label={t('Gesperrte Domains, eine je Zeile', 'Blocked domains, one per line')} mono rows={5} value={text} spellCheck={false}
          onChange={(v) => { setText(v); setSaved(false); }}
        />
        <div className="set-websearch-actions">
          <Button size="sm" variant="primary" disabled={!dirty} onClick={save}>{t('Liste speichern', 'Save list')}</Button>
          {dirty && <Button size="sm" variant="ghost" onClick={() => { setText(initial); setErrors([]); }}>{t('Verwerfen', 'Discard')}</Button>}
          <span className="ui-dim">{t(`${current.blockedDomains.length} gültig gespeichert`, `${current.blockedDomains.length} valid stored`)}</span>
        </div>
        {errors.length > 0 && (
          <>
            <Result tone="error">{t('Nicht gespeichert, bitte korrigieren:', 'Not saved, please correct:')}</Result>
            <ul className="set-websearch-errors is-error">{errors.map((e, i) => <li key={i} className="ui-mono">{e}</li>)}</ul>
          </>
        )}
        {!errors.length && current.invalidDomains.length > 0 && !dirty && (
          <>
            <Result tone="warn">{t('Gespeicherte Einträge, die nicht gesendet werden:', 'Stored entries that are not sent:')}</Result>
            <ul className="set-websearch-errors">{current.invalidDomains.map((d, i) => <li key={i}><span className="ui-mono">{d.entry}</span>: {d.reason}</li>)}</ul>
          </>
        )}
        {saved && !errors.length && <Result tone="ok">{t('Gespeichert. Gilt ab der nächsten Frage mit Websuche.', 'Saved. Applies from the next question with web search.')}</Result>}
      </div>
    </Row>
  );
}

/** Preis je Suche: Tabelle (Preisseite) oder eigener Eintrag */
function SearchPrice() {
  const t = useT();
  const own = useSetting('ai.webSearch.usdPerSearch');
  const price = useMemo(() => webSearchPrice(), [own]); // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState<number | null>(own);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setDraft(own); }, [own]);
  const apply = (v: number | null) => {
    try { setWebSearchPrice(v); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <Row
      label={t('Preis je Suche', 'Price per search')}
      hint={price.source === 'user'
        ? t(`Eigener Eintrag. Laut Preisseite ${fmtUsd(WEB_SEARCH_USD_PER_SEARCH)} je Suche (Stand ${isoDay(WEB_SEARCH_PRICE_DATE)}). Fehlgeschlagene Suchen kosten nichts.`, `Own entry. Per the pricing page ${fmtUsd(WEB_SEARCH_USD_PER_SEARCH)} per search (as of ${WEB_SEARCH_PRICE_DATE}). Failed searches are free.`)
        : t(`Laut Preisseite der Claude-API ${fmtUsd(WEB_SEARCH_USD_PER_SEARCH)} je Suche (10 USD je 1.000 Suchen, Stand ${isoDay(WEB_SEARCH_PRICE_DATE)}). Fehlgeschlagene Suchen kosten nichts. Ein eigener Wert hat Vorrang.`, `Per the Claude API pricing page ${fmtUsd(WEB_SEARCH_USD_PER_SEARCH)} per search (10 USD per 1,000 searches, as of ${WEB_SEARCH_PRICE_DATE}). Failed searches are free. An own value takes precedence.`)}
      reset={own != null ? <Button size="sm" variant="ghost" onClick={() => apply(null)}>{t('Preisseite verwenden', 'Use pricing page')}</Button> : undefined}
    >
      <Badge tone={price.source === 'user' ? 'warn' : 'neutral'}>{fmtUsd(price.usdPerSearch)} · {price.source === 'user' ? t('eigener Eintrag', 'own entry') : t('Preisseite', 'pricing page')}</Badge>
      <NumberInput className="set-number" aria-label={t('Eigener Preis je Suche in USD', 'Own price per search in USD')} value={draft} min={0} max={10} step={0.001} unit="USD" onChange={setDraft} />
      <Button size="sm" disabled={draft == null || draft === own} onClick={() => apply(draft)}>{t('Übernehmen', 'Apply')}</Button>
      {error && <Result tone="error">{error}</Result>}
    </Row>
  );
}

function WebSearchGroup() {
  const t = useT();
  return (
    <Group
      title={t('Websuche', 'Web search')}
      note={t('GOTHAM AI sucht nur im Web, wenn du es für eine einzelne Frage im Umfangsdialog erlaubst (Standard aus, nie im Hintergrund). Erlaubt sind Organisationen, Behörden, Unternehmen, Ereignisse, Orte, Projekte und Personen des öffentlichen Lebens in ihrer dokumentierten Rolle; keine Suchen über Privatpersonen. Webinhalte gelangen nur als Vorschlag mit URL in Akten.', 'GOTHAM AI only searches the web when you allow it for a single question in the scope dialog (off by default, never in the background). Allowed are organisations, authorities, companies, events, places, projects and public figures in their documented role; no searches about private individuals. Web content only reaches files as a proposal with its URL.')}
    >
      <NumberRow
        k="ai.webSearch.maxUses" label={t('Höchstzahl der Suchen je Frage', 'Maximum searches per question')} min={1} max={MAX_WEB_MAX_USES}
        hint={t(`1 bis ${MAX_WEB_MAX_USES}, Standard ${DEFAULT_WEB_MAX_USES}. Bestimmt die Kostenobergrenze stark: Jede mögliche Suche kostet ihren Preis und bringt rund 12.000 Eingabe-Tokens Rücklage, dazu erneutes Lesen der Anfrage nach jeder Suche.`, `1 to ${MAX_WEB_MAX_USES}, default ${DEFAULT_WEB_MAX_USES}. Strongly affects the cost upper bound: every possible search costs its price and adds about 12,000 input tokens of reserve, plus re-reading the request after each search.`)}
      />
      <SearchPrice />
      <BlockedDomains />
    </Group>
  );
}

export default function AiSection() {
  const t = useT();
  return (
    <>
      <Group title={t('Zugang', 'Access')}>
        <KeyRow />
        <SwitchRow k="ai.enabled" label={t('GOTHAM AI aktiv', 'GOTHAM AI active')} hint={t('Aus: Es verlässt keine Anfrage die Anwendung.', 'Off: no request leaves the application.')} />
        <SwitchRow k="ai.offline" label={t('Offline-Modus', 'Offline mode')} hint={t('Nur lokale Funktionen; gespeicherte Antworten bleiben lesbar, nichts geht an Claude.', 'Local functions only; stored answers stay readable, nothing goes to Claude.')} />
      </Group>

      <Group title={t('Senden', 'Sending')} note={t('Eigene Inhalte (Fälle, Dokumente, Objekte) gehen nie ohne sichtbaren Umfang und Bestätigung hinaus, auch wenn die Bestätigung unten aus ist.', 'Own content (cases, documents, objects) never leaves without a visible scope and confirmation, even with the confirmation below switched off.')}>
        <SwitchRow k="ai.confirmBeforeSend" label={t('Vor jedem Senden den Umfang bestätigen', 'Confirm the scope before every send')} />
        <SegRow k="ai.defaultMode" label={t('Standardmodus', 'Default mode')} options={MODES.map((m) => ({ value: m.id, label: t.bi(m), title: t.bi(m.use) }))} />
        <SwitchRow k="ai.background" label={t('Kostenpflichtige Hintergrundanalysen', 'Paid background analyses')} hint={t('Erlaubt KI-Briefings der Watchlists. Mit Bestätigung vor dem Senden öffnet sich GOTHAM AI nur mit der vorbereiteten Frage.', 'Allows AI briefings of watchlists. With confirmation before sending, GOTHAM AI only opens with the prepared question.')} />
        <SwitchRow k="ai.promptCaching" label={t('Prompt Caching', 'Prompt caching')} hint={t('Wiederholte Anfänge günstiger; die Kostenobergrenze rechnet mit dem Schreibpreis des Caches.', 'Repeated prefixes cheaper; the cost upper bound uses the cache write price.')} />
        <SwitchRow k="ai.allowUnknownPrice" label={t('Modelle ohne bekannten Preis zulassen', 'Allow models without a known price')} hint={t('Dann gelten statt der Dollarbudgets die Tokenbudgets im Bereich API-Verbrauch.', 'Then the token budgets in the API usage section apply instead of the dollar budgets.')} />
      </Group>

      <WebSearchGroup />

      <Group title={t('Werkzeuge und Wiederholungen', 'Tools and retries')}>
        <SwitchRow k="ai.strictTools" label={t('Strenge Werkzeugschemata', 'Strict tool schemas')} hint={t('Nur abschalten, wenn ein Konto strenge Schemata ablehnt. Eingaben prüft die App ohnehin selbst.', 'Only switch off if an account rejects strict schemas. The app validates inputs itself anyway.')} />
        <NumberRow k="ai.maxToolRounds" label={t('Werkzeugrunden je Frage', 'Tool rounds per question')} min={1} max={12} hint={t('Jede Runde ist ein weiterer kostenpflichtiger Aufruf und wird einzeln gegen das Budget geprüft.', 'Every round is another paid request and is checked against the budget individually.')} />
        <NumberRow k="ai.maxRetries" label={t('Wiederholungen bei vorübergehenden Fehlern', 'Retries on temporary errors')} min={0} max={3} hint={t('Nur bei Abruflimit, Überlastung, Serverfehler, Zeitüberschreitung oder Netzausfall, mit wachsender Wartezeit.', 'Only on rate limit, overload, server error, timeout or network failure, with increasing wait.')} />
      </Group>

      <Group title={t('Modelle', 'Models')} actions={<Button size="sm" icon={BrainCircuit} onClick={() => runCommand('ai.usage')}>{t('Zuweisen und Preise im Arbeitsbereich GOTHAM AI', 'Assign and prices in the GOTHAM AI workspace')}</Button>}>
        <Models />
      </Group>
    </>
  );
}
