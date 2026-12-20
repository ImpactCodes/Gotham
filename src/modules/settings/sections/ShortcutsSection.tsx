/**
 * Keyboard Shortcuts (Anforderung 35): alle Aktionen mit wirksamer Belegung, neu belegen per Tastendruck mit
 * Konflikterkennung (`setCombo`), einzeln oder alle zurücksetzen. Die Belegung gilt sofort in allen Fenstern.
 */
import { useEffect, useRef, useState } from 'react';
import { Keyboard, RotateCcw, X } from 'lucide-react';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { ACTIONS, comboFromEvent, resetCombos, setCombo, useCombo, type ActionDef } from '@/core/shortcuts';
import { Button, confirmDialog, IconButton, Kbd } from '@/ui';
import { Group, Result } from '../parts';

type Notice = { tone: 'warn' | 'error' | 'ok'; text: string; conflict?: { combo: string; with: ActionDef } };

/** Nimmt die nächste Tastenkombination auf. Escape bricht ab; das Feld fängt den Tastendruck, bevor die Kürzel ihn sehen. */
function Recorder({ label, onCombo, onCancel }: { label: string; onCombo: (combo: string) => void; onCancel: () => void }) {
  const t = useT();
  const ref = useRef<HTMLButtonElement>(null);
  const [held, setHeld] = useState('');
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <button
      ref={ref} type="button" className="set-recorder" aria-label={t(`Neue Kombination für ${label} drücken, Escape bricht ab`, `Press the new combination for ${label}, Escape cancels`)}
      onBlur={onCancel}
      onKeyDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey) return onCancel();
        const combo = comboFromEvent(e.nativeEvent);
        if (!combo) { setHeld([e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean).join('+')); return; }
        onCombo(combo);
      }}
      onKeyUp={(e) => { e.preventDefault(); e.stopPropagation(); }}
    >
      <Keyboard aria-hidden width={14} height={14} />
      {held ? <Kbd keys={`${held}+…`} /> : t('Kombination drücken …', 'Press combination …')}
    </button>
  );
}

function ActionRow({ a, recording, onRecord, onNotice, notice }: { a: ActionDef; recording: boolean; onRecord: (on: boolean) => void; onNotice: (n: Notice | null) => void; notice: Notice | null }) {
  const t = useT();
  const combo = useCombo(a.id);
  const label = t.bi(a);
  const apply = (keys: string | null, replace = false) => {
    const r = setCombo(a.id, keys, { replace });
    onRecord(false);
    if (r.ok) return onNotice(keys === '' ? { tone: 'ok', text: t('Kürzel entfernt.', 'Shortcut removed.') } : null);
    if (r.reason === 'reserved') return onNotice({ tone: 'error', text: t(`${keys} ist vom System oder für die Textbearbeitung belegt und lässt sich nicht vergeben.`, `${keys} is used by the system or for text editing and cannot be assigned.`) });
    if (r.reason !== 'conflict') return onNotice({ tone: 'error', text: t('Diese Kombination ist ungültig (genau eine Taste plus Strg, Alt oder Umschalt).', 'This combination is invalid (exactly one key plus Ctrl, Alt or Shift).') });
    onNotice({ tone: 'warn', text: t(`Bereits belegt durch „${t.bi(r.with)}“.`, `Already used by “${t.bi(r.with)}”.`), conflict: { combo: keys!, with: r.with } });
  };
  return (
    <tr className={notice?.conflict ? 'is-conflict' : undefined}>
      <td>{label}<br /><span className="is-dim is-mono">{a.id}</span></td>
      <td>
        <div className="set-keys-cell">
          {recording ? <Recorder label={label} onCombo={(c) => apply(c)} onCancel={() => onRecord(false)} />
            : combo ? <Kbd keys={combo} /> : <span className="is-dim">{t('nicht belegt', 'not assigned')}</span>}
          {combo !== a.keys && !recording && <span className="is-dim">{t('Standard', 'Default')}: <Kbd keys={a.keys} /></span>}
        </div>
        {notice && (
          <div className="set-keys-conflict">
            <Result tone={notice.tone === 'ok' ? 'ok' : notice.tone === 'warn' ? 'warn' : 'error'}>{notice.text}</Result>
            {notice.conflict && (
              <>
                <Button size="sm" variant="primary" onClick={() => apply(notice.conflict!.combo, true)}>{t(`Übernehmen, „${t.bi(notice.conflict.with)}“ verliert das Kürzel`, `Take it, “${t.bi(notice.conflict.with)}” loses the shortcut`)}</Button>
                <Button size="sm" onClick={() => onNotice(null)}>{t('Abbrechen', 'Cancel')}</Button>
              </>
            )}
          </div>
        )}
      </td>
      <td className="is-actions">
        <Button size="sm" icon={Keyboard} active={recording} onClick={() => { onNotice(null); onRecord(!recording); }}>{t('Neu belegen', 'Reassign')}</Button>
        <IconButton icon={X} size="sm" label={t(`Kürzel von ${label} entfernen`, `Remove shortcut of ${label}`)} disabled={!combo} onClick={() => apply('')} />
        <IconButton icon={RotateCcw} size="sm" label={t(`Standard für ${label} (${a.keys})`, `Default for ${label} (${a.keys})`)} disabled={combo === a.keys} onClick={() => apply(null)} />
      </td>
    </tr>
  );
}

export default function ShortcutsSection() {
  const t = useT();
  const overrides = useSetting('shortcuts.overrides');
  const [recording, setRecording] = useState<string | null>(null);
  const [notices, setNotices] = useState<Record<string, Notice | null>>({});
  const changed = Object.keys(overrides).length;
  const resetAll = async () => {
    if (!(await confirmDialog({ title: t('Alle Kürzel zurücksetzen?', 'Reset all shortcuts?'), text: t(`${changed} geänderte Belegungen gehen auf den Standard aus Anforderung 35 zurück.`, `${changed} changed bindings return to the default of requirement 35.`), confirm: t('Zurücksetzen', 'Reset') }))) return;
    resetCombos();
    setNotices({});
  };
  return (
    <Group
      title={t('Aktionen', 'Actions')}
      note={t('„Neu belegen“ und dann die Kombination drücken. In Textfeldern gehören Rückgängig, Wiederholen, Kopieren und Einfügen immer dem Feld. Vom System belegte Kombinationen (Alt+F4, Strg+C …) sind gesperrt.', '“Reassign”, then press the combination. In text fields undo, redo, copy and paste always belong to the field. Combinations used by the system (Alt+F4, Ctrl+C …) are blocked.')}
      actions={<Button size="sm" icon={RotateCcw} disabled={!changed} onClick={() => void resetAll()}>{t(`Alle zurücksetzen (${changed})`, `Reset all (${changed})`)}</Button>}
    >
      <table className="set-table">
        <thead><tr><th>{t('Aktion', 'Action')}</th><th>{t('Kürzel', 'Shortcut')}</th><th className="is-actions"><span className="ui-sr">{t('Aktionen', 'Actions')}</span></th></tr></thead>
        <tbody>
          {ACTIONS.map((a) => (
            <ActionRow
              key={a.id} a={a} recording={recording === a.id} notice={notices[a.id] ?? null}
              onRecord={(on) => setRecording(on ? a.id : null)} onNotice={(n) => setNotices((s) => ({ ...s, [a.id]: n }))}
            />
          ))}
        </tbody>
      </table>
    </Group>
  );
}
