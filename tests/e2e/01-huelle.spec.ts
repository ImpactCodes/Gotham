/**
 * Start und Hülle: Splash, Logo (AK 2), Navigation, Tabs, Palette, Tastenkürzel (35), Bereiche, Abdocken,
 * Layout nach Neuladen (AK 26), Workspaces, Ausfall des Kerns (AK 28 für den Kern selbst), Fehlergrenze.
 * Alle Abläufe laufen gegen den echten Kern der Suite; Abrufe externer Quellen kommen aus Proben (siehe support/).
 */
import { core } from './support/core.ts';
import { expect, test, type GothamApp } from './support/fixtures.ts';

/** Bereiche aus 05.2 in fester Reihenfolge (Wortlaut der Anforderung). */
const NAV_05_2: [id: string, label: string][] = [
  ['global', 'GLOBAL MONITOR'], ['germany', 'DEUTSCHLAND'], ['map', 'WORLD MAP'], ['cameras', 'LIVE CAMERAS'], ['tv', 'LIVE TV'],
  ['aviation', 'AIR TRAFFIC'], ['maritime', 'MARITIME'], ['news', 'NEWSROOM'], ['conflict', 'CONFLICT MONITOR'], ['search', 'GLOBAL SEARCH'],
  // nicht in 05.2: Adresssuche direkt nach GLOBAL SEARCH (Wunsch des Nutzers, U18)
  ['address', 'ADDRESS'],
  ['objects', 'OBJECT EXPLORER'], ['graph', 'GRAPH'], ['timeline', 'TIMELINE'], ['cases', 'CASES'], ['documents', 'DOCUMENTS'],
  ['ai', 'GOTHAM AI'], ['reports', 'REPORTS'], ['sources', 'DATA SOURCES'], ['settings', 'SETTINGS'],
  // nicht in 05.2, aber Operations Mode (Abschnitt 30); steht nach den 19 festen Bereichen (src/shell/nav-model.ts)
  ['ops', 'OPERATIONS'],
];
/** Ansichten, die es heute gibt, mit ihrem Tabnamen und einem Merkmal ihres Inhalts. */
const VIEWS = [
  { nav: 'GLOBAL MONITOR', tab: 'Globale Lage', marker: '[data-area="live-tv"]' },
  { nav: 'WORLD MAP', tab: 'Weltkarte', marker: '[data-area="map"] .maplibregl-canvas' },
  { nav: 'LIVE CAMERAS', tab: 'Live-Kameras', marker: '.cams-view' },
  { nav: 'LIVE TV', tab: 'Live-TV', marker: '.tv-deck.is-view' },
  { nav: 'NEWSROOM', tab: 'Newsroom', marker: '.nw-room' },
];

const activeTab = (app: GothamApp) => app.page.locator('.sh-tabs [role=tab][aria-selected=true]');
const toasts = (app: GothamApp) => app.page.locator('.ui-toast-text');
/** Registrierte Ansichten der laufenden App (dieselbe Registry, die die Hülle liest). */
const registeredViews = (app: GothamApp) => app.page.evaluate(`(async () => {
  const { registry } = await import('/src/core/registry.ts');
  return [...registry.views.values()].map((v) => ({ id: v.id, de: v.de, more: v.nav === 'more' }));
})()`) as Promise<{ id: string; de: string; more: boolean }[]>;

