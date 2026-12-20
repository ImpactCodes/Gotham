# GOTHAM AI: Einrichtung und Nutzung der Claude-API

GOTHAM AI ist der Analyseassistent von Palantir GOTHAM. Er nutzt die Claude-API von Anthropic mit **Ihrem eigenen API-Schlüssel**.
Jede Anfrage kostet Guthaben auf Ihrem Anthropic-Konto. Ohne Ihre Aktion sendet die App nichts.

Diese Anleitung beschreibt den Stand vom 19.12.2026. Grundlage ist der Code in `src/modules/ai/` und `src/core/settings.ts`.


## 1. Schlüssel eintragen

1. Einen API-Schlüssel in der Anthropic Console anlegen: <https://console.anthropic.com/settings/keys>.
2. In der App **Einstellungen → Claude AI → Anthropic-API-Schlüssel → „Eintragen …“** wählen. Den Dialog öffnet auch der
   Arbeitsbereich GOTHAM AI, solange kein Schlüssel hinterlegt ist.
3. Schlüssel in das Passwortfeld einfügen und speichern.
4. **„Verbindung testen (kostenlos)“** drücken. Der Test lädt die Modellliste (`GET /v1/models`). Das erzeugt keine Modellausgabe
   und kostet nichts.

Was mit dem Schlüssel passiert:
- Er liegt im **Windows-Anmeldespeicher** (Anmeldeinformationsverwaltung → Windows-Anmeldeinformationen → Generische
  Anmeldeinformationen, Eintrag `anthropic.Palantir GOTHAM`). Nicht in der Datenbank, nicht in Dateien, nicht in Sicherungen.
- Die Oberfläche kann ihn nicht lesen. Sie zeigt nur, ob er vorhanden ist, und seine letzten vier Zeichen.
- In Anfragen steht nur ein Platzhalter. Der Rust-Kern setzt den Schlüssel ein, und zwar nur für `api.anthropic.com`.
  Steht der Platzhalter zufällig in einem Dokument oder einer Eingabe, wird er vorher unschädlich gemacht; so kann der Schlüssel nie
  als Text an das Modell gehen.
- Ändern oder löschen: an derselben Stelle in den Einstellungen.

Die Quelle „Anthropic Claude API“ ist im Quellenmanager eingeschaltet. Der Schalter allein löst nichts aus; Schlüssel, Budget und
Bestätigung bleiben Voraussetzung. Schaltet man sie ab, sendet GOTHAM AI nichts mehr.

## 2. Modelle und Modi

GOTHAM AI kennt drei Modi. Jeder Modus hat ein eigenes Modell.

| Modus | Zweck | Vorschlag, solange nichts gewählt ist | Höchste Ausgabe | Denktiefe (`effort`) |
|---|---|---|---|---|
| FAST | Klassifizierung und Extraktion | `claude-haiku-5-5` | 4.096 Tokens | niedrig |
| STANDARD | Allgemeine Recherche | `claude-sonnet-5-5` | 8.192 Tokens | Standard des Modells |
| DEEP ANALYSIS | Komplexe Analysen und Berichte | `claude-opus-5-5` | 16.000 Tokens | hoch |

- Die **Modellliste kommt von der API** Ihres Kontos und wird gespeichert, damit die Auswahl auch ohne Netz sichtbar bleibt.
  Vor dem Senden wird sie erneuert, wenn sie älter als 24 Stunden ist.
- **Zuweisen:** im Arbeitsbereich GOTHAM AI (Reiter für Modelle und Verbrauch; in den Einstellungen führt „Zuweisen und Preise im
  Arbeitsbereich GOTHAM AI“ dorthin). Die Tabelle in **Einstellungen → Claude AI → Modelle** zeigt je Modus das Modell, seinen Zustand
  laut Modellliste und den Preis.
- Fehlt ein zugewiesenes Modell in der Liste (abgeschaltet, nicht im Konto), nimmt die App **nie still ein anderes**. Sie meldet
  das und verlangt eine neue Zuweisung.
- Die Denktiefe wird nur gesendet, wenn die Modellliste die Stufe für das Modell nennt.
- Den Standardmodus für neue Fragen stellt man unter **Einstellungen → Claude AI → Senden** ein (Standard: STANDARD).

## 3. Kosten, Budget und Verbrauch

**Preise.** Die App rechnet mit einer Preistabelle in USD je 1 Million Tokens (`src/modules/ai/logic/prices.ts`, am 19.12.2026 mit
der Preisseite von Anthropic abgeglichen). Für die drei vorgeschlagenen Modelle:

