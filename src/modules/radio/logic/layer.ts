/** Weltradio: Sender als Kartenobjekte der Ebene `radio-stations`. */
import { bi } from '@/core/i18n';
import type { GeoItem, LayerContext } from '@/core/types';
import { RADIO_SOURCE } from '@/sources/radio.source';
import { stationsForView } from './catalog';
import { CATEGORY_COLOR, CATEGORY_LABEL } from './stations';
import type { RadioStation } from './types';

export const RADIO_LAYER = 'radio-stations';
export const RADIO_ATTRIBUTION = 'Radio Browser (radio-browser.info) · Programme: der jeweilige Sender';

/** Format für Menschen: „MP3 128 kbit/s" */
export const formatText = (s: Pick<RadioStation, 'codec' | 'bitrate'>) => (s.bitrate ? `${s.codec} ${s.bitrate} kbit/s` : s.codec);

/** Ort für Menschen: „Berlin, Germany" */
export const placeText = (s: Pick<RadioStation, 'state' | 'country' | 'countryCode'>) =>
  [s.state, s.country || s.countryCode].filter((x, i, all) => x && all.indexOf(x) === i).join(', ');

export function stationItem(s: RadioStation, fetchedAt: number): GeoItem {
  const category = s.categories[0] ?? 'other';
  return {
    id: `${RADIO_SOURCE}:${s.uuid}`, layerId: RADIO_LAYER, lat: s.lat, lon: s.lon, title: s.name,
    summary: [placeText(s), formatText(s), bi(CATEGORY_LABEL[category])].filter(Boolean).join(' · '),
    category, color: CATEGORY_COLOR[category],
    country: s.countryCode || undefined, region: s.state || undefined,
    // Link zum Sender: Pflichtangabe neben „Radio Browser"
    url: s.homepage ?? undefined,
    fetchedAt, sourceId: RADIO_SOURCE, sourceName: 'Radio Browser',
    props: {
      station: s, uuid: s.uuid, codec: s.codec, bitrate: s.bitrate, tags: s.tags, languages: s.languages, clicks24h: s.clicks, votes: s.votes,
      homepage: s.homepage, lastCheckOkAt: s.lastCheckOkAt, categories: s.categories,
    },
  };
}

/** Station eines Kartenobjekts dieser Ebene (Klick in der Karte), sonst null */
export function stationOf(item: Pick<GeoItem, 'layerId' | 'props'> | null | undefined): RadioStation | null {
  const s = item?.layerId === RADIO_LAYER ? (item.props?.station as RadioStation | undefined) : undefined;
  return s && typeof s.uuid === 'string' ? s : null;
}

export async function radioLayer(ctx: LayerContext): Promise<GeoItem[]> {
  const view = await stationsForView(ctx);
  return view.stations.map((s) => stationItem(s, view.fetchedAt));
}
