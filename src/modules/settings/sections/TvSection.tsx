/** Television: Qualität, Lautstärke, sichtbare Sender, Zustimmung zum YouTube-Player. Gelesen von `tv/TvDeck.tsx` und `tv/state.ts`. */
import { useT } from '@/core/i18n';
import { setSetting, useSetting } from '@/core/settings';
import { Checkbox, Select, Slider } from '@/ui';
import { CHANNELS, YOUTUBE_CONSENT } from '@/modules/tv/logic';
import { Group, NotYet, ResetButton, Row } from '../parts';

const QUALITIES = ['auto', '1080', '720', '540', '480', '360'];
const PLAYBACK: Record<string, [string, string]> = {
  hls: ['Stream des Senders', 'Broadcaster stream'], youtube: ['offizieller YouTube-Player', 'official YouTube player'], external: ['nur externer Link', 'external link only'],
};

export default function TvSection() {
  const t = useT();
  const quality = useSetting('tv.quality');
  const volume = useSetting('tv.volume');
  const hidden = useSetting('tv.hiddenChannels');
  const consent = useSetting('privacy.embedConsent');
  const qualities = QUALITIES.includes(quality) ? QUALITIES : [...QUALITIES, quality];
  const toggle = (id: string, visible: boolean) => setSetting('tv.hiddenChannels', visible ? hidden.filter((h) => h !== id) : [...hidden, id]);
  return (
    <>
      <Group title={t('Wiedergabe', 'Playback')}>
        <Row label={t('Qualität', 'Quality')} k="tv.quality" hint={t('Höchste Stufe bei Streams der Sender. Bietet ein Sender sie nicht an, nimmt der Player die nächstkleinere.', 'Highest level for broadcaster streams. If a channel does not offer it, the player takes the next lower one.')}>
          <Select className="set-select" label={t('Qualität', 'Quality')} value={quality} onChange={(v) => setSetting('tv.quality', v)} options={qualities.map((q) => ({ value: q, label: q === 'auto' ? t('Automatisch', 'Automatic') : t(`höchstens ${q}p`, `at most ${q}p`) }))} />
        </Row>
        <Row label={t('Lautstärke', 'Volume')} k="tv.volume" hint={t('Startet stumm; die Lautstärke gilt, sobald der Ton eingeschaltet wird.', 'Starts muted; the volume applies once sound is switched on.')}>
          <div className="set-scale"><Slider hideLabel label={t('Lautstärke', 'Volume')} min={0} max={1} step={0.05} value={volume} onChange={(v) => setSetting('tv.volume', Math.round(v * 100) / 100)} format={(v) => `${Math.round(v * 100)} %`} /></div>
        </Row>
        <Row label={t('YouTube-Player', 'YouTube player')} hint={t('Ohne Zustimmung lädt die App keinen YouTube-Player; dabei gehen IP-Adresse und Browserdaten an Google.', 'Without consent the app loads no YouTube player; doing so sends IP address and browser data to Google.')}>
          <Checkbox
            label={t('Laden erlaubt', 'Loading allowed')} checked={consent[YOUTUBE_CONSENT] === true}
            onChange={(on) => setSetting('privacy.embedConsent', { ...consent, [YOUTUBE_CONSENT]: on })}
          />
        </Row>
      </Group>

      <Group title={t('Sender', 'Channels')} actions={<ResetButton k="tv.hiddenChannels" text={t('alle sichtbar', 'all visible')} />} note={t('Ausgeblendete Sender fehlen in Senderleiste und Palette. Gezeigt wird nur, was der Sender selbst veröffentlicht.', 'Hidden channels are missing from the channel bar and palette. Only what the broadcaster publishes itself is shown.')}>
        <table className="set-table">
          <thead><tr><th>{t('Sichtbar', 'Visible')}</th><th>{t('Sender', 'Channel')}</th><th>{t('Herausgeber', 'Publisher')}</th><th>{t('Wiedergabe', 'Playback')}</th></tr></thead>
          <tbody>
            {CHANNELS.map((c) => (
              <tr key={c.id}>
                <td><Checkbox hideLabel label={t(`${c.name} sichtbar`, `${c.name} visible`)} checked={!hidden.includes(c.id)} onChange={(on) => toggle(c.id, on)} /></td>
                <td>{c.name}</td>
                <td className="is-dim">{c.publisher}</td>
                <td className="is-dim">{t(...(PLAYBACK[c.playback] ?? [c.playback, c.playback]))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Group>

      <NotYet items={[
        { label: t('Ton beim Start, automatische Wiedergabe', 'Sound at start, autoplay'), reason: t('Die Schlüssel tv.muted und tv.autoplay liest der Player nicht: Er startet immer stumm und spielt den gewählten Sender ab, sobald das Panel sichtbar ist.', 'The player does not read tv.muted and tv.autoplay: it always starts muted and plays the chosen channel once the panel is visible.') },
      ]} />
    </>
  );
}
