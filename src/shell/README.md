# Hülle `src/shell`

Rahmen des Hauptfensters und der abgelösten Fenster. Fachmodule hängen sich nur über die Registry ein
(`src/modules/<m>/{view,panels,windows}.tsx`, `commands.ts`); in `src/shell` muss dafür nichts geändert werden.
Fehlt ein Modul, lässt die Hülle den Bereich weg.

Prüfseite mit Prüfmodulen (nur dort registriert): `http://127.0.0.1:1420/src/shell/dev/index.html`
(`?set=nav` nur Ansichten, `?set=none` wie die echte App).

## Aufbau und feste Maße

| Bereich | Höhe | Datei |
|---|---|---|
| Hauptnavigation | 44 px (`--nav-h`) | `Nav.tsx` |
| Workspace-Tabs | 32 px (`--tabs-h`) | `TabsBar.tsx` |
| Arbeitsfläche | Rest | `Workspace.tsx`, `Area.tsx`, `Windows.tsx` |
| Deutschland-/Welt-Ticker | je 28 px (`--ticker-h`) | `Tickers.tsx` |
| Statusleiste | 24 px (`--status-h`) | `StatusBar.tsx` |

Arbeitsfläche bei 1366 × 768: 1366 × 612 px, bei 1920 × 1080: 1920 × 924 px (beide Ticker an). Im Dashboard bleiben
für die Karte rund 823 × 570 bzw. 1161 × 882 px, für jedes der drei Panels rechts rund 526 × 156–180 bzw. 742 × 256–292 px
(ohne Kopfzeile). Alle Maße skalieren mit `--u`.

Start: `boot.ts` (Reihenfolge aus `docs/ARCHITECTURE.md`, Splash zeigt genau diese Schritte). Zustand: `useBoot`.

## Ansicht einhängen (`view.tsx`)

```tsx
export default [{
  id: 'map', de: 'Weltkarte', en: 'World Map', icon: MapIcon, order: 20, group: 'monitor',
  layout: 'map', Main: lazy(() => import('./MapView')), shortcut: 'view.map',
}] satisfies ViewDef[];
```

- **`layout: 'full'`**: `Main` füllt die Arbeitsfläche (`position: relative`, 100 % × 100 %, eigener Scrollbereich).
- **`layout: 'map'`**: links die Karte, rechts `Side` (ohne Rahmen; das Modul setzt eigene `Panel`). `MapOverlay` liegt über der Karte
  (Container ohne Mausereignisse, direkte Kinder mit; absolut positionieren).
- **Die Karte selbst ist `Main` der Ansicht `map`.** Die Hülle verwendet diese eine Komponente für alle Ansichten mit
  `layout: 'map'` (auch für das Dashboard `global`) und baut sie beim Wechsel zwischen ihnen nicht neu auf. Sie bekommt keine Props,
  muss ihre Fläche füllen (`position: absolute; inset: 0`) und `useMap.setMap({ ready, center, zoom, cursor, bbox })` pflegen:
  Die Statusleiste zeigt daraus die Koordinaten.
- Die Hülle rahmt die Karte mit einer Kopfzeile (Titel = Name der aktiven Ansicht, Abdocken, Maximieren, Ausblenden).
  Eigene Bedienelemente dorthin: `<HeaderSlot>` (siehe unten).
- `global` registriert die Hülle selbst. `nav: 'more'` stellt die Ansicht ins Menü „Mehr“ (economy, watchlists, hotspots).
  `address` (Adresse und Umgebung) steht seit U18 in der Leiste direkt nach GLOBAL SEARCH (Wunsch des Nutzers).
- Die 19 Bereiche aus 05.2 stehen in fester Reihenfolge und mit festem Namen in der Leiste (`nav-model.ts`); `de`/`en` der
  Ansicht erscheinen in Tabs, Tooltips und Palette. `order` zählt nur für Kennungen außerhalb dieser Liste.
- `onEnter` läuft bei jedem Aktivieren. Komponenten per `React.lazy`; Ladezustand und Fehlergrenze stellt die Hülle.

## Panel einhängen (`panels.tsx`)

```tsx
export default [{ id: 'live-tv', de: 'Live-TV', en: 'Live TV', icon: Tv, Component: lazy(() => import('./TvPanel')), minHeight: 160 }] satisfies PanelDef[];
```

