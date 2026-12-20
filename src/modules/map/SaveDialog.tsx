/** Eigene Markierung, Ort, Notiz, Linie oder Region benennen und speichern (Anforderung 07.8). */
import { useState } from 'react';
import { MapPinPlus } from 'lucide-react';
import { useT } from '@/core/i18n';
import { setLayer } from '@/core/layer-runtime';
import { useSetting } from '@/core/settings';
import { toast, useSelection } from '@/core/store';
import { Button, Checkbox, cx, Dialog, Field, Segmented, TextArea, TextInput } from '@/ui';
import { coordText } from './actions';
import { describeResult, OWN_LAYERS, saveDrawing, saveLocation, setLocationFavorite, type OwnKind } from './logic';
import { getEngine, type SaveRequest } from './state';

const COLORS = ['', 'var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)', 'var(--series-7)', 'var(--series-8)'];
const LAYER_OF: Record<OwnKind, string> = { marker: OWN_LAYERS.markers, place: OWN_LAYERS.places, region: OWN_LAYERS.regions, note: OWN_LAYERS.notes };

export function SaveDialog({ request, onClose }: { request: SaveRequest; onClose: () => void }) {
  const t = useT();
  const units = useSetting('map.units');
  const activeCase = useSelection((s) => s.activeCaseId);
  const { edit, result, at } = request;
  const area = result?.shape === 'polygon' || result?.shape === 'circle';
  const line = result?.shape === 'line';
  const [kind, setKind] = useState<OwnKind>(edit?.kind ?? (area ? 'region' : line ? 'marker' : request.kind ?? 'marker'));
  const [name, setName] = useState(edit?.name ?? '');
  const [note, setNote] = useState(edit?.note ?? '');
  const [color, setColor] = useState(edit?.color ?? '');
  const [favorite, setFavorite] = useState(edit?.favorite ?? false);
  const [toCase, setToCase] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kindName = (k: OwnKind) => ({ marker: t('Markierung', 'Marker'), place: t('Ort', 'Place'), region: t('Region', 'Region'), note: t('Notiz', 'Note') })[k];
  const point = !result && !edit?.geometry;

  const submit = async () => {
    if (!name.trim()) return setError(t('Bitte einen Namen angeben.', 'Please enter a name.'));
    setBusy(true);
    setError(null);
    try {
      const caseId = toCase && activeCase ? activeCase : undefined;
      let saved;
      if (edit) saved = await saveLocation({ id: edit.id, name, kind: edit.kind, lon: edit.lon, lat: edit.lat, note: note || null, color: color || null, favorite, ...(caseId ? { caseId } : {}) });
      else if (result) {
        saved = await saveDrawing(result, { name, note: note || undefined, color: color || undefined, kind, caseId });
        if (favorite) await setLocationFavorite(saved.id, true);
      } else if (at) saved = await saveLocation({ name, kind, lon: at[0], lat: at[1], note: note || null, color: color || null, favorite, caseId });
      else throw new Error(t('Kein Ort gewählt.', 'No place chosen.'));
      setLayer(LAYER_OF[saved.kind], true);
      if (caseId) setLayer(OWN_LAYERS.cases, true);
      // Die Zeichnung ist jetzt ein gespeichertes Objekt: Vorschau und Werkzeug schließen, sonst läge beides übereinander
      const engine = getEngine();
      if (result && engine) { engine.setDraw(null); engine.draw('clear'); }
      toast('ok', t(`${kindName(saved.kind)} gespeichert: ${saved.name}`, `${kindName(saved.kind)} saved: ${saved.name}`));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const where = edit ? coordText([edit.lon, edit.lat]) : result ? (result.shape === 'point' ? coordText(result.center!) : describeResult(result, units, t.locale, t.locale !== 'de-DE')) : at ? coordText(at) : '';
  return (
    <Dialog
      size="sm" icon={MapPinPlus} onClose={onClose} dismissable={!busy}
      title={edit ? t(`${kindName(edit.kind)} bearbeiten`, `Edit ${kindName(edit.kind)}`) : area ? t('Region speichern', 'Save region') : line ? t('Linie speichern', 'Save line') : t('Markierung speichern', 'Save marker')}
      description={<span className="ui-mono">{where}</span>}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button>
        <Button variant="primary" loading={busy} onClick={() => void submit()}>{t('Speichern', 'Save')}</Button>
      </>}
    >
      <form className="mp-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label={t('Name', 'Name')} required error={error ?? undefined}>
          {(p) => <TextInput {...p} value={name} onChange={(v) => { setName(v); setError(null); }} maxLength={120} data-autofocus="" />}
        </Field>
        {point && !edit && (
          <Field label={t('Art', 'Kind')}>
            {() => <Segmented<OwnKind> label={t('Art', 'Kind')} value={kind} onChange={setKind} options={(['marker', 'place', 'note'] as OwnKind[]).map((k) => ({ value: k, label: kindName(k) }))} />}
          </Field>
        )}
        <Field label={kind === 'note' ? t('Text der Notiz', 'Note text') : t('Notiz', 'Note')}>
          {(p) => <TextArea {...p} value={note} onChange={setNote} rows={3} maxLength={4000} />}
        </Field>
        <Field label={t('Farbe', 'Colour')}>
          {() => (
            <div className="mp-colors" role="radiogroup" aria-label={t('Farbe', 'Colour')}>
              {COLORS.map((c, i) => (
                <button
                  key={c || 'default'} type="button" role="radio" aria-checked={color === c} className={cx('mp-color', color === c && 'is-on', !c && 'is-default')} style={c ? { background: c } : undefined}
                  aria-label={c ? t(`Farbe ${i}`, `Colour ${i}`) : t('Farbe der Ebene', 'Layer colour')} title={c ? undefined : t('Farbe der Ebene', 'Layer colour')} onClick={() => setColor(c)}
                />
              ))}
            </div>
          )}
        </Field>
        <Checkbox checked={favorite} onChange={setFavorite} label={t('Favorit', 'Favourite')} hint={t('Erscheint mit Stern auf der Karte.', 'Shown with a star on the map.')} />
        {activeCase && !edit?.caseId && <Checkbox checked={toCase} onChange={setToCase} label={t('Dem aktiven Fall zuordnen', 'Assign to the active case')} />}
      </form>
    </Dialog>
  );
}
