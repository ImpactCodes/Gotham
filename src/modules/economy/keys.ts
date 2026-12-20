/** Einrichtungsangaben für Schlüsselquellen, aus der Quellendefinition gelesen (Anbieter, Hinweis, Dokumentation). */
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import type { KeySetup } from './KeyDialog';

export function keySetupFor(sourceId: string, title: string): KeySetup | null {
  const s = registry.sources.get(sourceId);
  const secret = s?.secrets?.[0];
  if (!s || !secret) return null;
  return {
    secret, sourceId, title, provider: s.name,
    cost: tr('kostenloser Schlüssel des Anbieters', 'free key from the provider'),
    steps: [
      ...(s.accessNote ? [tr(s.accessNote.de, s.accessNote.en)] : []),
      tr(`Den Schlüssel hier eintragen. Er verlässt diesen Rechner nur in Anfragen an ${s.name}.`, `Enter the key here. It only leaves this computer in requests to ${s.name}.`),
    ],
    docsUrl: s.docsUrl ?? s.homepage,
    saved: tr(`Schlüssel für ${s.name} gespeichert.`, `Key for ${s.name} saved.`),
  };
}
