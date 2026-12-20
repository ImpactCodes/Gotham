import { useMemo, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Bot, Copy, Crosshair, Download, Globe, Map as MapIcon, Plane, Plus, Settings, Trash2 } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useSettings } from '@/core/settings';
import { toast, type MenuItem } from '@/core/store';
import type { Severity } from '@/core/types';
import {
  applyAppearance, Assertion, Badge, BlockedState, Button, Chart, Checkbox, Confidence, confirmDialog, DataTable, DENSITIES, Dialog, EmptyState, ErrorState, Field, FloatingWindow,
  IconButton, KeyValue, LoadingState, MenuButton, menuTrigger, Meter, MultiSelect, NumberInput, OfflineState, Panel, ProvenanceMark, SearchField, Section, Segmented, Select, SetupNotice,
  SeverityMark, severityLabel, Skeleton, Slider, SourceStamp, Split, StatusDot, Switch, Tabs, TelemetryGrid, TextArea, TextInput, THEMES, ToggleChip, Toolbar, UiHost, VirtualList, WindowLayer,
  type DataColumn, type Density, type Provenance, type TabItem, type ThemeName, type WindowRect,
} from '@/ui';
import './gallery.css';

/* Alle Werte auf dieser Seite sind erzeugte TESTDATEN zur Prüfung der Komponenten. */
const params = new URLSearchParams(location.search);
const PROV: Provenance[] = ['confirmed', 'unconfirmed', 'disputed', 'proposed', 'derived', 'rejected'];
const NOW = Date.now();

interface TestRow { id: string; name: string; kind: string; country: string; level: Severity; value: number | null; at: number; prov: Provenance; confidence: number }
function testRows(n: number): TestRow[] {
  let s = 42;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const kinds = ['Ereignis', 'Organisation', 'Ort', 'Dokument', 'Meldung'];
  const countries = ['DE', 'FR', 'PL', 'NL', 'AT', 'CH', 'DK', 'CZ'];
  return Array.from({ length: n }, (_, i) => ({
    id: `test-${i}`, name: `Testeintrag ${String(i + 1).padStart(6, '0')} ${'äbcdöfgü'[i % 8]}`, kind: kinds[Math.floor(rnd() * 5)], country: countries[Math.floor(rnd() * 8)],
    level: Math.floor(rnd() * 5) as Severity, value: rnd() < 0.05 ? null : Math.round(rnd() * 100_000), at: NOW - Math.floor(rnd() * 30 * 86_400_000), prov: PROV[Math.floor(rnd() * 6)], confidence: rnd(),
  }));
}
const COLUMNS: DataColumn<TestRow>[] = [
  { id: 'name', header: 'Bezeichnung', value: (r) => r.name, width: 220, grow: true, hideable: false },
  { id: 'kind', header: 'Art', type: 'enum', value: (r) => r.kind, width: 110 },
  { id: 'country', header: 'Land', type: 'enum', value: (r) => r.country, width: 80, mono: true },
  { id: 'level', header: 'Stufe', type: 'enum', value: (r) => String(r.level), format: (v) => severityLabel(Number(v) as Severity), cell: (r) => <SeverityMark level={r.level} />, width: 110 },
  { id: 'value', header: 'Messwert', type: 'number', value: (r) => r.value, width: 110 },
  { id: 'at', header: 'Zeitpunkt', type: 'time', value: (r) => r.at, width: 140 },
  { id: 'prov', header: 'Status', type: 'enum', value: (r) => r.prov, cell: (r) => <ProvenanceMark kind={r.prov} />, width: 130 },
  { id: 'conf', header: 'Vertrauen', type: 'number', value: (r) => Math.round(r.confidence * 100), format: (v) => `${v} %`, width: 110, hidden: true },
];

const Demo = ({ title, wide, children, padded = true }: { title: string; wide?: boolean; children: ReactNode; padded?: boolean }) => (
  <Panel title={title} className={wide ? 'is-wide' : undefined} padded={padded} scroll={false}>{children}</Panel>
);