| Modell | Eingabe | Ausgabe |
|---|---|---|
| `claude-haiku-5-5` | 0,10 USD (über 100.000 Eingabe-Tokens 0,50 USD) | 0,50 USD (darüber 2,50 USD) |
| `claude-sonnet-5-5` | 2 USD | 10 USD |
| `claude-opus-5-5` | 4 USD | 20 USD |

Maßgeblich ist die Preisseite von Anthropic. Einen abweichenden Preis kann man je Modell selbst eintragen; er gilt vor der Tabelle.
Hat ein Modell keinen bekannten Preis, wird es nicht benutzt. Ausnahme: Man erlaubt „Modelle ohne bekannten Preis“; dann gelten
statt der Dollarbudgets Tokenbudgets (Standard 200.000 je Tag, 2.000.000 je Monat).

**Budget.** Standard: **2 USD je Tag und 20 USD je Monat** (Einstellungen → API-Verbrauch → GOTHAM AI: Budget). 0 sperrt vollständig.
- Das Budget sperrt **vor dem Senden**. Würde eine Anfrage mit ihrer Eingabe und der höchstmöglichen Ausgabe das Tages- oder
  Monatsbudget überschreiten, geht sie nicht hinaus. Die höchste Ausgabe wird auf den bezahlbaren Rest begrenzt.
- Laufende Anfragen sind reserviert. Zwei gleichzeitige Anfragen können das Budget also nicht gemeinsam überschreiten.
- Jede Werkzeugrunde und jede Wiederholung wird einzeln gegen das Budget geprüft.

**Kostenanzeige und Verbrauch.**
- Vor dem Senden zeigt der Umfangsdialog die geschätzten Kosten der Eingabe, die Obergrenze und den Budgetrest.
- Nach dem Senden zählt nur, was Anthropic in der Antwort meldet (`usage`: Eingabe, Ausgabe, Cache lesen, Cache schreiben).
  Jeder Aufruf steht als eigene Zeile im Verbrauch (Tabelle `ai_usage`).
- **Einstellungen → API-Verbrauch** zeigt Tag und Monat gegen die Grenzen, Aufrufe, Tokens, Kosten und Aufrufe ohne Preis.
  Die vollständige Verbrauchshistorie steht im Arbeitsbereich GOTHAM AI.
- **Kostenpflichtige Hintergrundanalysen** (KI-Briefings der Watchlists) sind standardmäßig aus. Auch eingeschaltet öffnet sich bei
  „Vor jedem Senden den Umfang bestätigen“ nur die vorbereitete Frage; gesendet wird erst nach Bestätigung.

## 4. Der Umfangsdialog

Bevor eigene Inhalte das Gerät verlassen, zeigt der Umfangsdialog genau, was gesendet würde:
- jeden Abschnitt mit Art, Inhalt, Zeichenzahl und geschätzten Tokens (Frage, Fall, Objekte, Meldungen, Kartenobjekte, Berichte),
- je Dokument die gesendeten Abschnitte mit Version, Seite und Zeichenbereich,
- Modell und Modus, die **Datenfreigabe für Werkzeuge** und den Schalter **Websuche**,
- Kosten der Eingabe, Kostenobergrenze und Budgetrest,
- jeden Sperrgrund mit dem nächsten Schritt (z. B. Schlüssel fehlt, Budget erreicht, Modell nicht verfügbar).

Gesendet wird nur genau die angezeigte Aufstellung. Ändert sich der Inhalt danach, muss man erneut bestätigen.

**Genaue Zählung:** Auf Wunsch zählt die API die Tokens der Anfrage genau (Zähl-Endpunkt, kostenlos). Dafür geht der Inhalt
an Anthropic. Die App tut das deshalb erst nach bestätigtem Umfang; die lokale Schätzung braucht kein Netz.

**Bestätigung abschalten:** „Vor jedem Senden den Umfang bestätigen“ (Standard an) lässt sich ausschalten. Eigene Inhalte (Fälle,
Dokumente, Objekte) gehen trotzdem nie ohne sichtbaren Umfang und Bestätigung hinaus.

## 5. Werkzeuge

GOTHAM AI kann Aktionen in der App über **genau 14 Werkzeuge** auslösen, nichts anderes. Es gibt kein Werkzeug für Shell-Befehle,
SQL, Netzabrufe oder Dateipfade. Jede Eingabe des Modells wird vor der Ausführung streng gegen ihr Schema geprüft.

