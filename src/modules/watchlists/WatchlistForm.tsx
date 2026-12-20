/**
 * Anlegen und Bearbeiten einer Watchlist mit allen Feldern aus Anforderung 24: Stichwörter, Ausschlussbegriffe, Regionen,
 * Quellen, Zeitraum, Aktualisierungsintervall, Priorität, Desktop-Benachrichtigung, KI-Briefing (nur ausdrücklich), aktiv.
 * Deduplizierung und Änderungsvergleich macht die Logik immer; das Formular erklärt sie nur.
 */
import { useMemo, useState } from 'react';
import { BellRing, Bot, Map as MapIcon, Plus, Save, X } from 'lucide-react';
import { notify } from '@/core/actions';
import { COUNTRIES } from '@/core/parse';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { openView, toast, useMap } from '@/core/store';
import { Badge, Button, Field, Icon, IconButton, NumberInput, Segmented, Select, Switch, TextArea, TextInput, Tooltip } from '@/ui';
import {
  MAX_WINDOW_HOURS, MIN_INTERVAL_SEC, parseRegion, parseSources, PRIORITIES, PRIORITY_LABEL, REGION_PRESETS, saveWatchlist, STATES, termProblems,
  WATCHLIST_TEMPLATES, WatchlistInvalid, type Watchlist, type WatchlistInput, type WatchPriority,
} from './logic';

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const SOURCE_EXAMPLES = ['kind:news', 'kind:events', 'category:economy', 'layer:dwd-warnings', 'severity:2', 'publisher:tagesschau'];

