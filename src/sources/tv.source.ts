/** Fernsehsender im Quellenmanager. YouTube-Sender laufen über die Quelle „youtube" (webcams.source.ts). */
import { fetchSource } from '@/core/source';
import { tr } from '@/core/i18n';
import type { SourceDef } from '@/core/types';
import { CHANNELS, type ExternalChannel, type HlsChannel } from '@/modules/tv/logic/channels';

const common = (c: HlsChannel | ExternalChannel) => ({
  id: `tv-${c.id}`, name: c.name, publisher: c.publisher, homepage: c.pageUrl,
  category: 'tv' as const, attribution: c.publisher, intervalSec: 0,
  license: 'Alle Rechte beim Sender; nur private Wiedergabe, keine Weiterverbreitung',
});

const stream = (c: HlsChannel): SourceDef => ({
  ...common(c),
  purpose: { de: 'Live-Fernsehen über den Stream des Senders', en: "Live television via the broadcaster's stream" },
  access: 'free', accessNote: c.note, timeoutMs: 10_000,
  async test() {
    const { data } = await fetchSource(`tv-${c.id}`, {
      url: c.hlsUrl, expect: 'text', cacheTtlSec: 0, staleIfError: false,
      validate(body: string) {
        if (!body.trimStart().startsWith('#EXTM3U')) throw new Error(tr('keine HLS-Wiedergabeliste', 'not an HLS playlist'));
        return Math.max(1, body.match(/#EXT-X-STREAM-INF/g)?.length ?? 0);
      },
    });
    return { ok: true, count: data, message: tr(`Stream erreichbar, ${data} Qualitätsstufe(n)`, `Stream reachable, ${data} quality level(s)`) };
  },
});

const external = (c: ExternalChannel): SourceDef => ({
  ...common(c),
  purpose: { de: 'Live-Fernsehen, nur auf der Seite des Senders', en: "Live television, only on the broadcaster's website" },
  access: 'unavailable', accessNote: c.note,
  test: async () => ({ ok: false, message: tr(c.note.de, c.note.en) }),
});

const defs: SourceDef[] = CHANNELS.flatMap((c) =>
  c.playback === 'hls' ? [stream(c)] : c.playback === 'external' ? [external(c)] : []);
export default defs;
