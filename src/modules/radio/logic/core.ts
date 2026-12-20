/**
 * Weltradio: Befehle des Kerns (crates/gotham-core/src/radio.rs). Der Kern spielt nur Sender, die er selbst über ihre UUID
 * im Verzeichnis nachschlägt; eine Adresse nimmt er nicht an.
 */
import { rpc } from '@/core/rpc';

import type { RadioChunk, RadioEnded, RadioOpened } from '@/core/contracts';
export type { RadioChunk, RadioEnded, RadioOpened };

export interface RadioCore {
  open(uuid: string): Promise<RadioOpened>;
  read(session: string, opts?: { minBytes?: number; maxBytes?: number; waitMs?: number }): Promise<RadioChunk>;
  close(session: string): Promise<{ closed: boolean }>;
}

export const radioCore: RadioCore = {
  open: (uuid) => rpc('radio.open', { uuid }),
  read: (session, opts = {}) => rpc('radio.read', { session, ...opts }),
  close: (session) => rpc('radio.close', { session }),
};
