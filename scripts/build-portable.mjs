// Baut die portable Version: Release-EXE ohne Installer, Ordner mit Markierung, LIESMICH und leerem Datenordner, dazu ein ZIP.
// Aufruf: npm run app:portable  (mit --skip-build nur neu packen, aus der vorhandenen target\release\palantir-gotham.exe)
// Ergebnis: target\release\portable\Palantir GOTHAM Portable\ und target\release\portable\Palantir GOTHAM Portable <Version>.zip,
// das ZIP zusätzlich in setups\.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const conf = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const VERSION = conf.version;
const NAME = 'Palantir GOTHAM Portable';
const RELEASE = join(ROOT, 'target', 'release');
const SOURCE_EXE = join(RELEASE, 'palantir-gotham.exe');
const OUT = join(RELEASE, 'portable');
const DIR = join(OUT, NAME);
const ZIP = join(OUT, `${NAME} ${VERSION}.zip`);
const SETUPS = join(ROOT, 'setups');

const fail = (message) => { console.error(`build-portable: ${message}`); process.exit(1); };
const mb = (bytes) => `${(bytes / 1_048_576).toFixed(1)} MB`;
/** Windows-Zeilenenden und BOM, damit auch ältere Editoren die Umlaute richtig zeigen */
const text = (lines) => '\uFEFF' + lines.join('\r\n') + '\r\n';

/** `command` ist eine feste Zeile ohne Nutzereingaben; npx ist unter Windows eine .cmd-Datei und braucht die Shell. */
function run(command, env = {}) {
  console.log(`> ${command}`);
  const r = spawnSync(command, { cwd: ROOT, stdio: 'inherit', shell: true, env: { ...process.env, ...env } });
  if (r.error) fail(`${command}: ${r.error.message}`);
  if (r.status !== 0) fail(`${command} endete mit Code ${r.status}`);
}

const MARKER = text([
  'Diese Datei schaltet Palantir GOTHAM in den Portable-Modus.',
  '',
  'Solange sie neben "Palantir GOTHAM.exe" liegt, speichert das Programm alles im Ordner "data" daneben:',
  'Datenbank, Dokumente, Einstellungen, Browserprofil, Fensterposition und die API-Schlüssel (im Klartext).',
  'Ohne diese Datei verhält sich die EXE wie die installierte Version und nutzt %APPDATA%\\Palantir GOTHAM.',
  '',
  'Näheres steht in LIESMICH.txt.',
]);