function Buttons() {
  const [on, setOn] = useState(true);
  const menu: MenuItem[] = [
    { label: 'Auf Karte zeigen', icon: MapIcon, shortcut: 'Ctrl+M', run: () => toast('info', 'Menüpunkt gewählt') },
    { label: 'Raster anzeigen', checked: on, run: () => setOn(!on) },
    { label: 'Exportieren', icon: Download, items: [{ label: 'GeoJSON', run: () => toast('ok', 'GeoJSON gewählt') }, { label: 'CSV', run: () => toast('ok', 'CSV gewählt') }, { label: 'Weitere', items: [{ label: 'PNG', run: () => toast('ok', 'PNG gewählt') }] }] },
    { label: 'Nicht verfügbar', disabled: true }, { separator: true }, { label: 'Löschen', icon: Trash2, danger: true, shortcut: 'Delete', run: () => toast('warn', 'Löschen gewählt') },
  ];
  return (
    <Demo title="Schaltflächen und Menüs">
      <div className="gx-stack">
        <div className="gx-row"><Button variant="primary" onClick={() => toast('ok', 'Gespeichert')}>Speichern</Button><Button icon={Plus} shortcut="Ctrl+N" onClick={() => toast('info', 'Neu')}>Neu</Button><Button variant="ghost">Ghost</Button><Button variant="danger">Löschen</Button><Button variant="ai" icon={Bot}>GOTHAM AI</Button></div>
        <div className="gx-row"><Button size="sm">Klein</Button><Button size="lg">Groß</Button><Button loading>Lädt</Button><Button disabled tooltip="Erst eine Zeile auswählen">Gesperrt</Button><Button active={on} onClick={() => setOn(!on)}>Aktiv</Button></div>
        <div className="gx-row"><IconButton icon={Settings} label="Einstellungen" shortcut="Ctrl+," /><IconButton icon={Crosshair} label="Zentrieren" variant="outline" /><IconButton icon={Globe} label="Globus" variant="solid" /><IconButton icon={MapIcon} label="Karte" active /><MenuButton label="Aktionen" items={menu} /></div>
        <div className="gx-row"><div className="ui-caps ui-dim" tabIndex={0} data-testid="ctx" style={{ padding: 8, border: '1px dashed var(--line)' }} {...menuTrigger(() => menu)}>Rechtsklick oder Umschalt+F10</div></div>
      </div>
    </Demo>
  );
}

function Chips() {
  const [on, setOn] = useState<Record<string, boolean>>({ a: true, b: true, d: true, e: true, f: true });
  const [fav, setFav] = useState(true);
  const set = (k: string) => (v: boolean) => setOn({ ...on, [k]: v });
  return (
    <Demo title="Ebenen-Chips">
      <Section title="Testkategorie" count={7}>
        <div className="gx-row gx-pad">
          <ToggleChip label="Konfliktzonen" pressed={!!on.a} onChange={set('a')} visible={143} total={226} onInfo={() => toast('info', 'Info zur Ebene')} />
          <ToggleChip label="Naturereignisse" pressed={!!on.b} onChange={set('b')} color="var(--cat-nature)" total={500} favorite={fav} onFavorite={setFav} />
          <ToggleChip label="Proteste" pressed={!!on.c} onChange={set('c')} onInfo={() => toast('info', 'Info zur Ebene')} />
          <ToggleChip label="Lädt" pressed={!!on.d} onChange={set('d')} status="loading" />
          <ToggleChip label="Fehler" pressed={!!on.e} onChange={set('e')} status="error" statusText="Abruf fehlgeschlagen: HTTP 503" />
          <ToggleChip label="Zoom" pressed={!!on.f} onChange={set('f')} status="zoom" statusText="Zum Laden hineinzoomen" />
          <ToggleChip label="Schlüssel fehlt" pressed={!!on.g} onChange={set('g')} status="blocked" statusText="API-Schlüssel fehlt" />
        </div>
      </Section>
    </Demo>
  );
}

