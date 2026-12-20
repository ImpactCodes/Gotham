/**
 * Zustände, in denen nicht gesendet werden kann, jeweils mit dem nächsten sinnvollen Schritt (Anforderung 38: verständlicher
 * Einrichtungsdialog), dazu die Dialoge für Schlüssel und eigenen Preis.
 *
 * Schlüssel: Der Nutzer trägt ihn selbst ein. Das Feld ist ein Passwortfeld, der Wert geht nur an `secrets.set` (über
 * `setSecret`) und wird danach sofort aus dem Zustand gelöscht. Angezeigt werden nur die letzten vier Zeichen laut
 * `secrets.status`.
 */
import { useEffect, useState } from 'react';
import { CircleDollarSign, KeyRound, PlugZap, Power, ShieldCheck, Trash2, WifiOff } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtUsd } from '@/core/format';
import { useT } from '@/core/i18n';
import { setSetting, useSetting } from '@/core/settings';
import { deleteSecret, setSecret, setSourceEnabled } from '@/core/source';
import { openView, toast, toastError } from '@/core/store';
import { BlockedState, Button, confirmDialog, Dialog, ErrorState, Field, NumberInput, OfflineState, SetupNotice } from '@/ui';
import { allowUnknownPrice, assignment, priceLabel, priceOf, PRICE_TABLE, PRICE_TABLE_SOURCE, setPrice, testConnection, useModels, type AiMode } from './logic';
import { useBudgetLive } from './parts';
import { showKeyDialog, useAccess, useAiUi, type AccessView } from './state';

const AI_SECRET = 'anthropic';
const KEYS_URL = 'https://console.anthropic.com/settings/keys';

/** Öffnet den Arbeitsbereich auf einem Reiter (Modelle, Budget, Verbrauch). */
export const openAiTab = (tab: 'chat' | 'proposals' | 'usage') => { useAiUi.setState({ tab }); openView('ai'); };

/* ── Zugang ───────────────────────────────────────────────────────────── */
export function AccessNotice({ access, compact }: { access: AccessView; compact?: boolean }) {
  const t = useT();
  switch (access.state) {
    case 'loading': case 'ready': return null;
    case 'error':
      return <ErrorState compact={compact} title={t('Zugangsstatus nicht lesbar', 'Access status not readable')} detail={access.error ?? undefined} onRetry={access.reload} />;
    case 'disabled':
      return (
        <BlockedState
          compact={compact} icon={Power} title={t('GOTHAM AI ist ausgeschaltet', 'GOTHAM AI is switched off')}
          detail={t('In den Einstellungen deaktiviert. Es wird nichts an Claude gesendet.', 'Disabled in settings. Nothing is sent to Claude.')}
          actions={<Button size={compact ? 'sm' : 'md'} variant="ai" icon={Power} onClick={() => setSetting('ai.enabled', true)}>{t('Einschalten', 'Switch on')}</Button>}
        />
      );
    case 'offline_mode':
      return (
        <OfflineState
          compact={compact} icon={WifiOff} title={t('Offline-Modus', 'Offline mode')}
          detail={t('Es wird nichts an Claude gesendet. Lokale Suche, Dokumente und gespeicherte Antworten bleiben nutzbar.', 'Nothing is sent to Claude. Local search, documents and stored answers stay usable.')}
          actions={<Button size={compact ? 'sm' : 'md'} onClick={() => setSetting('ai.offline', false)}>{t('Offline-Modus beenden', 'Leave offline mode')}</Button>}
        />
      );
    case 'source_disabled':
      return (
        <BlockedState
          compact={compact} icon={PlugZap} title={t('Quelle abgeschaltet', 'Source switched off')}
          detail={t('„Anthropic Claude API“ ist im Quellenmanager abgeschaltet.', '“Anthropic Claude API” is switched off in the source manager.')}
          actions={<Button size={compact ? 'sm' : 'md'} onClick={() => void setSourceEnabled(AI_SECRET, true).catch((e) => toastError(t('Nicht eingeschaltet', 'Not switched on'), e))}>{t('Quelle einschalten', 'Switch source on')}</Button>}
        />
      );
    case 'missing_key':
      return (
        <SetupNotice
          compact={compact}
          title={t('Für GOTHAM AI fehlt der Anthropic-API-Schlüssel', 'GOTHAM AI needs an Anthropic API key')}
          provider="Anthropic (Claude API)"
          cost={t('kostenpflichtig nach Verbrauch; Tages- und Monatsbudget sperren vor dem Senden', 'billed by usage; daily and monthly budgets block before sending')}
          steps={[
            t('Bei Anthropic einen API-Schlüssel anlegen.', 'Create an API key at Anthropic.'),
            t('Hier eintragen. Er liegt danach im Schlüsselspeicher von Windows; die Oberfläche kann ihn nicht mehr lesen.', 'Enter it here. It is then kept in the Windows credential store; the interface can no longer read it.'),
            t('Vor jeder Übermittlung eigener Inhalte zeigt GOTHAM AI den genauen Umfang und wartet auf deine Bestätigung.', 'Before any of your own content is sent, GOTHAM AI shows the exact scope and waits for your confirmation.'),
          ]}
          onSetup={() => showKeyDialog(true)}
          onDocs={() => void openExternal(KEYS_URL)}
        />
      );
  }
}

