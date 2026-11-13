#!/usr/bin/env node
/*
 * Headless smoke + correctness test for the DWG Free View web app.
 *
 * The app is a single self-contained HTML file (app/src/main/assets/www/index.html)
 * that the native shell loads in a WebView. The Android build only COMPILES that
 * file into the APK — it never parses the JavaScript or checks a single calculator
 * result, so a maths typo or a broken <script> ships as a green build. This test
 * closes that gap: it loads the page in headless Chromium and fails the build if
 *
 *   1. any page / console error fires while the app loads,
 *   2. any CALC calculator throws or returns a NaN / Infinity primary value when
 *      given sensible non-zero inputs,
 *   3. any curated golden input -> output value is wrong (real maths regression),
 *   4. any diagram references a label that is not one of its calculator's inputs,
 *      or a diagram template fails to render clean <svg>.
 *
 * Run locally:  node tests/app.test.cjs
 * In CI it runs before the gradle build steps, so a red test blocks the release.
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

/* Find Playwright whether installed here (CI: tests/node_modules) or provided by
 * the dev sandbox (/opt/node22). */
function loadPlaywright() {
  const candidates = ['playwright', '/opt/node22/lib/node_modules/playwright'];
  for (const c of candidates) {
    try { return require(c); } catch (e) { /* try next */ }
  }
  throw new Error('Playwright not found. Run `npm ci` in tests/ (CI) first.');
}

/* Locate a Chromium executable. Prefer the sandbox browser when present; in CI
 * `playwright install chromium` provides the default, so return undefined there. */
function chromiumPath() {
  if (process.env.PW_CHROMIUM && fs.existsSync(process.env.PW_CHROMIUM)) return process.env.PW_CHROMIUM;
  const sandbox = '/opt/pw-browsers/chromium';
  if (fs.existsSync(sandbox)) return sandbox;
  return undefined; // let Playwright use its downloaded browser
}

const INDEX = path.resolve(__dirname, '..', 'app/src/main/assets/www/index.html');

/* Golden values — each is independently derivable from the formula, NOT copied
 * from the code. [calc key, inputs, expected primary value, tolerance]. */