export function WatchlistForm({ initial, isNew, onSaved, onCancel }: { initial: WatchlistInput; isNew: boolean; onSaved: (wl: Watchlist) => void; onCancel: () => void }) {
  const t = useT();
  const [name, setName] = useState(initial.name);
  const [include, setInclude] = useState((initial.include ?? []).join('\n'));
  const [exclude, setExclude] = useState((initial.exclude ?? []).join('\n'));
  const [regions, setRegions] = useState<string[]>(initial.regions ?? []);
  const [regionText, setRegionText] = useState('');
  const [sources, setSources] = useState((initial.sources ?? []).join('\n'));
  const [windowHours, setWindowHours] = useState(initial.windowHours ?? 24);
  const [intervalMin, setIntervalMin] = useState(Math.round((initial.intervalSec ?? 900) / 60));
  const [priority, setPriority] = useState<WatchPriority>(initial.priority ?? 'normal');
  const [notifyOn, setNotifyOn] = useState(initial.notify !== false);
  const [aiBriefing, setAiBriefing] = useState(!!initial.aiBriefing);
  const [enabled, setEnabled] = useState(initial.enabled !== false);
  const [busy, setBusy] = useState(false);
  const [serverProblems, setServerProblems] = useState<string[]>([]);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const globalNotify = useSetting('notifications.watchlists');
  const desktop = useSetting('notifications.desktop');
  const minPriority = useSetting('notifications.minPriority');
  const aiEnabled = useSetting('ai.enabled');
  const aiBackground = useSetting('ai.background');

  const input: WatchlistInput = useMemo(() => ({
    ...(initial.id ? { id: initial.id } : {}), name, include: lines(include), exclude: lines(exclude), regions, sources: lines(sources),
    windowHours, intervalSec: intervalMin * 60, priority, notify: notifyOn, aiBriefing, enabled,
  }), [initial.id, name, include, exclude, regions, sources, windowHours, intervalMin, priority, notifyOn, aiBriefing, enabled]);

  const includeProblems = termProblems(input.include);
  const excludeProblems = termProblems(lines(exclude));
  const sourceProblems = parseSources(lines(sources)).invalid.map((s) => t(`Unbekannter Quellenfilter „${s}“`, `Unknown source filter “${s}”`));
  const windowProblem = windowHours >= 1 && windowHours <= MAX_WINDOW_HOURS ? null : t(`1 bis ${MAX_WINDOW_HOURS} Stunden`, `1 to ${MAX_WINDOW_HOURS} hours`);
  const intervalProblem = intervalMin * 60 >= MIN_INTERVAL_SEC ? null : t('mindestens 1 Minute', 'at least 1 minute');
  const invalid = !name.trim() || includeProblems.length > 0 || excludeProblems.length > 0 || sourceProblems.length > 0 || !!windowProblem || !!intervalProblem;

  const applyTemplate = (id: string) => {
    const tpl = WATCHLIST_TEMPLATES.find((x) => x.id === id);
    if (!tpl) return;
    setTemplateId(id);
    setName(t.bi(tpl));
    setInclude((tpl.input.include ?? []).join('\n'));
    setExclude((tpl.input.exclude ?? []).join('\n'));
    setRegions(tpl.input.regions ?? []);
    setSources((tpl.input.sources ?? []).join('\n'));
    setWindowHours(tpl.input.windowHours ?? 24);
    setIntervalMin(Math.round((tpl.input.intervalSec ?? 900) / 60));
    setPriority(tpl.input.priority ?? 'normal');
  };

  const addRegion = (code: string) => {
    const spec = parseRegion(code);
    if (!spec) return void toast('error', t(`Unbekannte Region „${code}“ (Land wie DE, Bundesland wie DE-SH oder bbox:W,S,O,N)`, `Unknown region “${code}” (country like DE, state like DE-SH or bbox:W,S,E,N)`));
    setRegions((r) => (r.includes(spec.code) ? r : [...r, spec.code]));
  };
  const addMapView = () => {
    const [w, s, e, n] = useMap.getState().bbox;
    const f = (v: number) => (Math.round(v * 1000) / 1000).toString();
    addRegion(`bbox:${f(Math.max(-180, w))},${f(Math.max(-90, s))},${f(Math.min(180, e))},${f(Math.min(90, n))}`);
  };

  const save = async () => {
    setBusy(true);
    setServerProblems([]);
    try {
      const wl = await saveWatchlist(input);
      toast('ok', isNew ? t(`Watchlist „${wl.name}“ angelegt`, `Watchlist “${wl.name}” created`) : t(`Watchlist „${wl.name}“ gespeichert`, `Watchlist “${wl.name}” saved`));
      onSaved(wl);
    } catch (e) {
      if (e instanceof WatchlistInvalid) setServerProblems(e.problems);
      else setServerProblems([e instanceof Error ? e.message : String(e)]);
    } finally {
      setBusy(false);
    }
  };

  const regionOptions = useMemo(() => [
    ...STATES.map((s) => ({ value: s.code, label: `${s.name} (${s.code})`, group: t('Bundesländer', 'German states') })),
    ...COUNTRIES.map((c) => ({ value: c.iso2, label: `${t.bi(c)} (${c.iso2})`, group: t('Länder', 'Countries') })),
  ], [t]);

  return (
    <form className="wl-form" onSubmit={(e) => { e.preventDefault(); if (!invalid && !busy) void save(); }} aria-label={t('Watchlist bearbeiten', 'Edit watchlist')}>
      {isNew && (
        <Field label={t('Vorlage (optional)', 'Template (optional)')} hint={t('Die acht Beispielthemen aus der Anforderung. Nichts wird gespeichert, bevor Sie speichern.', 'The eight example topics from the requirements. Nothing is saved before you save.')}>
          {(p) => <Select {...p} label={t('Vorlage', 'Template')} value={templateId} onChange={applyTemplate} placeholder={t('Keine Vorlage', 'No template')} options={WATCHLIST_TEMPLATES.map((x) => ({ value: x.id, label: t.bi(x), description: t.bi(x.description) }))} />}
        </Field>
      )}
      <Field label={t('Name', 'Name')} required error={!name.trim() ? t('Name fehlt', 'Name missing') : undefined}>
        {(p) => <TextInput {...p} value={name} onChange={setName} maxLength={120} placeholder={t('z. B. Unwetter in Norddeutschland', 'e.g. Severe weather in northern Germany')} />}
      </Field>

      <div className="wl-form-grid">
        <Field
          label={t('Stichwörter (eines je Zeile, eines muss treffen)', 'Keywords (one per line, one must match)')} error={includeProblems.join(' · ') || undefined}
          hint={t('Wort · Wort* (Anfang) · *wort (Ende) · "genaue Wortfolge" · A + B (beides). Groß-/Kleinschreibung und Umlaute egal. Leer = jede Meldung, die Region, Quelle und Zeitraum erfüllt.', 'word · word* (prefix) · *word (suffix) · "exact phrase" · A + B (both). Case and umlauts ignored. Empty = every report matching region, source and period.')}
        >
          {(p) => <TextArea {...p} mono rows={6} value={include} onChange={setInclude} />}
        </Field>
        <Field label={t('Ausschlussbegriffe (je Zeile)', 'Exclusion terms (per line)')} error={excludeProblems.join(' · ') || undefined} hint={t('Trifft einer in Titel oder Anriss, zählt die Meldung nicht.', 'If one matches title or teaser, the report does not count.')}>
          {(p) => <TextArea {...p} mono rows={6} value={exclude} onChange={setExclude} />}
        </Field>
      </div>

      <Field label={t('Regionen (leer = weltweit)', 'Regions (empty = worldwide)')} hint={t('Grundlage je Treffer wird im Alarm genannt: Ort im Titel, Land laut Titel, Berichtsgebiet des Feeds, Nennung im Text, Ereignisdaten oder Koordinate.', 'The basis of each match is named in the alert: place in headline, country per headline, feed area, mention in text, event data or coordinate.')}>
        {() => (
          <div className="wl-regions">
            <div className="wl-chips">
              {regions.length ? regions.map((r) => (
                <span key={r} className="wl-chip"><span>{parseRegion(r)?.label ?? r}</span><span className="ui-mono ui-faint">{r.startsWith('bbox:') ? '' : r}</span>
                  <IconButton size="sm" icon={X} label={t(`${r} entfernen`, `Remove ${r}`)} onClick={() => setRegions((x) => x.filter((y) => y !== r))} />
                </span>
              )) : <span className="ui-faint">{t('weltweit', 'worldwide')}</span>}
            </div>
            <div className="wl-region-add">
              <Select size="sm" label={t('Land oder Bundesland hinzufügen', 'Add country or state')} value={null} onChange={addRegion} options={regionOptions} placeholder={t('Land oder Bundesland …', 'Country or state …')} searchable />
              {REGION_PRESETS.map((p) => <Button key={p.id} size="sm" variant="ghost" onClick={() => setRegions((r) => [...new Set([...r, ...p.regions])])}>{t.bi(p)}</Button>)}
              <Button size="sm" variant="ghost" icon={MapIcon} onClick={addMapView}>{t('Kartenausschnitt', 'Map view')}</Button>
            </div>
            <div className="wl-region-add">
              <TextInput mono value={regionText} onChange={setRegionText} placeholder="bbox:8.0,53.3,11.4,55.1" aria-label={t('Region als Code oder Rechteck', 'Region as code or box')} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (regionText.trim()) { addRegion(regionText.trim()); setRegionText(''); } } }} />
              <Button size="sm" icon={Plus} disabled={!regionText.trim()} onClick={() => { addRegion(regionText.trim()); setRegionText(''); }}>{t('Hinzufügen', 'Add')}</Button>
            </div>
          </div>
        )}
      </Field>

      <Field
        label={t('Quellen (leer = alle; je Zeile)', 'Sources (empty = all; per line)')} error={sourceProblems.join(' · ') || undefined}
        hint={t('kind:news | kind:events · feed:<Feed> · source:<Quelle> · publisher:<Verlag> · layer:<Ebene> · category:<Kategorie> · severity:0–4. Gleiche Art = oder, verschiedene Arten = und.', 'kind:news | kind:events · feed:<feed> · source:<source> · publisher:<publisher> · layer:<layer> · category:<category> · severity:0–4. Same kind = or, different kinds = and.')}
      >
        {(p) => (
          <div className="wl-sources">
            <TextArea {...p} mono rows={3} value={sources} onChange={setSources} />
            <div className="wl-examples">
              {SOURCE_EXAMPLES.map((x) => <button key={x} type="button" className="wl-example ui-mono" onClick={() => setSources((s) => (lines(s).includes(x) ? s : [...lines(s), x].join('\n')))}>{x}</button>)}
            </div>
          </div>
        )}
      </Field>

      <div className="wl-form-row">
        <Field label={t('Zeitraum', 'Period')} error={windowProblem ?? undefined} hint={t('Nur Meldungen und Ereignisse aus diesem Zeitraum zählen.', 'Only reports and events from this period count.')}>
          {(p) => <NumberInput {...p} value={windowHours} onChange={(v) => setWindowHours(v ?? 24)} min={1} max={MAX_WINDOW_HOURS} unit="h" />}
        </Field>
        <Field label={t('Aktualisierungsintervall', 'Update interval')} error={intervalProblem ?? undefined} hint={t('Prüfung im Hintergrund, auch bei minimiertem Fenster.', 'Checked in the background, also when minimised.')}>
          {(p) => <NumberInput {...p} value={intervalMin} onChange={(v) => setIntervalMin(v ?? 15)} min={1} max={1440} unit="min" />}
        </Field>
        <Field label={t('Priorität', 'Priority')}>
          {() => <Segmented size="sm" label={t('Priorität', 'Priority')} value={priority} onChange={setPriority} options={PRIORITIES.map((x) => ({ value: x, label: t.bi(PRIORITY_LABEL[x]) }))} />}
        </Field>
      </div>

      <div className="wl-switches">
        <Switch checked={enabled} onChange={setEnabled} label={t('Aktiv (läuft im Hintergrund)', 'Active (runs in the background)')} />
        <div className="wl-switch-block">
          <Switch checked={notifyOn} onChange={setNotifyOn} label={t('Desktop-Benachrichtigung', 'Desktop notification')} />
          <p className="wl-note">
            {!globalNotify ? <Badge tone="warn">{t('Watchlist-Meldungen sind in den Einstellungen aus', 'Watchlist notifications are off in settings')}</Badge>
              : !desktop ? <Badge tone="warn">{t('Desktop-Meldungen aus: Hinweis nur in der App', 'Desktop notifications off: in-app notice only')}</Badge> : null}
            {t(` Ab Priorität „${t.bi(PRIORITY_LABEL[(minPriority as WatchPriority) ?? 'normal'] ?? PRIORITY_LABEL.normal)}“; mehr als 3 Treffer eines Laufs kommen als eine Sammelmeldung, höchstens 6 je Stunde.`, ` From priority “${t.bi(PRIORITY_LABEL[(minPriority as WatchPriority) ?? 'normal'] ?? PRIORITY_LABEL.normal)}”; more than 3 hits of a run come as one digest, at most 6 per hour.`)}
            <button type="button" className="ui-link" onClick={() => openView('settings')}>{t('Einstellungen', 'Settings')}</button>
            {' · '}
            <button type="button" className="ui-link" onClick={() => void notify(t('Watchlist-Test', 'Watchlist test'), t('So erscheint eine Benachrichtigung dieser Watchlist.', 'This is how a notification of this watchlist appears.'))}><Icon icon={BellRing} size="sm" />{t('Test senden', 'Send test')}</button>
          </p>
        </div>
        <div className="wl-switch-block">
          <Switch checked={aiBriefing} onChange={setAiBriefing} disabled={!aiEnabled} label={t('KI-Briefing erlauben (ausdrücklich, kostenpflichtig)', 'Allow AI briefing (explicit, paid)')} />
          <p className="wl-note">
            <Icon icon={Bot} size="sm" />
            {!aiEnabled ? t('GOTHAM AI ist in den Einstellungen deaktiviert.', 'GOTHAM AI is disabled in settings.')
              : aiBackground
                ? t('Mit diesem Schalter erstellt GOTHAM AI nach neuen Alarmen ein Briefing (Hintergrundanalysen sind in den Einstellungen an). Kosten zählen zum Budget.', 'With this switch GOTHAM AI writes a briefing after new alerts (background analyses are on in settings). Costs count towards the budget.')
                : t('Briefing nur auf Knopfdruck: GOTHAM AI öffnet sich mit vorbereiteter Frage, gesendet wird erst nach Ihrer Bestätigung. Automatisch nur, wenn zusätzlich „KI-Hintergrundanalysen“ in den Einstellungen an ist (derzeit aus).', 'Briefing on request only: GOTHAM AI opens with a prepared question, sent only after your confirmation. Automatically only if “AI background analyses” is also on in settings (currently off).')}
          </p>
        </div>
      </div>
      <p className="wl-note">
        {t('Immer aktiv: Deduplizierung (dieselbe Agenturmeldung zählt einmal, Übernahmen lösen keinen eigenen Alarm aus) und Änderungsvergleich gegen den letzten Lauf. Geänderte Suchbedingungen setzen den Vergleichsstand zurück; der nächste Lauf meldet dann alle Treffer als neu.', 'Always on: de-duplication (the same agency report counts once, copies trigger no own alert) and change comparison against the last run. Changed conditions reset the comparison; the next run then reports all hits as new.')}
      </p>
      {serverProblems.length > 0 && <ul className="wl-problems" role="alert">{serverProblems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="wl-form-actions">
        <Tooltip content={invalid ? t('Bitte die markierten Felder prüfen', 'Please check the marked fields') : null}>
          <span><Button type="submit" variant="primary" icon={Save} loading={busy} disabled={invalid}>{isNew ? t('Watchlist anlegen', 'Create watchlist') : t('Speichern', 'Save')}</Button></span>
        </Tooltip>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>{t('Abbrechen', 'Cancel')}</Button>
      </div>
    </form>
  );
}
