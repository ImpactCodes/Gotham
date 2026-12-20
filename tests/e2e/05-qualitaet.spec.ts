/**
 * Regeln aus Abschnitt 38 bei 1366 × 768 und 1920 × 1080 (je Projekt):
 * keine abgeschnittenen Beschriftungen in Navigation, Tabs, Panelköpfen und Ebenenmenü; keine überlappenden Bedienflächen im
 * Dashboard; jede sichtbare Schaltfläche der Hülle und der vier Ansichten hat einen zugänglichen Namen und tut etwas (Stichprobe).
 */
import { expect, test, type GothamApp } from './support/fixtures.ts';
import { mapReady } from './support/map.ts';

/** Die Hülle (Dashboard) und die vier Fachansichten. */
const VIEWS = [
  { nav: 'GLOBAL MONITOR', ready: '[data-area="live-tv"] .tv-deck', regions: ['.sh-nav', '.sh-tabs', '.ui-panel-head', '.mp-nav', '.mp-time', '.sh-ticker', '.sh-status'] },
  { nav: 'WORLD MAP', ready: '[data-area="map"] .maplibregl-canvas', regions: ['.ui-panel-head', '.mp-nav', '.mp-time', '.mp-layers-head', '.mp-foot'] },
  { nav: 'LIVE CAMERAS', ready: '.cams-view', regions: ['.cams-view'] },
  { nav: 'LIVE TV', ready: '.tv-deck.is-view', regions: ['.tv-bar', '.tv-side', '.tv-info'] },
  { nav: 'NEWSROOM', ready: '.nw-col [data-report]', regions: ['.nw-room-bar', '.nw-col-head', '.nw-breaking'] },
];

async function show(app: GothamApp, nav: string, ready: string) {
  await app.nav(nav);
  await expect(app.page.locator(ready).first(), `${nav} ist geladen`).toBeVisible({ timeout: 60_000 });
  if (nav === 'GLOBAL MONITOR' || nav === 'WORLD MAP') await mapReady(app);
  await app.mouseAway();
}

/**
 * Beschriftete Elemente, deren Text nicht in ihre Fläche passt. Gekürzt mit Auslassungszeichen (`text-overflow: ellipsis`) gilt als
 * vorgesehenes Kürzen und wird getrennt gemeldet, aber nicht als Fehler gezählt.
 */
function clippedIn(selectors: string[]) {
  const out: { text: string; where: string; ellipsis: boolean; scroll: number; client: number }[] = [];
  const seen = new Set<Element>();
  for (const sel of selectors) {
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (seen.has(el)) continue;
      seen.add(el);
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || el.closest('[aria-hidden="true"]')) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      let host: HTMLElement = el;
      if (cs.display === 'inline') host = el.parentElement ?? el;
      if (host.scrollWidth > host.clientWidth + 1) {
        const ellipsis = getComputedStyle(host).textOverflow === 'ellipsis' || getComputedStyle(el).textOverflow === 'ellipsis';
        out.push({ text: (el.textContent ?? '').trim().slice(0, 60), where: sel, ellipsis, scroll: host.scrollWidth, client: host.clientWidth });
      }
    }
  }
  return out;
}

/** Sichtbare Fläche eines Elements: begrenzt durch Fenster und jedes Elternelement, das Überlauf abschneidet. */
function overlapsIn(selector: string) {
  const vis = (el: Element) => {
    let r = el.getBoundingClientRect();
    let box = { l: r.left, t: r.top, r: r.right, b: r.bottom };
    for (let p = el.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        r = p.getBoundingClientRect();
        box = { l: Math.max(box.l, r.left), t: Math.max(box.t, r.top), r: Math.min(box.r, r.right), b: Math.min(box.b, r.bottom) };
      }
    }
    box = { l: Math.max(box.l, 0), t: Math.max(box.t, 0), r: Math.min(box.r, innerWidth), b: Math.min(box.b, innerHeight) };
    return box.r - box.l > 1 && box.b - box.t > 1 ? box : null;
  };
  const name = (el: Element) => `${el.tagName.toLowerCase()}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''}${(el.textContent ?? '').trim() ? ` „${(el.textContent ?? '').trim().slice(0, 30)}“` : ''}`;
  const els = [...document.querySelectorAll(selector)].filter((e) => !e.closest('[aria-hidden="true"], .sh-nav-probe') && getComputedStyle(e).visibility !== 'hidden');
  const boxes = els.map((e) => ({ e, b: vis(e) })).filter((x) => x.b) as { e: Element; b: { l: number; t: number; r: number; b: number } }[];
  const hits: string[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], c = boxes[j];
      if (a.e.contains(c.e) || c.e.contains(a.e)) continue;
      const w = Math.min(a.b.r, c.b.r) - Math.max(a.b.l, c.b.l);
      const h = Math.min(a.b.b, c.b.b) - Math.max(a.b.t, c.b.t);
      if (w > 1.5 && h > 1.5) {
        // Was oben liegt, ist bedienbar; überdeckt ist nur ein Problem, wenn die Mitte des anderen nicht mehr erreichbar ist
        const cx = (Math.max(a.b.l, c.b.l) + Math.min(a.b.r, c.b.r)) / 2, cy = (Math.max(a.b.t, c.b.t) + Math.min(a.b.b, c.b.b)) / 2;
        const top = document.elementFromPoint(cx, cy);
        hits.push(`${name(a.e)} × ${name(c.e)} (${Math.round(w)}×${Math.round(h)} px, oben: ${top ? name(top.closest('button,[role],a,input') ?? top) : '–'})`);
      }
    }
  }
  return hits;
}

