/* PDF Tools — Manage pages: reorder, insert, rotate, extract, delete. */
(function (g) {
  'use strict';
  const P = g.PDFT, FS = P.FS, O = P.ops, V = P.viewer, { $, $$, esc, ic } = P;
  const M = P.manage = { open: null, gen: 0, items: [], sources: {}, sel: new Set(), dirty: false, blank: { size: 'same', land: false } };
  let scr = null, grid = null, io = null, seq = 1, drag = null, lp = 0;

  function build() {
    if (scr) return;
    scr = P.el('<div class="pt-screen" id="ptManage" hidden style="z-index:20">' +
      '<header class="pt-top"><button class="pt-ib" data-m="back" aria-label="Back">' + ic('back') + '</button><h1>Manage pages</h1><button class="pt-btn" data-m="done" style="margin-right:8px" disabled>Done</button></header>' +
      '<div class="pm-tip" id="pmTip">' + ic('info') + '<span>Long press to sort manually</span><button class="pt-ib" data-m="tip-x" style="width:30px;height:30px">' + ic('close') + '</button></div>' +
      '<div class="pm-head"><span id="pmCount">0 Selected</span><button data-m="all" id="pmAll">All <i class="pm-box">' + ic('check') + '</i></button></div>' +
      '<div class="pm-grid" id="pmGrid"></div>' +
      '<nav class="pv-bottom">' + [['insert', 'Insert', 'insert'], ['rotate', 'Rotate', 'rotate'], ['mirror', 'Mirror', 'mirror'], ['extract', 'Extract', 'extract'], ['delete', 'Delete', 'trash'], ['setup', 'Setup', 'gear']].map(b => '<button data-m="' + b[0] + '">' + ic(b[2]) + '<span>' + b[1] + '</span></button>').join('') + '</nav></div>');
    P.root().appendChild(scr);
    grid = $('#pmGrid');
    scr.addEventListener('click', onClick);
    grid.addEventListener('pointerdown', onDown);
    grid.addEventListener('pointermove', onMove);
    ['pointerup', 'pointercancel'].forEach(n => grid.addEventListener(n, onUp));
    grid.addEventListener('touchmove', e => { if (drag && e.cancelable) e.preventDefault(); }, { passive: false });
    grid.addEventListener('contextmenu', e => e.preventDefault());
  }

  M.open = async (file, src, opts) => {
    build(); opts = opts || {};
    const closing = M.close(true), gen = M.gen;
    await closing;
    if (gen !== M.gen) return;
    const opened = await P.run('Loading pages…', async () => {
      const own = !(V.file && V.file.id === file.id && V.doc);
      const doc = own ? await P.openPdf(src.bytes, { password: src.pw }) : V.doc;
      if (gen !== M.gen) { if (own) await doc.destroy(); return null; }
      return { doc, own };
    });
    if (!opened || gen !== M.gen) {
      if (opened && opened.own) await opened.doc.destroy();
      return;
    }
    M.sources = { main: { bytes: src.bytes, pw: src.pw, doc: opened.doc, own: opened.own } };
    M.items = Array.from({ length: opened.doc.numPages }, (_, idx) => ({ key: seq++, src: 'main', idx, rot: 0 }));
    M.file = file; M.sel = new Set(); M.dirty = false;
    if (V.file && V.file.id === file.id && V.pages.length && M.items[V.current()]) M.sel.add(M.items[V.current()].key);
    scr.hidden = false;
    M.backFn = P.pushBack(() => leave());
    render();
    const cur = grid.querySelector('.pm-card.sel'); if (cur) cur.scrollIntoView({ block: 'center' });
    if (opts.insert) insert();
  };
  M.close = async () => {
    M.gen++;
    if (!scr) return;
    onUp();
    if (M.previewClose) M.previewClose();
    if (io) { io.disconnect(); io = null; }
    for (const k in M.sources) { const s = M.sources[k]; if (s.own && s.doc) { try { s.doc.destroy(); } catch (e) {} } }
    M.items.forEach(it => { if (it.url) URL.revokeObjectURL(it.url); });
    M.sources = {}; M.items = []; M.sel.clear(); M.dirty = false; grid.innerHTML = '';
    P.dropBack(M.backFn); scr.hidden = true; M.file = null;
  };
  async function leave() {
    const gen = M.gen;
    if (M.dirty && !await P.confirm('Discard the changes to the pages?', 'Discard', true)) { if (gen === M.gen && !P.stack.includes(M.backFn)) P.stack.push(M.backFn); return; }
    if (gen === M.gen) M.close();
  }

  /* ---------- grid ---------- */
  function cardHtml(it, n) {
    const inner = it.blank ? '<div class="pm-blank" style="aspect-ratio:' + (it.blank[0] / it.blank[1]) + '"></div>' : it.image ? '<img src="' + it.url + '" alt="">' : '<canvas width="2" height="2"></canvas>';
    return '<div class="pm-card' + (M.sel.has(it.key) ? ' sel' : '') + '" data-key="' + it.key + '">' + inner + '<div class="pm-num">' + n + '</div><i class="pm-box">' + ic('check') + '</i><button class="pm-zoom" data-m="zoom" aria-label="Preview">' + ic('expand') + '</button></div>';
  }
  function render() {
    if (io) io.disconnect();
    grid.innerHTML = M.items.map((it, i) => cardHtml(it, i + 1)).join('');
    io = new IntersectionObserver(ents => ents.forEach(en => { if (en.isIntersecting) thumb(en.target); }), { root: grid, rootMargin: '300px' });
    $$('.pm-card', grid).forEach(c => { const it = itemOf(c); if (it.cv) paint(c, it); io.observe(c); });
    status();
  }
  const itemOf = card => M.items.find(it => it.key === +card.dataset.key);
  function paint(card, it) {
    const cv = card.querySelector('canvas'); if (!cv || !it.cv) return;
    cv.width = it.cv.width; cv.height = it.cv.height; cv.getContext('2d').drawImage(it.cv, 0, 0);
    const r = ((it.rot % 360) + 360) % 360;
    const flip = it.flipH ? ' scaleX(-1)' : '';
    cv.style.transform = (r ? 'rotate(' + r + 'deg)' + (r % 180 ? ' scale(' + Math.min(1, cv.height / cv.width, cv.width / cv.height).toFixed(3) + ')' : '') : '') + flip;
  }
  async function thumb(card) {
    const it = itemOf(card); if (!it || it.blank || it.image) return;
    if (it.cv) return paint(card, it);
    if (it.busy) return; it.busy = true;
    try {
      const s = M.sources[it.src], page = await s.doc.getPage(it.idx + 1), vp = page.getViewport({ scale: 1 });
      it.cv = await O.renderPage(page, 280 / vp.width, { maxPx: 4e5 });
      const c = grid.querySelector('.pm-card[data-key="' + it.key + '"]'); if (c) paint(c, it);
    } catch (e) {} finally { it.busy = false; }
  }
  function status() {
    $('#pmCount').textContent = M.sel.size + ' Selected';
    $('#pmAll').classList.toggle('on', M.sel.size === M.items.length && M.items.length > 0);
    scr.querySelector('[data-m=done]').disabled = !M.dirty;
    $$('.pm-card', grid).forEach((c, i) => { c.classList.toggle('sel', M.sel.has(+c.dataset.key)); c.querySelector('.pm-num').textContent = i + 1; });
  }
  const touch = () => { M.dirty = true; status(); };
  const chosen = () => M.items.filter(it => M.sel.has(it.key));

  /* ---------- long-press drag to reorder ---------- */
  function onDown(e) {
    const card = e.target.closest('.pm-card'); if (!card || e.target.closest('.pm-zoom')) return;
    clearTimeout(lp);
    const x = e.clientX, y = e.clientY, id = e.pointerId;
    drag = null; M.press = { x, y, card };
    lp = setTimeout(() => {
      if (!M.press || M.press.card !== card) return;
      const r = card.getBoundingClientRect(), ghost = card.cloneNode(true);
      const src = card.querySelector('canvas'), dst = ghost.querySelector('canvas'); if (src && dst) dst.getContext('2d').drawImage(src, 0, 0);
      ghost.className = 'pm-card pm-ghost'; ghost.style.cssText = 'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
      document.body.appendChild(ghost); card.classList.add('drag');
      drag = { card, ghost, dx: x - r.left, dy: y - r.top, moved: false };
      try { grid.setPointerCapture(id); } catch (er) {}
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch (er) {} }
    }, 430);
  }
  function onMove(e) {
    if (M.press && !drag && Math.hypot(e.clientX - M.press.x, e.clientY - M.press.y) > 9) { clearTimeout(lp); M.press = null; }
    if (!drag) return;
    drag.ghost.style.left = (e.clientX - drag.dx) + 'px'; drag.ghost.style.top = (e.clientY - drag.dy) + 'px';
    const gr = grid.getBoundingClientRect();
    if (e.clientY < gr.top + 50) grid.scrollTop -= 14; else if (e.clientY > gr.bottom - 50) grid.scrollTop += 14;
    const over = document.elementFromPoint(e.clientX, e.clientY), target = over && over.closest ? over.closest('.pm-card') : null;
    if (!target || target === drag.card || !grid.contains(target)) return;
    const cards = $$('.pm-card', grid), from = cards.indexOf(drag.card), to = cards.indexOf(target);
    grid.insertBefore(drag.card, from < to ? target.nextSibling : target);
    const [it] = M.items.splice(from, 1); M.items.splice(to, 0, it);
    drag.moved = true; touch();
  }
  function onUp() {
    clearTimeout(lp);
    if (drag) { drag.ghost.remove(); drag.card.classList.remove('drag'); M.justDragged = true; setTimeout(() => { M.justDragged = false; }, 60); drag = null; }
    M.press = null;
  }

  /* ---------- actions ---------- */
  async function insert() {
    const gen = M.gen, current = () => gen === M.gen && !!M.file;
    const v = await P.menu('Insert', [{ value: 'blank', label: 'Blank page', icon: 'page' }, { value: 'pdf', label: 'Pages from another PDF', icon: 'pdfFile' }, { value: 'image', label: 'Picture', icon: 'image' }]);
    if (!v || !current()) return;
    let at = M.items.length;
    M.items.forEach((it, i) => { if (M.sel.has(it.key)) at = i + 1; });
    const add = [];
    if (v === 'blank') {
      let size = O.SIZES[M.blank.size];
      if (!size) { const ref = M.items.find(it => it.src); if (ref) { const vp = (await M.sources[ref.src].doc.getPage(ref.idx + 1)).getViewport({ scale: 1 }); size = [vp.width, vp.height]; } else size = O.SIZES.a4; }
      if (M.blank.size !== 'same' && M.blank.land) size = [size[1], size[0]];
      add.push({ key: seq++, blank: size.slice() });
    } else if (v === 'pdf') {
      const fs = await P.chooseFile('pdf', { title: 'Insert pages from' }); if (!fs || !current()) return;
      const src = await P.source(fs[0]); if (!src || !current()) return;
      const ok = await P.run('Loading pages…', async () => {
        const key = 's' + (seq++), doc = await P.openPdf(src.bytes, { password: src.pw });
        if (!current()) { await doc.destroy(); return false; }
        M.sources[key] = { bytes: src.bytes, pw: src.pw, doc, own: true };
        for (let i = 0; i < doc.numPages; i++) add.push({ key: seq++, src: key, idx: i, rot: 0 });
        return true;
      });
      if (!ok) return;
    } else {
      const got = await P.pickFiles('image/*', true);
      for (const f of got) { if (!current()) break; try { const j = await O.toJpeg(f.bytes, f.type, 2400, 0.86); if (!current()) break; add.push({ key: seq++, image: j, url: URL.createObjectURL(new Blob([j.bytes], { type: 'image/jpeg' })) }); } catch (e) {} }
    }
    if (!current()) { add.forEach(it => { if (it.url) URL.revokeObjectURL(it.url); }); return; }
    if (!add.length) return;
    M.items.splice(at, 0, ...add);
    M.sel = new Set(add.map(a => a.key));
    M.dirty = true; render();
    const c = grid.querySelector('.pm-card[data-key="' + add[0].key + '"]'); if (c) c.scrollIntoView({ block: 'center' });
  }
  async function preview(it) {
    if (!it) return;
    if (M.previewClose) M.previewClose();
    const box = P.el('<div class="pm-preview"></div>'); scr.appendChild(box);
    const close = () => { P.dropBack(back); box.remove(); if (M.previewClose === close) M.previewClose = null; }, back = P.pushBack(close);
    M.previewClose = close;
    box.addEventListener('click', close);
    if (it.image) { box.innerHTML = '<img src="' + it.url + '" style="max-width:100%;max-height:100%">'; return; }
    if (it.blank) { box.innerHTML = '<div style="background:#fff;height:80%;aspect-ratio:' + (it.blank[0] / it.blank[1]) + '"></div>'; return; }
    try {
      const page = await M.sources[it.src].doc.getPage(it.idx + 1), vp = page.getViewport({ scale: 1 });
      const cv = await O.renderPage(page, Math.min(3, 1000 / vp.width), { maxPx: 3e6 });
      const r = ((it.rot % 360) + 360) % 360; const flip2 = it.flipH ? ' scaleX(-1)' : ''; cv.style.transform = (r ? 'rotate(' + r + 'deg)' + (r % 180 ? ' scale(' + Math.min(1, cv.width / cv.height).toFixed(3) + ')' : '') : '') + flip2;
      if (box.isConnected) box.appendChild(cv);
    } catch (e) { close(); }
  }
  function buildItems(list) { return list.map(it => it.blank ? { blank: it.blank } : it.image ? { image: it.image } : { src: it.src, idx: it.idx, rot: it.rot, flipH: it.flipH || false }); }
  async function onClick(e) {
    if (!M.file || !e.target.closest('#ptManage')) return;
    const gen = M.gen, file = M.file, current = () => gen === M.gen && M.file === file;
    const act = (e.target.closest('[data-m]') || {}).dataset, card = e.target.closest('.pm-card');
    if (act) {
      switch (act.m) {
        case 'back': leave(); return;
        case 'tip-x': $('#pmTip').style.display = 'none'; return;
        case 'all': if (M.sel.size === M.items.length) M.sel.clear(); else M.items.forEach(it => M.sel.add(it.key)); status(); return;
        case 'zoom': preview(itemOf(card)); return;
        case 'insert': insert(); return;
        case 'rotate': { const c = chosen(); if (!c.length) return P.toast('Select the pages to rotate.'); c.forEach(it => { if (it.src) it.rot = (it.rot + 90) % 360; else if (it.blank) it.blank.reverse(); }); M.dirty = true; render(); return; }
        case 'mirror': { const c = chosen(); if (!c.length) return P.toast('Select the pages to mirror.'); c.forEach(it => { if (it.src) it.flipH = !it.flipH; }); M.dirty = true; render(); return; }
        case 'delete': { const c = chosen(); if (!c.length) return P.toast('Select the pages to delete.'); if (c.length === M.items.length) return P.toast('A PDF needs at least one page.'); M.items = M.items.filter(it => !M.sel.has(it.key)); M.sel.clear(); M.dirty = true; render(); return; }
        case 'extract': {
          const c = chosen(); if (!c.length) return P.toast('Select the pages to extract.');
          const items = buildItems(c), sources = Object.assign({}, M.sources);
          const out = await P.run('Extracting…', async b => { const bytes = await O.build(items, sources, (t, f) => b.set(t, f)); return current() ? FS.write(P.baseName(file.name) + '_pages.pdf', bytes) : null; });
          if (out) P.toast(c.length + ' page' + (c.length === 1 ? '' : 's') + ' saved as "' + out.name + '"');
          return;
        }
        case 'setup': {
          const o = await P.options('New blank pages', [{ name: 'size', label: 'Size', opts: [['same', 'Same as document'], ['a4', 'A4'], ['letter', 'Letter'], ['a3', 'A3']], value: M.blank.size }, { name: 'land', label: 'Orientation', opts: [['0', 'Portrait'], ['1', 'Landscape']], value: M.blank.land ? '1' : '0' }], 'OK');
          if (o && current()) M.blank = { size: o.size, land: o.land === '1' };
          return;
        }
        case 'done': {
          if (!M.dirty) return M.close();
          const items = buildItems(M.items), sources = Object.assign({}, M.sources);
          const how = await P.dialog({ title: 'Save changes', cancelValue: null, text: 'Save over "' + file.name + '", or keep the original and save a copy?', buttons: [{ label: 'Cancel', value: null }, { label: 'Save a copy', value: 'copy' }, { label: 'Save', value: 'over', primary: true }] });
          if (!how || !current()) return;
          const out = await P.run('Saving…', async b => {
            if (!current()) return null;
            const bytes = await O.build(items, sources, (t, f) => b.set(t, f));
            return current() ? FS.write(how === 'over' ? file.name : P.baseName(file.name) + '_edited.pdf', bytes, how === 'over' ? { over: file } : undefined) : null;
          });
          if (!out) return;
          P.touchRecent(out);
          if (!current()) return;
          const wasOpen = V.file && V.file.id === file.id;
          await M.close();
          P.renderList();
          const ok = wasOpen ? await V.reload(out) : await V.open(out);
          if (ok) P.toast('Saved "' + out.name + '"');
          return;
        }
      }
      return;
    }
    if (card && !M.justDragged) { const k = +card.dataset.key; if (M.sel.has(k)) M.sel.delete(k); else M.sel.add(k); status(); }
  }
  M.insert = insert;
})(window);