- Dashboard-Spalte rechts: `live-tv`, `webcams`, `news-feed` in dieser Reihenfolge; jedes weitere registrierte Panel lässt sich über
  „Bereiche“ dazuholen. `ticker-de`, `ticker-world` erscheinen unten, `ai` als Seitenbereich (Strg+Umschalt+A).
- Die Hülle zeichnet Rahmen und Kopfzeile (Titel, Symbol, Abdocken, Maximieren, Ausblenden, Kontextmenü, Ziehen zum Umsetzen).
  `Component` füllt den Körper: `position: relative; overflow: hidden`, also selbst `height: 100%` setzen und selbst scrollen.
- Kopfzeile aus dem Panel heraus füllen:
  ```tsx
  import { HeaderSlot, usePanelFrame, useArea } from '@/shell/slots';
  usePanelFrame({ count: channels.length, live: playing });      // Zähler und Live-Punkt neben dem Titel
  <HeaderSlot>…Schaltflächen links von Abdocken…</HeaderSlot>
  <HeaderSlot place="meta">…kurzer Text neben dem Titel…</HeaderSlot>
  const area = useArea();                                         // { areaId, detached, maximized } oder null
  ```
  Alternativ `PanelDef.headerExtra` (Komponente ohne Zugriff auf den Zustand des Panels).
- `Component` bekommt `detached: true`, wenn es in einem eigenen Fenster läuft.
- **Ausgeblendete Panels sind ausgehängt. Panels neben einem maximierten Bereich bleiben eingehängt, sind aber unsichtbar**
  (`display: none`): Player und Animationen deshalb über `useVisible()` aus `@/ui` pausieren.
- **Ticker:** Die Hülle stellt die 28 px hohe Zeile samt Beschriftung (Symbol und Name aus der Registrierung, 138 px breit).
  `Component` füllt den Rest (`height: 100%`). `usePanelFrame({ live })` setzt den Live-Punkt, `<HeaderSlot place="meta">` schreibt
  hinter den Namen. Ein/Aus folgt `news.tickerEnabledDe` und `news.tickerEnabledWorld`.
- `bus.emit('panel:focus', { panelId })` blendet ein Panel ein und hebt es kurz hervor.

## Fenster, Befehle, Kürzel

- **Fenster** (`windows.tsx`, `WindowDef`): öffnen mit `openWindow(kind, props, { id })`. Größe in px bei Skalierung 1, `height`
  weglassen = Höhe folgt dem Inhalt. Position, Größe und `props` stehen in der Sitzung: `props` müssen als JSON speicherbar sein.
  Escape schließt das oberste Fenster.
- **Befehle** (`commands.ts`, `CommandDef`): erscheinen in der Palette unter `group`, sonst unter „Befehle“. `shortcut: 'case.new'`
  bindet den Befehl an diese Aktion und zeigt ihr Kürzel.
- **Kürzel:** `onAction('search.open', fn)` übernimmt eine Aktion, solange das Modul sichtbar ist (im `useEffect` an- und abmelden).
  Öffnet der Standard eine Ansicht, die in diesem Build fehlt, tut das Kürzel nichts.
- **Export (Strg+E):** `registerExporter(viewId, { formats, run })`.
- **Kontextmenüs:** `openMenu(e, items)` oder `menuTrigger()`; Rechtsklick ohne eigenes Menü zeigt nichts (kein Browsermenü).

## Abgelöste Fenster

`detach('panel:live-tv' | 'view:map' | 'ops:germany', titel)` aus `@/core/store` öffnet `?window=<ziel>`: `panel:` zeigt das Panel
im Rahmen, `view:` die Ansicht ohne Navigation, jede andere Art die Ansicht mit dieser Kennung (`ops:germany` → Ansicht `ops`, die
`?window=` selbst auswertet). Dort laufen weder Sitzung noch Autosave, die Ebenenlaufzeit nur bei Ansichten. Solange das Fenster
offen ist, fehlt der Bereich im Hauptfenster (`useDetached`, Abgleich über BroadcastChannel `gotham-shell`).

## Sitzung

Tabs, ausgeblendete Bereiche, Splittergrößen (`useUi.panels`), Fenster und der KI-Seitenbereich speichert `core/session.ts` je
Workspace. Reihenfolge der Panels und die Seite der Karte stehen je Workspace in den Einstellungen (`shell.arrange.<id>`, siehe
`layout.ts`). Eigene Splitter in Modulen: Schlüssel in `useUi.panels.sizes` mit Modulpräfix wählen (`tv/…`); die Hülle nutzt
`dash/`, `dash.col/`, `view.<id>/` und `shell/`.
