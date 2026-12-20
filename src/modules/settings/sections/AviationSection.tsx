/**
 * Aviation: Aktualisierungsmodus mit Laufzeit aus dem echten Restkontingent, Anbieter, Tageskontingent, Darstellung und
 * Speicherdauer. Modus und Anbieter gehen über die Funktionen der Flugradar-Logik, weil diese eine abweichende
 * Intervallvorgabe des Quellenmanagers mit zurücksetzen.
 */
import { fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { DEFAULTS, useSetting } from '@/core/settings';
import { Badge, Meter, NumberInput, Segmented } from '@/ui';
import { MAX_INTERVAL_SEC, MIN_INTERVAL_SEC, MODES, setInterpolate, setMode, setProvider, setShowGround, useBudget, type AviationMode } from '@/modules/aviation/logic';
import { useSourceList } from '@/modules/datasources/logic';
import { fmtInterval, HealthMark } from '@/modules/datasources/present';
import { Group, NotYet, NumberRow, ResetButton, Row, SwitchRow } from '../parts';

const fmtRuntime = (sec: number | null) => (sec == null ? '–' : sec >= 3600 ? `${fmtNum(sec / 3600, 1)} h` : `${fmtNum(Math.round(sec / 60))} min`);

function BudgetTable() {
  const t = useT();
  const b = useBudget();
  return (
    <>
      <div className="set-pad">
        {b.limit != null ? (
          <Meter
            label={t('Kontingent heute', 'Quota today')} value={b.used} max={b.limit}
            text={t(`${fmtNum(b.used)} von ${fmtNum(b.limit)} ${b.fromHeader ? '(laut Anbieter)' : '(eigene Zählung)'}`, `${fmtNum(b.used)} of ${fmtNum(b.limit)} ${b.fromHeader ? '(per provider)' : '(own count)'}`)}
          />
        ) : <p className="set-note">{t('Für diesen Anbieter ist kein Tageskontingent bekannt.', 'No daily quota is known for this provider.')}</p>}
        {b.resetsAt && <p className="set-note">{t(`Zurückgesetzt am ${fmtDateTime(b.resetsAt)}.`, `Resets at ${fmtDateTime(b.resetsAt)}.`)}{b.pausedUntil ? ` ${t(`Der Anbieter verlangt eine Pause bis ${fmtDateTime(b.pausedUntil)}.`, `The provider requires a pause until ${fmtDateTime(b.pausedUntil)}.`)}` : ''}</p>}
      </div>
      <table className="set-table">
        <thead><tr><th>{t('Modus', 'Mode')}</th><th className="is-num">{t('Intervall', 'Interval')}</th><th className="is-num">{t('Reicht mit dem Rest', 'Lasts with remainder')}</th><th className="is-num">{t('Mit vollem Kontingent', 'With full quota')}</th><th /></tr></thead>
        <tbody>
          {b.modes.map((m) => (
            <tr key={m.mode} className={m.mode === b.mode ? 'is-active' : undefined}>
              <td><b>{m.label}</b></td>
              <td className="is-num">{fmtInterval(m.intervalSec)}</td>
              <td className="is-num">{fmtRuntime(m.runtimeLeftSec)}</td>
              <td className="is-num">{fmtRuntime(m.fullBudgetSec)}</td>
              <td>{m.mode === b.mode && <Badge tone="accent">{t('aktiv', 'active')}</Badge>} {m.mode === b.recommended && m.mode !== b.mode && <Badge tone="info">{t('empfohlen', 'recommended')}</Badge>} {m.lastsUntilReset === false && <Badge tone="warn">{t('reicht nicht bis zum Zurücksetzen', 'does not last until reset')}</Badge>}</td>
            </tr>
          ))}
        </tbody>
        <caption>{t('Abgefragt wird nur, solange eine Karte mit Flugzeugebene sichtbar ist. Ein Abruf deckt höchstens 250 NM um die Kartenmitte ab.', 'Requests only run while a map with an aircraft layer is visible. One request covers at most 250 NM around the map centre.')}</caption>
      </table>
    </>
  );
}

export default function AviationSection() {
  const t = useT();
  const mode = useSetting('aviation.mode') as AviationMode;
  const customSec = useSetting('aviation.customSec');
  const provider = useSetting('aviation.provider');
  const { sources } = useSourceList();
  const src = (id: string) => sources.find((s) => s.id === id);
  return (
    <>
      <Group title={t('Aktualisierung', 'Refresh')}>
        <Row label={t('Modus', 'Mode')} k="aviation.mode" reset={<ResetButton k="aviation.mode" onReset={() => setMode(DEFAULTS['aviation.mode'])} />} hint={t('Ein Wechsel setzt eine eigene Intervallvorgabe der Quelle im Quellenmanager zurück.', 'Switching resets an own interval of the source in the source manager.')}>
          <Segmented<AviationMode> size="sm" label={t('Modus', 'Mode')} value={mode} onChange={(m) => setMode(m)} options={MODES.map((m) => ({ value: m.id, label: m.label, title: `${t(m.de, m.en)}${m.intervalSec ? ` · ${m.intervalSec} s` : ''}` }))} />
        </Row>
        <Row label={t('Eigenes Intervall (CUSTOM)', 'Own interval (CUSTOM)')} k="aviation.customSec" disabled={mode !== 'custom'} hint={t(`Gilt nur im Modus CUSTOM, ${MIN_INTERVAL_SEC} bis ${MAX_INTERVAL_SEC} s.`, `Only applies in CUSTOM mode, ${MIN_INTERVAL_SEC} to ${MAX_INTERVAL_SEC} s.`)}>
          <NumberInput className="set-number" aria-label={t('Eigenes Intervall', 'Own interval')} value={customSec} min={MIN_INTERVAL_SEC} max={MAX_INTERVAL_SEC} unit="s" onChange={(v) => setMode('custom', v ?? DEFAULTS['aviation.customSec'])} />
        </Row>
        <NumberRow k="aviation.dailyBudget" label={t('Tageskontingent adsb.lol', 'Daily quota adsb.lol')} min={50} max={100000} step={50} hint={t('Eigene Obergrenze je UTC-Tag. Melden die Antworten des Anbieters ein Kontingent, gilt das.', 'Own limit per UTC day. If the provider’s responses report a quota, that one applies.')} />
      </Group>

      <Group title={t('Kontingent und Laufzeit', 'Quota and runtime')}><BudgetTable /></Group>

      <Group title={t('Anbieter', 'Provider')}>
        <Row label={t('Positionsdaten von', 'Positions from')} k="aviation.provider" reset={<ResetButton k="aviation.provider" onReset={() => setProvider('adsblol')} />}>
          <Segmented size="sm" label={t('Anbieter', 'Provider')} value={provider === 'opensky' ? 'opensky' : 'adsblol'} onChange={(p) => setProvider(p)} options={[{ value: 'adsblol', label: 'adsb.lol' }, { value: 'opensky', label: 'OpenSky Network' }]} />
          {src(provider === 'opensky' ? 'opensky' : 'adsblol') && <HealthMark health={src(provider === 'opensky' ? 'opensky' : 'adsblol')!.health} />}
        </Row>
        {provider === 'opensky' && src('opensky')?.health === 'needs_key' && <p className="set-pad set-note is-warn">{t('OpenSky braucht die Schlüssel opensky_id und opensky_secret (Bereich Datenquellen) und muss im Quellenmanager eingeschaltet sein.', 'OpenSky needs the keys opensky_id and opensky_secret (Data sources section) and must be switched on in the source manager.')}</p>}
      </Group>

      <Group title={t('Darstellung und Speicherung', 'Display and storage')}>
        <SwitchRow k="aviation.interpolate" label={t('Positionen zwischen Abrufen weiterrechnen', 'Extrapolate positions between requests')} hint={t('Geschätzte Positionen sind gekennzeichnet und enden nach kurzer Zeit.', 'Estimated positions are marked and stop after a short time.')} onChange={setInterpolate} />
        <SwitchRow k="aviation.showGround" label={t('Flugzeuge am Boden zeigen', 'Show aircraft on the ground')} onChange={setShowGround} />
        <NumberRow k="aviation.retentionHours" label={t('Flugverläufe speichern', 'Store flight tracks')} min={0} max={720} unit="h" hint={t('0 = nichts aufheben. Ältere Positionen löscht der Aufbewahrungsdienst alle 6 Stunden.', '0 = keep nothing. The retention service deletes older positions every 6 hours.')} />
      </Group>

      <NotYet items={[
        { label: t('Beschriftung der Flugzeuge', 'Aircraft labels'), reason: t('Der Schlüssel aviation.labels hat keinen Empfänger: Die Kartenebene beschriftet Flugzeuge ab mittlerem Zoom immer mit ihrem Titel (Rufzeichen oder Kennung).', 'The key aviation.labels has no receiver: the map layer always labels aircraft with their title (callsign or identifier) from medium zoom.') },
      ]} />
    </>
  );
}
