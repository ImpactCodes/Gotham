# Datenquellen

Diese Datei nennt alle Datenquellen von Palantir GOTHAM: was die App abruft, unter welcher Lizenz, mit welcher Pflichtangabe und
von welchen Hosts. Die Tabellen im Abschnitt „Alle Quellen“ erzeugt ein Skript aus dem Quellenregister (`src/sources/*.source.ts`).
Die übrigen Abschnitte sind von Hand geschrieben und stützen sich auf die internen Projektnotizen.

In der App steht dieselbe Information im **Quellenmanager** (Ansicht „Datenquellen“) und im Info-Dialog (Einstellungen → Über).

## Grundsätze

- **Ein Weg ins Netz.** Alle Datenabrufe laufen über den Rust-Kern (`net.fetch`). Der Kern lässt nur Hosts aus seiner Freigabeliste
  zu (`crates/gotham-core/hosts.json`), bei geteilten Diensten nur bestimmte Pfade. Er hält Mindestabstände je Host ein, speichert
  Antworten zwischen und schreibt jedes Ergebnis ins Quellenprotokoll.
- **Ausnahmen** lädt das Programmfenster (WebView2) selbst: Kartenkacheln, Kamerabilder, Video- und Radiostreams und eingebettete
  Player (YouTube, Windy, VesselFinder). Diese Hosts stehen einzeln in der Sicherheitsrichtlinie (CSP) in `src-tauri/tauri.conf.json`.
- **Schlüssel** trägt man nur in der App ein. Sie liegen im Windows-Anmeldespeicher. Die Oberfläche kann sie nicht lesen; der Kern
  setzt sie nur für die Hosts ein, an die der Schlüssel gebunden ist (`crates/gotham-core/secrets.json`).
- **Kostenpflichtige Quellen** laufen erst, wenn man sie ausdrücklich einschaltet und Zugangsdaten hinterlegt. Im Register ist nur
  die Claude-API als kostenpflichtig geführt (siehe [CLAUDE-API.md](CLAUDE-API.md)); einige Schlüsselanbieter verlangen je nach Tarif Geld.
- **Drei Fehlerzustände** bleiben getrennt: „Abruf fehlgeschlagen“, „vom Anbieter gesperrt“ und „keine Treffer“. Sperren,
  Bot-Prüfungen und Anmeldungen werden nicht umgangen.
- **Nichts erfunden.** Fällt eine Quelle aus, zeigt die App das an. Demodaten gibt es nicht.

## Mitgelieferte Daten

Diese Daten liegen in der App selbst. Zur Laufzeit wird dafür nichts abgerufen.

