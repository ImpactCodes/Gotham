/**
 * Privacy (Anforderung 34): Aufbewahrungsfristen, die der Aufbewahrungsdienst alle 6 Stunden anwendet, Zustimmungen zu
 * eingebetteten Drittanbietern, Discord-Status, Suchverlauf, und eine ehrliche Übersicht, was die App schützt.
 */
import { useState } from 'react';
import { Eraser, History } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { setSetting, useSetting } from '@/core/settings';
import type { Bi } from '@/core/types';
import { Button, Checkbox, confirmDialog } from '@/ui';
import { pruneNow } from '@/modules/datasources/logic/service';
import { EMBED_PROVIDERS } from '@/modules/tv/media/consent';
import { history } from '@/modules/search/logic';
import { errorText } from '../data';
import { Group, NotYet, NumberRow, Result, Row, SwitchRow } from '../parts';

/**
 * Bekannte eingebettete Anbieter, je mit eigener Zustimmung: die Player aus `tv/media/consent.ts` (YouTube, Windy, BlickFix …)
 * und die Schiffskarte. Weitere Schlüssel in `privacy.embedConsent` erscheinen mit dem Namen ihrer Quelle.
 */
const EMBEDS: Record<string, { name: string; purpose: Bi; listed: boolean }> = {
  ...EMBED_PROVIDERS,
  vesselfinder: { name: 'VesselFinder', purpose: { de: 'Eingebettete Schiffskarte', en: 'Embedded vessel map' }, listed: true },
};

function Consents() {
  const t = useT();
  const consent = useSetting('privacy.embedConsent');
  const keys = [...new Set([...Object.keys(EMBEDS).filter((k) => EMBEDS[k].listed), ...Object.keys(consent)])];
  return (
    <table className="set-table" data-set="embed-consent">
      <thead><tr><th>{t('Anbieter', 'Provider')}</th><th>{t('Wofür', 'What for')}</th><th>{t('Zustimmung', 'Consent')}</th></tr></thead>
      <tbody>
        {keys.map((k) => {
          const name = EMBEDS[k]?.name ?? registry.sources.get(k)?.name ?? k;
          return (
            <tr key={k} data-consent={k}>
              <td>{name}</td>
              <td className="is-dim">{EMBEDS[k] ? t.bi(EMBEDS[k].purpose) : '–'}</td>
              <td>
                <Checkbox
                  label={consent[k] ? t('erteilt', 'given') : t('nicht erteilt', 'not given')} checked={consent[k] === true}
                  onChange={(on) => setSetting('privacy.embedConsent', { ...consent, [k]: on })}
                />
              </td>
            </tr>
          );
        })}
      </tbody>
      <caption>{t('Jeder Anbieter hat seine eigene Zustimmung; sie gilt für alle seine Player und nur für ihn. Eingebettete Inhalte laufen abgeschottet ohne Zugriff auf die App. Ohne Zustimmung lädt die App sie nicht; beim Laden gehen IP-Adresse und Browserdaten an den Anbieter, und sein Player kann Cookies setzen und die Nutzung auswerten.', 'Each provider has its own consent; it applies to all of its players and only to that provider. Embedded content runs isolated without access to the app. Without consent the app does not load it; loading it sends IP address and browser data to the provider, and its player may set cookies and analyse usage.')}</caption>
    </table>
  );
}

