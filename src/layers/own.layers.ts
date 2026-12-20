/** Kartenebenen „Eigene Daten" (Anforderung 07.8). Alles liegt lokal in der Datenbank; kein Abruf aus dem Netz. */
import type { Bi, LayerDef } from '@/core/types';
import { listLocations, loadCaseItems, loadImportItems, locationItem, OWN_LAYERS, type OwnKind } from '@/modules/map/logic/own';

const LOCAL: Bi = { de: 'Eigene, lokal gespeicherte Daten', en: 'Your own, locally stored data' };
// refreshSec 0: einmal laden. Nach jeder Änderung stößt der Dienst `own-layers-sync` (modules/map/logic/service.ts) das Neuladen an.
const base = { category: 'own', color: 'var(--cat-own)', sourceIds: [] as string[], refreshSec: 0, timeless: true, coverage: LOCAL, quality: 'research' } as const;
const locations = (kind: OwnKind) => async () => (await listLocations(kind)).map((l) => locationItem(l));

export default [
  {
    ...base, id: OWN_LAYERS.markers, de: 'Eigene Markierungen', en: 'Own markers', order: 10, render: 'point', icon: 'pin', label: true, defaultOn: true,
    description: { de: 'Selbst gesetzte Punkte und gezeichnete Linien.', en: 'Points you placed and lines you drew.' },
    load: locations('marker'),
  },
  {
    ...base, id: OWN_LAYERS.cases, de: 'Recherchefälle', en: 'Research cases', order: 20, render: 'point', icon: 'document', color: 'var(--series-4)', label: true,
    description: {
      de: 'Verortete Inhalte offener Fälle: Orte mit Fallbezug und abgelegte Kartenobjekte. Archivierte Fälle erscheinen nicht.',
      en: 'Located contents of open cases: places linked to a case and stored map objects. Archived cases are not shown.',
    },
    load: loadCaseItems,
  },
  {
    ...base, id: OWN_LAYERS.places, de: 'Gespeicherte Orte', en: 'Saved places', order: 30, render: 'point', icon: 'diamond', color: 'var(--series-2)', label: true, defaultOn: true,
    description: { de: 'Orte und Adressen, die du gespeichert hast.', en: 'Places and addresses you saved.' },
    load: locations('place'),
  },
  {
    ...base, id: OWN_LAYERS.geojson, de: 'Importierte GeoJSON-Dateien', en: 'Imported GeoJSON files', order: 40, render: 'area', icon: 'triangle', color: 'var(--series-5)', cluster: true,
    description: {
      de: 'Inhalte importierter GeoJSON-Dateien (WGS84). Einzelne Dateien lassen sich in der Importliste aus- und einblenden.',
      en: 'Contents of imported GeoJSON files (WGS84). Single files can be hidden or shown in the import list.',
    },
    load: loadImportItems,
  },
  {
    ...base, id: OWN_LAYERS.regions, de: 'Benutzerdefinierte Regionen', en: 'Custom regions', order: 50, render: 'area', icon: 'square', color: 'var(--series-3)', label: true, defaultOn: true,
    description: { de: 'Selbst gezeichnete Flächen und Kreise, zum Beispiel Beobachtungsgebiete.', en: 'Areas and circles you drew, for example areas of interest.' },
    load: locations('region'),
  },
  {
    ...base, id: OWN_LAYERS.notes, de: 'Notizen', en: 'Notes', order: 60, render: 'point', icon: 'document', color: 'var(--series-8)', label: true, defaultOn: true,
    description: { de: 'Notizen, die an einem Ort auf der Karte hängen.', en: 'Notes attached to a place on the map.' },
    load: locations('note'),
  },
] satisfies LayerDef[];