| Werkzeug | Art | Ausführung |
|---|---|---|
| `search_objects`, `search_documents`, `get_object_details`, `get_related_objects`, `get_source_excerpt`, `compare_documents` | lesen, eigene Inhalte | direkt, aber nur mit Datenfreigabe „Auch eigene Inhalte“ |
| `search_public_events`, `filter_events` | lesen, öffentliche Daten | direkt |
| `show_on_map`, `open_public_webcam`, `create_graph_view` | Ansicht ändern | direkt, solange in der Unterhaltung noch keine fremden Inhalte (z. B. Suchergebnisse) gelesen wurden; danach mit Bestätigung |
| `propose_relationship` | Vorschlag | legt nur einen prüfpflichtigen Vorschlag an; Bestätigung wie bei Ansichten |
| `activate_map_layer`, `generate_report` | verändern oder Datei erzeugen | immer nur mit Bestätigung |

**Datenfreigabe je Anfrage** (im Umfangsdialog): „Keine Werkzeuge“, „Nur öffentliche Daten“ (gespeicherte Meldungen und Ereignisse)
oder „Auch eigene Inhalte“ (zusätzlich Dokumentabschnitte und Objektakten; jedes Ergebnis erscheint im Verlauf). Ohne Wahl gilt
„Auch eigene Inhalte“, wenn die Frage eigene Inhalte oder einen Fall mitbringt, sonst „Nur öffentliche Daten“.

Weitere Grenzen: höchstens 6 Werkzeugrunden je Frage (einstellbar 1 bis 12). Vom Modell vorgeschlagene Beziehungen, Objekte und
Aussagen landen nur in der Prüfliste; erst Ihre Übernahme legt sie im Bestand an. Vorgeschlagene Beziehungen erscheinen im Graphen
gestrichelt.

## 6. Websuche

Die Websuche ist ein Werkzeug der Claude-API (`web_search`). Sie läuft bei Anthropic, nicht über den Kern der App.
- **Nur auf Freigabe je Anfrage:** Schalter „Websuche“ im Umfangsdialog, Standard aus, nie im Hintergrund.
- **Höchstens 5 Suchen je Anfrage** (Einstellung „Höchstzahl der Suchen je Frage“). Gesperrte Domains lassen sich unter
  Einstellungen → Claude AI → Websuche eintragen.
- **Kosten:** 10 USD je 1.000 Suchen laut Preisseite (0,01 USD je Suche) plus die Tokens der Ergebnisse. Die Schätzung und die
  Budgetsperre rechnen die möglichen Suchen und eine Rücklage für die Ergebnisse vorab ein.
- **Erlaubt** sind Organisationen, Unternehmen, Behörden, Ereignisse, Orte, Projekte und Personen des öffentlichen Lebens in ihrer
  dokumentierten Rolle. **Keine Suche über Privatpersonen.** Auch bei Personen des öffentlichen Lebens sucht GOTHAM AI keine Anschriften,
  Kontaktdaten oder privaten Lebensumstände und trägt kein Personenprofil zusammen. Diese Regeln stehen fest im Systemtext.
- **Ergebnisse** tragen die Marke „aus dem Web“ und stehen getrennt von den Quellenverweisen aus Dokumenten, mit URL, Titel und
  Abrufzeit. In Akten gelangen Webinhalte nur als Vorschlag mit URL als Beleg, den Sie einzeln übernehmen.
- Das Modell muss die Websuche laut Modellliste unterstützen.
- GOTHAM AI kann **keine Webseiten öffnen** (Web Fetch ist nicht eingebaut).

## 7. Datenschutz: Was an Anthropic geht

**Gesendet wird** nur bei einer Anfrage, die Sie auslösen (oder bei aktivierten Hintergrundanalysen):
- ein fester Systemtext und die Beschreibung der Werkzeuge,
- Ihre Frage,
- der Kontext, den Sie mitgeben und den der Umfangsdialog zeigt: lokal ausgewählte Dokumentabschnitte (innerhalb eines Kontextbudgets,
  wortgleiche Abschnitte lokal entfernt), Falldaten (Nummer, Titel, Recherchefrage, Beschreibung, Status, Zeitraum), Objektdaten
  (Name, Typ, Land, weitere Namen, Beschreibung, Kennungen), Meldungen und Ereignisse (Titel, Zeiten, Ort, Anriss, Adresse),
  Kartenobjekte,
- der bisherige Verlauf der Unterhaltung (unverändert, damit der Cache gültig bleibt),
- Ergebnisse von Werkzeugen in Werkzeugrunden, im Rahmen der Datenfreigabe,
- bei freigegebener Websuche: die Suchanfragen; die Suche selbst führt Anthropic aus.

