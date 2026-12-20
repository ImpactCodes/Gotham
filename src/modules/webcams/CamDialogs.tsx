/** Dialoge der Kameraoberflächen: eigene Kamera anlegen oder bearbeiten, Windy-Schlüssel eintragen. */
import { useEffect, useId, useState } from 'react';
import { Cctv, KeyRound } from 'lucide-react';
import { create } from 'zustand';
import { openExternal } from '@/core/actions';
import { useT } from '@/core/i18n';
import { setSecret, setSourceEnabled } from '@/core/source';
import { toast, useMap } from '@/core/store';
import { Button, Checkbox, Dialog, Field, NumberInput, Select, SetupNotice, TextInput, type Option } from '@/ui';
import { saveOwnCamera, type OwnCameraInput } from './logic';
import { useCamera, useCamUi } from './state';

/* Mehrere Kameraoberflächen können gleichzeitig offen sein; die Dialoge zeigt nur die zuerst eingehängte. */
const useHosts = create<{ ids: string[] }>(() => ({ ids: [] }));

export function CamDialogs() {
  const id = useId();
  const first = useHosts((s) => s.ids[0] === id);
  const own = useCamUi((s) => s.own);
  const windyKey = useCamUi((s) => s.windyKey);
  useEffect(() => {
    useHosts.setState((s) => ({ ids: [...s.ids, id] }));
    return () => useHosts.setState((s) => ({ ids: s.ids.filter((x) => x !== id) }));
  }, [id]);
  if (!first) return null;
  return (
    <>
      {own && <OwnCameraDialog key={own.id ?? 'new'} id={own.id} onClose={() => useCamUi.setState({ own: null })} />}
      {windyKey && <WindyKeyDialog onClose={() => useCamUi.setState({ windyKey: false })} />}
    </>
  );
}

/* ── Eigene Kamera ────────────────────────────────────────────────────── */
type Embed = OwnCameraInput['embed'];
const KIND_OF: Record<Embed, OwnCameraInput['kind']> = { image: 'still', hls: 'live', youtube: 'live', none: 'external' };

