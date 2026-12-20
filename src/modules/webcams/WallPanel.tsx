import { CamDialogs } from './CamDialogs';
import { CameraWall } from './CameraWall';

/** Panel `camera-wall`: die Kamerawand als Bereich im Dashboard oder im eigenen Fenster (zweiter Monitor) */
export default function WallPanel() {
  return (
    <>
      <CameraWall variant="panel" />
      <CamDialogs />
    </>
  );
}