function TabsDemo() {
  const [items, setItems] = useState<TabItem[]>([{ id: 'a', label: 'Haupt' }, { id: 'b', label: 'Recherche', closable: true }, { id: 'c', label: 'Fokus', closable: true, count: 12 }]);
  const [tab, setTab] = useState('a');
  const [range, setRange] = useState('7d');
  const [channel, setChannel] = useState('b');
  return (
    <Demo title="Tabs und Segmente">
      <div className="gx-stack">
        <Tabs variant="workspace" label="Arbeitsbereiche" items={items} value={tab} onChange={setTab} onClose={(id) => { setItems(items.filter((i) => i.id !== id)); if (tab === id) setTab('a'); }} onAdd={() => setItems([...items, { id: crypto.randomUUID(), label: 'Neu', closable: true }])}
          onRename={(id, label) => setItems(items.map((i) => (i.id === id && label ? { ...i, label } : i)))} onMove={(id, to) => { const n = [...items]; n.splice(to, 0, ...n.splice(n.findIndex((x) => x.id === id), 1)); setItems(n); }} />
        <Tabs label="Unterreiter" items={items} value={tab} onChange={setTab} />
        <div className="gx-row"><Segmented label="Zeitraum" value={range} onChange={setRange} options={['1h', '6h', '24h', '48h', '7d', 'alle'].map((v) => ({ value: v, label: v }))} /></div>
        <Segmented label="Auswahl" variant="chips" tone="critical" value={channel} onChange={setChannel} options={[{ value: 'a', label: 'Sender A' }, { value: 'b', label: 'Sender B' }, { value: 'c', label: 'Sender C' }, { value: 'd', label: 'Aus', disabled: true }]} />
      </div>
    </Demo>
  );
}

function Fields() {
  const [text, setText] = useState('53.5511, 9.9937');
  const [num, setNum] = useState<number | null>(60);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>('de');
  const [multi, setMulti] = useState<string[]>(['a', 'b']);
  const [on, setOn] = useState(true);
  const [v, setV] = useState(45);
  const many = Array.from({ length: 30 }, (_, i) => ({ value: `o${i}`, label: `Testoption ${i + 1}`, group: i < 15 ? 'Gruppe A' : 'Gruppe B' }));
  return (
    <Demo title="Felder">
      <div className="gx-stack">
        <SearchField value={q} onChange={setQ} label="Suche" placeholder="Land, Thema, Kennung" shortcut="Ctrl+K" />
        <Field label="Koordinaten" hint="Breite, Länge">{(p) => <TextInput {...p} mono value={text} onChange={setText} />}</Field>
        <Field label="Adresse" required error="Bitte eine gültige Adresse angeben">{(p) => <TextInput {...p} value="htp:/" onChange={() => undefined} />}</Field>
        <Field label="Intervall" inline>{(p) => <NumberInput {...p} value={num} onChange={setNum} min={5} max={600} unit="s" />}</Field>
        <Field label="Sprache" inline>{(p) => <Select {...p} label="Sprache" value={sel} onChange={setSel} options={[{ value: 'de', label: 'Deutsch' }, { value: 'en', label: 'English' }, { value: 'fr', label: 'Français', disabled: true }]} />}</Field>
        <Field label="Mit Suche" inline>{(p) => <Select {...p} label="Mit Suche" value={null} onChange={() => undefined} options={many} />}</Field>
        <Field label="Mehrfach" inline>{(p) => <MultiSelect {...p} label="Mehrfach" value={multi} onChange={setMulti} options={[{ value: 'a', label: 'Alpha', count: 12 }, { value: 'b', label: 'Beta', count: 4 }, { value: 'c', label: 'Gamma', count: 0 }]} />}</Field>
        <div className="gx-row"><Checkbox checked={on} onChange={setOn} label="Kontrollkästchen" /><Checkbox checked={false} indeterminate onChange={() => undefined} label="Teilweise" /><Switch checked={on} onChange={setOn} label="Schalter" /><Switch checked disabled onChange={() => undefined} label="Gesperrt" /></div>
        <Slider label="Schwelle" min={0} max={100} value={v} onChange={setV} defaultValue={45} format={(x) => `${x} %`} />
        <TextArea value="Mehrzeiliger Text" onChange={() => undefined} aria-label="Notiz" rows={2} />
      </div>
    </Demo>
  );
}

