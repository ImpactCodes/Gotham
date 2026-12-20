import { ExternalLink, ShieldCheck, SkipBack, SkipForward, Tv, VolumeX } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { getSetting } from '@/core/settings';
import { activeView, openView, toast, useUi } from '@/core/store';
import type { CommandDef } from '@/core/types';
import { CHANNELS, YOUTUBE_CONSENT } from './logic';
import { setEmbedConsent } from './media/hooks';
import { currentChannel, selectChannel, stepChannel, toggleMute } from './state';

const group = { de: 'Live-TV', en: 'Live TV' };

/** Zeigt den Player: in der Ansicht LIVE TV bleibt er dort, sonst kommt das Panel im Dashboard nach vorn. */
function showPlayer() {
  if (activeView(useUi.getState()) === 'tv') return;
  openView('global');
  bus.emit('panel:focus', { panelId: 'live-tv' });
}

const commands: CommandDef[] = [
  { id: 'tv.next', de: 'Nächster Sender', en: 'Next channel', icon: SkipForward, group, keywords: 'tv zappen', run: () => stepChannel(1) },
  { id: 'tv.prev', de: 'Vorheriger Sender', en: 'Previous channel', icon: SkipBack, group, keywords: 'tv zappen', run: () => stepChannel(-1) },
  { id: 'tv.mute', de: 'Ton an oder aus', en: 'Toggle sound', icon: VolumeX, group, keywords: 'stumm mute lautstärke', run: toggleMute },
  { id: 'tv.panel', de: 'Live-TV im Dashboard zeigen', en: 'Show live TV on the dashboard', icon: Tv, group, run: () => { openView('global'); bus.emit('panel:focus', { panelId: 'live-tv' }); } },
  { id: 'tv.page', de: 'Seite des laufenden Senders öffnen', en: "Open current broadcaster's site", icon: ExternalLink, group, run: () => openExternal(currentChannel().pageUrl) },
  {
    id: 'tv.consent', de: 'YouTube-Zustimmung erteilen oder widerrufen', en: 'Grant or revoke YouTube consent', icon: ShieldCheck, group, keywords: 'datenschutz privacy einbettung',
    run: () => {
      const on = getSetting('privacy.embedConsent')[YOUTUBE_CONSENT] === true;
      setEmbedConsent(YOUTUBE_CONSENT, !on);
      toast('ok', on
        ? tr('Zustimmung widerrufen: YouTube-Player werden nicht mehr geladen.', 'Consent revoked: YouTube players are no longer loaded.')
        : tr('Zustimmung erteilt: YouTube-Player dürfen geladen werden.', 'Consent granted: YouTube players may be loaded.'));
    },
  },
  ...CHANNELS.map((c): CommandDef => ({
    id: `tv.channel.${c.id}`, de: `Sender: ${c.name}`, en: `Channel: ${c.name}`, icon: Tv, group, keywords: `${c.publisher} tv`,
    run: () => { selectChannel(c.id); showPlayer(); },
  })),
];
export default commands;