test.describe('Start', () => {
  test('Splash zeigt die sieben echten Startschritte mit Ergebnis und verschwindet, ohne Seitenfehler', async ({ app, page, harness }) => {
    // Antworten des Kerns verzögern, damit die Schritte beobachtbar sind (der Start selbst hat keine Wartezeit)
    harness.switches.delayMs = 120;
    await page.goto('/');
    const splash = page.getByRole('status', { name: 'Palantir GOTHAM wird gestartet' });
    await expect(splash, 'Splash erscheint beim Start').toBeVisible();
    await expect(splash.locator('.sh-splash-word'), 'Splash zeigt den Schriftzug').toHaveText(/Palantir\s*GOTHAM/);
    const steps = splash.locator('.sh-boot-steps li');
    await expect(steps, 'Splash listet sieben Schritte').toHaveCount(7);
    expect(await splash.locator('.sh-boot-label').allTextContents(), 'Schritte tragen die Namen aus 03.4 in Startreihenfolge').toEqual([
      'Loading Local Database', 'Connecting Data Sources', 'Initializing Workspace', 'Initializing Geographic Engine',
      'Loading Intelligence Modules', 'Initializing AI Services', 'Workspace Ready',
    ]);
    const info = await core<{ schemaVersion: number }>('system.info');
    await expect(steps.first(), 'erster Schritt meldet das echte Ergebnis des Kerns (Dev-Core, Schema)').toContainText(new RegExp(`Dev-Core .*Schema ${info.schemaVersion}`));
    await expect(splash.locator('.sh-boot-steps li.is-running'), 'ein Schritt läuft sichtbar').toHaveCount(1);
    harness.switches.delayMs = 0;
    await app.ready();
    await expect(splash, 'Splash ist nach dem letzten Schritt verschwunden').toHaveCount(0);

    // Dasselbe Protokoll bleibt abrufbar: alle Schritte erledigt, mit gemessener Dauer
    await page.locator('.sh-nav-more').getByRole('button').click();
    await page.getByRole('menuitem', { name: 'Startprotokoll' }).click();
    const log = page.getByRole('dialog', { name: 'Startprotokoll' });
    await expect(log.locator('.sh-boot-steps li'), 'Startprotokoll enthält die sieben Schritte').toHaveCount(7);
    await expect(log.locator('.sh-boot-steps li.is-failed, .sh-boot-steps li.is-skipped, .sh-boot-steps li.is-pending'), 'kein Schritt fehlgeschlagen oder ausgelassen').toHaveCount(0);
    for (const ms of await log.locator('.sh-boot-ms').allInnerTexts()) expect(ms, 'jede Dauer ist gemessen').toMatch(/^\d+ ms$/);
    await expect(log.locator('.sh-boot-steps li').nth(1), 'Quellen-Schritt nennt echte Zahlen').toContainText(/\d+ von \d+ Quellen aktiv/);
    await page.keyboard.press('Escape');

    expect(app.unexpectedErrors(), 'keine Seiten- oder Konsolenfehler beim Start').toEqual([]);
  });

  test('AK 2: Logo mit transparentem Hintergrund und Schriftzug in der Navigation', async ({ app, page }) => {
    await app.open();
    const brand = page.getByRole('button', { name: 'Palantir GOTHAM' });
    await expect(brand, 'Logo-Schaltfläche sichtbar').toBeVisible();
    await expect(brand.locator('.sh-wordmark'), 'Schriftzug „Palantir GOTHAM“').toHaveText(/^Palantir\s*GOTHAM$/);
    const logo = brand.locator('img');
    await expect(logo, 'Logo als SVG aus public/brand').toHaveAttribute('src', /symbol\.svg$/);
    const px = await logo.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const c = document.createElement('canvas');
      c.width = 96; c.height = 96;
      const x = c.getContext('2d')!;
      x.drawImage(img, 0, 0, 96, 96);
      const d = x.getImageData(0, 0, 96, 96).data;
      const alpha = (cx: number, cy: number) => d[(cy * 96 + cx) * 4 + 3];
      let opaque = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 200) opaque++;
      const r = img.getBoundingClientRect();
      return { w: img.naturalWidth, corners: [alpha(0, 0), alpha(95, 0), alpha(0, 95), alpha(95, 95)], opaque, share: opaque / (96 * 96), shown: [r.width, r.height] };
    });
    expect(px.w, 'Logo ist geladen').toBeGreaterThan(0);
    expect(px.corners, 'Ecken des Logos sind durchsichtig (kein Hintergrund)').toEqual([0, 0, 0, 0]);
    expect(px.share, 'Logo zeichnet ein Motiv, aber keine volle Fläche').toBeGreaterThan(0.05);
    expect(px.share).toBeLessThan(0.9);
    expect(px.shown[0], 'Logo in der Navigation sichtbar groß').toBeGreaterThanOrEqual(16);
  });
});

