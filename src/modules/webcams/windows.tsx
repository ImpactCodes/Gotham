import { lazy } from 'react';
import { Video } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';
import { cameraById } from './logic';
import { cameraIdOf } from './state';

export default [
  {
    kind: 'webcam', width: 440, icon: Video, Component: lazy(() => import('./CameraWindow')),
    // Öffnen: openWindow('webcam', { cameraId }) oder mit dem Kartenobjekt { item }
    title: (props) => {
      const id = cameraIdOf(props);
      return (id && cameraById(id)?.name) || (props as { item?: { title?: string } } | null)?.item?.title || tr('Kamera', 'Camera');
    },
  },
] satisfies WindowDef[];
