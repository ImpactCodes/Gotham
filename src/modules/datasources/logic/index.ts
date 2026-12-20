/**
 * Öffentliche Logik des Datenquellenmanagers (Anforderung 29, AK 28 und 29). Komponenten importieren nur von hier.
 *
 *   const { status, sources } = useSourceList();                    // alle registrierten Quellen mit Zustand
 *   const shown = filterSources(sources, { access: ['free'], text: 'wetter' });
 *   groupByCategory(shown) · sourceStats(sources)                    // Gruppen, Zähler frei/Schlüssel/kostenpflichtig/nicht nutzbar
 *   source.health · lastOkAt · lastErrAt · lastError · importedCount · interval · timeout · retries · cache · rateLimit
 *   source.secrets[i].present                                        // Schlüssel hinterlegt ja/nein, nie der Wert
 *
 *   await setEnabled(id, true); await setIntervalSec(id, 600); await setTimeoutMs(id, 30000); await resetSource(id);
 *   source.enabledBy === 'user' → await resetSourceChoice(id);      // Wahl aufheben: Schalter folgt wieder dem Standard
 *   await saveSecret('geoapify', value); await removeSecret('geoapify'); await secretOverview();
 *   const r = await checkSource(id);                                 // ok | empty | failed | skipped, wirft nie
 *   const all = await checkAll({ concurrency: 4, onProgress, signal });  // Sammelprüfung mit begrenzter Parallelität
 *   await sourceLog({ sourceId: id, problemsOnly: true });           // Fehlerprotokoll
 *   providerTable() · providerTableMarkdown()                        // Anbieter aus Anforderung 29 → Quelle(n) oder Grund
 *   Sicherungen: listBackups() · createBackup() · restoreBackup() · deleteBackup()
 */
export {
  ACCESS_LABEL, ACCESS_ORDER, CATEGORY_LABEL, CATEGORY_ORDER, clearCache, CORE_DEFAULTS, filterSources, groupByCategory, HEALTH_LABEL, healthOf, INTERVAL_MAX_SEC,
  listSources, removeSecret, resetSource, saveSecret, secretOverview, setEnabled, setIntervalSec, setTimeoutMs, sortSources, sourceStats, TIMEOUT_MAX_MS,
  TIMEOUT_MIN_MS, useSourceList,
  type ChangeResult, type SecretOverview, type SecretView, type SourceAccess, type SourceCategory, type SourceFilter, type SourceGroup, type SourceHealth,
  type SourceStats, type SourceView,
} from './manager';
// Wahl des Nutzers beim Ein-/Ausschalten aufheben (FIX4); wirft bei unbekannter Quelle oder Schreibfehler
export { resetSourceChoice, type SourceChoice } from '@/core/source';
export { CHECK_TIMEOUT_MS, checkAll, checkSource, type CheckAllOptions, type CheckAllResult, type CheckResult } from './check';
export { failureCounts, lastRequests, scrub, sourceLog, type LogEntry, type LogQuery } from './log';
export { PROVIDERS, providerTable, providerTableMarkdown, type ProviderDef, type ProviderRow, type ProviderSource } from './providers';
export { createBackup, deleteBackup, listBackups, MIN_PASSPHRASE, restoreBackup, type BackupInfo, type BackupResult } from './backup';
// Wunsch 1 aus U9: Host-Freigaben und Host-Bindung über die Logik; Aufräumen nach den Fristen
export { allowedHosts, allowHost, bindSecretHosts, removeHost, type HostRule } from './manager';
export { PRUNE_INTERVAL_SEC, pruneArgs, pruneNow } from './service';
