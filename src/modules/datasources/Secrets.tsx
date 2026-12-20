/**
 * Zugangsdaten (Anforderung 29 und 34): Schlüssel je Quelle, eigene Schlüssel custom1 bis custom3 mit Host-Bindung und
 * eigene freigegebene Hosts.
 *
 * Schlüssel: Passwortfeld, der Wert geht nur an `secrets.set` (über `saveSecret`) und wird danach sofort aus dem Zustand
 * gelöscht, auch beim Schließen. Angezeigt werden nur die letzten vier Zeichen laut `secrets.status`. Ersetzen und Entfernen
 * fragen nach. Host-Bindung und Freigaben gehen erst nach einer Bestätigung, die genau nennt, was freigegeben wird, an den Kern.
 */
import { useEffect, useMemo, useState } from 'react';
import { KeyRound, Link2, Plus, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import { bus } from '@/core/bus';
import { fmtNum } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { toast, toastError } from '@/core/store';
import { Badge, Button, Checkbox, confirmDialog, Dialog, ErrorState, Field, IconButton, LoadingState, Section, Segmented, TextArea, TextInput } from '@/ui';
import { checkSource, removeSecret, saveSecret, secretOverview, type CheckResult, type SecretOverview } from './logic';
import { errorText, useLoad } from './load';
import { CheckLine } from './present';

export interface SecretRow extends SecretOverview {
  /** letzte vier Zeichen laut `secrets.status`, nur wenn hinterlegt */
  hint: string | null;
}

/** Alle Schlüssel mit Status, Hosts, nutzenden Quellen und Endziffern. Lädt nach jeder Änderung an Schlüsseln neu. */
export function useSecrets() {
  return useLoad(async (): Promise<SecretRow[]> => {
    const [overview, status] = await Promise.all([secretOverview(), rpc('secrets.status', {})]);
    const hints = new Map(status.map((s) => [s.name, s.present ? s.hint ?? null : null]));
    return overview.map((o) => ({ ...o, hint: hints.get(o.name) ?? null }));
  }, ['secrets', 'sources']);
}

const masked = (hint: string | null) => (hint ? `…${hint}` : tr('(ohne Endung)', '(no hint)'));

/* ── Schlüssel eintragen ──────────────────────────────────────────────── */
export function SecretState({ row }: { row: Pick<SecretRow, 'present' | 'hint' | 'required'> }) {
  const t = useT();
  if (row.present) return <Badge tone="accent" icon={KeyRound} title={t('Im Schlüsselspeicher von Windows hinterlegt', 'Stored in the Windows credential store')}>{t('hinterlegt', 'stored')} <span className="ui-mono">{masked(row.hint)}</span></Badge>;
  return <Badge tone={row.required ? 'warn' : 'neutral'}>{t('nicht hinterlegt', 'not stored')}</Badge>;
}

/**
 * Dialog für einen Schlüssel. Der eingegebene Wert verlässt das Feld nur Richtung Kern und wird danach verworfen; das Fenster
 * zeigt ihn nie wieder an. Tests prüfen jede Quelle, die den Schlüssel nutzt, über ihren echten Verbindungstest.
 */
export function SecretDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const t = useT();
  const all = useSecrets();
  const row = all.data?.find((s) => s.name === name) ?? null;
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<null | 'save' | 'delete'>(null);
  const [results, setResults] = useState<Record<string, CheckResult>>({});
  const [testing, setTesting] = useState<string | null>(null);
  useEffect(() => () => setValue(''), []);
  const close = () => { setValue(''); onClose(); };

  const save = async () => {
    const v = value.trim();
    if (!v || !row) return;
    if (row.present && !(await confirmDialog({
      title: t(`Schlüssel „${name}“ ersetzen?`, `Replace key “${name}”?`), confirm: t('Ersetzen', 'Replace'), danger: true,
      text: t(`Der hinterlegte Schlüssel ${masked(row.hint)} wird überschrieben und lässt sich nicht wiederherstellen.`, `The stored key ${masked(row.hint)} is overwritten and cannot be recovered.`),
    }))) return;
    setBusy('save');
    try {
      const r = await saveSecret(name, v);
      if (!r.ok) return void toast('error', t.bi(r.reason));
      setValue('');
      setResults({});
      toast('ok', t(`Schlüssel „${name}“ im Schlüsselspeicher abgelegt.`, `Key “${name}” stored in the credential store.`));
    } catch (e) {
      toastError(t('Schlüssel nicht gespeichert', 'Key not saved'), e);
    } finally { setBusy(null); }
  };
  const remove = async () => {
    if (!row) return;
    const users = row.sources.filter((s) => s.required).map((s) => s.name);
    if (!(await confirmDialog({
      title: t(`Schlüssel „${name}“ entfernen?`, `Remove key “${name}”?`), confirm: t('Entfernen', 'Remove'), danger: true,
      text: users.length
        ? t(`Danach fragen diese Quellen nichts mehr ab, bis wieder ein Schlüssel hinterlegt ist: ${users.join(', ')}.`, `Afterwards these sources request nothing until a key is stored again: ${users.join(', ')}.`)
        : t('Der Schlüssel wird aus dem Schlüsselspeicher von Windows gelöscht.', 'The key is deleted from the Windows credential store.'),
    }))) return;
    setBusy('delete');
    try { await removeSecret(name); setResults({}); toast('ok', t(`Schlüssel „${name}“ entfernt.`, `Key “${name}” removed.`)); } catch (e) { toastError(t('Nicht entfernt', 'Not removed'), e); } finally { setBusy(null); }
  };
  const test = async (id: string) => {
    setTesting(id);
    try { const r = await checkSource(id); setResults((s) => ({ ...s, [id]: r })); } finally { setTesting(null); }
  };

  return (
    <Dialog
      title={t(`Schlüssel „${name}“`, `Key “${name}”`)} icon={KeyRound} size="md" onClose={close}
      description={t('Der Wert wird im Schlüsselspeicher von Windows abgelegt und nur vom lokalen Kern für die unten genannten Hosts über https eingesetzt. Die Oberfläche zeigt ihn nie wieder an.', 'The value is kept in the Windows credential store and only inserted by the local core for the hosts named below, over https. The interface never shows it again.')}
      footer={
        <>
          {row?.present && <Button variant="danger" icon={Trash2} loading={busy === 'delete'} onClick={() => void remove()}>{t('Entfernen', 'Remove')}</Button>}
          <span className="ui-spacer" />
          <Button onClick={close}>{t('Schließen', 'Close')}</Button>
          <Button variant="primary" icon={ShieldCheck} disabled={!value.trim() || !row} loading={busy === 'save'} onClick={() => void save()}>{row?.present ? t('Ersetzen', 'Replace') : t('Speichern', 'Save')}</Button>
        </>
      }
    >
      {all.error ? <ErrorState compact title={t('Status nicht lesbar', 'Status not readable')} detail={all.error} onRetry={all.reload} />
        : !row ? <LoadingState compact />
        : (
          <div className="dsm-form">
            <p className="dsm-keystate" role="status">{t('Stand', 'State')}: <SecretState row={row} /></p>
            <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <Field label={row.present ? t('Neuer Wert', 'New value') : t('Wert', 'Value')} hint={t('Wird nicht angezeigt, nicht protokolliert und nicht in Dateien geschrieben.', 'Not shown, not logged and not written to files.')}>
                {(a) => (
                  <input
                    {...a} type="password" className="ui-input is-mono" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" spellCheck={false}
                    data-autofocus="" aria-label={t(`Wert für ${name}`, `Value for ${name}`)} maxLength={4096}
                  />
                )}
              </Field>
            </form>
            <div className="dsm-kv">
              <span>{t('Gesendet nur an', 'Sent only to')}</span>
              <span>
                {row.hosts.length ? row.hosts.map((h) => <code key={h}>{h}</code>)
                  : <span className="dsm-warnline"><TriangleAlert aria-hidden />{row.custom ? t('noch an keinen Host gebunden: der Schlüssel würde nirgends eingesetzt', 'not bound to any host yet: the key would be inserted nowhere') : t('Der Kern kennt diesen Schlüssel nicht und würde ihn an keinen Host senden.', 'The core does not know this key and would send it to no host.')}</span>}
              </span>
              <span>{t('Genutzt von', 'Used by')}</span>
              <span>{row.sources.length ? row.sources.map((s) => <span key={s.id} className="dsm-user">{s.name}<small>{s.required ? t('Pflicht', 'required') : t('optional, erhöht das Kontingent', 'optional, raises the quota')}</small></span>) : <span className="ui-faint">{row.custom ? t('eigene Abrufe', 'own requests') : t('keiner registrierten Quelle', 'no registered source')}</span>}</span>
            </div>
            {row.sources.length > 0 && (
              <div className="dsm-tests">
                <p className="dsm-label">{t('Verbindungstest', 'Connection test')}</p>
                {row.sources.map((s) => (
                  <div key={s.id} className="dsm-test">
                    <Button size="sm" loading={testing === s.id} disabled={!row.present && s.required} onClick={() => void test(s.id)} tooltip={!row.present && s.required ? t('Erst einen Schlüssel hinterlegen.', 'Store a key first.') : undefined}>{s.name}</Button>
                    {results[s.id] && <CheckLine result={results[s.id]} />}
                  </div>
                ))}
              </div>
            )}
            {row.custom && <CustomTest name={name} hosts={row.hosts} present={row.present} />}
          </div>
        )}
    </Dialog>
  );
}