export default function PrivacySection() {
  const t = useT();
  const discord = useSetting('discord.presence');
  const [busy, setBusy] = useState<null | 'prune' | 'history'>(null);
  const [out, setOut] = useState<{ tone: 'ok' | 'error'; text: string; what: string } | null>(null);
  const prune = async () => {
    setBusy('prune');
    try {
      const deleted = await pruneNow();
      const n = Object.values(deleted).reduce((a, b) => a + b, 0);
      setOut({ what: 'prune', tone: 'ok', text: t(`${fmtNum(n)} Einträge gelöscht.`, `${fmtNum(n)} entries deleted.`) });
    } catch (e) { setOut({ what: 'prune', tone: 'error', text: errorText(e) }); } finally { setBusy(null); }
  };
  const clearHistory = async () => {
    if (!(await confirmDialog({ title: t('Suchverlauf löschen?', 'Delete search history?'), text: t('Alle gespeicherten Suchanfragen werden entfernt. Gespeicherte Suchen bleiben.', 'All stored search queries are removed. Saved searches stay.'), confirm: t('Löschen', 'Delete'), danger: true }))) return;
    setBusy('history');
    try { const n = await history.clear(); setOut({ what: 'history', tone: 'ok', text: t(`${fmtNum(n)} Einträge gelöscht.`, `${fmtNum(n)} entries deleted.`) }); } catch (e) { setOut({ what: 'history', tone: 'error', text: errorText(e) }); } finally { setBusy(null); }
  };
  return (
    <>
      <Group title={t('Aufbewahrung', 'Retention')} note={t('Der Aufbewahrungsdienst löscht beim Start und dann alle 6 Stunden, was älter ist. Meldungen und Ereignisse, die ein Fall oder eine Fundstelle nennt, bleiben immer.', 'The retention service deletes anything older at start and every 6 hours after. Articles and events that a case or finding refers to always stay.')}>
        <NumberRow k="privacy.eventsDays" label={t('Ereignisse', 'Events')} min={1} max={3650} unit={t('Tage', 'days')} />
        <NumberRow k="privacy.newsDays" label={t('Nachrichtenmeldungen', 'News articles')} min={1} max={3650} unit={t('Tage', 'days')} hint={t('Ältere Meldungen holt der Feeddienst auch nicht neu.', 'The feed service also does not fetch older articles again.')} />
        <NumberRow k="privacy.logDays" label={t('Abrufprotokoll und Suchverlauf', 'Fetch log and search history')} min={1} max={365} unit={t('Tage', 'days')} />
        <NumberRow k="aviation.retentionHours" label={t('Flugpositionen', 'Aircraft positions')} min={0} max={720} unit="h" hint={t('0 = nichts aufheben.', '0 = keep nothing.')} />
        <NumberRow k="maritime.retentionHours" label={t('Schiffspositionen', 'Vessel positions')} min={0} max={720} unit="h" hint={t('0 = nichts aufheben.', '0 = keep nothing.')} />
        <Row label={t('Fristen jetzt anwenden', 'Apply periods now')}>
          <Button size="sm" icon={Eraser} loading={busy === 'prune'} onClick={() => void prune()}>{t('Jetzt aufräumen', 'Clean up now')}</Button>
          {out?.what === 'prune' && <Result tone={out.tone}>{out.text}</Result>}
        </Row>
      </Group>

      <Group title={t('Eingebettete Drittanbieter', 'Embedded third parties')}><Consents /></Group>

      <Group title="Discord">
        <SwitchRow
          k="discord.presence" label={t('Discord-Status anzeigen', 'Show Discord status')}
          hint={t(
            'Zeigt in Discord „Palantir GOTHAM“ mit Logo und Laufzeit an. Es werden keine Inhalte übertragen (keine Fälle, Suchen oder Orte). Funktioniert nur, wenn Discord auf diesem PC läuft. Hinweis: Damit sehen Discord und alle, die den Status sehen können, wann Palantir GOTHAM genutzt wird. Discord erkennt das Programm unabhängig davon auch selbst; das lässt sich in Discord unter „Aktivitätsprivatsphäre“ abschalten.',
            'Shows “Palantir GOTHAM” with logo and running time in Discord. No content is transmitted (no cases, searches or places). Only works while Discord is running on this PC. Note: Discord and everyone who can see the status will then see when Palantir GOTHAM is in use. Discord also detects the program on its own, independently of this switch; this can be turned off in Discord under “Activity Privacy”.',
          )}
        />
      </Group>

      <Group title={t('Suchverlauf', 'Search history')}>
        <Row label={t('Gespeicherte Suchanfragen', 'Stored search queries')} hint={t('Dienen der Autovervollständigung. Sie verlassen den Rechner nicht.', 'Used for autocompletion. They do not leave the computer.')}>
          <Button size="sm" icon={History} loading={busy === 'history'} onClick={() => void clearHistory()}>{t('Suchverlauf löschen …', 'Delete search history …')}</Button>
          {out?.what === 'history' && <Result tone={out.tone}>{out.text}</Result>}
        </Row>
      </Group>

      <Group title={t('Was die App schützt', 'What the app protects')}>
        <ul className="set-note set-pad set-facts">
          <li>
            {t('Keine Telemetrie: Die App sendet nichts über ihre Nutzung an Dritte.', 'No telemetry: the app sends nothing about its use to third parties.')}
            {discord && ` ${t('Einzige Ausnahme ist der Discord-Status oben, solange er eingeschaltet ist: nur App-Name, Logo und Laufzeit.', 'The only exception is the Discord status above while it is switched on: only app name, logo and running time.')}`}
          </li>
          <li>{t('Schlüssel liegen im Windows-Anmeldespeicher. Die Oberfläche kennt nur „hinterlegt“ und die letzten vier Zeichen; Protokolle und Exporte enthalten keine Schlüssel.', 'Keys are kept in the Windows Credential Manager. The interface only knows “stored” and the last four characters; logs and exports contain no keys.')}</li>
          <li>{t('Abrufe macht nur der lokale Kern, und nur an freigegebene Hosts. Private und lokale Adressen sind gesperrt.', 'Only the local core fetches, and only from allowed hosts. Private and local addresses are blocked.')}</li>
          <li>{t('Fremde Inhalte erscheinen als Text, nie als ausführbares HTML. Inhalte an GOTHAM AI gehen erst nach sichtbarem Umfang und Bestätigung hinaus.', 'Third-party content appears as text, never as executable HTML. Content for GOTHAM AI only leaves after a visible scope and confirmation.')}</li>
        </ul>
      </Group>

      <NotYet items={[
        { label: t('Suchverlauf abschalten', 'Switch off search history'), reason: t('Den Schlüssel privacy.searchHistory liest die Suche noch nicht; sie speichert jede ausgeführte Anfrage. Löschen ist oben möglich, die Frist für das Protokoll gilt auch für den Verlauf.', 'The search does not read privacy.searchHistory yet; it stores every executed query. Deleting is possible above, and the log period also applies to the history.') },
      ]} />
    </>
  );
}