function Overlays() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  return (
    <Demo title="Dialog, Rückfrage, Meldungen">
      <div className="gx-row">
        <Button onClick={() => setOpen(true)}>Dialog</Button>
        <Button onClick={() => void confirmDialog({ title: 'Testeintrag löschen?', text: 'Der Vorgang lässt sich rückgängig machen.', confirm: 'Löschen', danger: true }).then((ok) => toast(ok ? 'ok' : 'info', ok ? 'Bestätigt' : 'Abgebrochen'))}>Rückfrage</Button>
        <Button onClick={() => toast('ok', 'Fall gespeichert')}>OK</Button><Button onClick={() => toast('warn', 'Kontingent fast verbraucht')}>Warnung</Button>
        <Button onClick={() => toast('error', 'Abruf fehlgeschlagen: HTTP 503', { label: 'Wiederholen', run: () => toast('info', 'Neuer Versuch') })}>Fehler</Button>
      </div>
      {open && (
        <Dialog title="Neuer Testfall" onClose={() => setOpen(false)} description="Beispiel für einen Dialog mit Fokusfalle." footer={<><Button onClick={() => setOpen(false)}>Abbrechen</Button><Button variant="primary" disabled={!name} tooltip={name ? undefined : 'Name fehlt'} onClick={() => setOpen(false)}>Anlegen</Button></>}>
          <div className="gx-stack"><Field label="Name" required>{(p) => <TextInput {...p} data-autofocus="" value={name} onChange={setName} />}</Field><Field label="Art">{(p) => <Select {...p} label="Art" value="a" onChange={() => undefined} options={[{ value: 'a', label: 'Lage' }, { value: 'b', label: 'Person' }]} />}</Field></div>
        </Dialog>
      )}
    </Demo>
  );
}

function Windows() {
  const [rect, setRect] = useState<WindowRect>({ x: 12, y: 10, w: 320 });
  const [open, setOpen] = useState(true);
  return (
    <Demo title="Schwebendes Fenster und Telemetrie" padded={false}>
      <div className="gx-box" style={{ height: 'calc(330 * var(--u))' }}>
        {!open && <div className="gx-pad"><Button onClick={() => setOpen(true)}>Fenster öffnen</Button></div>}
        <WindowLayer>
          {open && (
            <FloatingWindow title="TEST123" subtitle="Testdaten" icon={Plane} tone="telemetry" rect={rect} onRect={setRect} onClose={() => setOpen(false)} footer={<SourceStamp source="Testquelle" fetchedAt={NOW - 8000} />}>
              <TelemetryGrid label="Telemetrie" items={[{ label: 'Rufzeichen', value: 'TEST123' }, { label: 'Registrierung', value: 'D-TEST' }, { label: 'Höhe', value: fmtNum(36000), unit: 'ft' }, { label: 'Geschwindigkeit', value: 447, unit: 'kn' }, { label: 'Kurs', value: '274', unit: '°' }, { label: 'Vertikal', value: -640, unit: 'ft/min', tone: 'warn' }, { label: 'Transponder', value: '1000' }, { label: 'Startflughafen', value: null }, { label: 'Position', value: '53.5511°N 9.9937°E', wide: true }]} />
            </FloatingWindow>
          )}
        </WindowLayer>
      </div>
    </Demo>
  );
}

const Marks = () => (
  <Demo title="Marken, Herkunft, Vertrauen">
    <div className="gx-stack">
      <div className="gx-row">{(['neutral', 'accent', 'info', 'warn', 'critical', 'ai'] as const).map((x) => <Badge key={x} tone={x}>{x}</Badge>)}</div>
      <div className="gx-row">{(['neutral', 'accent', 'info', 'warn', 'critical', 'ai'] as const).map((x) => <Badge key={x} tone={x} solid>{x}</Badge>)}</div>
      <div className="gx-row">{([0, 1, 2, 3, 4] as const).map((l) => <SeverityMark key={l} level={l} />)}</div>
      <div className="gx-row"><StatusDot tone="live" label="Verbunden" pulse /><StatusDot tone="warn" label="Verzögert" /><StatusDot tone="critical" label="Getrennt" /><StatusDot tone="neutral" label="Aus" /></div>
      <div className="gx-row">{PROV.map((p) => <ProvenanceMark key={p} kind={p} />)}</div>
      <div className="gx-row"><Confidence value={0.92} /><Confidence value={0.6} /><Confidence value={0.2} /><Confidence value={null} /></div>
      <Meter label="Kontingent" value={120} max={500} /><Meter label="Budget" value={410} max={500} /><Meter label="Grenze" value={498} max={500} />
      <Assertion kind="confirmed" confidence={0.92}>Gesicherte Testaussage mit Beleg.</Assertion>
      <Assertion kind="unconfirmed" confidence={0.45}>Unbestätigte Testaussage.</Assertion>
      <Assertion kind="proposed" confidence={0.7} actions={<><Button size="sm">Übernehmen</Button><Button size="sm" variant="ghost">Verwerfen</Button></>}>Von der KI vorgeschlagene Testaussage.</Assertion>
      <SourceStamp source="Testquelle" onOpen={() => toast('info', 'Quelle geöffnet')} eventTime={NOW - 7_200_000} publishedAt={NOW - 3_600_000} fetchedAt={NOW - 120_000} stale provenance="unconfirmed" confidence={0.45} />
      <SourceStamp variant="full" source="Testquelle" eventTime={null} publishedAt={NOW - 3_600_000} fetchedAt={NOW - 120_000} provenance="confirmed" confidence={null} license="CC BY 4.0" />
      <KeyValue items={[{ label: 'Kennung', value: 'test-0001', mono: true, copy: 'test-0001' }, { label: 'Land', value: 'Deutschland' }, { label: 'Region', value: null }]} />
    </div>
  </Demo>
);