/* ── Test eines eigenen Schlüssels ────────────────────────────────────── */
type Placement = 'bearer' | 'header' | 'query';

/**
 * Echter Abruf mit Platzhalter: Der Kern setzt den Schlüssel nur für gebundene Hosts über https ein. Gezeigt werden Status,
 * Inhaltstyp, Größe und Dauer, nicht der Inhalt.
 */
function CustomTest({ name, hosts, present }: { name: string; hosts: string[]; present: boolean }) {
  const t = useT();
  const [url, setUrl] = useState(hosts[0] ? `https://${hosts[0]}/` : '');
  const [placement, setPlacement] = useState<Placement>('bearer');
  const [param, setParam] = useState('');
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ ok: boolean; text: string } | null>(null);
  const placeholder = `{{secret:${name}}}`;
  let problem: string | null = null;
  let host = '';
  try {
    const u = new URL(url);
    host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:') problem = t('Schlüssel gehen nur über https.', 'Keys only travel over https.');
    else if (!hosts.includes(host)) problem = t(`${host} ist nicht an ${name} gebunden.`, `${host} is not bound to ${name}.`);
  } catch { problem = t('Adresse unvollständig.', 'Address incomplete.'); }
  if (!problem && placement !== 'bearer' && !/^[A-Za-z0-9_.-]{1,64}$/.test(param)) problem = t('Name des Feldes fehlt.', 'Field name missing.');

  const run = async () => {
    setBusy(true);
    setOut(null);
    try {
      const headers: Record<string, string> = placement === 'bearer' ? { Authorization: `Bearer ${placeholder}` } : placement === 'header' ? { [param]: placeholder } : {};
      const target = placement === 'query' ? `${url}${url.includes('?') ? '&' : '?'}${encodeURIComponent(param)}=${placeholder}` : url;
      const r = await rpc('net.fetch', { url: target, headers, responseType: 'text', timeoutMs: 15_000, retries: 0, cacheTtlSec: 0, staleIfError: false, maxBytes: 262_144 });
      const size = typeof r.body === 'string' ? r.body.length : 0;
      setOut({ ok: r.status < 400, text: t(`HTTP ${r.status} · ${r.headers['content-type'] ?? 'ohne Inhaltstyp'} · ${fmtNum(size)} Zeichen · ${fmtNum(r.durationMs)} ms`, `HTTP ${r.status} · ${r.headers['content-type'] ?? 'no content type'} · ${fmtNum(size)} characters · ${fmtNum(r.durationMs)} ms`) });
    } catch (e) {
      setOut({ ok: false, text: errorText(e) });
    } finally { setBusy(false); }
  };

  return (
    <div className="dsm-tests">
      <p className="dsm-label">{t('Verbindungstest mit eigenem Abruf', 'Connection test with an own request')}</p>
      {!hosts.length ? <p className="ui-faint">{t('Erst Hosts binden, dann testen.', 'Bind hosts first, then test.')}</p> : (
        <>
          <Field label={t('Adresse (https, gebundener Host)', 'Address (https, bound host)')} error={url && problem ? problem : null}>
            {(a) => <TextInput {...a} mono value={url} onChange={setUrl} placeholder={`https://${hosts[0]}/…`} />}
          </Field>
          <div className="dsm-form-row">
            <Segmented<Placement>
              size="sm" label={t('Wo der Schlüssel steht', 'Where the key goes')} value={placement} onChange={setPlacement}
              options={[{ value: 'bearer', label: 'Authorization: Bearer' }, { value: 'header', label: t('Eigener Header', 'Own header') }, { value: 'query', label: t('Parameter', 'Parameter') }]}
            />
            {placement !== 'bearer' && <TextInput mono value={param} onChange={setParam} aria-label={placement === 'header' ? t('Name des Headers', 'Header name') : t('Name des Parameters', 'Parameter name')} placeholder={placement === 'header' ? 'X-Api-Key' : 'api_key'} />}
            <Button size="sm" loading={busy} disabled={!!problem || !present} onClick={() => void run()} tooltip={!present ? t('Erst einen Wert hinterlegen.', 'Store a value first.') : problem ?? undefined}>{t('Abruf testen', 'Test request')}</Button>
          </div>
          {out && <p className={out.ok ? 'dsm-check is-ok' : 'dsm-check is-error'} role="status">{out.text}</p>}
        </>
      )}
    </div>
  );
}

