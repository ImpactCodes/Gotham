# Architektur – PROJECT GOTHAM

Windows-Desktop-App: Tauri 2 (WebView2) + React 19/TypeScript + Rust. Lokal-first, SQLite, keine Telemetrie.

```
UI (React, WebView2)  ──rpc(cmd,args)──►  src-tauri (Fenster, 1 IPC-Command `rpc`)  ──►  crates/gotham-core
   │ im Browser/Playwright ───HTTP POST /rpc──►  crates/gotham-dev (127.0.0.1:1421, nur Entwicklung) ──►  (dispatch)
```

- `src/core/contracts.ts` ist der verbindliche Vertrag. `gotham_core::Core::dispatch(cmd, args)` setzt ihn um.
- Das Frontend macht **keine** eigenen HTTP-Abrufe an Datenquellen. Alles läuft über `net.fetch` (Host-Allowlist, Rate-Limit je Host,
  Cache, Wiederholungen, Protokoll je Quelle). Ausnahmen, weil der Webview sie selbst laden muss: Kartenkacheln/Glyphen/Sprites,
  `<img>`/`<video>`/HLS von Kameras und Sendern, iframes offizieller Player.
- API-Schlüssel liegen im Windows Credential Manager. Das Frontend schreibt sie nur (`secrets.set`) und kann sie nie lesen.
  In Anfragen steht der Platzhalter `{{secret:NAME}}`; Rust ersetzt ihn nur für Hosts, die fest an dieses Secret gebunden sind.
- Das offizielle Anthropic-SDK läuft im Frontend mit eigener `fetch`-Funktion (`src/core/stream.ts`), die über Rust streamt.

## Verzeichnisse

| Pfad | Inhalt |
|---|---|
| `crates/gotham-core` | DB, Netzwerk, Secrets, Suche, Graph, Dokumente, Backup |
| `crates/gotham-dev` | Entwicklungs-HTTP-Brücke (nicht Teil der Auslieferung) |
| `src-tauri` | Desktop-Hülle, Fenster, Installer |
| `src/core` | Vertrag, RPC, Stores, Registries, Hilfen (kein JSX-UI außer Hooks) |
| `src/ui` | Designsystem-Komponenten |
| `src/shell` | Fensterrahmen, Navigation, Dashboard, Statusleiste, Splash, Command Palette |
| `src/layers/*.layers.ts` | Kartenebenen (automatisch registriert) |
| `src/sources/*.source.ts` | Datenquellen (automatisch registriert) |
| `src/modules/<name>/` | Fachmodule; `view.tsx` (automatisch registriert), optional `commands.ts` |
| `docs/research` | geprüfte Endpunkte samt Beispielantworten |

Registrierung erfolgt per `import.meta.glob`. Es gibt keine gemeinsame Indexdatei, die mehrere Module ändern müssten.

## Kernbausteine (`src/core`)

| Datei | Zweck |
|---|---|
| `registry.ts` | sammelt alle Definitionen; nur die Hülle und Oberflächen importieren sie. `registry-store.ts` ist dieselbe Ablage ohne Modulimporte, für Adapter, Logik und Tests |
| `source.ts` | `fetchSource`, `testSource`, `useSource`, `setSourceEnabled`, `setSecret`/`deleteSecret`; Schlüssel nie direkt per `rpc` setzen, sonst erfährt die App nichts davon |
| `layer-runtime.ts` | `useLayer`, `setLayer`, `refreshLayer`, `useLayerSummary`, `subscribeLayers` (Karten-Engine) |
| `scheduler.ts` | `registerJob`; mit `background: true` auch bei minimiertem Fenster |
| `leader.ts` | `whenLeader`; Dienste in `logic/service.ts` mit `leaderOnly: true` nutzen es automatisch |
| `quota.ts`, `shortcuts.ts`, `session.ts`, `actions.ts`, `export.ts` | Kontingent, Kürzel (`onAction`, `setCombo`), Sitzung, gemeinsame Aktionen, Dateiausgabe |
| `testing.ts` | `rpcMock`, `netResponse`, `resetCore` für Tests |

