#!/usr/bin/env node
/*
 * End-to-end test for the DWG / DXF viewer (app/src/main/assets/www/cad-viewer.js).
 *
 * Serves the web assets over a local HTTP server (the Android shell serves the same
 * files from https://appassets.cce/www/), opens real drawings through the same entry
 * point the native hand-off uses (cadOpenArrayBuffer), then checks rendering, snapped
 * distance, picked / traced area, units, markups and the back button.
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
  await page.evaluate(() => { dismissSplash(); openCadViewer(); });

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
  // Block the viewer source fetch used to construct the worker, leaving script loads intact.
  const workerSource = route => route.request().resourceType() === 'fetch' ? route.abort() : route.continue();
  await page.route('**/cad-viewer.js', workerSource);
  let r;
  try {
    r = await openFixture('sample.dxf', 'dxf');
    check('opens on the main thread when worker setup fails', !!r && r.count === 4);
  } finally {
    await page.unroute('**/cad-viewer.js', workerSource);
  }
  r = await openFixture('sample.dxf', 'dxf');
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
  check('viewer opens full screen', await page.evaluate(() => viewerOpen() && document.getElementById('dwCadWrap').classList.contains('cad-solo')));
  await page.waitForTimeout(200);
  check('viewer page draws the open drawing', (await canvasInk()) > 50);
  await page.evaluate(() => { goBack(); });
  check('closing returns home with "Continue viewing"', await page.evaluate(() => !viewerOpen() &&
    document.getElementById('homeResume').classList.contains('show') && document.getElementById('homeResumeName').textContent === 'sample.dxf'));
  await page.route('https://appassets.cce/picked/*', route => route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'Access-Control-Allow-Origin': '*' }, body: fs.readFileSync(path.join(FIX, 'example_2018.dwg')) }));
  await page.evaluate(() => onCadFileReady('tok', 'from-whatsapp.dwg', 'dwg', 1, true));
  await page.waitForFunction(() => CAD.state.fileName === 'from-whatsapp.dwg', null, { timeout: 20000 });
  await page.waitForTimeout(250);
  check('file opened from another app lands in the viewer', await page.evaluate(() => viewerOpen() && CAD.state.fileName === 'from-whatsapp.dwg'));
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
  await page.evaluate(() => { CAD.setTool('m_line'); handleNativeBack(); });
  check('back leaves the active tool first', await page.evaluate(() => viewerOpen() && CAD.state.tool === 'pan'));
  await page.evaluate(() => { if (CAD.state.cat) handleNativeBack(); handleNativeBack(); });
  check('back then closes the viewer to the home screen', await page.evaluate(() => !viewerOpen() && dwState.mode === 'cad'));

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

  console.log('Viewer lifecycle and controls');
  const races = await page.evaluate(async () => {
    const bytes = await (await fetch('/fixtures/sample.dxf')).arrayBuffer();
    const superseded = cadOpenArrayBuffer(bytes, 'superseded.dxf', 'dxf');
    await new Promise(resolve => setTimeout(resolve, 5));
    const latest = cadOpenArrayBuffer(bytes, 'latest.dxf', 'dxf');
    const [old, current] = await Promise.all([superseded, latest]);
    const previous = CAD.state.fileName;
    const toCancel = cadOpenArrayBuffer(bytes, 'cancelled.dxf', 'dxf');
    await new Promise(resolve => setTimeout(resolve, 5));
    document.querySelector('#cadLoadingCancel').click();
    const cancelled = await toCancel;
    const toClose = cadOpenArrayBuffer(bytes, 'closed.dxf', 'dxf');
    await new Promise(resolve => setTimeout(resolve, 5));
    document.querySelector('.cad-x').click();
    const closed = await toClose;
    return { old, count: current?.count, previous, cancelled, closed,
      rendered: CAD.state.fileName, resumed: dwState.fileName, showing: viewerOpen(), busy: CAD.state.loading };
  });
  check('newest drawing wins when two opens overlap', races.old === null && races.count === 4 && races.previous === 'latest.dxf', JSON.stringify(races));
  check('Cancel and Close preserve the last successful drawing and clear the loading overlay',
    races.cancelled === null && races.closed === null && !races.busy && !races.showing && races.rendered === 'latest.dxf' && races.resumed === 'latest.dxf');
  await page.locator('#homeResume').click();
  await page.waitForFunction(() => CAD.state.W > 0);
  const view = await page.evaluate(() => {
    CAD.zoom(1.8);
    return { s: CAD.state.s, ox: CAD.state.ox, oy: CAD.state.oy, cx: CAD.state.cx, cy: CAD.state.cy };
  });
  await page.evaluate(() => { goBack(); openCadViewer(); });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  check('Continue viewing preserves zoom and position',
    await page.evaluate(view => Object.keys(view).every(key => CAD.state[key] === view[key]), view));

  const controls = await page.evaluate(() => {
    const P = (x, y) => { const point = CAD.toScreen(x, y); CAD.tap(point.x, point.y); };
    const V = CAD.state;
    CAD.fit();
    V.s *= 3;
    V.cx = 16000 - V.ox;
    V.cy = 1000 - V.oy;
    CAD.setTool('arclen');
    P(17000, 1000);
    const arc = V.lastResult;
    CAD.setTool('dimr'); P(17000, 1000);
    CAD.setTool('dimd'); P(17000, 1000);
    CAD.setTool('dimarc'); P(17000, 1000);
    CAD.setTool('dima'); P(14000, 3000); P(15000, 3000); P(15000, 4000);
    const dims = V.marks.slice(-4).map(m => m.t);
    const arcValue = V.marks.find(m => m.t === 'dimarc')?.arc;
    const radius = V.marks.find(m => m.t === 'dimr');
    const radiusValue = Math.hypot(radius.pts[0].x - radius.pts[1].x, radius.pts[0].y - radius.pts[1].y);
    CAD.setTool('m_pline'); P(14500, 2000); P(15000, 2600); P(15500, 3000); CAD.done();
    const poly = V.marks.at(-1).t === 'line' && V.marks.at(-1).pts.length === 3;
    for (const tool of ['m_arrow', 'm_rect', 'm_circle', 'm_cloud']) {
      CAD.setTool(tool); P(14300, 2300); P(15300, 3100);
    }
    const markups = V.marks.slice(-4).map(m => m.t);
    CAD.setTool('m_text'); P(14500, 2400);
    const pending = !!V.pend; handleNativeBack();
    const backedOut = !V.pend && document.querySelector('#cadText').style.display === 'none';
    CAD.setTool('m_num'); P(14900, 2200); P(15200, 2400); P(15600, 2500);
    const first = V.marks.find(m => m.t === 'num').pts[0];
    CAD.setTool('erase'); P(first.x, first.y);
    CAD.setTool('m_num'); P(15800, 2700);
    const numbers = V.marks.filter(m => m.t === 'num').map(m => m.text);
    const beforeDelete = V.marks.length;
    CAD.clearMarks();
    const deleted = V.marks.length === 0;
    CAD.topUndo();
    const restored = V.marks.length === beforeDelete;
    CAD.topRedo();
    const redone = V.marks.length === 0;
    return { arc, dims, arcValue, radiusValue, poly, markups, pending, backedOut, numbers, deleted, restored, redone };
  });
  check('Arc Length measures the circle circumference directly', controls.arc?.kind === 'arc' && near(controls.arc.value, 2 * Math.PI * 1000, 1e-7));
  check('radius, diameter, arc-length and angular dimensions create the right marks',
    controls.dims.join(',') === 'dimr,dimd,dimarc,dima' && near(controls.arcValue, 2 * Math.PI * 1000, 1e-7) && near(controls.radiusValue, 1000, 1e-7));
  check('polyline Done, arrow, rectangle, circle and revision cloud create marks',
    controls.poly && controls.markups.join(',') === 'arrow,rect,circle,cloud');
  check('Back dismisses a pending note, and numbering stays unique after erase',
    controls.pending && controls.backedOut && controls.numbers.join(',') === '2,3,4', JSON.stringify(controls.numbers));
  check('Delete all, Undo and Redo work on the current layout', controls.deleted && controls.restored && controls.redone);

  const panels = await page.evaluate(() => {
    CAD.setTool('pan');
    CAD.toggleFind();
    document.querySelector('#cadFindInput').value = 'slab';
    const match = CAD.find('slab');
    CAD.toggleLayers();
    const highlightCleared = !CAD.state.findMark;
    CAD.allLayers(false);
    const noMatch = document.querySelector('#cadFindCount').textContent === 'No match';
    CAD.layPrev();
    const restored = document.querySelector('#cadFindCount').textContent === '1 / 1';
    CAD.toggleFind();
    const restoredHighlight = !!CAD.state.findMark;
    handleNativeBack();
    const closed = document.querySelector('#cadFind').style.display === 'none' && !CAD.state.findMark && viewerOpen();
    return { match, highlightCleared, noMatch, restored, restoredHighlight, closed };
  });
  check('Find, layer visibility, Layer Previous and Back keep results in sync',
    panels.match === 1 && panels.highlightCleared && panels.noMatch && panels.restored && panels.restoredHighlight && panels.closed, JSON.stringify(panels));

  const drafts = await page.evaluate(async () => {
    const text = await (await fetch('/fixtures/sample.dxf')).text();
    const enc = new TextEncoder(), name = 'same-name.dxf';
    localStorage.setItem('cce_cad_marks:' + name, JSON.stringify([{ t: 'text', text: 'Original file note', pts: [{ x: 0, y: 0 }], l: 0 }]));
    localStorage.setItem('cce_cad_units:' + name, 'cm');
    await cadOpenArrayBuffer(enc.encode(text).buffer, name, 'dxf');
    const first = { marks: CAD.state.marks.length, units: CAD.state.unit };
    await cadOpenArrayBuffer(enc.encode(text.replace('SLAB S1', 'REVISED S2')).buffer, name, 'dxf');
    const second = { marks: CAD.state.marks.length, units: CAD.state.unit };
    await cadOpenArrayBuffer(enc.encode(text).buffer, name, 'dxf');
    const reopen = { marks: CAD.state.marks.length, units: CAD.state.unit };
    const declared = await cadOpenArrayBuffer(enc.encode(text.replace('$INSUNITS\n70\n4', '$INSUNITS\n70\n14')).buffer, 'decimeters.dxf', 'dxf');
    const units = document.querySelector('#cadUnits2').value;
    return { first, second, reopen, declared, units };
  });
  check('legacy markups and unit choices migrate and reopen, without leaking to a different drawing of the same name',
    drafts.first.marks === 1 && drafts.first.units === 'cm' && drafts.second.marks === 0 && drafts.second.units === 'mm'
    && drafts.reopen.marks === 1 && drafts.reopen.units === 'cm', JSON.stringify(drafts));
  check('the units control can display a decimeter drawing without changing its scale',
    drafts.declared?.unitFromFile && drafts.units === 'dm', JSON.stringify(drafts.declared));

  const exportInfo = await page.evaluate(() => {
    let saved;
    window.Android = { saveImage(body, name) { saved = { name, magic: atob(body).slice(1, 4) }; } };
    CAD.saveImage();
    delete window.Android;
    return saved;
  });
  check('native export hands Android a PNG and the drawing basename', exportInfo?.magic === 'PNG' && exportInfo.name === 'decimeters');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#cadTop [data-act=save]').click()
  ]);
  const png = fs.readFileSync(await download.path());
  const imageSize = await page.evaluate(() => [CAD.state.canvas.width, CAD.state.canvas.height]);
  check('Save image downloads a PNG at the current canvas resolution',
    download.suggestedFilename() === 'decimeters.png' && png.subarray(1, 4).toString() === 'PNG'
    && png.readUInt32BE(16) === imageSize[0] && png.readUInt32BE(20) === imageSize[1]);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await page.evaluate(() => CAD.setTool('dist1'));
  await tapWorld(10000, 0); const distance = await tapWorld(15000, 0);
  await page.locator('#cadCopy').click();
  check('Copy writes the formatted measurement to the clipboard', distance?.kind === 'dist'
    && /dm/.test(await page.evaluate(() => navigator.clipboard.readText())));


  const stage = await page.locator('#cadCanvas').boundingBox();
  const x = stage.x + stage.width / 2, y = stage.y + stage.height / 2;
  await page.evaluate(() => CAD.setTool('m_free'));
  await page.mouse.move(x - 25, y);
  await page.mouse.down();
  await page.mouse.move(x + 25, y + 20);
  await page.mouse.up();
  check('Sketch records a short drag with one pointer move',
    await page.evaluate(() => CAD.state.marks.at(-1)?.t === 'line' && CAD.state.marks.at(-1).pts.length === 2));
  const initialScale = await page.evaluate(() => { CAD.setTool('zoomwin'); return CAD.state.s; });
  await page.mouse.move(x - 45, y - 45);
  await page.mouse.down();
  await page.mouse.move(x + 45, y + 45);
  await page.mouse.up();
  check('Zoom window completes even with one pointer move',
    await page.evaluate(scale => CAD.state.s > scale * 2 && CAD.state.tool === 'pan', initialScale));
  const beforePan = await page.evaluate(() => CAD.state.cx);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y, { steps: 2 });
  await page.mouse.up();
  check('Pan moves the drawing without changing the active tool',
    await page.evaluate(cx => CAD.state.cx < cx && CAD.state.tool === 'pan', beforePan));
  await page.locator('#cadTop [data-act=fit]').click();
  check('Zoom extents returns the full drawing to the viewport',
    await page.evaluate(scale => CAD.state.fitted && CAD.state.s < scale * 1.05, initialScale));

  console.log('Sheet measurements and geometry');
  const sheet = await page.evaluate(() => {
    const P = (x, y) => { const point = CAD.toScreen(x, y); CAD.tap(point.x, point.y); return CAD.state.lastResult; };
    const L = (x1, y1, x2, y2) => ({ t: 'L', layer: '0', aci: 7, a: { x: x1, y: y1 }, b: { x: x2, y: y2 } });
    const model = [L(0, 0, 10000, 0), { t: 'C', layer: '0', aci: 7, c: { x: 4500, y: 2000 }, r: 600 }];
    const vp = { layer: '0', aci: 7, c: { x: 200, y: 150 }, w: 200, h: 100, vc: { x: 5000, y: 0 }, tg: { x: 0, y: 0 }, vh: 10000, tw: 0, ok: true, frozen: [] };
    const paper = [L(180, 166, 220, 166)];
    CAD.state.model = { layers: { 0: { aci: 7 } }, blocks: {}, ms: model,
      layouts: [{ name: 'Model', ents: model }, { name: 'Plan <west> & notes', ents: paper, vps: [vp] }] };
    CAD.setLayout(1);
    CAD.openCat('layout');
    const label = document.querySelector('[data-lay="1"] span');
    const literal = label.textContent === 'Plan <west> & notes' && !label.firstElementChild;
    CAD.openCat('layout');
    CAD.setUnit('mm', false);
    CAD.setTool('dist');
    P(150, 150); const measured = P(250, 150);
    P(80, 100); const sameRegion = CAD.state.pts.length === 2;
    const message = document.querySelector('#cadResMain').textContent;
    CAD.setTool('coord'); const coord = P(250, 150);
    CAD.setTool('info'); const sheetLine = P(200, 166);
    CAD.setTool('pick'); const circle = P(195, 170), areaLabel = document.querySelector('#cadResMain').textContent;
    vp.tw = Math.PI / 2;
    vp.vc = { x: 0, y: 5000 };
    CAD.setLayout(1);
    CAD.setTool('info'); const rotated = P(200, 140);
    return { measured, sameRegion, message, coord, sheetLine, circle, areaLabel, rotated, literal };
  });
  check('sheet measurements use viewport scale and reject points across coordinate spaces',
    sheet.measured?.kind === 'dist' && sheet.sameRegion && /10,000 mm/.test(sheet.message), JSON.stringify(sheet));
  check('viewport point IDs use model coordinates while paper entities keep paper units',
    near(sheet.coord?.x, 10000, 1e-8) && near(sheet.coord?.y, 0, 1e-8) && /Length 40 mm/.test(sheet.sheetLine?.detail || ''), JSON.stringify(sheet));
  check('sheet layout names render as text and picked viewport areas use the squared scale',
    sheet.literal && sheet.circle?.kind === 'area' && /1,130,973\.4 mm²/.test(sheet.areaLabel), sheet.areaLabel);
  check('Entity reports a rotated viewport line in its model axes',
    /Angle 0°/.test(sheet.rotated?.detail || '') && /ΔX 10,000 mm · ΔY 0 mm/.test(sheet.rotated.detail), sheet.rotated?.detail);
  const geometry = await page.evaluate(() => {
    const loop = coords => ({ v: coords.map(([x, y]) => ({ x, y, b: 0 })) });
    const hatch = { t: 'H', layer: '0', aci: 7, solid: true,
      loops: [loop([[0, 0], [10, 0], [10, 10], [0, 10]]), loop([[4, 4], [6, 4], [6, 6], [4, 6]])] };
    const point = { t: 'O', layer: '0', aci: 7, p: { x: 12, y: 9 } };
    const ents = [hatch, point];
    CAD.state.model = { layers: { 0: { aci: 7 } }, blocks: {}, ms: ents, layouts: [{ name: 'Model', ents }] };
    CAD.setLayout(0);
    CAD.setTool('pick');
    const pick = (x, y) => { const p = CAD.toScreen(x, y); CAD.tap(p.x, p.y); return CAD.state.lastResult; };
    const ring = pick(2, 2), hole = pick(5, 5);
    CAD.setTool('info'); const marker = pick(12, 9);
    CAD.snapshotJpeg(); // Draw synchronously before sampling the fill.
    const canvas = CAD.state.canvas, ctx = canvas.getContext('2d'), dpr = CAD.state.dpr;
    const pixel = (x, y) => { const p = CAD.toScreen(x, y); return ctx.getImageData(Math.round(p.x*dpr), Math.round(p.y*dpr), 1, 1).data[0]; };
    const ink = pixel(2, 2), empty = pixel(5, 5);
    const o = 1000000000;
    const area = CAD._t.flatAreaPerim([o, o, o+100, o, o+100, o+100, o, o+100], true);
    return { ring, hole, marker, ink, empty, area };
  });
  check('solid hatch holes render empty and are excluded from area picks',
    near(geometry.ring?.value, 96, 1e-9) && near(geometry.ring?.perim, 48, 1e-9)
    && geometry.hole === null && geometry.ink > 200 && geometry.empty < 10, JSON.stringify(geometry));
  check('point entities are visible and identifiable, and traced area remains stable far from the origin',
    geometry.marker?.title.startsWith('Point') && geometry.area.area === 10000, JSON.stringify(geometry));

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close(); srv.close();
  if (fails.length) { console.log('\nCAD TESTS FAILED: ' + fails.join(', ')); process.exit(1); }
  console.log('\nALL CAD TESTS PASSED');
})().catch(e => { console.error('CAD test runner error:', e); process.exit(1); });