/* ── Liste aller Schlüssel ────────────────────────────────────────────── */
export function SecretList({ custom }: { custom: boolean }) {
  const t = useT();
  const all = useSecrets();
  const [open, setOpen] = useState<string | null>(null);
  const [binding, setBinding] = useState<string | null>(null);
  const rows = (all.data ?? []).filter((s) => s.custom === custom);
  if (all.error) return <div className="dsm-pad"><ErrorState compact title={t('Schlüsselstatus nicht lesbar', 'Key status not readable')} detail={all.error} onRetry={all.reload} /></div>;
  if (!all.data) return <div className="dsm-pad"><LoadingState compact /></div>;
  return (
    <>
      <table className="dsm-table">
        <thead>
          <tr>
            <th>{t('Schlüssel', 'Key')}</th>
            <th>{custom ? t('Gebundene Hosts', 'Bound hosts') : t('Genutzt von', 'Used by')}</th>
            <th>{t('Stand', 'State')}</th>
            <th className="is-actions"><span className="ui-sr">{t('Aktionen', 'Actions')}</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.name}>
              <td className="is-mono">{s.name}{!custom && s.hosts.length > 0 && <small className="dsm-hosts">{s.hosts.join(', ')}</small>}</td>
              <td>
                {custom
                  ? (s.hosts.length ? s.hosts.map((h) => <code key={h} className="dsm-code">{h}</code>) : <span className="ui-faint">{t('keine', 'none')}</span>)
                  : s.sources.length ? s.sources.map((u) => u.name).join(', ') : <span className="ui-faint">{t('keine registrierte Quelle', 'no registered source')}</span>}
              </td>
              <td><SecretState row={s} /></td>
              <td className="is-actions">
                {custom && <Button size="sm" icon={Link2} onClick={() => setBinding(s.name)}>{t('Hosts', 'Hosts')}</Button>}
                <Button size="sm" icon={KeyRound} onClick={() => setOpen(s.name)}>{s.present ? t('Ändern', 'Change') : t('Eintragen', 'Enter')}</Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p className="dsm-pad ui-faint">{custom ? t('Der Kern bietet keine eigenen Schlüssel an.', 'The core offers no own keys.') : t('Keine Schlüssel bekannt.', 'No keys known.')}</p>}
      {open && <SecretDialog name={open} onClose={() => setOpen(null)} />}
      {binding && <BindHostsDialog row={rows.find((r) => r.name === binding)!} onClose={() => setBinding(null)} />}
    </>
  );
}