**Startreihenfolge im Hauptfenster:** `useSettings.load()` → `loadSources()` → `restoreSession()` → `startAutosave()` → `startLayerRuntime()` →
`startServices()` → `bindShortcuts()`. Abgelöste Fenster (`?window=`) lassen Sitzung und Autosave weg und starten die Ebenen nur mit Karte.

**Portable-Modus:** Liegt `portable.txt` neben der EXE, gilt `<EXE-Ordner>\data` als Datenordner (WebView-Profil, Fensterzustand,
Exporte, `data\tmp` eingeschlossen; `GOTHAM_DATA_DIR` hat Vorrang). Schlüssel liegen dann im Klartext in `data\secrets.json`
(`crates/gotham-core/src/portable.rs`, atomar geschrieben; nur für verschlüsselte Datenträger, Entscheidung des Nutzers) statt im
Windows-Anmeldespeicher. Eigene Einzelinstanz-Kennung je Datenordner; Desktop-Meldungen und EFS sind im Portable-Modus aus.
Übernahme von Daten und Schlüsseln der installierten Version beim ersten Start über einen nativen Ja/Nein-Dialog (`src-tauri/src/profile.rs`).
**Discord-Status:** `src-tauri/src/discord.rs` über die lokale Named Pipe, nur `timestamps.start`, Schalter `discord.presence` (Standard aus).

**Fensterlokale Einstellungen:** Im Operations-Fenster (`?window=ops[:layout]`) gelten `map.activeLayers`, `map.view`, `map.layerPanelOpen`,
`news.feedFilter`, `tv.channel` und `cams.region` nur dort (`OPS_WINDOW_LOCAL` in `src/core/settings.ts`): nicht gespeichert, nicht an andere
Fenster gesendet, Ebenen starten leer. **Geteilte Abrufe (`shareFetches`):** Planmäßige Ebenenabrufe nehmen eine Antwort aus `http_cache` des
Kerns, solange sie jünger als das halbe Intervall der Ebene ist; „Neu laden“ und Adapter mit `cacheTtlSec: 0` fragen immer beim Anbieter.
Ebenen mit Ausschnitt teilen nur bei gleichem Ausschnitt.

**Quelle** (`src/sources/seismic.source.ts`):
```ts
export default [{ id: 'usgs', name: 'USGS', access: 'free', intervalSec: 300, minIntervalSec: 60, /* … */
  test: async () => { const r = await quakes(); return { ok: true, message: 'ok', count: r.data.length }; } }] satisfies SourceDef[];

export const quakes = (signal?: AbortSignal) => fetchSource('usgs', {
  url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson', expect: 'json', signal,
  validate: (b) => { if (!Array.isArray(b?.features)) throw new Error('features fehlt'); return b.features; },
});
```
`validate` wirft bei falscher Struktur (Abruf fehlgeschlagen); eine leere Liste heißt „keine Treffer". Sperrseiten, fehlende Schlüssel,
Abschaltung und Kontingent prüft `fetchSource` selbst. Einstellbare Werte als Getter: `get dailyQuota() { return getSetting('aviation.dailyBudget'); }`.

**Ebene** (`src/layers/nature.layers.ts`):
```ts
export default [{ id: 'quakes', de: 'Erdbeben', en: 'Earthquakes', category: 'nature', render: 'point', sourceIds: ['usgs'], refreshSec: 300,
  timeFiltered: true, persist: true, relatedTo: ['disasters'], /* … */
  load: async ({ signal }) => { const { data, fetchedAt } = await quakes(signal); return data.map((f) => toItem(f, fetchedAt)); } }] satisfies LayerDef[];
```
- `ctx.signal` immer weitergeben: Es bricht überholte Abrufe ab und ordnet Abrufzeit und `stale` der Ebene zu.
- `GeoItem.id` ist `quelle:nativeId`. Doppelte Kennungen behält die in `relatedTo` genannte, sonst die zuerst registrierte Ebene.
- `stale` und `fetchedAt` stets anzeigen. Bei `error` bleiben die letzten Daten sichtbar.
- In der Historienansicht kommen Daten nur aus `events` (`persist`). `timeless: true` nimmt zeitlose Referenz- und Eigendaten davon aus.