const GOLDEN = [
  // Area (m²)
  ['area_circle', { r: 1 }, Math.PI, 1e-9],
  ['area_rect',   { L: 2, W: 3 }, 6, 1e-9],
  ['area_tri',    { b: 4, h: 3 }, 6, 1e-9],
  ['area_sq',     { a: 5 }, 25, 1e-9],
  ['area_trap',   { a: 3, b: 5, h: 4 }, 16, 1e-9],         // ½(a+b)h
  ['area_hex',    { a: 2 }, 3 * Math.sqrt(3) / 2 * 4, 1e-9],
  // Volume (m³)
  ['vol_cube',    { a: 2 }, 8, 1e-9],
  ['vol_cyl',     { r: 1, h: 1 }, Math.PI, 1e-9],
  ['vol_sphere',  { r: 1 }, 4 / 3 * Math.PI, 1e-9],
  ['vol_cone',    { r: 3, h: 7 }, 1 / 3 * Math.PI * 9 * 7, 1e-9],
  ['vol_rtank',   { L: 2, W: 3, D: 4 }, 24, 1e-9],
  ['vol_prism',   { L: 2, W: 3, H: 4 }, 24, 1e-9],
  // Concrete / steel
  ['conc_slab',   { L: 5, W: 4, T: 150 }, 3.0, 1e-9],       // 5·4·0.15
  ['conc_footing',{ L: 2, W: 2, D: 0.5, N: 3 }, 6.0, 1e-9], // 2·2·0.5·3
  ['steel_area',  { D: 12, N: 4 }, 4 * Math.PI / 4 * 144, 1e-6], // N·π/4·d²
  // Scientific engine (sanity on the parser/evaluator)
  ['@sci', '2+2', 4, 1e-9],
  ['@sci', 'sqrt(16)', 4, 1e-9],
  ['@sci', '2^10', 1024, 1e-9],
  ['@sci', 'sin(30)', 0.5, 1e-9],           // degrees mode
  ['@sci', 'nCr(5,2)', 10, 1e-9],
  ['@sci', '1/2+1/3', 5 / 6, 1e-9],
  ['@sci', '2(3)', 6, 1e-9],                 // implicit multiplication
  ['@sci', '100*1%', 1, 1e-9],
  // Inline calculus / solver templates (lazy f(X) argument)
  ['@sci', 'integral(X^2,0,3)', 9, 1e-6],          // ∫₀³ x² dx
  ['@sci', 'deriv(X^3,2)', 12, 1e-5],              // d/dx x³ at 2
  ['@sci', 'sum(X,1,10)', 55, 1e-9],
  ['@sci', 'prod(X,1,5)', 120, 1e-9],
  ['@sci', 'solve(X^2-4,1)', 2, 1e-6],
  ['@sci', 'solve(X^2=9,1)', 3, 1e-6],             // "lhs = rhs" form
  ['@sci', 'limit((X^2-1)/(X-1),1)', 2, 1e-6],
  ['@sci', 'rootn(3,27)', 3, 1e-9],
  ['@sci', 'logy(2,8)', 3, 1e-9],
  ['@sci', '2integral(X,0,1)', 1, 1e-9],           // implicit × before a template
];

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: chromiumPath() });
  const page = await browser.newPage({ viewport: { width: 400, height: 850 } });

  const loadErrors = [];
  page.on('pageerror', e => loadErrors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') loadErrors.push('console: ' + m.text()); });

  await page.goto(pathToFileURL(INDEX).href);
  await page.waitForTimeout(1500);
  // Check that startup is quick and does not eagerly load CAD / GPS libraries.
  const splashAutoDismissed = await page.evaluate(() => document.getElementById('splashOverlay').classList.contains('hidden'));
  const optionalAssetsDeferred = await page.evaluate(() => !window.CAD && !window.L);
  // Verify the deferred CAD and map libraries can actually load when requested.
  const optionalAssetsLoaded = await page.evaluate(async () => {
    await Promise.all([ensureCadViewer(), ensureLeaflet()]);
    return !!window.CAD && !!window.L;
  });
  // Exercise the splash/onboarding path so their code runs too.
  await page.evaluate(() => { try { dismissSplash(); } catch (e) {} try { obFinish(); } catch (e) {} });
  await page.waitForTimeout(200);

  const result = await page.evaluate((golden) => {
    const out = { smokeFail: [], smokeWarn: [], golden: [], diagram: [], counts: {} };
    // Build a g{} of sensible non-zero defaults for a calc's inputs.
    function defaults(def) {
      const g = {};
      (def.in || []).forEach(inp => {
        if (inp.type === 's') {
          let v = inp.def;
          if (v == null) {
            const opt = (inp.opts || []).find(o => o && o[0] !== '__sep__' && o[3] !== true);
            v = opt ? opt[0] : '';
          }
          g[inp.id] = v;
        } else {
          g[inp.id] = (inp.v !== '' && inp.v != null) ? Number(inp.v) : 2;
        }
      });
      return g;
    }
    // 1) Smoke-test every calculator.
    const keys = Object.keys(CALC);
    out.counts.calcs = keys.length;
    keys.forEach(k => {
      const def = CALC[k];
      if (typeof def.fn !== 'function') { out.smokeFail.push(k + ': no fn'); return; }
      let res;
      try { res = def.fn(defaults(def)); }
      catch (e) { out.smokeFail.push(k + ': throws ' + e.message); return; }
      if (res == null) { out.smokeWarn.push(k); return; } // likely "fill fields" guard
      const v = (typeof res === 'object') ? res.value : res;
      const n = (typeof v === 'string') ? parseFloat(String(v).replace(/,/g, '')) : v;
      if (typeof n !== 'number' || !isFinite(n)) out.smokeFail.push(k + ': non-finite value (' + v + ')');
    });
    // 2) Golden values.
    golden.forEach(([k, inp, exp, tol]) => {
      try {
        let got;
        if (k === '@sci') { got = sciEvaluate(inp); }
        else {
          const def = CALC[k];
          if (!def) { out.golden.push('MISSING ' + k); return; }
          const res = def.fn(Object.assign(defaults(def), inp));
          got = res && (typeof res === 'object' ? res.value : res);
        }
        if (typeof got !== 'number' || Math.abs(got - exp) > tol)
          out.golden.push(`${k} ${JSON.stringify(inp)} => got ${got}, expected ${exp}`);
      } catch (e) { out.golden.push(`${k} ${JSON.stringify(inp)} => threw ${e.message}`); }
    });
    // 3) Diagram label + render check.
    out.counts.diagrams = Object.keys(DIAGRAM_ASSIGN).length;
    for (const [k, a] of Object.entries(DIAGRAM_ASSIGN)) {
      const c = CALC[k];
      if (!c) { out.diagram.push(k + ': no calc'); continue; }
      if (!DIAGRAM_TEMPLATES[a.tpl]) { out.diagram.push(k + ': no template ' + a.tpl); continue; }
      const labels = (c.in || []).map(i => i.L);
      a.labels.forEach(l => { if (l && !labels.includes(l)) out.diagram.push(k + ': label not an input -> ' + l); });
      try {
        const svg = DIAGRAM_TEMPLATES[a.tpl](a.labels.map(l => l || ''));
        if (!/<svg/.test(svg) || /undefined|NaN/.test(svg)) out.diagram.push(k + ': bad svg');
      } catch (e) { out.diagram.push(k + ': render throws ' + e.message); }
    }
    // 4) CAD viewer geometry (pure functions — no wasm needed).
    out.cad = [];
    try {
      const T = CAD._t, eq = (a, b, t) => Math.abs(a - b) <= (t || 1e-9);
      const sq = T.polyAreaPerim([{x:0,y:0,b:1},{x:2,y:0},{x:2,y:2},{x:0,y:2}]);   // 2×2 square + outward semicircle
      if (!eq(sq.area, 4 + Math.PI / 2) || !eq(sq.perim, 6 + Math.PI)) out.cad.push('bulge area/perimeter ' + JSON.stringify(sq));
      const neg = T.polyAreaPerim([{x:0,y:0,b:-1},{x:2,y:0},{x:2,y:2},{x:0,y:2}]); // inward semicircle
      if (!eq(neg.area, 4 - Math.PI / 2)) out.cad.push('negative bulge area ' + neg.area);
      if (T.ACI[1] !== 0xff0000 || T.ACI[5] !== 0x0000ff || T.ACI.length !== 256) out.cad.push('ACI table');
      if (T.INSUNITS[4][1] !== 0.001 || T.INSUNITS[6][1] !== 1 || T.INSUNITS[1][1] !== 0.0254) out.cad.push('INSUNITS');
      if (!T.pointInPoly([0,0,10,0,10,10,0,10], 5, 5) || T.pointInPoly([0,0,10,0,10,10,0,10], 15, 5)) out.cad.push('pointInPoly');
      if (T.cleanText('A\\PB %%c10', true).join('|') !== 'A|B Ø10') out.cad.push('MTEXT cleanup');
      const m = T.trs(10, 0, Math.PI / 2, 2, 2, 0, 0), p = [m[0] * 1 + m[4], m[1] * 1 + m[5]];
      if (!eq(p[0], 10) || !eq(p[1], 2)) out.cad.push('INSERT transform ' + p);
    } catch (e) { out.cad.push('threw ' + e.message); }
    return out;
  }, GOLDEN);

  await browser.close();

  /* Report */
  const line = '─'.repeat(60);
  console.log(line);
  console.log(`Calculators: ${result.counts.calcs}   Diagrams: ${result.counts.diagrams}`);
  console.log(`Smoke: ${result.smokeFail.length} fail, ${result.smokeWarn.length} skipped (fill-fields guards)`);
  console.log(`Golden: ${GOLDEN.length - result.golden.length}/${GOLDEN.length} passed`);
  console.log(`Diagrams: ${result.diagram.length} problems`);
  console.log(`CAD geometry: ${result.cad.length} problems`);
  console.log(line);

  let failed = false;
  if (!splashAutoDismissed) { failed = true; console.log('\n✗ Splash did not auto-dismiss'); }
  if (!optionalAssetsDeferred) { failed = true; console.log('\n✗ CAD or GPS loaded eagerly during startup'); }
  if (!optionalAssetsLoaded) { failed = true; console.log('\n✗ Optional CAD or GPS library failed to load on demand'); }
  const dump = (title, arr) => { if (arr.length) { failed = true; console.log(`\n✗ ${title}:`); arr.forEach(x => console.log('   ' + x)); } };
  if (loadErrors.length) { failed = true; console.log('\n✗ Page load errors:'); loadErrors.forEach(x => console.log('   ' + x)); }
  dump('Calculators that throw / return non-finite', result.smokeFail);
  dump('Golden value mismatches', result.golden);
  dump('Diagram problems', result.diagram);
  dump('CAD geometry problems', result.cad);

  if (failed) { console.log('\nTESTS FAILED\n'); process.exit(1); }
  console.log('\nALL TESTS PASSED\n');
  process.exit(0);
})().catch(e => { console.error('Test runner error:', e); process.exit(1); });
