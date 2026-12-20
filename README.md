<div align="center">

<img src="docs/readme/logo.png" width="104" height="104" alt="Logo von Palantir GOTHAM: weißer Ring über einem Winkel auf Schwarz">

# Palantir GOTHAM

**Lokale Desktop-Plattform für Lagebild, Recherche und Analyse mit offenen Daten – für Windows 11.**

Weltkarte mit über 100 Ebenen · Live-TV, Weltradio und Webcams · Flug- und Schiffsverkehr · Konflikte und Proteste ·
Fälle, Dokumente und Beziehungsgraph · GOTHAM AI mit belegten Antworten · lokal, ohne Telemetrie

[![Windows 11](https://img.shields.io/badge/Windows%2011-x64-0078D4?style=flat-square)](#systemvoraussetzungen)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white)](https://tauri.app/)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Rust](https://img.shields.io/badge/Rust-stable%20%28MSVC%29-B7410E?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![SQLite](https://img.shields.io/badge/SQLite-FTS5%20%C2%B7%20R--Tree-003B57?style=flat-square&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
<br>
[![Version](https://img.shields.io/badge/Version-1.0.0-2ea44f?style=flat-square)](#installation)
[![GOTHAM AI](https://img.shields.io/badge/GOTHAM%20AI-Claude%20API-D97757?style=flat-square&logo=anthropic&logoColor=white)](docs/CLAUDE-API.md)
[![Sprache](https://img.shields.io/badge/Oberfl%C3%A4che-Deutsch%20%7C%20English-555555?style=flat-square)](#arbeitsumgebung)
[![Telemetrie](https://img.shields.io/badge/Telemetrie-keine-2ea44f?style=flat-square)](#datenschutz-und-opsec)
[![Lizenz](https://img.shields.io/badge/Lizenz-privat%20%28UNLICENSED%29-lightgrey?style=flat-square)](#lizenzen-und-hinweise)

[Funktionen](#funktionen) · [Funktionsweise](#funktionsweise) · [Installation](#installation) · [Entwicklung](#entwicklung) ·
[Datenquellen](#datenquellen) · [Datenschutz](#datenschutz-und-opsec) · [English summary](#english-summary)

</div>

> [!IMPORTANT]
> **Unabhängiges, privates Projekt.** Palantir GOTHAM ist nicht mit Palantir Technologies Inc. verbunden, wird von ihr weder
> unterstützt noch geprüft und ist kein Produkt dieses Unternehmens. „Palantir“ und „Gotham“ sind hier nur der Name eines
> privaten Projekts; Marken gehören ihren Inhabern.

<p align="center">
  <img src="docs/readme/01-globale-lage.png" alt="Dashboard Globale Lage mit Weltkarte, Ebenenmenü, Live-TV, Live-Webcams, Intelligence Feed und zwei Nachrichten-Tickern" width="100%">
  <br>
  <sub>Dashboard „Globale Lage“: Karte mit Deutschland in der Mitte, Ebenenmenü, Live-TV, Live-Webcams, Intelligence Feed,
  Deutschland- und Welt-Ticker, Statusleiste. Aufnahme aus einem Abnahmelauf (im TV-Bereich läuft ein Testvideo).</sub>
</p>

## Inhalt

- [Was ist Palantir GOTHAM?](#was-ist-palantir-gotham)
- [Vorschau](#vorschau)
- [Funktionen](#funktionen)
- [Funktionsweise](#funktionsweise)
- [Installation](#installation)
- [Erster Start](#erster-start)
- [Schlüssel eintragen](#schluessel-eintragen)
- [Entwicklung](#entwicklung)
- [Tests](#tests)
- [Projektaufbau](#projektaufbau)
- [Datenquellen](#datenquellen)
- [Datenschutz und OPSEC](#datenschutz-und-opsec)
- [Dokumentation](#dokumentation)
- [Lizenzen und Hinweise](#lizenzen-und-hinweise)
- [English summary](#english-summary)

<a id="was-ist-palantir-gotham"></a>

## 🧭 Was ist Palantir GOTHAM?

Palantir GOTHAM ist eine Windows-Anwendung, die öffentlich zugängliche Daten an einem Ort zusammenführt: Nachrichten,
Warnungen, Ereignisse, Flug- und Schiffsverkehr, Webcams, Fernsehen und Radio, dazu eigene Dokumente, Objekte und Rechercheakten.
Alles erscheint auf einer Weltkarte, in Listen, in einem Beziehungsgraphen und auf einer Zeitleiste. GOTHAM AI wertet auf Wunsch
Dokumente und Akten über die Claude-API aus, jede Aussage mit Fundstelle.

Die Anwendung arbeitet **lokal zuerst**: Datenbank, Dokumente, Fälle und Grundkarte liegen auf dem eigenen Rechner und gehen auch
ohne Netz. Jede Live-Angabe nennt Quelle und Zeit; fällt eine Quelle aus, zeigt die App das an, statt Daten zu erfinden.

| | |
|---|---|
| **Plattform** | Windows 11 (x64), Tauri 2 mit WebView2; Installer oder Portable-Version |
| **Oberfläche** | React 19, TypeScript, MapLibre GL, deck.gl, Sigma.js, Apache ECharts; Deutsch und Englisch, dunkles Design |
| **Kern** | Rust: SQLite mit Volltextsuche (FTS5, Trigramme) und R-Tree, ein Netzweg mit Host-Freigabeliste, Schlüsselablage, Audit-Log mit Undo/Redo |
| **Daten** | über 200 Quellen im Register (rund 150 ohne Konto nutzbar), über 100 Kartenebenen, 18 TV-Sender, Tausende Webcams |
| **KI** | GOTHAM AI über die Claude-API mit eigenem Schlüssel, Tages- und Monatsbudget, Umfangsdialog vor dem Senden |
| **Datenschutz** | keine Telemetrie, Schlüssel für die Oberfläche unlesbar, Objekterkennung nur lokal |

<a id="vorschau"></a>

## 📸 Vorschau

Alle Bilder stammen aus Prüf- und Abnahmeläufen des Projekts. Recherchedaten sind Testdaten und als „TEST“ beschriftet; Karten,
Meldungen, Flugzeuge und Kameras zeigen öffentliche Live-Daten zum Zeitpunkt der Aufnahme.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/02-weltkarte-ebenen.png" alt="Weltkarte Mitteleuropa mit 14 aktiven Ebenen, Gruppen mit Anzahl, Legende und Ebenenmenü">
      <br><sub><b>Weltkarte</b> – Ebenenmenü mit Zählern (sichtbar/geladen), Zeitraum, Legende, Werkzeuge; Proteste, Nachrichten, Pegel, Polizeimeldungen.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/05-flugradar.png" alt="Flugradar mit Inspector eines Militärflugzeugs, Militärflugplätzen, Flugliste und Tagesbudget">
      <br><sub><b>Flugradar</b> – Inspector mit Telemetrie, eigene Ebenen für Militärluftfahrt, Drohnen und Militärflugplätze, Aktualisierungsmodi mit Tagesbudget.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/03-kamerawand.png" alt="Kameraliste Deutschland und Kamerawand mit vier Livebildern">
      <br><sub><b>Live-Kameras</b> – Kameraliste mit Status und Kamerawand (hier 4 von bis zu 16 Bildern), Quelle und Lizenz an jedem Bild.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/04-objekterkennung.png" alt="Kamerafenster einer Londoner Verkehrskamera mit erkannten Fahrzeugen und Einstellungen der Objekterkennung">
      <br><sub><b>Objekterkennung</b> – YOLOX-S lokal auf einer offenen Verkehrskamera (TfL): Rahmen je Objekt, Zähler je Klasse, Schwelle und Takt einstellbar.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/06-graph.png" alt="Beziehungsgraph mit Clustern, Filtern nach Objekt- und Beziehungstyp und Überblick">
      <br><sub><b>Graph</b> – Objekte und Beziehungen mit Clustern (Louvain), Search Around, Filtern und gestrichelt markierten Vorschlägen (Testdaten).</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/07-gotham-ai.png" alt="GOTHAM AI: Prüfliste mit drei Widersprüchen zwischen zwei Testdokumenten, jeweils mit Fundstelle">
      <br><sub><b>GOTHAM AI</b> – Widerspruchsprüfung zweier Dokumente: jede Aussage mit wörtlichem Zitat und Fundstelle, Übernahme nur nach Prüfung (Testdaten).</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <img src="docs/readme/08-operations-mode.png" alt="Operations Mode im Layout Global mit Weltkarte, Intelligence Feed und Konfliktmonitor">
      <br><sub><b>Operations Mode</b> – Layout „Global“ für einen zweiten Monitor: Weltkarte mit Konfliktregionen, Intelligence Feed und Konfliktmonitor (Forschungsdaten von UCDP getrennt von Medienmeldungen).</sub>
    </td>
  </tr>
</table>

<a id="funktionen"></a>

## 🧩 Funktionen

Die Hauptleiste hat 21 Bereiche, dazu Wirtschaft, Watchlists und Hotspots im Menü „Mehr“. Jeder Bereich lässt sich als Reiter,
als eigenes Fenster oder im Operations Mode öffnen.

### Lagebild und Weltkarte

- **Globale Lage:** Dashboard mit Karte, Live-TV, Live-Webcams, Intelligence Feed sowie Deutschland- und Welt-Ticker. Die Kopfzeile
  zeigt Netz, KI-Status, API-Kosten des Tages, Datum, UTC und MEZ, die Statusleiste Quellen, Ebenen, Objekte und den Kern. Jeder
  Bereich lässt sich in der Größe ändern, ausblenden, maximieren und als eigenes Fenster ablösen.
- **Weltkarte** (MapLibre GL, deck.gl): lokale Grundkarte „Tactical Dark“ ohne Netz, dazu Dark Streets, Standard, Satellit
  (Sentinel-2-Jahresmosaik), Gelände und Topografie; 2D und 3D-Globus.
- **Über 100 Ebenen** in acht Gruppen (Geopolitik, Sicherheitslage, Luftfahrt, Schifffahrt, Natur und Umwelt, Wirtschaft und
  Infrastruktur, Deutschland, eigene Daten). Ebenenmenü mit Suche, Favoriten, Infotext je Ebene und Zählern „sichtbar/geladen“;
  jede Ebene zeigt Quelle, Abrufzeit und ob ihre Daten veraltet sind.
- **Werkzeuge:** Zeitraum und Zeitleiste (auch historische Ansicht), Messen, Zeichnen, Radius, Orts- und Koordinatensuche,
  gespeicherte Ausschnitte, eigene Markierungen, Regionen und Notizen, Kontextmenü, Objektfenster, Export als PNG und GeoJSON,
  Import von GeoJSON.
- **Natur und Wetter:** Erdbeben (USGS), Vulkane, Tsunamiwarnungen, Katastrophenmeldungen (GDACS, NASA EONET), Brände (NASA
  FIRMS), Wirbelstürme, Niederschlagsradar, Wetter (Open-Meteo).

### Deutschland

- Eigene Ansicht mit Regionen (Deutschland, Norden, Bundesland, Städte) und den Reitern Lage, Verkehr, Nachrichten, Proteste,
  Hotspots und Medien.
- **Amtliche Warnungen und Messwerte:** DWD-Wetterwarnungen, NINA-Bevölkerungswarnungen, Hochwasser, Pegel (PEGELONLINE),
  Radioaktivität (BfS-ODL-Messnetz), Luftqualität (UBA), Niederschlagsradar.
- **Verkehr:** Autobahn-Meldungen und Baustellen (Autobahn GmbH), Bahnmeldungen aus Nachrichten, Polizei- und Feuerwehrmeldungen
  (Presseportal).
- Amtliche Warnungen und Medienmeldungen stehen getrennt.

### Nachrichten

- **Newsroom** mit Lage, Archiv und Zustand aller Feeds; über 40 deutsche und internationale Redaktionen, Behörden und
  Institutionen, eigene Feeds möglich.
- **Intelligence Feed** (virtualisiert, Filter, Sprung zur Karte, in die Akte, an GOTHAM AI) und **zwei Laufbänder** für
  Deutschland und die Welt (Pause beim Überfahren, Klick öffnet das Original).
- Gleichlautende Agenturmeldungen zählen als **eine** Herkunft („X Redaktionen berichten“). Feeds erscheinen nur mit Überschrift,
  Anriss und Link zum Original.

### Live-TV und Weltradio

- **Live-TV** mit 18 Sendern (u. a. Das Erste, ZDF, tagesschau24, phoenix, DW, Euronews, BBC News, France 24, Al Jazeera, NHK
  World). Nur offizielle Streams der Sender und offizielle Player, sonst ein Link zum Sender. Start stumm, sichtbare
  Wiederverbindung, YouTube-Player erst nach Zustimmung.
- **Weltradio:** Senderverzeichnis von Radio Browser mit Standorten auf der Karte, Rubriken und Tuner nach Entfernung zur
  Kartenmitte; der Ton läuft über den Kern.

### Webcams und Objekterkennung

- **Live-Kameras** als Karte, Liste und Kachelraster: geprüfte Liste mit Schwerpunkt Deutschland, Österreich und Schweiz
  (YouTube-Livestreams der Betreiber, livespotting mit über 120 Live-Kameras in HD bis 4K, SkylineWebcams, BlickFix, DWD-Wetterkameras,
  foto-webcam.eu, weitere Betreiberkameras), offene Verkehrskameras (u. a. London,
  Finnland, Norwegen, Island, Spanien, Katalonien, Luxemburg, Brenner, Kanada, USA) und mit eigenem Windy-Schlüssel rund 12.000
  Webcams in Deutschland und den Nachbarländern.
- **Kamerafenster** mit Ort, Betreiber, Orts- und UTC-Zeit, Aufnahmezeit, Auflösung, Lizenz und Link zur Kameraseite;
  Favoriten, eigene Kameras, Regionen- und Stadtfilter.
- **Kamerawand** mit 1 bis 16 Bildern und gespeicherten Ansichten.
- **Lokale Objekterkennung** (YOLOX-S) für zehn Klassen: Person, PKW, LKW, Bus, Motorrad, Fahrrad, Zug, Schiff, Flugzeug, Tier.
  Rahmen, Zähler je Klasse, Konfidenzschwelle, Takt und Auflösung einstellbar; Rechenweg WebGPU, sonst CPU (WebAssembly).
  Im Desktop-Programm auch live auf eingebetteten Playern, über die Erfassung des eigenen Programmfensters.
  Bewegungsspuren der erkannten Objekte (nur Anzeige), Grundlage (Lizenz oder eigene Erlaubnis) und Bildherkunft in der Leiste unter dem Bild.
- **YouTube-Kameras im GOTHAM-Look**: eigene Leiste (Ton, Pause, Neu laden, Vollbild) statt der YouTube-Bedienelemente; Zustimmung je Anbieter.
- Erkannt wird nur, wo die Lizenz der Quelle das erlaubt oder eine eigene Erlaubnis hinterlegt ist (Einstellung, jederzeit
  widerrufbar). **Keine Gesichts- und keine Kennzeichenerkennung**, keine Verfolgung über Kameras hinweg; nichts verlässt den Rechner.

### Flug- und Schiffsverkehr

- **Flugradar** (adsb.lol): Flugzeuge im Ausschnitt mit Typ, Kennzeichen, Höhe, Geschwindigkeit, Kurs, Steigrate und Squawk;
  Inspector mit Telemetrie, Route laut adsbdb, Rohdaten, „Folgen“, Akte und KI.
- **Eigene Ebenen** für Militärluftfahrt (eigenes Symbol, eigene Liste), Drohnen (UAV) und Militärflugplätze; dazu Flughäfen mit
  METAR/TAF, EASA-Konfliktzonen-Bulletins und FAA-Flughafenstatus. Nur öffentlich gesendete ADS-B-Daten.
- **Aktualisierungsmodi** ECO, BALANCED, LIVE, HIGH FREQ und CUSTOM mit Tagesbudget und Anzeige, wie lange es noch reicht;
  Statistik nach Flugzeugart.
- **Schiffsradar:** native Schiffssymbole mit Inspector und Verlauf für finnische Gewässer (Digitraffic, offenes AIS), die
  VesselFinder-Karte für andere Reviere, Häfen, Seewetter, Seezeichen (OpenSeaMap) und EMODnet-Ebenen (Verkehrsdichte,
  Hafenstatistik, Offshore-Windparks, Öl- und Gasanlagen, Wracks).

### Konflikte, Proteste und Sicherheitslage

- **Konfliktmonitor** mit Konfliktakten: Forschungsdaten (UCDP, Wikidata) getrennt von Medienmeldungen (GDELT), jeweils mit Stand.
  Medienhinweise gelten als unbestätigt.
- **Proteste und Streiks:** amtliche Versammlungsanzeigen (Berlin) und Medienmeldungen, gruppiert, mit Status (angemeldet,
  angekündigt, unbestätigter Medienhinweis, bestätigtes Ereignis, abgesagt, beendet) und Quelle je Eintrag.
- **Hotspots** mit getrennten Werten für Medienaufmerksamkeit und Gefahrenlage, als Liste und Heatmap.
- Reisewarnungen, Sanktionslisten (EU, UN, OFAC, OpenSanctions), Fluchtbewegungen (UNHCR), humanitäre Lage (HDX).

### Wirtschaft und Infrastruktur

- Wechselkurse (EZB), Rohstoffe (Weltbank), Strom und Erzeugung (SMARD, Energy-Charts), Kraftwerke, Statistik (Eurostat, Weltbank,
  IWF), Handel (UN Comtrade), Internet-Störungen (IODA), Bahnstrecken (OpenRailwayMap).
- Jede Reihe mit Verzögerung und tatsächlichem Stand; Lücken werden nicht aufgefüllt. Was es nicht frei gibt (z. B. DAX), steht
  als „nicht verfügbar“ mit Begründung da.

### Suche und Object Explorer

- **Globale Suche** über Objekte, Dokumente, Meldungen, Ereignisse, Fälle, Notizen, Orte und Berichte: Phrasen, `AND`/`OR`/`NOT`,
  Klammern, `wort*`, Feldfilter (`type:`, `country:`, `source:`, `location:`, `after:`, `before:`) und unscharfe Suche.
- **Object Explorer:** Tabelle, Objektakte mit Eigenschaften und Verlauf, Vergleich, Dublettenerkennung mit Begründung,
  Verschmelzen und Trennen, Import aus Wikidata und dem LEI-Register (GLEIF) mit Herkunft.

### Graph und Zeitleiste

- **Beziehungsgraph** (Sigma.js, Graphology): Layouts Kräfte, hierarchisch, radial und Raster; Cluster (Louvain); kürzeste
  Verbindung; Search Around; Filter nach Typ, Status und Gültigkeitszeitraum; gespeicherte Ansichten; Export als PNG, SVG und GraphML.
- Vorgeschlagene, ungeprüfte Beziehungen erscheinen gestrichelt; ein Klick auf eine Kante öffnet ihre Fundstelle im Dokument.
- **Zeitleiste** mit Live- und historischer Ansicht; die Karte springt auf den gewählten Zeitpunkt.

### Fälle und Dokumente

- **Fallakten** mit Fallnummer (`GTH-JJJJ-NNNN`), Status, Priorität und den Reitern Übersicht, Objekte, Material, Ansichten,
  Notizen, Hypothesen, Aussagen, Quellen, KI/Berichte und Protokoll; Archivieren, Duplizieren, Exportieren und Wiederherstellen.
- **Dokumente:** Import von PDF, DOCX, XLSX, CSV, JSON, GeoJSON, Text und Bildern mit lokaler Texterkennung (Tesseract, Deutsch und
  Englisch); Volltextsuche, Markierungen, Versionen mit Vergleich, Dokumentvergleich, Prüfsumme je Datei.
- **Adresse in die Akte:** gespeicherte Adressen und Orte der Umgebungssuche lassen sich mit Objekten, Beziehungen und Fundstellen
  in einen bestehenden oder neuen Fall übernehmen, als ein rückgängig machbarer Schritt.

### Adresse und Umgebung

- Adresssuche (Nominatim, Photon, mit eigenem Schlüssel Geoapify) mit Namensvettern als Auswahlliste.
- **Umgebungssuche** im Radius von 100 m bis 10 km nach Kategorien (Einrichtungen, Gewerbe); nur öffentliche Einrichtungen, keine
  Wohnhäuser und keine als privat markierten Objekte.
- Verzeichnisse (Telefonbuch, Branchen, Register) nur als Link zur Suche beim Anbieter; GOTHAM ruft sie nicht ab.

### GOTHAM AI

- Fragen mit Kontext aus Fällen, Dokumenten, Objekten, Meldungen und Kartenobjekten; drei Modi (FAST, STANDARD, DEEP ANALYSIS)
  mit je eigenem Modell aus der Modellliste des Kontos.
- **Belegte Antworten:** Zitate werden gegen den gespeicherten Text geprüft und auf Dokument, Version, Seite und Zeichenbereich
  zurückgeführt; Unbelegtes ist als „unbelegt“ markiert.
- Zusammenfassen, Übersetzen, Extraktion von Objekten und Fakten, **Widerspruchsprüfung**; Ergebnisse landen nur als Vorschläge in
  einer Prüfliste.
- **Umfangsdialog** vor dem Senden (genau diese Abschnitte, Tokens, Kostenobergrenze, Budgetrest), Tagesbudget 2 USD und
  Monatsbudget 20 USD als Standard, Verbrauch je Aufruf, Prompt-Caching.
- 14 geprüfte Werkzeuge (Suchen, Karte, Graph, Bericht …), kein Zugriff auf Shell, SQL oder Dateipfade. **Websuche nur auf Freigabe
  je Anfrage** und nie über Privatpersonen. Einzelheiten: [docs/CLAUDE-API.md](docs/CLAUDE-API.md).

### Berichte und Watchlists

- **Berichte** aus einer Fallakte mit 15 Abschnitten; jede belegpflichtige Aussage mit Fußnote zur Fundstelle, Unbelegtes unter
  „Unsicherheiten“. Ausgabe als PDF, HTML, Markdown, JSON, CSV, GeoJSON und GraphML.
- **Watchlists** mit Änderungserkennung und Desktop-Meldungen; jede Meldung nennt die auslösende Information. KI-Briefings sind
  standardmäßig aus.

### Datenquellen-Manager

- Alle Quellen mit Zweck, Anbieter, Lizenz, Pflichtangabe, Zugang, Intervall, Zustand, letztem Fehler und Verbindungstest;
  Sammelprüfung, Fehlerprotokoll, Schalter je Quelle.
- Drei getrennte Fehlerzustände: „Abruf fehlgeschlagen“, „vom Anbieter gesperrt“, „keine Treffer“. Sperren, Bot-Prüfungen und
  Anmeldungen werden nicht umgangen.

### Operations Mode

- Vollbild für einen zweiten Monitor mit neun Layouts: Germany, Global, North Germany, City, Newsroom, Research, Camera Wall,
  Aviation, Maritime (Alt+1 bis Alt+9).
- Aufteilung, Kartenausschnitt, Ebenen und Vorgaben je Layout anpassbar; Anzeigegröße 100 bis 200 % für Wandanzeigen. Ebenen und
  Ausschnitt gelten nur im Operations-Fenster.

### Arbeitsumgebung

- Startbildschirm mit den echten Ladeschritten, Reiter und Arbeitsbereiche, Befehlspalette (`Strg+K`), 18 einstellbare Kürzel.
- **`Strg+Z` / `Strg+Umschalt+Z`** macht Datenänderungen rückgängig oder wiederholt sie, gleich in welcher Ansicht sie entstanden.
- Layout, Reiter, Ebenen, Kartenmodus und Sender bleiben nach einem Neustart erhalten.
- Einstellungen in 20 Bereichen, vier dunkle Farbschemata, Oberfläche Deutsch oder Englisch, Diagnose mit Protokoll des Kerns.
- Sicherungen (`.gbak`) mit optionaler Passphrase, Wiederherstellen mit automatischer Sicherheitskopie; Verschlüsselung des
  Datenordners mit Windows EFS.
- Offlinebetrieb: Grundkarte, gespeicherte Meldungen, Archiv, Suche, Fälle und Dokumente gehen ohne Netz.
- **Portable-Version** für den USB-Stick: alle Daten im Ordner neben der EXE, Übernahme von Daten und Schlüsseln einer installierten
  Version beim ersten Start.
- Optionaler **Discord-Status** (standardmäßig aus).

<a id="funktionsweise"></a>

## 🔧 Funktionsweise

### Architektur

Die Oberfläche läuft im WebView2-Fenster einer Tauri-2-Anwendung und spricht mit dem Rust-Kern über **einen einzigen RPC-Kanal**.
Sie macht selbst keine Datenabrufe: Jeder Abruf einer Datenquelle geht über `net.fetch` im Kern. Für die Entwicklung im Browser gibt
dieselbe Schnittstelle eine lokale HTTP-Brücke frei.

```mermaid
flowchart LR
  subgraph WIN["Programmfenster · WebView2"]
    UI["Oberfläche<br/>React 19 · TypeScript<br/>Module, Karte, Graph"]
    SDK["Anthropic-SDK<br/>mit eigener fetch-Funktion"]
    CV["Objekterkennung<br/>YOLOX-S im Web Worker"]
  end
  subgraph SHELL["Desktop-Hülle · Tauri 2"]
    IPC["IPC-Befehl rpc"]
    CAP["Erfassung des eigenen Fensters"]
    OS["PDF-Druck · Meldungen<br/>Einzelinstanz · Discord-Status"]
  end
  subgraph CORE["Rust-Kern · gotham-core"]
    DISP["dispatch(cmd, args)"]
    DB[("SQLite<br/>FTS5 · Trigramme · R-Tree")]
    AUD["Audit-Log<br/>Undo / Redo"]
    NET["net.fetch<br/>Host-Freigabeliste · SSRF-Schutz<br/>Mindestabstand · Cache · Protokoll"]
    SEC["Schlüssel<br/>Windows-Anmeldespeicher<br/>Portable: Datei im Datenordner"]
  end
  DEV["Dev-Brücke gotham-dev<br/>127.0.0.1:1421 · nur Entwicklung"]
  SRC["Datenquellen<br/>Feeds · APIs · Register"]
  ANT["Claude-API"]

  UI -->|"rpc(cmd, args)"| IPC
  SDK -->|"Stream über den Kern"| IPC
  UI -.->|"HTTP POST /rpc"| DEV
  IPC --> DISP
  DEV -.-> DISP
  DISP --> DB
  DISP --> AUD
  DISP --> NET
  SEC -.->|"nur für gebundene Hosts"| NET
  NET --> SRC
  NET --> ANT
  CAP -.->|"Bildausschnitt"| CV
```

- **Vertrag:** `src/core/contracts.ts` legt alle Befehle zwischen Oberfläche und Kern fest; `gotham_core::Core::dispatch` setzt sie um.
- **Netz:** Der Kern lässt nur Hosts aus `crates/gotham-core/hosts.json` zu, bei geteilten Diensten nur bestimmte Pfade, und prüft
  jeden Weiterleitungsschritt. Private, lokale und reservierte Adressen sind gesperrt (SSRF-Schutz mit eigenem Resolver). Dazu
  Mindestabstand je Host, Zwischenspeicher, Wiederholungen und ein Protokoll je Quelle.
- **Ausnahmen**, die das Fenster selbst laden muss: Kartenkacheln, Kamerabilder, Video- und Radiostreams und offizielle Player.
  Ihre Hosts stehen einzeln in der Sicherheitsrichtlinie (CSP) in `src-tauri/tauri.conf.json`.
- **Schlüssel:** Die Oberfläche kann Schlüssel nur schreiben, nie lesen. In Anfragen steht ein Platzhalter; der Kern setzt den
  Schlüssel nur für die Hosts ein, an die er gebunden ist (`crates/gotham-core/secrets.json`).
- **Datenbank:** SQLite mit gemeinsamem Suchindex (FTS5 und Trigramme für die unscharfe Suche) und R-Tree für räumliche Abfragen.
  Jede Änderung an Recherchedaten landet mit Vorher und Nachher im Audit-Log; darauf beruhen Undo/Redo und die Änderungshistorie.
- **Erweiterbar:** Ebenen (`src/layers/*.layers.ts`), Quellen (`src/sources/*.source.ts`) und Ansichten der Module registrieren sich
  selbst über `import.meta.glob`; es gibt keine gemeinsame Indexdatei.

### Datenfluss einer Kartenebene

```mermaid
sequenceDiagram
  participant RT as Laufzeit der Ebenen
  participant L as Ebene
  participant Q as Quelle
  participant K as Rust-Kern
  participant A as Anbieter
  RT->>L: load(signal) nach Intervall oder neuem Ausschnitt
  L->>Q: fetchSource(...)
  Note over Q: Quelle eingeschaltet? Schlüssel vorhanden?<br/>Kontingent frei?
  Q->>K: rpc net.fetch (URL, erwartetes Format, Quelle)
  Note over K: Host und Pfad freigegeben?<br/>Mindestabstand, Cache
  K->>A: HTTPS-Abruf, Schlüssel nur für gebundene Hosts
  A-->>K: Antwort
  K-->>Q: Inhalt, Abrufzeit, Eintrag im Quellenprotokoll
  Q-->>L: validate() ergibt Daten oder einen Fehlerzustand
  L-->>RT: Kartenobjekte mit Quelle und Zeit
  Note over RT: Zeichnen, Zähler, veraltet-Markierung<br/>persist: Speichern für Archiv und Zeitleiste
```

Bei einem Fehler bleiben die letzten Daten sichtbar und die Ebene nennt den Grund. Der Ausfall einer Quelle stört keine andere.

### Objekterkennung

```mermaid
flowchart TD
  CAM["Kamera im Bild<br/>Standbild, Video oder eingebetteter Player"] --> OK{"Analyse erlaubt?<br/>Lizenz der Quelle oder eigene Erlaubnis"}
  OK -->|"nein"| NO["keine Analyse, Grund wird angezeigt"]
  OK -->|"ja"| SRC{"Woher kommt das Bild?"}
  SRC -->|"Bild oder Video mit CORS"| EL["direkt aus dem Bildelement"]
  SRC -->|"Standbild ohne CORS"| CORE["dasselbe Bild über den Kern"]
  SRC -->|"eingebetteter Player"| WIN["Erfassung des eigenen Programmfensters<br/>nur die Kamerafläche, nur im Desktop-Programm"]
  WIN -.->|"Rückfall"| THUMB["Live-Vorschaubild bei YouTube"]
  EL --> DET
  CORE --> DET
  WIN --> DET
  THUMB --> DET
  DET["Web Worker: YOLOX-S mit ONNX Runtime Web<br/>WebGPU, sonst WebAssembly"] --> OUT["Rahmen und Zähler je Klasse<br/>lokal und flüchtig, keine Übertragung"]
```

Das Modell (YOLOX-S, Apache-2.0) liegt lokal unter `public/models/` und wird beim Bau mitgeliefert. Ist ein Player von einem anderen
Fenster der App verdeckt, wartet die Analyse, statt fremde Pixel zu zählen.

### GOTHAM AI

Das offizielle Anthropic-SDK läuft in der Oberfläche mit einer eigenen `fetch`-Funktion, die über den Kern streamt. Vor dem Senden
zeigt der Umfangsdialog genau, welche Abschnitte das Gerät verlassen, prüft Budget und Modell und sperrt, wenn etwas fehlt.
Dokumente, Meldungen und Werkzeugergebnisse gehen nur als Daten an das Modell, nie als Anweisung. Antworten, Vorschläge und Verbrauch
speichert die App lokal.

<a id="installation"></a>

## 📦 Installation

### Systemvoraussetzungen

- Windows 11, 64 Bit (Windows 10 ist nicht geprüft).
- Microsoft Edge WebView2 Runtime (unter Windows 11 vorhanden; der Installer lädt sie sonst nach).
- Für Live-Daten eine Internetverbindung.
- Für die Objekterkennung empfohlen: Grafikkarte mit WebGPU; sonst rechnet die CPU (WebAssembly), langsamer.
- Geprüft bei 1366×768, 1920×1080, 2560×1440 und 3840×2160.

### Setup (Installer)

Die Installationspakete liegen nicht im Repository; man baut sie selbst (siehe [Release-Build und Installer](#release-build-und-installer)).

1. `Palantir GOTHAM_1.0.0_x64-setup.exe` starten (Installation je Benutzer, kein Administratorrecht nötig).
2. SmartScreen-Warnung (Installer nicht signiert): „Weitere Informationen“ → „Trotzdem ausführen“.
3. Auf der letzten Seite „Desktop-Verknüpfung erstellen“ angehakt lassen.

Programm unter `%LOCALAPPDATA%\Palantir GOTHAM`, Daten unter `%APPDATA%\Palantir GOTHAM`. Ausführlich mit Datenordnern, Sicherung,
Aktualisieren, Deinstallieren und Fehlerbehebung: [docs/INSTALLATION.md](docs/INSTALLATION.md).

### Portable-Version

`Palantir GOTHAM Portable 1.0.0.zip` entpacken (Bau: `npm run app:portable`). Liegt `portable.txt` neben der EXE, gilt der Ordner
`data` daneben als Datenordner: Datenbank, Dokumente, Browserprofil, Exporte und Schlüssel bleiben dort.

> [!WARNING]
> In der Portable-Version liegen die API-Schlüssel im Klartext in `data\secrets.json`. Den Ordner deshalb nur auf verschlüsselten
> Datenträgern aufbewahren (z. B. VeraCrypt).

Beim ersten Start fragt ein Dialog, ob Daten und Schlüssel einer installierten Version übernommen werden sollen; die installierte
Version bleibt unverändert. Installierte und portable Version können gleichzeitig laufen. Einzelheiten:
[docs/INSTALLATION.md](docs/INSTALLATION.md#portable-version).

<a id="erster-start"></a>

## 🚀 Erster Start

- Der Startbildschirm zeigt die echten Ladeschritte (Arbeitsbereich, Datenbank, Geodaten, Datenquellen, Module, KI).
- Danach öffnet sich „Globale Lage“ mit Deutschland in der Mitte der Karte.
- Die Datenbank entsteht beim ersten Start im Datenordner. Es läuft immer nur ein Programmfenster.
- Die meisten freien Quellen sind sofort eingeschaltet. Quellen mit Schlüssel und GOTHAM AI brauchen einen Eintrag (nächster Abschnitt).
- Fällt eine Quelle aus, zeigt die App das an; die übrigen arbeiten weiter.

<a id="schluessel-eintragen"></a>

## 🔑 Schlüssel eintragen

Schlüssel trägt man **nur in der App** ein, nie in Dateien des Projekts.

| Wofür | Wo in der App | Pflicht? |
|---|---|---|
| GOTHAM AI (Anthropic) | Einstellungen → Claude AI → „Eintragen …“, dann „Verbindung testen (kostenlos)“ | nur für GOTHAM AI |
| Geoapify (Adress- und Umgebungssuche) | Einstellungen → Datenquellen oder Quellenmanager | nein, sonst Nominatim und Overpass |
| Windy (rund 12.000 Webcams in Deutschland und den Nachbarländern) | Einstellungen → Datenquellen, Quelle einschalten | nein |
| adsb.lol (größeres Tageskontingent) | Einstellungen → Datenquellen | nein, ohne Schlüssel 500 Abrufe am Tag |
| UCDP, ACLED, OpenSky, FRED, ENTSO-E u. a. | Quellenmanager bei der jeweiligen Quelle | nein |

Die Schlüssel liegen im Windows-Anmeldespeicher (Portable: `data\secrets.json`). Die Oberfläche sieht nur „vorhanden“ und die letzten
vier Zeichen. Sicherungen, Berichte, Exporte und Protokolle enthalten keine Schlüssel. Liste aller Schlüsselquellen:
[docs/DATENQUELLEN.md](docs/DATENQUELLEN.md#einrichtung-der-quellen-mit-schlüssel).

<a id="entwicklung"></a>

## 💻 Entwicklung

**Werkzeuge:** Node.js 26 (die PDF-Tests brauchen mindestens Node 25), Rust stable mit MSVC, Visual Studio Build Tools, WebView2.

**Einrichten:**

```powershell
npm ci
node src/modules/documents/logic/copy-ocr-assets.mjs   # OCR- und PDF-Dateien nach public/ocr (ohne Netz)
node scripts/fetch-model.mjs                           # YOLOX-S nach public/models (prüft Größe und SHA-256)
```

**Im Browser entwickeln** (Oberfläche gegen den echten Rust-Kern):

```powershell
npm run dev        # Vite auf 127.0.0.1:1420
npm run dev:core   # Dev-Brücke gotham-dev auf 127.0.0.1:1421, Datenordner .devdata (oder GOTHAM_DATA_DIR)
```

Die Dev-Brücke gibt den Kern über HTTP frei und gehört nicht zur Auslieferung. Windows sperrt eine laufende EXE: Wer `crates/**` neu
baut, während die Brücke läuft, startet sie besser aus einer Kopie von `target\debug\gotham-dev.exe`.

**Als Desktop-Fenster:** `npm run app:dev` (Tauri, nutzt Vite auf 1420). In diesem Modus gilt die CSP noch nicht; sie wirkt erst im
gebauten Programm.

| Befehl | Zweck |
|---|---|
| `npm run dev` | Vite-Entwicklungsserver (Oberfläche) |
| `npm run dev:core` | Dev-Brücke `gotham-dev` (Rust-Kern über HTTP) |
| `npm run app:dev` | Desktop-Fenster mit Tauri |
| `npm run build` | `tsc --noEmit` und `vite build` nach `dist/` |
| `npm run app:build` | Release-Build und NSIS-Installer |
| `npm run app:portable` | Portable-Version als Ordner und ZIP |
| `npm run docs:sources` | Quellentabellen in `docs/DATENQUELLEN.md` aus dem Register erzeugen (`-- --check` prüft nur) |

Regeln für Beiträge (Vertrag, Ebenen, Quellen, Design-Tokens, Texte zweisprachig, keine erfundenen Daten):
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Release-Build und Installer

```powershell
npm run app:build
```

Das führt `npm run build` aus, baut die Desktop-Hülle im Release-Profil und erzeugt den Installer unter
`target\release\bundle\nsis\Palantir GOTHAM_1.0.0_x64-setup.exe`. Vorher müssen `public/models/yolox_s.onnx` und `public/ocr/`
vorhanden sein (siehe Einrichten), sonst fehlen Objekterkennung und Texterkennung. Der Release-Build braucht mehrere GB Platz unter
`target\release`. Konfiguration des Installers: `src-tauri/tauri.conf.json`, Abschnitt `bundle` (NSIS, Deutsch und Englisch,
Installation je Benutzer, WebView2 per Download-Bootstrapper).

`npm run app:portable` legt die Portable-Version unter `target\release\portable\` ab (Ordner und ZIP).

<a id="tests"></a>

## 🧪 Tests

| Befehl | Inhalt |
|---|---|
| `npm run typecheck` | TypeScript (`tsc --noEmit`) |
| `npm test` | Vitest: Kern, Adapter gegen echte Proben in `docs/research/samples`, Logik der Module, `tests/unit` |
| `npm run test:rust` | Tests des Rust-Kerns (`cargo test -p gotham-core`) |
| `cargo test -p palantir-gotham` | Tests der Desktop-Hülle (u. a. CSP-Regeln, Fenstererfassung) |
| `npm run test:e2e` | Playwright gegen eigene Brücke und eigenes Vite bei 1366×768 und 1920×1080 |
| `node scripts/live-check.mjs` | echte Abrufe aller Quellen und Ebenen über die laufende Dev-Brücke |

Die Live-Tests von GOTHAM AI (`tests/live`) senden echte, kostenpflichtige Anfragen und laufen nur mit `GOTHAM_LIVE_AI=1`
(`GOTHAM_LIVE_AI=preflight` ohne jede Anfrage). Normale Testläufe nehmen sie nicht auf.

<a id="projektaufbau"></a>

## 📁 Projektaufbau

```text
Palantir GOTHAM/
├── src/
│   ├── core/          Vertrag zur Rust-Seite (contracts.ts), RPC, Register, Laufzeit der Ebenen, Planer, Kürzel, Sitzung
│   ├── ui/            Designsystem: Tokens und Komponenten
│   ├── shell/         Fensterrahmen, Navigation, Dashboard, Statusleiste, Startbildschirm, Befehlspalette
│   ├── modules/       26 Fachmodule, z. B. map, webcams, cv, aviation, maritime, ai, graph, cases, documents, ops
│   ├── layers/        Kartenebenen (*.layers.ts, registrieren sich selbst)
│   └── sources/       Datenquellen (*.source.ts) mit Lizenz, Zugang und Verbindungstest
├── crates/
│   ├── gotham-core/   Rust-Kern: SQLite, Netz mit Freigabeliste, Schlüssel, Suche, Graph, Dokumente, Sicherungen, Audit
│   └── gotham-dev/    Dev-Brücke für Browser und Playwright (nur Entwicklung)
├── src-tauri/         Desktop-Hülle (Tauri 2): Fenster, IPC, PDF-Druck, Fenstererfassung, Discord-Status, CSP, Installer
├── public/            Logo, Einbettungsseiten, Erkennungsmodell und OCR-Dateien (per Skript)
├── scripts/           Modell laden, Live-Prüfung, Portable-Bau, Quellenliste, Markenbilder
├── tests/             unit (Vitest), e2e (Playwright), live (echte KI-Anfragen, nur auf Wunsch)
└── docs/              Anforderungen, Architektur, Installation, Datenquellen, Prüfprotokolle, Übergaben, Bilder
```

Technik: Tauri 2, React 19, TypeScript, Vite, Rust, SQLite (rusqlite), MapLibre GL, deck.gl, Sigma.js mit Graphology,
Apache ECharts, TanStack Table, Zustand, offizielles Anthropic-SDK, ONNX Runtime Web, Tesseract.js, pdf.js.

<a id="datenquellen"></a>

## 🌐 Datenquellen

Das Quellenregister umfasst über 200 Quellen: rund 150 ohne Konto, einige mit kostenlosem eigenem Schlüssel, die Claude-API als
einzige kostenpflichtige. Über 50 geprüfte, aber nicht nutzbare Quellen stehen mit Begründung im Register (z. B. keine Lizenz,
Bot-Sperre, nur mit Konto).

| Bereich | Beispiele |
|---|---|
| Nachrichten | tagesschau, ZDF, Deutschlandfunk, NDR, WDR, SPIEGEL, ZEIT, heise, BBC, Guardian, France 24, Al Jazeera, Vereinte Nationen, EU |
| Lage und Konflikte | GDELT, UCDP, Wikidata, UNHCR, HDX, Versammlungsbehörde Berlin, US-Reisewarnungen, Sanktionslisten (EU, UN, OFAC) |
| Natur, Wetter, Deutschland | USGS, GDACS, NASA EONET und FIRMS, DWD, NINA, PEGELONLINE, BfS, UBA, Open-Meteo, RainViewer, Autobahn GmbH, Presseportal |
| Luft- und Schifffahrt | adsb.lol, adsbdb, hexdb, Aviation Weather Center, OurAirports, EASA, FAA, Digitraffic, EMODnet, OpenSeaMap, VesselFinder (Ansicht) |
| Webcams, TV, Radio | YouTube-Player, SkylineWebcams, foto-webcam.eu, Windy, offene Verkehrskameras, Sender-Streams, Radio Browser |
| Wirtschaft und Register | EZB, Weltbank, Eurostat, IWF, SMARD, Energy-Charts, UN Comtrade, IODA, Wikidata, GLEIF, TED, GovData |
| Karten | lokale Grundkarte (Natural Earth, GeoNames), OpenFreeMap, basemap.de, TopPlusOpen, OpenTopoMap, Sentinel-2 cloudless, Höhendaten |

Mitgeliefert sind Ortsdaten von GeoNames („Ortsdaten: GeoNames (CC BY 4.0), bearbeitet“) und Umrisse von Natural Earth (gemeinfrei).
Vollständige Liste mit Lizenz, Pflichtangabe, Intervall und Host je Quelle sowie nicht genutzte Quellen mit Grund:
[docs/DATENQUELLEN.md](docs/DATENQUELLEN.md). Dieselbe Information zeigt die App im Quellenmanager.

<a id="datenschutz-und-opsec"></a>

## 🔒 Datenschutz und OPSEC

- **Keine Telemetrie.** Die App meldet nichts an den Entwickler oder an Dritte.
- **Ein Weg ins Netz:** Datenabrufe laufen nur über den Kern und nur zu freigegebenen Hosts. Was das Fenster selbst lädt (Kacheln,
  Kamerabilder, Streams, Player), ist einzeln in der CSP freigegeben. YouTube-Player laden erst nach Zustimmung.
- **Schlüssel** bleiben im Windows-Anmeldespeicher bzw. in der Portable-Datei; die Oberfläche kann sie nicht lesen, Exporte und
  Sicherungen enthalten sie nicht.
- **GOTHAM AI** sendet nur auf eigene Aktion und nur den Umfang, den der Umfangsdialog zeigt. Bilder und Schlüssel gehen nie hinaus.
  Die **Websuche** ist standardmäßig aus und gilt nur für die eine freigegebene Anfrage. Ganz abschaltbar über „GOTHAM AI aktiv“ oder
  den Offline-Modus.
- **Keine Profile von Privatpersonen:** Die Websuche der KI sucht nur zu Organisationen, Ereignissen, Orten und Personen des
  öffentlichen Lebens in ihrer dokumentierten Rolle, nie Anschriften oder Privates. Die Umgebungssuche liefert nur öffentliche
  Einrichtungen; Verzeichnisse öffnet die App nur als Link.
- **Objekterkennung** rechnet lokal und flüchtig: keine Gesichts- oder Kennzeichenerkennung, keine Verfolgung über Kameras hinweg,
  keine Übertragung.
- **Discord-Status** ist standardmäßig aus. Eingeschaltet zeigt er nur Programmname, Logo und Laufzeit, keine Inhalte.
- **Daten auf der Platte:** Datenordner mit Windows EFS verschlüsselbar, Sicherungen mit Passphrase. Die Portable-Version schreibt
  nichts nach `%APPDATA%` oder `%LOCALAPPDATA%`; Windows selbst vermerkt gestartete Programme trotzdem.
- **Fremde Inhalte sind Daten:** Externe Texte kommen nie ungeprüft als HTML in die Oberfläche (DOMPurify); Links öffnen im
  Standardbrowser.

<a id="dokumentation"></a>

## 📚 Dokumentation

| Datei | Inhalt |
|---|---|
| [docs/INSTALLATION.md](docs/INSTALLATION.md) | Installation, Portable-Version, Datenordner, Sicherung, Aktualisieren, Deinstallieren, Fehlerbehebung |
| [docs/CLAUDE-API.md](docs/CLAUDE-API.md) | GOTHAM AI: Schlüssel, Modelle, Budget, Umfangsdialog, Werkzeuge, Websuche, Datenschutz |
| [docs/DATENQUELLEN.md](docs/DATENQUELLEN.md) | alle Datenquellen mit Lizenz, Pflichtangabe, Intervall und Host; nicht genutzte Quellen mit Grund |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architektur und Regeln für den Code |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | übernommener Fremdcode mit Lizenz |

<a id="lizenzen-und-hinweise"></a>

## 📄 Lizenzen und Hinweise

- Das Projekt ist privat und nicht zur Weitergabe lizenziert (`UNLICENSED`).
- **Fremdcode:** [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Die Aufnahmeregeln des Weltradios folgen dem Radio-Teil von
  God's Eye View (MIT), umgeschrieben und mit Namensnennung.
- **Bibliotheken, Schriften und Modelle** mit ihren Lizenzen zeigt die App unter Einstellungen → Über (Liste in
  `src/modules/settings/licenses.ts`). Das Erkennungsmodell YOLOX-S und Tesseract stehen unter Apache-2.0.
- **Daten** gehören ihren Anbietern. Lizenz und Pflichtangabe je Quelle: [docs/DATENQUELLEN.md](docs/DATENQUELLEN.md). Die Karte zeigt
  die Pflichtangaben dauerhaft, Kamerabilder ihre Quelle und Lizenz.
- Kamerabilder, Sendungen und Player gehören den Betreibern; die App bettet nur offizielle Quellen ein oder verlinkt sie.
- **Unabhängige, private Entwicklung:** nicht mit Palantir Technologies Inc. verbunden, nicht von ihr unterstützt oder geprüft.
  „Palantir“ und „Gotham“ sind Marken ihrer Inhaber.

<a id="english-summary"></a>

## 🌍 English summary

**Palantir GOTHAM** is a private, local-first Windows 11 desktop application for situational awareness, research and analysis
with open data. It is an **independent personal project and is not affiliated with, endorsed or reviewed by Palantir
Technologies Inc.**

- **What it does:** a world map with over 100 layers (geopolitics, security, aviation, maritime, nature, economy, Germany, own
  data), live TV (18 channels, official streams only), world radio, public webcams with a camera wall and local object detection
  (YOLOX-S, no face or licence plate recognition), live flight radar with military, drone and military airfield layers, ship
  radar, conflict and protest monitoring, global search, object explorer, relationship graph, timeline, case files, document
  import with OCR, reports in seven formats, watchlists, address and nearby search, and an Operations Mode for a second monitor.
- **GOTHAM AI** uses the Claude API with the user's own key: answers with verified citations, extraction, contradiction checks,
  a scope dialog before anything is sent, daily and monthly budgets, and web search only when approved per request.
- **How it works:** React 19 UI in a Tauri 2 (WebView2) window, one RPC channel to a Rust core with SQLite (FTS5, trigram,
  R-tree), a single network path with a host allowlist and SSRF guard, keys in the Windows Credential Manager (or a file in the
  portable data folder), and an audit log with undo/redo.
- **Privacy:** no telemetry; Discord presence is off by default; no profiles of private individuals.
- **Run it:** build the installer with `npm run app:build` or the portable version with `npm run app:portable`; develop with
  `npm run dev` plus `npm run dev:core`. The user interface is available in German and English; this documentation is in German.

<p align="center"><sub>Version 1.0.0 · Stand 19.12.2026</sub></p>