const States = () => (
  <Demo title="Zustände">
    <div className="gx-stack">
      <LoadingState compact /><EmptyState compact detail="Im Zeitraum liegt nichts vor." /><ErrorState compact detail="Zeitüberschreitung nach 15 s" onRetry={() => toast('info', 'Neuer Versuch')} /><OfflineState compact detail="Letzter Stand 14:02" /><BlockedState compact detail="Anbieter verlangt eine Anmeldung" />
      <ErrorState detail="HTTP 503 vom Anbieter" onRetry={() => toast('info', 'Neuer Versuch')} />
      <Skeleton rows={3} />
      <SetupNotice title="Kamerabilder von Testanbieter" provider="Testanbieter" cost="kostenlos, 1.000 Abrufe am Tag" steps={['Konto beim Anbieter anlegen', 'Schlüssel kopieren', 'Schlüssel hier eintragen']} onSetup={() => toast('info', 'Einrichtung')} onDocs={() => toast('info', 'Anbieter')} />
    </div>
  </Demo>
);

function SplitDemo() {
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [max, setMax] = useState(false);
  return (
    <Demo title="Splitter und Panel" padded={false}>
      <div className="gx-box">
        <Split direction="row" sizes={sizes} onSizes={setSizes} maximized={max ? 'l' : null} items={[
          { id: 'l', share: 61, node: <Panel title="Links" count={85} live padded maximized={max} onMaximize={() => setMax(!max)} actions={<IconButton icon={Copy} label="Kopieren" />}>Doppelklick auf den Griff setzt zurück.</Panel> },
          { id: 'r', share: 39, node: <Split direction="column" items={[{ id: 'o', min: 50, node: <Panel title="Oben" padded>A</Panel> }, { id: 'u', min: 50, node: <Panel title="Unten" padded>B</Panel> }]} /> },
        ]} />
      </div>
    </Demo>
  );
}