/**
 * Sperren, die erst beim Senden greifen würden: Modell nicht verfügbar, Preis unbekannt, Budget erschöpft. Werden vorher
 * gezeigt, damit niemand eine Frage schreibt, die dann nicht hinausgeht.
 */
export function SendBlockers({ mode, compact }: { mode: AiMode; compact?: boolean }) {
  const t = useT();
  useModels((s) => s.loadedAt);
  useSetting('ai.prices');
  useSetting(`ai.model.${mode}`);
  useSetting('ai.allowUnknownPrice');
  const { state } = useBudgetLive();
  const a = assignment(mode);
  const price = priceOf(a.modelId);
  const out: React.ReactNode[] = [];
  const size = compact ? 'sm' : 'md';
  if (a.availability === 'unavailable' || a.availability === 'retired') {
    out.push(
      <BlockedState
        key="model" compact icon={PlugZap} title={t('Modell auswählen', 'Choose a model')}
        detail={t(`„${a.modelId}“ steht nicht (mehr) in der Modellliste dieses Kontos. Es wird nie still ein anderes Modell genommen.`, `“${a.modelId}” is not (or no longer) in this account's model list. No other model is ever used silently.`)}
        actions={<Button size={size} onClick={() => openAiTab('usage')}>{t('Modell zuweisen', 'Assign model')}</Button>}
      />,
    );
  }
  if (!price && !allowUnknownPrice()) {
    out.push(
      <BlockedState
        key="price" compact icon={CircleDollarSign} title={t('Preis unbekannt', 'Price unknown')}
        detail={t(`Für „${a.modelId}“ ist kein Preis hinterlegt. Ohne Preis lässt sich das Budget nicht einhalten, deshalb wird nicht gesendet.`, `No price is stored for “${a.modelId}”. Without a price the budget cannot be enforced, so nothing is sent.`)}
        actions={<Button size={size} onClick={() => useAiUi.setState({ priceDialog: a.modelId })}>{t('Preis eintragen', 'Enter price')}</Button>}
      />,
    );
  }
  if (state?.blocked === 'day' || state?.blocked === 'month') {
    const p = state.blocked === 'day' ? state.day : state.month;
    out.push(
      <BlockedState
        key="budget" compact icon={CircleDollarSign}
        title={state.blocked === 'day' ? t('Tagesbudget erreicht', 'Daily budget reached') : t('Monatsbudget erreicht', 'Monthly budget reached')}
        detail={t(`${fmtUsd(p.spentUsd)} von ${fmtUsd(p.limitUsd)} verbraucht. Bis zur Anhebung oder zum nächsten ${state.blocked === 'day' ? 'Tag' : 'Monat'} wird nichts gesendet.`, `${fmtUsd(p.spentUsd)} of ${fmtUsd(p.limitUsd)} used. Nothing is sent until the limit is raised or the next ${state.blocked === 'day' ? 'day' : 'month'} begins.`)}
        actions={<Button size={size} onClick={() => openAiTab('usage')}>{t('Budget ansehen', 'View budget')}</Button>}
      />,
    );
  }
  return out.length ? <div className="ai-blockers">{out}</div> : null;
}

/* ── Schlüssel ────────────────────────────────────────────────────────── */
export function KeyDialog() {
  const open = useAiUi((s) => s.keyDialog);
  return open ? <KeyDialogBody /> : null;
}