function OwnCameraDialog({ id, onClose }: { id?: string; onClose: () => void }) {
  const t = useT();
  const old = useCamera(id);
  const [center] = useState(() => useMap.getState().center);
  const [name, setName] = useState(old?.name ?? '');
  const [embed, setEmbed] = useState<Embed>(old && old.embed !== 'iframe' ? old.embed : 'image');
  const [url, setUrl] = useState(old?.youtubeId ?? old?.url ?? '');
  const [pageUrl, setPageUrl] = useState(old?.pageUrl ?? '');
  const [lat, setLat] = useState<number | null>(old?.lat ?? Math.round(center[1] * 1e4) / 1e4);
  const [lon, setLon] = useState<number | null>(old?.lon ?? Math.round(center[0] * 1e4) / 1e4);
  const [city, setCity] = useState(old?.city ?? '');
  const [country, setCountry] = useState(old?.country ?? '');
  const [operator, setOperator] = useState(old?.operator ?? '');
  const [refreshSec, setRefreshSec] = useState<number | null>(old?.refreshSec || 60);
  const [license, setLicense] = useState(old?.license ?? '');
  const [analysis, setAnalysis] = useState(old?.analysisAllowed ?? false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const canAnalyse = embed === 'image' || embed === 'hls';
  const embedOptions: Option<Embed>[] = [
    { value: 'image', label: t('Standbild', 'Still image'), description: t('Adresse eines Bildes, das sich regelmäßig erneuert', 'Address of an image that is refreshed regularly') },
    { value: 'hls', label: t('Livevideo (HLS)', 'Live video (HLS)'), description: t('Adresse einer Wiedergabeliste, endet meist auf .m3u8', 'Address of a playlist, usually ending in .m3u8') },
    { value: 'youtube', label: t('YouTube-Livestream', 'YouTube live stream'), description: t('Die elfstellige Video-Kennung', 'The eleven-character video ID') },
    { value: 'none', label: t('Nur Verweis', 'Link only'), description: t('Öffnet die Seite des Betreibers im Browser', "Opens the operator's site in the browser") },
  ];
  const urlLabel = embed === 'youtube' ? t('Video-Kennung', 'Video ID') : embed === 'hls' ? t('Adresse des Streams', 'Stream address') : t('Adresse des Bildes', 'Image address');

  const submit = async () => {
    if (lat === null || lon === null) { setError(t('Breite und Länge fehlen.', 'Latitude and longitude are missing.')); return; }
    setBusy(true);
    setError(null);
    try {
      await saveOwnCamera({
        id, name, lat, lon, city: city.trim() || undefined, country: country.trim().toUpperCase() || undefined, operator: operator.trim() || undefined,
        kind: KIND_OF[embed], embed, url: embed === 'none' ? undefined : url.trim(), pageUrl: pageUrl.trim() || undefined,
        refreshSec: embed === 'image' ? Math.max(5, refreshSec ?? 60) : 0, license: license.trim() || undefined, analysisAllowed: canAnalyse && analysis,
      });
      toast('ok', t(`Kamera gespeichert: ${name.trim()}`, `Camera saved: ${name.trim()}`));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={id ? t('Eigene Kamera bearbeiten', 'Edit own camera') : t('Eigene Kamera hinzufügen', 'Add own camera')} icon={Cctv} size="md" onClose={onClose} dismissable={!busy}
      description={t('Für eigene Kameras und solche, deren Betreiber die Nutzung ausdrücklich erlaubt. Die Angaben bleiben auf diesem Rechner.', 'For your own cameras and those whose operator explicitly permits use. The details stay on this computer.')}
      footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" loading={busy} onClick={() => void submit()}>{t('Speichern', 'Save')}</Button></>}
    >
      <div className="cam-form">
        <Field label={t('Name', 'Name')} required>{(p) => <TextInput {...p} value={name} onChange={setName} maxLength={120} data-autofocus="" />}</Field>
        <Field label={t('Art der Quelle', 'Type of source')}>{(p) => <Select {...p} label={t('Art der Quelle', 'Type of source')} value={embed} options={embedOptions} onChange={setEmbed} />}</Field>
        {embed !== 'none' && <Field label={urlLabel} required>{(p) => <TextInput {...p} mono value={url} onChange={setUrl} placeholder={embed === 'youtube' ? t('11 Zeichen', '11 characters') : 'https://'} />}</Field>}
        <Field label={t('Seite des Betreibers', "Operator's site")} required={embed === 'none'} hint={t('Erscheint als Quellenlink im Kamerafenster.', 'Shown as source link in the camera window.')}>{(p) => <TextInput {...p} mono value={pageUrl} onChange={setPageUrl} placeholder="https://" />}</Field>
        <div className="cam-form-row">
          <Field label={t('Breite', 'Latitude')} required>{(p) => <NumberInput {...p} value={lat} onChange={setLat} min={-90} max={90} step={0.01} unit="°" />}</Field>
          <Field label={t('Länge', 'Longitude')} required>{(p) => <NumberInput {...p} value={lon} onChange={setLon} min={-180} max={180} step={0.01} unit="°" />}</Field>
        </div>
        {!id && <p className="cam-form-hint">{t('Vorbelegt mit der Mitte des Kartenausschnitts.', 'Prefilled with the centre of the map view.')}</p>}
        <div className="cam-form-row">
          <Field label={t('Stadt', 'City')}>{(p) => <TextInput {...p} value={city} onChange={setCity} maxLength={80} />}</Field>
          <Field label={t('Land (zwei Buchstaben)', 'Country (two letters)')}>{(p) => <TextInput {...p} mono value={country} onChange={(v) => setCountry(v.replace(/[^a-zA-Z]/g, '').slice(0, 2).toUpperCase())} placeholder="DE" />}</Field>
        </div>
        <div className="cam-form-row">
          <Field label={t('Betreiber', 'Operator')}>{(p) => <TextInput {...p} value={operator} onChange={setOperator} maxLength={120} />}</Field>
          {embed === 'image' && <Field label={t('Neues Bild alle', 'New image every')}>{(p) => <NumberInput {...p} value={refreshSec} onChange={setRefreshSec} min={5} max={86_400} step={5} unit="s" />}</Field>}
        </div>
        <Field label={t('Lizenz oder Freigabe', 'Licence or permission')} hint={t('Zum Beispiel „eigene Kamera“ oder die schriftliche Freigabe des Betreibers.', 'For example “own camera” or the written permission of the operator.')}>{(p) => <TextInput {...p} value={license} onChange={setLicense} maxLength={200} />}</Field>
        <Checkbox
          checked={canAnalyse && analysis} onChange={setAnalysis} disabled={!canAnalyse}
          label={t('Bilder dieser Kamera dürfen lokal analysiert werden', 'Pictures of this camera may be analysed locally')}
          hint={canAnalyse
            ? t('Nur ankreuzen, wenn es Ihre Kamera ist oder der Betreiber die Bildanalyse ausdrücklich erlaubt. Die Erkennung läuft auf diesem Rechner.', 'Only tick if it is your camera or the operator explicitly permits image analysis. Detection runs on this computer.')
            : t('Bei YouTube und bloßen Verweisen hat die App keinen Zugriff auf das Bild.', 'With YouTube and plain links the app has no access to the picture.')}
        />
        {error && <p className="cam-form-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

/* ── Windy-Schlüssel ──────────────────────────────────────────────────── */
function WindyKeyDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [entering, setEntering] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await setSecret('windy', key.trim());
      await setSourceEnabled('windy', true);
      toast('ok', t('Windy-Schlüssel gespeichert. Die Ebene „Windy Webcams“ lädt bei jedem Zoom alle Kameras in Deutschland und den Nachbarländern, die der Ausschnitt berührt (je Land einmal am Tag), anderswo die beliebtesten im Ausschnitt.', 'Windy key saved. At every zoom the “Windy webcams” layer loads all cameras in Germany and the neighbouring countries the view touches (once a day per country), elsewhere the most popular ones in view.'));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('Windy Webcams einrichten', 'Set up Windy webcams')} icon={KeyRound} size="md" onClose={onClose} dismissable={!busy}
      footer={entering ? <><Button variant="ghost" disabled={busy} onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" loading={busy} disabled={!key.trim()} onClick={() => void save()}>{t('Schlüssel speichern', 'Save key')}</Button></> : undefined}
    >
      {entering ? (
        <div className="cam-form">
          <Field label={t('Windy-Schlüssel (Webcams API)', 'Windy key (Webcams API)')} required error={error} hint={t('Der Schlüssel liegt danach in der Anmeldeinformationsverwaltung von Windows. Die Oberfläche kann ihn nicht wieder auslesen.', 'The key is then kept in the Windows Credential Manager. The interface cannot read it back.')}>
            {(p) => <TextInput {...p} mono type="password" autoComplete="off" value={key} onChange={setKey} data-autofocus="" onKeyDown={(e) => { if (e.key === 'Enter' && key.trim()) void save(); }} />}
          </Field>
        </div>
      ) : (
        <SetupNotice
          title={t('Weltweite Webcams aus dem Windy-Verzeichnis', 'Worldwide webcams from the Windy directory')} provider="Windyty SE"
          cost={t('kostenloser Schlüssel, Bildadressen gelten nur wenige Minuten', 'free key, image addresses are valid for a few minutes only')}
          steps={[
            t('Auf api.windy.com ein Konto anlegen und einen Schlüssel für die „Webcams API“ erzeugen.', 'Create an account at api.windy.com and generate a key for the “Webcams API”.'),
            t('Den Schlüssel hier eintragen. Er verlässt diesen Rechner nur in Anfragen an Windy.', 'Enter the key here. It leaves this computer only in requests to Windy.'),
            t('Auf der Karte die Ebene „Windy Webcams“ einschalten. Kameras in Deutschland und den Nachbarländern (Österreich, Schweiz, Niederlande, Belgien, Luxemburg, Frankreich, Dänemark, Polen, Tschechien) erscheinen bei jedem Zoom, sobald der Ausschnitt das Land berührt; der Länderkatalog lädt einmal am Tag, der erste Abruf eines Tages kann einige Minuten dauern. Anderswo zeigt die Ebene die beliebtesten Kameras im Ausschnitt.', 'Switch on the “Windy webcams” layer on the map. Cameras in Germany and its neighbours (Austria, Switzerland, Netherlands, Belgium, Luxembourg, France, Denmark, Poland, Czechia) appear at every zoom once the view touches the country; the country catalogue loads once a day, and the first request of a day can take a few minutes. Elsewhere the layer shows the most popular cameras in view.'),
          ]}
          onSetup={() => setEntering(true)} onDocs={() => void openExternal('https://api.windy.com/webcams/docs')}
        />
      )}
    </Dialog>
  );
}
