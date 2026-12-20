/**
 * Zustand jedes Feeds: ok, leer, Fehler mit Fehlerart, Zwischenspeicher, ausstehend, abgeschaltet. So bleibt
 * „Abruf fehlgeschlagen“ von „keine Meldungen“ unterscheidbar. Feeds lassen sich hier abschalten, sofort abrufen und ergänzen.
 */
import './news.css';
import { useMemo, useState } from 'react';
import { Copy, ExternalLink, Plus, Power, PowerOff, RefreshCw, Trash2 } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { isLeader, useLeader } from '@/core/leader';
import { toast, toastError, type MenuItem } from '@/core/store';
import { Button, cx, DataTable, Dialog, Field, Select, TextInput, useNow, type DataColumn, type Option } from '@/ui';
import { addCustomFeed, categoryLabel, refreshFeed, removeCustomFeed, setFeedEnabled, type NewsScope } from './logic';
import { copyLink } from './actions';
import { SCOPE_CATEGORIES, scopeLabel, scopeShort } from './present';
import { kindLabel, statusExplain, statusLabel, useFeedHealth, type FeedHealthRow, type FeedStatus as Status } from './state';

const ORDER: Status[] = ['error', 'stale', 'pending', 'empty', 'ok', 'disabled'];

async function fetchNow(row: FeedHealthRow, t: (de: string, en: string) => string) {
  if (!isLeader()) return void toast('info', t('Die Feeds ruft das Hauptfenster ab. Bitte dort abrufen.', 'Feeds are fetched by the main window. Please fetch there.'));
  await refreshFeed(row.feed.id);
}

function AddFeedDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [scope, setScope] = useState<NewsScope>('DE');
  const [category, setCategory] = useState('general');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const categories: Option[] = [{ value: 'general', label: categoryLabel('general') }, ...SCOPE_CATEGORIES[scope].map((c) => ({ value: c, label: categoryLabel(c) }))];
  const submit = async () => {
    if (!url.trim()) return setError(t('Bitte die Adresse des Feeds angeben.', 'Please enter the feed address.'));
    setBusy(true);
    setError(null);
    try {
      const feed = await addCustomFeed({ url: url.trim(), name: name.trim(), scope, category });
      toast('ok', t(`Feed hinzugefügt: ${feed.name}`, `Feed added: ${feed.name}`));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={t('Eigenen Feed hinzufügen', 'Add a feed')} size="md" onClose={onClose} dismissable={!busy}
      description={t('RSS oder Atom. Der Feed wird einmal abgerufen und nur aufgenommen, wenn er lesbar ist. Sein Host wird dafür freigegeben.', 'RSS or Atom. The feed is fetched once and only added if it is readable. Its host is allowed for that.')}
      footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" loading={busy} onClick={() => void submit()}>{t('Prüfen und hinzufügen', 'Check and add')}</Button></>}
    >
      <form className="nw-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label={t('Adresse des Feeds', 'Feed address')} required error={error ?? undefined}>
          {(p) => <TextInput {...p} mono data-autofocus="" placeholder="https://…/rss.xml" value={url} onChange={setUrl} />}
        </Field>
        <Field label={t('Name', 'Name')} hint={t('Leer: der Hostname', 'Empty: the host name')}>
          {(p) => <TextInput {...p} value={name} onChange={setName} />}
        </Field>
        <div className="nw-form-row">
          <Field label={t('Laufband', 'Ticker')}>
            {(p) => <Select {...p} label={t('Laufband', 'Ticker')} value={scope} onChange={(v) => { setScope(v); setCategory('general'); }} options={[{ value: 'DE', label: scopeLabel('DE') }, { value: 'WORLD', label: scopeLabel('WORLD') }]} />}
          </Field>
          <Field label={t('Kategorie', 'Category')}>
            {(p) => <Select {...p} label={t('Kategorie', 'Category')} value={category} onChange={setCategory} options={categories} />}
          </Field>
        </div>
      </form>
    </Dialog>
  );
}

