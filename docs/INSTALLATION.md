# Installation von Palantir GOTHAM

Stand: 19.12.2026, Version 1.0.0. Diese Anleitung beschreibt den Windows-Installer (NSIS), den `npm run app:build` erzeugt.
Den Bau selbst beschreibt die [README](../README.md#release-build-und-installer).

## Voraussetzungen

- Windows 11 (64 Bit). Windows 10 sollte funktionieren, ist aber nicht geprüft.
- **Microsoft Edge WebView2 Runtime.** Unter Windows 11 ist sie Teil des Systems. Fehlt sie, lädt der Installer sie selbst herunter
  (dafür ist eine Internetverbindung nötig).
- Freier Platz für Programm und Daten. Die Größe des Programms steht nach dem ersten Release-Build fest; allein Erkennungsmodell
  und Texterkennung belegen rund 45 MB. Die Datenbank wächst mit gespeicherten Meldungen, Dokumenten und Sicherungen.
- Für Live-Daten eine Internetverbindung. Gespeicherte Daten, Fälle, Dokumente und die lokale Grundkarte gehen auch ohne Netz.
- Keine Administratorrechte nötig.

## Installer ausführen

1. `Palantir GOTHAM_1.0.0_x64-setup.exe` starten. Nach dem Bau liegt die Datei unter `target\release\bundle\nsis\`.
2. **Windows SmartScreen:** Der Installer ist nicht signiert. Windows kann deshalb „Der Computer wurde durch Windows geschützt“
   melden. Wenn Sie die Datei selbst gebaut haben: „Weitere Informationen“ → „Trotzdem ausführen“.
3. Die Sprache des Installers folgt der Sprache von Windows: Deutsch, bei englischem Windows Englisch. Bei anderen Sprachen erscheint
   Deutsch.
4. Zielordner bestätigen. Standard ist `%LOCALAPPDATA%\Palantir GOTHAM` (installiert nur für das aktuelle Benutzerkonto).
5. Auf der letzten Seite:
   - **„Desktop-Verknüpfung erstellen“** ist vorausgewählt. Haken lassen, wenn Sie das Symbol auf dem Desktop möchten.
   - „Palantir GOTHAM ausführen“ startet die App sofort.

Der Installer legt immer einen Eintrag im **Startmenü** an („Palantir GOTHAM“). Programm, Verknüpfungen, Installer und Taskleiste
zeigen das Palantir-Symbol (weiß auf Schwarz); im fertigen Installer ist das bei der Abnahme zu prüfen (AK 3).

**Stille Installation** (z. B. per Skript): `"Palantir GOTHAM_1.0.0_x64-setup.exe" /S`. Dabei entsteht die Desktop-Verknüpfung
automatisch.

## Erster Start

- Ein Startbildschirm zeigt die echten Schritte (Workspace, Datenbank, Geodaten, Datenquellen, Module, KI).
- Danach öffnet sich das Dashboard „Globale Lage“ mit Deutschland in der Mitte der Karte.
- Die Datenbank wird beim ersten Start im Datenordner angelegt (siehe unten).
- Es läuft immer nur ein Programmfenster. Ein zweiter Start holt das vorhandene Fenster nach vorn.
- Schlüssel für Quellen und für GOTHAM AI trägt man in der App ein (Einstellungen → Datenquellen bzw. Claude AI). Siehe
  [CLAUDE-API.md](CLAUDE-API.md) und [DATENQUELLEN.md](DATENQUELLEN.md).

## Wo liegen die Daten?

| Was | Ort |
|---|---|
| Programmdateien | `%LOCALAPPDATA%\Palantir GOTHAM` (Standard, im Installer änderbar) |
| **Datenordner** (alles, was Sie anlegen) | `%APPDATA%\Palantir GOTHAM` |
| Datenbank (Fälle, Objekte, Meldungen, Ereignisse, Einstellungen, Arbeitsbereiche, KI-Verlauf und -Verbrauch) | `%APPDATA%\Palantir GOTHAM\gotham.db` |
| Importierte Originaldateien | `%APPDATA%\Palantir GOTHAM\documents\` |
| Sicherungen (`.gbak`) | `%APPDATA%\Palantir GOTHAM\backups\` |
| Protokoll des Kerns | `%APPDATA%\Palantir GOTHAM\logs\gotham.log` |
| Fensterposition und -größe | `%APPDATA%\Palantir GOTHAM\window-state.json` |
| Exporte (Berichte, CSV, GeoJSON …) | `Downloads\Palantir GOTHAM` |
| Browserprofil des Programmfensters (WebView2: Zwischenspeicher, Cookies eingebetteter Player) | `%LOCALAPPDATA%\local.gotham.workspace` |
| API-Schlüssel | Windows-Anmeldespeicher (Anmeldeinformationsverwaltung → Generische Anmeldeinformationen, Einträge `<name>.Palantir GOTHAM`) |

`%APPDATA%` ist in der Regel `C:\Users\<Name>\AppData\Roaming`, `%LOCALAPPDATA%` ist `C:\Users\<Name>\AppData\Local`.
Den Ordner öffnet man über die Adresszeile des Explorers, z. B. mit `%APPDATA%\Palantir GOTHAM`.

**Verschlüsseln:** Unter Einstellungen → Datenbank lässt sich der ganze Datenordner mit Windows EFS verschlüsseln. Danach kann nur
dieses Benutzerkonto die Daten lesen. Das EFS-Zertifikat sollte man sichern (Windows: „Dateiverschlüsselungszertifikat verwalten“).

**Anderer Datenordner:** Ist die Umgebungsvariable `GOTHAM_DATA_DIR` gesetzt, nutzt die App diesen Ordner statt `%APPDATA%\Palantir GOTHAM`.
Dann liegen dort auch Browserprofil (`webview\`) und Exporte (`exports\`). Gedacht für Tests und ein zweites, getrenntes Profil.

## Sicherung der Daten

**In der App** (empfohlen): Einstellungen → Sicherung → „Sicherung anlegen“.
- Gesichert wird die ganze Datenbank samt importierter Originaldateien in eine Datei `backups\gotham-JJJJMMTT-HHMMSS.gbak`.
- Mit Passphrase (mindestens 8 Zeichen) wird die Sicherung verschlüsselt. Ohne Passphrase lässt sie sich dann nicht öffnen.
- API-Schlüssel gehören nicht dazu; sie bleiben im Windows-Anmeldespeicher.
- Eine automatische Sicherung gibt es noch nicht. Sicherungen bitte von Hand anlegen, vor allem vor einem Update.

**Wiederherstellen:** Einstellungen → Sicherung → Liste → „Wiederherstellen …“. Die App prüft die Datei zuerst. Vor dem Ersetzen
legt sie automatisch eine Sicherheitskopie des aktuellen Stands an. Danach das Fenster neu laden.

**Auf einen anderen Rechner umziehen:** Die `.gbak`-Datei in den Ordner `%APPDATA%\Palantir GOTHAM\backups\` des neuen Rechners
kopieren (Ordner bei Bedarf anlegen, App einmal starten), dann in der App wiederherstellen. Schlüssel dort neu eintragen.

**Von Hand:** App schließen und den ganzen Ordner `%APPDATA%\Palantir GOTHAM` kopieren. Bei laufender App ist die Kopie der Datenbank
nicht zuverlässig.

## Aktualisieren

1. In der App eine Sicherung anlegen.
2. App schließen.
3. Den neuen Installer ausführen. Er ersetzt die Programmdateien im bisherigen Ordner. Datenordner, Schlüssel und Verknüpfungen
   bleiben erhalten.
4. Beim ersten Start bringt die App die Datenbank selbst auf den neuen Stand (Migrationen).

Eine **ältere** Version nicht über eine neuere installieren: Hat die Datenbank schon ein neueres Schema, startet die ältere App nicht
(Meldung „database schema version … is newer than this app supports“).

## Deinstallieren

Windows-Einstellungen → Apps → Installierte Apps → „Palantir GOTHAM“ → Deinstallieren (oder `uninstall.exe` im Programmordner).

- Entfernt werden Programmdateien, Startmenü-Eintrag und Desktop-Verknüpfung.
- Das Kästchen **„Lösche die Anwendungsdaten“** löscht nur `%APPDATA%\local.gotham.workspace` und `%LOCALAPPDATA%\local.gotham.workspace`
  (Browserprofil und Zwischenspeicher des Programmfensters).

**Erhalten bleiben in jedem Fall:**
- der Datenordner `%APPDATA%\Palantir GOTHAM` mit Datenbank, Dokumenten, Sicherungen und Protokollen,
- die API-Schlüssel im Windows-Anmeldespeicher,
- Exporte unter `Downloads\Palantir GOTHAM`.

Eine spätere Neuinstallation findet die Daten also wieder. **Vollständig entfernen:**
1. Vorher in der App die Schlüssel löschen (Einstellungen → Datenquellen bzw. Claude AI) oder nach der Deinstallation in der
   Anmeldeinformationsverwaltung die Einträge `….Palantir GOTHAM` entfernen.
2. Den Ordner `%APPDATA%\Palantir GOTHAM` löschen (vorher sichern, falls Sie die Daten noch brauchen).

## Portable-Version

Für den USB-Stick gibt es eine Version ohne Installation: `Palantir GOTHAM Portable 1.0.0.zip` (Bau: `npm run app:portable`,
Ergebnis unter `target\release\portable\`, Kopie in `setups\`). Im ZIP liegt der Ordner `Palantir GOTHAM Portable` mit
`Palantir GOTHAM.exe`, `portable.txt`, `LIESMICH.txt` und dem leeren Ordner `data`. Den ganzen Ordner auf den Stick entpacken.

**Erkennung:** Liegt `portable.txt` neben der EXE, ist der Datenordner `<EXE-Ordner>\data`. Ohne diese Datei verhält sich dieselbe EXE
wie die installierte Version. `GOTHAM_DATA_DIR` hat weiterhin Vorrang.

**Was im Ordner `data` liegt:** alles, was sonst im Datenordner liegt (Datenbank, `documents\`, `backups\`, `logs\`,
`window-state.json`), dazu das Browserprofil (`webview\`), die Exporte (`exports\`), die Zwischendatei beim PDF-Druck (`tmp\`,
wird sofort gelöscht) und die **API-Schlüssel in `data\secrets.json` im Klartext**. Ein Passwort gibt es bewusst nicht (Entscheidung
des Nutzers); den Ordner deshalb nur auf verschlüsselten Datenträgern aufbewahren (z. B. VeraCrypt). Auch Tauris eigene App-Ordner
zeigen in den Datenordner, sodass nichts unter `%APPDATA%` oder `%LOCALAPPDATA%` angelegt wird. Die Schlüssel bleiben im Kern:
Die Oberfläche sieht wie bisher nur „vorhanden“, die letzten vier Zeichen und die gebundenen Hosts.

**Erster Start, Übernahme:** Hat `data` noch keine Datenbank und gibt es auf dem PC eine installierte Version mit Daten
(`%APPDATA%\Palantir GOTHAM\gotham.db`) oder Schlüsseln im Windows-Anmeldespeicher, fragt ein Windows-Dialog vor dem Öffnen der
Datenbank: „Daten und Schlüssel von diesem PC übernehmen?“
- **Ja:** Die Datenbank wird über die SQLite-Backup-API kopiert (lesende Verbindung, konsistenter Stand einschließlich WAL, auch wenn
  die installierte Version gerade läuft; ist sie geschlossen, wird die Datei Byte für Byte kopiert, damit neben ihr nichts entsteht).
  Danach `documents\` und die vorhandenen Schlüssel in `data\secrets.json`. Die installierte Version und ihre Daten werden nie
  verändert. Sicherungen und Protokolle werden nicht kopiert.
- **Nein:** leerer Start; die Frage kommt nicht wieder.
- **Fehler beim Kopieren der Datenbank:** Es bleibt nichts zurück, der Dialog nennt den Grund. Ja = leer starten, Nein = beenden und
  beim nächsten Start erneut fragen. Probleme mit einzelnen Dokumenten oder Schlüsseln listet ein Hinweis nach der Übernahme auf.
- Für automatische Läufe ersetzt die Umgebungsvariable `GOTHAM_PORTABLE_IMPORT=yes` bzw. `no` den Dialog.

**Nebeneinander:** Installierte und portable Version laufen gleichzeitig; die portable Kopie hat eine eigene Einzelinstanz-Kennung, die aus
dem Pfad ihres Datenordners abgeleitet ist. Zwei Starts derselben Kopie bleiben eine Instanz. Dieselbe Kopie nicht gleichzeitig auf zwei
PCs öffnen (Netzwerkfreigabe, Cloud-Ordner).

**Abweichungen in der portablen Version:**
- Die EFS-Verschlüsselung (Einstellungen → Datenbank) wird abgelehnt: Sie würde die Daten an das Windows-Konto eines PCs binden.
- Desktop-Benachrichtigungen erscheinen nur im Programm, weil Windows ihren Text sonst auf dem PC speichert.
- `system.info` meldet `portable: true`.

**Was trotzdem auf dem PC bleibt:** Windows vermerkt gestartete Programme selbst (Prefetch, Registry-Einträge mit dem Pfad der EXE,
SmartScreen), der Grafiktreiber legt Shader-Zwischenspeicher an, Links öffnen den Standardbrowser des PCs, „Im Explorer zeigen“ nutzt den
Explorer. Die Voraussetzung WebView2 Runtime gilt auf jedem PC; unter Windows 11 ist sie vorhanden.

**Sicherung und Update:** Programm beenden und den Ordner `data` kopieren. Für ein Update nur `Palantir GOTHAM.exe` ersetzen.

## Fehlerbehebung

| Problem | Ursache und Abhilfe |
|---|---|
| SmartScreen blockiert den Installer | Unsignierter Installer. „Weitere Informationen“ → „Trotzdem ausführen“, wenn die Datei aus Ihrem eigenen Build stammt. |
| Installer meldet ein Problem mit WebView2 | Internetverbindung prüfen (der Installer lädt WebView2 nach) oder die WebView2 Runtime von Microsoft selbst installieren, dann erneut starten. |
| Meldung „Palantir GOTHAM konnte nicht gestartet werden“ | Der Text nennt den Grund. „Datenordner … kann nicht angelegt werden“: Schreibrechte für `%APPDATA%` prüfen. „Datenbank … kann nicht geöffnet werden“: Datenbank beschädigt oder neueres Schema (siehe Aktualisieren); aus einer Sicherung wiederherstellen. |
| Das Fenster öffnet sich nicht, die App läuft aber | Es läuft schon eine Instanz. Ein erneuter Start holt sie nach vorn; sonst im Task-Manager den Prozess „Palantir GOTHAM“ beenden. |
| Karte zeigt nur die dunkle Grundkarte | Ohne Netz oder bei gesperrtem Kachelanbieter bleibt die lokale Grundkarte. Netz prüfen, Kartenmodus wechseln. |
| Eine Ebene oder Quelle zeigt „Abruf fehlgeschlagen“ oder „vom Anbieter gesperrt“ | Ausfall beim Anbieter. Einstellungen → Diagnose zeigt den Zustand aller Quellen und den letzten Fehler; der Quellenmanager hat je Quelle einen Verbindungstest. |
| „Schlüssel fehlt“ bei einer Quelle | Schlüssel in der App eintragen (Einstellungen → Datenquellen). Welche Quellen einen brauchen: [DATENQUELLEN.md](DATENQUELLEN.md). |
| GOTHAM AI sendet nicht | Schlüssel, Budget, Modellzuweisung und Offline-Modus prüfen: [CLAUDE-API.md](CLAUDE-API.md#10-fehlerbehebung). |
| Fehler melden | Einstellungen → Diagnose: Systemangaben, Protokoll des Kerns und Diagnosebericht. Das Protokoll liegt auch unter `%APPDATA%\Palantir GOTHAM\logs\gotham.log`. Schlüssel stehen darin nicht. |
