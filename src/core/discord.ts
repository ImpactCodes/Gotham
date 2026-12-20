/**
 * Discord-Status (Einstellung `discord.presence`, standardmäßig aus). Meldet den Schalter an die Hülle; erst dann öffnet
 * sie die lokale Discord-Schnittstelle und zeigt „Palantir GOTHAM“ mit Laufzeit, ohne jeden Inhalt. Ausschalten löscht
 * den Status und schließt die Verbindung. Ohne Tauri (Browser, Tests ohne Hülle) passiert nichts. Nur im Hauptfenster starten.
 */
import { IN_TAURI, shellCall } from './rpc';
import { getSetting, useSettings } from './settings';

export function startDiscordPresence(): () => void {
  if (!IN_TAURI) return () => {};
  // Die Hülle startet ausgeschaltet; gemeldet wird nur eine Änderung.
  let sent = false;
  // Nacheinander senden, damit schnelles Umschalten in der richtigen Reihenfolge ankommt
  let queue: Promise<unknown> = Promise.resolve();
  const apply = (enabled: boolean) => {
    if (enabled === sent) return;
    sent = enabled;
    queue = queue
      .then(() => shellCall('discord_presence', { enabled }))
      .catch((e) => console.error('Discord-Status', e));
  };
  apply(getSetting('discord.presence') === true);
  const unsubscribe = useSettings.subscribe((s) => apply(s.values['discord.presence'] === true));
  return () => { unsubscribe(); apply(false); };
}
