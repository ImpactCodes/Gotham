/**
 * Abnahme im Browser (Paket T1, Abschnitt 39): Arbeitsabläufe mit lokalen Daten bei allen Auflösungen aus Abschnitt 38.
 * Läuft in allen Projekten: 1366x768, 1920x1080, 2560x1440, 3840x2160 und 3840x2160@2 (1920×1080 CSS-Pixel mit Skalierung 2).
 *
 * Die eigene Brücke der Suite startet mit leerer Datenbank; jeder Test legt seine Testdaten selbst an (Präfix „T1“), `resetCore`
 * räumt sie vor dem nächsten Test weg. Kein Test sendet etwas an Anthropic (`/stream` ist in der Testumgebung gesperrt).
 * Belegbilder: `docs/screenshots/abnahme/AK<Nr>-<Projekt>.png`. Echte Datenquellen (AK 5 bis 18, 24, 27, 28) prüft das
 * Abnahmeskript gegen die Dev-Brücke; Ergebnisse stehen in `docs/TESTPROTOKOLL.md`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { core } from './support/core.ts';
import { ROOT } from './support/env.ts';
import { expect, test, type GothamApp } from './support/fixtures.ts';
import { mapReady, toScreen, type LngLat } from './support/map.ts';

const SHOTS = path.join(ROOT, 'docs', 'screenshots', 'abnahme');
const projectTag = () => test.info().project.name.replace('@', '-s');

/** Belegbild der Abnahme für dieses Projekt. */
async function evidence(app: GothamApp, name: string, clip?: { x: number; y: number; width: number; height: number } | null) {
  fs.mkdirSync(SHOTS, { recursive: true });
  const file = path.join(SHOTS, `${name}-${projectTag()}.png`);
  await app.page.screenshot({ path: file, ...(clip ? { clip } : {}) });
  test.info().annotations.push({ type: 'Belegbild', description: path.relative(ROOT, file).replace(/\\/g, '/') });
  return file;
}

/** Testdokument (Text): zwei Seiten, ein seltenes Suchwort, eine zitierbare Stelle. */
const DOC_PAGES = [
  'T1 Abnahme Hafenbericht\nSeite 1\nDie Hafengesellschaft Kiel plant die Kaimauersanierung am Ostufer.\nZuständig ist das Landesamt für Hafenbau.',
  'Seite 2\nDie Nordwerft GmbH liefert die Spundwände für die Kaimauer.\nDer Auftrag umfasst 1.200 Meter Uferlinie.',
];
const DOC_TEXT = DOC_PAGES.join('\f');
const QUOTE = 'Die Nordwerft GmbH liefert die Spundwände für die Kaimauer.';

/** Legt das Testdokument direkt im Kern an (für Abläufe, die nicht den Import selbst prüfen). */
async function seedDocument(): Promise<{ id: string; page2: string; start: number }> {
  const r = await core<{ documentId: string }>('docs.import', {
    fileName: 'T1 Abnahme Hafenbericht.txt', mime: 'text/plain', title: 'T1 Abnahme Hafenbericht',
    dataBase64: Buffer.from(DOC_TEXT, 'utf8').toString('base64'), pages: DOC_PAGES,
  });
  const pages = await core<{ page: number; text: string }[]>('docs.pages', { documentId: r.documentId });
  const page2 = pages.find((p) => p.page === 2)!.text;
  return { id: r.documentId, page2, start: page2.indexOf(QUOTE) };
}