function KeyDialogBody() {
  const t = useT();
  const access = useAccess();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<null | 'save' | 'test' | 'delete'>(null);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const present = !!access.keyPresent;
  const close = () => { setValue(''); showKeyDialog(false); };
  // Der eingegebene Wert verlässt das Feld nur Richtung Kern und wird sofort verworfen
  useEffect(() => () => setValue(''), []);
  const looksRight = !value || /^sk-ant-[A-Za-z0-9_-]{8,}$/.test(value.trim());

  const save = async () => {
    const v = value.trim();
    if (!v) return;
    setBusy('save');
    try {
      await setSecret(AI_SECRET, v);
      setValue('');
      setTest(null);
      toast('ok', t('Schlüssel im Schlüsselspeicher abgelegt.', 'Key stored in the credential store.'));
    } catch (e) {
      toastError(t('Schlüssel nicht gespeichert', 'Key not saved'), e);
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    if (!(await confirmDialog({ title: t('Schlüssel entfernen?', 'Remove key?'), text: t('GOTHAM AI sendet danach nichts mehr, bis wieder ein Schlüssel eingetragen ist.', 'GOTHAM AI sends nothing afterwards until a key is entered again.'), confirm: t('Entfernen', 'Remove'), danger: true }))) return;
    setBusy('delete');
    try { await deleteSecret(AI_SECRET); setTest(null); } catch (e) { toastError(t('Nicht entfernt', 'Not removed'), e); } finally { setBusy(null); }
  };
  const runTest = async () => {
    setBusy('test');
    try { setTest(await testConnection()); } finally { setBusy(null); }
  };

  return (
    <Dialog
      title={t('Anthropic-API-Schlüssel', 'Anthropic API key')} icon={KeyRound} size="md" onClose={close}
      description={t('Der Schlüssel wird im Windows-Schlüsselspeicher abgelegt und nur im lokalen Kern für api.anthropic.com eingesetzt. Die Oberfläche zeigt ihn nie wieder an.', 'The key is kept in the Windows credential store and only inserted by the local core for api.anthropic.com. The interface never shows it again.')}
      footer={
        <>
          {present && <Button variant="danger" icon={Trash2} loading={busy === 'delete'} onClick={() => void remove()}>{t('Schlüssel entfernen', 'Remove key')}</Button>}
          <span className="ui-spacer" />
          <Button onClick={close}>{t('Schließen', 'Close')}</Button>
          <Button variant="primary" icon={ShieldCheck} disabled={!value.trim()} loading={busy === 'save'} onClick={() => void save()}>{present ? t('Ersetzen', 'Replace') : t('Speichern', 'Save')}</Button>
        </>
      }
    >
      <div className="ai-form">
        <p className="ai-keystate" role="status">
          {access.keyPresent === null ? t('Status wird gelesen …', 'Reading status …')
            : present ? <>{t('Hinterlegt', 'Stored')}: <span className="ui-mono">{access.hint ? `…${access.hint}` : t('(ohne Endung)', '(no hint)')}</span></>
              : t('Kein Schlüssel hinterlegt.', 'No key stored.')}
        </p>
        <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <Field label={present ? t('Neuer Schlüssel', 'New key') : t('Schlüssel', 'Key')} hint={looksRight ? t('Wird nicht angezeigt und nicht in Dateien geschrieben.', 'Not shown and not written to files.') : undefined} error={looksRight ? null : t('Sieht nicht wie ein Anthropic-Schlüssel aus (beginnt mit sk-ant-). Speichern ist trotzdem möglich.', 'Does not look like an Anthropic key (starts with sk-ant-). You can still save it.')}>
            {(a) => (
              <input
                {...a} type="password" className="ui-input is-mono" value={value} onChange={(e) => setValue(e.target.value)}
                autoComplete="off" spellCheck={false} data-autofocus="" placeholder="sk-ant-…" aria-label={t('Anthropic-API-Schlüssel', 'Anthropic API key')}
              />
            )}
          </Field>
        </form>
        <div className="ai-form-row">
          <Button icon={PlugZap} disabled={!present} loading={busy === 'test'} onClick={() => void runTest()} tooltip={t('Lädt die Modellliste der API. Erzeugt keine Modellausgabe und kostet nichts.', 'Loads the API model list. Produces no model output and costs nothing.')}>
            {t('Verbindung testen (kostenlos)', 'Test connection (free)')}
          </Button>
          <Button variant="ghost" onClick={() => void openExternal(KEYS_URL)}>{t('Schlüssel bei Anthropic anlegen', 'Create key at Anthropic')}</Button>
        </div>
        {test && <p className={test.ok ? 'ai-note is-ok' : 'ai-note is-warn'} role="status">{test.message}</p>}
      </div>
    </Dialog>
  );
}

/* ── Eigener Preis ────────────────────────────────────────────────────── */
export function PriceDialog() {
  const model = useAiUi((s) => s.priceDialog);
  return model ? <PriceDialogBody model={model} /> : null;
}

function PriceDialogBody({ model }: { model: string }) {
  const t = useT();
  useSetting('ai.prices');
  const current = priceOf(model);
  const table = Object.hasOwn(PRICE_TABLE, model) ? PRICE_TABLE[model] : null;
  const [inp, setIn] = useState<number | null>(current?.source === 'user' ? current.in : null);
  const [out, setOut] = useState<number | null>(current?.source === 'user' ? current.out : null);
  const [cr, setCr] = useState<number | null>(current?.source === 'user' ? current.cacheRead : null);
  const [cw, setCw] = useState<number | null>(current?.source === 'user' ? current.cacheWrite : null);
  const close = () => useAiUi.setState({ priceDialog: null });
  const save = () => {
    if (inp == null || out == null) return;
    try {
      setPrice(model, { in: inp, out, ...(cr != null ? { cacheRead: cr } : {}), ...(cw != null ? { cacheWrite: cw } : {}) });
      toast('ok', t(`Eigener Preis für ${model} gespeichert.`, `Own price for ${model} saved.`));
      close();
    } catch (e) { toastError(t('Preis nicht gespeichert', 'Price not saved'), e); }
  };
  return (
    <Dialog
      title={t('Preis eines Modells', 'Model price')} icon={CircleDollarSign} onClose={close}
      description={<>{t('Beträge in USD je 1 Mio. Tokens. Ein eigener Eintrag gilt vor der gepflegten Tabelle.', 'Amounts in USD per 1M tokens. An own entry takes precedence over the maintained table.')} <span className="ui-mono">{model}</span></>}
      footer={
        <>
          {current?.source === 'user' && <Button variant="ghost" onClick={() => { setPrice(model, null); close(); }}>{t('Eigenen Preis entfernen', 'Remove own price')}</Button>}
          <span className="ui-spacer" />
          <Button onClick={close}>{t('Abbrechen', 'Cancel')}</Button>
          <Button variant="primary" disabled={inp == null || out == null} onClick={save}>{t('Speichern', 'Save')}</Button>
        </>
      }
    >
      <div className="ai-form">
        <p className="ai-note">
          {t('Derzeit', 'Currently')}: {priceLabel(current)}
          {table ? ` · ${t('Tabelle', 'Table')}: ${PRICE_TABLE_SOURCE}` : ` · ${t('nicht in der Tabelle', 'not in the table')}`}
        </p>
        <div className="ai-form-grid">
          <Field label={t('Eingabe', 'Input')} required>{(a) => <NumberInput {...a} value={inp} onChange={setIn} min={0} max={100000} step={0.1} unit="USD" />}</Field>
          <Field label={t('Ausgabe', 'Output')} required>{(a) => <NumberInput {...a} value={out} onChange={setOut} min={0} max={100000} step={0.1} unit="USD" />}</Field>
          <Field label={t('Cache lesen', 'Cache read')} hint={t('leer: Anteil gilt als unbekannt', 'empty: treated as unknown')}>{(a) => <NumberInput {...a} value={cr} onChange={setCr} min={0} max={100000} step={0.01} unit="USD" />}</Field>
          <Field label={t('Cache schreiben', 'Cache write')} hint={t('leer: Anteil gilt als unbekannt', 'empty: treated as unknown')}>{(a) => <NumberInput {...a} value={cw} onChange={setCw} min={0} max={100000} step={0.01} unit="USD" />}</Field>
        </div>
        <p className="ai-note">{t('Die Preise stehen bei Anthropic auf der Preisseite. Ohne Preis wird nicht gesendet, solange Modelle ohne Preis nicht ausdrücklich freigegeben sind.', 'Prices are listed on Anthropic\'s pricing page. Without a price nothing is sent unless models without a price are explicitly allowed.')}</p>
      </div>
    </Dialog>
  );
}
