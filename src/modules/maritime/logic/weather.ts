/**
 * Seegang an festen Punkten (Open-Meteo Marine, Modellwerte, Bericht C). Die Punkte liegen auf See vor den priorisierten
 * Regionen aus Anforderung 15 und in finnischen Gewässern. Liegt ein Punkt im Modell an Land, liefert Open-Meteo `null`;
 * der Punkt entfällt dann und wird gezählt, statt einen Wert zu erfinden.
 */
import type { SourceResult } from '@/core/source';
import { fetchSeaStates } from '@/sources/maritime.source';
import type { SeaPoint } from './parse';
import type { SeaState } from './types';

const P = (id: string, de: string, en: string, lat: number, lon: number): SeaPoint => ({ id, name: { de, en }, lat, lon });

export const SEA_POINTS: readonly SeaPoint[] = [
  P('german-bight', 'Deutsche Bucht (Helgoland)', 'German Bight (Heligoland)', 54.2, 7.9),
  P('off-sylt', 'Vor Sylt', 'Off Sylt', 54.9, 7.9),
  P('outer-elbe', 'Außenelbe', 'Outer Elbe', 54.0, 8.15),
  P('outer-weser', 'Jade und Weser (außen)', 'Outer Jade and Weser', 53.95, 7.9),
  P('off-borkum', 'Vor Borkum (Ems)', 'Off Borkum (Ems)', 53.75, 6.6),
  P('outer-flensburg', 'Flensburger Förde (außen)', 'Outer Flensburg Fjord', 54.85, 10.0),
  P('kiel-bay', 'Kieler Bucht', 'Bay of Kiel', 54.55, 10.4),
  P('fehmarn-belt', 'Fehmarnbelt', 'Fehmarn Belt', 54.6, 11.2),
  P('luebeck-bay', 'Lübecker Bucht', 'Bay of Lübeck', 54.05, 10.95),
  P('off-warnemuende', 'Vor Warnemünde', 'Off Warnemünde', 54.25, 12.05),
  P('arkona', 'Arkonasee', 'Arkona Sea', 54.85, 13.6),
  P('pomeranian-bay', 'Pommersche Bucht', 'Pomeranian Bay', 54.15, 14.1),
  P('great-belt', 'Großer Belt', 'Great Belt', 55.5, 10.95),
  P('kattegat', 'Kattegat', 'Kattegat', 56.7, 11.6),
  P('skagerrak', 'Skagerrak', 'Skagerrak', 57.85, 9.5),
  P('gulf-of-finland', 'Finnischer Meerbusen (vor Helsinki)', 'Gulf of Finland (off Helsinki)', 59.95, 24.95),
  P('aland-sea', 'Ålandsee', 'Sea of Åland', 60.0, 19.5),
  P('bothnian-sea', 'Bottensee', 'Bothnian Sea', 61.5, 20.0),
];

/** Seegang an allen Punkten, ein Abruf; `missing` zählt Punkte ohne Modellwert */
export async function seaStates(signal?: AbortSignal): Promise<{ states: SeaState[]; missing: number; result: SourceResult<SeaState[]> }> {
  const result = await fetchSeaStates([...SEA_POINTS], { signal });
  const states = result.data.filter((s) => s.waveHeightM != null);
  return { states, missing: result.data.length - states.length, result };
}
