import type { Bi } from '@/core/types';

/** Die einzigen Klassen, die das Modul je ausgibt. Alles andere verwirft `decode.ts`. */
export type CvClass =
  | 'person' | 'car' | 'truck' | 'bus' | 'motorcycle' | 'bicycle' | 'train' | 'ship' | 'aircraft' | 'animal';

export const CV_CLASSES: readonly ({ id: CvClass } & Bi)[] = [
  { id: 'person', de: 'Person', en: 'Person' },
  { id: 'car', de: 'PKW', en: 'Car' },
  { id: 'truck', de: 'LKW', en: 'Truck' },
  { id: 'bus', de: 'Bus', en: 'Bus' },
  { id: 'motorcycle', de: 'Motorrad', en: 'Motorcycle' },
  { id: 'bicycle', de: 'Fahrrad', en: 'Bicycle' },
  { id: 'train', de: 'Zug', en: 'Train' },
  { id: 'ship', de: 'Schiff', en: 'Ship' },
  { id: 'aircraft', de: 'Flugzeug', en: 'Aircraft' },
  { id: 'animal', de: 'Tier', en: 'Animal' },
];

/** COCO-Index (0–79) → Klasse. 14–23: Vogel, Katze, Hund, Pferd, Schaf, Kuh, Elefant, Bär, Zebra, Giraffe. */
const FROM_COCO: Readonly<Record<number, CvClass>> = {
  0: 'person', 1: 'bicycle', 2: 'car', 3: 'motorcycle', 4: 'aircraft', 5: 'bus', 6: 'train', 7: 'truck', 8: 'ship',
  14: 'animal', 15: 'animal', 16: 'animal', 17: 'animal', 18: 'animal',
  19: 'animal', 20: 'animal', 21: 'animal', 22: 'animal', 23: 'animal',
};

export const classOfCoco = (index: number): CvClass | null => FROM_COCO[index] ?? null;

/** Rechteck im Quellbild, alle Werte relativ (0–1) zu Breite und Höhe. */
export interface Box { x: number; y: number; w: number; h: number }

export interface Detection { cls: CvClass; confidence: number; box: Box }

/** Anzahl je Klasse für genau dieses Bild. Es wird nichts über mehrere Bilder summiert oder zugeordnet. */
export function countByClass(detections: readonly Detection[]): Record<CvClass, number> {
  const counts = Object.fromEntries(CV_CLASSES.map((c) => [c.id, 0])) as Record<CvClass, number>;
  for (const d of detections) counts[d.cls]++;
  return counts;
}
