/**
 * Sicherungen der ganzen Datenbank (AK 29) über den Kern. Vor dem Wiederherstellen legt der Kern selbst eine
 * Sicherheitskopie des aktuellen Stands an. Die Passphrase wird nur durchgereicht und nirgends gespeichert.
 */
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { CoreError, rpc } from '@/core/rpc';
import type { Bi } from '@/core/types';

export interface BackupInfo { fileName: string; path: string; size: number; createdAt: number; encrypted: boolean }
export type BackupResult =
  | { status: 'ok'; backup?: BackupInfo }
  /** falsche oder fehlende Passphrase, beschädigte oder fremde Datei: Es wurde nichts verändert. */
  | { status: 'refused'; code: string; message: string; hint: Bi };

/** Mindestlänge der Passphrase, wie im Kern */
export const MIN_PASSPHRASE = 8;

/** Vorhandene Sicherungen, neueste zuerst */
export async function listBackups(): Promise<BackupInfo[]> {
  return (await rpc('backup.list', {})).sort((a, b) => b.createdAt - a.createdAt);
}

/** Legt eine Sicherung an; mit Passphrase verschlüsselt. Fehler des Kerns (Datenträger voll) werden geworfen. */
export async function createBackup(opts: { passphrase?: string; note?: string } = {}): Promise<BackupInfo> {
  const passphrase = opts.passphrase?.trim() ? opts.passphrase : undefined;
  if (passphrase != null && passphrase.length < MIN_PASSPHRASE) {
    throw new Error(tr(`Die Passphrase braucht mindestens ${MIN_PASSPHRASE} Zeichen.`, `The passphrase needs at least ${MIN_PASSPHRASE} characters.`));
  }
  return rpc('backup.create', { passphrase, note: opts.note?.trim() || undefined });
}

/**
 * Stellt eine Sicherung wieder her. Danach gilt der Stand der Sicherung für alle Tabellen; alle Fenster laden neu.
 * Eine abgelehnte Sicherung ist der Zustand `refused`.
 */
export async function restoreBackup(fileName: string, passphrase?: string): Promise<BackupResult> {
  try {
    await rpc('backup.restore', { fileName, passphrase: passphrase?.trim() ? passphrase : undefined });
    bus.emit('data:changed', { table: '*' });
    bus.emit('data:changed', { table: 'sources' });
    return { status: 'ok' };
  } catch (e) {
    if (e instanceof CoreError && ['invalid', 'not_found', 'forbidden', 'unsupported', 'io'].includes(e.code)) {
      return {
        status: 'refused', code: e.code, message: e.message,
        hint: e.code === 'not_found'
          ? { de: 'Die Sicherung gibt es nicht mehr.', en: 'The backup no longer exists.' }
          : { de: 'Die Sicherung wurde nicht eingespielt: falsche Passphrase oder unbrauchbare Datei. Der aktuelle Stand ist unverändert.', en: 'The backup was not restored: wrong passphrase or unusable file. The current state is unchanged.' },
      };
    }
    throw e;
  }
}

export async function deleteBackup(fileName: string): Promise<void> {
  await rpc('backup.delete', { fileName });
}
