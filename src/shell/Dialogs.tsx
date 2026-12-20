/** Dialoge der Hülle: Namenseingabe, Übersicht der Tastenkürzel, Startprotokoll. */
import { useState } from 'react';
import { Keyboard, ListChecks } from 'lucide-react';
import { create } from 'zustand';
import { useT } from '@/core/i18n';
import { ACTIONS, useCombo } from '@/core/shortcuts';
import { useUi } from '@/core/store';
import { Button, Dialog, Field, Kbd, TextInput } from '@/ui';
import { retryBoot, useBoot } from './boot';
import { BootSteps } from './Splash';

interface PromptRequest { title: string; label: string; initial?: string; confirm: string; resolve: (value: string | null) => void }
export const useShellUi = create<{ bootLog: boolean; prompt: PromptRequest | null }>(() => ({ bootLog: false, prompt: null }));

/** Fragt einen kurzen Text ab. null = abgebrochen. Braucht <ShellDialogs/>. */
export function promptText(o: Omit<PromptRequest, 'resolve'>): Promise<string | null> {
  useShellUi.getState().prompt?.resolve(null);
  return new Promise((resolve) => useShellUi.setState({ prompt: { ...o, resolve } }));
}

function PromptDialog({ request }: { request: PromptRequest }) {
  const t = useT();
  const [value, setValue] = useState(request.initial ?? '');
  const text = value.trim();
  const done = (result: string | null) => { useShellUi.setState({ prompt: null }); request.resolve(result); };
  return (
    <Dialog
      title={request.title} size="sm" onClose={() => done(null)}
      footer={
        <>
          <Button onClick={() => done(null)}>{t('Abbrechen', 'Cancel')}</Button>
          <Button variant="primary" disabled={!text} tooltip={text ? undefined : t('Bitte einen Namen eingeben', 'Please enter a name')} onClick={() => done(text)}>{request.confirm}</Button>
        </>
      }
    >
      <form onSubmit={(e) => { e.preventDefault(); if (text) done(text); }}>
        <Field label={request.label} required>
          {(p) => <TextInput {...p} value={value} onChange={setValue} maxLength={60} data-autofocus="" onFocus={(e) => e.currentTarget.select()} />}
        </Field>
      </form>
    </Dialog>
  );
}

function ShortcutRow({ id, label }: { id: string; label: string }) {
  const t = useT();
  const combo = useCombo(id);
  return (
    <div className="sh-keys-row">
      <span>{label}</span>
      {combo ? <Kbd keys={combo} /> : <span className="ui-faint">{t('nicht belegt', 'not assigned')}</span>}
    </div>
  );
}

function ShortcutHelp() {
  const t = useT();
  return (
    <Dialog
      title={t('Tastenkürzel', 'Keyboard shortcuts')} icon={Keyboard} size="md" onClose={() => useUi.getState().set({ helpOpen: false })}
      description={t('Wirksame Belegung dieser Installation. In Textfeldern gehören Rückgängig und Wiederholen dem Feld.', 'Effective bindings of this installation. In text fields, undo and redo belong to the field.')}
    >
      <div className="sh-keys sh-dialog-body" tabIndex={-1} data-autofocus="">{ACTIONS.map((a) => <ShortcutRow key={a.id} id={a.id} label={t.bi(a)} />)}</div>
    </Dialog>
  );
}

function BootLog() {
  const t = useT();
  const steps = useBoot((s) => s.steps);
  const degraded = useBoot((s) => s.degraded);
  const busy = useBoot((s) => s.phase === 'starting');
  return (
    <Dialog
      title={t('Startprotokoll', 'Startup log')} icon={ListChecks} size="md" onClose={() => useShellUi.setState({ bootLog: false })}
      description={t('Schritte des letzten Starts mit gemessener Dauer.', 'Steps of the last start with measured duration.')}
      footer={degraded ? <Button variant="primary" loading={busy} onClick={() => void retryBoot()}>{t('Fehlende Schritte wiederholen', 'Retry missing steps')}</Button> : undefined}
    >
      <div className="sh-dialog-body" tabIndex={-1} data-autofocus=""><BootSteps steps={steps} /></div>
    </Dialog>
  );
}

export function ShellDialogs() {
  const help = useUi((s) => s.helpOpen);
  const { bootLog, prompt } = useShellUi();
  return (
    <>
      {help && <ShortcutHelp />}
      {bootLog && <BootLog />}
      {prompt && <PromptDialog key={prompt.title + prompt.label} request={prompt} />}
    </>
  );
}