test.describe('Navigation und Tabs', () => {
  test('Navigation zeigt genau die registrierten Ansichten in der Reihenfolge aus 05.2, nur als Symbol mit Namen darunter', async ({ app, page }) => {
    await app.open();
    const registered = await registeredViews(app);
    const ids = new Set(registered.filter((v) => !v.more).map((v) => v.id));
    for (const id of ['global', 'map', 'cameras', 'tv', 'news']) expect(ids.has(id), `Ansicht ${id} ist registriert`).toBe(true);
    const expected = NAV_05_2.filter(([id]) => ids.has(id));
    const shown = await page.locator('.sh-nav-list .sh-nav-item').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    // Was nicht in die Leiste passt, steht in fester Reihenfolge im Menü „Mehr“ (bei 1366 px Breite z. B. OPERATIONS)
    expect(shown.length, 'Leiste zeigt mindestens die 19 Bereiche aus 05.2, soweit registriert').toBeGreaterThanOrEqual(Math.min(19, expected.length));
    expect(shown, 'Leiste zeigt die registrierten Ansichten in fester Reihenfolge, keine erfundenen').toEqual(expected.slice(0, shown.length).map(([, label]) => label));
    const overflow = expected.slice(shown.length);
    if (overflow.length) {
      await page.locator('.sh-nav-more').getByRole('button').click();
      const names = await page.getByRole('menuitemcheckbox').or(page.getByRole('menuitem')).allInnerTexts();
      for (const [id, label] of overflow) {
        const de = registered.find((v) => v.id === id)!.de;
        expect(names.map((n) => n.trim()), `${label} steht im Menü „Mehr“`).toContain(de);
      }
      await page.keyboard.press('Escape');
    }
    for (const [id, label] of NAV_05_2) if (!ids.has(id)) await expect(app.navItem(label), `${label} fehlt, solange die Ansicht fehlt`).toHaveCount(0);
    // Entscheidung des Nutzers (19.12.): nur Symbole, der Name erscheint beim Überfahren unter dem Symbol
    const texts = await page.locator('.sh-nav-list .sh-nav-item').evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.trim()).filter(Boolean));
    expect(texts, 'Einträge der Leiste zeigen keinen Text, nur Symbole').toEqual([]);
    const item = app.navItem('WORLD MAP');
    await item.hover();
    const tip = page.locator('.ui-tooltip').filter({ hasText: 'WORLD MAP' });
    await expect(tip, 'Kurzinfo nennt den Namen des Bereichs').toBeVisible();
    const [b, tb] = [(await item.boundingBox())!, (await tip.boundingBox())!];
    expect(tb.y, 'Kurzinfo steht unter dem Symbol').toBeGreaterThanOrEqual(b.y + b.height - 1);
  });

  test('Wechsel zwischen GLOBAL MONITOR, WORLD MAP, LIVE CAMERAS, LIVE TV und NEWSROOM', async ({ app, page }) => {
    await app.open();
    for (const v of [...VIEWS.slice(1), VIEWS[0]]) {
      await app.nav(v.nav);
      await expect(activeTab(app), `Tab heißt nach dem Wechsel „${v.tab}“`).toHaveText(v.tab);
      await expect(page.locator(v.marker).first(), `${v.nav}: Inhalt der Ansicht erscheint`).toBeVisible();
      await expect(app.tabs(), 'Wechsel bleibt im selben Tab').toHaveCount(1);
    }
    expect(app.unexpectedErrors(), 'keine Fehler beim Wechsel der Ansichten').toEqual([]);
  });

  test('Tabs: neu (Strg+T und Knopf), umbenennen, umsortieren (Ziehen und Tastatur), schließen', async ({ app, page }) => {
    await app.open();
    await expect(app.tabs(), 'Erststart mit einem Tab').toHaveText(['Globale Lage']);
    await app.mouseAway();
    await page.keyboard.press('Control+t');
    await expect(app.tabs(), 'Strg+T öffnet einen Tab mit der Startansicht').toHaveText(['Globale Lage', 'Globale Lage']);
    await page.locator('.sh-tabs').getByRole('button', { name: 'Neuer Tab' }).click();
    await expect(app.tabs(), 'Knopf „Neuer Tab“ öffnet einen weiteren').toHaveCount(3);
    await app.nav('NEWSROOM');
    await expect(app.tabs(), 'Navigation wechselt die Ansicht des aktiven Tabs').toHaveText(['Globale Lage', 'Globale Lage', 'Newsroom']);

    await app.tabs().nth(1).dblclick();
    await page.getByRole('textbox', { name: 'Name des Tabs' }).fill('T1 Lage');
    await page.keyboard.press('Enter');
    await expect(app.tabs().nth(1), 'Doppelklick benennt den Tab um').toHaveText('T1 Lage');

    // Ziehen: dritter Tab an die erste Stelle
    const from = (await app.tabs().nth(2).boundingBox())!;
    const to = (await app.tabs().nth(0).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x - 20, from.y + 10, { steps: 4 });
    await page.mouse.move(to.x + 6, to.y + 10, { steps: 10 });
    await page.mouse.up();
    await expect(app.tabs(), 'Ziehen sortiert die Tabs um').toHaveText(['Newsroom', 'Globale Lage', 'T1 Lage']);
    // Tastatur: Strg+Umschalt+Pfeil rechts schiebt den fokussierten Tab
    await app.tabs().nth(0).focus();
    await page.keyboard.press('Control+Shift+ArrowRight');
    await expect(app.tabs(), 'Strg+Umschalt+Pfeil verschiebt den Tab').toHaveText(['Globale Lage', 'Newsroom', 'T1 Lage']);

    await page.getByRole('button', { name: 'T1 Lage schließen' }).click();
    await expect(app.tabs(), 'Schließen entfernt genau diesen Tab').toHaveText(['Globale Lage', 'Newsroom']);
    expect(app.unexpectedErrors()).toEqual([]);
  });

  test('Command Palette (Strg+K) findet Ansichten und Befehle und führt sie aus', async ({ app, page }) => {
    await app.open();
    await app.mouseAway();
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: 'Befehlspalette' });
    await expect(dialog, 'Strg+K öffnet die Palette').toBeVisible();
    const groups = (await dialog.locator('.sh-palette-group').allInnerTexts()).map((g) => g.toUpperCase());
    expect(groups, 'Palette gliedert nach Ansichten und Layouts').toEqual(expect.arrayContaining(['ANSICHTEN', 'LAYOUTS']));
    await page.keyboard.type('newsroom');
    await expect(dialog.locator('.sh-palette-row').first(), 'Suche findet die Ansicht Newsroom').toContainText('Newsroom');
    await page.keyboard.press('Enter');
    await expect(dialog, 'Eingabetaste führt aus und schließt').toHaveCount(0);
    await expect(app.navItem('NEWSROOM'), 'Ansicht Newsroom ist geöffnet').toHaveAttribute('aria-current', 'page');

    await app.palette('Sender: tagesschau24');
    await expect.poll(async () => core('settings.get', { key: 'tv.channel' }), { message: 'Befehl eines Moduls (Sender wählen) wirkt im Kern' }).toBe('tagesschau24');

    await page.keyboard.press('Control+k');
    await page.keyboard.type('xyzzy-gibt-es-nicht');
    await expect(dialog.locator('.sh-palette-empty'), 'leere Trefferliste wird benannt').toContainText('Kein Befehl passt');
    await page.keyboard.press('Escape');
    await expect(dialog, 'Escape schließt die Palette').toHaveCount(0);
  });
});

