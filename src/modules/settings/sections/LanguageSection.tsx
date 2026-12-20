/** Language: Sprache der Oberfläche. Datums- und Zahlenformat folgen ihr; Inhalte der Quellen bleiben in ihrer Sprache. */
import { fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { KeyValue, useNow } from '@/ui';
import { Group, SegRow } from '../parts';

export default function LanguageSection() {
  const t = useT();
  const now = useNow(1000);
  return (
    <>
      <Group title={t('Oberfläche', 'Interface')}>
        <SegRow
          k="general.language" label={t('Sprache', 'Language')}
          hint={t('Wirkt sofort auf Menüs, Meldungen, Kartenbeschriftungen und Berichte. Nachrichten, Quellenangaben und Dokumente bleiben in der Sprache, in der der Anbieter sie liefert.', 'Applies immediately to menus, messages, map labels and reports. News, source notes and documents stay in the language the provider delivers them in.')}
          options={[{ value: 'de', label: 'Deutsch' }, { value: 'en', label: 'English' }]}
        />
      </Group>
      <Group title={t('Formate in dieser Sprache', 'Formats in this language')}>
        <div className="set-pad">
          <KeyValue items={[
            { label: t('Datum und Uhrzeit (jetzt)', 'Date and time (now)'), value: fmtDateTime(now), mono: true },
            { label: t('Zahl', 'Number'), value: fmtNum(1234567.89, 2), mono: true },
            { label: t('Zeitzone dieses Rechners', 'Time zone of this computer'), value: Intl.DateTimeFormat().resolvedOptions().timeZone, mono: true },
          ]} />
          <p className="set-note">{t('Zeiten erscheinen in der Ortszeit des Rechners. Die Statusleiste zeigt zusätzlich UTC und die deutsche Ortszeit.', 'Times appear in the local time of this computer. The status bar also shows UTC and German local time.')}</p>
        </div>
      </Group>
    </>
  );
}