/* ── Host-Bindung eigener Schlüssel ───────────────────────────────────── */
/** Wie der Kern: Schema, Pfad, Anschluss und Großschreibung fallen weg. Platzhalter und Adressen ohne Punkt sind ungültig. */
export function normalizeHost(input: string): { host: string | null; problem: string | null } {
  const raw = input.trim();
  if (!raw) return { host: null, problem: null };
  if (raw.includes('*')) return { host: null, problem: tr('Platzhalter sind nicht erlaubt.', 'Wildcards are not allowed.') };
  try {
    const host = new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase().replace(/\.$/, '');
    if (!host.includes('.') || /^\d+(\.\d+){3}$/.test(host) || host.startsWith('[') || host === 'localhost' || host.endsWith('.local')) {
      return { host, problem: tr('Nur öffentliche Hostnamen, keine IP-Adressen oder lokalen Namen.', 'Public host names only, no IP addresses or local names.') };
    }
    return { host, problem: null };
  } catch {
    return { host: null, problem: tr('Kein gültiger Hostname.', 'Not a valid host name.') };
  }
}

function BindHostsDialog({ row, onClose }: { row: SecretRow; onClose: () => void }) {
  const t = useT();
  const [text, setText] = useState(row.hosts.join('\n'));
  const [allow, setAllow] = useState(true);
  const [busy, setBusy] = useState(false);
  const allowed = useLoad(() => rpc('net.allowed_hosts', {}), ['net-hosts']);
  const parsed = useMemo(() => text.split(/[\s,;]+/).filter(Boolean).map((line) => ({ line, ...normalizeHost(line) })), [text]);
  const hosts = [...new Set(parsed.filter((p) => p.host && !p.problem).map((p) => p.host!))];
  const problems = parsed.filter((p) => p.problem);
  const known = new Set((allowed.data ?? []).map((h) => h.host));
  const missing = hosts.filter((h) => !known.has(h));
  const tooMany = hosts.length > 10;

  const save = async () => {
    const lines = hosts.length
      ? [
        t(`Der Kern setzt „${row.name}“ künftig nur in Anfragen an diese Hosts ein, und nur über https, wenn die Anfrage den Platzhalter {{secret:${row.name}}} enthält:`, `From now on the core inserts “${row.name}” only into requests to these hosts, only over https, when the request contains the placeholder {{secret:${row.name}}}:`),
        hosts.join(', '),
        ...(allow && missing.length ? [t(`Zusätzlich werden für Abrufe freigegeben: ${missing.join(', ')}.`, `Additionally allowed for requests: ${missing.join(', ')}.`)] : []),
        ...(row.hosts.filter((h) => !hosts.includes(h)).length ? [t(`Nicht mehr gebunden: ${row.hosts.filter((h) => !hosts.includes(h)).join(', ')}.`, `No longer bound: ${row.hosts.filter((h) => !hosts.includes(h)).join(', ')}.`)] : []),
      ]
      : [t(`Die Bindung wird gelöst: „${row.name}“ wird an keinen Host mehr gesendet.`, `The binding is removed: “${row.name}” is sent to no host any more.`)];
    if (!(await confirmDialog({ title: t('Host-Bindung bestätigen', 'Confirm host binding'), text: <>{lines.map((l, i) => <span key={i} className="dsm-confirm-line">{l}</span>)}</>, confirm: hosts.length ? t('Binden', 'Bind') : t('Bindung lösen', 'Unbind'), danger: hosts.length === 0 })) ) return;
    setBusy(true);
    try {
      const r = await rpc('secrets.bind_hosts', { name: row.name, hosts });
      if (allow) for (const host of missing.filter((h) => r.hosts.includes(h))) await rpc('net.allow_host', { host, reason: t(`Eigener Schlüssel ${row.name}`, `Own key ${row.name}`) });
      bus.emit('data:changed', { table: 'secrets', id: row.name });
      bus.emit('data:changed', { table: 'net-hosts' });
      toast('ok', r.hosts.length ? t(`„${row.name}“ gebunden an ${r.hosts.join(', ')}.`, `“${row.name}” bound to ${r.hosts.join(', ')}.`) : t(`Bindung von „${row.name}“ gelöst.`, `Binding of “${row.name}” removed.`));
      onClose();
    } catch (e) {
      toast('error', `${t('Nicht gebunden', 'Not bound')}: ${errorText(e)}`);
    } finally { setBusy(false); }
  };

  return (
    <Dialog
      title={t(`Hosts für „${row.name}“`, `Hosts for “${row.name}”`)} icon={Link2} size="md" onClose={onClose}
      description={t('Ein eigener Schlüssel geht nur an die Hosts, an die er gebunden ist. Höchstens 10 genaue, öffentliche Hostnamen, keine Platzhalter.', 'An own key only goes to the hosts it is bound to. At most 10 exact, public host names, no wildcards.')}
      footer={<><span className="ui-spacer" /><Button onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" loading={busy} disabled={tooMany || problems.length > 0 || (!hosts.length && !row.hosts.length)} onClick={() => void save()}>{t('Weiter', 'Continue')}</Button></>}
    >
      <div className="dsm-form">
        <Field label={t('Hosts, einer je Zeile', 'Hosts, one per line')} error={tooMany ? t('Höchstens 10 Hosts.', 'At most 10 hosts.') : problems.length ? problems.map((p) => `${p.line}: ${p.problem}`).join(' · ') : null} hint={t('Eine vollständige Adresse wird auf den Hostnamen gekürzt.', 'A full address is shortened to the host name.')}>
          {(a) => <TextArea {...a} mono rows={4} value={text} onChange={setText} data-autofocus="" placeholder="api.example.org" />}
        </Field>
        {hosts.length > 0 && (
          <div className="dsm-kv">
            <span>{t('Wird gebunden', 'Will be bound')}</span>
            <span>{hosts.map((h) => <code key={h} className="dsm-code">{h}{!known.has(h) && allowed.data && <small> {t('nicht freigegeben', 'not allowed')}</small>}</code>)}</span>
          </div>
        )}
        {missing.length > 0 && allowed.data && (
          <Checkbox
            checked={allow} onChange={setAllow} label={t(`Nicht freigegebene Hosts auch für Abrufe freigeben (${missing.length})`, `Also allow requests to hosts that are not allowed yet (${missing.length})`)}
            hint={t('Ohne Freigabe lehnt der Kern jeden Abruf dorthin ab; die Bindung allein erlaubt keinen Abruf.', 'Without it the core refuses every request there; the binding alone allows no request.')}
          />
        )}
        {allowed.error && <p className="dsm-check is-error">{allowed.error}</p>}
      </div>
    </Dialog>
  );
}

/* ── Eigene freigegebene Hosts ────────────────────────────────────────── */
export function UserHosts() {
  const t = useT();
  const list = useLoad(() => rpc('net.allowed_hosts', {}), ['net-hosts']);
  const [adding, setAdding] = useState(false);
  const own = (list.data ?? []).filter((h) => !h.builtin).sort((a, b) => a.host.localeCompare(b.host));
  const builtin = (list.data ?? []).filter((h) => h.builtin).sort((a, b) => a.host.localeCompare(b.host));
  const remove = async (host: string) => {
    if (!(await confirmDialog({ title: t(`Freigabe für ${host} entfernen?`, `Remove allowance for ${host}?`), text: t('Abrufe an diesen Host lehnt der Kern danach ab. Eigene Feeds oder Schlüssel, die ihn nutzen, liefern dann keine Daten mehr.', 'The core refuses requests to this host afterwards. Own feeds or keys using it deliver no data any more.'), confirm: t('Entfernen', 'Remove'), danger: true }))) return;
    try {
      await rpc('net.remove_host', { host });
      bus.emit('data:changed', { table: 'net-hosts' });
      toast('ok', t(`${host} ist nicht mehr freigegeben.`, `${host} is no longer allowed.`));
    } catch (e) { toast('error', `${t('Nicht entfernt', 'Not removed')}: ${errorText(e)}`); }
  };
  if (list.error) return <div className="dsm-pad"><ErrorState compact title={t('Freigaben nicht lesbar', 'Allowances not readable')} detail={list.error} onRetry={list.reload} /></div>;
  if (!list.data) return <div className="dsm-pad"><LoadingState compact /></div>;
  return (
    <>
      <div className="dsm-pad dsm-bar">
        <span className="ui-faint">{t(`${own.length} eigene, ${builtin.length} eingebaute Hosts`, `${own.length} own, ${builtin.length} built-in hosts`)}</span>
        <span className="ui-spacer" />
        <Button size="sm" icon={Plus} onClick={() => setAdding(true)}>{t('Host freigeben …', 'Allow host …')}</Button>
      </div>
      {own.length ? (
        <table className="dsm-table">
          <thead><tr><th>{t('Host', 'Host')}</th><th>{t('Nur unter', 'Only below')}</th><th>{t('Grund', 'Reason')}</th><th className="is-actions"><span className="ui-sr">{t('Aktionen', 'Actions')}</span></th></tr></thead>
          <tbody>
            {own.map((h) => (
              <tr key={h.host}>
                <td className="is-mono">{h.host}</td>
                <td className="is-mono">{h.pathPrefix?.length ? h.pathPrefix.join(', ') : <span className="ui-faint">{t('ganzer Host', 'whole host')}</span>}</td>
                <td>{h.reason ?? <span className="ui-faint">–</span>}</td>
                <td className="is-actions"><IconButton icon={Trash2} size="sm" danger label={t(`Freigabe für ${h.host} entfernen`, `Remove allowance for ${h.host}`)} onClick={() => void remove(h.host)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="dsm-pad ui-faint">{t('Keine eigenen Hosts freigegeben. Eigene Feeds geben ihren Host beim Hinzufügen selbst frei.', 'No own hosts allowed. Own feeds allow their host themselves when added.')}</p>}
      <Section title={t('Eingebaute Hosts', 'Built-in hosts')} count={builtin.length} defaultOpen={false}>
        <ul className="dsm-hostlist">
          {builtin.map((h) => <li key={h.host}><code>{h.host}</code>{h.pathPrefix?.length ? <small className="ui-mono">{h.pathPrefix.join(', ')}</small> : null}<span>{h.reason ?? ''}</span></li>)}
        </ul>
      </Section>
      {adding && <AllowHostDialog onClose={() => setAdding(false)} />}
    </>
  );
}

function AllowHostDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [hostText, setHostText] = useState('');
  const [reason, setReason] = useState('');
  const [paths, setPaths] = useState('');
  const [busy, setBusy] = useState(false);
  const { host, problem } = normalizeHost(hostText);
  const prefixes = paths.split(/[\s,]+/).filter(Boolean);
  const badPrefix = prefixes.find((p) => !/^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*\/?$/.test(p) || /(^|\/)\.\.?(\/|$)/.test(p));
  const ready = !!host && !problem && reason.trim().length >= 3 && !badPrefix;

  const save = async () => {
    if (!host) return;
    const where = prefixes.length ? t(` (nur unter ${prefixes.join(', ')})`, ` (only below ${prefixes.join(', ')})`) : '';
    if (!(await confirmDialog({
      title: t(`${host} freigeben?`, `Allow ${host}?`), confirm: t('Freigeben', 'Allow'),
      text: <>
        <span className="dsm-confirm-line">{t(`Die App darf danach Daten von ${host}${where} abrufen, über https oder http.`, `The app may then fetch data from ${host}${where}, over https or http.`)}</span>
        <span className="dsm-confirm-line">{t('Schlüssel gehen dorthin nur, wenn ein eigener Schlüssel ausdrücklich an diesen Host gebunden ist. Private und lokale Adressen bleiben gesperrt.', 'Keys only go there if an own key is explicitly bound to this host. Private and local addresses stay blocked.')}</span>
      </>,
    }))) return;
    setBusy(true);
    try {
      await rpc('net.allow_host', { host, reason: reason.trim(), ...(prefixes.length ? { pathPrefix: prefixes } : {}) });
      bus.emit('data:changed', { table: 'net-hosts' });
      toast('ok', t(`${host} freigegeben.`, `${host} allowed.`));
      onClose();
    } catch (e) {
      toast('error', `${t('Nicht freigegeben', 'Not allowed')}: ${errorText(e)}`);
    } finally { setBusy(false); }
  };

  return (
    <Dialog
      title={t('Host freigeben', 'Allow host')} icon={ShieldCheck} size="md" onClose={onClose}
      description={t('Der Kern ruft nur freigegebene Hosts ab. Eine Freigabe gilt für genau einen Hostnamen, optional nur unter bestimmten Pfaden.', 'The core only fetches allowed hosts. An allowance covers exactly one host name, optionally only below certain paths.')}
      footer={<><span className="ui-spacer" /><Button onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" loading={busy} disabled={!ready} onClick={() => void save()}>{t('Weiter', 'Continue')}</Button></>}
    >
      <form className="dsm-form" onSubmit={(e) => { e.preventDefault(); if (ready) void save(); }}>
        <Field label={t('Host oder Adresse', 'Host or address')} required error={hostText && problem ? problem : null} hint={host && !problem ? t(`Wird freigegeben als: ${host}`, `Will be allowed as: ${host}`) : undefined}>
          {(a) => <TextInput {...a} mono value={hostText} onChange={setHostText} data-autofocus="" placeholder="data.example.org" />}
        </Field>
        <Field label={t('Grund', 'Reason')} required hint={t('Erscheint in dieser Liste und im Protokoll des Kerns.', 'Shown in this list and in the core log.')}>
          {(a) => <TextInput {...a} value={reason} onChange={setReason} maxLength={200} />}
        </Field>
        <Field label={t('Nur unter diesen Pfaden (optional)', 'Only below these paths (optional)')} error={badPrefix ? t(`Ungültiger Pfad: ${badPrefix}`, `Invalid path: ${badPrefix}`) : null} hint={t('„/“ und ganze Abschnitte, zum Beispiel /api/v2. Leer = ganzer Host.', '“/” and whole segments, for example /api/v2. Empty = whole host.')}>
          {(a) => <TextInput {...a} mono value={paths} onChange={setPaths} placeholder="/api/v2" />}
        </Field>
      </form>
    </Dialog>
  );
}