test.describe('Tastenkürzel aus Abschnitt 35', () => {
  test('alle Kürzel aus Abschnitt 35 erreichen ihr Ziel und erzeugen keinen Fehler', async ({ app, page }) => {
    await app.open();
    const press = async (keys: string) => { await app.mouseAway(); await page.keyboard.press(keys); };
    const current = () => page.locator('.sh-nav-item[aria-current=page]').getAttribute('aria-label');

    await press('Control+k');
    await expect(page.getByRole('dialog', { name: 'Befehlspalette' }), 'Strg+K: Command Palette').toBeVisible();
    await press('Escape');
    await expect(page.getByRole('dialog', { name: 'Befehlspalette' }), 'Esc schließt die Palette').toHaveCount(0);

    await press('Control+m');
    await expect.poll(current, { message: 'Strg+M: Weltkarte' }).toBe('WORLD MAP');
    await press('Control+Shift+W');
    await expect.poll(current, { message: 'Strg+Umschalt+W: Webcams (LIVE CAMERAS)' }).toBe('LIVE CAMERAS');
    await press('Control+Shift+L');
    await expect.poll(current, { message: 'Strg+Umschalt+L: Live-TV' }).toBe('LIVE TV');
    await press('Control+e');
    await expect(toasts(app).last(), 'Strg+E in einer Ansicht ohne Export sagt das').toContainText('nichts zu exportieren');

    await app.nav('GLOBAL MONITOR');
    const before = await app.tabs().count();
    await press('Control+t');
    await expect(app.tabs(), 'Strg+T: neuer Tab').toHaveCount(before + 1);
    await expect.poll(current).toBe('GLOBAL MONITOR');

    // Kürzel, deren Ziele es seit U5 bis U8 gibt: Suche, Globale Suche, Graph, Flugradar, Schiffsradar
    const tabsBefore = await app.tabs().count();
    for (const [keys, want] of [['Control+Shift+F', 'GLOBAL SEARCH'], ['Control+g', 'GRAPH'], ['Control+Shift+P', 'AIR TRAFFIC'], ['Control+Shift+S', 'MARITIME']] as const) {
      await app.nav('GLOBAL MONITOR');
      await press(keys);
      await expect.poll(current, { message: `${keys}: ${want}` }).toBe(want);
    }
    // Strg+F: Suche der aktuellen Ansicht; im Dashboard ohne eigenes Suchfeld führt es zur Globalen Suche
    await app.nav('GLOBAL MONITOR');
    await press('Control+f');
    await expect.poll(current, { message: 'Strg+F im Dashboard: Globale Suche' }).toBe('GLOBAL SEARCH');
    // Strg+N: Ansicht CASES mit dem Dialog „Neuer Fall“ (abgebrochen, es entsteht kein Fall)
    await press('Control+n');
    await expect.poll(current, { message: 'Strg+N: Fälle' }).toBe('CASES');
    const newCase = page.getByRole('dialog', { name: 'Neuer Fall' });
    await expect(newCase, 'Strg+N: Dialog „Neuer Fall“').toBeVisible();
    await page.keyboard.press('Escape');
    await expect(newCase, 'Esc schließt den Dialog').toHaveCount(0);
    expect(await core<unknown[]>('repo.list', { table: 'cases' }), 'abgebrochener Dialog legt keinen Fall an').toEqual([]);
    // Strg+I: Dateiauswahl für den Import
    const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
    await press('Control+i');
    expect((await chooser).isMultiple(), 'Strg+I öffnet die Dateiauswahl (mehrere Dateien)').toBe(true);
    // Strg+Umschalt+A: Seitenbereich GOTHAM AI ein und wieder aus
    await press('Control+Shift+A');
    await expect(page.locator('.sh-aside .ai-panel'), 'Strg+Umschalt+A blendet GOTHAM AI ein').toBeVisible();
    await press('Control+Shift+A');
    await expect(page.locator('.sh-aside'), 'erneut: wieder aus').toHaveCount(0);
    expect(await app.tabs().count(), 'Kürzel öffnen keine zusätzlichen Tabs').toBe(tabsBefore);

    // Esc schließt die aktuelle Auswahl: hier einen maximierten Bereich
    await app.nav('GLOBAL MONITOR');
    await app.area('webcams').getByRole('button', { name: 'Maximieren' }).click();
    await expect(app.area('map'), 'Webcams maximiert, Karte verdeckt').toBeHidden();
    await press('Escape');
    await expect(app.area('map'), 'Esc verkleinert den maximierten Bereich').toBeVisible();

    // F11: Vollbild und zurück
    await press('F11');
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement), { message: 'F11: Vollbild' }).toBe(true);
    await press('F11');
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement), { message: 'F11 erneut: Vollbild verlassen' }).toBe(false);

    expect(app.unexpectedErrors(), 'kein Kürzel erzeugt einen Fehler').toEqual([]);
  });

  test('Strg+E exportiert die Karte, Strg+Z/Strg+Umschalt+Z nehmen eine Änderung im Kern zurück; im Textfeld gehört Strg+Z dem Feld', async ({ app, page, harness }) => {
    await app.open();
    await app.nav('WORLD MAP');
    await expect(page.locator('[data-area="map"] .maplibregl-canvas')).toBeVisible();
    // Änderung über die Oberfläche: Ausschnitt speichern (map_layouts steht unter Änderungshistorie)
    await page.getByRole('button', { name: 'Gespeicherte Ausschnitte' }).click();
    await page.getByRole('textbox', { name: 'Name des Ausschnitts' }).fill('T1 Rückgängig');
    await page.locator('.mp-pop').getByRole('button', { name: 'Speichern' }).click();
    const rows = () => core<unknown[]>('repo.list', { table: 'map_layouts', where: [['name', '=', 'T1 Rückgängig']] }).then((r) => r.length);
    await expect.poll(rows, { message: 'Ausschnitt liegt im Kern' }).toBe(1);
    await page.keyboard.press('Escape');

    // Im Textfeld: Strg+Z wirkt auf den Text, nicht auf die Datenbank
    const search = page.getByRole('searchbox', { name: 'Ebene suchen' }).or(page.locator('.mp-layers-search input')).first();
    await search.click();
    await page.keyboard.type('abc');
    const undoCalls = harness.rpc.filter((c) => c === 'audit.undo').length;
    await page.keyboard.press('Control+z');
    await expect(search, 'Strg+Z im Textfeld nimmt die Eingabe zurück').not.toHaveValue('abc');
    expect(harness.rpc.filter((c) => c === 'audit.undo').length, 'Strg+Z im Textfeld löst kein Rückgängig im Kern aus').toBe(undoCalls);
    expect(await rows(), 'Ausschnitt ist noch da').toBe(1);
    await search.fill('');
    await search.blur();

    await app.mouseAway();
    await page.keyboard.press('Control+z');
    await expect(toasts(app).filter({ hasText: 'Rückgängig:' }), 'Strg+Z meldet, was zurückgenommen wurde').toContainText('T1 Rückgängig');
    await expect.poll(rows, { message: 'Strg+Z: Ausschnitt ist im Kern zurückgenommen' }).toBe(0);
    await page.keyboard.press('Control+Shift+Z');
    await expect.poll(rows, { message: 'Strg+Umschalt+Z: Ausschnitt ist wieder da' }).toBe(1);
    await expect(toasts(app).filter({ hasText: 'Wiederholen:' }), 'Strg+Umschalt+Z meldet, was wiederhergestellt wurde').toContainText('T1 Rückgängig');

    await page.keyboard.press('Control+e');
    const menu = page.getByRole('menu');
    await expect(menu, 'Strg+E in der Karte bietet die Exportformate an').toBeVisible();
    await menu.getByRole('menuitem', { name: /PNG/ }).click();
    await expect.poll(() => harness.exports.length, { message: 'Export kommt beim Kern an' }).toBeGreaterThan(0);
    expect(harness.exports[0].fileName, 'Export ist ein PNG').toMatch(/\.png$/i);
  });
});

