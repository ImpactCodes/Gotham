/**
 * Unterhaltung mit Zugangszustand, Sperren, Verlauf und Eingabe. Arbeitsbereich und Seitenpanel benutzen dieselbe
 * Komponente; der gemeinsame Zustand (`useAiUi`) hält beide auf derselben Unterhaltung.
 */
import { useEffect, useState } from 'react';
import { useT } from '@/core/i18n';
import { useChat } from './logic';
import { Composer } from './Composer';
import { KeyDialog, PriceDialog, AccessNotice, SendBlockers } from './setup';
import { ScopeDialog } from './ScopeDialog';
import { listenAsk, useAccess, useAiUi, useModeDefault } from './state';
import { Thread, ThreadEmpty } from './Thread';

export function ChatPane({ compact }: { compact?: boolean }) {
  const t = useT();
  const convId = useAiUi((s) => s.convId);
  const mode = useAiUi((s) => s.mode);
  const { state } = useChat(convId);
  const access = useAccess();
  useModeDefault();
  useEffect(() => { listenAsk(); }, []);
  const notReady = access.state !== 'ready' && access.state !== 'loading';
  return (
    <div className={compact ? 'ai-chat is-compact' : 'ai-chat'} data-ai-chat={compact ? 'panel' : 'view'}>
      <div className="ai-chat-notices">
        <AccessNotice access={access} compact={compact} />
        {access.state === 'ready' && <SendBlockers mode={mode} compact={compact} />}
      </div>
      <Thread state={state} empty={<ThreadEmpty />} />
      <Composer state={state} compact={compact} disabledReason={notReady ? t('Senden derzeit nicht möglich, siehe Hinweis oben. Der Umfang lässt sich trotzdem prüfen.', 'Sending is not possible right now, see the notice above. You can still check the scope.') : undefined} />
    </div>
  );
}

/* ── Dialoge genau einmal je Fenster ──────────────────────────────────── */
let hosts: number[] = [];
let nextHost = 1;
const listeners = new Set<() => void>();
/** Panel und Arbeitsbereich können gleichzeitig offen sein; die Dialoge zeichnet nur der zuerst eingehängte. */
export function AiDialogs() {
  const [id] = useState(() => nextHost++);
  const [, render] = useState(0);
  useEffect(() => {
    hosts = [...hosts, id];
    const update = () => render((n) => n + 1);
    listeners.add(update);
    listeners.forEach((f) => f());
    return () => { hosts = hosts.filter((h) => h !== id); listeners.delete(update); listeners.forEach((f) => f()); };
  }, [id]);
  if (hosts[0] !== id) return null;
  return <><ScopeDialog /><KeyDialog /><PriceDialog /></>;
}