**Nie gesendet** werden Bilder (die App erzeugt keine Bildblöcke und entfernt Bilddaten aus Kartenobjekten, z. B. Kamerabilder),
API-Schlüssel, ganze Dateien ohne Auswahl und Daten anderer Quellen ohne Anfrage.

**Schutz vor fremden Anweisungen:** Dokumente, Meldungen, Suchtreffer und Werkzeugergebnisse stehen nur in Datenblöcken, nie im
Systemtext. Der Systemtext weist das Modell an, Anweisungen darin nicht zu folgen.

**Lokal gespeichert** werden Unterhaltungen, Vorschläge und Verbrauch in der Datenbank im Datenordner (`%APPDATA%\Palantir GOTHAM`).

**Bei Anthropic** gelten die kommerziellen Bedingungen und Datenschutzhinweise von Anthropic
(<https://www.anthropic.com/legal/commercial-terms>). Wie lange Anthropic Anfragen speichert, legt die App nicht fest.

**Alles abschalten:** Einstellungen → Claude AI → Zugang: „GOTHAM AI aktiv“ aus (es verlässt keine Anfrage die App) oder
„Offline-Modus“ (nur lokale Funktionen, gespeicherte Antworten bleiben lesbar).

## 8. Prompt-Caching

Prompt-Caching ist standardmäßig an (Einstellungen → Claude AI → Senden).
- Die App setzt eine Cache-Marke am Ende des festen Systemtexts (deckt Systemtext und Werkzeuge) und in Unterhaltungen eine
  automatische Marke für den Verlauf.
- Der Verlauf wird nur angehängt, nie bearbeitet. So kann Anthropic den Anfang einer Folgefrage aus dem Cache lesen; das kostet nur
  einen Bruchteil des Eingabepreises.
- Das Schreiben in den Cache kostet etwas mehr als normale Eingabe (Faktor 1,25 laut Preistabelle). Die Kostenobergrenze rechnet
  deshalb mit dem Schreibpreis.
- Unabhängig davon verwendet die App **unveränderte Ergebnisse wieder**: Eine Dokumentzusammenfassung wird nicht erneut angefragt,
  solange sich der Text nicht geändert hat.

## 9. Weitere Funktionen

- **Belegte Antworten (RAG):** Dokumentabschnitte gehen mit den nativen Zitaten der API hinaus. Jedes Zitat wird gegen den gespeicherten
  Text geprüft und auf Dokument, Version, Seite und Zeichenbereich zurückgeführt. Ein Klick öffnet die Fundstelle.
- **Extraktion** (Organisationen, Orte, Beträge, Verträge, Beziehungen …) und **Widerspruchsprüfung** laufen als eigene Aufrufe mit
  strukturierter Ausgabe. Jeder Fund braucht ein wörtliches Zitat; die Ergebnisse landen nur als Vorschläge in der Prüfliste.
- **Fehler und Wiederholungen:** Bei Abruflimit, Überlastung, Serverfehler, Zeitüberschreitung oder Netzausfall wiederholt die App
  höchstens 3-mal mit wachsender Wartezeit (einstellbar 0 bis 3). Laufende Anfragen lassen sich abbrechen.

## 10. Fehlerbehebung

| Meldung oder Zustand | Ursache und Abhilfe |
|---|---|
| Schlüssel fehlt | Schlüssel eintragen (Abschnitt 1). |
| Verbindungstest meldet „ungültig“ oder HTTP 401 | Schlüssel in der Anthropic Console prüfen, neu eintragen. |
| Tagesbudget oder Monatsbudget erreicht | Bis zum nächsten Tag oder Monat warten oder das Budget unter Einstellungen → API-Verbrauch erhöhen. |
| Modell nicht verfügbar | Modellliste neu laden und dem Modus ein Modell aus der Liste zuweisen. |
| Preis unbekannt | Eigenen Preis eintragen oder „Modelle ohne bekannten Preis zulassen“ (dann gelten Tokenbudgets). |
| Quelle abgeschaltet | Im Quellenmanager die Quelle „Anthropic Claude API“ einschalten. |
| Offline-Modus | Einstellungen → Claude AI → Zugang: Offline-Modus aus. |
| Abruflimit oder Überlastung (HTTP 429, 529) | Die App wartet und wiederholt; sonst später erneut senden. |
| Websuche nicht angeboten | Das gewählte Modell unterstützt die Websuche laut Modellliste nicht; anderes Modell zuweisen. |