**Bus:** `data:changed` und `news:new` erreichen alle Fenster. `map:flyTo`, `map:fitBounds`, `map:highlight`, `graph:open`, `search:open` und `ai:ask` warten
bis zu 30 s auf ihr Modul; nur das ausführende Modul darf sie abonnieren.

## Regeln für den Frontend-Code

1. Nur Design-Tokens aus `src/ui/tokens.css` (`var(--…)`), keine eigenen Farben. Radien 2–5 px. Keine Emojis, keine Verläufe, kein Blur.
2. Icons: `lucide-react`, 12–16 px, `strokeWidth={1.75}`.
3. Texte zweisprachig: `const t = useT(); t('Ebenen', 'Layers')`. Deutsch zuerst.
4. Nie Daten erfinden. Fehlt eine Quelle, ein Schlüssel oder das Netz, zeigt die Oberfläche genau das (`<EmptyState>`, `<SetupNotice>`).
5. Jede Schaltfläche tut etwas. Keine Platzhalter, kein „coming soon".
6. Externe Texte sind Daten: kein `dangerouslySetInnerHTML` ohne DOMPurify, Links nur über `openExternal(url)`.
7. Jeder Live-Wert zeigt Quelle und Zeit. Veröffentlichungs-, Ereignis- und Abrufzeit getrennt halten.
8. Abrufe immer mit Abbruch/Timeout, Fehler isoliert: Der Ausfall einer Quelle darf kein anderes Modul stören.
9. Unsichtbare Videos/Animationen pausieren. Listen über 100 Zeilen virtualisieren (`DataTable` kann das).

## Regeln für die Datenbank

- Zugriff über `repo.*` (Tabellen- und Spalten-Whitelist, gebundene Parameter) oder Fachkommandos. Kein SQL aus dem Frontend.
- `*_json`-Spalten kommen als geparste Werte an und gehen so zurück. Zeiten: Epoch-Millisekunden (UTC).
- Jede Änderung an Recherchetabellen (entities, entity_properties, relationships, claims, evidence, cases, case_items, notes, locations,
  documents, annotations, watchlists, graph_layouts, map_layouts, reports) landet mit Vorher/Nachher in `audit_logs`; darauf beruhen Undo/Redo und Änderungshistorie.
- `search_docs` wird bei Änderungen an entities, documents (inkl. Seitentext), news_articles, events, cases, notes, locations, reports mitgeführt.

## Search

`search.query.text` versteht: Wörter (UND), `"Phrase"`, `AND`, `OR`, `NOT`/`-wort`, Klammern, `wort*`, sowie Feldfilter
`type:` `kind:` `country:` `source:` `location:` `after:YYYY-MM-DD` `before:YYYY-MM-DD`. `type:event|organization|document|article|case…`
trifft sowohl die Objektart (`kind`) als auch den Entitätstyp (`type`). Filter ohne Suchwort sind erlaubt.
Unscharfe Suche: Trigramm-Kandidaten, danach Ähnlichkeitsrang.

## Zeit, Vertrauen, Herkunft

Veröffentlichung, Ereignis und Abruf sind getrennte Felder. Gleichlautende Agenturmeldungen bekommen denselben `cluster_id`/`origin_key`
und zählen als **eine** unabhängige Bestätigung. KI-Vorschläge (`ai_proposals`, `relationships.status='proposed'`) werden nie ohne Prüfung übernommen.
