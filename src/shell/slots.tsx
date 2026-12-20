/**
 * Öffentliche Schnittstelle der Hülle für Fachmodule: Inhalte in die Kopfzeile des umgebenden Bereichs setzen.
 * Import: `import { HeaderSlot, usePanelFrame, useArea } from '@/shell/slots'`.
 */
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface PanelFrame {
  /** Zähler neben dem Titel */
  count?: number;
  /** Pulsierender Punkt: nur setzen, solange der Inhalt wirklich live aktualisiert wird */
  live?: boolean;
  /** Ersetzt den Titel aus der Registrierung */
  title?: string;
}

export interface AreaInfo {
  /** Kennung des Bereichs: Panel-Kennung oder `map` */
  areaId: string;
  /** Läuft in einem eigenen Betriebssystemfenster */
  detached: boolean;
  maximized: boolean;
}

interface AreaContextValue extends AreaInfo {
  metaEl: HTMLElement | null;
  actionsEl: HTMLElement | null;
  setFrame(frame: PanelFrame): void;
}

export const AreaContext = createContext<AreaContextValue | null>(null);

/** Angaben zum umgebenden Bereich; null außerhalb eines Bereichs der Hülle. */
export function useArea(): AreaInfo | null {
  const ctx = useContext(AreaContext);
  return ctx && { areaId: ctx.areaId, detached: ctx.detached, maximized: ctx.maximized };
}

/**
 * Rendert Kinder in die Kopfzeile des umgebenden Bereichs.
 * `actions`: Schaltflächen links von Abdocken/Maximieren/Ausblenden · `meta`: Text neben dem Titel (Zeit, Status).
 */
export function HeaderSlot({ place = 'actions', children }: { place?: 'actions' | 'meta'; children: ReactNode }) {
  const ctx = useContext(AreaContext);
  const el = place === 'meta' ? ctx?.metaEl : ctx?.actionsEl;
  return el ? createPortal(children, el) : null;
}

/** Meldet Zähler, Live-Punkt oder einen eigenen Titel an den Rahmen des Bereichs. */
export function usePanelFrame({ count, live, title }: PanelFrame) {
  const ctx = useContext(AreaContext);
  const setFrame = ctx?.setFrame;
  useEffect(() => {
    setFrame?.({ count, live, title });
  }, [setFrame, count, live, title]);
  useEffect(() => () => setFrame?.({}), [setFrame]);
}
