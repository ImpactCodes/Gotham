# Designsystem `@/ui`

Einziger Einstieg: `import { Button, Panel } from '@/ui'`. Das lädt auch Schriften, Tokens und CSS.
Beispiele: `npx vite --port 1435`, dann `http://127.0.0.1:1435/src/ui/gallery/index.html?theme=graphite&density=normal`.

## Regeln

- Farben, Abstände und Höhen nur über `tokens.css`. Maße als `calc(N * var(--u))`, sonst greift die Skalierung nicht. `tokens.css` ist eingefroren, Wünsche melden.
- Farbige Schrift: `--accent-text`, `--warn-text`, `--critical-text`, `--info-text`, `--ai-text`. Die Grundfarben (`--critical` usw.) sind für Flächen und Symbole.
- Hilfsklassen: `ui-mono`, `ui-caps` (technische Beschriftung), `ui-dim`, `ui-faint`, `ui-truncate`, `ui-selectable`, `ui-sr`. Eigene Klassen mit Modulpräfix, nicht `ui-`.
- `<UiHost/>` genau einmal je Fenster (Kontextmenü, Meldungen, Rückfragen). `applyAppearance({ theme, density, fontSize, scale, animations })` setzt die Attribute an `<html>`.
- Fremde Texte immer als Kindelement übergeben, nie als HTML. Links nur über `openExternal(url)` als `onOpen`.
- „Keine Treffer“ = `EmptyState`, „Abruf fehlgeschlagen“ = `ErrorState`, „gesperrt“ = `BlockedState`, „Schlüssel fehlt“ = `SetupNotice`. Nicht vermischen.

## Bedienelemente

| Komponente | Wichtigste Props |
|---|---|
| `Button` | `variant` default/primary/danger/ghost/ai, `size`, `icon`, `loading`, `active`, `disabled` + `tooltip` (Grund), `shortcut` |
| `IconButton` | `icon`, `label` (Pflicht), `shortcut`, `variant` ghost/outline/solid, `active`, `danger` |
| `MenuButton` | `label`, `items: MenuItem[]`, `iconOnly` |
| `ToggleChip` | `label`, `pressed`, `onChange`, `status` ok/loading/error/blocked/zoom/empty, `statusText`, `visible`, `total`, `onInfo`, `favorite`, `onFavorite` |
| `Tabs` | `items`, `value`, `onChange`, `variant` workspace/line, `onClose`, `onAdd`, `onRename`, `onMove` |
| `Segmented` | `options`, `value`, `onChange`, `label`, `variant` joined/chips, `tone` accent/critical, `iconOnly` |
| `Toolbar`, `Divider`, `Spacer`, `Icon`, `Kbd` | `Kbd keys="Ctrl+K"` übersetzt selbst nach Strg |
| `Field` | `label`, `hint`, `error`, `required`, `inline`; Kind als Funktion: `{(p) => <TextInput {...p} … />}` |
| `TextInput`, `TextArea`, `NumberInput`, `SearchField` | `value`, `onChange(wert)`; Zahl: `min`, `max`, `step`, `unit` |
| `Select`, `MultiSelect`, `OptionList` | `options: Option[]`, `value`, `onChange`, `label`; Suche ab 12 Einträgen |
| `Checkbox`, `Switch`, `Slider` | `checked`/`value`, `onChange`, `label`, `hint`; Slider: `onCommit`, `defaultValue`, `format` |

## Flächen und Überlagerungen

| Komponente | Wichtigste Props |
|---|---|
| `Panel` | `title`, `count`, `live`, `meta`, `actions`, `toolbar`, `footer`, `padded`, `scroll`, `maximized`, `onMaximize`, `onDetach`, `onHide` |
| `Section` | `title`, `count`, `open`/`onToggle` oder `defaultOpen` |
| `Split` | `direction`, `items: {id, min, share, node}[]`, `sizes`, `onSizes`, `maximized` |
| `WindowLayer` + `FloatingWindow` | `rect`, `onRect`, `z`, `onFocus`, `onClose`, `tone` default/telemetry. Elternelement braucht `position: relative` |
| `MapPanel` | schwarze Fläche auf der Karte |
| `Dialog` | `title`, `onClose`, `size` sm/md/lg/xl, `description`, `footer`, `dismissable`; Startfokus mit `data-autofocus=""` |
| `confirmDialog()` | `await confirmDialog({ title, text, confirm, danger })` → boolean |
| `Popover`, `Tooltip` | `anchor`, `onClose`, `placement` / `content`, `shortcut` |
| `menuTrigger()` | `<div tabIndex={0} {...menuTrigger(() => items)}>` für Rechtsklick und Umschalt+F10 |
| Meldungen, Kontextmenü | `toast()`, `openMenu()` aus `@/core/store` |

## Daten

| Komponente | Wichtigste Props |
|---|---|
| `DataTable` | `data`, `columns: DataColumn[]`, `getId`, `label`, `selectable`, `onOpen`, `onActive`, `rowMenu`, `rowTone`, `rowUnconfirmed`, `layout`/`onLayout`, `loading`, `error`, `total`, `onEndReached`; `ref`: `rows()`, `selected()`, `scrollTo()`. `data` und `columns` stabil halten |
| `VirtualList` | `items`, `getId`, `renderItem`, `label`, `onOpen`, `onEndReached`; für unterschiedlich hohe Einträge |
| `Chart` | `option` (ECharts, mit `useMemo`), `label`, `height`, `loading`, `error`, `empty`, `footer`, `onReady`. Tooltips nie auf `renderMode: 'html'` stellen |
| `TelemetryGrid`, `KeyValue` | `items`; fehlende Werte als `null` übergeben, es erscheint „–“ |
| `SourceStamp` | `source`, `onOpen`, `eventTime`, `publishedAt`, `fetchedAt`, `stale`, `confidence`, `provenance`, `license`, `variant` inline/full |
| `ProvenanceMark`, `Assertion` | `kind` confirmed/unconfirmed/disputed/proposed/derived/rejected |
| `Confidence` | `value` 0 bis 1, `null` = ohne Angabe, `basis` |
| `SeverityMark`, `Badge`, `StatusDot`, `Meter` | `level` 0 bis 4 / `tone`, `solid` / `pulse` nur bei laufender Verbindung / `value`, `max` |
| `LoadingState`, `EmptyState`, `ErrorState`, `OfflineState`, `BlockedState`, `Skeleton` | `title`, `detail`, `onRetry`, `actions`, `compact` |
| `SetupNotice` | `title`, `provider`, `cost`, `steps`, `onSetup`, `onDocs` |

## Hilfen

`tokenColor('--accent', 0.5)` und `tokenRgba()` für ECharts, MapLibre, deck.gl; mit `useThemeVersion()` als Abhängigkeit neu lesen. `useTokenPx('--row-h')`, `useNow(ms)`, `useVisible()` (Player pausieren), `startDrag()`, `hasOpenLayer()` (Escape gehört dann Menü oder Dialog).