export default function FeedStatus() {
  const t = useT();
  const health = useFeedHealth();
  const leader = useLeader((s) => s.leader);
  const [adding, setAdding] = useState(false);
  useNow(30_000);

  const columns = useMemo<DataColumn<FeedHealthRow>[]>(() => [
    {
      id: 'status', header: t('Zustand', 'Status'), type: 'enum', width: 132, hideable: false, value: (r) => r.status, format: (v: Status) => statusLabel(v),
      cell: (r) => <span className={cx('nw-st', `is-${r.status}`)} title={statusExplain(r.status)}><i className="ui-dot" />{statusLabel(r.status)}{!r.perFeed && r.status !== 'pending' && <span className="ui-faint"> *</span>}</span>,
    },
    { id: 'feed', header: 'Feed', width: 226, hideable: false, value: (r) => r.feed.name },
    { id: 'publisher', header: t('Anbieter', 'Provider'), type: 'enum', width: 156, value: (r) => r.feed.publisher },
    { id: 'scope', header: t('Laufband', 'Ticker'), type: 'enum', width: 92, mono: true, value: (r) => r.feed.scope, format: scopeShort },
    { id: 'category', header: t('Kategorie', 'Category'), type: 'enum', width: 150, value: (r) => r.feed.category, format: categoryLabel },
    { id: 'count', header: t('Einträge', 'Entries'), type: 'number', width: 106, value: (r) => r.count },
    { id: 'at', header: t('Letzter Abruf', 'Last request'), type: 'time', width: 138, mono: true, value: (r) => r.at },
    { id: 'kind', header: t('Fehlerart', 'Failure'), type: 'enum', width: 170, value: (r) => (r.status === 'error' ? kindLabel(r.kind) : null) },
    { id: 'message', header: t('Meldung des Abrufs', 'Request message'), grow: true, minWidth: 200, value: (r) => r.message },
    { id: 'url', header: t('Adresse', 'Address'), width: 320, mono: true, hidden: true, value: (r) => r.feed.url },
    { id: 'region', header: t('Region', 'Region'), type: 'enum', width: 150, hidden: true, value: (r) => r.feed.region ?? null },
    { id: 'lang', header: t('Sprache', 'Language'), type: 'enum', width: 84, hidden: true, value: (r) => r.feed.lang },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t.locale]);

  const rows = useMemo(() => [...health.rows].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)), [health.rows]);
  const menu = (r: FeedHealthRow): MenuItem[] => [
    { label: t('Jetzt abrufen', 'Fetch now'), icon: RefreshCw, disabled: r.status === 'disabled', run: () => void fetchNow(r, t).catch((e) => toastError(t('Abruf nicht gestartet', 'Request not started'), e)) },
    r.status === 'disabled'
      ? { label: t('Feed einschalten', 'Enable feed'), icon: Power, run: () => setFeedEnabled(r.feed.id, true) }
      : { label: t('Feed abschalten', 'Disable feed'), icon: PowerOff, run: () => setFeedEnabled(r.feed.id, false) },
    { separator: true },
    { label: t('Seite des Anbieters öffnen', 'Open provider site'), icon: ExternalLink, disabled: !r.feed.homepage, run: () => void openExternal(r.feed.homepage) },
    { label: t('Adresse des Feeds kopieren', 'Copy feed address'), icon: Copy, run: () => void copyLink(r.feed.url) },
    ...(r.feed.custom ? [{ separator: true }, { label: t('Eigenen Feed entfernen', 'Remove custom feed'), icon: Trash2, danger: true, run: () => removeCustomFeed(r.feed.id) }] : []),
  ];

  const tally: [Status, number][] = [['ok', health.ok], ['empty', health.empty], ['error', health.error], ['stale', health.stale], ['pending', health.pending], ['disabled', health.disabled]];
  return (
    <div className="nw-room-pane" data-feed-status={health.phase}>
      <div className="nw-status-head">
        <span className="nw-status-tally" role="status">
          {tally.filter(([, n]) => n > 0).map(([status, n]) => (
            <span key={status} className={cx('nw-st', `is-${status}`)} title={statusExplain(status)} data-tally={status}><i className="ui-dot" /><b>{fmtNum(n)}</b> {statusLabel(status)}</span>
          ))}
        </span>
        <p>
          {health.kinds.length > 0 && <>{t('Fehlerarten', 'Failures')}: {health.kinds.map((k) => `${fmtNum(k.count)} × ${kindLabel(k.kind)}`).join(', ')}. </>}
          {!leader && t('* Dieses Fenster ruft nicht selbst ab: Der Zustand gilt je Anbieter, nicht je Feed.', '* This window does not fetch itself: status is per provider, not per feed.')}
        </p>
        <Button size="sm" icon={Plus} onClick={() => setAdding(true)}>{t('Eigener Feed', 'Custom feed')}</Button>
      </div>
      <div className="nw-archive-table">
        <DataTable
          data={rows} columns={columns} getId={(r) => r.feed.id} label={t('Feedzustände', 'Feed status')}
          rowMenu={menu} onOpen={(r) => void fetchNow(r, t).catch((e) => toastError(t('Abruf nicht gestartet', 'Request not started'), e))}
          rowTone={(r) => (r.status === 'error' ? 'var(--critical)' : r.status === 'stale' ? 'var(--warn)' : null)}
          emptyText={t('Keine Feeds vorhanden', 'No feeds')}
          footer={<span className="nw-archive-foot"><span className="ui-faint">{t('Rechtsklick: abrufen, abschalten, Anbieter öffnen · Doppelklick: jetzt abrufen', 'Right click: fetch, disable, open provider · double click: fetch now')}</span></span>}
        />
      </div>
      {adding && <AddFeedDialog onClose={() => setAdding(false)} />}
    </div>
  );
}
