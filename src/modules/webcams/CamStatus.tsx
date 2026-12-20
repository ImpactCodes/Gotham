/**
 * Status einer Kamera mit Begründung. Sonderfall: Ein Standbild ist erreichbar (Prüfung „ok“), der Anbieter nennt aber keine
 * Aufnahmezeit (SkylineWebcams, hamburg-webcam.com). Der Status der Logik bleibt dann „nicht geprüft“, weil sich das Alter des
 * Bildes nicht belegen lässt; die Oberfläche sagt stattdessen, was feststeht: „Standbild, ohne Zeitangabe“, mit dem Grund aus der
 * Prüfung und einem offenen Punkt statt eines gefüllten (belegt ist nur die Erreichbarkeit, nicht die Aktualität).
 */
import { fmtAgo } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { cx, Tooltip } from '@/ui';
import { STATUS, type CameraView } from './logic';
import { STATUS_COLOR } from './regions';

type T = ReturnType<typeof useT>;

/** Name einer Quelle laut Quellenregister, sonst die Kennung */
export const sourceName = (id: string): string => registry.sources.get(id)?.name ?? id;

export interface StatusInfo {
  label: string;
  color: string;
  /** Begründung für Tooltip und Fenster */
  tip: string;
  /** Erreichbar, aber Aktualität nicht belegt */
  open: boolean;
}

/** Erreichbares Standbild ohne Aufnahmezeit des Anbieters */
export const reachableWithoutTime = (c: Pick<CameraView, 'status' | 'kind' | 'check'>) => c.status === 'unknown' && c.kind === 'still' && c.check?.state === 'ok';

export function statusInfo(t: T, c: Pick<CameraView, 'status' | 'kind' | 'check'>, now = Date.now()): StatusInfo {
  const checked = c.check ? t(`Geprüft ${fmtAgo(c.check.at, now)}`, `Checked ${fmtAgo(c.check.at, now)}`) : t('Noch nicht geprüft', 'Not checked yet');
  const reason = c.check?.reason ? t.bi(c.check.reason) : null;
  if (reachableWithoutTime(c)) {
    return {
      label: t('Standbild, ohne Zeitangabe', 'Still image, no timestamp'), color: STATUS_COLOR.still, open: true,
      tip: `${reason ?? t('Bild erreichbar; der Anbieter nennt keine Aufnahmezeit.', 'Image reachable; the provider gives no capture time.')} ${t('Wie alt das Bild ist, lässt sich deshalb nicht sagen.', 'How old the image is therefore cannot be said.')} (${checked})`,
    };
  }
  return { label: t.bi(STATUS[c.status]), color: STATUS_COLOR[c.status], open: false, tip: reason ? `${reason} (${checked})` : checked };
}

/** Punkt in der Farbe des Status; offen, wenn nur die Erreichbarkeit belegt ist */
export const StatusDot = ({ info }: { info: StatusInfo }) => (
  <i className={cx('cam-dot', info.open && 'is-open')} style={info.open ? { color: info.color } : { background: info.color }} />
);

/** Status mit Wort und Begründung im Tooltip. `focusable`: per Tastatur erreichbar (Fensterleiste). */
export function CamStatus({ camera, now, focusable, className }: { camera: Pick<CameraView, 'status' | 'kind' | 'check'>; now?: number; focusable?: boolean; className?: string }) {
  const t = useT();
  const info = statusInfo(t, camera, now);
  return (
    <Tooltip content={info.tip}>
      <span className={cx('cam-status', className)} tabIndex={focusable ? 0 : undefined} data-cam="status" data-cam-status-open={info.open || undefined}>
        <StatusDot info={info} />{info.label}
      </span>
    </Tooltip>
  );
}
