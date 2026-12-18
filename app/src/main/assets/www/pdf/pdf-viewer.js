/* PDF Tools — document viewer: continuous / page-by-page reading, zoom, search, view modes, Word view. */
(function (g) {
  'use strict';
  const P = g.PDFT, FS = P.FS, O = P.ops, { $, $$, esc, ic } = P;
  const V = P.viewer = { file: null, doc: null, pages: [], zoom: 1, gen: 0, kind: 'pdf', layoutHooks: [], visibleHooks: [] };
  let built = false, stage, scroll, pagesEl, io = null, chipT = 0, searchTimer = 0, tapTimer = 0;

  function build() {
    if (built) return; built = true;
    const scr = P.el('<div class="pt-screen" id="ptViewer" hidden style="z-index:10">' +
      '<header class="pt-top pv-top" id="pvTop"><button class="pt-ib" data-a="back" aria-label="Back">' + ic('back') + '</button><h1 id="pvName"></h1>' +
        '<button class="pt-ib" data-a="toword" aria-label="PDF to Word">' + ic('toWord') + '</button><button class="pt-ib" data-a="rot" aria-label="Rotate screen">' + ic('rotScreen') + '</button>' +
        '<button class="pt-ib" data-a="search" aria-label="Search text">' + ic('search') + '</button>' +
        '<button class="pt-ib" data-a="full" aria-label="Full screen">' + ic('expand') + '</button>' +
        '<button class="pt-ib" data-a="more" aria-label="More">' + ic('more') + '</button></header>' +
      '<header class="pt-top pv-top" id="peTop" hidden><button class="pt-ib" data-e="x" aria-label="Close editing">' + ic('close') + '</button><h1></h1>' +
        '<button class="pt-ib" data-e="undo" aria-label="Undo" disabled>' + ic('undo') + '</button><button class="pt-ib" data-e="redo" aria-label="Redo" disabled>' + ic('redo') + '</button>' +
        '<button class="pt-btn" data-e="done" style="margin:0 8px">Done</button></header>' +
      '<div class="pt-searchbar" id="pvSearchBar" hidden><input id="pvSearch" type="search" placeholder="Find in document" autocomplete="off"><span class="pt-count" id="pvCount"></span>' +
        '<button class="pt-ib" data-a="s-prev">' + ic('up') + '</button><button class="pt-ib" data-a="s-next">' + ic('down') + '</button><button class="pt-ib" data-a="s-x">' + ic('close') + '</button></div>' +
      '<div class="pv-stage" id="pvStage"><div class="pv-scroll v" id="pvScroll"><div class="pv-pages" id="pvPages"></div></div><div class="pv-chip fade" id="pvChip"></div>' +
        '<button class="pv-exitfull" id="pvExitFull" data-a="full" aria-label="Exit full screen">' + ic('expand') + '</button></div>' +
      '<div id="peBar" hidden></div>' +
      '<nav class="pv-bottom" id="pvBottom"></nav></div>');
    P.root().appendChild(scr);
    stage = V.stage = $('#pvStage'); scroll = V.scroll = $('#pvScroll'); pagesEl = $('#pvPages');
    scr.addEventListener('click', onClick);
    scroll.addEventListener('scroll', onScroll, { passive: true });
    bindZoom();
    $('#pvSearch').addEventListener('input', e => {
      clearTimeout(searchTimer); V.searchTok = (V.searchTok || 0) + 1;
      const q = e.target.value.trim();
      V.search = null; $('#pvCount').textContent = q ? '…' : ''; drawHits();
      if (q) searchTimer = setTimeout(() => runSearch(q), 260);
    });
    $('#pvSearch').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); stepSearch(1); } });
    g.addEventListener('resize', () => { if (V.file && !$('#ptViewer').hidden && V.kind === 'pdf') layout(true); });
  }

  /* ---------- open / close ---------- */
  V.open = async (file, opts) => {
    opts = opts || {};
    P.open && !P.isOpen() && (P.root().hidden = false);
    build();
    const closing = V.close(true), gen = V.gen;
    await closing;
    if (gen !== V.gen) return false;
    const opened = await P.run('Opening…', async () => {
      const bytes = await FS.read(file), kind = file.kind === 'word' ? 'word' : 'pdf';
      if (gen !== V.gen) return null;
      if (kind === 'word') return { bytes, kind, doc: null, pages: [], pw: '', docBox: await O.docxToHtml(bytes) };
      const doc = await P.openPdf(bytes);
      let pages;
      try {
        if (gen !== V.gen) { await doc.destroy(); return null; }
        const first = await doc.getPage(1), vp = first.getViewport({ scale: 1 });
        // Show the first page immediately; resolve other page sizes only as needed.
        pages = Array.from({ length: doc.numPages }, (_, i) => ({
          w: vp.width, h: vp.height, k: 1, ck: 0, canvas: null, vis: false,
          known: i === 0, pageTask: i === 0 ? Promise.resolve(first) : null
        }));
      } catch (e) { await doc.destroy(); if (gen !== V.gen) return null; throw e; }
      return { bytes, kind, doc, pages, pw: doc._pw || '', docBox: null };
    }).catch(() => null);
    // A slower open must never replace a newer document or resurrect a closed viewer.
    if (!opened || gen !== V.gen) {
      if (opened && opened.doc) await opened.doc.destroy();
      return false;
    }
    Object.assign(V, opened); V.file = file;
    $('#ptViewer').hidden = false;
    V.backFn = P.pushBack(() => V.close());
    $('#pvName').textContent = file.name;
    const m = P.meta().view;
    stage.className = 'pv-stage bg-' + m.bg;
    FS.keepScreenOn(!!m.keep);
    V.zoom = 1; V.lineCache = {}; V.search = null; V.reflow = false;
    $$('[data-a=toword],[data-a=search]', $('#pvTop')).forEach(b => { b.hidden = V.kind !== 'pdf'; });
    $('#pvChip').classList.add('fade');
    renderBottom();
    if (V.kind === 'word') {
      scroll.style.display = 'none';
      const d = P.el('<div class="pv-doc"></div>'); d.appendChild(V.docBox); stage.appendChild(d);
      if (!V.docBox.textContent.trim() && !V.docBox.querySelector('img')) d.innerHTML = '<p style="color:#888;text-align:center;margin-top:40px">This document has no text to show.</p>';
      return true;
    }
    scroll.style.display = '';
    pagesEl.innerHTML = V.pages.map((p, i) => '<div class="pv-slot" data-i="' + i + '"><div class="pv-page"></div></div>').join('');
    $$('.pv-slot', pagesEl).forEach((s, i) => { V.pages[i].slot = s; V.pages[i].el = s.firstElementChild; });
    io = new IntersectionObserver(ents => { if (gen !== V.gen) return; ents.forEach(en => { const p = V.pages[+en.target.dataset.i]; if (p) p.vis = en.isIntersecting; }); pump(); V.visibleHooks.forEach(f => f()); }, { root: scroll, rootMargin: '70% 70%' });
    V.pages.forEach(p => io.observe(p.slot));
    layout(false); scroll.scrollTop = 0; scroll.scrollLeft = 0;
    showChip();
    if (opts.edit) await P.edit.enter(opts.edit);
    return true;
  };
  V.close = async silent => {
    if (!built) return;
    if (P.edit && P.edit.active) P.edit.exit(true);
    V.gen++;
    clearTimeout(tapTimer);
    if (io) { io.disconnect(); io = null; }
    clearTimeout(detailTimer);
    V.pages.forEach(p => { if (p.task) { try { p.task.cancel(); } catch (e) {} } if (p.dtask) { try { p.dtask.cancel(); } catch (e) {} } });
    V.pages = []; pagesEl.innerHTML = '';
    $$('.pv-doc,.pv-reflow', stage).forEach(n => n.remove());
    if (V.doc) { try { V.doc.destroy(); } catch (e) {} V.doc = null; }
    V.bytes = null; V.docBox = null; V.lineCache = {}; V.pw = '';
    closeSearch();
    if (V.full) { V.full = false; $('#ptViewer').classList.remove('pv-full'); if (V.fullBack) { P.dropBack(V.fullBack); V.fullBack = null; } }
    if (V.backFn) { P.dropBack(V.backFn); V.backFn = null; }
    if (V.file) { FS.keepScreenOn(true); if (V.land) { V.land = false; FS.orientation('auto'); } }
    V.file = null;
    $('#ptViewer').hidden = true;
    if (!silent) P.renderList();
  };
  /** Reopen after the file changed on disk (edit / manage saved). */
  V.reload = async file => { const page = V.current(); const ok = await V.open(file || V.file); if (ok && V.kind === 'pdf') V.goTo(Math.min(page, V.pages.length - 1)); return ok; };

  function renderBottom() {
    const b = (a, label, icon, dis) => '<button data-a="' + a + '"' + (dis ? ' disabled' : '') + '>' + ic(icon) + '<span>' + label + '</span></button>';
    $('#pvBottom').innerHTML = V.kind === 'word'
      ? b('viewmode', 'View mode', 'view') + b('topdf', 'To PDF', 'toPdf') + b('share', 'Share', 'share')
      : b('viewmode', 'View mode', 'view') + b('edit', 'Edit', 'edit') + b('manage', 'Manage', 'manage') + b('share', 'Share', 'share') + b('tools', 'Tools', 'tools');
  }

  /* ---------- layout & rendering ---------- */
  const snapMode = () => { const m = P.meta().view; return m.dir === 'h' || m.pbp; };
  function layout(keep) {
    if (!V.pages.length) return;
    const W = stage.clientWidth, Hs = stage.clientHeight, m = P.meta().view, contain = snapMode();
    const cur = keep ? V.current() : 0, slot0 = keep && V.pages[cur].slot;
    const frac = slot0 ? (m.dir === 'h' ? (scroll.scrollLeft - slot0.offsetLeft) / Math.max(1, slot0.offsetWidth) : (scroll.scrollTop - slot0.offsetTop) / Math.max(1, slot0.offsetHeight)) : 0;
    scroll.className = 'pv-scroll ' + (m.dir === 'h' ? 'h' : 'v') + (contain && V.zoom <= 1.01 ? ' snap' : '');
    for (const p of V.pages) {
      const base = contain ? Math.min(W / p.w, Hs / p.h) : W / p.w;
      p.k = base * V.zoom;
      const cw = Math.round(p.w * p.k), ch = Math.round(p.h * p.k);
      p.el.style.width = cw + 'px'; p.el.style.height = ch + 'px';
      p.slot.style.width = Math.max(W, cw) + 'px'; p.slot.style.height = (contain ? Math.max(Hs, ch) : ch) + 'px';
    }
    if (slot0) { if (m.dir === 'h') scroll.scrollLeft = slot0.offsetLeft + frac * slot0.offsetWidth; else scroll.scrollTop = slot0.offsetTop + frac * slot0.offsetHeight; }
    V.pages.forEach(placeDetail);
    V.layoutHooks.forEach(f => f());
    drawHits();
    pump();
    scheduleDetail();
  }
  V.layout = layout;
  V.current = () => {
    if (!V.pages.length) return 0;
    const h = P.meta().view.dir === 'h', mid = h ? scroll.scrollLeft + stage.clientWidth / 2 : scroll.scrollTop + stage.clientHeight / 2;
    let best = 0;
    for (let i = 0; i < V.pages.length; i++) { const s = V.pages[i].slot, a = h ? s.offsetLeft : s.offsetTop; if (a <= mid) best = i; else break; }
    return best;
  };
  V.goTo = i => { const p = V.pages[P.clamp(i, 0, V.pages.length - 1)]; if (!p) return; if (P.meta().view.dir === 'h') scroll.scrollLeft = p.slot.offsetLeft; else scroll.scrollTop = p.slot.offsetTop; showChip(); };
  function showChip() {
    const c = $('#pvChip'); if (!V.pages.length) { c.classList.add('fade'); return; }
    c.textContent = (V.current() + 1) + ' / ' + V.pages.length; c.classList.remove('fade');
    clearTimeout(chipT); chipT = setTimeout(() => c.classList.add('fade'), 1600);
  }
  function onScroll() { showChip(); scheduleDetail(); }

  /* ---------- full view (hide the bars) ---------- */
  V.fullscreen = on => {
    on = on == null ? !V.full : !!on;
    if (on === !!V.full) return;
    V.full = on;
    $('#ptViewer').classList.toggle('pv-full', on);
    if (on) { if (!$('#pvSearchBar').hidden) closeSearch(); V.fullBack = P.pushBack(() => V.fullscreen(false)); showChip(); }
    else if (V.fullBack) { P.dropBack(V.fullBack); V.fullBack = null; }
    if (V.pages.length) requestAnimationFrame(() => layout(true));
  };

  const BASE_PX = 7e6, DPR = () => Math.min(g.devicePixelRatio || 1, 2.5);
  /* A page canvas needs redrawing when the zoom moved more than 3 %, except when it is
     already at the BASE_PX size cap and would still be capped: then the sharp detail
     copy below covers the screen and a full-page redraw gains nothing. */
  const stale = p => Math.abs(p.ck - p.k) > p.k * 0.03 && !(p.capped && p.w * p.h * (p.k * DPR()) ** 2 > BASE_PX);
  let pumping = false;
  async function pump() {
    if (pumping || !V.doc) return; pumping = true;
    const gen = V.gen;
    try {
      for (;;) {
        if (gen !== V.gen) return;
        const cur = V.current(); let pick = -1, bestD = 1e9;
        V.pages.forEach((p, i) => { if (p.vis && ((!p.canvas && !p.failed) || stale(p))) { const d = Math.abs(i - cur) + (p.canvas ? 0.5 : 0); if (d < bestD) { bestD = d; pick = i; } } });
        if (pick < 0) break;
        const p = V.pages[pick]; let k = p.k;
        try {
          const page = await V.page(pick), dpr = DPR();
          if (gen !== V.gen || !page) return;
          k = p.k;
          const c = await O.renderPage(page, k * dpr, { maxPx: BASE_PX, onTask: t => { p.task = t; } });
          if (gen !== V.gen) return;
          if (p.canvas) p.canvas.remove();
          p.canvas = c; p.ck = k; p.failed = false; p.el.insertBefore(c, p.el.firstChild);
          p.capped = c.width < Math.floor(p.w * k * dpr) - 2;
          scheduleDetail(0);
          if (p.error) { p.error.remove(); p.error = null; }
        } catch (e) {
          if (gen !== V.gen) return;
          p.ck = k; p.failed = true;
          if (!p.error) {
            p.error = P.el('<div class="pv-error"><span>This page could not be displayed.</span><button data-a="retry-page" data-i="' + pick + '">Retry</button></div>');
            p.el.appendChild(p.error);
          }
        }
        p.task = null;
      }
      // free pages far from view
      const cur = V.current(), have = V.pages.map((p, i) => i).filter(i => V.pages[i].canvas && !V.pages[i].vis).sort((a, b) => Math.abs(b - cur) - Math.abs(a - cur));
      while (have.length > 4) { const p = V.pages[have.shift()]; p.canvas.width = p.canvas.height = 1; p.canvas.remove(); p.canvas = null; p.ck = 0; }
    } finally {
      pumping = false;
      // A new document may have become visible while the old render was cancelling.
      if (gen !== V.gen && V.doc) pump();
    }
  }
  /* ---------- deep zoom: a sharp copy of just the part of the page on screen ----------
     The whole-page canvas is capped at BASE_PX pixels, so past a few times zoom it is
     stretched and blurry. Once scrolling or zooming settles, the visible part of each
     page is rendered again at full screen resolution into a canvas laid over it. */
  let detailTimer = 0;
  const blurry = p => p.vis && p.canvas && p.canvas.width < p.w * p.k * DPR() * 0.85;
  function scheduleDetail(ms) {
    clearTimeout(detailTimer); detailTimer = 0;
    if (V.pages.some(p => p.detail || blurry(p))) detailTimer = setTimeout(renderDetail, ms == null ? 140 : ms);
  }
  function dropDetail(p) {
    if (p.dtask) { try { p.dtask.cancel(); } catch (e) {} p.dtask = null; }
    if (p.detail) { p.detail.width = p.detail.height = 1; p.detail.remove(); p.detail = null; }
  }
  function placeDetail(p) {
    const d = p.detail, r = p.drect; if (!d) return;
    const W = p.w * p.k, H = p.h * p.k;
    d.style.left = r[0] * W + 'px'; d.style.top = r[1] * H + 'px';
    d.style.width = (r[2] - r[0]) * W + 'px'; d.style.height = (r[3] - r[1]) * H + 'px';
  }
  async function renderDetail() {
    if (!V.doc || V.kind !== 'pdf') return;
    const gen = V.gen, tok = (V.detailTok = (V.detailTok || 0) + 1), dpr = DPR();
    for (let i = 0; i < V.pages.length; i++) {
      if (gen !== V.gen || tok !== V.detailTok) return;
      const p = V.pages[i]; if (!p.el) continue;
      const sr = stage.getBoundingClientRect(), er = p.el.getBoundingClientRect();
      const x0 = Math.max(er.left, sr.left) - er.left, y0 = Math.max(er.top, sr.top) - er.top;
      const x1 = Math.min(er.right, sr.right) - er.left, y1 = Math.min(er.bottom, sr.bottom) - er.top;
      if (V.reflow || !blurry(p) || x1 - x0 < 2 || y1 - y0 < 2) { if (p.detail) dropDetail(p); continue; }
      const L = Math.floor(x0 * dpr), T = Math.floor(y0 * dpr), R = Math.ceil(x1 * dpr), B = Math.ceil(y1 * dpr);
      const W = p.w * p.k, H = p.h * p.k, rect = [L / dpr / W, T / dpr / H, R / dpr / W, B / dpr / H];
      if (p.detail && p.dk === p.k && p.drect.every((v, j) => Math.abs(v - rect[j]) < 1e-9)) continue;
      if (p.dtask) { try { p.dtask.cancel(); } catch (e) {} p.dtask = null; }
      const k = p.k;
      try {
        const page = await V.page(i);
        if (!page || gen !== V.gen || tok !== V.detailTok) return;
        if (p.k !== k || p.w * k !== W || p.h * k !== H) { scheduleDetail(0); return; }   // page moved while loading
        const c = document.createElement('canvas'); c.className = 'pv-detail'; c.width = R - L; c.height = B - T;
        const ctx = c.getContext('2d', { alpha: false }); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        const task = page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: k * dpr }), transform: [1, 0, 0, 1, -L, -T], background: '#ffffff' });
        p.dtask = task;
        await task.promise;
        if (p.dtask === task) p.dtask = null;
        if (gen !== V.gen || tok !== V.detailTok || p.k !== k) { c.width = c.height = 1; return; }
        if (p.detail) { p.detail.width = p.detail.height = 1; p.detail.remove(); }
        p.detail = c; p.dk = k; p.drect = rect; placeDetail(p);
        p.el.insertBefore(c, p.canvas ? p.canvas.nextSibling : p.el.firstChild);
      } catch (e) { if (gen !== V.gen || tok !== V.detailTok) return; }
    }
  }
  V.page = i => {
    const p = V.pages[i], doc = V.doc, gen = V.gen;
    if (!p || !doc) return Promise.resolve(null);
    if (p.pageTask) return p.pageTask;
    const task = doc.getPage(i + 1).then(page => {
      if (gen !== V.gen || V.pages[i] !== p) return null;
      const vp = page.getViewport({ scale: 1 }), changed = p.w !== vp.width || p.h !== vp.height;
      p.w = vp.width; p.h = vp.height; p.known = true;
      if (changed) layout(true);
      return page;
    }).catch(e => { if (p.pageTask === task) p.pageTask = null; throw e; });
    return (p.pageTask = task);
  };
  V.lines = i => {
    const cache = V.lineCache;
    if (cache[i]) return cache[i];
    const task = V.page(i).then(pg => pg ? O.pageLines(pg, true) : [])
      .catch(e => { if (cache[i] === task) delete cache[i]; throw e; });
    return (cache[i] = task);
  };

  /* ---------- zoom (pinch, double tap, ctrl+wheel) ----------
     No fixed cap: up to 1000x, the deepest zoom pdf.js still draws accurately (screen
     coordinates stay within float precision), and lower only when the stacked pages
     would grow past ~15 million CSS px, where the browser can no longer lay out or
     scroll them. A one-page drawing on a phone reaches the full 1000x. */
  const ZOOM_MAX = 1000, LAYOUT_MAX_PX = 15e6;
  V.maxZoom = () => {
    const ext = Math.max(scroll.scrollWidth || 0, scroll.scrollHeight || 0) / V.zoom;
    return Math.max(6, Math.min(ZOOM_MAX, LAYOUT_MAX_PX / Math.max(1, ext)));
  };
  V.setZoom = (z, cx, cy) => {
    z = P.clamp(z, 1, V.maxZoom()); if (Math.abs(z - V.zoom) < 0.001) return;
    const r = stage.getBoundingClientRect(); cx = cx == null ? r.width / 2 : cx - r.left; cy = cy == null ? r.height / 2 : cy - r.top;
    const k = z / V.zoom, sx = (scroll.scrollLeft + cx) * k - cx, sy = (scroll.scrollTop + cy) * k - cy;
    V.zoom = z; layout(false);
    scroll.scrollLeft = sx; scroll.scrollTop = sy;
  };
  function bindZoom() {
    let pin = null, lastTap = 0, lastXY = null, lastGen = -1;
    const two = e => { const a = e.touches[0], b = e.touches[1]; return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }; };
    scroll.addEventListener('touchstart', e => {
      if (e.touches.length === 2 && V.kind === 'pdf' && !V.reflow) {
        if (P.edit && P.edit.active) P.edit.cancelGesture();
        const t = two(e), r = stage.getBoundingClientRect();
        pin = { d0: t.d, x0: t.x - r.left, y0: t.y - r.top, sl: scroll.scrollLeft, st: scroll.scrollTop, k: 1, dx: 0, dy: 0, max: V.maxZoom() };
        scroll.style.overflow = 'hidden'; scroll.scrollLeft = pin.sl; scroll.scrollTop = pin.st;
        e.preventDefault();
      }
    }, { passive: false });
    scroll.addEventListener('touchmove', e => {
      if (!pin || e.touches.length < 2) return;
      if (e.cancelable) e.preventDefault();
      const t = two(e), r = stage.getBoundingClientRect();
      pin.k = P.clamp(t.d / pin.d0, 1 / V.zoom, pin.max / V.zoom); pin.dx = t.x - r.left - pin.x0; pin.dy = t.y - r.top - pin.y0;
      const cx = pin.sl + pin.x0, cy = pin.st + pin.y0;
      pagesEl.style.transform = 'translate(' + (cx * (1 - pin.k) + pin.dx) + 'px,' + (cy * (1 - pin.k) + pin.dy) + 'px) scale(' + pin.k + ')';
    }, { passive: false });
    const end = e => {
      if (!pin || (e.touches && e.touches.length >= 2)) return;
      const p = pin; pin = null;
      pagesEl.style.transform = ''; scroll.style.overflow = '';
      const sx = (p.sl + p.x0) * p.k - p.x0 - p.dx, sy = (p.st + p.y0) * p.k - p.y0 - p.dy;
      V.zoom = P.clamp(V.zoom * p.k, 1, p.max); layout(false);
      scroll.scrollLeft = Math.max(0, sx); scroll.scrollTop = Math.max(0, sy);
      lastTap = 0;
    };
    scroll.addEventListener('touchend', end); scroll.addEventListener('touchcancel', end);
    scroll.addEventListener('click', e => {
      if (V.kind !== 'pdf' || (P.edit && P.edit.active)) return;
      const now = Date.now(), gen = V.gen;
      clearTimeout(tapTimer);
      if (gen === lastGen && now - lastTap < 320 && lastXY && Math.hypot(e.clientX - lastXY[0], e.clientY - lastXY[1]) < 40) { V.setZoom(V.zoom > 1.05 ? 1 : 2.2, e.clientX, e.clientY); lastTap = 0; }
      else { lastGen = gen; lastTap = now; lastXY = [e.clientX, e.clientY]; tapTimer = setTimeout(() => { if (gen === V.gen && !(P.edit && P.edit.active)) V.fullscreen(); }, 280); }
    });
    scroll.addEventListener('wheel', e => { if (!e.ctrlKey || V.kind !== 'pdf') return; e.preventDefault(); V.setZoom(V.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY); }, { passive: false });
  }

  /* ---------- search ---------- */
  function openSearch() {
    $('#pvSearchBar').hidden = false; V.searchBack = P.pushBack(closeSearch);
    setTimeout(() => $('#pvSearch').focus(), 50); layout(true);
  }
  function closeSearch() {
    clearTimeout(searchTimer); V.searchTok = (V.searchTok || 0) + 1;
    $('#pvSearchBar').hidden = true; $('#pvSearch').value = ''; $('#pvCount').textContent = '';
    V.search = null; P.dropBack(V.searchBack); drawHits(); if (V.pages.length) layout(true);
  }
  async function runSearch(q) {
    q = q.trim().toLowerCase();
    const gen = V.gen, tok = (V.searchTok = (V.searchTok || 0) + 1);
    if (!q) { V.search = null; $('#pvCount').textContent = ''; drawHits(); return; }
    const hits = [];
    $('#pvCount').textContent = '…';
    try {
      for (let i = 0; i < V.pages.length && hits.length < 2000; i++) {
        const lines = await V.lines(i);
        if (gen !== V.gen || tok !== V.searchTok) return;
        for (const l of lines) {
          const t = l.text.toLowerCase(); let at = 0;
          while (hits.length < 2000) { const j = t.indexOf(q, at); if (j < 0) break; hits.push({ page: i, x: l.x + l.w * j / t.length, y: l.y, w: Math.max(4, l.w * q.length / t.length), h: l.h }); at = j + q.length; }
          if (hits.length === 2000) break;
        }
        if (i % 10 === 9) await P.sleep(0);
      }
      if (gen !== V.gen || tok !== V.searchTok) return;
      const cur = V.current(); let idx = hits.findIndex(h => h.page >= cur); if (idx < 0) idx = 0;
      V.search = { q, hits, idx };
      drawHits(); if (hits.length) showHit();
      $('#pvCount').textContent = hits.length ? (idx + 1) + '/' + hits.length : '0';
    } catch (e) {
      if (gen !== V.gen || tok !== V.searchTok) return;
      V.search = null; $('#pvCount').textContent = ''; drawHits();
      P.toast('Could not search this document. Please try again.');
    }
  }

  function stepSearch(d) {
    const s = V.search; if (!s || !s.hits.length) return;
    s.idx = (s.idx + d + s.hits.length) % s.hits.length;
    $('#pvCount').textContent = (s.idx + 1) + '/' + s.hits.length; drawHits(); showHit();
  }
  function showHit() {
    const s = V.search, h = s.hits[s.idx], p = V.pages[h.page]; if (!p) return;
    if (P.meta().view.dir === 'h') scroll.scrollLeft = p.slot.offsetLeft;
    else scroll.scrollTop = Math.max(0, p.slot.offsetTop + h.y * p.k - stage.clientHeight / 3);
    if (V.zoom > 1.01) scroll.scrollLeft = Math.max(0, p.el.offsetLeft + p.slot.offsetLeft + h.x * p.k - stage.clientWidth / 2);
  }
  function drawHits() {
    $$('.pv-hit', pagesEl).forEach(n => n.remove());
    const s = V.search; if (!s) return;
    s.hits.forEach((h, i) => {
      if (Math.abs(h.page - s.hits[s.idx].page) > 6) return;
      const p = V.pages[h.page]; if (!p) return;
      const d = document.createElement('div'); d.className = 'pv-hit' + (i === s.idx ? ' cur' : '');
      d.style.cssText = 'left:' + h.x * p.k + 'px;top:' + h.y * p.k + 'px;width:' + h.w * p.k + 'px;height:' + h.h * p.k + 'px';
      p.el.appendChild(d);
    });
  }
  V.searchFor = runSearch;

  /* ---------- view mode ---------- */
  function viewSheet() {
    const m = P.meta().view, word = V.kind === 'word';
    const tog = (k, label, icon, on) => '<button class="pv-tog' + (on ? ' on' : '') + '" data-t="' + k + '">' + ic(icon) + '<span>' + label + '</span><i class="pv-sw"></i></button>';
    const html = () => '<div class="pv-vm">' + (word ? '' : '<h4>Reading direction</h4><div class="pv-vm-row">' +
        '<button data-d="h" class="' + (m.dir === 'h' ? 'on' : '') + '"><i>' + ic('horiz') + '</i>Horizontal</button><button data-d="v" class="' + (m.dir !== 'h' ? 'on' : '') + '"><i>' + ic('vert') + '</i>Vertical</button></div>') +
      '<h4>Background</h4><div class="pv-vm-row">' + [['orig', 'Original', '#fff', '#111'], ['paper', 'Paper', '#f8e8c8', '#111'], ['eye', 'Eye comfort', '#cfe6c4', '#111'], ['night', 'Night', '#000', '#fff']]
        .map(b => '<button data-bg="' + b[0] + '" class="' + (m.bg === b[0] ? 'on' : '') + '"><i class="sw" style="background:' + b[2] + ';color:' + b[3] + '">Aa</i>' + b[1] + '</button>').join('') + '</div>' +
      '<div style="margin-top:14px">' + (word ? '' : tog('reflow', 'Reflow', 'reflow', V.reflow) + tog('pbp', 'Page by page', 'page', m.pbp)) + tog('keep', 'Keep screen on', 'phone', m.keep) + '</div></div>';
    const s = P.sheet(html());
    s.el.addEventListener('click', e => {
      const d = e.target.closest('[data-d]'), b = e.target.closest('[data-bg]'), t = e.target.closest('[data-t]');
      if (d) { const cur = V.current(); if (V.reflow) setReflow(false); m.dir = d.dataset.d; layout(false); V.goTo(cur); }
      else if (b) { m.bg = b.dataset.bg; stage.className = 'pv-stage bg-' + m.bg; }
      else if (t) {
        const k = t.dataset.t;
        if (k === 'reflow') setReflow(!V.reflow);
        else if (k === 'pbp') { m.pbp = !m.pbp; if (V.reflow) setReflow(false); const cur = V.current(); V.zoom = 1; layout(false); V.goTo(cur); }
        else if (k === 'keep') { m.keep = !m.keep; FS.keepScreenOn(m.keep); }
      } else return;
      P.saveMeta(); s.el.innerHTML = html();
    });
  }
  V.viewSheet = viewSheet;
  async function setReflow(on) {
    V.reflow = on;
    $$('.pv-reflow', stage).forEach(n => n.remove());
    scroll.style.display = on ? 'none' : '';
    if (!on) { layout(false); return; }
    const box = P.el('<div class="pv-reflow"></div>'); stage.appendChild(box);
    const gen = V.gen; let any = false;
    try {
      for (let i = 0; i < V.pages.length; i++) {
        const lines = await V.lines(i);
        if (gen !== V.gen || !V.reflow || !box.isConnected) return;
        const blocks = O.blocksOf(lines);
        if (blocks.length) any = true;
        const frag = document.createDocumentFragment();
        const pg = document.createElement('div'); pg.className = 'pv-pg'; pg.textContent = 'Page ' + (i + 1); frag.appendChild(pg);
        for (const b of blocks) { const p = document.createElement('p'); p.translate = false; p.textContent = b.lines.map(l => l.text).join(' '); if (b.bold) p.style.fontWeight = '700'; if (b.size > 15) p.style.fontSize = Math.min(26, 16 * b.size / 12) + 'px'; frag.appendChild(p); }
        box.appendChild(frag);
        if (i % 5 === 4) await P.sleep(0);
      }
    } catch (e) {
      if (gen !== V.gen || !V.reflow || !box.isConnected) return;
      const msg = document.createElement('p'); msg.textContent = 'Could not load the document text. Turn Reflow off and on to try again.';
      box.appendChild(msg); return;
    }
    if (!any) box.innerHTML = '<p style="color:#888;text-align:center;margin-top:40px">This PDF has no selectable text (it is probably a scan), so it cannot be reflowed.</p>';
  }
  V.setReflow = setReflow;

  /* ---------- actions ---------- */
  function toolsSheet(tab) {
    const tools = [['managepages', 'Manage pages', 'manage', '#8b5cf6'], ['delpages', 'Delete pages', 'trash', '#f43f5e'], ['extract', 'Extract pages', 'extract', '#22c55e'], ['insert', 'Insert pages', 'insert', '#3b82f6'], ['numberpages', 'Page numbers', 'page', '#6366f1'],
      ['pdf2word', 'PDF to Word', 'toWord', '#f43f5e'], ['pdf2img', 'PDF to image', 'toImage', '#f97316'], ['compress', 'Compress', 'compress', '#f59e0b'], ['split', 'Split PDF', 'split', '#22c55e'], ['merge', 'Merge PDF', 'merge', '#f59e0b'],
      ['lock', 'Lock PDF', 'lock', '#f43f5e'], ['unlock', 'Unlock PDF', 'unlock', '#6366f1'], ['print', 'Print', 'print', '#f97316']];
    const ann = [['hl', 'Highlight', 'highlight', '#f59e0b'], ['ul', 'Underline', 'underline', '#22c55e'], ['st', 'Strikethrough', 'strike', '#f43f5e'], ['ink', 'Draw', 'ink', '#8b5cf6'], ['addtext', 'Add text', 'textPlus', '#3b82f6'], ['sign', 'Sign', 'sign', '#6366f1']];
    const grid = list => '<div class="pt-grid" style="padding:10px 4px 6px">' + list.map(t => '<button class="pt-tool" data-k="' + t[0] + '" style="--tc:' + t[3] + '"><i>' + ic(t[2]) + '</i><span>' + esc(t[1]) + '</span></button>').join('') + '</div>';
    let cur = tab || 'tools';
    const html = () => '<div class="pv-tabs"><button data-tab="tools" class="' + (cur === 'tools' ? 'on' : '') + '">Tools</button><button data-tab="ann" class="' + (cur === 'ann' ? 'on' : '') + '">Annotate</button><button class="pt-ib" data-x="1">' + ic('close') + '</button></div>' + grid(cur === 'tools' ? tools : ann);
    const s = P.sheet(html());
    s.el.addEventListener('click', e => {
      const tb = e.target.closest('[data-tab]'), k = e.target.closest('[data-k]');
      if (e.target.closest('[data-x]')) return s.close();
      if (tb) { cur = tb.dataset.tab; s.el.innerHTML = html(); return; }
      if (!k) return;
      s.close();
      const id = k.dataset.k;
      if (cur === 'ann') return P.edit.enter(id === 'addtext' ? 'addtext' : id === 'sign' ? 'sign' : 'annotate', id);
      if (id === 'managepages') return openManage();
      if (id === 'insert') return openManage({ insert: true });
      P.tool(id, V.file);
    });
  }
  async function openManage(o) { const f = V.file; await P.manage.open(f, { bytes: V.bytes, pw: V.pw }, o); }
  async function moreMenu() {
    const f = V.file, m = P.meta();
    const v = await P.menu(f.name, (V.kind === 'pdf' ? [{ value: 'goto', label: 'Go to page', icon: 'goto' }] : []).concat([{ value: 'fav', label: m.fav[f.id] ? 'Remove from favorites' : 'Favorite', icon: 'star' }, { value: 'rename', label: 'Rename', icon: 'rename' }],
      V.kind === 'pdf' ? [{ value: 'print', label: 'Print', icon: 'print' }] : [], [{ value: 'details', label: 'Details', icon: 'info' }, { value: 'delete', label: 'Delete', icon: 'trash', danger: true }]));
    if (v === 'goto') { const n = await P.promptText('Go to page', String(V.current() + 1), { type: 'number', note: '1 – ' + V.pages.length, ok: 'Go' }); const i = parseInt(n, 10); if (i >= 1) V.goTo(i - 1); }
    else if (v === 'fav') P.toggleFav(f);
    else if (v === 'rename') { const out = await P.renameFile(f); V.file = out; $('#pvName').textContent = out.name; }
    else if (v === 'print') FS.print(f);
    else if (v === 'details') P.details(f);
    else if (v === 'delete') { if (await P.deleteFiles([f])) V.close(); }
  }
  function onClick(e) {
    const eb = e.target.closest('[data-e]'); if (eb) { P.edit.topAction(eb.dataset.e); return; }
    const a = (e.target.closest('[data-a]') || {}).dataset; if (!a) return;
    switch (a.a) {
      case 'back': V.close(); break;
      case 'retry-page': { const p = V.pages[+a.i]; if (p) { p.failed = false; p.ck = 0; if (p.error) { p.error.remove(); p.error = null; } pump(); } break; }
      case 'toword': P.tool('pdf2word', V.file); break;
      case 'rot': V.land = !V.land; FS.orientation(V.land ? 'landscape' : 'auto'); if (!FS.native) P.toast('Screen rotation works in the Android app.'); break;
      case 'search': if ($('#pvSearchBar').hidden) openSearch(); else closeSearch(); break;
      case 'full': V.fullscreen(); break;
      case 's-prev': stepSearch(-1); break;
      case 's-next': stepSearch(1); break;
      case 's-x': closeSearch(); break;
      case 'more': moreMenu(); break;
      case 'viewmode': viewSheet(); break;
      case 'edit': if (V.reflow) setReflow(false); P.edit.enter('annotate'); break;
      case 'manage': openManage(); break;
      case 'share': FS.share([V.file]); break;
      case 'tools': toolsSheet(); break;
      case 'topdf': P.tool('word2pdf', V.file); break;
    }
  }
  V.toolsSheet = toolsSheet;
})(window);
