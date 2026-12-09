#!/usr/bin/env node
/*
 * Headless smoke test for the DWG Free View web app (app/src/main/assets/www/index.html):
 * startup screen, home screen, back-button behaviour, lazy loading of the CAD engine
 * and the CAD viewer's pure geometry helpers. The full DWG / DXF open + measure flow
 * is covered by cad.test.cjs.
 *
 * Run locally:  node tests/app.test.cjs
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

function loadPlaywright() {
  for (const c of ['playwright', '/opt/node22/lib/node_modules/playwright']) { try { return require(c); } catch (e) {} }
  throw new Error('Playwright not found. Run `npm ci` in tests/ first.');
}
function chromiumPath() {
  if (process.env.PW_CHROMIUM && fs.existsSync(process.env.PW_CHROMIUM)) return process.env.PW_CHROMIUM;
  return fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined;
}

const INDEX = path.resolve(__dirname, '..', 'app/src/main/assets/www/index.html');

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: chromiumPath() });
  const page = await browser.newPage({ viewport: { width: 400, height: 850 } });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  const fails = [];
  const check = (name, ok, info) => { console.log((ok ? '  ✓ ' : '  ✗ ') + name + (info !== undefined ? '  → ' + info : '')); if (!ok) fails.push(name); };

  await page.goto(pathToFileURL(INDEX).href);
  console.log('Startup');
  check('startup screen shows the app name', await page.evaluate(() =>
    !document.getElementById('splashOverlay').classList.contains('hidden') &&
    document.querySelector('#splashOverlay .sp-brand-name').textContent.trim() === 'DWG Free View'));
  check('CAD engine is not loaded during startup', await page.evaluate(() => !window.CAD));
  await page.waitForTimeout(2100);
  check('startup screen auto-dismisses', await page.evaluate(() => document.getElementById('splashOverlay').classList.contains('hidden')));

  console.log('Home screen');
  check('page title', (await page.title()) === 'DWG Free View');
  check('workspace offers a shared picker', /Open a file/.test(await page.textContent('.home-open')));
  check('workspace also offers each tool directly', (await page.locator('.home-card strong').allTextContents()).join('|') === 'DWG / DXF Viewer|PDF Tools');
  check('viewer hidden until a drawing is opened', await page.evaluate(() => !viewerOpen()));
  check('no calculator screens left', await page.evaluate(() =>
    !document.querySelector('.view, #v-dash, .calc-card, #dropPanel') && typeof window.CALCS === 'undefined'));
  check('CAD engine pre-loads in the background', await page.evaluate(async () => { await ensureCadViewer(); return !!window.CAD; }));

  console.log('Back button');
  check('first back on home asks to confirm exit', await page.evaluate(() => { handleNativeBack(); return /Press back again/.test(document.getElementById('toastMsg').textContent); }));
  check('viewer opens and back closes it', await page.evaluate(() => {
    openCadViewer(); const open = viewerOpen(); handleNativeBack(); return open && !viewerOpen();
  }));

  console.log('CAD geometry');
  const cad = await page.evaluate(() => {
    const out = [];
    const T = CAD._t, eq = (a, b, t) => Math.abs(a - b) <= (t || 1e-9);
    const sq = T.polyAreaPerim([{ x: 0, y: 0, b: 1 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }]);   // 2×2 square + outward semicircle
    if (!eq(sq.area, 4 + Math.PI / 2) || !eq(sq.perim, 6 + Math.PI)) out.push('bulge area/perimeter ' + JSON.stringify(sq));
    const neg = T.polyAreaPerim([{ x: 0, y: 0, b: -1 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }]); // inward semicircle
    if (!eq(neg.area, 4 - Math.PI / 2)) out.push('negative bulge area ' + neg.area);
    if (T.ACI[1] !== 0xff0000 || T.ACI[5] !== 0x0000ff || T.ACI.length !== 256) out.push('ACI table');
    if (T.INSUNITS[4][1] !== 0.001 || T.INSUNITS[6][1] !== 1 || T.INSUNITS[1][1] !== 0.0254) out.push('INSUNITS');
    if (!T.pointInPoly([0, 0, 10, 0, 10, 10, 0, 10], 5, 5) || T.pointInPoly([0, 0, 10, 0, 10, 10, 0, 10], 15, 5)) out.push('pointInPoly');
    if (T.cleanText('A\\PB %%c10', true).join('|') !== 'A|B Ø10') out.push('MTEXT cleanup');
    const m = T.trs(10, 0, Math.PI / 2, 2, 2, 0, 0), p = [m[0] * 1 + m[4], m[1] * 1 + m[5]];
    if (!eq(p[0], 10) || !eq(p[1], 2)) out.push('INSERT transform ' + p);
    return out;
  });
  check('geometry helpers', cad.length === 0, cad.join(' | ') || undefined);

  check('no page errors', errors.length === 0, errors.join(' | ') || undefined);
  await browser.close();
  if (fails.length) { console.log('\nTESTS FAILED: ' + fails.join(', ')); process.exit(1); }
  console.log('\nALL TESTS PASSED');
})().catch(e => { console.error('Test runner error:', e); process.exit(1); });
