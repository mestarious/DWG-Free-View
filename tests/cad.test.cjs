#!/usr/bin/env node
/*
 * End-to-end test for the DWG / DXF viewer (app/src/main/assets/www/cad-viewer.js).
 *
 * Serves the web assets over a local HTTP server (the Android shell serves the same
 * files from https://appassets.cce/www/), opens real drawings through the same entry
 * point the native hand-off uses (cadOpenArrayBuffer), then checks rendering, snapped
 * distance, picked / traced area, units and the "Use as L" hand-off to the form.
 *
 *   fixtures/sample.dxf        — hand-written DXF with known geometry (mm)
 *   fixtures/example_2018.dwg  — LibreDWG test-suite drawing (exercises the wasm engine)
 *
 * Run locally:  node tests/cad.test.cjs   (pass --shots to save 360px screenshots)
 */
'use strict';
const http = require('http');
const path = require('path');
const fs = require('fs');

function loadPlaywright() {
  for (const c of ['playwright', '/opt/node22/lib/node_modules/playwright']) { try { return require(c); } catch (e) {} }
  throw new Error('Playwright not found. Run `npm ci` in tests/ first.');
}
function chromiumPath() {
  if (process.env.PW_CHROMIUM && fs.existsSync(process.env.PW_CHROMIUM)) return process.env.PW_CHROMIUM;
  return fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined;
}

const WWW = path.resolve(__dirname, '..', 'app/src/main/assets/www');
const FIX = path.resolve(__dirname, 'fixtures');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };

function serve() {
  return new Promise(res => {
    const srv = http.createServer((req, rsp) => {
      const u = decodeURIComponent(req.url.split('?')[0]);
      const base = u.startsWith('/fixtures/') ? FIX : WWW;
      const rel = u.startsWith('/fixtures/') ? u.slice('/fixtures/'.length) : u.slice(1);
      const file = path.resolve(base, rel || 'index.html');
      if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { rsp.writeHead(404); rsp.end(); return; }
      rsp.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(rsp);
    });
    srv.listen(0, '127.0.0.1', () => res(srv));
  });
}

