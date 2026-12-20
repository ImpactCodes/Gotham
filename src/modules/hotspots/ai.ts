/** Gibt es GOTHAM AI in diesem Build? Nur dann erscheint die Schaltfläche „erklären lassen“. */
import { registry } from '@/core/registry-store';

export const aiPresent = (): boolean => registry.panels.has('ai') || registry.views.has('ai');