test.describe('Bereiche, Abdocken, Layout', () => {
  test('Panel ausblenden und über „Bereiche“ einblenden, maximieren, Splitter ziehen', async ({ app, page }) => {
    await app.open();
    await expect.poll(() => app.areaIds(), { message: 'Dashboard: Karte links, rechts TV, Webcams, Feed' }).toEqual(['map', 'live-tv', 'webcams', 'news-feed']);
    await app.area('live-tv').getByRole('button', { name: 'Ausblenden' }).click();
    await expect.poll(() => app.areaIds(), { message: 'Ausblenden entfernt Live-TV' }).toEqual(['map', 'webcams', 'news-feed']);
    await page.getByRole('button', { name: 'Bereiche' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Live-TV' }).click();
    await expect.poll(() => app.areaIds(), { message: '„Bereiche“ blendet Live-TV wieder ein' }).toEqual(['map', 'live-tv', 'webcams', 'news-feed']);

    await app.area('news-feed').getByRole('button', { name: 'Maximieren' }).click();
    await expect(app.area('map'), 'Maximieren verdeckt die Karte').toBeHidden();
    const max = (await app.area('news-feed').boundingBox())!;
    const grid = (await page.locator('.sh-grid').boundingBox())!;
    expect(max.width, 'maximierter Bereich füllt die Breite der Arbeitsfläche').toBeGreaterThan(grid.width - 12);
    await app.area('news-feed').getByRole('button', { name: 'Verkleinern' }).click();
    await expect(app.area('map'), 'Verkleinern stellt das Raster her').toBeVisible();

    const before = (await app.area('map').boundingBox())!;
    const splitter = page.locator('.sh-grid > .ui-split > .ui-splitter').first();
    const s = (await splitter.boundingBox())!;
    await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
    await page.mouse.down();
    await page.mouse.move(s.x + s.width / 2 + 60, s.y + s.height / 2 + 5, { steps: 5 });
    await page.mouse.move(s.x + s.width / 2 + 120, s.y + s.height / 2 + 5, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await app.area('map').boundingBox())!.width - before.width), { message: 'Splitter ziehen verbreitert die Karte um rund 120 px' }).toBeGreaterThan(110);
    expect(app.unexpectedErrors()).toEqual([]);
  });

  test('Abdocken: Live-TV als eigenes Fenster (?window=panel:live-tv), fehlt solange im Hauptfenster', async ({ app, page, context }) => {
    await app.open();
    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      app.area('live-tv').getByRole('button', { name: 'In eigenes Fenster lösen' }).click(),
    ]);
    await popup.waitForLoadState();
    expect(decodeURIComponent(popup.url()), 'abgelöstes Fenster öffnet ?window=panel:live-tv').toContain('?window=panel:live-tv');
    await expect(popup.locator('.tv-deck'), 'Panel läuft im eigenen Fenster').toBeVisible({ timeout: 60_000 });
    await expect(popup.locator('.sh-nav'), 'abgelöstes Fenster ohne Navigation').toHaveCount(0);
    await expect.poll(() => app.areaIds(), { message: 'Live-TV fehlt im Hauptfenster' }).toEqual(['map', 'webcams', 'news-feed']);
    await popup.close();
    await expect.poll(() => app.areaIds(), { message: 'nach dem Schließen ist Live-TV zurück' }).toEqual(['map', 'live-tv', 'webcams', 'news-feed']);
  });

  test('AK 26: Layout bleibt nach dem Neuladen erhalten (Tabs, Namen, Bereiche, Splitter, Ticker)', async ({ app, page }) => {
    await app.open();
    // Tabs
    await app.mouseAway();
    await page.keyboard.press('Control+t');
    await app.nav('NEWSROOM');
    await app.tabs().nth(1).dblclick();
    await page.getByRole('textbox', { name: 'Name des Tabs' }).fill('T1 Nachrichtenlage');
    await page.keyboard.press('Enter');
    await app.tabs().nth(0).click();
    // Bereiche: Webcams aus, Splitter verschoben, Welt-Ticker aus, Feed vor TV
    await app.area('webcams').getByRole('button', { name: 'Ausblenden' }).click();
    const splitter = page.locator('.sh-grid > .ui-split > .ui-splitter').first();
    const s = (await splitter.boundingBox())!;
    await page.mouse.move(s.x + s.width / 2, s.y + 200);
    await page.mouse.down();
    await page.mouse.move(s.x + s.width / 2 - 90, s.y + 205, { steps: 8 });
    await page.mouse.up();
    await page.locator('[data-area="news-feed"] .ui-panel-head').click({ button: 'right', position: { x: 60, y: 10 } });
    await page.getByRole('menuitem', { name: 'Nach oben' }).click();
    await page.getByRole('button', { name: 'Bereiche' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Welt', exact: true }).click();
    await expect(page.locator('.sh-ticker'), 'Welt-Ticker ausgeblendet').toHaveCount(1);

    const want = {
      tabs: await app.tabs().allInnerTexts(),
      areas: await app.areaIds(),
      map: Math.round((await app.area('map').boundingBox())!.width),
    };
    expect(want.tabs).toEqual(['Globale Lage', 'T1 Nachrichtenlage']);
    expect(want.areas).toEqual(['map', 'news-feed', 'live-tv']);
    // Die Sitzung und die Anordnung speichert die Hülle verzögert im Kern: warten, bis dort der neue Stand liegt
    await expect.poll(async () => (await core<{ order?: string[] } | null>('settings.get', { key: 'shell.arrange.default' }))?.order?.slice(0, 2), { message: 'Reihenfolge der Panels liegt im Kern' })
      .toEqual(['news-feed', 'live-tv']);
    // Einstellungen schreibt die App 400 ms verzögert (src/core/settings.ts); erst wenn der Kern sie hat, gilt der Stand als gespeichert
    await expect.poll(() => core('settings.get', { key: 'news.tickerEnabledWorld' }), { message: 'ausgeblendeter Welt-Ticker liegt im Kern' }).toBe(false);
    await expect.poll(async () => {
      const row = await core<{ layout_json: any } | null>('repo.get', { table: 'workspaces', id: 'default' });
      const l = row?.layout_json;
      return !!l && l.tabs?.length === 2 && l.panels?.hidden?.includes('webcams') && l.tabs.some((t: any) => t.title === 'T1 Nachrichtenlage');
    }, { message: 'Sitzung liegt im Kern' }).toBe(true);

    await app.reload();
    await expect(app.tabs(), 'Tabs samt Namen nach Neuladen').toHaveText(want.tabs);
    await expect(activeTab(app), 'aktiver Tab nach Neuladen').toHaveText('Globale Lage');
    await expect.poll(() => app.areaIds(), { message: 'Reihenfolge und ausgeblendete Bereiche nach Neuladen' }).toEqual(want.areas);
    await expect.poll(async () => Math.round((await app.area('map').boundingBox())!.width), { message: 'Splittergröße nach Neuladen' }).toBe(want.map);
    await expect(page.locator('.sh-ticker'), 'Welt-Ticker bleibt ausgeblendet').toHaveCount(1);
    await app.tabs().nth(1).click();
    await expect(page.locator('.nw-room'), 'zweiter Tab zeigt weiter den Newsroom').toBeVisible();
  });

  test('Workspace anlegen, wechseln und löschen', async ({ app, page }) => {
    await app.open();
    const wsButton = page.locator('.sh-tabs-ws').getByRole('button');
    await expect(wsButton, 'Standard-Workspace aktiv').toHaveText(/Standard/);
    await app.mouseAway();
    await page.keyboard.press('Control+t');
    await expect(app.tabs()).toHaveCount(2);

    await wsButton.click();
    await page.getByRole('menuitem', { name: 'Neuer Workspace …' }).click();
    const prompt = page.getByRole('dialog', { name: 'Neuer Workspace' });
    await prompt.getByRole('textbox').fill('T1 Lage Nord');
    await prompt.getByRole('button', { name: 'Anlegen' }).click();
    await expect(wsButton, 'neuer Workspace ist aktiv').toHaveText(/T1 Lage Nord/);
    await expect(page.locator('.sh-status'), 'Statusleiste nennt den Workspace').toContainText('T1 Lage Nord');
    await expect(app.tabs(), 'neuer Workspace beginnt mit der Standardanordnung').toHaveCount(1);
    await expect.poll(async () => (await core<{ name: string }[]>('repo.list', { table: 'workspaces' })).map((r) => r.name).sort(), { message: 'Workspace liegt im Kern' })
      .toEqual(['Standard', 'T1 Lage Nord']);
    await app.nav('LIVE TV');

    await wsButton.click();
    await page.getByRole('menuitemcheckbox', { name: 'Standard' }).click();
    await expect(wsButton, 'zurück im Standard-Workspace').toHaveText(/Standard/);
    await expect(app.tabs(), 'Standard hat wieder seine zwei Tabs').toHaveCount(2);
    await wsButton.click();
    await page.getByRole('menuitemcheckbox', { name: 'T1 Lage Nord' }).click();
    await expect(app.tabs(), 'T1 Lage Nord hat seinen Tab mit Live-TV').toHaveText(['Live-TV']);

    await wsButton.click();
    await page.getByRole('menuitem', { name: 'Workspace löschen …' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Löschen', exact: true }).click();
    await expect(wsButton, 'nach dem Löschen wieder Standard').toHaveText(/Standard/);
    await expect.poll(async () => (await core<{ name: string }[]>('repo.list', { table: 'workspaces' })).map((r) => r.name), { message: 'Workspace im Kern gelöscht' }).toEqual(['Standard']);
  });
});

test.describe('Ausfall und Fehlergrenze', () => {
  test('Kern nicht erreichbar: klare Meldung, Hülle bleibt bedienbar, Start wird nachgeholt, sobald er antwortet', async ({ app, page, harness }) => {
    harness.switches.coreDown = true;
    await page.goto('/');
    const fail = page.locator('.sh-splash-fail');
    await expect(fail, 'Splash meldet den Ausfall').toBeVisible({ timeout: 30_000 });
    await expect(fail, 'Meldung nennt den Kern').toContainText('Der lokale Kern ist nicht erreichbar');
    const states = await page.locator('.sh-boot-steps li').evaluateAll((els) => els.map((e) => e.className));
    expect(states[0], 'Datenbank-Schritt fehlgeschlagen').toBe('is-failed');
    expect(states.slice(1).every((c) => c === 'is-skipped'), 'alle abhängigen Schritte ausgelassen, nichts vorgetäuscht').toBe(true);
    await expect(fail.getByRole('button', { name: 'Erneut versuchen' })).toBeVisible();
    await app.evidence('kern-getrennt-splash');
    await fail.getByRole('button', { name: 'Ohne Kern fortfahren' }).click();
    await expect(page.locator('.sh-root')).toBeVisible();
    const status = page.locator('.sh-status');
    await expect(status, 'Statusleiste: Kern getrennt').toContainText('GETRENNT');
    await expect(status, 'Statusleiste: Start unvollständig').toContainText('START UNVOLLSTÄNDIG');
    await app.nav('LIVE TV');
    await app.nav('GLOBAL MONITOR');
    await app.mouseAway();
    await app.evidence('kern-getrennt');

    harness.switches.coreDown = false;
    await expect(status, 'Kern zurück: Statusleiste zeigt VERBUNDEN').toContainText('VERBUNDEN', { timeout: 30_000 });
    await expect(status, 'Start nachgeholt').not.toContainText('START UNVOLLSTÄNDIG', { timeout: 30_000 });
    await expect(page.locator('.ui-toast-text').filter({ hasText: 'Kern wieder erreichbar' }), 'Meldung über die Erholung').toBeVisible();
  });

  test('Fehlergrenze: ein abstürzendes Panel reißt die Hülle nicht mit', async ({ app, page, context }) => {
    // Fehlerinjektion ohne Produktänderung: Das Modul des Webcam-Panels wird im Test durch eines ersetzt, das beim Zeichnen wirft.
    await context.route(/\/src\/modules\/webcams\/WebcamsPanel\.tsx(\?.*)?$/, (route) => route.fulfill({
      status: 200, contentType: 'text/javascript',
      body: 'export default function Absturz() { throw new Error("T1: absichtlicher Absturz (Testumleitung)"); }',
    }));
    await app.open();
    const webcams = app.area('webcams');
    await expect(webcams, 'Panel zeigt den Absturz mit Namen').toContainText('Live-Webcams ist abgestürzt');
    await expect(webcams, 'Panel nennt den Grund').toContainText('absichtlicher Absturz');
    await expect(webcams.getByRole('button', { name: 'Erneut versuchen' }), 'Panel bietet „Erneut versuchen“').toBeVisible();
    await expect(app.area('live-tv').locator('.tv-deck'), 'Nachbarpanel Live-TV läuft weiter').toBeVisible();
    await expect(app.area('news-feed').locator('.nw-feed'), 'Nachbarpanel Feed läuft weiter').toBeVisible();
    await app.nav('NEWSROOM');
    await expect(page.locator('.nw-room'), 'Navigation bleibt bedienbar').toBeVisible();
    const crashes = app.h.errors.filter((e) => /absichtlicher Absturz/.test(e.text));
    expect(crashes.length, 'Absturz ist protokolliert').toBeGreaterThan(0);
    expect(app.unexpectedErrors(/absichtlicher Absturz|abgestürzt|The above error|React will try|Live-Webcams/), 'sonst keine Fehler').toEqual([]);
  });
});
