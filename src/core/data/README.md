# Ortsverzeichnis und Ländertabelle

| Datei | Inhalt | Quelle |
|---|---|---|
| `gazetteer.txt` | Orte, Regionen, deutsche Kreise | GeoNames |
| `countries.json` | ISO2, ISO3, FIPS, Namen (de/en), Mittelpunkt | GeoNames, CLDR (Namen, über Node), Natural Earth (Mittelpunkte) |
| `exonyms.mjs` | von Hand gepflegte deutsche und englische Namensformen | eigenes Verzeichnis, gegen GeoNames geprüft |
| `namesakes.json` | Zusatzweg: gleichnamige deutsche Orte, die in `gazetteer.txt` fehlen, nur mit Name und Kreis | von Hand, siehe unten |
| `build-gazetteer.mjs` | Erzeugungsskript, beschreibt auch das Dateiformat | eigenes Skript |

## Lizenz

Ortsdaten: [GeoNames](https://www.geonames.org/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Die Daten wurden gefiltert,
gerundet, um Namensformen ergänzt und in ein eigenes Format überführt. Die Quelle muss in der App genannt werden:
„Ortsdaten: GeoNames (CC BY 4.0), bearbeitet“. Natural Earth ist gemeinfrei.

## Neu erzeugen

`cities15000.zip`, `DE.zip`, `admin1CodesASCII.txt` und `countryInfo.txt` von <https://download.geonames.org/export/dump/> in einen Ordner
außerhalb des Projekts laden, die Archive entpacken, dann:

```
node src/core/data/build-gazetteer.mjs <Ordner> [Ausgabeordner]
```

Ohne Ausgabeordner überschreibt das Skript `gazetteer.txt` und `countries.json` hier. Stand der Rohdaten: 17.12.2026.
Das Skript ist seitdem geändert (eine Gemeinde fällt nicht mehr weg, nur weil es anderswo eine gleichnamige Siedlung gibt),
`gazetteer.txt` aber noch nicht neu erzeugt, weil die Rohdaten nicht vorliegen.

## Fehlende Orte (`namesakes.json`)

Fehlt ein Ort, dessen Namensvetter im Verzeichnis steht, wählt `locate` sonst stillschweigend den vorhandenen. Ein Eintrag
`{ "name", "district" (Gemeindeschlüssel des Kreises, 5 Stellen), "note" }` sagt `locate`, dass es den Ort gibt. Koordinaten und
Einwohnerzahl stehen bewusst nicht darin, weil sie ohne Rohdaten nicht belegt sind: Ohne Hinweis im Text gibt `locate` dann nur die
Region zurück, mit passendem Kreis („Schenefeld (Kreis Pinneberg)“) den Kreis. Nach dem Neuerzeugen steht der Ort selbst im Verzeichnis;
das Skript bricht dann mit einem Hinweis ab, bis der Eintrag entfernt ist.