test.describe('Abnahme (Abschnitt 39) bei allen Auflösungen', () => {
  test('AK 2 und AK 4: Erststart zeigt Logo und Deutschland; Raster ohne Überlappung', async ({ app, page }) => {
    await app.open();
    await mapReady(app);
    // AK 2: Logo als SVG mit durchsichtigem Hintergrund, sichtbar groß
    const logo = page.locator('.sh-brand img');
    const px = await logo.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const c = document.createElement('canvas');
      c.width = 96; c.height = 96;
      const x = c.getContext('2d')!;
      x.drawImage(img, 0, 0, 96, 96);
      const d = x.getImageData(0, 0, 96, 96).data;
      const a = (cx: number, cy: number) => d[(cy * 96 + cx) * 4 + 3];
      const r = img.getBoundingClientRect();
      return { natural: img.naturalWidth, corners: [a(0, 0), a(95, 0), a(0, 95), a(95, 95)], shown: r.width };
    });
    expect(px.natural, 'Logo geladen').toBeGreaterThan(0);
    expect(px.corners, 'Ecken des Logos sind durchsichtig').toEqual([0, 0, 0, 0]);
    expect(px.shown, 'Logo mindestens 16 px groß').toBeGreaterThanOrEqual(16);
    await evidence(app, 'AK2-erststart', { x: 0, y: 0, width: Math.min(page.viewportSize()!.width, 760), height: 46 });

    // Dashboard: Karte links, rechts TV, Webcams, Feed; Bereiche überlappen nicht und füllen die Breite
    await expect.poll(() => app.areaIds(), { message: 'Dashboard mit vier Bereichen' }).toEqual(['map', 'live-tv', 'webcams', 'news-feed']);
    const boxes = await page.locator('.sh-nav, .sh-tabs, [data-area], .sh-ticker, .sh-status').evaluateAll((els) => els.map((e) => {
      const r = e.getBoundingClientRect();
      return { n: (e as HTMLElement).dataset.area ?? e.className.split(' ')[0], l: r.left, t: r.top, r: r.right, b: r.bottom };
    }));
    const overlaps: string[] = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      if (Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1.5) overlaps.push(`${a.n} × ${b.n}`);
    }
    expect(overlaps, 'Navigation, Tabs, Bereiche, Laufbänder und Statusleiste überlappen nicht').toEqual([]);
    const vw = page.viewportSize()!.width;
    const right = Math.max(...boxes.filter((b) => b.n !== 'sh-nav').map((b) => b.r));
    expect(right, 'Raster nutzt die ganze Breite').toBeGreaterThan(vw - 4);
    const map = boxes.find((b) => b.n === 'map')!;
    test.info().annotations.push({ type: 'Kartenfläche', description: `${Math.round(map.r - map.l)} × ${Math.round(map.b - map.t)} CSS-Pixel bei ${vw} px Breite` });

    // Schriftgrößen (für die Prüfung der Lesbarkeit bei 3840×2160 ohne Skalierung)
    const fonts = await page.evaluate(() => {
      const count = new Map<number, number>();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = n.parentElement;
        const text = n.textContent?.trim();
        if (!el || !text || el.closest('[aria-hidden="true"]')) continue;
        const r = el.getBoundingClientRect();
        if (!r.width || r.bottom < 0 || r.top > innerHeight) continue;
        const fs = Math.round(parseFloat(getComputedStyle(el).fontSize) * 10) / 10;
        count.set(fs, (count.get(fs) ?? 0) + text.length);
      }
      return [...count.entries()].sort((a, b) => a[0] - b[0]);
    });
    const dsf = await page.evaluate(() => devicePixelRatio);
    const total = fonts.reduce((s, [, c]) => s + c, 0);
    const small = fonts.filter(([s]) => s * dsf < 11).reduce((s, [, c]) => s + c, 0);
    test.info().annotations.push({ type: 'Schrift', description: `kleinste ${fonts[0]?.[0]} CSS-px (×${dsf}), Anteil unter 11 Bildpunkten ${((small / total) * 100).toFixed(0)} %` });

    // AK 4: zehn Städte von Flensburg bis Konstanz in der Karte und unter keiner Bedienfläche
    const cities: [string, LngLat][] = [['Flensburg', [9.44, 54.79]], ['Rostock', [12.1, 54.09]], ['Görlitz', [14.99, 51.15]], ['Aachen', [6.08, 50.78]],
      ['Saarbrücken', [6.99, 49.24]], ['Konstanz', [9.17, 47.66]], ['Berlin', [13.405, 52.52]], ['München', [11.58, 48.14]], ['Hamburg', [9.99, 53.55]], ['Köln', [6.96, 50.94]]];
    const canvas = (await page.locator('[data-area="map"] .maplibregl-canvas').boundingBox())!;
    const covers = await page.locator('.mp-layers, .mp-nav-group, .mp-time, .mp-legend, .mp-foot').evaluateAll((els) => els.map((e) => {
      const r = e.getBoundingClientRect();
      return { cls: e.className, l: r.left, t: r.top, r: r.right, b: r.bottom };
    }));
    const problems: string[] = [];
    for (const [name, ll] of cities) {
      const p = await toScreen(app, ll);
      if (p.x <= canvas.x || p.x >= canvas.x + canvas.width || p.y <= canvas.y || p.y >= canvas.y + canvas.height) problems.push(`${name} außerhalb`);
      const under = covers.find((c) => p.x >= c.l && p.x <= c.r && p.y >= c.t && p.y <= c.b);
      if (under) problems.push(`${name} unter ${under.cls}`);
    }
    await app.mouseAway();
    await evidence(app, 'AK4');
    // AK4-B1 (Legende über Konstanz bei 1366×768) seit U16 behoben
    expect(problems, 'Deutschland liegt in der Karte und unter keiner Bedienfläche (auch nicht unter der Legende)').toEqual([]);
  });

  test('AK 19: Rechercheakte anlegen, Notiz speichern, nach dem Neuladen wieder offen', async ({ app, page }) => {
    await app.open();
    await app.mouseAway();
    await page.keyboard.press('Control+n');
    const dialog = page.getByRole('dialog', { name: 'Neuer Fall' });
    await expect(dialog, 'Strg+N öffnet „Neuer Fall“').toBeVisible();
    await dialog.getByRole('textbox', { name: /^Titel/ }).fill('T1 Abnahme Kaimauer Ostufer');
    await dialog.getByRole('textbox', { name: /^Recherchefrage/ }).fill('Wer ist an der Sanierung der Kaimauer beteiligt?');
    await dialog.getByRole('button', { name: 'Fall anlegen' }).click();
    await expect(dialog, 'Dialog schließt nach dem Anlegen').toHaveCount(0);
    const file = page.locator('.cs-file').first();
    await expect(file, 'Fallakte ist geöffnet').toContainText('T1 Abnahme Kaimauer Ostufer');
    const caseNo = await file.getAttribute('data-case-file');
    expect(caseNo, 'Fallnummer nach Schema GTH-Jahr-Nummer').toMatch(/^GTH-\d{4}-\d{4}$/);
    // Notiz über die Akte
    await file.getByRole('tab', { name: /^Notizen/ }).click();
    await file.getByRole('button', { name: 'Notiz', exact: true }).click();
    const note = page.getByRole('dialog').last();
    await note.getByRole('textbox', { name: /^Überschrift/ }).fill('T1 Erste Spur');
    await note.getByRole('textbox', { name: /^Text/ }).fill('Spundwände laut Hafenbericht von der Nordwerft.');
    await note.getByRole('button', { name: 'Speichern' }).click();
    await expect(file.locator('[data-note]'), 'Notiz steht in der Akte').toContainText('T1 Erste Spur');
    // gespeichert im Kern
    await expect.poll(async () => (await core<{ case_no: string }[]>('repo.list', { table: 'cases' })).map((c) => c.case_no), { message: 'Fall liegt im Kern' }).toEqual([caseNo]);
    await expect.poll(async () => (await core<{ title: string }[]>('repo.list', { table: 'notes' })).map((n) => n.title), { message: 'Notiz liegt im Kern' }).toContain('T1 Erste Spur');
    // nach dem Neuladen wieder da und geöffnet
    await expect.poll(() => core('settings.get', { key: 'cases.open' }).then((v: any) => v?.open?.length ?? 0), { message: 'offene Fälle gemerkt' }).toBeGreaterThan(0);
    await app.reload();
    await app.nav('CASES');
    await expect(page.locator(`[data-case="${caseNo}"]`), 'Fall steht nach dem Neuladen in der Liste').toBeVisible();
    await expect(page.locator(`.cs-file[data-case-file="${caseNo}"]`), 'Fallakte nach dem Neuladen wieder offen').toBeVisible();
    await page.locator(`.cs-file[data-case-file="${caseNo}"]`).getByRole('tab', { name: /^Notizen/ }).click();
    await expect(page.locator('[data-note]'), 'Notiz nach dem Neuladen').toContainText('T1 Erste Spur');
    await app.mouseAway();
    await evidence(app, 'AK19');
  });

  test('AK 20: Dokument importieren (Dateiauswahl) und per Volltextsuche finden', async ({ app, page }) => {
    await app.open();
    await app.nav('DOCUMENTS');
    const chooser = page.waitForEvent('filechooser');
    await page.locator('.dc-toolbar').getByRole('button', { name: /Importieren/ }).click();
    await (await chooser).setFiles({ name: 'T1 Abnahme Hafenbericht.txt', mimeType: 'text/plain', buffer: Buffer.from(DOC_TEXT.replace(/\f/g, '\n\n'), 'utf8') });
    await expect.poll(async () => (await core<{ title: string; status: string }[]>('repo.list', { table: 'documents' })).map((d) => d.status), { message: 'Dokument ist importiert und indiziert', timeout: 60_000 }).toEqual(['indexed']);
    await expect(page.locator('.dc-list'), 'Dokument steht in der Liste').toContainText('T1 Abnahme Hafenbericht');
    const search = page.getByRole('searchbox', { name: 'Volltextsuche in allen Dokumenten' }).or(page.locator('.dc-fulltext input')).first();
    await search.fill('Kaimauersanierung');
    await search.press('Enter');
    const results = page.locator('.dc-list');
    await expect(results, 'Volltextsuche findet das seltene Wort').toContainText('T1 Abnahme Hafenbericht');
    await expect(results, 'Treffer zeigt die Fundstelle').toContainText(/Kaimauersanierung/i);
    const hits = await core<unknown[]>('docs.search_chunks', { text: 'Kaimauersanierung', limit: 10 });
    expect(hits.length, 'Kern findet das Wort im Index').toBeGreaterThan(0);
    await app.mouseAway();
    await evidence(app, 'AK20');
  });

  test('AK 21 und AK 22: Beziehung im Graphen, Klick führt zur Fundstelle im Dokument', async ({ app, page }) => {
    const doc = await seedDocument();
    const ent = async (name: string, type: string) => (await core<{ id: string }>('repo.upsert', { table: 'entities', row: { name, type, origin: 'manual', aliases_json: [], country: 'DE' }, actor: 'user' })).id;
    const werft = await ent('T1 Nordwerft GmbH', 'company');
    const hafen = await ent('T1 Hafengesellschaft Kiel', 'company');
    const amt = await ent('T1 Landesamt für Hafenbau', 'authority');
    const rel = (from: string, to: string, label: string) => core<{ id: string }>('repo.upsert', { table: 'relationships', row: { from_id: from, to_id: to, type: label, label, origin: 'manual', status: 'confirmed' }, actor: 'user' });
    const r1 = await rel(werft, hafen, 'liefert an');
    await rel(amt, hafen, 'zuständig für');
    await core('repo.upsert', { table: 'evidence', row: { relationship_id: r1.id, document_id: doc.id, version: 1, page: 2, start_char: doc.start, end_char: doc.start + QUOTE.length, quote: QUOTE }, actor: 'user' });

    await app.open();
    await app.nav('GRAPH');
    await page.evaluate(`import('/src/core/bus.ts').then((m) => m.bus.emit('graph:open', { entityIds: ${JSON.stringify([werft, hafen, amt])}, expand: true }))`);
    await expect(app.navItem('GRAPH'), 'GRAPH ist geöffnet').toHaveAttribute('aria-current', 'page');
    const host = page.locator('.gr-canvas, .gr-host, [class*="gr-"] canvas').first();
    await expect(host, 'Graph wird gezeichnet').toBeVisible();
    // Lage der Knoten über den Renderer der Entwicklungsumgebung (GraphView.tsx, `__gothamGraph`)
    const where = () => page.evaluate((ids) => {
      const el = document.querySelector<HTMLElement>('.gr-canvas');
      const r = el && (el as any).__gothamGraph;
      if (!r) return null;
      const g = r.sigma.getGraph();
      const box = el!.getBoundingClientRect();
      const out: Record<string, { x: number; y: number }> = {};
      for (const id of ids) {
        if (!g.hasNode(id)) return null;
        const p = r.toViewport({ x: g.getNodeAttribute(id, 'x'), y: g.getNodeAttribute(id, 'y') });
        out[id] = { x: box.left + p.x, y: box.top + p.y };
      }
      return { nodes: out, edges: g.size };
    }, [werft, hafen, amt]);
    await expect.poll(async () => (await where())?.edges ?? 0, { message: 'zwei Beziehungen im Graphen' }).toBe(2);
    // Ruhe abwarten (Layout), dann zweimal gleiche Lage
    // Ruhe: Knotenlage bei vier Abfragen im Abstand von 400 ms gleich (das Layout läuft nach dem Laden eine Weile)
    let pos = (await where())!;
    let calm = 0;
    await expect.poll(async () => {
      const p = (await where())!;
      const same = [werft, hafen, amt].every((id) => Math.abs(p.nodes[id].x - pos.nodes[id].x) < 0.5 && Math.abs(p.nodes[id].y - pos.nodes[id].y) < 0.5);
      calm = same ? calm + 1 : 0;
      pos = p;
      return calm;
    }, { message: 'Graph ruht', intervals: [400], timeout: 30_000 }).toBeGreaterThanOrEqual(4);
    await expect(page.locator('.gr-inspector, [aria-label="Inspektor"]').first(), 'Inspektor sichtbar').toBeVisible();
    await app.mouseAway();
    await evidence(app, 'AK21');

    // AK 22: Klick auf die Kante Nordwerft → Hafengesellschaft öffnet die Fundstelle
    const a = pos.nodes[werft], b = pos.nodes[hafen];
    const ev = page.locator('.dc-evidence').first();
    // Die Kante ist 1 bis 2 px breit: entlang der Linie und quer dazu ein paar Punkte versuchen, bis die Fundstelle aufgeht
    const len = Math.hypot(b.x - a.x, b.y - a.y), nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
    let hit = '';
    for (const f of [0.5, 0.42, 0.58, 0.35, 0.65]) {
      for (const d of [0, 1, -1, 2, -2]) {
        const x = a.x + (b.x - a.x) * f + nx * d, y = a.y + (b.y - a.y) * f + ny * d;
        await page.mouse.move(x, y);
        await page.mouse.click(x, y);
        if (await ev.waitFor({ state: 'visible', timeout: 800 }).then(() => true, () => false)) { hit = `${Math.round(f * 100)} % der Linie, ${d} px daneben`; break; }
      }
      if (hit) break;
    }
    test.info().annotations.push({ type: 'Klick auf die Kante', description: hit || 'kein Treffer' });
    const inspector = page.locator('.gr-inspector');
    await expect(inspector, 'Inspektor zeigt die Beziehung mit Fundstelle').toContainText('liefert an');
    await expect(inspector, 'Inspektor nennt die Fundstelle').toContainText(/Fundstelle|T1 Abnahme Hafenbericht/);
    await expect(ev, 'Fundstellenfenster öffnet sich').toBeVisible();
    await expect(ev.locator('.dc-ev-title'), 'Fundstelle nennt das Dokument').toHaveText('T1 Abnahme Hafenbericht');
    await expect(ev.locator('.dc-ev-head'), 'Fundstelle nennt Seite und Zeichenbereich').toContainText(/Seite 2/);
    await expect(ev.locator('.dc-ev-head'), 'Zeichenbereich').toContainText(`${doc.start}–${doc.start + QUOTE.length}`);
    await expect(ev.locator('.dc-ev-quote'), 'Zitat der Fundstelle').toHaveText(QUOTE);
    await expect(ev.locator('mark').first(), 'Stelle ist im Seitentext markiert').toContainText(/Nordwerft|Spundw/);
    await app.mouseAway();
    await evidence(app, 'AK22');
  });

  test('AK 23 (bis zum Umfangsdialog): Analyse eines gewählten Dokuments zeigt vor dem Senden genau den Umfang', async ({ app, page, harness }) => {
    await seedDocument();
    await app.open();
    await app.nav('DOCUMENTS');
    await page.locator('.dc-list').getByText('T1 Abnahme Hafenbericht').first().click();
    const file = page.locator('.dc-right');
    await file.getByRole('tab', { name: 'KI', exact: true }).click();
    await file.getByRole('button', { name: 'Zusammenfassen' }).click();
    const dialog = page.getByRole('dialog', { name: /GOTHAM AI · Zusammenfassen/ });
    await expect(dialog, 'Umfangsdialog erscheint vor dem Senden').toBeVisible();
    await expect(dialog, 'Dialog sagt, dass genau diese Abschnitte das Gerät verlassen').toContainText('genau diese Abschnitte verlassen das Gerät');
    await expect(dialog, 'Dialog nennt das Dokument').toContainText('T1 Abnahme Hafenbericht');
    await expect(dialog, 'lokale Schätzung der Eingabe').toContainText(/Tokens.*lokal geschätzt/);
    await app.mouseAway();
    await evidence(app, 'AK23-umfang');
    await dialog.getByRole('button', { name: 'Schließen', exact: true }).last().click();
    await expect(dialog).toHaveCount(0);
    expect(harness.rpc.filter((c) => c === 'stream'), 'nichts an Anthropic gesendet').toEqual([]);
  });

  test('AK 25 (Browser): Bericht aus einem Fall erzeugen, HTML-Export; PDF nur in der Desktop-App', async ({ app, page, harness }) => {
    const c = await core<{ id: string; case_no: string }>('cases.create', { title: 'T1 Abnahme Bericht Kaimauer', question: 'Wer liefert die Spundwände?' });
    await core('repo.upsert', { table: 'notes', row: { case_id: c.id, kind: 'note', title: 'T1 Notiz für den Bericht', body: 'Nordwerft liefert laut Hafenbericht.' }, actor: 'user' });
    await app.open();
    await app.nav('REPORTS');
    await page.getByRole('combobox', { name: /Fall für den Bericht/ }).click();
    await page.getByRole('option', { name: new RegExp(c.case_no) }).click();
    await page.locator('.rp-side').getByRole('button', { name: 'Bericht erzeugen' }).click();
    const preview = page.locator('.rp-main, .rp-preview').first();
    await expect(preview, 'Vorschau zeigt den Fall').toContainText('T1 Abnahme Bericht Kaimauer');
    await expect(preview, 'Vorschau enthält die Notiz').toContainText('T1 Notiz für den Bericht');
    const pdf = page.locator('.rp-formats').getByRole('button', { name: 'PDF', exact: true });
    await expect(pdf, 'PDF im Browser gesperrt (nur Desktop-App)').toBeDisabled();
    await expect(page.locator('.rp-hint.is-warn'), 'Oberfläche sagt, dass PDF nur die Desktop-App erzeugt').toContainText('Desktop-App');
    await page.locator('.rp-formats').getByRole('button', { name: /HTML/ }).click();
    await expect.poll(() => harness.exports.filter((e) => /\.html?$/i.test(e.fileName)).length, { message: 'HTML-Export kommt an' }).toBe(1);
    const html = harness.exports.find((e) => /\.html?$/i.test(e.fileName))!.bytes.toString('utf8');
    expect(html, 'HTML enthält den Fall').toContain('T1 Abnahme Bericht Kaimauer');
    expect(html, 'HTML ist druckfertig (Seitenformat)').toMatch(/@page|@media print/);
    await app.mouseAway();
    await evidence(app, 'AK25');
  });

  test('AK 26: Layout bleibt nach dem Neuladen erhalten', async ({ app, page }) => {
    await app.open();
    await app.mouseAway();
    await page.keyboard.press('Control+t');
    await app.nav('NEWSROOM');
    await app.tabs().nth(0).click();
    await app.area('webcams').getByRole('button', { name: 'Ausblenden' }).click();
    const layout = async () => (await core<{ layout_json: any } | null>('repo.get', { table: 'workspaces', id: 'default' }))?.layout_json ?? null;
    await expect.poll(async () => (await layout())?.panels?.hidden?.includes('webcams') ?? false, { message: 'ausgeblendete Webcams liegen im Kern' }).toBe(true);
    const sizesBefore = JSON.stringify((await layout())?.panels?.sizes ?? {});
    const splitter = page.locator('.sh-grid > .ui-split > .ui-splitter').first();
    const s = (await splitter.boundingBox())!;
    await page.mouse.move(s.x + s.width / 2, s.y + 200);
    await page.mouse.down();
    await page.mouse.move(s.x + s.width / 2 - 120, s.y + 205, { steps: 8 });
    await page.mouse.up();
    const want = { tabs: await app.tabs().allInnerTexts(), areas: await app.areaIds(), map: Math.round((await app.area('map').boundingBox())!.width) };
    expect(want.areas).toEqual(['map', 'live-tv', 'news-feed']);
    await expect.poll(async () => {
      const row = await core<{ layout_json: any } | null>('repo.get', { table: 'workspaces', id: 'default' });
      const l = row?.layout_json;
      return !!l && l.tabs?.length === 2 && l.panels?.hidden?.includes('webcams') && JSON.stringify(l.panels?.sizes ?? {}) !== sizesBefore;
    }, { message: 'Sitzung samt neuer Splittergröße liegt im Kern (die App speichert 800 ms verzögert)' }).toBe(true);
    await app.reload();
    await expect(app.tabs(), 'Tabs nach dem Neuladen').toHaveText(want.tabs);
    await expect.poll(() => app.areaIds(), { message: 'Bereiche nach dem Neuladen' }).toEqual(want.areas);
    await expect.poll(async () => Math.round((await app.area('map').boundingBox())!.width), { message: 'Splitter nach dem Neuladen' }).toBe(want.map);
    // Belegbild erst, wenn die Bereiche gezeichnet sind
    await mapReady(app);
    await expect(app.area('live-tv').locator('.tv-deck'), 'Live-TV gezeichnet').toBeVisible();
    await expect(app.area('news-feed').locator('.nw-feed'), 'Feed gezeichnet').toBeVisible();
    await app.mouseAway();
    await evidence(app, 'AK26');
  });

  test('AK 29: Sicherung mit Passphrase anlegen, falsche Passphrase abgelehnt, Wiederherstellung bringt den Fall zurück', async ({ app, page }) => {
    const c = await core<{ id: string; case_no: string }>('cases.create', { title: 'T1 Abnahme Sicherung' });
    for (const b of await core<{ fileName: string }[]>('backup.list')) await core('backup.delete', { fileName: b.fileName });
    await app.open();
    await app.nav('SETTINGS');
    await page.locator('.set-nav, nav').getByText(/Sicherung/).first().click();
    const pass = 'T1-Abnahme-Passphrase-2026';
    await page.getByLabel('Notiz (optional)').fill('T1 Abnahme');
    await page.getByLabel('Passphrase (optional)').fill(pass);
    await page.getByLabel('Passphrase wiederholen').fill(pass);
    await page.getByRole('button', { name: 'Verschlüsselte Sicherung anlegen' }).click();
    await expect(page.locator('.set-pad').filter({ hasText: 'Angelegt:' }).first(), 'Sicherung angelegt').toContainText('verschlüsselt');
    const backups = await core<{ fileName: string; encrypted: boolean }[]>('backup.list');
    expect(backups.filter((b) => b.encrypted).length, 'eine verschlüsselte Sicherung im Kern').toBe(1);

    // Fall löschen, dann wiederherstellen
    await core('repo.delete', { table: 'cases', id: c.id, actor: 'user' });
    expect(await core<unknown[]>('repo.list', { table: 'cases' }), 'Fall ist gelöscht').toEqual([]);
    const row = page.locator('.set-table tbody tr').filter({ hasText: backups[0].fileName });
    await row.getByRole('button', { name: /Wiederherstellen/ }).click();
    const dlg = page.getByRole('alertdialog', { name: 'Sicherung wiederherstellen?' });
    await expect(dlg, 'Rückfrage nennt, dass alle Daten ersetzt werden').toContainText('Alle Daten werden');
    await dlg.getByLabel(/Passphrase der Sicherung/).fill('falsche-Passphrase-123');
    await dlg.getByRole('button', { name: 'Wiederherstellen', exact: true }).click();
    await expect(dlg.locator('.set-result, [class*="result"]').first(), 'falsche Passphrase wird abgelehnt').toBeVisible();
    expect(await core<unknown[]>('repo.list', { table: 'cases' }), 'nach Ablehnung unverändert').toEqual([]);
    await dlg.getByLabel(/Passphrase der Sicherung/).fill(pass);
    await dlg.getByRole('button', { name: 'Wiederherstellen', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Wiederhergestellt' }), 'Wiederherstellung gemeldet').toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => (await core<{ case_no: string }[]>('repo.list', { table: 'cases' })).map((x) => x.case_no), { message: 'Fall ist wieder da' }).toEqual([c.case_no]);
    await app.mouseAway();
    await evidence(app, 'AK29');
    await page.getByRole('dialog', { name: 'Wiederhergestellt' }).getByRole('button', { name: 'Später' }).click();
    // Sicherungen des Tests (samt automatischer Sicherheitskopie) wieder entfernen
    for (const b of await core<{ fileName: string }[]>('backup.list')) await core('backup.delete', { fileName: b.fileName });
  });
});