(async () => {
  const shots = process.argv.includes('--shots');
  const srv = await serve();
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: chromiumPath() });
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });

  await page.goto(origin + '/index.html');
  await page.evaluate(() => ensureCadViewer());
  await page.waitForFunction(() => !!window.CAD, null, { timeout: 15000 });
  await page.evaluate(() => { try { dismissSplash(); } catch (e) {} try { obFinish(); } catch (e) {} openDrawTakeoff(); });

  const fails = [];
  const check = (name, ok, info) => { console.log((ok ? '  ✓ ' : '  ✗ ') + name + (info !== undefined ? '  → ' + info : '')); if (!ok) fails.push(name); };
  const near = (a, b, tol) => typeof a === 'number' && Math.abs(a - b) <= tol;

  /* Tap a world point with the given tool; offset the tap a few px to prove snapping. */
  async function tapWorld(x, y, off) {
    return page.evaluate(([x, y, off]) => { const p = CAD.toScreen(x, y); CAD.tap(p.x + off, p.y - off); return CAD.state.lastResult; }, [x, y, off || 0]);
  }
  async function openFixture(name, ext) {
    return page.evaluate(async ([name, ext]) => {
      const buf = await (await fetch('/fixtures/' + name)).arrayBuffer();
      const t0 = performance.now();
      const r = await cadOpenArrayBuffer(buf, name, ext);
      return r && Object.assign(r, { ms: Math.round(performance.now() - t0) });
    }, [name, ext]);
  }
  async function canvasInk() {
    return page.evaluate(() => {
      const c = document.getElementById('cadCanvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let ink = 0; for (let i = 0; i < d.length; i += 16) if (d[i] > 40 || d[i + 1] > 40 || d[i + 2] > 60) ink++;
      return ink;
    });
  }

  /* ---------------- DXF with known geometry ---------------- */
  console.log('DXF (fixtures/sample.dxf)');
  let r = await openFixture('sample.dxf', 'dxf');
  check('opens', !!r && r.count === 4 && r.texts === 1, r && JSON.stringify(r));
  check('units read from $INSUNITS (mm)', r && r.unit === 'mm' && r.unitFromFile);
  await page.waitForTimeout(200);
  check('canvas has drawing ink', (await canvasInk()) > 50);
  check('hidden (off) layer skipped', await page.evaluate(() => CAD.state.flat.minY > -4000));
  check('text decoded (%%c → Ø)', await page.evaluate(() => CAD.state.flat.texts.some(t => t.lines[0] === 'SLAB S1 Ø12')));

  await page.evaluate(() => CAD.setTool('dist'));
  await tapWorld(10000, 0, 5);
  let m = await tapWorld(13000, 4000, -5);
  check('snapped distance = 5000 mm', m && near(m.value, 5000, 1e-6), m && m.value);
  check('result panel shows metres', /5 m\)/.test(await page.textContent('#cadResMain')), await page.textContent('#cadResMain'));
  await page.click('#cadUseL');
  check('Use as L fills form (5 m)', (await page.inputValue('#dwL')) === '5');
  m = await tapWorld(16000, 0, 4);                     // chain to the circle's quadrant
  check('chained total', m && m.segs === 2 && near(m.value, 5000 + Math.hypot(3000, 4000), 1e-6), m && m.value);
  await page.click('#cadUndo');
  check('undo removes the last point', await page.evaluate(() => CAD.state.pts.length === 2));

  await page.evaluate(() => CAD.setTool('pick'));
  m = await tapWorld(2000, 1500);
  const expA = 4000 * 3000 + Math.PI * 2000 * 2000 / 2, expP = 4000 + 3000 * 2 + Math.PI * 2000;
  check('pick bulged polyline: exact area', m && near(m.value, expA, 1e-3), m && m.value + ' vs ' + expA);
  check('pick bulged polyline: exact perimeter', m && near(m.perim, expP, 1e-3), m && m.perim);
  m = await tapWorld(16200, 1100);
  check('pick circle area', m && near(m.value, Math.PI * 1e6, 1e-3), m && m.value);
  m = await tapWorld(19500, 500);
  check('pick block (scaled ×2, rotated 90°) area', m && near(m.value, 1e6, 1e-6), m && m.value);

  await page.evaluate(() => CAD.setTool('area'));
  for (const [x, y] of [[0, 0], [4000, 0], [4000, 3000]]) await tapWorld(x, y, 3);
  m = await tapWorld(0, 0, 2);                         // tap first point → closes
  check('traced triangle area', m && near(m.value, 6e6, 1e-6), m && m.value);
  check('traced triangle perimeter', m && near(m.perim, 12000, 1e-6), m && m.perim);

  await page.evaluate(() => CAD.setUnit('m', false));
  check('unit override converts', /^Area 6,000,000 m²/.test(await page.textContent('#cadResMain')), await page.textContent('#cadResMain'));
  await page.evaluate(() => CAD.setUnit('mm', false));
  if (shots) await page.locator('#dwCadWrap').screenshot({ path: path.join(__dirname, 'cad-dxf.png') });

  /* ---------------- angle / coordinates / object info / layers / find ---------------- */
  console.log('Extra tools');
  await page.evaluate(() => CAD.setTool('angle'));
  await tapWorld(4000, 0, 3); await tapWorld(0, 0, 3);
  m = await tapWorld(0, 3000, 3);
  check('angle between two edges = 90°', m && m.kind === 'angle' && near(m.value, 90, 1e-6), m && m.value);
  await page.evaluate(() => CAD.setTool('coord'));
  m = await tapWorld(13000, 4000, 4);
  check('coordinates snap to the endpoint', m && m.kind === 'coord' && near(m.x, 13000, 1e-6) && near(m.y, 4000, 1e-6), m && (m.x + ',' + m.y));
  await page.evaluate(() => CAD.setTool('info'));
  m = await tapWorld(11500, 2000, 2);                  // on the 3-4-5 line
  check('object info: line length', m && m.kind === 'info' && /^Line · Layer /.test(m.title) && /Length 5,000 mm/.test(m.detail), m && (m.title + ' | ' + m.detail));
  m = await tapWorld(17000, 1000, 2);                  // on the circle
  check('object info: circle radius', m && /^Circle/.test(m.title) && /Radius 1,000 mm/.test(m.detail), m && (m.title + ' | ' + m.detail));
  const lay = await page.evaluate(() => {
    const before = CAD.state.flat.count, names = Object.keys(CAD.state.model.layers);
    CAD.toggleLayers();
    const rows = document.querySelectorAll('#cadLayerList .cad-layer').length;
    CAD.allLayers(false); const none = CAD.state.flat.count;
    CAD.allLayers(true); const all = CAD.state.flat.count;
    names.forEach(n => CAD.setLayer(n, !CAD.state.model.layers[n].hidden));
    CAD.toggleLayers();
    return { before, rows, names: names.length, none, all, after: CAD.state.flat.count };
  });
  check('layers panel lists every layer', lay.rows === lay.names && lay.rows > 0, JSON.stringify(lay));
  check('all layers off hides everything, all on reveals hidden layer', lay.none === 0 && lay.all > lay.before && lay.after === lay.before, JSON.stringify(lay));
  const fnd = await page.evaluate(() => { const n = CAD.find('slab'); const V = CAD.state; return { n, mark: V.findMark, t: V.flat.texts[0] }; });
  check('find text locates the label', fnd.n === 1 && fnd.mark && near(fnd.mark.x, fnd.t.x, 1e-9), JSON.stringify(fnd.n));
  check('full screen toggles', await page.evaluate(() => CAD.fullscreen() === true && CAD.isFull() && (handleNativeBack(), !CAD.isFull())));
  await page.evaluate(() => { CAD.find(''); CAD.fit(); });

  /* ---------------- real DWG via LibreDWG wasm ---------------- */
  console.log('DWG (fixtures/example_2018.dwg)');
  r = await openFixture('example_2018.dwg', 'dwg');
  check('opens via LibreDWG', !!r && r.count > 30, r && JSON.stringify(r));
  await page.waitForTimeout(250);
  check('canvas has drawing ink', (await canvasInk()) > 200);
  // A LINE from the drawing: (370.8586,730.6303) → (450.0398,619.2193)
  await page.evaluate(() => { const V = CAD.state; V.fitted = false; V.s = 2; V.cx = 410 - V.ox; V.cy = 675 - V.oy; CAD.setTool('dist'); });
  await tapWorld(370.85861165343067, 730.6303035220437, 6);
  m = await tapWorld(450.03975642026035, 619.2192730768991, -6);
  const expL = Math.hypot(450.03975642026035 - 370.85861165343067, 619.2192730768991 - 730.6303035220437);
  check('snapped DWG line length', m && near(m.value, expL, 1e-6), m && m.value + ' vs ' + expL);
  await page.evaluate(() => CAD.fit());
  if (shots) { await page.waitForTimeout(150); await page.locator('#dwCadWrap').screenshot({ path: path.join(__dirname, 'cad-dwg.png') }); }

  // Re-open (engine reuse) and back to DXF
  r = await openFixture('example_2018.dwg', 'dwg');
  check('DWG re-open', !!r && r.count > 30);
  r = await openFixture('sample.dxf', 'dxf');
  check('switch back to DXF', !!r && r.count === 4);
  // Corrupt input keeps the previous drawing and shows a message
  const bad = await page.evaluate(async () => cadOpenArrayBuffer(new Uint8Array([65, 67, 49, 48, 51, 50, 0, 0, 1, 2, 3]).buffer, 'broken.dwg', 'dwg'));
  check('corrupt DWG handled (previous drawing kept)', bad === null && await page.evaluate(() => dwState.mode === 'cad' && dwState.fileName === 'sample.dxf' && CAD.state.fileName === 'sample.dxf'));

  /* ---------------- dedicated viewer + "Open with" hand-off ---------------- */
  console.log('Dedicated viewer / Open with');
  await page.evaluate(() => openCadViewer());
  check('DWG card opens the viewer page (not Take-off)', await page.evaluate(() =>
    document.getElementById('v-cadviewer').classList.contains('active') && !document.getElementById('v-drawtakeoff').classList.contains('active') &&
    document.getElementById('cadSoloHost').contains(document.getElementById('dwCadWrap'))));
  await page.waitForTimeout(200);
  check('viewer page draws the open drawing', (await canvasInk()) > 50);
  await page.evaluate(() => { goBack(); });
  await page.route('https://appassets.cce/picked/*', route => route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'Access-Control-Allow-Origin': '*' }, body: fs.readFileSync(path.join(FIX, 'example_2018.dwg')) }));
  await page.evaluate(() => onCadFileReady('tok', 'from-whatsapp.dwg', 'dwg', 1, true));
  await page.waitForFunction(() => CAD.state.fileName === 'from-whatsapp.dwg', null, { timeout: 20000 });
  await page.waitForTimeout(250);
  check('file opened from another app lands in the viewer', await page.evaluate(() => document.getElementById('v-cadviewer').classList.contains('active') && document.getElementById('cadEmpty').style.display === 'none'));
  { const ink = await canvasInk(); if (shots) await page.screenshot({ path: path.join(__dirname, 'cad-ext.png') }); check('externally opened drawing is drawn', ink > 200, ink + ' ' + JSON.stringify(await page.evaluate(() => ({ W: CAD.state.W, H: CAD.state.H, s: CAD.state.s, fitted: CAD.state.fitted })))); }
  /* markups, dimensions, undo/redo, styles — in the immersive viewer */
  console.log('Draw / annotate / dimension');
  const A = [370.85861165343067, 730.6303035220437], B = [450.03975642026035, 619.2192730768991];
  await page.evaluate(() => { localStorage.removeItem('cce_cad_marks:from-whatsapp.dwg'); CAD.state.marks = []; const V = CAD.state; V.fitted = false; V.s = 2; V.cx = 410 - V.ox; V.cy = 675 - V.oy; CAD.openCat('draw'); CAD.setTool('m_line'); });
  check('bottom bar + sub-tools visible', await page.evaluate(() => getComputedStyle(document.getElementById('cadBar')).display === 'flex' && document.querySelectorAll('#cadSub [data-mtool]').length === 9 && getComputedStyle(document.getElementById('cadTop')).display === 'flex'));
  await tapWorld(A[0], A[1], 3); await tapWorld(B[0], B[1], 3);
  check('Draw → Line adds a snapped line', await page.evaluate(([A, B]) => { const m = CAD.state.marks; return m.length === 1 && m[0].t === 'line' && Math.abs(m[0].pts[0].x - A[0]) < 1e-6 && Math.abs(m[0].pts[1].y - B[1]) < 1e-6; }, [A, B]));
  await page.evaluate(() => CAD.setTool('dim'));
  await tapWorld(A[0], A[1], 3); await tapWorld(B[0], B[1], 3);
  check('Dimension → Aligned adds a dimension', await page.evaluate(() => CAD.state.marks.length === 2 && CAD.state.marks[1].t === 'dim'));
  await page.evaluate(() => CAD.topUndo());
  const afterUndo = await page.evaluate(() => CAD.state.marks.length);
  await page.evaluate(() => CAD.topRedo());
  check('undo / redo', afterUndo === 1 && await page.evaluate(() => CAD.state.marks.length === 2));
  await page.evaluate(() => { CAD.setColor('#ff3b30'); CAD.setTool('m_text'); });
  await tapWorld(A[0], A[1] + 20, 0);
  await page.fill('#cadTextInput', 'CHECK LEVEL');
  await page.evaluate(() => CAD.addText(false));
  check('Annotation → Text adds a note in the chosen colour', await page.evaluate(() => { const m = CAD.state.marks[2]; return m && m.t === 'text' && m.text === 'CHECK LEVEL' && m.c === '#ff3b30'; }));
  await page.evaluate(() => CAD.setTool('m_free'));
  const box = await page.locator('#cadCanvas').boundingBox();
  await page.mouse.move(box.x + 60, box.y + 200); await page.mouse.down();
  for (let k = 1; k <= 8; k++) await page.mouse.move(box.x + 60 + k * 12, box.y + 200 + (k % 2) * 14);
  await page.mouse.up();
  check('Annotation → Sketch records a freehand stroke', await page.evaluate(() => CAD.state.marks.length === 4 && CAD.state.marks[3].pts.length > 4));
  const extra = await page.evaluate(([A, B]) => {
    const V = CAD.state, n0 = V.marks.length, at = (x, y) => { const p = CAD.toScreen(x, y); CAD.tap(p.x, p.y); };
    CAD.setTool('diml'); at(A[0], A[1]); at(B[0], B[1]);
    CAD.setTool('m_arc'); at(A[0], A[1]); at(A[0] + 20, A[1] - 60); at(B[0], B[1]);
    CAD.setTool('m_ellipse'); at(A[0], A[1]); at(B[0], B[1]);
    CAD.setTool('m_num'); at(A[0] - 20, A[1]); at(A[0] - 40, A[1]);
    CAD.setTool('m_leader'); at(A[0], A[1]); at(A[0] + 40, A[1] + 30);
    document.getElementById('cadTextInput').value = 'WELD'; CAD.addText(false);
    const added = V.marks.slice(n0).map(m => m.t + (m.text ? ':' + m.text : ''));
    V.marks.length = n0;
    CAD.setTool('dist1'); at(A[0], A[1]); at(B[0], B[1]); at(A[0], A[1]);
    const single = V.pts.length;
    const before = V.flat.count, ly = V.flat.prims.find(p => p.ty === 'L').ly;
    CAD.setTool('layiso'); at((A[0] + B[0]) / 2, (A[1] + B[1]) / 2);
    const iso = V.flat.count, onlyLy = V.flat.prims.every(p => p.ly === V.flat.prims[0].ly);
    CAD.layPrev(); const back = V.flat.count;
    CAD.setTool('pan');
    return { added, single, before, iso, onlyLy, back };
  }, [A, B]);
  check('Linear dim, Arc, Ellipse, Numbering, Leader', extra.added.join(',') === 'diml,arc,ellipse,num:1,num:2,leader:WELD', extra.added.join(','));
  check('Distance (two-point) restarts on the third tap', extra.single === 1, extra.single);
  check('Off Other layers isolates, Layer Previous restores', extra.iso > 0 && extra.iso < extra.before && extra.onlyLy && extra.back === extra.before, JSON.stringify(extra));
  await page.evaluate(() => CAD.setTool('move'));
  await tapWorld((A[0] + B[0]) / 2, (A[1] + B[1]) / 2, 0); await tapWorld((A[0] + B[0]) / 2 + 30, (A[1] + B[1]) / 2, 0);
  check('Edit → Move shifts a markup', await page.evaluate(([A]) => CAD.state.marks.some(m => Math.abs(m.pts[0].x - (A[0] + 30)) < 1e-6), [A]));
  await page.evaluate(() => CAD.setTool('erase'));
  await tapWorld(A[0] + 30, A[1], 0);
  check('Edit → Erase removes it', await page.evaluate(() => CAD.state.marks.length === 3));
  const s0 = await page.evaluate(() => { CAD.setTool('zoomwin'); return CAD.state.s; });
  await page.mouse.move(box.x + 100, box.y + 150); await page.mouse.down(); await page.mouse.move(box.x + 180, box.y + 230, { steps: 4 }); await page.mouse.up();
  check('zoom window zooms in', await page.evaluate(s0 => CAD.state.s > s0 * 2 && CAD.state.tool === 'pan', s0));
  await page.evaluate(() => { CAD.fit(); CAD.setMono(true); });
  await page.waitForTimeout(150);
  check('Visual style → Monochrome', await page.evaluate(() => {
    const c = document.getElementById('cadCanvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let col = 0; for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - d[i + 2]) > 60 && d[i + 1] > 150 && d[i] < 80) col++;
    return col === 0;
  }));
  await page.evaluate(() => CAD.setMono(false));
  const lays = await page.evaluate(() => { CAD.openCat('layout'); const n = document.querySelectorAll('#cadSub [data-lay]').length; if (n > 1) { CAD.setLayout(1); CAD.setLayout(0); } return n; });
  check('Layout lists Model' + (lays > 1 ? ' + ' + (lays - 1) + ' paper layout(s)' : ''), lays >= 1 && await page.evaluate(() => CAD.state.flat.count > 30));
  check('full screen hides the bars; back restores', await page.evaluate(() => { CAD.fullscreen(); const hid = getComputedStyle(document.getElementById('cadBar')).display === 'none'; handleNativeBack(); return hid && getComputedStyle(document.getElementById('cadBar')).display === 'flex'; }));
  if (shots) {
    await page.evaluate(() => { const V = CAD.state; V.fitted = false; V.s = 0.6; V.cx = 410 - V.ox; V.cy = 675 - V.oy; CAD.openCat('measure'); CAD.setTool('dist1'); });
    await tapWorld(A[0], A[1], 3); await tapWorld(B[0], B[1], 3);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(__dirname, 'cad-solo.png') });
    await page.evaluate(() => { CAD.setTool('pan'); CAD.fit(); CAD.openCat('annot'); });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(__dirname, 'cad-solo2.png') });
  }
  await page.evaluate(() => onCadFileReady('tok', 'from-whatsapp.dwg', 'dwg', 1, true));
  await page.waitForTimeout(1500);
  check('markups are remembered for the file', await page.evaluate(() => CAD.state.marks.length === 3));
  await page.evaluate(() => { CAD.clearMarks(); });
  await page.evaluate(() => openDrawTakeoff());
  check('drawing carries over to Take-off', await page.evaluate(() => document.getElementById('v-drawtakeoff').contains(document.getElementById('dwCadWrap')) && dwState.mode === 'cad'));

  console.log('Sheet layouts / magnifier');
  {
    // A sheet with one viewport showing model space at 1:100, clipped to the window.
    const r = await page.evaluate(() => {
      const L = (x1, y1, x2, y2) => ({ t: 'L', layer: '0', aci: 7, a: { x: x1, y: y1 }, b: { x: x2, y: y2 } });
      const ms = [L(0, 0, 10000, 0), L(50000, 50000, 60000, 50000)];
      const vp = { layer: '0', aci: 7, c: { x: 200, y: 150 }, w: 200, h: 100, vc: { x: 5000, y: 0 }, tg: { x: 0, y: 0 }, vh: 10000, tw: 0, ok: true, frozen: [] };
      const f = CAD._t.flatten({ layers: {}, blocks: {}, ents: [], ms, vps: [vp] }, {});
      const inVp = f.prims.filter(p => p.cl === 1);
      return { clips: f.clips.length, n: inVp.length, f: inVp[0] && inVp[0].f, s: f.clips[0] && f.clips[0].s, ext: [f.minX, f.minY, f.maxX, f.maxY], total: f.prims.length };
    });
    check('viewport shows model space scaled onto the sheet', r.clips === 1 && near(r.s, 0.01, 1e-12) && r.n === 1 && near(r.f[0], 150, 1e-6) && near(r.f[2], 250, 1e-6) && near(r.f[1], 150, 1e-6), JSON.stringify(r.f));
    check('geometry outside the viewport is dropped; extents are the sheet', r.total === 2 && near(r.ext[0], 100, 1e-6) && near(r.ext[2], 300, 1e-6) && near(r.ext[1], 100, 1e-6) && near(r.ext[3], 200, 1e-6), JSON.stringify(r.ext));
    // Hatch patterns: a 10×10 square with a 2×2 hole, horizontal lines every 2 units starting at y=1.
    const h = await page.evaluate(() => {
      const sq = [0, 0, 10, 0, 10, 10, 0, 10], hole = [4, 4, 6, 4, 6, 6, 4, 6];
      const solid = CAD._t.hatchSegments([sq], [{ a: 0, bx: 0, by: 1, ox: 0, oy: 2, d: [] }]);
      const holed = CAD._t.hatchSegments([sq, hole], [{ a: 0, bx: 0, by: 1, ox: 0, oy: 2, d: [] }]);
      const dashed = CAD._t.hatchSegments([sq], [{ a: 0, bx: 0, by: 1, ox: 0, oy: 2, d: [3, -2] }]);
      const len = g => { let t = 0; for (let i = 0; i < g.length; i += 4) t += Math.hypot(g[i + 2] - g[i], g[i + 3] - g[i + 1]); return t; };
      return { n: solid.length / 4, len: len(solid), nh: holed.length / 4, lenh: len(holed), nd: dashed.length / 4, lend: len(dashed),
        dense: CAD._t.hatchSegments([sq], [{ a: 0, bx: 0, by: 0, ox: 0, oy: 0.0001, d: [] }]) };
    });
    check('hatch pattern lines fill the boundary', h.n === 5 && near(h.len, 50, 1e-9), h.n + ' lines, ' + h.len);
    check('hatch pattern skips holes (even-odd)', h.nh === 6 && near(h.lenh, 48, 1e-9), h.nh + ' segs, ' + h.lenh);
    check('dashed hatch lines follow the dash pattern', h.nd === 10 && near(h.lend, 30, 1e-9), h.nd + ' segs, ' + h.lend);
    check('over-dense hatch patterns are skipped', h.dense === null);
    await page.evaluate(() => { openCadViewer(); CAD.afterShown(); CAD.setTool('dist'); });
    await page.waitForTimeout(400);
    const box = await page.evaluate(() => { const b = CAD.state.canvas.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
    await page.mouse.move(box.x, box.y); await page.mouse.down(); await page.mouse.move(box.x + 20, box.y + 12, { steps: 3 });
    check('magnifier shows while a finger is down in a measuring tool', await page.evaluate(() => !!CAD.state.aim && CAD.state.pts.length === 0));
    await page.mouse.up();
    check('point is taken where the finger lifts', await page.evaluate(() => !CAD.state.aim && CAD.state.pts.length === 1));
    await page.evaluate(() => { CAD.setTool('m_text'); });
    check('prompt card has a close button that leaves the tool', await page.evaluate(() => {
      const box = document.getElementById('cadResult'), x = box.querySelector('.cad-res-x');
      const shown = box.style.display !== 'none' && !!x; x.click();
      return shown && CAD.state.tool === 'pan' && box.style.display === 'none';
    }));
    check('Measure is the first bottom-bar button', await page.evaluate(() => document.querySelector('#cadBar button').textContent.trim() === 'Measure'));
  }

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close(); srv.close();
  if (fails.length) { console.log('\nCAD TESTS FAILED: ' + fails.join(', ')); process.exit(1); }
  console.log('\nALL CAD TESTS PASSED');
})().catch(e => { console.error('CAD test runner error:', e); process.exit(1); });
