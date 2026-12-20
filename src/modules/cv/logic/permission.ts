/**
 * Grundlage der Bildanalyse. Erlaubt ist sie, wenn die Lizenz der Quelle es ausdrücklich zulässt (`analysisAllowed: true`) oder
 * wenn der Nutzer für den Anbieter eine eigene Erlaubnis eingeholt und in `cv.analysisGrants` eingetragen hat (Quellen-ID).
 * Die Lizenzangaben der Quellen bleiben dabei unverändert die echten Bedingungen des Anbieters.
 */
import { getSetting } from '@/core/settings';

/** license: Lizenz der Quelle · grant: eigene Erlaubnis des Nutzers für diesen Anbieter · none: nicht freigegeben */
export type AnalysisBasis = 'license' | 'grant' | 'none';

export interface PermissionSubject {
  analysisAllowed?: boolean;
  /** Quellen-ID des Anbieters, etwa `windy`, `foto-webcam`, `youtube` */
  sourceId?: string;
}

/** Quellen mit eigener Erlaubnis des Nutzers; Ungültiges in der Einstellung zählt nicht. */
export function analysisGrants(): ReadonlySet<string> {
  const raw: unknown = getSetting('cv.analysisGrants');
  return new Set(Array.isArray(raw) ? raw.filter((s): s is string => typeof s === 'string' && s.length > 0) : []);
}

/** Nur `true` gilt als Lizenzfreigabe; die eigene Erlaubnis greift nur über eine bekannte Quellen-ID. */
export function analysisBasis(subject: PermissionSubject): AnalysisBasis {
  if (subject.analysisAllowed === true) return 'license';
  if (subject.sourceId && analysisGrants().has(subject.sourceId)) return 'grant';
  return 'none';
}