const README = text([
  `Palantir GOTHAM Portable ${VERSION}`,
  '='.repeat(`Palantir GOTHAM Portable ${VERSION}`.length),
  '',
  'Diese Version läuft ohne Installation, zum Beispiel von einem USB-Stick. Alles, was das Programm speichert,',
  'liegt im Ordner "data" neben der EXE.',
  '',
  '1. Einrichten',
  '- Den ganzen Ordner "Palantir GOTHAM Portable" aus dem ZIP auf den Stick entpacken, nicht nur die EXE.',
  '- "portable.txt" muss neben "Palantir GOTHAM.exe" liegen. Ohne diese Datei verhält sich die EXE wie die',
  '  installierte Version und nutzt die Daten unter %APPDATA%\\Palantir GOTHAM.',
  '',
  '2. Starten',
  '- "Palantir GOTHAM.exe" doppelklicken. Administratorrechte sind nicht nötig.',
  '- Windows SmartScreen kann warnen, weil die Datei nicht signiert ist: "Weitere Informationen" > "Trotzdem ausführen".',
  '- Voraussetzung auf jedem PC: Microsoft Edge WebView2 Runtime. Unter Windows 11 ist sie immer vorhanden, unter',
  '  Windows 10 fast immer. Fehlt sie, startet das Programm nicht; dann bei Microsoft die "WebView2 Runtime" (Evergreen)',
  '  installieren.',
  '- Installierte und portable Version können gleichzeitig laufen, jede mit ihren eigenen Daten. Ein zweiter Start',
  '  derselben Kopie holt nur das vorhandene Fenster nach vorn.',
  '',
  '3. Übernahme beim ersten Start',
  'Ist der Ordner "data" noch leer und gibt es auf dem PC eine installierte Version mit Daten oder API-Schlüsseln,',
  'fragt das Programm vor dem Start: "Daten und Schlüssel von diesem PC übernehmen?"',
  '- Ja: Datenbank (Fälle, Objekte, Meldungen, Einstellungen, Quellen-Schalter), importierte Dokumente und die',
  '  API-Schlüssel aus dem Windows-Anmeldespeicher werden nach "data" kopiert. Die installierte Version und ihre Daten',
  '  bleiben unverändert; sie darf dabei sogar laufen. Auf einem langsamen Stick kann das Kopieren einige Minuten',
  '  dauern, das Fenster erscheint danach.',
  '- Nein: Start mit leerem Datenordner. Die Frage kommt dann nicht wieder.',
  '- Schlägt das Kopieren fehl, nennt das Programm den Grund und lässt die Wahl: leer starten oder beenden und beim',
  '  nächsten Start erneut versuchen.',
  'Sicherungen (.gbak) und Protokolle der installierten Version werden nicht kopiert.',
  '',
  '4. Wo liegt was?',
  '  data\\gotham.db          Datenbank',
  '  data\\documents\\         importierte Originaldateien',
  '  data\\secrets.json       API-Schlüssel, IM KLARTEXT, ohne Passwort',
  '  data\\backups\\           Sicherungen aus der App (Einstellungen > Sicherung)',
  '  data\\exports\\           Exporte (Berichte, PDF, CSV, GeoJSON ...)',
  '  data\\logs\\              Protokoll',
  '  data\\webview\\           Browserprofil des Programmfensters (Zwischenspeicher, Cookies eingebetteter Player)',
  '  data\\window-state.json  Fensterposition und -größe',
  '',
  '5. Sicherheit',
  '- Die API-Schlüssel liegen unverschlüsselt in data\\secrets.json (so gewünscht, kein Passwort). Den Ordner deshalb',
  '  nur auf verschlüsselten Datenträgern aufbewahren (z. B. VeraCrypt) und nicht weitergeben.',
  '- Die EFS-Verschlüsselung unter Einstellungen > Datenbank ist in der portablen Version abgeschaltet: Sie würde die',
  '  Daten an das Windows-Konto eines PCs binden, auf anderen PCs ließen sie sich nicht mehr öffnen.',
  '- Desktop-Benachrichtigungen erscheinen in der portablen Version nur im Programm: Windows würde ihren Text sonst',
  '  auf dem PC speichern.',
  '- Der Discord-Status ist wie in der installierten Version standardmäßig aus.',
  '- Was trotzdem auf dem PC bleibt: Windows selbst vermerkt gestartete Programme (z. B. Prefetch, Registry-Einträge',
  '  mit dem Pfad der EXE), der Grafiktreiber legt Shader-Zwischenspeicher an, Links aus dem Programm öffnen den',
  '  Standardbrowser des PCs (dessen Verlauf), "Im Explorer zeigen" nutzt den Explorer. Die Zwischendatei beim',
  '  PDF-Druck liegt im Datenordner (data\\tmp) und wird sofort gelöscht.',
  '',
  '6. Wichtig',
  '- Dieselbe Kopie nie gleichzeitig auf zwei PCs starten (z. B. über eine Netzwerkfreigabe oder einen Cloud-Ordner):',
  '  Die Datenbank kann dabei beschädigt werden.',
  '- Den Stick erst abziehen, wenn das Programm beendet ist.',
  '- Sicherung: Programm beenden und den ganzen Ordner "data" an einen sicheren (verschlüsselten) Ort kopieren.',
  '  Zusätzlich gibt es Einstellungen > Sicherung (Datenbank und Dokumente, ohne Schlüssel).',
  '- Neue Version: die neue "Palantir GOTHAM.exe" über die alte kopieren; "data" und "portable.txt" bleiben.',
]);

if (process.platform !== 'win32') fail('nur unter Windows');
const skipBuild = process.argv.includes('--skip-build');
if (!skipBuild) {
  // tauri build baut vorher die Oberfläche (beforeBuildCommand) und dann die Release-EXE; kein Installer
  run('npx tauri build --no-bundle', { CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? '6' });
}
if (!existsSync(SOURCE_EXE)) fail(`${SOURCE_EXE} fehlt (ohne --skip-build bauen)`);

// Ein schon benutzter Datenordner wird nie überschrieben
const dataDir = join(DIR, 'data');
if (existsSync(dataDir) && readdirSync(dataDir).length) fail(`${dataDir} enthält Daten; bitte erst wegschieben`);
rmSync(DIR, { recursive: true, force: true });
rmSync(ZIP, { force: true });
mkdirSync(dataDir, { recursive: true });
copyFileSync(SOURCE_EXE, join(DIR, 'Palantir GOTHAM.exe'));
writeFileSync(join(DIR, 'portable.txt'), MARKER);
writeFileSync(join(DIR, 'LIESMICH.txt'), README);

// bsdtar von Windows schreibt ZIP und nimmt auch den leeren Ordner "data" auf (Compress-Archive lässt ihn weg)
const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
if (!existsSync(tar)) fail(`${tar} fehlt (ab Windows 10 1803 vorhanden)`);
const zipped = spawnSync(tar, ['-a', '-c', '-f', ZIP, '-C', OUT, NAME], { stdio: 'inherit' });
if (zipped.error || zipped.status !== 0) fail(`ZIP fehlgeschlagen: ${zipped.error?.message ?? `Code ${zipped.status}`}`);

mkdirSync(SETUPS, { recursive: true });
const copy = join(SETUPS, `${NAME} ${VERSION}.zip`);
copyFileSync(ZIP, copy);

console.log(`\nOrdner: ${DIR}`);
console.log(`  Palantir GOTHAM.exe  ${mb(statSync(join(DIR, 'Palantir GOTHAM.exe')).size)}`);
console.log(`ZIP:    ${ZIP}  ${mb(statSync(ZIP).size)}`);
console.log(`Kopie:  ${copy}`);
