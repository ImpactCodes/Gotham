/** Befehle von GOTHAM AI für die Palette. Die Oberfläche wird erst beim Ausführen geladen. */
import { BadgeDollarSign, BrainCircuit, ClipboardCheck, KeyRound, MessageSquarePlus, PanelRight } from 'lucide-react';
import { openView, useUi } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'GOTHAM AI', en: 'GOTHAM AI' };
const state = () => import('./state');

export default [
  {
    id: 'ai.workspace', de: 'GOTHAM AI: Arbeitsbereich öffnen', en: 'GOTHAM AI: open workspace', icon: BrainCircuit, group, keywords: 'ki ai claude chat analyse',
    run: async () => { (await state()).useAiUi.setState({ tab: 'chat' }); openView('ai'); },
  },
  {
    id: 'ai.panel', de: 'GOTHAM AI: Seitenbereich ein- oder ausblenden', en: 'GOTHAM AI: toggle side panel', icon: PanelRight, group, keywords: 'ki ai seitenpanel', shortcut: 'ai.open',
    run: () => { const ui = useUi.getState(); ui.set({ aiOpen: !ui.aiOpen }); },
  },
  {
    id: 'ai.new', de: 'GOTHAM AI: neue Unterhaltung', en: 'GOTHAM AI: new conversation', icon: MessageSquarePlus, group, keywords: 'ki ai frage neu',
    run: async () => { (await state()).newConversation(); const ui = useUi.getState(); if (!ui.aiOpen) ui.set({ aiOpen: true }); },
  },
  {
    id: 'ai.proposals', de: 'GOTHAM AI: Vorschläge prüfen', en: 'GOTHAM AI: review proposals', icon: ClipboardCheck, group, keywords: 'ki vorschläge extraktion widersprüche prüfen',
    run: async () => { (await state()).useAiUi.setState({ tab: 'proposals' }); openView('ai'); },
  },
  {
    id: 'ai.usage', de: 'GOTHAM AI: Verbrauch, Budget und Modelle', en: 'GOTHAM AI: usage, budget and models', icon: BadgeDollarSign, group, keywords: 'ki kosten budget modelle preise verbrauch',
    run: async () => { (await state()).useAiUi.setState({ tab: 'usage' }); openView('ai'); },
  },
  {
    id: 'ai.key', de: 'GOTHAM AI: API-Schlüssel eintragen', en: 'GOTHAM AI: enter API key', icon: KeyRound, group, keywords: 'ki anthropic schlüssel key einrichten',
    run: async () => { (await state()).showKeyDialog(true); openView('ai'); },
  },
] satisfies CommandDef[];
