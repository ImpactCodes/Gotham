# Hinweise zu Fremdcode

Diese Datei nennt Code anderer Projekte, der in Palantir GOTHAM übernommen oder umgeschrieben wurde, samt Lizenz.
Daten der Quellen (Verzeichnisse, Karten, Feeds) stehen nicht hier, sondern bei der jeweiligen Quelle (`src/sources/*.source.ts`, Quellenmanager).

## God's Eye View (Weltradio)

- Projekt: https://github.com/bilawalsidhu/gods-eye-view
- Lizenz: MIT, Copyright (c) 2026 Bilawal Sidhu
- Übernommen mit Zustimmung des Nutzers vom 19.12.2026, nur der Radio-Teil, gelesen über die öffentlichen Rohdateien des Repositorys (Stand 19.12.2026).
  Übernommen sind Regeln und Vorgehen, umgeschrieben in TypeScript und Rust. Kein Code wird unverändert ausgeführt.

| Datei in Palantir GOTHAM | Vorlage in God's Eye View | Was übernommen ist |
|---|---|---|
| `src/modules/radio/logic/stations.ts` | `src/sources/radioBrowser.js` (`normalizeRadioBrowserStation`, `cleanRadioText`, `normalizeRadioTag`) | Aufnahmeregeln eines Verzeichniseintrags: UUID-Muster, `lastcheckok`, kein HLS, Codecs MP3/AAC, gültiger Standort, Textbereinigung und Längen |
| `src/modules/radio/logic/stations.ts` | `src/layers/radio/policy.js` (`CATEGORY_MATCHERS`, `MUSIC_GENRES`, `RADIO_MARKER_CATEGORY_ORDER`), `src/layers/radio/categories.js` | Rubriken nach Schlagwörtern und ihre Reihenfolge (um deutsche Schlagwörter ergänzt) |
| `src/modules/radio/logic/stations.ts` (`mergeCatalog`), `src/modules/radio/logic/catalog.ts` (`SPECIAL_TAGS`, Obergrenze 750) | `server/providers/radio/catalog.js`, `server/providers/radio/constants.js` | Weltweite Auswahl aus einer breiten Abfrage nach Beliebtheit und Fachabfragen je Schlagwort, Plätze für Fachabfragen, Obergrenze 750 |
| `src/modules/radio/logic/stations.ts` (`rankByDistance`, `distanceKm`) | `src/layers/radio/queries.js` (`rankRadioStationsForViewport`) | Reihenfolge des Tuners nach Entfernung zur Kartenmitte |
| `src/sources/radio.source.ts`, `crates/gotham-core/src/radio.rs` (`mirrors_from_servers`, `FALLBACK_MIRRORS`) | `server/providers/radio/transport.js` (`radioMirrorOrigin`), `server/providers/radio/catalog.js` (`mirrors`) | Serverliste über `/json/servers`, nur Namen unter `api.radio-browser.info`, bekannte Server als Ersatz |
| `crates/gotham-core/src/radio.rs` (`radio_count_click`) | `server/providers/radio/catalog.js` (Route `/click`) | Ein Aufruf von `/json/url/<uuid>` je gestartetem Sender |

Nicht übernommen: die Wiedergabe (God's Eye View spielt die Senderadresse direkt im Browser; hier läuft der Ton über den Kern),
Oberfläche, Globus-Darstellung, Sprachsteuerung und alle anderen Teile des Projekts.

```
MIT License

Copyright (c) 2026 Bilawal Sidhu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
