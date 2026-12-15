#!/usr/bin/env node
/*
 * End-to-end test for PDF Tools (app/src/main/assets/www/pdf/*.js).
 * Runs the real page in headless Chromium with the in-memory file store (no Android
 * bridge) and checks the document operations plus the main screens: list, viewer,
 * view modes, search, edit (annotate / edit text / add text / sign), manage pages.
 *
 * Run locally:  node tests/pdf.test.cjs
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
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
function serve() {
  return new Promise(res => {
    const srv = http.createServer((req, rsp) => {
      const file = path.resolve(WWW, decodeURIComponent(req.url.split('?')[0]).slice(1) || 'index.html');
      if (!file.startsWith(WWW) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { rsp.writeHead(404); rsp.end(); return; }
      rsp.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(rsp);
    });
    srv.listen(0, '127.0.0.1', () => res(srv));
  });
}

let failed = 0, passed = 0;
function ok(cond, name, extra) { if (cond) { passed++; console.log('  ok   ' + name); } else { failed++; console.log('  FAIL ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); } }

(async () => {
  const srv = await serve();
  const origin = 'http://127.0.0.1:' + srv.address().port;
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ executablePath: chromiumPath() });
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });

  await page.goto(origin + '/index.html');
  await page.waitForFunction(() => window.PDFT && PDFT.manage && window.dismissSplash, null, { timeout: 15000 });
  await page.evaluate(() => dismissSplash());
  // The home screen's "Open a file" button was removed (dec72a5); the shared picker it
  // called still exists, so give it a test-only button (a real click = user activation).
  await page.evaluate(() => {
    const b = document.createElement('button');
    b.id = 'testSharedPicker'; b.textContent = 'Shared picker'; b.onclick = () => pickWorkspaceFile();
    b.style.cssText = 'position:fixed;top:0;left:0;z-index:2147483647';
    document.body.appendChild(b);
  });

  console.log('Workspace hand-off');
  const pdf = Buffer.from(await page.evaluate(async () => Array.from(await PDFT.ops.textToPdf('Site plan', {}))));
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.click('#testSharedPicker')
  ]);
  await picker.setFiles({ name: 'site-plan.PDF', mimeType: 'application/pdf', buffer: pdf });
  await page.waitForFunction(() => PDFT.viewer.file?.name === 'site-plan.PDF');
  ok(await page.evaluate(() => PDFT.isOpen() && !viewerOpen() && document.querySelector('#home').inert), 'the shared picker routes a PDF into PDF Tools');
  await page.evaluate(() => { handleNativeBack(); handleNativeBack(); });
  ok(await page.evaluate(() => !PDFT.isOpen() && !document.querySelector('#home').inert), 'Back returns from the PDF viewer to the workspace');

  await page.route('https://appassets.cce/picked/pdf-token', route => route.fulfill({
    contentType: 'application/pdf', headers: { 'Access-Control-Allow-Origin': '*' }, body: pdf
  }));
  await page.evaluate(() => onPdfFileReady('pdf-token', 'received.pdf'));
  ok(await page.evaluate(() => PDFT.viewer.file?.name === 'received.pdf'), 'Android hand-off routes a PDF to the document viewer');
  await page.evaluate(() => PDFT.close());

  const [drawingPicker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.click('#testSharedPicker')
  ]);
  await drawingPicker.setFiles(path.resolve(__dirname, 'fixtures/sample.dxf'));
  await page.waitForFunction(() => viewerOpen() && dwState.fileName === 'sample.dxf');
  ok(await page.evaluate(() => !PDFT.isOpen()), 'the same picker routes DXF to the CAD viewer');
  await page.evaluate(() => closeCadViewer());
  await page.evaluate(() => document.getElementById('testSharedPicker').remove());

  await page.getByRole('button', { name: /PDF Tools/ }).click();
  ok(await page.evaluate(() => PDFT.isOpen() && !viewerOpen()), 'the home card opens the PDF workspace');
  await page.evaluate(() => PDFT.close());

  console.log('Document operations');
  const r = await page.evaluate(async () => {
    const P = PDFT, O = P.ops, out = {};
    await P.libs();
    out.range = O.parseRange('1-3, 5,8-', 9).join(',');
    try { O.parseRange('12', 5); } catch (e) { out.rangeErr = true; }
    const a = await O.textToPdf('Site report\n\n' + 'Concrete poured for slab S1. '.repeat(60) + '\n\nاردو متن یہاں ہے', { title: 'Daily Report' });
    const b = await O.textToPdf('line\n'.repeat(130), {});
    out.aPages = await O.pageCount(a); out.bPages = await O.pageCount(b);
    const m = await O.merge([{ bytes: a }, { bytes: b }]); out.merged = await O.pageCount(m);
    out.extract = await O.pageCount(await O.extract(m, [0, 2]));
    const sp = await O.split(m, [[0], [1, 2]]); out.split = [await O.pageCount(sp[0]), await O.pageCount(sp[1])];
    const lk = await O.lock(a, 's3cret'); out.locked = await O.isLocked(lk); out.plain = await O.isLocked(a);
    try { await O.unlock(lk, 'bad'); } catch (e) { out.badPw = e.message; }
    out.unlocked = !(await O.isLocked(await O.unlock(lk, 's3cret')));
    const imgs = await O.pdfToImages(a, { scale: 1.2 }); out.imgs = imgs.length; out.imgW = imgs[0].w;
    const li = await O.pdfToLongImage(m, {}); out.long = li.pages + '/' + li.total; out.longH = li.h;
    const ip = await O.imagesToPdf([{ bytes: imgs[0].bytes, type: 'image/jpeg' }, { bytes: imgs[0].bytes, type: 'image/jpeg' }], { page: 'a4' }); out.imgPdf = await O.pageCount(ip);
    const cp = await O.compress(ip, 'high'); out.cBefore = cp.before; out.cAfter = cp.after; out.cPages = await O.pageCount(cp.bytes);
    const dx = await O.pdfToDocx(a); out.docxZip = dx[0] === 0x50 && dx[1] === 0x4b;
    const box = await O.docxToHtml(dx); out.docHtml = box.textContent.includes('Daily Report');
    const back = await O.docxToPdf(dx); const d = await P.openPdf(back); out.backText = await O.pageText(await d.getPage(1)); d.destroy();
    out.build = await O.pageCount(await O.build([{ src: 'a', idx: 0, rot: 90 }, { blank: [595, 842] }, { src: 'b', idx: 1 }, { image: imgs[0].bytes }], { a: { bytes: a }, b: { bytes: b } }));
    const numberedSource = await PDFLib.PDFDocument.create();
    for (const rotation of [0, 0, 90, 180, 270]) {
      const p = numberedSource.addPage([320, 440]);
      p.setCropBox(30, 40, 230, 340); p.setRotation(PDFLib.degrees(rotation));
    }
    const nb = await numberedSource.save();
    const numbered = await P.openPdf(await O.numberPages(nb, { range: '5, 2-4, 3', start: 8, align: 'right' }));
    out.footers = [];
    for (let i = 1; i <= numbered.numPages; i++) {
      const p = await numbered.getPage(i), vp = p.getViewport({ scale: 1 });
      const item = (await p.getTextContent()).items.find(it => it.str);
      const tr = item && pdfjsLib.Util.transform(vp.transform, item.transform);
      out.footers.push(item ? { text: item.str, right: vp.width - tr[4] - item.width, bottom: vp.height - tr[5], horizontal: Math.abs(tr[1]) < 0.01 && tr[0] > 0 } : null);
    }
    await numbered.destroy();
    return out;
  });
  ok(r.range === '0,1,2,4,7,8' && r.rangeErr, 'page ranges parse and reject out-of-range', r.range);
  ok(r.aPages >= 1 && r.bPages >= 3, 'text to PDF paginates', [r.aPages, r.bPages]);
  ok(r.merged === r.aPages + r.bPages && r.extract === 2 && r.split[0] === 1 && r.split[1] === 2, 'merge / extract / split', r);
  ok(r.locked && !r.plain && /not correct/.test(r.badPw || '') && r.unlocked, 'lock, wrong password, unlock', r);
  ok(r.imgs === r.aPages && r.imgW > 600 && r.long === r.merged + '/' + r.merged && r.longH > 2000, 'PDF to images and long image', r);
  ok(r.imgPdf === 2 && r.cAfter < r.cBefore && r.cPages === 2, 'image to PDF and compress', [r.cBefore, r.cAfter]);
  ok(r.docxZip && r.docHtml && /Daily Report/.test(r.backText) && /Concrete poured/.test(r.backText), 'PDF → Word → PDF keeps the text', r.backText && r.backText.slice(0, 60));
  ok(r.build === 4, 'rebuild with rotate / blank / image pages', r.build);
  ok(r.footers[0] === null && r.footers.slice(1).every((f, i) => f && f.text === String(8 + i) && Math.abs(f.right - 18) < 0.05 && Math.abs(f.bottom - 18) < 0.05 && f.horizontal), 'numbers selected pages at the visible footer on cropped and rotated pages', r.footers);

  console.log('Documents list');
  await page.evaluate(async () => {
    openPdfTools();
    const P = PDFT, O = P.ops, L = PDFLib, d = await L.PDFDocument.create(), f = await d.embedFont(L.StandardFonts.HelveticaBold), n = await d.embedFont(L.StandardFonts.Helvetica);
    for (let i = 1; i <= 6; i++) {
      const p = d.addPage([595, 842]);
      p.drawText('Welcome to', { x: 170, y: 520, size: 40, font: f }); p.drawText('Site Report ' + i, { x: 170, y: 470, size: 40, font: f });
      p.drawText('All-in-one document reader', { x: 180, y: 430, size: 16, font: n });
      for (let k = 0; k < 8; k++) p.drawText('Line ' + k + ' about concrete and rebar for page ' + i + '.', { x: 60, y: 360 - k * 20, size: 12, font: n });
    }
    await P.FS.write('Demo PDF.pdf', await d.save());
    await P.FS.write('Notes.pdf', await O.textToPdf('Hello notes', {}));
    await P.FS.write('Repair Works.docx', O.makeDocx([{ text: 'Pending Site Repair Works', size: 20, bold: true }, { text: 'Block A needs plaster repair.', size: 11 }]));
    await P.refresh();
  });
  ok(await page.locator('#ptList .pt-item').count() === 5, 'the two imports and three test documents are listed');
  await page.click('.pt-bar [data-act=filter]'); await page.click('.pt-menu-item:has-text("Word only")');
  ok(await page.locator('#ptList .pt-item').count() === 1, 'Word filter');
  await page.click('.pt-bar [data-act=filter]'); await page.click('.pt-menu-item:has-text("All documents")');
  await page.click('.pt-item:has-text("Notes.pdf") [data-act=item-menu]'); await page.click('.pt-menu-item:has-text("Favorite")');
  await page.click('.pt-nav [data-tab=fav]');
  ok(await page.locator('#ptList .pt-item').count() === 1, 'favorite shows in the Favorite tab');
  await page.click('.pt-nav [data-tab=tools]');
  ok(await page.locator('#ptToolsTab .pt-tool').count() === 22 && await page.locator('#ptToolsTab [data-tool=numberpages]').isVisible(), 'all tools shown, including Page numbers');
  await page.click('.pt-nav [data-tab=home]');

  console.log('Viewer');
  await page.click('.pt-item:has-text("Demo PDF.pdf") .pt-name');
  await page.waitForSelector('#ptViewer:not([hidden]) .pv-page canvas', { timeout: 20000 });
  ok(await page.evaluate(() => PDFT.viewer.pages.length) === 6, 'six pages laid out');
  await page.click('#pvBottom [data-a=tools]');
  await page.click('[data-k=numberpages]');
  await page.fill('#ptNumberRange', '2-3');
  await page.fill('#ptNumberStart', '15');
  await page.click('button:has-text("Save numbered copy")');
  await page.waitForFunction(() => PDFT.FS.cache.some(f => f.name === 'Demo PDF_numbered.pdf'));
  ok(await page.evaluate(() => PDFT.viewer.file.name === 'Demo PDF.pdf' && PDFT.FS.cache.some(f => f.name === 'Demo PDF.pdf')), 'viewer saves a numbered copy alongside the source');
  await page.evaluate(() => PDFT.viewer.goTo(2));
  await page.click('#pvBottom [data-a=viewmode]'); await page.click('[data-bg=night]'); await page.click('[data-d=h]');
  ok(await page.evaluate(() => PDFT.viewer.current()) === 2, 'reading direction preserves page 3');
  ok(await page.evaluate(() => PDFT.viewer.stage.classList.contains('bg-night') && PDFT.viewer.scroll.classList.contains('h')), 'night background + horizontal reading');
  await page.click('[data-d=v]'); await page.click('[data-bg=orig]'); await page.click('[data-t=reflow]');
  await page.waitForFunction(() => /Site Report 6/.test((document.querySelector('.pv-reflow') || {}).textContent || ''), null, { timeout: 15000 });
  ok(true, 'reflow shows the text of every page');
  await page.click('[data-t=reflow]'); await page.evaluate(() => PDFT.back());
  await page.click('#pvTop [data-a=search]'); await page.fill('#pvSearch', 'rebar');
  await page.waitForFunction(() => /\/48$/.test(document.querySelector('#pvCount').textContent), null, { timeout: 15000 });
  ok(await page.locator('.pv-hit').count() > 0, 'search finds and marks 48 matches');
  await page.click('[data-a=s-x]');
  await page.evaluate(() => { PDFT.viewer.setZoom(2); });
  ok(await page.evaluate(() => PDFT.viewer.pages[0].el.offsetWidth) > 700, 'zoom enlarges the page');
  await page.evaluate(() => { PDFT.viewer.setZoom(1); PDFT.viewer.goTo(0); PDFT.viewer.scroll.scrollTop = 0; });
  await page.waitForTimeout(500);

  console.log('Editor formatting regressions');
  await page.evaluate(async () => {
    await PDFT.edit.enter('edit');
    PDFT.edit.objs = ['serif', 'mono'].map((fam, i) => ({
      id: 900 + i, type: 'text', page: 0, text: 'Font preview', fam, x: 40, w: 160,
      y0: 70 + i * 30, size: 14, lh: 18, color: '#ef4444', align: 'right'
    }));
    PDFT.edit.setTool('edittext');
  });
  const typography = await page.evaluate(() => Array.from(document.querySelectorAll('.pe-obj')).map(el => {
    const s = getComputedStyle(el);
    return { font: s.fontFamily, color: s.color, align: s.textAlign };
  }));
  ok(typography.length === 2 && typography.every(s => s.color === 'rgb(239, 68, 68)' && s.align === 'right') &&
    /Times New Roman/.test(typography[0].font) && /Courier New/.test(typography[1].font),
    'serif and monospace previews retain their font, colour and alignment', typography);
  await page.evaluate(() => { PDFT.edit.exit(); PDFT.edit.enter('edit'); });
  await page.waitForSelector('.pe-block');
  await page.locator('.pe-block').first().click();
  await page.evaluate(() => { PDFT.edit.editing.ta.dataset.focusProbe = '1'; });
  await page.setViewportSize({ width: 360, height: 620 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  const focusedAfterResize = await page.evaluate(() => {
    const ta = document.querySelector('.pe-ta[data-focus-probe="1"]');
    return !!ta && document.activeElement === ta && getComputedStyle(ta).pointerEvents === 'auto';
  });
  ok(focusedAfterResize, 'keyboard-sized viewport resize retains a tappable, focused text editor');
  await page.setViewportSize({ width: 360, height: 780 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  await page.click('#peSub [data-color="#ef4444"]');
  await page.evaluate(() => PDFT.edit.closeEditor());
  const formatting = await page.evaluate(async () => {
    const E = PDFT.edit, out = { objects: E.objs.length, dirty: E.dirty(), color: E.objs[0] && E.objs[0].color };
    const bytes = await E.apply(), d = await PDFT.openPdf(bytes);
    try {
      const c = await PDFT.ops.renderPage(await d.getPage(1), 1);
      const pixels = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      out.red = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 150 && pixels[i + 1] < 130 && pixels[i + 2] < 130) out.red++;
    } finally { await d.destroy(); }
    E.exit(); return out;
  });
  ok(formatting.objects === 1 && formatting.dirty && formatting.color === '#ef4444' && formatting.red > 30,
    'format-only text edit is retained and rendered red in the saved PDF', formatting);

  console.log('Edit mode');
  await page.click('#pvBottom [data-a=edit]');
  await page.waitForFunction(() => PDFT.edit.active && Array.isArray(PDFT.edit.lineArr[0]), null, { timeout: 15000 });
  const box = await page.locator('.pv-page').first().boundingBox(), k = box.width / 595, at = (x, y) => [box.x + x * k, box.y + y * k];
  const drag = async (a, b) => { await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move(...b, { steps: 5 }); await page.mouse.up(); };
  await drag(at(175, 842 - 535), at(380, 842 - 535));
  await page.click('#peRow [data-k=ul]'); await drag(at(62, 842 - 364), at(300, 842 - 364));
  await page.click('#peRow [data-k=ink]'); await drag(at(100, 600), at(300, 640));
  let objs = await page.evaluate(() => PDFT.edit.objs.map(o => o.type + (o.kind || '')));
  ok(objs.join() === 'markhl,markul,ink', 'highlight, underline and drawing added', objs);
  ok(await page.evaluate(() => { const m = PDFT.edit.objs[0].rects[0]; return m.x > 165 && m.x < 180 && m.w > 150 && m.h > 30; }), 'highlight snaps to the text line');
  await page.click('#peTop [data-e=undo]');
  ok(await page.evaluate(() => PDFT.edit.objs.length) === 2, 'undo');
  await page.click('#peTop [data-e=redo]');
  await page.click('.pe-tabs [data-tab=edit]');
  await page.waitForSelector('.pe-block');
  await page.locator('.pe-block').nth(1).click(); await page.waitForSelector('.pe-ta');
  ok(await page.inputValue('.pe-ta') === 'All-in-one document reader', 'tapping a block opens its text', await page.inputValue('.pe-ta'));
  await page.fill('.pe-ta', 'Edited subtitle'); await page.evaluate(() => PDFT.edit.closeEditor());
  await page.click('#peRow [data-k=addtext]'); await page.mouse.click(...at(100, 660)); await page.waitForSelector('.pe-ta');
  await page.keyboard.type('Checked by QA'); await page.evaluate(() => PDFT.edit.closeEditor());
  await page.click('.pe-tabs [data-tab=sign]'); await page.click('[data-k=addsig]'); await page.waitForSelector('.pe-pad'); await page.waitForTimeout(250);
  const pad = await page.locator('.pe-pad').boundingBox();
  await page.mouse.move(pad.x + 30, pad.y + 100); await page.mouse.down();
  for (let i = 0; i < 20; i++) await page.mouse.move(pad.x + 30 + i * 10, pad.y + 100 + Math.sin(i / 2) * 40);
  await page.mouse.up();
  await page.click('.pt-dlg-btns button.primary');
  await page.waitForFunction(() => PDFT.edit.objs.some(o => o.type === 'image' && o.sig), null, { timeout: 8000 });
  objs = await page.evaluate(() => PDFT.edit.objs.map(o => o.type + (o.kind || '')));
  ok(objs.join() === 'markhl,markul,ink,text,text,image', 'text edit, new text and signature added', objs);
  await page.click('#peTop [data-e=done]'); await page.click('.pt-dlg-btns button:has-text("Save a copy")');
  await page.waitForFunction(() => PDFT.viewer.file && /_edited/.test(PDFT.viewer.file.name) && !PDFT.edit.active && PDFT.viewer.pages.length === 6, null, { timeout: 30000 });
  const txt = await page.evaluate(async () => PDFT.ops.pageText(await PDFT.viewer.doc.getPage(1)));
  ok(/Edited subtitle/.test(txt) && /Checked by QA/.test(txt), 'saved copy contains the edited and the new text', txt.slice(0, 120));
  ok(await page.evaluate(() => PDFT.FS.cache.some(f => f.name === 'Demo PDF.pdf')), 'original file kept');

  console.log('Manage pages');
  await page.click('#pvBottom [data-a=manage]');
  await page.waitForSelector('#ptManage:not([hidden]) .pm-card');
  ok(await page.locator('.pm-card').count() === 6, 'six page cards');
  await page.click('#ptManage [data-m=rotate]');                       // page 1 is pre-selected
  await page.click('.pm-card:nth-child(1)'); await page.click('.pm-card:nth-child(3)'); await page.click('#ptManage [data-m=delete]');
  const c1 = await page.locator('.pm-card').nth(0).boundingBox(), c4 = await page.locator('.pm-card').nth(3).boundingBox();
  await page.mouse.move(c1.x + 40, c1.y + 60); await page.mouse.down(); await page.waitForTimeout(650); await page.mouse.move(c4.x + 40, c4.y + 60, { steps: 8 }); await page.mouse.up();
  const order = await page.evaluate(() => PDFT.manage.items.map(i => i.idx + ':' + i.rot).join(' '));
  ok(order === '1:0 3:0 4:0 0:90 5:0', 'rotate, delete and long-press reorder', order);
  await page.click('#ptManage [data-m=done]'); await page.click('.pt-dlg-btns button.primary');
  await page.waitForFunction(() => document.querySelector('#ptManage').hidden && PDFT.viewer.pages.length === 5, null, { timeout: 30000 });
  const first = await page.evaluate(async () => PDFT.ops.pageText(await PDFT.viewer.doc.getPage(1)));
  ok(/Site Report 2/.test(first), 'saved file starts with the old page 2', first.slice(0, 40));
  await page.evaluate(() => PDFT.viewer.goTo(3));
  await page.waitForFunction(() => PDFT.viewer.pages[3].known && PDFT.viewer.pages[3].canvas, null, { timeout: 15000 });
  ok(await page.evaluate(() => PDFT.viewer.pages[3].w > PDFT.viewer.pages[3].h), 'rotated page is landscape');

  console.log('Large PDFs and render recovery');
  const largeOpen = await page.evaluate(async () => {
    const P = PDFT, d = await PDFLib.PDFDocument.create();
    for (let i = 0; i < 200; i++) d.addPage(i === 1 ? [842, 595] : [595, 842]);
    const bytes = await d.save(), original = P.openPdf;
    let requests = 0;
    P.openPdf = async (...args) => {
      const doc = await original(...args), getPage = doc.getPage.bind(doc);
      doc.getPage = i => { requests++; return getPage(i); };
      return doc;
    };
    try {
      const ok = await P.viewer.open({ id: 'large-regression', name: 'Large test.pdf', kind: 'pdf', transient: true, bytes });
      return { ok, requests, count: P.viewer.pages.length };
    } finally { P.openPdf = original; }
  });
  ok(largeOpen.ok && largeOpen.count === 200 && largeOpen.requests === 1,
    '200-page PDF opens after reading metadata for only its first page', largeOpen);
  await page.waitForSelector('#ptViewer:not([hidden]) .pv-page canvas', { timeout: 15000 });
  await page.evaluate(() => PDFT.viewer.goTo(1));
  await page.waitForFunction(() => PDFT.viewer.pages[1].known && PDFT.viewer.pages[1].canvas, null, { timeout: 15000 });
  ok(await page.evaluate(() => PDFT.viewer.pages[1].w === 842 && PDFT.viewer.pages[1].h === 595),
    'lazy loading preserves mixed portrait and landscape page sizes');
  await page.evaluate(async () => {
    const P = PDFT, d = await PDFLib.PDFDocument.create(); d.addPage([595, 842]);
    const original = P.ops.renderPage;
    P.ops.renderPage = async (...args) => { P.ops.renderPage = original; throw new Error('Simulated one-time render error'); };
    await P.viewer.open({ id: 'render-regression', name: 'Retry test.pdf', kind: 'pdf', transient: true, bytes: await d.save() });
  });
  await page.waitForSelector('.pv-error [data-a=retry-page]', { timeout: 15000 });
  await page.click('.pv-error [data-a=retry-page]');
  await page.waitForSelector('#ptViewer .pv-page canvas', { timeout: 15000 });
  ok(await page.locator('.pv-error').count() === 0, 'render failure shows Retry and recovers without reopening the PDF');

  console.log('Lock / unlock / full view');
  await page.evaluate(async () => {
    const P = PDFT, L = PDFLib, d = await L.PDFDocument.create();
    for (let i = 0; i < 3; i++) d.addPage([400, 560]);
    await P.FS.write('Secret.pdf', await d.save()); await P.refresh();
  });
  // Lock → Replace keeps a single file and locks it
  await page.evaluate(async () => {
    const P = PDFT, f = P.FS.cache.find(x => x.name === 'Secret.pdf');
    P.tool('lock', f);
    for (let i = 0; i < 60 && !document.querySelector('.pt-dlg [data-k=a]'); i++) await new Promise(r => setTimeout(r, 60));
    document.querySelector('[data-k=a]').value = 'pw1234'; document.querySelector('[data-k=b]').value = 'pw1234';
    [...document.querySelectorAll('.pt-dlg-btns button')].find(b => b.textContent === 'Lock').click();
    for (let i = 0; i < 80 && ![...document.querySelectorAll('.pt-dlg-btns button')].some(b => b.textContent === 'Replace'); i++) await new Promise(r => setTimeout(r, 60));
    [...document.querySelectorAll('.pt-dlg-btns button')].find(b => b.textContent === 'Replace').click();
    for (let i = 0; i < 80; i++) { await new Promise(r => setTimeout(r, 80)); const g = P.FS.cache.find(x => x.name === 'Secret.pdf'); if (g && await P.ops.isLocked(await P.FS.read(g))) break; }
  });
  const lockState = await page.evaluate(async () => {
    const P = PDFT, names = P.FS.cache.map(f => f.name), g = P.FS.cache.find(x => x.name === 'Secret.pdf');
    return { hasCopy: names.some(n => /_locked/.test(n)), locked: await P.ops.isLocked(await P.FS.read(g)) };
  });
  ok(!lockState.hasCopy && lockState.locked, 'Lock → Replace locks the original without making a copy', lockState);
  // Reopening a locked PDF shows the password prompt above the busy overlay (no endless spinner)
  await page.evaluate(() => { const f = PDFT.FS.cache.find(x => x.name === 'Secret.pdf'); PDFT.openFile(f); });
  await page.waitForFunction(() => document.querySelector('.pt-dlg-wrap .pt-input[type=password]'), null, { timeout: 15000 });
  const zOK = await page.evaluate(() => { const d = document.querySelector('.pt-dlg-wrap'), b = document.getElementById('ptBusy'); return +getComputedStyle(d).zIndex > +getComputedStyle(b).zIndex; });
  ok(zOK, 'password prompt sits above the "Opening…" overlay');
  await page.fill('.pt-dlg-wrap .pt-input[type=password]', 'pw1234');
  await page.click('.pt-dlg-btns button.primary');
  await page.waitForFunction(() => !document.getElementById('ptViewer').hidden && PDFT.viewer.pages.length === 3, null, { timeout: 20000 });
  ok(true, 'locked PDF opens with the right password');
  // Full view hides the bars
  await page.click('#pvTop [data-a=full]');
  await page.waitForFunction(() => PDFT.viewer.full, null, { timeout: 4000 });
  ok(await page.evaluate(() => getComputedStyle(document.getElementById('pvTop')).display === 'none' && getComputedStyle(document.getElementById('pvBottom')).display === 'none' && getComputedStyle(document.getElementById('pvExitFull')).display !== 'none'), 'full view hides top and bottom bars and shows the exit button');
  await page.click('#pvExitFull');
  ok(await page.evaluate(() => !PDFT.viewer.full && getComputedStyle(document.getElementById('pvTop')).display !== 'none'), 'exit button restores the bars');

  console.log('Word');
  await page.evaluate(() => PDFT.back());
  ok(await page.evaluate(() => PDFT.isOpen() && !PDFT.viewer.file), 'Back from render recovery returns to the document list');
  await page.click('.pt-nav [data-tab=home]');
  await page.click('.pt-item:has-text("Repair Works.docx") .pt-name');
  await page.waitForSelector('.pv-doc');
  ok(/Pending Site Repair Works/.test(await page.textContent('.pv-doc')), 'Word file opens');
  await page.click('#pvBottom [data-a=topdf]');
  await page.waitForFunction(() => PDFT.FS.cache.some(f => f.name === 'Repair Works.pdf'), null, { timeout: 30000 });
  ok(true, 'Word to PDF saved next to it');
  await page.evaluate(() => PDFT.back());
  await page.evaluate(() => handleNativeBack());
  ok(await page.evaluate(() => !PDFT.isOpen()), 'Back closes PDF Tools');

  ok(errors.length === 0, 'no page errors', errors.slice(0, 5));
  await browser.close(); srv.close();
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  if (failed) process.exit(1);
  console.log('ALL PDF TESTS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