| Daten | Inhalt | Lizenz | Pflichtangabe in der App | Datei |
|---|---|---|---|---|
| [GeoNames](https://www.geonames.org/) | Ortsverzeichnis (Orte, Regionen, deutsche Kreise) und Ländertabelle; dient der Ortszuordnung von Meldungen und den Ortsnamen der lokalen Grundkarte | CC BY 4.0 | „Ortsdaten: GeoNames (CC BY 4.0), bearbeitet“ (Karte und Info-Dialog) | `src/core/data/gazetteer.txt`, `countries.json` |
| [Natural Earth](https://www.naturalearthdata.com/) über das npm-Paket `world-atlas` | Ländergrenzen der lokalen Grundkarte (ohne Netz nutzbar), Mittelpunkte der Länder | gemeinfrei | „Natural Earth (gemeinfrei)“ | `node_modules/world-atlas`, `src/core/data/countries.json` |
| YOLOX-S (Megvii) | Modell der lokalen Objekterkennung | Apache-2.0 | Info-Dialog, `public/models/NOTICE.txt` | `public/models/yolox_s.onnx` (wird mit `node scripts/fetch-model.mjs` geladen) |
| Tesseract (Kern und Sprachdaten Deutsch, Englisch) | lokale Texterkennung (OCR) | Apache-2.0 | Info-Dialog | `public/ocr/` (wird aus `node_modules` kopiert) |

GeoNames im Einzelnen: Die Rohdaten (`cities15000`, `DE`, `admin1CodesASCII`, `countryInfo`, Stand 17.12.2026) wurden gefiltert,
gerundet, um deutsche und englische Namensformen ergänzt und in ein eigenes Format gebracht. Deshalb lautet die Angabe „bearbeitet“.
Neu erzeugen: `node src/core/data/build-gazetteer.mjs <Ordner mit Rohdaten>` (Beschreibung in `src/core/data/README.md`).
Offen: Das Verzeichnis ist seit einer Änderung des Skripts noch nicht neu erzeugt; ein fehlender Ort (Schenefeld) steht deshalb
vorläufig in `namesakes.json`.

## Schwerpunktquellen

Kurzbeschreibungen der Quellen, nach denen am häufigsten gefragt wird. Die vollständigen Angaben stehen in den Tabellen unten.

> **Objekterkennung mit eigener Erlaubnis:** Die Lizenzangaben unten sind die veröffentlichten Bedingungen der Anbieter. Für **Windy**,
> **foto-webcam.eu**, **YouTube** und **SkylineWebcams** hat der Nutzer am 19.12.2026 eine eigene Erlaubnis der Anbieter für die
> Objekterkennung eingeholt (SkylineWebcams schriftlich, nicht-kommerziell). GOTHAM gibt die Erkennung für diese Quellen deshalb über die
> Einstellung `cv.analysisGrants` frei (Einstellungen → Objekterkennung, widerrufbar). Wo eine Quelle „keine Objekterkennung“ nennt, gilt das
> ohne diese Erlaubnis.

### OpenStreetMap: Overpass, Nominatim, Photon und Kartenkacheln
- **Wofür:** Einrichtungen in der Umgebung (Restaurants, Apotheken, Polizei …), Ortssuche, Grundkarte „Dark Streets“ und „Standard“
  (OpenFreeMap), Seezeichen (OpenSeaMap), Bahnstrecken (OpenRailwayMap), topografische Karte (OpenTopoMap).
- **Lizenz:** Daten ODbL 1.0. Pflichtangabe „© OpenStreetMap-Mitwirkende, ODbL 1.0“, bei Kacheln zusätzlich die Angabe des
  Kachelanbieters. Die Karte zeigt die Angaben dauerhaft an.
- **Overpass:** vier öffentliche Instanzen als Ausweichkette: VK Maps (`maps.mail.ru`), Private.coffee, dresel.systems (nur Europa),
  zuletzt der FOSSGIS-Hauptserver (`overpass-api.de`), weil dessen Betreiber von Apps abrät, die OSM-Daten nur anzeigen. Die App stellt
  höchstens eine Abfrage zugleich, erst ab der Zoomstufe der Ebene, hält Ergebnisse 30 Minuten je Kachel und zieht sich nach Fehlern
  mit wachsendem Abstand zurück.
- **Nominatim:** nur auf ausdrückliche Eingabe, mindestens 1,1 s Abstand, keine Autovervollständigung (Nutzungsregel der OSMF), Treffer
  7 Tage gespeichert. **Photon** (komoot) springt nur ein, wenn Nominatim oder alle Overpass-Instanzen ausfallen.

### Geoapify
- **Wofür:** Adress- und Umgebungssuche (Places und Geocoding), wenn ein Schlüssel hinterlegt ist. Ohne Schlüssel laufen Adresssuche
  über Nominatim und Umgebungssuche über Overpass.
- **Zugang:** kostenloser Schlüssel des Nutzers (Name `geoapify`). Die App begrenzt auf 1.000 Abrufe am Tag.
- **Lizenz und Pflichtangabe:** Geoapify-Bedingungen, Daten ODbL. „Powered by Geoapify · © OpenStreetMap-Mitwirkende, ODbL 1.0“.

### GDELT
- **Wofür:** Proteste, Streiks und politische Ereignisse auf der Karte (Events-Export alle 15 Minuten), Artikel zu Konfliktakten
  (DOC 2.0, nur auf Abruf), optional Orte aus dem GKG 1.0 (Standard aus).
- **Lizenz:** freie Nutzung mit Quellenangabe laut Anbieter. Pflichtangabe „Data: The GDELT Project (gdeltproject.org)“.
- **Grenzen:** Alles aus GDELT gilt als „unbestätigter Medienhinweis“, nie als bestätigtes Ereignis. Die neuesten Exportdateien
  liefern oft bis zu einer Stunde lang HTTP 404; die App liest dann die nächstältere Datei und nennt deren Stand. DOC 2.0 ist stark
  gedrosselt und wird nie für die Karte verwendet.

### Wikidata
- **Wofür:** Import und Suche von Objekten (Organisationen, Unternehmen, Orte), Konflikte und Friedensmissionen, Militärflugplätze
  (abgeglichen mit OurAirports).
- **Lizenz:** CC0 1.0. Angabe „Wikidata (CC0)“. Abfragen über `www.wikidata.org` und `query.wikidata.org` (SPARQL, nur HTTP/1.1).
- **Grenzen:** von Freiwilligen gepflegt; übernommene Aussagen behalten Wikidata als Herkunft und überschreiben keine vorhandenen Werte.

### GLEIF (LEI-Register)
- **Wofür:** Unternehmensdaten mit LEI-Nummer, Import in Objektakten.
- **Lizenz:** CC0 1.0. Angabe „GLEIF, LEI-Daten (CC0)“. Ohne Schlüssel, laut Anbieter höchstens 60 Abrufe je Minute.

### Windy Webcams
- **Wofür:** rund 2.800 Webcams in Deutschland (Stand CAM2) und rund 9.300 in den neun Nachbarländern Österreich, Schweiz,
  Niederlande, Belgien, Luxemburg, Frankreich, Dänemark, Polen und Tschechien (Stand FIX3, 19.12.2026), dazu weltweit die
  beliebtesten Kameras im Kartenausschnitt.
- **Zugang:** kostenloser Schlüssel des Nutzers (Name `windy`), Quelle muss eingeschaltet werden. Der freie Tarif begrenzt eine
  Abfrage auf 1.050 Kameras (Versatz höchstens 1.000); die App lädt die Länderkataloge deshalb seitenweise (Deutschland je
  Bundesland, 64 Abrufe; alle Nachbarländer zusammen rund 305 Abrufe). Deutschland und die Nachbarländer lädt sie bei jedem Zoom,
  sobald der Ausschnitt das Land berührt, je Land einmal am Tag und nacheinander, und hält sie 24 Stunden. Laut Antwort des Anbieters
  gelten 300 Abrufe je Minute und kein Tageslimit; der Kern fragt `api.windy.com` höchstens einmal je Sekunde. Bildadressen gelten
  10 Minuten. Die App holt sie beim Öffnen einer Kamera, im Kamerapanel zusätzlich für die 200 beliebtesten Kameras in Deutschland
  (nur bei sichtbarem Panel).
- **Auflagen (API Terms):** Bilder nur über die Adressen der API, Klick auf ein Bild führt zur Windy-Seite der Kamera, sichtbare Angabe
  „Webcams provided by windy.com — add a webcam“. Keine Objekterkennung auf Windy-Bildern.
- **Stand der Umsetzung (19.12.2026, Paket U15):** Ein Klick auf das Bild öffnet die Windy-Seite der Kamera. Die Pflichtzeile steht mit
  ihren zwei Links im Kamerafenster, in der Kamerawand, unter dem Kameraraster des Panels, in den Medien der Deutschland-Ansicht und in
  der Quellenzeile der Kameraansicht, sobald Windy-Kameras zu sehen sind. Katalogeinträge ohne Bildadresse zeigen „Bild beim Öffnen“;
  das Bild fragt die App erst dann bei Windy ab.
- **Dubletten:** Kameras, die es auch bei foto-webcam.eu oder als YouTube-Stream gibt, zeigt die App nur einmal (78 Dubletten am
  19.12.2026); die übrigen Fundstellen hängen als Alternativen an der gezeigten Kamera.

### foto-webcam.eu
- **Wofür:** 330 hochauflösende Standbilder, davon 84 in Deutschland.
- **Lizenz:** keine offene Lizenz. Die Einbindung ist je Kamera unter „Webcam-Infos“ erlaubt (Wortlaut für alle 330 Kameras geprüft).
- **Auflagen:** Ein Klick auf das Bild öffnet die Kameraseite bei foto-webcam.eu. Das Bild wird im Format 16:9 gezeigt und nie gestreckt
  oder beschnitten. Die Quelle „www.foto-webcam.eu“ steht als Link am Bild. Keine Objekterkennung. Partnerkameras anderer Seiten
  übernimmt die App nicht.
- **Stand der Umsetzung (19.12.2026, Paket U15):** Ein Klick auf das Bild öffnet die Kameraseite bei foto-webcam.eu (in Kachel,
  Kamerafenster und Kamerawand; die Beschriftung öffnet weiter das Kamerafenster). Das Bild steht unbeschnitten in seinem Rahmen
  (`contain`), nichts liegt darüber. Die Quelle „www.foto-webcam.eu“ steht als Link am Bild. Geprüft bei 1366×768 und 1920×1080;
  geprüft in der Abnahme (AK 9).

### YouTube
- **Wofür:** Live-Kameras (darunter 26 geprüfte in Deutschland) und Fernsehsender, die nur über YouTube offiziell senden.
- **Zugang:** frei. Beim Start prüft die App jede Kamera über oEmbed (`www.youtube.com`); nicht mehr laufende Streams gelten als offline.
- **Bedingungen:** YouTube-Nutzungsbedingungen, Rechte bei den Betreibern. Der Player wird erst nach Zustimmung geladen; beim Abspielen
  verbindet sich das Programmfenster direkt mit YouTube. Keine Objekterkennung auf YouTube-Bildern.

### Radio Browser
- **Wofür:** Weltradio: Senderverzeichnis mit Standort für Karte und Tuner.
- **Zugang:** frei, über die Spiegelserver `*.api.radio-browser.info` (nur Pfad `/json`). Die Serverliste kommt von `/json/servers`.
- **Lizenz:** Verzeichnisdaten laut Betreiber frei nutzbar; die Programme gehören den Sendern. Angabe „Radio Browser (radio-browser.info)
  und der jeweilige Sender“.
- **Grenzen:** Einträge pflegen Nutzer selbst. Die App zeigt nur Sender mit Standort, https-Adresse, MP3 oder AAC, die bei der letzten
  Prüfung des Verzeichnisses liefen. Beim Abspielen holt der Kern den Ton; der Sender erfährt die IP-Adresse dieses Rechners.
- **Fremdcode:** Die Aufnahmeregeln für Verzeichniseinträge folgen dem Radio-Teil von God's Eye View (MIT, mit Zustimmung des Nutzers
  übernommen und umgeschrieben); Einzelheiten in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

### EMODnet Human Activities
- **Wofür:** fünf Kartenebenen zur Schifffahrt: Schiffsverkehrsdichte (Jahresmittel, Raster), Hafenstatistiken der EU
  (Schiffsankünfte), Offshore-Windparks, Offshore-Öl- und Gasanlagen, Schiffswracks (ab Zoom 8).
- **Zugang:** frei, Dienst der EU (`ows.emodnet-humanactivities.eu`, nur `/wfs` und `/wms`).
- **Lizenz:** CC BY 4.0, Angabe „EMODnet Human Activities (CC BY 4.0)“. Die Wracks stammen vom UK Hydrographic Office (Open Government
  Licence v3.0) und tragen zusätzlich diese Angabe.
- **Grenzen:** keine Live-Daten. Die Dichte ist ein Jahresmittel (gezeigt 2023, weil 2024 lückenhaft ist), die Hafenzahlen sind
  Jahressummen, Windparks und Anlagen werden jährlich, Wracks vierteljährlich erneuert.

## Alle Quellen

<!-- BEGIN generiert von scripts/gen-datenquellen.mjs (npm run docs:sources); nicht von Hand ändern -->

**Register:** 219 Quellen in 31 Dateien. Frei: 152 · mit Schlüssel: 11 · kostenpflichtig: 1 · nicht nutzbar (mit Grund): 55.

Spalten: **Zugang** „frei" heißt ohne Konto und ohne Schlüssel; „Standard aus" heißt, die Quelle ist nach der Installation ausgeschaltet und wird im Quellenmanager eingeschaltet. **Intervall** ist der Standardabstand der Abrufe (im Quellenmanager einstellbar); „nur auf Abruf" heißt, die Quelle wird nur bei einer Aktion abgefragt (z. B. beim Öffnen eines Objekts). **Namensnennung** ist der Text, den die App bei den Daten anzeigt. **Hosts** sind die Adressen, die der Rust-Kern für diese Quelle freigibt; in Klammern die erlaubten Pfade.

### Nachrichten (45)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [Al Jazeera](https://www.aljazeera.com) | Al Jazeera | frei | Öffentlicher Feed; nur Headline/Teaser + Link zur Quelle anzeigen, private nicht-kommerzielle Nutzung (Site-Terms nicht maschinell verifiziert) | Al Jazeera | 3 min | `www.aljazeera.com` | `news-aljazeera` |
| [Bank for International Settlements](https://www.bis.org) | Bank for International Settlements | frei | BIS: Quellenangabe, nicht-kommerziell | Bank for International Settlements | 3 min | `www.bis.org` | `news-bis` |
| [Bank of England](https://www.bankofengland.co.uk) | Bank of England | frei | BoE: Open Government-ähnlich, Quellenangabe (nicht maschinell verifiziert) | Bank of England | 3 min | `www.bankofengland.co.uk` | `news-boe` |
| [BBC News](https://www.bbc.com/news) | BBC News | frei | BBC: RSS für persönliche, nicht-kommerzielle Nutzung (BBC-Feed-Terms, nicht maschinell verifiziert) | BBC News | 3 min | `feeds.bbci.co.uk` | `news-bbc` |
| [DER SPIEGEL](https://www.spiegel.de) | DER SPIEGEL | frei | SPIEGEL-RSS: Link/Headline-Nutzung privat; Volltexte teils Paywall (nicht maschinell verifiziert) | DER SPIEGEL | 3 min | `www.spiegel.de` | `news-spiegel` |
| [Deutsche Welle](https://www.dw.com/de) | Deutsche Welle | frei | DW: RSS für nicht-kommerzielle Nutzung mit Quellenangabe (nicht maschinell verifiziert) | Deutsche Welle | 3 min | `rss.dw.com` | `news-dw` |
| [Deutschlandradio](https://www.deutschlandfunk.de) | Deutschlandradio | frei | Öffentlich-rechtlicher Rundfunk; Headlines+Link für private Anzeige üblich, Volltexte/Weiterverbreitung unzulässig (nicht maschinell verifiziert) | Deutschlandradio | 3 min | `www.deutschlandfunk.de` | `news-dlf` |
| [EC JRC / UN](https://www.gdacs.org) | EC JRC / UN | frei | GDACS: frei nutzbar mit Quellenangabe (nicht maschinell verifiziert) | EC JRC / UN | 3 min | `www.gdacs.org` | `news-gdacs` |
| Eigene Feeds | – | frei | Es gelten die Bedingungen des jeweiligen Anbieters. | Jeweiliger Anbieter | 3 min | – | `news-custom` |
| [ESA](https://www.esa.int) | ESA | frei | ESA: Nutzung mit Quellenangabe (ESA-Terms nicht maschinell verifiziert) | ESA | 3 min | `www.esa.int` | `news-esa` |
| [ESO](https://www.eso.org) | ESO | frei | ESO: CC BY 4.0 für Texte laut Site (nicht maschinell verifiziert) | ESO | 3 min | `www.eso.org` | `news-eso` |
| [Euronews](https://www.euronews.com) | Euronews | frei | Öffentlicher Feed; nur Headline/Teaser + Link zur Quelle anzeigen, private nicht-kommerzielle Nutzung (Site-Terms nicht maschinell verifiziert) | Euronews | 3 min | `de.euronews.com`<br>`www.euronews.com` | `news-euronews` |
| [Europäische Kommission](https://ec.europa.eu/commission/presscorner) | Europäische Kommission | frei | EU: Weiterverwendung mit Quellenangabe (Beschluss 2011/833/EU) | Europäische Kommission | 3 min | `ec.europa.eu` | `news-eu-commission` |
| [Europäische Zentralbank](https://www.ecb.europa.eu) | Europäische Zentralbank | frei | EZB: Vervielfältigung mit Quellenangabe erlaubt | Europäische Zentralbank | 3 min | `www.ecb.europa.eu` | `news-ecb` |
| [Eurostat](https://ec.europa.eu/eurostat) | Eurostat | frei | Eurostat: CC BY 4.0; Feed hat 1622 Items (nur neueste N nutzen) | Eurostat | 3 min | `ec.europa.eu` | `news-eurostat` |
| [Federal Reserve](https://www.federalreserve.gov) | Federal Reserve | frei | US-Gov, gemeinfrei | Federal Reserve | 3 min | `www.federalreserve.gov` | `news-fed` |
| [France 24](https://www.france24.com) | France 24 | frei | Öffentlicher Feed; nur Headline/Teaser + Link zur Quelle anzeigen, private nicht-kommerzielle Nutzung (Site-Terms nicht maschinell verifiziert) | France 24 | 3 min | `www.france24.com` | `news-france24` |
| [GDELT DOC 2.0](https://www.gdeltproject.org/) | The GDELT Project | frei | GDELT: freie Nutzung und Weitergabe mit Quellenangabe (Angabe des Anbieters, nicht geprüft) | Data: The GDELT Project (gdeltproject.org) | 15 min | `api.gdeltproject.org` | `gdelt-doc` |
| [heise medien](https://www.heise.de) | heise medien | frei | heise-Atom: private Nutzung/Headline+Link (nicht maschinell verifiziert) | heise medien | 3 min | `www.heise.de` | `news-heise` |
| [hr](https://www.hessenschau.de) | hr | frei | Öffentlich-rechtlicher Rundfunk; Headlines+Link für private Anzeige üblich, Volltexte/Weiterverbreitung unzulässig (nicht maschinell verifiziert) | hr | 3 min | `www.hessenschau.de` | `news-hr` |
| [IAEA](https://www.iaea.org) | IAEA | frei | Öffentlicher Feed; nur Headline/Teaser + Link zur Quelle anzeigen, private nicht-kommerzielle Nutzung (Site-Terms nicht maschinell verifiziert) | IAEA | 3 min | `www.iaea.org` | `news-iaea` |
| [International Crisis Group](https://www.crisisgroup.org) | International Crisis Group | frei | ICG: nur Teaser+Link, Weiterverwendung Rechte beachten | International Crisis Group | 3 min | `www.crisisgroup.org` | `news-crisisgroup` |
| [Madsack/KN](https://www.kn-online.de) | Madsack/KN | frei | Regionalzeitung; nur Headline+Link (nicht maschinell verifiziert) | Madsack/KN | 3 min | `www.kn-online.de` | `news-kn` |
| [MDR](https://www.mdr.de) | MDR | frei | Öffentlich-rechtlicher Rundfunk; Headlines+Link für private Anzeige üblich, Volltexte/Weiterverbreitung unzulässig (nicht maschinell verifiziert) | MDR | 3 min | `www.mdr.de` | `news-mdr` |
| [NASA](https://www.nasa.gov) | NASA | frei | NASA-Inhalte meist gemeinfrei (US-Gov), Medien-Richtlinien beachten | NASA | 3 min | `science.nasa.gov`<br>`www.nasa.gov` | `news-nasa` |
| [NDR](https://www.ndr.de) | NDR | frei | Öffentlich-rechtlicher Rundfunk; Headlines+Link für private Anzeige üblich, Volltexte/Weiterverbreitung unzulässig (nicht maschinell verifiziert) | NDR | 3 min | `www.ndr.de` | `news-ndr` |
| [NPR](https://www.npr.org) | NPR | frei | NPR RSS: nicht-kommerzielle Nutzung (nicht maschinell verifiziert) | NPR | 3 min | `feeds.npr.org` | `news-npr` |
| [Presseportal (Polizei und Feuerwehr)](https://www.presseportal.de/polizei) | Presseportal | frei | Presseportal/news aktuell: RSS für Redaktionen/private Info; Polizei-/Feuerwehr-Meldungen sind Pressemitteilungen der Behörden, Weiterverwendung mit Quellenangabe (ots-Terms nicht maschinell verifiziert) | Presseportal (Polizei und Feuerwehr) | 3 min | `www.presseportal.de` | `news-presseportal` |
| [Rat der EU](https://www.consilium.europa.eu) | Rat der EU | frei | EU: Weiterverwendung mit Quellenangabe | Rat der EU | 3 min | `www.consilium.europa.eu` | `news-eu-council` |
| [rbb](https://www.rbb24.de) | rbb | frei | Öffentlich-rechtlicher Rundfunk; Headlines+Link für private Anzeige üblich, Volltexte/Weiterverbreitung unzulässig (nicht maschinell verifiziert) | rbb | 3 min | `www.rbb24.de` | `news-rbb` |
| [Schleswig-Holsteinischer Zeitungsverlag](https://www.shz.de) | Schleswig-Holsteinischer Zeitungsverlag | frei | Regionalzeitung; nur Headline+Link, ggf. Paywall-Artikel (nicht maschinell verifiziert) | Schleswig-Holsteinischer Zeitungsverlag | 3 min | `www.shz.de` | `news-shz` |
| [Sky News](https://news.sky.com/world) | Sky News | frei | Öffentlicher Feed; nur Headline/Teaser + Link zur Quelle anzeigen, private nicht-kommerzielle Nutzung (Site-Terms nicht maschinell verifiziert) | Sky News | 3 min | `feeds.skynews.com` | `news-sky` |
| [SWR](https://www.swr.de/swraktuell) | SWR | frei | Öffentlich-rechtlicher Rundfunk; Headlines+Link für private Anzeige üblich, Volltexte/Weiterverbreitung unzulässig (nicht maschinell verifiziert) | SWR | 3 min | `www.swr.de` | `news-swr` |
| [tagesschau.de](https://www.tagesschau.de) | ARD-aktuell / tagesschau.de | frei | Tagesschau/ARD-aktuell: RSS für private, nicht-kommerzielle Nutzung mit Quellenangabe und Link; Inhalte nicht weiterverbreiten (AGB der Seite vor Produktivnutzung prüfen; nicht maschinell verifiziert) | tagesschau.de | 3 min | `www.tagesschau.de` | `news-tagesschau` |
| [The Guardian](https://www.theguardian.com/world) | The Guardian | frei | Guardian RSS: nur Headline+Link, nicht-kommerziell (Terms nicht maschinell verifiziert) | The Guardian | 3 min | `www.theguardian.com` | `news-guardian` |
| [The New York Times](https://www.nytimes.com/section/world) | The New York Times | frei | NYT RSS: nur Headline/Teaser+Link, persönliche Nutzung (nicht maschinell verifiziert) | The New York Times | 3 min | `rss.nytimes.com` | `news-nyt` |
| [The Washington Post](https://www.washingtonpost.com/world) | The Washington Post | frei | Öffentlicher Feed; nur Headline/Teaser + Link zur Quelle anzeigen, private nicht-kommerzielle Nutzung (Site-Terms nicht maschinell verifiziert) | The Washington Post | 3 min | `feeds.washingtonpost.com` | `news-wapo` |
| [UK FCDO](https://www.gov.uk/government/organisations/foreign-commonwealth-development-office) | UK FCDO | frei | Open Government Licence v3.0 | UK FCDO | 3 min | `www.gov.uk` | `news-uk-fcdo` |
| [UK MoD](https://www.gov.uk/government/organisations/ministry-of-defence) | UK MoD | frei | Open Government Licence v3.0 | UK MoD | 3 min | `www.gov.uk` | `news-uk-mod` |
| [United Nations](https://news.un.org) | United Nations | frei | UN News: frei nutzbar mit Quellenangabe, nicht kommerziell (UN-Terms nicht maschinell verifiziert); Server liefert gzip, auch ohne Accept-Encoding | United Nations | 3 min | `news.un.org`<br>`press.un.org` | `news-un` |
| [USGS](https://earthquake.usgs.gov) | USGS | frei | US-Gov, gemeinfrei | USGS | 3 min | `earthquake.usgs.gov` | `news-usgs` |
| [WDR](https://www1.wdr.de/nachrichten) | WDR | frei | Öffentlich-rechtlicher Rundfunk; Headlines+Link für private Anzeige üblich, Volltexte/Weiterverbreitung unzulässig (nicht maschinell verifiziert) | WDR | 3 min | `www1.wdr.de` | `news-wdr` |
| [World Trade Organization](https://www.wto.org) | World Trade Organization | frei | WTO: Quellenangabe (nicht maschinell verifiziert) | World Trade Organization | 3 min | `www.wto.org` | `news-wto` |
| [ZDF](https://www.zdfheute.de) | ZDF | frei | Öffentlich-rechtlicher Rundfunk; Headlines+Link für private Anzeige üblich, Volltexte/Weiterverbreitung unzulässig (nicht maschinell verifiziert) | ZDF | 3 min | `www.zdf.de`<br>`www.zdfheute.de` | `news-zdf` |
| [ZEIT ONLINE](https://www.zeit.de) | ZEIT ONLINE | frei | ZEIT-Newsfeed: Headline+Teaser+Link, privat (nicht maschinell verifiziert) | ZEIT ONLINE | 3 min | `newsfeed.zeit.de` | `news-zeit` |

### Ereignisse und Lage (6)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [GDACS](https://www.gdacs.org/) | Europäische Kommission (JRC) / UN OCHA | frei | Frei mit Quellenangabe | GDACS (EC JRC / UN OCHA) | 15 min | `www.gdacs.org` | `gdacs` |
| [GDELT Events (Export)](https://www.gdeltproject.org/) | The GDELT Project | frei | GDELT: freie Nutzung und Weitergabe mit Quellenangabe (Angabe des Anbieters, nicht geprüft) | Data: The GDELT Project (gdeltproject.org) | 15 min | `data.gdeltproject.org` | `gdelt-events` |
| [GDELT GKG 1.0 (GeoJSON)](https://www.gdeltproject.org/) | The GDELT Project | frei, Standard aus | GDELT: freie Nutzung und Weitergabe mit Quellenangabe (Angabe des Anbieters, nicht geprüft) | Data: The GDELT Project (gdeltproject.org) | 1 h | `api.gdeltproject.org` | `gdelt-gkg` |
| [NINA-Warnungen](https://warnung.bund.de/) | Bundesamt für Bevölkerungsschutz und Katastrophenhilfe | frei | Datenlizenz Deutschland – Namensnennung 2.0 | Quelle: BBK / NINA, LHP | 5 min | `warnung.bund.de` | `nina` |
| [US Travel Advisories](https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories.html) | U.S. Department of State | frei | Public Domain (US Government) | U.S. Department of State, travel.state.gov | 6 h | `cadataapi.state.gov` | `us-travel` |
| [Versammlungen Berlin](https://www.berlin.de/polizei/service/versammlungsbehoerde/versammlungen-aufzuege/) | Polizei Berlin, Versammlungsbehörde | frei | Land Berlin; Lizenz in der Antwort nicht genannt (vermutlich Datenlizenz Deutschland, nicht geprüft) | Quelle: Polizei Berlin, Versammlungsbehörde | 6 h | `www.berlin.de` | `berlin-versammlungen` |

### Konflikte (8)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [ACLED](https://acleddata.com/) | Armed Conflict Location & Event Data | Schlüssel (`acled`), Standard aus | ACLED-Nutzungsbedingungen (Konto erforderlich) ([Bedingungen](https://acleddata.com/terms-of-use/)) | Armed Conflict Location & Event Data Project (ACLED); acleddata.com | 1 Tag | `acleddata.com` | `acled` |
| [Humanitarian Data Exchange](https://data.humdata.org/) | UN OCHA (HDX) | frei | Je Datensatz verschieden (steht am Eintrag) | Humanitarian Data Exchange (UN OCHA) und die jeweilige Organisation | 1 Tag | `data.humdata.org` | `hdx` |
| [ReliefWeb API](https://reliefweb.int/) | UN OCHA ReliefWeb | Schlüssel (`reliefweb_appname`), Standard aus | Bedingungen von ReliefWeb; Inhalte gehören den jeweiligen Organisationen ([Bedingungen](https://reliefweb.int/terms-conditions)) | ReliefWeb (UN OCHA) und die jeweilige Organisation | 1 h | `api.reliefweb.int` | `reliefweb` |
| [UCDP API](https://ucdp.uu.se/apidocs/) | Uppsala Conflict Data Program | Schlüssel (`ucdp`), Standard aus | CC BY 4.0 | UCDP Georeferenced Event Dataset, CC BY 4.0 | 1 Tag | `ucdpapi.pcr.uu.se` | `ucdp-api` |
| [UCDP Candidate Events](https://ucdp.uu.se/) | Uppsala Conflict Data Program | frei | CC BY 4.0 | UCDP Candidate Events Dataset (Uppsala Conflict Data Program), CC BY 4.0 | 1 Tag | `ucdp.uu.se` | `ucdp` |
| [UNHCR Refugee Data](https://www.unhcr.org/refugee-statistics/) | UNHCR | frei | CC BY 4.0 (Angabe des Anbieters, nicht geprüft) | UNHCR Refugee Population Statistics Database | 1 Tag | `api.unhcr.org` | `unhcr` |
| [Wikidata (Konflikte, Missionen)](https://www.wikidata.org/) | Wikimedia Foundation / Wikidata-Gemeinschaft | frei | CC0 1.0 | Wikidata (CC0) | 1 Tag | `query.wikidata.org` | `conflict-wikidata` |
| [Wikipedia (Hintergrund)](https://www.wikipedia.org/) | Wikimedia Foundation | frei | CC BY-SA 4.0 | Wikipedia, CC BY-SA 4.0 | 1 Tag | `en.wikipedia.org` | `conflict-wikipedia` |

### Natur und Umwelt (8)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [BfS ODL-Messnetz](https://odlinfo.bfs.de/) | Bundesamt für Strahlenschutz | frei | Datenlizenz Deutschland – Namensnennung 2.0 | Quelle: Bundesamt für Strahlenschutz (BfS), www.imis.bfs.de | 1 h | `www.imis.bfs.de` | `bfs-odl` |
| [Global Volcanism Program](https://volcano.si.edu/reports_weekly.cfm) | Smithsonian Institution / USGS | frei | Frei mit Quellenangabe | Global Volcanism Program, Smithsonian Institution | 6 h | `volcano.si.edu` | `gvp` |
| [NASA EONET](https://eonet.gsfc.nasa.gov/) | NASA Earth Observatory | frei | Public Domain (NASA) | NASA EONET | 30 min | `eonet.gsfc.nasa.gov` | `eonet` |
| [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) | NASA LANCE | frei | NASA Open Data | NASA FIRMS | 1 h | `firms.modaps.eosdis.nasa.gov` | `firms` |
| [NOAA Tsunami Warning Centers](https://www.tsunami.gov/) | NOAA / National Weather Service | frei | Public Domain (US Government) | NOAA/NWS Tsunami Warning Centers | 5 min | `www.tsunami.gov` | `noaa-tsunami` |
| [PEGELONLINE](https://www.pegelonline.wsv.de/) | Wasserstraßen- und Schifffahrtsverwaltung des Bundes | frei | GeoNutzV | Quelle: Wasserstraßen- und Schifffahrtsverwaltung des Bundes (WSV), www.pegelonline.wsv.de | 15 min | `www.pegelonline.wsv.de` | `pegelonline` |
| [UBA-Luftdaten](https://www.umweltbundesamt.de/daten/luft/luftdaten) | Umweltbundesamt und Messnetze der Länder | frei | Datenlizenz Deutschland – Namensnennung 2.0 | Umweltbundesamt, Datenquelle: Zuständige Landesbehörden und UBA | 30 min | `luftdaten.umweltbundesamt.de` | `uba-air` |
| [USGS Earthquake Hazards Program](https://earthquake.usgs.gov/) | U.S. Geological Survey | frei | Public Domain (US Government) | USGS | 2 min | `earthquake.usgs.gov` | `usgs` |

### Wetter (6)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [DWD-Niederschlagsradar](https://www.dwd.de/DE/leistungen/radarprodukte/radarprodukte.html) | Deutscher Wetterdienst | frei | GeoNutzV | Quelle: Deutscher Wetterdienst | 5 min | `maps.dwd.de` | `dwd-radar` |
| [DWD-Wetterwarnungen](https://www.dwd.de/DE/wetter/warnungen/warnWetter_node.html) | Deutscher Wetterdienst | frei | GeoNutzV | Quelle: Deutscher Wetterdienst | 5 min | `maps.dwd.de`<br>`www.dwd.de` | `dwd-warnings` |
| [NASA GIBS](https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api) | NASA EOSDIS | frei | NASA Open Data | NASA EOSDIS GIBS / Worldview | 6 h | `gibs.earthdata.nasa.gov` | `gibs` |
| [National Hurricane Center](https://www.nhc.noaa.gov/) | NOAA | frei | Public Domain (US Government) | NOAA National Hurricane Center | 30 min | `www.nhc.noaa.gov` | `nhc` |
| [Open-Meteo](https://open-meteo.com/) | Open-Meteo.com | frei | CC BY 4.0, nur nichtkommerziell ([Bedingungen](https://open-meteo.com/en/terms)) | Weather data by Open-Meteo.com | 30 min; höchstens 200 Abrufe/Tag | `api.open-meteo.com` | `open-meteo` |
| [RainViewer](https://www.rainviewer.com/) | RainViewer | frei | Frei für private Nutzung, ohne Zusage | Weather data by RainViewer | 10 min | `api.rainviewer.com` | `rainviewer` |

### Luftfahrt (9)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [adsb.lol](https://www.adsb.lol/) | adsb.lol (Gemeinschaftsnetz von Empfängern) | frei; optional `adsblol` | ODbL 1.0 ([Bedingungen](https://www.adsb.lol/docs/open-data/api/)) | Flugdaten: adsb.lol, ODbL 1.0 | 30 s; höchstens 500 Abrufe/Tag | `api.adsb.lol` | `adsblol` |
| [adsbdb](https://www.adsbdb.com/) | adsbdb.com | frei | Keine Datenlizenz genannt; nur Anzeige | Stammdaten und Routen: adsbdb.com | 1 Tag | `api.adsbdb.com` | `adsbdb` |
| [Aviation Weather Center](https://aviationweather.gov/) | NOAA / National Weather Service | frei | Public Domain (US Government) | NOAA/NWS Aviation Weather Center | 10 min | `aviationweather.gov` | `aviationweather` |
| [EASA Conflict Zone Information Bulletins](https://www.easa.europa.eu/en/domains/air-operations/czibs) | European Union Aviation Safety Agency | frei | EASA, Urheberrecht; übernommen werden nur Fakten (Nummer, Gebiet, Daten) | European Union Aviation Safety Agency (EASA) | 1 Tag | `www.easa.europa.eu` | `easa-czib` |
| [FAA NAS Status](https://nasstatus.faa.gov/) | Federal Aviation Administration | frei | Public Domain (US Government) | FAA National Airspace System Status | 5 min | `nasstatus.faa.gov` | `faa-nas` |
| [hexdb.io](https://hexdb.io/) | hexdb.io | frei | Keine Datenlizenz genannt; nur Anzeige | Stammdaten: hexdb.io | 1 Tag | `hexdb.io` | `hexdb` |
| [OpenSky Network](https://opensky-network.org/) | OpenSky Network Association | Schlüssel (`opensky_id`, `opensky_secret`), Standard aus | OpenSky Terms of Use (nicht kommerziell) ([Bedingungen](https://opensky-network.org/about/terms-of-use)) | The OpenSky Network, https://opensky-network.org | 30 s; höchstens 4.000 Abrufe/Tag | `auth.opensky-network.org`<br>`opensky-network.org` | `opensky` |
| [OurAirports](https://ourairports.com/) | OurAirports (David Megginson) | frei | Public Domain | OurAirports (ourairports.com) | 1 Woche | `davidmegginson.github.io (/ourairports-data/)` | `ourairports` |
| [Wikidata (Militärflugplätze)](https://www.wikidata.org/wiki/Q695850) | Wikidata-Gemeinschaft (Wikimedia Foundation) | frei | CC0 1.0 ([Bedingungen](https://www.wikidata.org/wiki/Wikidata:Licensing)) | Wikidata (CC0) | 1 Woche | `query.wikidata.org` | `wikidata-airbases` |

### Schifffahrt (8)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [Digitraffic Hafenverzeichnis](https://www.digitraffic.fi/en/marine-traffic/) | Fintraffic (Finnland) | frei | CC BY 4.0 | Quelle: Fintraffic / digitraffic.fi, Lizenz CC BY 4.0 | 1 Woche | `meri.digitraffic.fi` | `digitraffic-ports` |
| [Digitraffic Marine (AIS)](https://www.digitraffic.fi/en/marine-traffic/) | Fintraffic (Finnland) | frei | CC BY 4.0 | Quelle: Fintraffic / digitraffic.fi, Lizenz CC BY 4.0 | 1 min | `meri.digitraffic.fi` | `digitraffic-ais` |
| [EMODnet Human Activities](https://emodnet.ec.europa.eu/en/human-activities) | European Marine Observation and Data Network (EMODnet), Europäische Kommission | frei | CC BY 4.0 | EMODnet Human Activities (CC BY 4.0) | 1 Woche | `ows.emodnet-humanactivities.eu (/wfs, /wms)` | `emodnet-human-activities` |
| [IMF PortWatch](https://portwatch.imf.org/) | Internationaler Währungsfonds und University of Oxford | frei | CC BY 4.0 (PortWatch-Bedingungen) | IMF PortWatch (portwatch.imf.org), University of Oxford | 1 Woche | `services9.arcgis.com (/weJ1QsnbMYJlCHdG/)` | `imf-portwatch` |
| [Open-Meteo Marine](https://open-meteo.com/en/docs/marine-weather-api) | Open-Meteo.com | frei | CC BY 4.0, nur nichtkommerziell ([Bedingungen](https://open-meteo.com/en/terms)) | Weather data by Open-Meteo.com | 1 h; höchstens 48 Abrufe/Tag | `marine-api.open-meteo.com` | `open-meteo-marine` |
| [OpenSeaMap Seezeichen](https://www.openseamap.org/) | OpenSeaMap | frei | ODbL | © OpenSeaMap contributors | 1 Tag | `tiles.openseamap.org` | `openseamap` |
| [VesselFinder (eigenes Fenster)](https://www.vesselfinder.com/) | VesselFinder | frei | Nutzungsbedingungen von VesselFinder (kostenlose, werbefinanzierte Karte) ([Bedingungen](https://www.vesselfinder.com/terms)) | Schiffskarte: VesselFinder | nur auf Abruf | `www.vesselfinder.com` | `vesselfinder-window` |
| [VesselFinder (Einbettung)](https://www.vesselfinder.com/) | VesselFinder | frei | Nutzungsbedingungen von VesselFinder (kostenlose, werbefinanzierte Einbettung) | Schiffskarte: VesselFinder | nur auf Abruf | `www.vesselfinder.com` | `vesselfinder-embed` |

### Webcams (22)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [Brennerautobahn A22 (Open Data Hub)](https://www.autobrennero.it/) | Autostrada del Brennero S.p.A. über NOI Techpark / Open Data Hub | frei | Liste CC0 (Open Data Hub); Bilder © Autostrada del Brennero ([Bedingungen](https://opendatahub.com/)) | Kameraliste CC0 über den Open Data Hub (Rechteinhaber Autostrada del Brennero); Bilder © Autostrada del Brennero S.p.A. | 1 Tag | `tourism.api.opendatahub.com (/v1/WebcamInfo)`<br>`www.autobrennero.it (/WebCamImg/)` | `a22-cams` |
| [Caltrans CCTV](https://cwwp2.dot.ca.gov/vm/streamlist.htm) | California Department of Transportation | frei | Öffentliche Daten ohne ausdrückliche offene Lizenz | Caltrans. Caltrans CCTV, öffentliche Verkehrsdaten ohne ausdrückliche offene Lizenz | 1 h | `cwwp2.dot.ca.gov (/data/)`<br>`wzmedia.dot.ca.gov` | `caltrans-cctv` |
| [CITA Autobahnkameras](https://www.cita.lu/) | CITA – Administration des ponts et chaussées (Luxemburg) | frei | Liste CC0; Bilder laut CITA frei einbindbar ([Bedingungen](https://www.cita.lu/en/faq.html)) | CITA (Administration des ponts et chaussées): Kameraliste CC0 (data.public.lu), Webcams laut FAQ ohne Einschränkung einbindbar | 1 Tag | `www.cita.lu (/kml/, /info_trafic/cameras/images/)` | `cita-cams` |
| [City of Calgary Traffic Cameras](https://www.calgary.ca/roads/traffic/cameras.html) | The City of Calgary | frei | Open Government Licence – City of Calgary ([Bedingungen](https://data.calgary.ca/stories/s/Open-Calgary-Terms-of-Use/u45n-7awa)) | Open Government Licence – City of Calgary (Open Calgary, Datensatz Traffic Cameras). Contains information licensed under the Open Government Licence – City of Calgary | 1 Tag | `data.calgary.ca (/resource/k7p9-kppz.json)`<br>`trafficcam.calgary.ca` | `calgary-cams` |
| [City of Toronto Traffic Cameras](https://www.toronto.ca/) | City of Toronto | frei | Open Government Licence – Toronto ([Bedingungen](https://www.toronto.ca/city-government/data-research-maps/open-data/open-data-licence/)) | Contains information licensed under the Open Government Licence – Toronto | 1 Tag | `ckan0.cf.opendata.inter.prod-toronto.ca (/datastore/dump/)`<br>`opendata.toronto.ca (/transportation/tmc/rescucameraimages/)` | `toronto-cams` |
| [DGT Kameras (DATEX II)](https://infocar.dgt.es/etraffic/) | Dirección General de Tráfico (Spanien) | frei | CC BY (Punto de Acceso Nacional) ([Bedingungen](https://www.dgt.es/contenido/aviso-legal/)) | CC BY – Dirección General de Tráfico (DGT), Punto de Acceso Nacional | 1 Tag | `etraffic.dgt.es (/camarasEtraffic/)`<br>`nap.dgt.es (/datex2/)` | `dgt-cams` |
| [Digitraffic Straßenkameras](https://www.digitraffic.fi/) | Fintraffic | frei | CC BY 4.0 | Quelle: Fintraffic / digitraffic.fi, CC BY 4.0 | 10 min | `tie.digitraffic.fi`<br>`weathercam.digitraffic.fi` | `digitraffic-cams` |
| [DriveBC Highway Cams](https://www.drivebc.ca/) | Province of British Columbia (DriveBC) | frei | Open Government Licence – British Columbia ([Bedingungen](https://www2.gov.bc.ca/gov/content/data/policy-standards/data-policies/open-data/open-government-licence-bc)) | DriveBC. Contains information licensed under the Open Government Licence – British Columbia | 10 min | `www.drivebc.ca (/api/webcams/, /images/)` | `drivebc-cams` |
| [foto-webcam.eu](https://www.foto-webcam.eu/) | foto-webcam.eu (Gerhard Keuschnig, Florian Radlherr) | frei | Einbindung je Kamera erlaubt (Webcam-Infos); keine offene Lizenz ([Bedingungen](https://www.foto-webcam.eu/impressum/)) | Bilder: www.foto-webcam.eu. foto-webcam.eu: Live-Einbindung erlaubt, wenn ein Klick auf das Bild die Kameraseite öffnet; 16:9, nicht strecken oder beschneiden; Quelle www.foto-webcam.eu als Link | 10 min | `www.foto-webcam.eu (/webcam/)` | `foto-webcam` |
| [Hamburg Webcam (Nikolaifleet)](https://www.hamburg-webcam.com/) | TRAVANTO Ferienwohnungen GmbH | frei | Einbindung privat und gewerblich erlaubt, nur mit Link auf hamburg-webcam.com ([Bedingungen](https://www.hamburg-webcam.com/hamburg-webcam-auf-der-eigenen-homepage.html)) | Hamburg Webcam – hamburg-webcam.com | 1 min | `www.hamburg-webcam.com (/webcam/images/)` | `hamburg-webcam` |
| [Illinois DOT Gateway Traffic Cameras](https://travelmidwest.com/) | Illinois Department of Transportation | frei | CC BY-SA 2.0 ([Bedingungen](https://creativecommons.org/licenses/by-sa/2.0/)) | CC BY-SA 2.0 – Illinois Department of Transportation (Gateway Traveler Information System) | 10 min | `cctv.travelmidwest.com (/snapshots/)`<br>`services2.arcgis.com (/aIrBD8yn1TDTEXoz/arcgis/rest/services/TrafficCamerasTM_Public/)` | `idot-cams` |
| [Kameraverweise (nur extern)](https://www.luebeck-tourismus.de/service/webcam-und-wetter) | Betreiber laut Kamera | frei | Keine Einbettung; nur Verweis | Betreiber laut Kamera | nur auf Abruf | – | `webcam-links` |
| [Servei Català de Trànsit, Kameras](https://transit.gencat.cat/) | Generalitat de Catalunya, Servei Català de Trànsit | frei | Llicència oberta d'ús d'informació – Catalunya ([Bedingungen](https://web.gencat.cat/ca/generalitat/dades-indicadors/dades-obertes/llicencies)) | Llicència oberta d'ús d'informació – Catalunya (Servei Català de Trànsit); gilt nicht für einzelne Bildinhalte | 1 Tag | `mct.gencat.cat (/mct2bo/)`<br>`www.gencat.cat (/transit/opendata/)` | `sct-cams` |
| [SkylineWebcams](https://www.skylinewebcams.com/de/webcam/deutschland.html) | VisioRay S.r.l. (SkylineWebcams) | frei | SkylineWebcams – nicht-kommerzielle Nutzung inkl. Objekterkennung mit schriftlicher Erlaubnis des Anbieters (19.12.2026) ([Bedingungen](https://www.skylinewebcams.com/de/terms-of-use.html)) | SkylineWebcams | 2 min | `embed.skylinewebcams.com (/img/)` | `skylinewebcams` |
| [Statens vegvesen Webkamera](https://www.vegvesen.no/trafikk/) | Statens vegvesen (Norwegen) | frei | NLOD 2.0 ([Bedingungen](https://data.norge.no/nlod/en/2.0)) | Inneholder data under norsk lisens for offentlige data (NLOD) tilgjengeliggjort av Statens vegvesen | 6 h | `kamera.atlas.vegvesen.no (/api/images/)`<br>`ogckart-sn1.atlas.vegvesen.no (/ows)` | `vegvesen-cams` |
| [TfL JamCams](https://tfl.gov.uk/) | Transport for London | frei | TfL Open Data | Powered by TfL Open Data | 10 min | `api.tfl.gov.uk`<br>`s3-eu-west-1.amazonaws.com (/jamcams.tfl.gov.uk/)` | `tfl-jamcams` |
| [USGS HIVIS Pegelkameras](https://apps.usgs.gov/hivis/) | U.S. Geological Survey | frei | U.S. Public Domain ([Bedingungen](https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits)) | U.S. Public Domain – U.S. Geological Survey (HIVIS / NIMS). Credit: U.S. Geological Survey | 15 min | `api.waterdata.usgs.gov (/nims/v0/cameras)`<br>`usgs-nims-images.s3.amazonaws.com (/720/)` | `usgs-hivis` |
| [Vegagerðin Vefmyndavélar](https://umferdin.is/) | Icelandic Road and Coastal Administration (Vegagerðin) | frei | CC BY 4.0 ([Bedingungen](https://www.vegagerdin.is/vegagerdin/gagnasafn/vefthjonustur/terms-and-conditions)) | CC BY 4.0 – Icelandic Road and Coastal Administration (Vegagerðin), Vefmyndavélar; Abrufzeit steht je Kamera | 6 h | `gagnaveita.vegagerdin.is (/api/vefmyndavelar2014_1)`<br>`www.vegagerdin.is (/vgdata/vefmyndavelar/)` | `vegagerdin-cams` |
| [Webcams Stadt Bretten](https://www.bretten.de/stadt-rathaus-verwaltung/webcams-marktplatz-und-pfeiferturm) | Stadt Bretten | frei | CC BY 4.0 (Open Data Baden-Württemberg) | Stadt Bretten, CC BY 4.0 | 10 min | `www.bretten.de (/sites/default/files/Webcm_Mark/, /sites/default/files/Webcm_Pfeif/)` | `bretten-webcams` |
| [Windy Webcams](https://www.windy.com/webcams) | Windyty SE | Schlüssel (`windy`), Standard aus | Windy Webcams API Terms; keine Objekterkennung ([Bedingungen](https://api.windy.com/webcams/terms)) | Webcams provided by windy.com — add a webcam | 8 min | `api.windy.com` | `windy` |
| [WSDOT Traffic Cameras](https://wsdot.com/travel/real-time/map/) | Washington State Department of Transportation | frei | Keine offene Lizenz (öffentliche Verkehrsinformation) ([Bedingungen](https://wsdot.wa.gov/about/policies/travel-information-disclaimer)) | WSDOT Travel Center: öffentliche Verkehrsinformation ohne offene Lizenz (Travel information disclaimer) | 1 h | `data.wsdot.wa.gov (/mobile/Cameras.json)`<br>`images.wsdot.wa.gov` | `wsdot-cams` |
| [YouTube-Player](https://www.youtube.com/) | Google Ireland Ltd. | frei | YouTube-Nutzungsbedingungen; Rechte bei den Betreibern ([Bedingungen](https://www.youtube.com/t/terms)) | YouTube | 6 h | `i.ytimg.com (/vi/)`<br>`www.youtube.com` | `youtube` |

### Live-TV und Radio (8)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [Al Jazeera English](https://www.aljazeera.com/live) | Al Jazeera Media Network | frei | Alle Rechte beim Sender; nur private Wiedergabe, keine Weiterverbreitung | Al Jazeera Media Network | nur auf Abruf | `live-hls-apps-aje-fa.getaj.net` | `tv-aljazeera-en` |
| [Das Erste](https://www.ardmediathek.de/live) | ARD | frei | Alle Rechte beim Sender; nur private Wiedergabe, keine Weiterverbreitung | ARD | nur auf Abruf | `daserste-live.ard-mcdn.de` | `tv-ard-daserste` |
| [DW News](https://www.dw.com/en/live-tv/s-100825) | Deutsche Welle | frei | Alle Rechte beim Sender; nur private Wiedergabe, keine Weiterverbreitung | Deutsche Welle | nur auf Abruf | `dwamdstream102.akamaized.net` | `tv-dw-en` |
| [France 24](https://www.france24.com/en/live) | France Médias Monde | frei | Alle Rechte beim Sender; nur private Wiedergabe, keine Weiterverbreitung | France Médias Monde | nur auf Abruf | `live.france24.com` | `tv-france24-en` |
| [NHK World Japan](https://www3.nhk.or.jp/nhkworld/en/live/) | NHK | frei | Alle Rechte beim Sender; nur private Wiedergabe, keine Weiterverbreitung | NHK | nur auf Abruf | `masterpl.hls.nhkworld.jp` | `tv-nhk-world` |
| [Radio Browser](https://www.radio-browser.info) | Radio Browser (Gemeinschaftsprojekt, radio-browser.info) | frei | frei nutzbar laut Betreiber (Verzeichnisdaten); Programme: Rechte der Sender | Radio Browser (radio-browser.info) und der jeweilige Sender | 6 h | `*.api.radio-browser.info (/json)` | `radio-browser` |
| [tagesschau24](https://www.tagesschau.de/multimedia/livestreams/livestream-tagesschau24-100.html) | ARD | frei | Alle Rechte beim Sender; nur private Wiedergabe, keine Weiterverbreitung | ARD | nur auf Abruf | `tagesschau.akamaized.net` | `tv-tagesschau24` |
| [ZDF](https://www.zdf.de/play/live-tv/sender/zdf-live-beitrag-100) | ZDF | frei | Alle Rechte beim Sender; nur private Wiedergabe, keine Weiterverbreitung | ZDF | nur auf Abruf | `zdf-hls-15.akamaized.net` | `tv-zdf` |

### Wirtschaft (10)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [Eurostat](https://ec.europa.eu/eurostat) | Statistisches Amt der Europäischen Union | frei | CC BY 4.0 ([Bedingungen](https://ec.europa.eu/eurostat/about-us/policies/copyright)) | Quelle: Eurostat (prc_hicp_minr), CC BY 4.0 | 1 Tag | `ec.europa.eu` | `eurostat` |
| [EZB-Datenportal](https://data.ecb.europa.eu/) | Europäische Zentralbank | frei | Freie Weiterverwendung mit Quellenangabe (EZB) ([Bedingungen](https://www.ecb.europa.eu/services/disclaimer/html/index.en.html)) | Quelle: Europäische Zentralbank (EZB-Datenportal) | 3 h | `data-api.ecb.europa.eu` | `ecb-data` |
| [Frankfurter](https://frankfurter.dev/) | Frankfurter (Open Source, Daten der EZB) | frei | Open Source (MIT); Daten der EZB mit Quellenangabe | Kurse: Europäische Zentralbank, über frankfurter.dev | 3 h | `api.frankfurter.dev` | `frankfurter` |
| [FRED (CSV)](https://fred.stlouisfed.org/) | Federal Reserve Bank of St. Louis | frei | FRED-Nutzungsbedingungen; Reihen mit Rechten Dritter (S&P Dow Jones Indices, Nasdaq, Nikkei) nur persönlich und nichtkommerziell ([Bedingungen](https://fred.stlouisfed.org/legal/)) | Quelle: FRED, Federal Reserve Bank of St. Louis | 3 h | `fred.stlouisfed.org` | `fred` |
| [FRED API](https://fred.stlouisfed.org/docs/api/api_key.html) | Federal Reserve Bank of St. Louis | Schlüssel (`fred`), Standard aus | FRED-API-Nutzungsbedingungen ([Bedingungen](https://fred.stlouisfed.org/legal/)) | Quelle: FRED, Federal Reserve Bank of St. Louis | 1 Tag | `api.stlouisfed.org` | `fred-api` |
| [IWF DataMapper](https://www.imf.org/external/datamapper/) | Internationaler Währungsfonds | frei | IWF-Nutzungsbedingungen (Wiederverwendung mit Quellenangabe) ([Bedingungen](https://www.imf.org/en/About/copyright-and-terms)) | Quelle: IWF, World Economic Outlook (DataMapper) | 1 Woche | `www.imf.org` | `imf-datamapper` |
| [Twelve Data](https://twelvedata.com/) | Twelve Data | Schlüssel (`twelvedata`), Standard aus | Nutzungsbedingungen von Twelve Data ([Bedingungen](https://twelvedata.com/terms)) | Daten: Twelve Data | 1 h; höchstens 800 Abrufe/Tag | `api.twelvedata.com` | `twelvedata` |
| [UN Comtrade (Vorschau)](https://comtradeplus.un.org/) | Vereinte Nationen, Statistikabteilung | frei | UN-Comtrade-Nutzungsbedingungen (frei mit Quellenangabe) ([Bedingungen](https://uncomtrade.org/docs/policy-on-use-and-dissemination/)) | Quelle: UN Comtrade Database, United Nations | 1 Woche | `comtradeapi.un.org` | `comtrade-preview` |
| [Weltbank Indikatoren](https://data.worldbank.org/) | Weltbank | frei | CC BY 4.0 ([Bedingungen](https://www.worldbank.org/en/about/legal/terms-of-use-for-datasets)) | Quelle: Weltbank, World Development Indicators (CC BY 4.0) | 1 Woche | `api.worldbank.org` | `worldbank` |
| [Weltbank Pink Sheet](https://www.worldbank.org/en/research/commodity-markets) | Weltbank (Commodity Markets) | frei | CC BY 4.0 (Weltbank) ([Bedingungen](https://www.worldbank.org/en/about/legal/terms-of-use-for-datasets)) | World Bank Commodity Price Data (The Pink Sheet), CC BY 4.0 | 1 Woche | `thedocs.worldbank.org`<br>`www.worldbank.org` | `worldbank-commodities` |

### Infrastruktur und Verkehr (8)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [Autobahn-API](https://verkehr.autobahn.de/) | Die Autobahn GmbH des Bundes | frei | Datenlizenz Deutschland – Namensnennung 2.0 (laut Portal, nicht erneut geprüft) | Die Autobahn GmbH des Bundes, verkehr.autobahn.de | 5 min | `verkehr.autobahn.de` | `autobahn` |
| [Cloudflare Radar](https://radar.cloudflare.com/outage-center) | Cloudflare | Schlüssel (`cloudflare`), Standard aus | CC BY-NC 4.0 (laut Cloudflare Radar) | Cloudflare Radar (CC BY-NC 4.0) | 15 min | `api.cloudflare.com` | `cloudflare-radar` |
| [Energy-Charts](https://www.energy-charts.info/) | Fraunhofer ISE | frei | CC BY 4.0 (je Antwort in license_info) | Energy-Charts, Fraunhofer ISE (CC BY 4.0); Preise: Bundesnetzagentur \| SMARD.de | 15 min | `api.energy-charts.info` | `energy-charts` |
| [ENTSO-E Transparency Platform](https://transparency.entsoe.eu/) | ENTSO-E | Schlüssel (`entsoe`), Standard aus | ENTSO-E-Nutzungsbedingungen (Wiederverwendung mit Quellenangabe) | ENTSO-E Transparency Platform | 1 h | `web-api.tp.entsoe.eu` | `entsoe` |
| [Global Power Plant Database](https://datasets.wri.org/dataset/globalpowerplantdatabase) | World Resources Institute | frei | CC BY 4.0 | World Resources Institute, Global Power Plant Database v1.3 (CC BY 4.0) | 30 Tage | `raw.githubusercontent.com (/wri/global-power-plant-database/)` | `wri-gppd` |
| [IODA](https://ioda.inetintel.cc.gatech.edu/) | Georgia Tech (Internet Intelligence Lab), CAIDA | frei | IODA-Bedingungen: nichtkommerzielle Nutzung mit Quellenangabe; © Georgia Tech Research Corporation ([Bedingungen](https://ioda.inetintel.cc.gatech.edu/about)) | IODA, Internet Intelligence Lab, Georgia Tech / CAIDA | 10 min | `api.ioda.inetintel.cc.gatech.edu` | `ioda` |
| [OpenRailwayMap](https://www.openrailwaymap.org/) | OpenRailwayMap | frei | Daten ODbL (OpenStreetMap), Kacheln CC BY-SA 2.0 | Daten © OpenStreetMap contributors, Kacheln: OpenRailwayMap (CC BY-SA 2.0) | 1 Tag | `tiles.openrailwaymap.org` | `openrailwaymap` |
| [SMARD](https://www.smard.de/) | Bundesnetzagentur | frei | CC BY 4.0 | Bundesnetzagentur \| SMARD.de (CC BY 4.0) | 1 h | `www.smard.de` | `smard` |

### Register und Verzeichnisse (11)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [data.europa.eu](https://data.europa.eu/) | Amt für Veröffentlichungen der Europäischen Union | frei | Je Datensatz verschieden (steht am Eintrag); Lizenz der Katalogmetadaten nicht geprüft | data.europa.eu und der jeweilige Herausgeber | 1 Tag | `data.europa.eu` | `data-europa` |
| [EU-Sanktionskarte](https://www.sanctionsmap.eu/) | Europäische Kommission (EU Sanctions Map) | frei | Weiterverwendung der EU mit Quellenangabe (nicht geprüft) | EU Sanctions Map (sanctionsmap.eu) | 1 Tag | `www.sanctionsmap.eu` | `eu-sanctionsmap` |
| [GLEIF (LEI-Register)](https://www.gleif.org/) | Global Legal Entity Identifier Foundation | frei | CC0 1.0 ([Bedingungen](https://www.gleif.org/en/meta/lei-data-terms-of-use)) | GLEIF, LEI-Daten (CC0) | 8 h | `api.gleif.org` | `gleif` |
| [GovData](https://www.govdata.de/) | GovData, Datenportal für Deutschland | frei | Je Datensatz verschieden (oft Datenlizenz Deutschland); steht am Eintrag | GovData (www.govdata.de) und die jeweilige datenhaltende Stelle | 1 Tag | `ckan.govdata.de` | `govdata` |
| [OFAC SDN-Liste](https://sanctionssearch.ofac.treas.gov/) | U.S. Department of the Treasury, OFAC | frei, Standard aus | Public Domain (US Government) | U.S. Treasury OFAC, SDN List | 1 Tag | `sanctionslistservice.ofac.treas.gov`<br>`wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com (/Published/)` | `ofac-sdn` |
| [OpenCorporates](https://opencorporates.com/) | OpenCorporates Ltd | Schlüssel (`opencorporates`), Standard aus | Bedingungen des Anbieters (laut Anbieter ODbL mit Namensnennung; nicht geprüft) | OpenCorporates (opencorporates.com) | 1 Tag | `api.opencorporates.com` | `opencorporates` |
| [OpenSanctions (Massendaten)](https://www.opensanctions.org/) | OpenSanctions.org | frei, Standard aus | CC BY-NC 4.0 (nur nicht kommerziell) | OpenSanctions.org | 1 Tag | `data.opensanctions.org` | `opensanctions` |
| [TED (Tenders Electronic Daily)](https://ted.europa.eu/) | Amt für Veröffentlichungen der Europäischen Union | frei | CC BY 4.0 (Weiterverwendung von EU-Daten) | TED, © Europäische Union | 1 Tag | `api.ted.europa.eu` | `ted` |
| [UN-Sanktionsliste](https://www.un.org/securitycouncil/content/un-sc-consolidated-list) | Sicherheitsrat der Vereinten Nationen | frei | Nutzungsbedingungen der UN, frei mit Quellenangabe (nicht geprüft) | United Nations Security Council Consolidated List | 1 Tag | `scsanctions.un.org`<br>`unsolprodfiles.blob.core.windows.net (/publiclegacyxmlfiles/)` | `un-sanctions` |
| [Wikidata](https://www.wikidata.org/) | Wikimedia Foundation / Wikidata-Gemeinschaft | frei | CC0 1.0 ([Bedingungen](https://foundation.wikimedia.org/wiki/Policy:User-Agent_policy)) | Wikidata (CC0) | 1 h | `www.wikidata.org` | `wikidata` |
| [Wikipedia (Objekthintergrund)](https://www.wikipedia.org/) | Wikimedia Foundation | frei | CC BY-SA 4.0 ([Bedingungen](https://foundation.wikimedia.org/wiki/Policy:User-Agent_policy)) | Wikipedia, CC BY-SA 4.0 | 1 Tag | `de.wikipedia.org` | `wikipedia` |

### Karten und Geodaten (14)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [basemap.de Web Vektor](https://basemap.de/) | Bundesamt für Kartographie und Geodäsie | frei | dl-de/by-2-0 ([Bedingungen](https://www.govdata.de/dl-de/by-2-0)) | © 2026 basemap.de / BKG, Datenquellen: © GeoBasis-DE | 1 Tag | `sgx.geodatenzentrum.de` | `basemapde` |
| [Geoapify](https://www.geoapify.com/) | Geoapify GmbH | Schlüssel (`geoapify`) | Geoapify-Nutzungsbedingungen; Daten ODbL 1.0 (OpenStreetMap) ([Bedingungen](https://www.geoapify.com/terms-and-conditions/)) | Powered by Geoapify · © OpenStreetMap-Mitwirkende, ODbL 1.0 | 1 Tag; höchstens 1.000 Abrufe/Tag | `api.geoapify.com` | `geoapify` |
| [Mapterhorn](https://mapterhorn.com/) | Mapterhorn | frei | Frei mit Quellenangabe ([Bedingungen](https://mapterhorn.com/attribution)) | © Mapterhorn (mapterhorn.com/attribution) | 1 Tag | `tiles.mapterhorn.com` | `mapterhorn` |
| [Nominatim](https://nominatim.org/) | OpenStreetMap Foundation | frei | ODbL 1.0 (OpenStreetMap) ([Bedingungen](https://operations.osmfoundation.org/policies/nominatim/)) | © OpenStreetMap-Mitwirkende, ODbL 1.0 | 1 Tag; höchstens 1.000 Abrufe/Tag | `nominatim.openstreetmap.org` | `nominatim` |
| [OpenFreeMap](https://openfreemap.org/) | OpenFreeMap | frei | ODbL (OpenStreetMap), CC BY 4.0 (OpenMapTiles-Schema) | OpenFreeMap © OpenMapTiles, Daten von OpenStreetMap | 1 Tag | `tiles.openfreemap.org` | `openfreemap` |
| [OpenTopoMap](https://opentopomap.org/) | OpenTopoMap | frei, Standard aus | CC BY-SA 3.0 (Darstellung), ODbL (Daten) | Kartendaten: © OpenStreetMap-Mitwirkende, SRTM \| Kartendarstellung: © OpenTopoMap (CC-BY-SA) | 1 Tag | `tile.opentopomap.org` | `opentopomap` |
| [Overpass API (dresel.systems, Europa)](https://ovp.dresel.systems/) | dresel.systems (ovp.dresel.systems) | frei | ODbL 1.0 (OpenStreetMap) ([Bedingungen](https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances)) | © OpenStreetMap-Mitwirkende, ODbL 1.0 | 1 Tag; höchstens 1.000 Abrufe/Tag | `ovp.dresel.systems (/api/interpreter)` | `overpass-dresel` |
| [Overpass API (FOSSGIS)](https://overpass-api.de/) | FOSSGIS e.V. (overpass-api.de) | frei | ODbL 1.0 (OpenStreetMap) ([Bedingungen](https://www.fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen/)) | © OpenStreetMap-Mitwirkende, ODbL 1.0 | 1 Tag; höchstens 1.000 Abrufe/Tag | `overpass-api.de (/api/interpreter)` | `overpass` |
| [Overpass API (Private.coffee)](https://overpass.private.coffee/) | Private.coffee (overpass.private.coffee) | frei | ODbL 1.0 (OpenStreetMap) ([Bedingungen](https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances)) | © OpenStreetMap-Mitwirkende, ODbL 1.0 | 1 Tag; höchstens 1.000 Abrufe/Tag | `overpass.private.coffee (/api/interpreter)` | `overpass-coffee` |
| [Overpass API (VK Maps)](https://maps.mail.ru/osm/tools/overpass/) | VK Maps (maps.mail.ru) | frei | ODbL 1.0 (OpenStreetMap) ([Bedingungen](https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances)) | © OpenStreetMap-Mitwirkende, ODbL 1.0 | 1 Tag; höchstens 1.000 Abrufe/Tag | `maps.mail.ru (/osm/tools/overpass/api/interpreter)` | `overpass-vk` |
| [Photon](https://photon.komoot.io/) | komoot GmbH | frei | ODbL 1.0 (OpenStreetMap) | Photon (komoot) · © OpenStreetMap-Mitwirkende, ODbL 1.0 | 1 Tag; höchstens 1.000 Abrufe/Tag | `photon.komoot.io` | `photon` |
| [Sentinel-2 cloudless (EOX)](https://cloudless.eox.at/) | EOX IT Services GmbH | frei | CC BY-NC-SA 4.0 (Jahrgänge 2018–2025, nur nicht kommerziell) ([Bedingungen](https://cloudless.eox.at/license-non-commercial)) | EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2025) | 1 Tag | `tiles.maps.eox.at` | `eox-s2cloudless` |
| [Terrain Tiles (AWS Open Data)](https://registry.opendata.aws/terrain-tiles/) | Mapzen / Amazon Web Services Open Data | frei | Offene Daten, Quellenliste des Anbieters | Terrain Tiles on AWS (Mapzen; Quellen u. a. USGS, NASA SRTM – registry.opendata.aws/terrain-tiles) | 1 Tag | `s3.amazonaws.com (/elevation-tiles-prod/)` | `aws-terrarium` |
| [TopPlusOpen (BKG)](https://gdz.bkg.bund.de/index.php/default/wmts-topplusopen-wmts-topplus-open.html) | Bundesamt für Kartographie und Geodäsie | frei | dl-de/by-2-0 ([Bedingungen](https://www.govdata.de/dl-de/by-2-0)) | © GeoBasis-DE / BKG (2026) dl-de/by-2-0 | 1 Tag | `sgx.geodatenzentrum.de` | `topplus-open` |

### KI (1)

| Quelle | Anbieter | Zugang | Lizenz | Namensnennung | Intervall | Hosts | Kennung |
|---|---|---|---|---|---|---|---|
| [Anthropic Claude API](https://www.anthropic.com) | Anthropic PBC | kostenpflichtig (`anthropic`) | Kommerzielle Bedingungen von Anthropic ([Bedingungen](https://www.anthropic.com/legal/commercial-terms)) | Claude, Anthropic | nur auf Abruf | `api.anthropic.com` | `anthropic` |

### Einrichtung der Quellen mit Schlüssel

Schlüssel trägt man nur in der App ein (Einstellungen oder Quellenmanager). Sie liegen im Windows-Anmeldespeicher und werden nur an die Hosts der Tabelle gesendet.

| Quelle | Schlüssel | Hinweis aus dem Register |
|---|---|---|
| ACLED | `acled` | Nur mit eigenem ACLED-Konto: Zugangstoken als Schlüssel „acled“ hinterlegen. Ungeprüft: Die Seite zeigt ohne Anmeldung eine JavaScript-Prüfung, api.acleddata.com ist nicht mehr erreichbar. Akteursnamen und Notizen übernimmt die App nicht. |
| Anthropic Claude API | `anthropic` | Eigener API-Schlüssel nötig (Einstellungen, GOTHAM AI). Jede Anfrage kostet Guthaben; Tages- und Monatsbudget sperren vor dem Senden. Ohne Aktion des Nutzers wird nichts gesendet. |
| Cloudflare Radar | `cloudflare` | Optional. Kostenloses API-Token mit Leserecht für Radar im Cloudflare-Konto anlegen und als „cloudflare" hinterlegen. Ohne Token HTTP 400, Fehler 9106 (Bericht D). Antwortformat nur nach Dokumentation umgesetzt, nicht mit Token geprüft. |
| ENTSO-E Transparency Platform | `entsoe` | Optional. Kostenloses Token nach Registrierung und Anfrage per E-Mail bei ENTSO-E, als „entsoe" hinterlegen. Ohne Token HTTP 401 (Bericht D). Antwortformat (XML) nur nach Dokumentation umgesetzt, nicht mit Token geprüft. |
| FRED API | `fred` | Optional, aber ohne sie gibt es derzeit keine FRED-Reihen: Die CSV-Dateien sperrt FRED für Programme (Quelle „FRED (CSV)"). Mit kostenlosem Schlüssel (Konto bei FRED, als „fred" hinterlegen, Quelle einschalten) holt die App die Werte über series/observations und zeigt, wann FRED die Reihe zuletzt aktualisiert hat. Ohne Schlüssel antwortet die API mit HTTP 400 „api_key is not set" (19.12.2026), ist also erreichbar. Antwortformat nach Dokumentation, mit Schlüssel nicht geprüft. Grenze laut Dokumentation 120 Abrufe je Minute. |
| Geoapify | `geoapify` | Kostenlosen Schlüssel bei myprojects.geoapify.com anlegen und unter dem Namen „geoapify" hinterlegen. Der kostenlose Tarif hat laut Anbieter 3.000 Credits am Tag (nicht geprüft); GOTHAM begrenzt auf 1.000 Abrufe. Ohne Schlüssel laufen Adresssuche über Nominatim und Umgebungssuche über Overpass. |
| OpenCorporates | `opencorporates` | Ohne Zugang antwortet die API mit HTTP 401 „Invalid Api Token“. Einen kostenlosen Schlüssel vergibt der Anbieter nur auf Antrag an Projekte mit offenen Daten, sonst ist der Zugang kostenpflichtig. Schlüssel als „opencorporates“ hinterlegen und die Quelle ausdrücklich aktivieren. Mit Schlüssel nie live geprüft. |
| OpenSky Network | `opensky_id`, `opensky_secret` | API-Client im OpenSky-Konto anlegen und Kennung (opensky_id) und Geheimnis (opensky_secret) hinterlegen. Abgerechnet wird in Credits nach Fläche des Ausschnitts. OpenSky kennzeichnet militärische Flugzeuge nicht: Mit OpenSky können sie in den zivilen Ebenen erscheinen; die Ebene „Militärluftfahrt" nutzt immer adsb.lol und übernimmt sie dann. |
| ReliefWeb API | `reliefweb_appname` | Seit 2025 nur mit genehmigtem Appname (sonst HTTP 403 „not using an approved appname“). Appname bei ReliefWeb beantragen und als Schlüssel „reliefweb_appname“ hinterlegen. RSS ist gesperrt (HTTP 444). |
| Twelve Data | `twelvedata` | Optional, kostenloser Schlüssel nach Anmeldung (als „twelvedata" hinterlegen). Laut Dokumentation 8 Abrufe je Minute und 800 am Tag; Indizes wie der DAX sind in der Gratisstufe nicht enthalten. Ohne Schlüssel HTTP 401 (Bericht D). Antwortformat nicht mit Schlüssel geprüft. |
| UCDP API | `ucdp` | Die API verlangt ein Zugangstoken (HTTP 401 „API token required“). Token bei UCDP beantragen und als Schlüssel „ucdp“ hinterlegen. Ohne Token zeigen Konfliktakten nur die freien Candidate-Monate. |
| Windy Webcams | `windy` | Kostenlosen Schlüssel auf api.windy.com anlegen und hier eintragen. Freier Tarif: Bildadressen gelten 10 Minuten, höchstens 1.000 Kameras je Abfrage (Versatz), 300 Abrufe je Minute laut Antwort. |

### Hinweise zu freien Quellen

Einschränkungen, die das Register bei frei zugänglichen Quellen vermerkt (z. B. Sperren des Anbieters, Abdeckung, Standard aus).

| Quelle | Bereich | Hinweis aus dem Register | Kennung |
|---|---|---|---|
| GDELT DOC 2.0 | Nachrichten | Stark gedrosselt: höchstens ein Abruf alle 5 Sekunden, in der Praxis oft 429 auch bei größerem Abstand. Die App fragt nur beim Öffnen einer Konfliktakte, hält Ergebnisse 15 Minuten und verwendet die DOC-API nie für die Karte. Der Verbindungsaufbau zu api.gdeltproject.org (TLS) ist sehr langsam (19.12.2026: 11 s, ganze Antwort 19 s); der Kern wartet bis 20 s auf den Aufbau, die Quelle bis 30 s auf die Antwort. | `gdelt-doc` |
| GDELT Events (Export) | Ereignisse und Lage | Statische Dateien ohne Schlüssel und ohne erkennbares Limit. Je 15 Minuten eine Datei (rund 80 KB); die Ebenen lesen die letzten Stunden (Einstellung gdelt.windowHours, Standard 6). Die neuesten Dateien sind oft bis zu einer Stunde lang „nicht gefunden" (HTTP 404), obwohl lastupdate.txt sie nennt: Der Zwischenspeicher des Anbieters hält eine 404-Antwort 60 Minuten, wenn jemand die Datei vor ihrer Veröffentlichung abfragt (geprüft 19.12.2026). Die App liest dann die nächstältere vorhandene Datei und nennt den Stand. Kodierte Ereignisse sind keine geprüften Ereignisse: alles daraus ist ein unbestätigter Medienhinweis. | `gdelt-events` |
| GDELT GKG 1.0 (GeoJSON) | Ereignisse und Lage | Ältere Schnittstelle, kann jederzeit entfallen; Zeichenkodierung teils fehlerhaft. Sehr unscharf: Ein Artikel, der Proteste nur erwähnt, zählt mit. Standardmäßig aus; eingeschaltet fließen die Orte als unbestätigte Medienhinweise in die Protestgruppen ein. Der Verbindungsaufbau zu api.gdeltproject.org (TLS) ist sehr langsam (19.12.2026: 11 s); der Kern wartet bis 20 s auf den Aufbau. | `gdelt-gkg` |
| US Travel Advisories | Ereignisse und Lage | Sicht der US-Regierung für US-Bürger; die Einstufung kann von der des Auswärtigen Amts abweichen, das automatisch nicht abrufbar ist. Täglicher Abruf genügt. | `us-travel` |
| Versammlungen Berlin | Ereignisse und Lage | Nur Berlin. Die Liste nennt Datum, Uhrzeit, Thema, PLZ und Straße, aber keine Koordinaten: Punkte stehen deshalb in der Stadtmitte, die Anschrift steht im Eintrag. Veranstalter und Teilnehmer nennt die Quelle nicht. Einträge bis 2034 sind Platzhalter; die App zeigt die nächsten 14 Tage. | `berlin-versammlungen` |
| Humanitarian Data Exchange | Konflikte | Nur die Katalogsuche (CKAN) ist frei; die App zeigt Titel, Herausgeber, Lizenz und Stand, keine Inhalte. Die HAPI-Schnittstelle verlangt eine aus einer E-Mail-Adresse erzeugte Kennung und ist nicht angebunden. | `hdx` |
| UCDP Candidate Events | Konflikte | Monatliche CSV-Dateien ohne Schlüssel, etwa 1–2 Monate nach Monatsende veröffentlicht: zeitversetzt, nicht aktuell. Nur Ereignisse mit mindestens einem Todesopfer. Zitierhinweis: Sundberg & Melander; Högbladh. | `ucdp` |
| UNHCR Refugee Data | Konflikte | Jahres- und Halbjahreswerte, keine aktuellen Bewegungen. Die App nimmt je Herkunftsland das neueste Jahr. | `unhcr` |
| Wikidata (Konflikte, Missionen) | Konflikte | Von Freiwilligen gepflegt: Einträge ohne Enddatum gelten als laufend, auch wenn ein Konflikt längst ruht. Etwa die Hälfte hat keine Koordinaten. Einmal täglich abgefragt. | `conflict-wikidata` |
| Wikipedia (Hintergrund) | Konflikte | Nur beim Öffnen einer Konfliktakte, einen Tag zwischengespeichert. | `conflict-wikipedia` |
| adsb.lol | Luftfahrt | Ohne Schlüssel 500 Abrufe am Tag je IP-Adresse, ein Abruf deckt höchstens 250 NM Radius ab. Die Ebene „Militärluftfahrt" ruft zusätzlich /v2/mil ab (Standard alle 5 Minuten) und zählt auf dasselbe Kontingent. Schlüssel (adsb.lol/mmb, Stand 19.12.2026 laut adsb.lol): „anonymous“ 500/Tag wie ohne Schlüssel (30 Tage gültig), „adhoc“ (kostenlos per Anfrageformular) 1.000/Tag, „feeder“ (eigener Empfänger) 7.200/Tag, Sponsor bis 360.000/Tag. Tagesfenster 24 h ab 00:00 UTC; maßgeblich sind die Kontingent-Header der Antworten. | `adsblol` |
| adsbdb | Luftfahrt | Abruf nur beim Öffnen eines Flugzeugs. Routen sind Planungsdaten und können veraltet sein. | `adsbdb` |
| Aviation Weather Center | Luftfahrt | Der Anbieter begrenzt auf etwa 100 Abrufe je Minute. | `aviationweather` |
| EASA Conflict Zone Information Bulletins | Luftfahrt | Nur als HTML-Seite (rund 680 KB), kein Feed; die App liest Nummer, Status, Gebiet und Daten. Ändert die EASA den Seitenaufbau, meldet die Quelle „keine Bulletins erkannt“. Maßgeblich ist das Bulletin selbst. | `easa-czib` |
| FAA NAS Status | Luftfahrt | Nur Flughäfen in den USA. Für Europa gibt es keine freie Quelle für Verspätungen. | `faa-nas` |
| hexdb.io | Luftfahrt | Routen werden selten aktualisiert; der Stand wird angezeigt. | `hexdb` |
| OurAirports | Luftfahrt | Eine Datei von etwa 13 MB, wöchentlich neu geladen. | `ourairports` |
| Wikidata (Militärflugplätze) | Luftfahrt | Eine Abfrage (etwa 1,4 MB, rund 10 s) je Woche. Wikidata führt auch aufgelassene Plätze ohne Schließdatum; gezeigt wird ein Platz deshalb nur, wenn OurAirports ihn unter derselben ICAO-Kennung als nicht geschlossen und mit militärischem Namen führt. | `wikidata-airbases` |
| Digitraffic Hafenverzeichnis | Schifffahrt | Etwa 18.700 Orte weltweit, Stand des Anbieters August 2022. Geladen nur beim Öffnen eines Schiffs, eine Woche zwischengespeichert. | `digitraffic-ports` |
| Digitraffic Marine (AIS) | Schifffahrt | Ohne Schlüssel. Abdeckung: finnische Gewässer, Finnischer und Bottnischer Meerbusen, nördliche Ostsee; nicht deutsche oder dänische Gewässer. Positionen im eingestellten Intervall (mindestens 30 s), Stammdaten alle 15 Minuten. | `digitraffic-ais` |
| EMODnet Human Activities | Schifffahrt | Ohne Schlüssel, öffentlicher Dienst der EU. Keine Live-Daten: Die Dichte ist ein Jahresmittel (zuletzt 2017–2024), die Hafenzahlen sind Jahressummen aus Eurostat, Windparks und Anlagen werden jährlich, die Wracks (UK Hydrographic Office, Open Government Licence v3) vierteljährlich aktualisiert. Abrufe werden einen Tag, Dienstbeschreibung und Legende eine Woche zwischengespeichert. | `emodnet-human-activities` |
| IMF PortWatch | Schifffahrt | Ohne Schlüssel (ArcGIS-Dienst). Die Hafendatenbank wird seitenweise geladen und einen Tag zwischengespeichert; der Anbieter aktualisiert wöchentlich. | `imf-portwatch` |
| Open-Meteo Marine | Schifffahrt | Ohne Schlüssel, nur nichtkommerziell. Höchstens 10.000 Abrufe am Tag gelten für alle Open-Meteo-Dienste dieser IP-Adresse zusammen; ein stündlicher Abruf mit 18 Punkten bleibt deutlich darunter. | `open-meteo-marine` |
| OpenSeaMap Seezeichen | Schifffahrt | Kacheln lädt die Karte selbst; der Verbindungstest ruft eine Kachel ab. Gemeinschaftsdaten, nicht amtlich und nicht zur Navigation. Nutzungsregeln des Kachelservers beachten. | `openseamap` |
| VesselFinder (eigenes Fenster) | Schifffahrt | Kostenlos und werbefinanziert, ohne Schlüssel. Öffnet nur auf Klick die Kartenseite der offiziellen Einbettung am gewählten Revier, in einem eigenen Fenster mit eigenem Browserprofil und ohne Zugriff auf die App. Die App liest keine Daten aus der Karte. Der Verbindungstest prüft einmal, dass die Kartenseite an der Kieler Förde öffnet. | `vesselfinder-window` |
| VesselFinder (Einbettung) | Schifffahrt | Kostenlos und werbefinanziert, ohne Schlüssel. Die Karte lädt der Webview in einem isolierten Rahmen, erst nach Zustimmung; die App liest keine Daten daraus. Die Daten-API von VesselFinder ist kostenpflichtig und nicht angebunden. | `vesselfinder-embed` |
| foto-webcam.eu | Webcams | Jedes Bild verlinkt auf die Kameraseite; das Bild wird nie beschnitten. Partnerkameras anderer Seiten werden nicht übernommen. | `foto-webcam` |
| Hamburg Webcam (Nikolaifleet) | Webcams | Jedes Bild verlinkt auf hamburg-webcam.com (Bedingung des Betreibers). | `hamburg-webcam` |
| Kameraverweise (nur extern) | Webcams | Die App ruft hier nichts ab; ein Klick öffnet die Seite des Betreibers. | `webcam-links` |
| SkylineWebcams | Webcams | Eingebettet wird das offizielle Bild (alle 2 Minuten neu); das Livevideo mit Ton gibt es nur auf skylinewebcams.com (Link je Kamera). Kameras „Aus dem Web“ zeigt GOTHAM über den Original-YouTube-Strom. | `skylinewebcams` |
| YouTube-Player | Webcams | Beim Abspielen verbindet sich die App direkt mit YouTube. | `youtube` |
| Das Erste | Live-TV und Radio | Einzelne Sendungen sind aus Rechtegründen ausgeblendet. | `tv-ard-daserste` |
| Radio Browser | Live-TV und Radio | Ohne Schlüssel. Einträge pflegen Nutzer selbst: Standort, Sprache und Schlagwörter sind nicht geprüft. Gezeigt werden nur Sender mit Standort, https-Adresse und MP3 oder AAC, die bei der letzten Prüfung des Verzeichnisses liefen. Beim Abspielen fragt der Kern den Eintrag erneut ab, meldet den Start dem Verzeichnis (zählt die Beliebtheit) und holt den Ton selbst; die Sender erfahren dabei die IP-Adresse dieses Rechners. | `radio-browser` |
| Eurostat | Wirtschaft | Ohne Schlüssel (JSON-stat). Monatswerte etwa zweieinhalb Wochen nach Monatsende (Novemberwerte am 17.12.2026, Bericht D); die Antwort nennt den Zeitpunkt der letzten Aktualisierung. Seit 2026 ECOICOP 2: Datensatz prc_hicp_minr statt prc_hicp_manr. | `eurostat` |
| EZB-Datenportal | Wirtschaft | Ohne Schlüssel. Referenzkurse an TARGET-Geschäftstagen gegen 16 Uhr MEZ, keine Werte an Wochenenden und Feiertagen. Die HICP-Reihen stehen seit 2026 im Datenfluss HICP (der alte Fluss ICP endet 2025-12). Eine Abrufgrenze nennt die EZB nicht. | `ecb-data` |
| Frankfurter | Wirtschaft | Ohne Schlüssel. Gibt die Referenzkurse der EZB unverändert weiter; nur Ersatz, wenn das EZB-Portal nicht antwortet. Eine Abrufgrenze ist nicht genannt. | `frankfurter` |
| FRED (CSV) | Wirtschaft | Ohne Schlüssel über fredgraph.csv. Tageswerte erscheinen am Folgetag, Monatsreihen mit mehreren Wochen Verzögerung; abgerufen wird höchstens alle 3 Stunden je Reihe, Monatsreihen einmal am Tag. Der S&P 500 reicht bei FRED nur 10 Jahre zurück. Gesperrt für Programme (geprüft 18. und 19.12.2026): Akamai antwortet auf fredgraph.csv mit HTTP 403 „Access Denied", die Verbindung des Kerns bleibt ohne Antwort (auch über HTTP/1.1). Das wird nicht umgangen. Die App versucht es mit 12 s Zeitlimit ohne Wiederholung und ruft nach einer Sperre 6 Stunden lang nichts ab (Zustand „Vom Anbieter gesperrt", auch nach einem Neustart); der Verbindungstest versucht es sofort. Mit eigenem kostenlosem Schlüssel („fred", Quelle „FRED API" einschalten) laufen alle FRED-Reihen über die offizielle API. | `fred` |
| IWF DataMapper | Wirtschaft | Ohne Schlüssel. Jahreswerte aus dem World Economic Outlook (Ausgaben April und Oktober); die Reihe enthält Prognosen bis fünf Jahre voraus, die App kennzeichnet sie. Der alte Dienst dataservices.imf.org ist abgeschaltet (Bericht D). Stand 18.12.2026: Die Schutzschicht des IWF (Akamai) beantwortet die Programmkennung der App mit HTTP 403 „Access Denied"; das wird nicht umgangen, der Verbindungstest zeigt dann „Vom Anbieter gesperrt". | `imf-datamapper` |
| UN Comtrade (Vorschau) | Wirtschaft | Ohne Schlüssel nur die öffentliche Vorschau: höchstens 500 Zeilen je Abruf, Jahreswerte. Länder melden mit ein bis zwei Jahren Verzögerung. Die vollständige API braucht einen Abonnementschlüssel (HTTP 401, Bericht D). | `comtrade-preview` |
| Weltbank Indikatoren | Wirtschaft | Ohne Schlüssel. Jahreswerte; das letzte Jahr erscheint im Lauf des Folgejahres (Probe: Stand 11.11.2026, letzter Wert 2025). Fehler meldet die API mit HTTP 200 im Inhalt; die App erkennt sie. | `worldbank` |
| Weltbank Pink Sheet | Wirtschaft | Ohne Schlüssel. Monatsdurchschnitte, keine Tageskurse; die Weltbank veröffentlicht sie Anfang des Folgemonats (Datei vom 02.12.2026 im Bericht D). Der Pfad der Excel-Datei ändert sich jeden Monat und wird von der Seite „Commodity Markets" gelesen. Tageskurse für Gold und Silber gibt es ohne Schlüssel nur inoffiziell (Entscheidung 1: nicht verwenden). | `worldbank-commodities` |
| Autobahn-API | Infrastruktur und Verkehr | Kein Schlüssel. Je Autobahn und Dienst ein Abruf (rund 100 Autobahnen); GOTHAM fragt höchstens vier gleichzeitig ab und speichert Warnungen 4 min, Sperrungen 9 min und Baustellen 25 min. Nur Bundesautobahnen, keine Bundes-, Landes- oder Gemeindestraßen. | `autobahn` |
| Energy-Charts | Infrastruktur und Verkehr | Ohne Schlüssel. Viertelstundenwerte nahezu in Echtzeit; Day-Ahead-Preise für den Folgetag nach der Auktion gegen 13 Uhr MEZ. Abruf alle 15 Minuten; eine Grenze nennt der Anbieter nicht. Geprüft ist nur Deutschland (DE-LU). | `energy-charts` |
| Global Power Plant Database | Infrastruktur und Verkehr | Ohne Schlüssel, eine CSV-Datei von etwa 12 MB (Bericht D), Stand 2021 und nicht mehr gepflegt. Geladen nur, wenn die Ebene eingeschaltet wird, danach 30 Tage zwischengespeichert. Die App zeigt nur Summen je Land, keine einzelnen Kraftwerke (Anforderung 07.6). | `wri-gppd` |
| IODA | Infrastruktur und Verkehr | Ohne Schlüssel. Erkennung nahezu in Echtzeit (Minuten); Abruf alle 10 Minuten. Die Bedingungen erlauben nichtkommerzielle Nutzung mit Quellenangabe (laut Bericht D noch einmal nachlesen). Ein erkanntes Ereignis ist eine statistische Auffälligkeit, keine bestätigte Abschaltung. | `ioda` |
| OpenRailwayMap | Infrastruktur und Verkehr | Ohne Schlüssel. Die Kacheln lädt der Webview; beim Einschalten prüft die App eine Kachel über den Kern. Der Server verlangt eine erkennbare Programmkennung und antwortete bei der Prüfung einmal mit 200, einmal mit 403 (Bericht D, Plan); deshalb ist die Ebene standardmäßig aus. Gemeinschaftsdaten, keine Fahrpläne. | `openrailwaymap` |
| SMARD | Infrastruktur und Verkehr | Ohne Schlüssel. Werte in Dateiabschnitten (bei Stunden und Viertelstunden je eine Woche); veröffentlicht einige Stunden nach dem Zeitraum, Preise für den Folgetag nach der Auktion. Für lange Zeiträume wählt die App eine gröbere Auflösung, damit höchstens 16 Abschnitte geladen werden. | `smard` |
| data.europa.eu | Register und Verzeichnisse | Nur die Katalogsuche. Die Antworten sind groß (rund 60 KB je Datensatz), deshalb höchstens 20 Treffer je Abruf. | `data-europa` |
| EU-Sanktionskarte | Register und Verzeichnisse | Nicht dokumentierte Schnittstelle der Karte; Aufbau kann sich ändern. Regime gelten je Land, nicht je Person. | `eu-sanctionsmap` |
| GLEIF (LEI-Register) | Register und Verzeichnisse | Ohne Schlüssel, laut Anbieter höchstens 60 Abrufe je Minute. Der Datenbestand wird dreimal täglich erneuert; jeder Datensatz nennt seinen eigenen Stand. Nur Rechtsträger mit LEI sind enthalten. | `gleif` |
| GovData | Register und Verzeichnisse | Nur die Katalogsuche: Titel, Herausgeber, Lizenz und Stand. Die Daten selbst liegen bei der jeweiligen Behörde und werden nicht abgerufen. | `govdata` |
| OFAC SDN-Liste | Register und Verzeichnisse | Rund 7,5 MB XML; deshalb standardmäßig aus. | `ofac-sdn` |
| OpenSanctions (Massendaten) | Register und Verzeichnisse | Massendaten nur für nicht kommerzielle Nutzung; die Such-API verlangt einen Schlüssel und ist nicht angebunden. Index rund 2 MB, standardmäßig aus. | `opensanctions` |
| TED (Tenders Electronic Daily) | Register und Verzeichnisse | Suche ohne Schlüssel über die Expertensyntax. Enthalten sind nur Vergaben oberhalb der Schwellenwerte; kleinere Aufträge deutscher Stellen fehlen. | `ted` |
| UN-Sanktionsliste | Register und Verzeichnisse | Rund 2 MB XML, täglich neu erzeugt. | `un-sanctions` |
| Wikidata | Register und Verzeichnisse | Von Freiwilligen gepflegt, Aussagen können fehlen, veraltet oder unbelegt sein. Abruf nur auf ausdrückliche Suche oder Import, eine Stunde zwischengespeichert. Übernommene Aussagen behalten Wikidata als Herkunft und überschreiben keine vorhandenen Werte. | `wikidata` |
| Wikipedia (Objekthintergrund) | Register und Verzeichnisse | Nur beim Öffnen des Hintergrunds einer Objektakte, einen Tag zwischengespeichert. Der Text ist ein Lexikonartikel, kein Beleg für einzelne Aussagen; er wird mit Titel, Sprachfassung und Stand angezeigt. | `wikipedia` |
| basemap.de Web Vektor | Karten und Geodaten | Deckt nur Deutschland ab; außerhalb bleibt die lokale Grundkarte sichtbar. | `basemapde` |
| Nominatim | Karten und Geodaten | Nutzungsregel der OSMF: höchstens eine Anfrage je Sekunde, keine Autovervollständigung, Ergebnisse zwischenspeichern. GOTHAM sucht nur auf ausdrückliche Eingabe, hält 1,1 s Abstand und speichert Treffer 7 Tage. Bei Ausfall springt Photon ein. | `nominatim` |
| OpenFreeMap | Karten und Geodaten | Ohne Schlüssel, faire Nutzung. Der Kachelpfad wechselt mit jedem Datenstand und wird aus der TileJSON gelesen. | `openfreemap` |
| OpenTopoMap | Karten und Geodaten | Nur für leichte Nutzung, kein Massenabruf. Deshalb nicht voreingestellt. | `opentopomap` |
| Overpass API (dresel.systems, Europa) | Karten und Geodaten | Frei ohne Schlüssel, höchstens 4 gleichzeitige Abfragen je IP-Adresse, Kennung der App im User-Agent; nur Europa. Daten täglich aus dem Europa-Auszug der Geofabrik (Stand meist vom Vortag). GOTHAM fragt höchstens eine Overpass-Abfrage zugleich, nur ab der Zoomstufe der Ebene, speichert Ergebnisse 30 Minuten je Kachel und zieht sich nach HTTP 429, 502, 504, Zeitüberschreitung oder Fehlerseite (auch mit HTTP 200) mit wachsendem Abstand zurück; dann springt die nächste Instanz ein. | `overpass-dresel` |
| Overpass API (FOSSGIS) | Karten und Geodaten | Für die OSM-Gemeinschaft; von Apps, die OSM-Daten nur anzeigen, rät der Betreiber ab. Deshalb nur als letzte Overpass-Instanz, mit Rückzug nach 502/429. Daten minutenaktuell. GOTHAM fragt höchstens eine Overpass-Abfrage zugleich, nur ab der Zoomstufe der Ebene, speichert Ergebnisse 30 Minuten je Kachel und zieht sich nach HTTP 429, 502, 504, Zeitüberschreitung oder Fehlerseite (auch mit HTTP 200) mit wachsendem Abstand zurück; dann springt die nächste Instanz ein. | `overpass` |
| Overpass API (Private.coffee) | Karten und Geodaten | Nutzung in jedem Projekt erlaubt, ohne Abrufgrenze; große Projekte bitte vorher melden (früher overpass.kumi.systems). Daten minutenaktuell. GOTHAM fragt höchstens eine Overpass-Abfrage zugleich, nur ab der Zoomstufe der Ebene, speichert Ergebnisse 30 Minuten je Kachel und zieht sich nach HTTP 429, 502, 504, Zeitüberschreitung oder Fehlerseite (auch mit HTTP 200) mit wachsendem Abstand zurück; dann springt die nächste Instanz ein. | `overpass-coffee` |
| Overpass API (VK Maps) | Karten und Geodaten | Nutzung in jedem Projekt erlaubt, derzeit ohne Abrufgrenze. Daten minutenaktuell. GOTHAM fragt höchstens eine Overpass-Abfrage zugleich, nur ab der Zoomstufe der Ebene, speichert Ergebnisse 30 Minuten je Kachel und zieht sich nach HTTP 429, 502, 504, Zeitüberschreitung oder Fehlerseite (auch mit HTTP 200) mit wachsendem Abstand zurück; dann springt die nächste Instanz ein. | `overpass-vk` |
| Photon | Karten und Geodaten | Öffentliche Demo-Instanz von komoot; laut Betreiber für Projekte mit sehr gelegentlichen Suchen in Ordnung, ohne Verfügbarkeitszusage. Wird nur bei einem Ausfall von Nominatim gefragt und für Einrichtungen nur, wenn keine Overpass-Instanz antwortet: höchstens 50 nächste Objekte je Abruf, mindestens 2 s Abstand, 30 Minuten zwischengespeichert. | `photon` |
| Sentinel-2 cloudless (EOX) | Karten und Geodaten | Jahresmosaik 2025, kein aktuelles Bild. Lizenz laut EOX (gelesen 18.12.2026): Jahrgänge 2018–2025 unter CC BY-NC-SA 4.0, frei für nicht kommerzielle Zwecke einschließlich privater Nutzung, mit sichtbarer Quellenangabe in der Karte. Kommerzielle Nutzung nur mit Lizenz von EOX. Weitergegebene Bilder (z. B. Kartenexport) stehen wegen „ShareAlike" unter derselben Lizenz. | `eox-s2cloudless` |

### Im Register, aber nicht nutzbar (55)

Diese Quellen stehen mit Grund im Quellenmanager, damit sichtbar ist, warum sie fehlen. Die App ruft sie nie ab.

| Quelle | Anbieter | Bereich | Grund (aus dem Register) | Kennung |
|---|---|---|---|---|
| [Auswärtiges Amt (Reise- und Sicherheitshinweise)](https://www.auswaertiges-amt.de/de/ReiseUndSicherheit) | Auswärtiges Amt | Ereignisse und Lage | Auch die offene Schnittstelle /opendata/travelwarning liefert nur eine Bot-Prüfung („Enodia Verification“, HTTP 400). Sperren werden nicht umgangen. Reisewarnungen kommen deshalb vom US-Außenministerium. | `auswaertiges-amt` |
| [Streikankündigungen der Gewerkschaften](https://www.verdi.de/) | ver.di, GDL, EVG | Ereignisse und Lage | Keine Gewerkschaft bietet einen Feed an (ver.di, GDL und EVG: 404). Streiks kommen aus GDELT (CAMEO 143) und aus Nachrichtenmeldungen mit „Streik“ im Titel. | `streikankuendigungen` |
| [Versammlungsbehörden anderer Städte](https://www.berlin.de/polizei/) | Versammlungsbehörden der Länder und Kommunen | Ereignisse und Lage | Keine strukturierte amtliche Liste gefunden: Hamburg und München antworten mit 404, Nordrhein-Westfalen veröffentlicht nur Textseiten (Bericht B, nicht vollständig gesucht). Außerhalb Berlins stammen Proteste deshalb aus GDELT und Nachrichten und gelten als unbestätigter Medienhinweis. | `versammlungen-andere` |
| [Bundesregierung (Pressemitteilungen)](https://www.bundesregierung.de/) | Presse- und Informationsamt der Bundesregierung | Konflikte | Webseite und Feeds stehen hinter einer Bot-Prüfung; ebenso Bundesinnenministerium und Auswärtiges Amt. Regierungsveröffentlichungen kommen deshalb aus den freien Feeds (UN, EU-Kommission, EU-Rat, britisches Außen- und Verteidigungsministerium). | `bundesregierung` |
| [CrisisWatch (International Crisis Group)](https://www.crisisgroup.org/crisiswatch) | International Crisis Group | Konflikte | Die CrisisWatch-Seite steht hinter einer Cloudflare-Prüfung (HTTP 403); einen Datenexport gibt es nicht. Nur der allgemeine Feed der Crisis Group ist erreichbar und läuft unter Nachrichten. | `crisiswatch` |
| [Deutscher Bundestag (Webseite, Feeds)](https://www.bundestag.de/) | Deutscher Bundestag | Konflikte | Webseite und Feeds stehen hinter einer Bot-Prüfung (Enodia); Sperren werden nicht umgangen. Die Dokumentations-API (DIP) braucht einen Schlüssel und gehört zu den Registern. | `bundestag-web` |
| [HDX HAPI](https://hapi.humdata.org/) | UN OCHA (HDX) | Konflikte | Verlangt eine aus Anwendungsname und E-Mail-Adresse erzeugte Kennung (HTTP 403 „Invalid app identifier“). Persönliche Daten werden nicht an Dritte gesendet; deshalb nicht angebunden. Die freie Katalogsuche (HDX) ist angebunden. | `hdx-hapi` |
| [UN OCHA und ReliefWeb (RSS)](https://www.unocha.org/) | UN OCHA | Konflikte | unocha.org und reliefweb.int sperren Feeds für automatische Abrufe (HTTP 444 „not available for scraping“). Humanitäre Berichte gibt es über die ReliefWeb-API mit Appname. | `ocha-feeds` |
| [UN Peacekeeping (Daten)](https://peacekeeping.un.org/en/data) | Vereinte Nationen, Department of Peace Operations | Konflikte | Keine Schnittstelle gefunden: psdata.un.org ist eine JavaScript-Anwendung, Feed und JSON-Pfade antworten mit 404. Die Ebene „Friedensmissionen“ nutzt deshalb Wikidata. | `un-peacekeeping` |
| [Airplanes.live](https://airplanes.live/) | airplanes.live | Luftfahrt | Die Schnittstelle verlangt seit 2026 einen Schlüssel (HTTP 403 „Missing or invalid API key"), die Webseite steht hinter einer Cloudflare-Prüfung. Ein Zugang ließ sich nicht prüfen. | `airplanes-live` |
| [Eigener ADS-B-Empfänger](https://github.com/wiedehopf/readsb) | Eigene Hardware | Luftfahrt | Der Rust-Kern sperrt private Netzadressen (Schutz vor SSRF). Ein eigener Empfänger bräuchte eine bewusst freigegebene Ausnahme; sie ist nicht eingeplant. | `adsb-receiver` |
| [Europäische NOTAM (EAD)](https://www.ead.eurocontrol.int/) | EUROCONTROL European AIS Database | Luftfahrt | Zugang nur mit registriertem Konto; ein Konto wird nicht angelegt. Veröffentlichte Beschränkungen kommen deshalb aus den EASA-Bulletins, Sperrungen von US-Flughäfen aus der FAA (Luftfahrt). | `ead-notam` |
| [Flightradar24 API](https://fr24api.flightradar24.com/) | Flightradar24 AB | Luftfahrt | Nur im kostenpflichtigen Abonnement mit Schlüssel. Ohne Zugang nicht prüfbar, deshalb nicht angebunden; die Webseite selbst darf nicht automatisch abgefragt werden. | `flightradar24` |
| [GPSJam](https://gpsjam.org/) | GPSJAM.org (John Wiseman) | Luftfahrt | Nicht verwendet (Entscheidung des Nutzers vom 17.12.2026): Die Daten sind technisch abrufbar, der Betreiber nennt aber keine Lizenz und keine Erlaubnis für die Weiterverwendung. Bis eine Erlaubnis vorliegt, bleibt die Ebene „Regionale GPS- und GNSS-Störungen“ leer. Eine andere freie Quelle gibt es nicht; airplanes.live verlangt inzwischen einen Schlüssel. | `gpsjam` |
| [SafeAirspace.net](https://safeairspace.net/) | OPSGROUP | Luftfahrt | Nur als Webseite; der Feed ist gültig, enthält aber keine Einträge, die WordPress-Schnittstelle ist leer. Nicht automatisch nutzbar. | `safeairspace` |
| [Wingbits](https://wingbits.com/) | Wingbits | Luftfahrt | Kostenpflichtige Kundenschnittstelle. Ohne Konto weder Endpunkte noch Kontingente prüfbar, deshalb nicht angebunden. | `wingbits` |
| [AISHub](https://www.aishub.net/) | AISHub | Schifffahrt | Zugang nur für Mitglieder, die Daten eines eigenen AIS-Empfängers einspeisen; höchstens ein Abruf je Minute (Bericht A). Ohne eigenen Empfänger gibt es keinen Schlüssel, das Antwortformat ließ sich nicht prüfen. Der Schlüsselplatz „aishub" ist im Kern angelegt. | `aishub` |
| [AISStream.io](https://aisstream.io/) | AISStream.io | Schifffahrt | Der Betreiber stellt den Dienst laut Ankündigung am 31.12.2026 ein; neue Konten und Schlüssel sind gesperrt. Keine neue Abhängigkeit (Anforderung 15). | `aisstream` |
| [BarentsWatch AIS](https://www.barentswatch.no/) | BarentsWatch (Norwegische Küstenverwaltung) | Schifffahrt | Kostenlos nach Registrierung eines OAuth-Clients, deckt aber nur norwegische Gewässer ab. Ohne Zugang war nur HTTP 401 prüfbar, nicht das Antwortformat (Bericht A); deshalb nicht angebunden. Die Schlüsselplätze barentswatch_id und barentswatch_secret sind angelegt. | `barentswatch-ais` |
| [Dänische Seefahrtsbehörde (AIS-Archiv)](http://aisdata.ais.dk/) | Søfartsstyrelsen | Schifffahrt | Nur historische Tagesdateien (CSV), kein Live-Strom (Bericht A). Für Live-Positionen in dänischen Gewässern dient die eingebettete VesselFinder-Karte. | `dma-ais` |
| [Kystverket AIS (offener Strom)](https://www.kystverket.no/) | Kystverket (Norwegen) | Schifffahrt | Nur als rohe TCP-Verbindung (153.44.253.27:5631); sie war bei der Prüfung nicht erreichbar, und der Kern ruft nur HTTP(S) ab. Deckt norwegische Gewässer ab. | `kystverket-ais` |
| [VesselFinder Daten-API](https://www.vesselfinder.com/vessel-positions-custom-area-api) | VesselFinder | Schifffahrt | Kostenpflichtig, Preis auf Anfrage. Entscheidung des Nutzers: kein bezahlter Zugang. Für deutsche Gewässer dient stattdessen die kostenlose Einbettung. | `vesselfinder-api` |
| [Autobahn-Webcams](https://verkehr.autobahn.de/) | Autobahn GmbH des Bundes | Webcams | Die Schnittstelle lieferte am 17. und 19.12.2026 für alle geprüften Autobahnen leere Listen. | `autobahn-webcams` |
| [BayernInfo Verkehrskameras](https://www.bayerninfo.de/) | Bayerisches Staatsministerium für Wohnen, Bau und Verkehr | Webcams | Laut Nutzungsbedingungen ist die Verwendung in anderen elektronischen Publikationen nur mit Einwilligung erlaubt. Kameras öffnen sich auf bayerninfo.de. | `bayerninfo-webcams` |
| [Hong Kong Transport Department Traffic Snapshots](https://data.gov.hk/) | Transport Department Hong Kong / DATA.GOV.HK | Webcams | Die Standortliste ist abrufbar (1.016 Kameras), der Bildserver tdcctv.data.one.gov.hk lässt sich von hier aus nicht auflösen (DNS, 17. und 19.12.2026). | `hk-td-cameras` |
| [Live Traffic NSW Cameras](https://www.livetraffic.com/) | Transport for NSW | Webcams | Die Kameraschnittstelle des Open Data Hub von Transport for NSW braucht einen Schlüssel aus einem Nutzerkonto; die öffentliche Kameradatei antwortet mit HTTP 403. | `nsw-livetraffic-cameras` |
| [LTA Traffic Images (data.gov.sg)](https://data.gov.sg/) | Land Transport Authority Singapur | Webcams | Die Liste ist abrufbar (8 Kameras am 19.12.2026), der Bildserver images.data.gov.sg antwortet aber mit einer Cloudflare-Prüfseite (HTTP 403, cf-mitigated: challenge). Bilder lassen sich so nicht einbinden. | `singapore-traffic-images` |
| [Ontario 511 Cameras](https://511on.ca/) | Ontario Ministry of Transportation | Webcams | Die Schnittstelle /api/v2/get/cameras antwortet ohne Schlüssel mit „Invalid Key“ (HTTP 400, 19.12.2026); ein Entwicklerschlüssel wäre beim Betreiber zu beantragen. | `ontario-511-cameras` |
| [PANOMAX](https://www.panomax.com/) | Panomax GmbH | Webcams | Keine offenen Nutzungsbedingungen für die Schnittstelle gefunden. | `panomax` |
| [Transpordiamet Tarktee Straßenkameras](https://tarktee.transpordiamet.ee/) | Transpordiamet (Estland) | Webcams | Die Kameradaten gibt es als DATEX II mit eigenem API-Schlüssel; eine offene Lizenz für die Bilder ist nicht belegt. | `tarktee-cameras` |
| [Verkehrskameras Hamburg](https://api.hamburg.de/datasets/v1/verkehrskameras) | Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende | Webcams | Nur Standorte (18 Kameras, DL-DE/BY 2.0). Laut Geoportal Hamburg stehen die Kamerabilder „aufgrund von rechtlichen Vorgaben aktuell nicht zur Verfügung“ (19.12.2026). | `hamburg-verkehrskameras` |
| [Webcam-Bilder Baden-Württemberg](https://mobidata-bw.de/) | Ministerium für Verkehr Baden-Württemberg (MobiData BW) | Webcams | Laut MobiData BW werden die Webcam-Bilder „auf Grund der aktuellen sicherheitspolitischen Lage bis auf Weiteres nicht frei veröffentlicht“ (nur behördenintern, 19.12.2026). | `mobidata-bw-webcams` |
| [BBC News](https://www.bbc.co.uk/iplayer/live/bbcnews) | BBC | Live-TV und Radio | Nur über BBC iPlayer und nur im Vereinigten Königreich. | `tv-bbc-news` |
| [CNBC](https://www.cnbc.com/live-tv/) | CNBC | Live-TV und Radio | Kein offizieller frei einbettbarer Stream; das Live-Programm erfordert ein Abo. | `tv-cnbc` |
| [DW Deutsch](https://www.dw.com/de/) | Deutsche Welle | Live-TV und Radio | Derzeit kein funktionierender offizieller Stream gefunden. | `tv-dw-de` |
| [ntv](https://www.n-tv.de/mediathek/livestream/) | ntv Nachrichtenfernsehen GmbH | Live-TV und Radio | Kein offizieller frei einbettbarer Stream gefunden. | `tv-ntv` |
| [phoenix](https://www.phoenix.de/livestream) | ARD/ZDF | Live-TV und Radio | Der Stream lehnt andere Anwendungen ab; auf YouTube sendet phoenix nur zu Ereignissen. | `tv-phoenix` |
| [Sky News](https://news.sky.com/watch-live) | Sky UK | Live-TV und Radio | Der YouTube-Kanal bietet keinen dauerhaft einbettbaren Livestream. | `tv-sky-news` |
| [Alpha Vantage](https://www.alphavantage.co/) | Alpha Vantage | Wirtschaft | DAX, Euro Stoxx und Gold/Silber täglich gibt es ohne Schlüssel nur über inoffizielle Schnittstellen (Bericht D). Alpha Vantage braucht einen Schlüssel (laut Dokumentation 25 Abrufe am Tag); dafür ist kein Schlüsselplatz im Kern angelegt, und Indizes wie der DAX sind nicht geprüft. | `alphavantage` |
| [Bundesbank Zeitreihen](https://api.statistiken.bundesbank.de/) | Deutsche Bundesbank | Wirtschaft | Gesperrt: Die API antwortet Programmen mit einer „Enodia"-Prüfseite (HTTP 400) statt Daten (Bericht D). Prüfungen werden nicht umgangen; Wechselkurse kommen deshalb von der EZB. | `bundesbank` |
| [Destatis GENESIS](https://www-genesis.destatis.de/) | Statistisches Bundesamt | Wirtschaft | Datenabrufe brauchen ein Konto mit Token (Bericht D: nur „whoami" antwortet ohne Anmeldung). Im Kern ist dafür kein Schlüsselplatz angelegt; Inflation kommt deshalb von Eurostat und EZB. | `destatis-genesis` |
| [Financial Modeling Prep](https://site.financialmodelingprep.com/) | Financial Modeling Prep | Wirtschaft | Braucht einen Schlüssel (HTTP 401 ohne, Bericht D); die Gratisstufe deckt laut Dokumentation nur wenige Kennungen ab. Kein Schlüsselplatz im Kern, keine bezahlten Dienste (Vorgabe des Nutzers). | `fmp` |
| [Finnhub](https://finnhub.io/) | Finnhub | Wirtschaft | Braucht einen Schlüssel (HTTP 401 ohne, Bericht D); Indizes und Devisen sind laut Dokumentation überwiegend kostenpflichtig. Kein Schlüsselplatz im Kern, keine bezahlten Dienste (Vorgabe des Nutzers). | `finnhub` |
| [LBMA Preise](https://www.lbma.org.uk/prices-and-data) | London Bullion Market Association | Wirtschaft | Gesperrt und lizenzpflichtig: HTTP 403 (Cloudflare) für Programme, die Preisdaten der LBMA sind lizenziert (Bericht D). FRED führt den LBMA-Goldpreis nicht mehr (HTTP 404). Gold und Silber kommen monatlich von der Weltbank. | `lbma` |
| [Stooq](https://stooq.com/) | Stooq | Wirtschaft | Gesperrt: Stooq zeigt Programmen eine JavaScript-Prüfung („verify your browser") statt Daten (Bericht D). Prüfungen werden nicht umgangen. | `stooq` |
| [UN Comtrade (vollständige API)](https://comtradedeveloper.un.org/) | Vereinte Nationen, Statistikabteilung | Wirtschaft | Braucht einen Abonnementschlüssel (kostenlose Stufe laut Dokumentation 500 Abrufe am Tag; ohne Schlüssel HTTP 401, Bericht D). Im Kern ist dafür kein Schlüsselplatz angelegt; genutzt wird die öffentliche Vorschau. | `comtrade-api` |
| [WTO Timeseries](https://apiportal.wto.org/) | Welthandelsorganisation | Wirtschaft | Braucht einen Abonnementschlüssel (HTTP 401 „missing subscription key", Bericht D). Im Kern ist dafür kein Schlüsselplatz angelegt. | `wto-api` |
| [Yahoo Finance (inoffiziell)](https://finance.yahoo.com/) | Yahoo | Wirtschaft | Nicht verwendet (Entscheidung 1 des Nutzers). Die Schnittstelle ist inoffiziell, die Bedingungen verbieten automatischen Abruf, und sie drosselt nach wenigen Abrufen mit HTTP 429 (Bericht D). | `yahoo-finance` |
| [AGSI+ Gasspeicher](https://agsi.gie.eu/) | Gas Infrastructure Europe | Infrastruktur und Verkehr | Braucht einen kostenlosen Schlüssel (ohne: „access denied, Invalid or missing API key", Bericht D). Im Kern ist dafür kein Schlüsselplatz angelegt (secrets.json); deshalb nicht angebunden. Nach Anlage eines Platzes „agsi" für agsi.gie.eu ist die Anbindung möglich. | `agsi` |
| [DB Timetables / RIS](https://developers.deutschebahn.com/) | Deutsche Bahn AG (DB API Marketplace) | Infrastruktur und Verkehr | Verlangt ein Konto im DB API Marketplace mit Client-ID und Schlüssel (ohne Zugang HTTP 401). Ohne Zugang sind Endpunkte und Bedingungen nicht prüfbar, deshalb nicht angebunden. Bahnmeldungen kommen bis dahin aus Nachrichten. | `db-timetables` |
| [db.transport.rest](https://v6.db.transport.rest/) | Gemeinschaftsprojekt (derhuerst) | Infrastruktur und Verkehr | Die Hosts v5 und v6.db.transport.rest lösen am 17.12.2026 nicht mehr auf; der Dienst ist eingestellt. | `db-transport-rest` |
| [GTFS-Realtime Deutschland (gtfs.de)](https://gtfs.de/) | gtfs.de | Infrastruktur und Verkehr | Frei und lizenziert, aber 9 MB Protobuf je Abruf und ein Decoder, den die App nicht mitbringt. Liefert Verspätungen je Fahrt, keine Störungsmeldungen. Nicht angebunden. | `gtfs-de-rt` |
| [strecken-info.de](https://strecken-info.de/) | DB InfraGO AG | Infrastruktur und Verkehr | Nur die interne Schnittstelle der Webseite (nicht dokumentiert, CORS nur für die eigene Seite, keine Lizenz). Rechtlich unklar, deshalb nicht angebunden. | `strecken-info` |
| [Deutscher Bundestag (DIP)](https://dip.bundestag.de/) | Deutscher Bundestag | Register und Verzeichnisse | Die Schnittstelle search.dip.bundestag.de und ihre Dokumentation antworten automatischen Abrufen mit einer Bot-Prüfung (HTTP 400, „Enodia“). Sperren werden nicht umgangen. Wo der öffentliche Schlüssel steht und wie lange er gilt, ließ sich deshalb nicht prüfen. Parlamentsdokumente können als Datei importiert werden. | `bundestag-dip` |
| [Lobbyregister des Bundestages](https://www.lobbyregister.bundestag.de/) | Deutscher Bundestag | Register und Verzeichnisse | Die Suche antwortet automatischen Abrufen mit einer Bot-Prüfung (HTTP 400, „Enodia“). Sperren werden nicht umgangen; die amtliche Schnittstelle verlangt einen Schlüssel und wurde nicht geprüft. | `lobbyregister` |

<!-- END generiert -->

## Nicht genutzt und warum

Die meisten nicht nutzbaren Quellen stehen mit Grund im Register (Tabelle „Im Register, aber nicht nutzbar“). Diese Entscheidungen
gehen darüber hinaus oder sind hier noch einmal zusammengefasst:

| Quelle oder Weg | Grund | Beleg |
|---|---|---|
| Yahoo Finance (inoffiziell) | Entscheidung 1 des Nutzers (17.12.2026): Die Schnittstelle ist inoffiziell, die Bedingungen verbieten automatischen Abruf. DAX und Euro Stoxx 50 erscheinen deshalb als „nicht verfügbar“, Gold und Silber monatlich von der Weltbank. | interne Projektnotizen, Register `yahoo-finance` |
| GPSJam | Entscheidung 2 des Nutzers: Der Betreiber nennt keine Lizenz und keine Erlaubnis. Die Ebene „Regionale GPS- und GNSS-Störungen“ bleibt leer, bis eine Erlaubnis vorliegt. | Register `gpsjam` |
| AISStream.io | Der Dienst endet laut Ankündigung am 31.12.2026; neue Schlüssel gibt es nicht. Keine neue Abhängigkeit (Anforderung 15). | Register `aisstream`, Entscheidung vom 19.12.2026 |
| Daten aus der VesselFinder-Website | Nein: Die Karte nutzt eine interne Schnittstelle, die Bedingungen erlauben das Auslesen nicht, und Programme bekommen HTTP 403. Die App öffnet die Karte nur als Ansicht (eingebettet oder im eigenen Fenster) und liest keine Daten daraus. Die Daten-API ist kostenpflichtig; ein bezahlter Zugang ist nicht gewünscht. | interne Projektnotizen (02:00 Uhr), Register `vesselfinder-api` |
| Live-Schiffe vor Deutschland auf der eigenen Karte | Kein freies Live-AIS für deutsche Gewässer. Möglich nur mit eigenem AIS-Empfänger plus AISHub oder bezahltem Zugang; offen. Native Schiffssymbole gibt es für finnische Gewässer (Digitraffic). | interne Projektnotizen, Register `aishub` |
| Schiffsfotos (Wikimedia) | Entscheidung des Nutzers vom 19.12.2026: keine Schiffsfotos. | interne Projektnotizen |
| FRED (CSV ohne Schlüssel) | Vom Anbieter gesperrt: Akamai antwortet Programmen mit HTTP 403, die Verbindung des Kerns bleibt ohne Antwort. Das wird nicht umgangen. Die Quelle steht ehrlich als gesperrt im Quellenmanager; mit kostenlosem FRED-Schlüssel (Quelle „FRED API“) gibt es die Reihen. | Register `fred`, `fred-api`, interne Projektnotizen |
| Verkehrskameras Hamburg | Nur Standorte; die Bilder sind laut Geoportal „aufgrund von rechtlichen Vorgaben“ abgeschaltet. | Register `hamburg-verkehrskameras`, interne Projektnotizen |
| Webcam-Bilder Baden-Württemberg (MobiData BW) | Bilder wegen der sicherheitspolitischen Lage nur behördenintern. | Register `mobidata-bw-webcams` |
| BayernInfo Verkehrskameras | Verwendung in anderen Publikationen nur mit Einwilligung. | Register `bayerninfo-webcams` |
| Autobahn-Webcams | Die Schnittstelle liefert für alle geprüften Autobahnen leere Listen (17. und 19.12.2026). | Register `autobahn-webcams` |
| Weitere deutsche Kameraportale (Verkehr.NRW, VMZ Niedersachsen, Hessen Mobil, VIZ Berlin, WSV, Häfen Kiel, Rostock, Bremerhaven) | Keine offenen Datensätze in GovData oder Mobilithek gefunden; Kameras nur in den Portalen selbst. Nicht bis zum Wortlaut geprüft. | interne Projektnotizen |
| EarthCam, SkylineWebcams | Keine offene Schnittstelle in den Quellenberichten belegt. EarthCam erscheint nur mit seinen offiziellen YouTube-Livestreams. | `docs/research/A-live-media-traffic.md`, `cameras.json` |
| PANOMAX | Keine offenen Nutzungsbedingungen für die Schnittstelle gefunden. | Register `panomax` |
| Kennzeichen- und ALPR-Kameras | Grundsätzlich nicht, ebenso keine Gesichts- oder Kennzeichenerkennung (Anforderung 09). | interne Projektnotizen |
| TV-Streams ohne offizielle Freigabe (CNN, CNBC, Bloomberg-HLS u. a.) | Entscheidung 3 des Nutzers: nur vom Sender veröffentlichte Streams und offizielle Player; sonst externer Link. ZDF spielt seit 18.12.2026 über den eigenen Stream des Senders. | interne Projektnotizen, Register `tv-*` |
| Reuters, Associated Press | Kein nutzbarer freier Feed (Reuters-Feeds abgeschaltet, AP antwortet mit 403). | `docs/research/B-news-conflict.md` |
| Bundestag, Bundesregierung, Auswärtiges Amt, Bundesbank | Bot-Prüfungen gegenüber Programmen; nicht umgangen. Reisewarnungen kommen vom US-Außenministerium, Wechselkurse von der EZB. | Register `bundestag-web`, `bundesregierung`, `auswaertiges-amt`, `bundesbank` |
| ACLED, ReliefWeb, UCDP-API, OpenSky, OpenCorporates u. a. | Nur mit Konto oder Schlüssel des Nutzers. Ohne hinterlegten Schlüssel ruft die App sie nicht ab. | Abschnitt „Einrichtung der Quellen mit Schlüssel“ |
| Eigener ADS-B-Empfänger | Der Kern sperrt private Netzadressen (Schutz vor SSRF); eine Ausnahme ist nicht eingebaut. | Register `adsb-receiver` |

## Pflege dieser Datei

- Nach jeder Änderung an `src/sources/*.source.ts`, `crates/gotham-core/hosts.json` oder `secrets.json`: `npm run docs:sources`.
- `npm run docs:sources -- --check` prüft nur, ob die Datei aktuell ist (Exit-Code 1, wenn nicht).
- Das Skript lädt das Register über Vite (ohne Port) und führt jeden Verbindungstest gegen einen nachgebildeten Kern aus. Dabei geht
  keine Anfrage ins Netz; erfasst wird nur, welchen Host der Test anfragen würde.
- Was nicht im Register steht (Schwerpunktquellen, mitgelieferte Daten, „Nicht genutzt und warum“), wird von Hand gepflegt.
