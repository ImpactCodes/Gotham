/** Notifications: Desktop-Meldungen (`core/actions.ts notify`) und Alarme der Watchlists (`watchlists/logic/notify.ts`). */
import { useState } from 'react';
import { BellRing } from 'lucide-react';
import { notify } from '@/core/actions';
import { useT } from '@/core/i18n';
import { IN_TAURI } from '@/core/rpc';
import { useSetting } from '@/core/settings';
import { Button } from '@/ui';
import { PRIORITIES, PRIORITY_LABEL } from '@/modules/watchlists/logic';
import { Group, NotYet, Result, Row, SelectRow, SwitchRow } from '../parts';

function Permission() {
  const t = useT();
  const [perm, setPerm] = useState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  if (IN_TAURI) return <span className="set-inline-note">{t('Die Desktop-App meldet über Windows.', 'The desktop app notifies through Windows.')}</span>;
  if (perm === 'unsupported') return <span className="set-inline-note">{t('Dieser Browser kennt keine Desktop-Meldungen; es erscheint ein Hinweis in der App.', 'This browser has no desktop notifications; a notice appears in the app.')}</span>;
  return (
    <>
      <span className="set-inline-note">{perm === 'granted' ? t('Browser: erlaubt', 'Browser: allowed') : perm === 'denied' ? t('Browser: abgelehnt (in den Website-Einstellungen änderbar)', 'Browser: denied (change in the site settings)') : t('Browser: noch nicht gefragt', 'Browser: not asked yet')}</span>
      {perm === 'default' && <Button size="sm" onClick={() => void Notification.requestPermission().then(setPerm)}>{t('Erlaubnis anfragen', 'Request permission')}</Button>}
    </>
  );
}

export default function NotificationsSection() {
  const t = useT();
  const desktop = useSetting('notifications.desktop');
  const [sent, setSent] = useState(false);
  return (
    <>
      <Group title={t('Desktop', 'Desktop')}>
        <SwitchRow k="notifications.desktop" label={t('Desktop-Meldungen', 'Desktop notifications')} hint={t('Aus: Meldungen erscheinen nur in der App unten rechts.', 'Off: notifications only appear inside the app, bottom right.')} />
        <Row label={t('Berechtigung', 'Permission')}><Permission /></Row>
        <Row label={t('Probemeldung', 'Test notification')} hint={t('Sendet eine Meldung über denselben Weg wie ein Alarm.', 'Sends a notification the same way an alert does.')}>
          <Button size="sm" icon={BellRing} onClick={() => { void notify('Palantir GOTHAM', t('Probemeldung aus den Einstellungen', 'Test notification from the settings')); setSent(true); }}>{t('Senden', 'Send')}</Button>
          {sent && <Result tone="info">{desktop ? t('Gesendet. Erscheint nichts, fehlt die Berechtigung; dann kommt der Hinweis in der App.', 'Sent. If nothing appears, permission is missing; the in-app notice is shown instead.') : t('Gesendet als Hinweis in der App.', 'Sent as an in-app notice.')}</Result>}
        </Row>
      </Group>
      <Group title={t('Watchlists', 'Watchlists')} note={t('Je Watchlist lässt sich die Meldung zusätzlich abschalten. Viele Alarme auf einmal kommen als eine Sammelmeldung.', 'Notification can also be switched off per watchlist. Many alerts at once arrive as one digest.')}>
        <SwitchRow k="notifications.watchlists" label={t('Alarme melden', 'Notify alerts')} />
        <SelectRow k="notifications.minPriority" label={t('Ab Priorität', 'From priority')} options={PRIORITIES.map((p) => ({ value: p, label: t.bi(PRIORITY_LABEL[p]) }))} hint={t('Beendete Alarme melden nie.', 'Ended alerts never notify.')} />
      </Group>
      <NotYet items={[
        { label: t('Eilmeldungen als Desktop-Meldung', 'Breaking news as desktop notification'), reason: t('Der Schlüssel notifications.breakingNews hat keinen Empfänger: Die Nachrichtenlogik meldet Eilmeldungen nur in Ticker und Feed. Wer Meldungen zu einem Thema will, legt eine Watchlist an.', 'The key notifications.breakingNews has no receiver: the news logic only shows breaking news in ticker and feed. For notifications on a topic, create a watchlist.') },
      ]} />
    </>
  );
}
