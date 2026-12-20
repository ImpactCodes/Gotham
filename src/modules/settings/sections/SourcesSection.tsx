/**
 * Data Sources: Überblick über alle Quellen, Zugangsdaten je Quelle, eigene Schlüssel mit Host-Bindung, eigene Hosts,
 * Abrufintervalle der Sammelquellen und der Zwischenspeicher. Einzelne Quellen schaltet der Quellenmanager.
 */
import { useState } from 'react';
import { Eraser, PlugZap } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { openView, toast } from '@/core/store';
import { Button, confirmDialog, ErrorState, LoadingState } from '@/ui';
import { clearCache, sourceStats, useSourceList } from '@/modules/datasources/logic';
import { errorText } from '@/modules/datasources/load';
import { SecretList, UserHosts } from '@/modules/datasources/Secrets';
import { Group, NumberRow, Stats, SwitchRow } from '../parts';

function Overview() {
  const t = useT();
  const { status, sources, error, reload } = useSourceList();
  if (status === 'error') return <div className="set-pad"><ErrorState compact title={t('Quellen nicht lesbar', 'Sources not readable')} detail={error?.message} onRetry={reload} /></div>;
  if (status === 'loading') return <div className="set-pad"><LoadingState compact /></div>;
  const s = sourceStats(sources);
  const problems = s.byHealth.error + s.byHealth.stale + s.byHealth.quota + s.byHealth.paused;
  return (
    <Stats label={t('Quellen in Zahlen', 'Sources in numbers')} items={[
      { label: t('Registriert', 'Registered'), value: fmtNum(s.total) },
      { label: t('Aktiv', 'Active'), value: fmtNum(s.enabled), tone: 'ok' },
      { label: t('Frei nutzbar', 'Free'), value: fmtNum(s.byAccess.free) },
      { label: t('Mit Schlüssel', 'With key'), value: fmtNum(s.byAccess.key) },
      { label: t('Kostenpflichtig', 'Paid'), value: fmtNum(s.byAccess.paid) },
      { label: t('Nicht nutzbar', 'Not usable'), value: fmtNum(s.byAccess.unavailable), tone: 'muted' },
      { label: t('Schlüssel fehlt', 'Key missing'), value: fmtNum(s.byHealth.needs_key), tone: s.byHealth.needs_key ? 'warn' : undefined },
      { label: t('Gestört', 'Failing'), value: fmtNum(problems), tone: problems ? 'critical' : undefined },
    ]} />
  );
}

function CacheRow() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!(await confirmDialog({ title: t('Zwischenspeicher leeren?', 'Clear cache?'), text: t('Gespeicherte Antworten der Anbieter werden gelöscht. Die nächsten Abrufe gehen wieder an die Anbieter und zählen gegen deren Kontingente. Fallen Anbieter aus, fehlen ältere Daten als Ersatz.', 'Stored provider responses are deleted. The next requests go to the providers again and count against their quotas. If providers fail, there is no older data to fall back on.'), confirm: t('Leeren', 'Clear') }))) return;
    setBusy(true);
    try {
      const r = await clearCache();
      toast('ok', t(`${fmtNum(r.removed)} gespeicherte Antworten entfernt.`, `${fmtNum(r.removed)} stored responses removed.`));
    } catch (e) { toast('error', `${t('Nicht geleert', 'Not cleared')}: ${errorText(e)}`); } finally { setBusy(false); }
  };
  return <Button icon={Eraser} loading={busy} onClick={() => void run()}>{t('Zwischenspeicher leeren …', 'Clear cache …')}</Button>;
}

export default function SourcesSection() {
  const t = useT();
  return (
    <>
      <Group title={t('Überblick', 'Overview')} actions={<Button size="sm" icon={PlugZap} onClick={() => openView('sources')}>{t('Quellenmanager öffnen', 'Open source manager')}</Button>}>
        <Overview />
      </Group>

      <Group
        title={t('Zugangsdaten je Quelle', 'Credentials per source')}
        note={t('Schlüssel liegen im Windows-Anmeldespeicher. Die Oberfläche sieht nur „hinterlegt“ und die letzten vier Zeichen. Quellen mit Schlüssel bleiben aus, bis sie im Quellenmanager eingeschaltet sind.', 'Keys are kept in the Windows Credential Manager. The interface only sees “stored” and the last four characters. Sources with a key stay off until they are switched on in the source manager.')}
      >
        <SecretList custom={false} />
      </Group>

      <Group
        title={t('Eigene Schlüssel', 'Own keys')}
        note={t('Für eigene Abrufe: Ein eigener Schlüssel geht nur an die Hosts, an die er gebunden ist, und nur dort, wo eine Anfrage den Platzhalter {{secret:custom1}} enthält.', 'For own requests: an own key only goes to the hosts it is bound to, and only where a request contains the placeholder {{secret:custom1}}.')}
      >
        <SecretList custom />
      </Group>

      <Group title={t('Freigegebene Hosts', 'Allowed hosts')} note={t('Der Kern ruft nur Hosts ab, die eingebaut oder hier freigegeben sind (Schutz vor Abrufen an beliebige Adressen).', 'The core only fetches hosts that are built in or allowed here (protection against requests to arbitrary addresses).')}>
        <UserHosts />
      </Group>

      <Group title={t('Abruf', 'Fetching')}>
        <NumberRow k="news.refreshSec" label={t('Nachrichtenfeeds: Abstand', 'News feeds: interval')} min={60} max={3600} step={30} unit="s" hint={t('Deutsche Feeds in diesem Abstand, internationale doppelt so lang, langsame Herausgeber mindestens 30 min.', 'German feeds at this interval, international ones twice as long, slow publishers at least 30 min.')} />
        <NumberRow k="gdelt.windowHours" label={t('GDELT: Zeitfenster', 'GDELT: time window')} min={1} max={48} unit="h" hint={t('So viele Stunden liest die App aus dem GDELT-Export (je Stunde vier Dateien zu rund 80 KB).', 'Hours the app reads from the GDELT export (four files of about 80 KB per hour).')} />
        <NumberRow k="protests.announceDays" label={t('Angekündigte Versammlungen', 'Announced assemblies')} min={1} max={60} unit={t('Tage', 'days')} hint={t('So weit im Voraus zeigt der Protestmonitor angemeldete Versammlungen.', 'How far ahead the protest monitor shows registered assemblies.')} />
        <NumberRow k="hotspots.baselineDays" label={t('Hotspots: Vergleichszeitraum', 'Hotspots: baseline')} min={1} max={90} unit={t('Tage', 'days')} hint={t('Gegen diesen Zeitraum wird die aktuelle Häufung gemessen; nur gespeicherte Daten zählen.', 'Current clustering is measured against this period; only stored data counts.')} />
        <SwitchRow k="search.fuzzy" label={t('Unscharfe Vorschläge in der Suche', 'Fuzzy suggestions in search')} hint={t('Bei wenigen Treffern Vorschläge für Tippfehler, getrennt angezeigt und nie mitgezählt.', 'With few hits, suggestions for typos, shown separately and never counted.')} />
        <div className="set-pad set-actions"><CacheRow /></div>
      </Group>
    </>
  );
}
