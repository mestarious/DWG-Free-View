#!/usr/bin/env node
/*
 * Review Gate logic: open-counting, when the sheet shows, star routing and saved state.
 * Each page load counts one "open" (cold start), so reloads simulate successive launches.
 * Run locally:  node tests/review-gate.test.cjs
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
const shown = page => page.evaluate(() => !document.getElementById('rgBackdrop').hidden);
const state = page => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('review_prompt')); } catch (e) { return null; } });

(async () => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: chromiumPath() });
  const page = await browser.newPage({ viewport: { width: 400, height: 850 } });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const fails = [];
  const check = (name, ok, info) => { console.log((ok ? '  ✓ ' : '  ✗ ') + name + (info !== undefined ? '  → ' + info : '')); if (!ok) fails.push(name); };
  const go = async () => { await page.goto(pathToFileURL(INDEX).href); await page.waitForTimeout(2800); };

  console.log('Review Gate');
  // Open 1 (fresh install): no gate.
  await page.goto(pathToFileURL(INDEX).href);
  await page.evaluate(() => localStorage.clear());
  await page.reload(); await page.waitForTimeout(2800);
  check('fresh install: no gate on open 1', !(await shown(page)), JSON.stringify(await state(page)));

  // Open 2: gate shows.
  await go();
  check('gate shows on open 2', await shown(page));

  // Later defers to the next open.
  await page.click('#rgLater');
  check('Later hides the gate', !(await shown(page)));
  check('Later sets nextAt to opens+1', (await state(page)).nextAt === 3);
  await go();
  check('gate returns on open 3 after Later', await shown(page));

  // 3 stars → feedback step, not reviewed.
  await page.click('.rg-star[data-v="3"]');
  await page.waitForTimeout(450);
  check('1-4 stars opens the feedback step', await page.evaluate(() => !document.getElementById('rgFeedback').hidden));
  await page.fill('#rgText', 'measuring felt off');
  await page.click('#rgSend');
  check('feedback does not mark reviewed', (await state(page)).done === false);
  // Next open is blocked by a full-screen layer (reuse the splash): gate waits, then shows once it's gone.
  await page.goto(pathToFileURL(INDEX).href);
  await page.waitForTimeout(2100);
  const splash = on => page.evaluate(v => document.getElementById('splashOverlay').classList.toggle('hidden', !v), on);
  await splash(true);
  await page.waitForTimeout(1500);
  check('gate waits while a blocking screen is up', !(await shown(page)));
  await splash(false);
  await page.waitForTimeout(1200);
  check('gate returns after feedback, once the screen is clear', await shown(page));

  // 5 stars → reviewed, never again.
  await page.click('.rg-star[data-v="5"]');
  await page.waitForTimeout(450);
  check('5 stars marks done', (await state(page)).done === true);
  check('5 stars closes the gate', !(await shown(page)));
  await go();
  check('gate never returns after 5 stars', !(await shown(page)));

  // Corrupt stored JSON: no crash, starts from defaults (open 1 of a "fresh" state → no gate).
  await page.evaluate(() => localStorage.setItem('review_prompt', '{not json'));
  await page.reload(); await page.waitForTimeout(2800);
  check('corrupt JSON does not crash, restarts from defaults', (await state(page)).opens === 1 && !(await shown(page)));

  check('no page errors', errors.length === 0, errors.join(' | ') || undefined);
  await browser.close();
  if (fails.length) { console.log('\nTESTS FAILED: ' + fails.join(', ')); process.exit(1); }
  console.log('\nALL REVIEW-GATE TESTS PASSED');
})().catch(e => { console.error('Test runner error:', e); process.exit(1); });