/** Messfenster der Ruhephase vor jedem Klick (ms). */
const QUIET_MS = 700;

const INTERACTIVE = /^(\s*)- (button|link|tab|radio|checkbox|switch|combobox|menuitem|menuitemcheckbox|option|slider|searchbox|textbox|spinbutton)((?:\s+\[[^\]]+\])*):?$/;

test.describe('Qualitätsregeln aus Abschnitt 38', () => {
  test('keine abgeschnittenen Beschriftungen in Navigation, Tabs, Panelköpfen, Laufbändern, Statusleiste und Ebenenmenü-Kopf', async ({ app, page }) => {
    await app.open();
    await show(app, 'GLOBAL MONITOR', VIEWS[0].ready);
    await app.mouseAway();
    await page.keyboard.press('Control+t');
    await app.nav('NEWSROOM');
    await app.tabs().first().click();
    await show(app, 'GLOBAL MONITOR', VIEWS[0].ready);
    const selectors = [
      '.sh-nav-item', '.sh-nav-item span', '.sh-wordmark', '.sh-stat-k', '.sh-stat-v', '.sh-nav-more button',
      '.sh-tabs [role=tab]', '.sh-tabs [role=tab] span', '.sh-tabs .ui-button', '.sh-tabs-ws button',
      '.ui-panel-head h2', '.ui-panel-head .ui-panel-count', '.ui-panel-head .ui-panel-meta', '.sh-ticker-label', '.sh-status-k', '.sh-status-v',
      '.mp-layers-title', '.mp-layers-sum', '.mp-cat-title', '.mp-chip-count', '.mp-time [role=radio]',
    ];
    const found = await page.evaluate(clippedIn, selectors);
    const errors = found.filter((f) => !f.ellipsis);
    const shortened = found.filter((f) => f.ellipsis);
    if (shortened.length) test.info().annotations.push({ type: 'gekürzt mit Auslassungszeichen', description: shortened.map((f) => `${f.where}: „${f.text}“`).join(' · ') });
    expect(errors.map((f) => `${f.where}: „${f.text}“ (${f.scroll} > ${f.client} px)`), 'keine abgeschnittene Beschriftung ohne vorgesehenes Kürzen').toEqual([]);
    expect(shortened.filter((f) => /sh-nav-item|panel-head h2|role=tab|mp-cat-title/.test(f.where)).map((f) => `${f.where}: „${f.text}“`), 'Namen von Ansichten, Tabs, Panels und Kategorien stehen vollständig da').toEqual([]);
  });

  test('Ebenenmenü: jeder Ebenenname ist vollständig zu lesen, gekürzte Namen mit Kurzinfo', async ({ app, page }) => {
    await app.open();
    await show(app, 'GLOBAL MONITOR', VIEWS[0].ready);
    const cut = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.mp-chip-label')]
      .filter((e) => e.getBoundingClientRect().width > 0 && e.scrollWidth > e.clientWidth + 1)
      .map((e) => ({ layer: (e.closest('[data-layer]') as HTMLElement).dataset.layer!, name: (e.textContent ?? '').trim() })));
    // Befund T1-B1 (gekürzte Namen ohne Kurzinfo) seit U16 behoben: jeder gekürzte Name muss seine Kurzinfo zeigen
    test.info().annotations.push({ type: 'gekürzte Ebenennamen', description: cut.map((c) => c.name).join(' · ') || 'keine' });
    const unreadable: string[] = [];
    for (const c of [...new Map(cut.map((x) => [x.layer, x])).values()]) {
      const chipEl = page.locator(`.mp-chip[data-layer="${c.layer}"]`).first();
      await chipEl.scrollIntoViewIfNeeded();
      await chipEl.hover();
      const tip = page.locator('.ui-tooltip').filter({ hasText: c.name });
      if (!(await tip.waitFor({ state: 'visible', timeout: 2500 }).then(() => true, () => false))) unreadable.push(c.name);
      await app.mouseAway();
    }
    expect(unreadable, 'gekürzte Ebenennamen zeigen den vollen Namen in einer Kurzinfo').toEqual([]);
  });

  test('keine überlappenden Bedienflächen im Dashboard', async ({ app, page }) => {
    await app.open();
    await show(app, 'GLOBAL MONITOR', VIEWS[0].ready);
    await expect(page.locator('.sh-ticker .nw-tick').first(), 'Laufbänder gefüllt').toBeVisible({ timeout: 90_000 });
    // große Bereiche untereinander
    const areas = await page.evaluate(overlapsIn, '.sh-nav, .sh-tabs, [data-area], .sh-ticker, .sh-status');
    expect(areas, 'Navigation, Tabs, Bereiche, Laufbänder und Statusleiste überlappen nicht').toEqual([]);
    // Bedienelemente der Karte (über der Kartenfläche) untereinander
    const overlays = await page.evaluate(overlapsIn, '.mp-layers, .mp-nav-group, .mp-time, .mp-legend, .mp-foot');
    expect(overlays, 'Ebenenmenü, Werkzeuge, Zeitraum, Legende und Fußzeile der Karte überlappen nicht').toEqual([]);
    // einzelne Schaltflächen, Reiter und Felder
    const controls = await page.evaluate(overlapsIn, 'button, [role=button], [role=tab], [role=radio], [role=separator], [role=combobox], input, a[href]');
    expect(controls, 'keine Schaltfläche liegt über einer anderen').toEqual([]);
    await app.mouseAway();
    await app.evidence('dashboard-raster-proben');
  });

  for (const v of VIEWS) {
    test(`${v.nav}: jede sichtbare Schaltfläche hat einen zugänglichen Namen`, async ({ app, page }) => {
      await app.open();
      await show(app, v.nav, v.ready);
      // Befund T1-B2 (Ortsknöpfe im Newsroom ohne Namen, wenn nur das Symbol zu sehen ist) seit U16 behoben
      // Barrierebaum des Browsers: Bedienelement ohne Namen erscheint dort als „- button“ usw.
      const tree = await page.locator('body').ariaSnapshot();
      const unnamed = tree.split('\n').filter((l) => INTERACTIVE.test(l)).map((l) => l.trim());
      // Zuordnung zum DOM für die Fehlermeldung: Bedienelemente, deren sichtbarer Text leer ist und die keine Beschriftung tragen
      const hints = unnamed.length ? await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('button, [role=button], [role=tab], [role=radio], [role=switch], [role=checkbox], [role=combobox], a[href], input')]
        .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.closest('[aria-hidden="true"]'); })
        .filter((e) => !(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.innerText.trim() || e.getAttribute('title') || (e as HTMLInputElement).labels?.length || e.getAttribute('placeholder')))
        .map((e) => e.outerHTML.replace(/<svg[\s\S]*?<\/svg>/g, '<svg/>').slice(0, 200))) : [];
      expect({ unnamed, hints }, `${v.nav}: keine Schaltfläche ohne zugänglichen Namen`).toEqual({ unnamed: [], hints: [] });
    });

    test(`${v.nav}: Schaltflächen tun etwas (Stichprobe)`, async ({ app, page, context }) => {
      await app.open();
      await show(app, v.nav, v.ready);
      const ids = await page.evaluate((regions) => {
        const list: string[] = [];
        let n = 0;
        for (const sel of regions) {
          for (const el of document.querySelectorAll<HTMLElement>(`${sel} button, ${sel} [role=button], ${sel} [role=tab], ${sel} [role=radio]`)) {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height || el.closest('[aria-hidden="true"], .sh-nav-list, .sh-brand') || el.dataset.t1Probe) continue;
            if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') continue;
            // schon gewählte Reiter und Optionen tun beim erneuten Klick bewusst nichts
            if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true') continue;
            el.dataset.t1Probe = String(n);
            list.push(String(n++));
          }
        }
        return list;
      }, v.regions);
      // gleichmäßig verteilt, höchstens 18 je Ansicht
      const step = Math.max(1, Math.ceil(ids.length / 18));
      const sample = ids.filter((_, i) => i % step === 0);
      const dead: string[] = [];
      const checked: string[] = [];
      const skipped: string[] = [];
      /** Wirkung hängt vom Zustand ab: Ohne Drehung gibt es nichts auszurichten. */
      const stateDependent = /^Nach Norden ausrichten$/;
      for (const id of sample) {
        const el = page.locator(`[data-t1-probe="${id}"]`);
        if (!(await el.count()) || !(await el.isVisible())) continue;
        const label = (await el.getAttribute('aria-label')) || (await el.textContent())?.trim().slice(0, 40) || id;
        if (stateDependent.test(label)) { skipped.push(`${label} (wirkt nur bei gedrehter Karte)`); continue; }
        await el.hover({ timeout: 5000 }).catch(() => {});
        // Kurzinfo darf erscheinen (Verzögerung 420 ms, src/ui/overlay.tsx), bevor gezählt wird; ohne Kurzinfo nach der Frist weiter
        await page.locator('.ui-tooltip').first().waitFor({ state: 'visible', timeout: 800 }).catch(() => {});
        const reachable = await el.evaluate((e) => {
          const r = e.getBoundingClientRect();
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return !!top && (top === e || e.contains(top));
        }).catch(() => false);
        if (!reachable) { skipped.push(`${label} (Mitte verdeckt oder außerhalb des Ausschnitts)`); continue; }
        // Änderungen im DOM zählen: Erst eine Ruhephase merkt sich, was ohnehin laufend wechselt (Uhren, Laufbänder, Karte),
        // danach zählen nur Änderungen außerhalb dieser Stellen.
        await page.evaluate(() => {
          const w = window as unknown as { __t1: { phase: 'quiet' | 'click'; noisy: Set<Element>; hits: number }; __t1o?: MutationObserver };
          w.__t1 = { phase: 'quiet', noisy: new Set(), hits: 0 };
          w.__t1o?.disconnect();
          w.__t1o = new MutationObserver((list) => {
            for (const m of list) {
              const el = m.target.nodeType === 1 ? (m.target as Element) : m.target.parentElement;
              if (!el || el.closest('.ui-tooltip, .sh-stats, .sh-status, .mp-clock, .mp-foot, .nw-ticker, video')) continue;
              if (w.__t1.phase === 'quiet') w.__t1.noisy.add(el);
              else if (![...w.__t1.noisy].some((n) => n.contains(el))) w.__t1.hits += 1;
            }
          });
          w.__t1o.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
        });
        // Messfenster (kein Warten auf einen Zustand): so lange zählt die Ruhephase mit, was ohne Klick ohnehin wechselt
        await page.evaluate((ms) => new Promise((r) => setTimeout(r, ms)), QUIET_MS);
        await page.evaluate(() => { (window as unknown as { __t1: { phase: string } }).__t1.phase = 'click'; });
        const count = () => page.evaluate(() => (window as unknown as { __t1: { hits: number } }).__t1.hits);
        const quiet = await count();
        const rpcBefore = app.h.rpc.length;
        const openedBefore = (await app.opened()).length;
        const pagesBefore = context.pages().length;
        const fsBefore = await page.evaluate(() => !!document.fullscreenElement);
        const clickError = await el.click({ timeout: 5000 }).then(() => null, (e: Error) => e.message.split('\n')[0]);
        const hasEffect = async () => (await count()) > 0 || app.h.rpc.length > rpcBefore || (await app.opened()).length > openedBefore || context.pages().length > pagesBefore
          || (await page.evaluate(() => !!document.fullscreenElement)) !== fsBefore;
        // Wirkung abwarten: sobald eine eintritt, weiter; ohne Wirkung nach höchstens 1,5 s
        const effect = clickError ? false : await expect.poll(hasEffect, { timeout: 1500, intervals: [50, 100, 200] }).toBe(true).then(() => true, () => false);
        const mutations = await count();
        if (clickError) skipped.push(`${label} (nicht klickbar: ${clickError})`);
        else (effect ? checked : dead).push(effect ? label : `${label} (DOM-Änderungen ${mutations}, in Ruhe ${quiet})`);
        // Ausgangslage wiederherstellen
        for (const p of context.pages()) if (p !== page) await p.close();
        if (await page.evaluate(() => !!document.fullscreenElement)) await page.evaluate(() => document.exitFullscreen());
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        if ((await page.locator('.sh-nav-item[aria-current=page]').getAttribute('aria-label')) !== v.nav) await show(app, v.nav, v.ready);
      }
      test.info().annotations.push({ type: `${v.nav}: geklickt`, description: `${checked.length} mit Wirkung von ${sample.length} (aus ${ids.length} Bedienelementen): ${checked.join(' · ')}` });
      if (skipped.length) test.info().annotations.push({ type: `${v.nav}: übersprungen`, description: skipped.join(' · ') });
      expect(dead, `${v.nav}: keine tote Schaltfläche in der Stichprobe`).toEqual([]);
      expect(checked.length, `${v.nav}: Stichprobe hat Schaltflächen geprüft`).toBeGreaterThan(3);
    });
  }
});
