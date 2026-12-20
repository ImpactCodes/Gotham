/**
 * Einrichtungsdialog für einen kostenlosen Schlüssel (Anforderung 38: verfügbare, aber nicht eingerichtete Funktionen erhalten
 * einen verständlichen Einrichtungsdialog). Der Schlüssel geht über `setSecret` in die Anmeldeinformationsverwaltung von
 * Windows; die Oberfläche kann ihn danach nicht wieder auslesen. Auch von der Adresssuche (Geoapify) benutzt.
 */
import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { useT } from '@/core/i18n';
import { setSecret, setSourceEnabled } from '@/core/source';
import { toast } from '@/core/store';
import { Button, Dialog, Field, SetupNotice, TextInput } from '@/ui';

export interface KeySetup {
  /** Name des Schlüssels im Kern (secrets.json) */
  secret: string;
  /** Quelle, die danach eingeschaltet wird */
  sourceId: string;
  /** Was nach der Einrichtung möglich ist */
  title: string;
  provider: string;
  cost: string;
  steps: string[];
  docsUrl: string;
  /** Meldung nach dem Speichern */
  saved: string;
}

export function KeyDialog({ setup, onClose }: { setup: KeySetup; onClose: () => void }) {
  const t = useT();
  const [entering, setEntering] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await setSecret(setup.secret, key.trim());
      await setSourceEnabled(setup.sourceId, true);
      toast('ok', setup.saved);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t(`${setup.provider} einrichten`, `Set up ${setup.provider}`)} icon={KeyRound} size="md" onClose={onClose} dismissable={!busy}
      footer={entering ? (
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!key.trim()} onClick={() => void save()}>{t('Schlüssel speichern', 'Save key')}</Button>
        </>
      ) : undefined}
    >
      {entering ? (
        <Field
          label={t(`Schlüssel für ${setup.provider}`, `Key for ${setup.provider}`)} required error={error}
          hint={t('Der Schlüssel liegt danach in der Anmeldeinformationsverwaltung von Windows. Die Oberfläche kann ihn nicht wieder auslesen.', 'The key is then kept in the Windows Credential Manager. The interface cannot read it back.')}
        >
          {(p) => (
            <TextInput
              {...p} mono type="password" autoComplete="off" value={key} onChange={setKey} data-autofocus=""
              onKeyDown={(e) => { if (e.key === 'Enter' && key.trim() && !busy) void save(); }}
            />
          )}
        </Field>
      ) : (
        <SetupNotice
          title={setup.title} provider={setup.provider} cost={setup.cost} steps={setup.steps}
          onSetup={() => setEntering(true)} onDocs={() => void openExternal(setup.docsUrl)}
        />
      )}
    </Dialog>
  );
}