function ChartDemo() {
  const option = useMemo(() => ({
    tooltip: { trigger: 'axis' }, legend: { top: 0, right: 4 }, grid: { left: 8, right: 10, top: 26, bottom: 4, containLabel: true },
    xAxis: { type: 'category', data: Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, '0')}:00`) }, yAxis: { type: 'value' },
    series: [{ name: 'Testreihe A', type: 'line', data: Array.from({ length: 24 }, (_, i) => Math.round(50 + 30 * Math.sin(i / 3))) }, { name: 'Testreihe B', type: 'bar', data: Array.from({ length: 24 }, (_, i) => Math.round(25 + 15 * Math.cos(i / 4))) }],
  }), []);
  return <Demo title="Diagramm (Testdaten)"><Chart option={option} label="Zwei Testreihen über 24 Stunden" height={210} footer={<SourceStamp source="Testdaten" fetchedAt={NOW} />} /></Demo>;
}

const LIST = Array.from({ length: 5000 }, (_, i) => ({ id: String(i), text: `Testmeldung ${i + 1}${i % 3 ? '' : ' mit einem längeren Text, der in schmalen Panels über mehrere Zeilen läuft und so die gemessene Höhe prüft'}` }));
const ListDemo = () => <Demo title="Virtualisierte Liste (Testdaten)" padded={false}><div className="gx-box"><VirtualList label="Testmeldungen" items={LIST} getId={(x) => x.id} estimate={34} onOpen={(x) => toast('info', x.text)} renderItem={(x) => x.text} /></div></Demo>;

function TableDemo() {
  const [n, setN] = useState<'1000' | '100000'>('100000');
  const rows = useMemo(() => testRows(Number(n)), [n]);
  return (
    <Demo title="DataTable, generierte TESTDATEN" wide padded={false}>
      <div className="gx-table">
        <DataTable data={rows} columns={COLUMNS} getId={(r) => r.id} label="Testtabelle" selectable rowUnconfirmed={(r) => r.prov !== 'confirmed' && r.prov !== 'derived'} rowTone={(r) => (r.level >= 3 ? `var(--sev-${r.level})` : null)}
          onOpen={(r) => toast('info', `Geöffnet: ${r.name}`)} rowMenu={(r, sel) => [{ label: 'Öffnen', run: () => toast('info', r.name) }, { label: `${fmtNum(sel.length)} Einträge exportieren`, icon: Download, run: () => toast('ok', `${sel.length} Einträge`) }]}
          toolbar={<Segmented size="sm" label="Anzahl Testzeilen" value={n} onChange={setN} options={[{ value: '1000', label: '1.000' }, { value: '100000', label: '100.000' }]} />} />
      </div>
    </Demo>
  );
}

const SWATCHES = ['bg', 'panel', 'panel-2', 'toolbar', 'raised', 'sunken', 'overlay', 'line', 'line-strong', 'text', 'text-2', 'text-3', 'accent', 'live', 'critical', 'warn', 'info', 'ai', 'sev-0', 'sev-1', 'sev-2', 'sev-3', 'sev-4', ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `series-${i}`), ...[0, 1, 2, 3, 4, 5].map((i) => `heat-${i}`), 'map-water', 'map-land', 'map-border'];
const Colors = () => <Demo title="Farben"><div className="gx-swatches">{SWATCHES.map((s) => <span key={s}><i style={{ background: `var(--${s})` }} />{s}</span>)}</div></Demo>;

function Gallery() {
  const [theme, setTheme] = useState((params.get('theme') as ThemeName) || 'gotham');
  const [density, setDensity] = useState((params.get('density') as Density) || 'compact');
  const [font, setFont] = useState(Number(params.get('font')) || 13);
  const [scale, setScale] = useState(Number(params.get('scale')) || 1);
  const [anim, setAnim] = useState(params.get('motion') !== 'off');
  const lang = useSettings((s) => s.values['general.language']);
  applyAppearance({ theme, density, fontSize: font, scale, animations: anim });
  return (
    <div className="gx">
      <Toolbar label="Darstellung" className="gx-bar">
        <h1>DESIGNSYSTEM · TESTDATEN</h1>
        <Segmented label="Theme" value={theme} onChange={setTheme} options={THEMES.map((v) => ({ value: v, label: v }))} />
        <Segmented label="Dichte" value={density} onChange={setDensity} options={DENSITIES.map((v) => ({ value: v, label: v }))} />
        <Slider label="Schrift" min={12} max={16} value={font} onChange={setFont} format={(v) => `${v} px`} defaultValue={13} />
        <Slider label="Skalierung" min={0.8} max={2} step={0.1} value={scale} onChange={setScale} format={(v) => `${Math.round(v * 100)} %`} defaultValue={1} />
        <Switch label="Animationen" checked={anim} onChange={setAnim} />
        <Segmented label="Sprache" value={lang} onChange={(v) => useSettings.setState((s) => ({ values: { ...s.values, 'general.language': v } }))} options={[{ value: 'de', label: 'DE' }, { value: 'en', label: 'EN' }]} />
      </Toolbar>
      <main className="gx-main">
        <Buttons /><Chips /><TabsDemo /><Fields /><Overlays /><Windows /><Marks /><States /><SplitDemo /><ChartDemo /><ListDemo /><Colors /><TableDemo />
      </main>
      <UiHost />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Gallery />);
