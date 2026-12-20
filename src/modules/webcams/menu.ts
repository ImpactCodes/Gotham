/** Kontextmenü einer Kamera; dasselbe in Kachel, Tabelle, Wand und Fenster. */
import { ExternalLink, LayoutGrid, MapPin, PanelTopOpen, Pencil, RefreshCw, Star, Trash2 } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { tr } from '@/core/i18n';
import { toast, toastError, type MenuItem } from '@/core/store';
import { confirmDialog } from '@/ui';
import { checkCamera, removeOwnCamera, type CameraView } from './logic';
import { addToWall, openCamera, showCameraOnMap, toggleCameraFavorite, useCamUi } from './state';

export const OWN_SOURCE = 'webcams-own';
export const isOwn = (c: { sourceId: string }) => c.sourceId === OWN_SOURCE;

export async function deleteOwnCamera(c: CameraView): Promise<void> {
  const ok = await confirmDialog({
    title: tr('Eigene Kamera löschen?', 'Delete own camera?'),
    text: tr(`„${c.name}“ wird aus der Liste und von der Karte entfernt.`, `“${c.name}” is removed from the list and the map.`),
    confirm: tr('Löschen', 'Delete'), danger: true,
  });
  if (!ok) return;
  try {
    await removeOwnCamera(c.id);
    toast('ok', tr(`Kamera gelöscht: ${c.name}`, `Camera deleted: ${c.name}`));
  } catch (e) {
    toastError(tr('Kamera nicht gelöscht', 'Camera not deleted'), e);
  }
}

export function cameraMenu(c: CameraView, favorite: boolean, opts: { open?: boolean } = {}): MenuItem[] {
  const items: MenuItem[] = [];
  if (opts.open !== false) items.push({ label: tr('Kamera öffnen', 'Open camera'), icon: PanelTopOpen, run: () => openCamera(c.id) });
  items.push(
    { label: tr('Auf Karte zeigen', 'Show on map'), icon: MapPin, run: () => showCameraOnMap(c) },
    { label: tr('Zur Kamerawand hinzufügen', 'Add to camera wall'), icon: LayoutGrid, disabled: c.kind === 'external', run: () => addToWall(c.id, c.name) },
    { label: favorite ? tr('Aus Favoriten entfernen', 'Remove from favourites') : tr('Als Favorit merken', 'Add to favourites'), icon: Star, checked: favorite, run: () => toggleCameraFavorite(c.id, !favorite) },
    { separator: true },
    { label: tr('Status neu prüfen', 'Re-check status'), icon: RefreshCw, run: () => void checkCamera(c.id, { fresh: true }) },
    { label: tr('Seite des Betreibers öffnen', "Open operator's site"), icon: ExternalLink, disabled: !c.pageUrl, run: () => void openExternal(c.pageUrl) },
  );
  if (isOwn(c)) {
    items.push(
      { separator: true },
      { label: tr('Eigene Kamera bearbeiten', 'Edit own camera'), icon: Pencil, run: () => useCamUi.setState({ own: { id: c.id } }) },
      { label: tr('Eigene Kamera löschen', 'Delete own camera'), icon: Trash2, danger: true, run: () => void deleteOwnCamera(c) },
    );
  }
  return items;
}
