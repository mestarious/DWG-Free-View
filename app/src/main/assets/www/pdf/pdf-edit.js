/* PDF Tools — edit mode: Edit (text / add text / add image), Annotate, Sign. Changes are drawn into the PDF on Done. */
(function (g) {
  'use strict';
  const P = g.PDFT, FS = P.FS, O = P.ops, V = P.viewer, { $, $$, esc, ic } = P;
  const E = P.edit = { active: false, gen: 0, tab: 'annotate', tool: null, objs: [], undo: [], redo: [], sel: null, seq: 1, editing: null, lineArr: {}, blockArr: {},
    colors: { hl: '#fde047', ul: '#22c55e', st: '#ef4444', ink: '#2563eb', text: '#111111' }, inkW: 2.5, textSize: 14 };
  const PALETTE = { hl: ['#fde047', '#86efac', '#7dd3fc', '#f9a8d4', '#fdba74'], line: ['#ef4444', '#22c55e', '#2563eb', '#111111', '#f59e0b'], text: ['#111111', '#ef4444', '#2563eb', '#16a34a', '#ffffff'] };
  const BASE = 0.845;                       // baseline of a line box with line-height 1, in em
  const CSSFAM = { sans: 'Helvetica,Arial,sans-serif', serif: "'Times New Roman',Times,serif", mono: "'Courier New',monospace" };
  const DRAW = { hl: 1, ul: 1, st: 1, ink: 1 };
  let G = null, bound = false;

  const clone = () => E.objs.map(o => Object.assign({}, o, o.cover ? { cover: Object.assign({}, o.cover) } : null));
  const snap = () => { E.undo.push(clone()); if (E.undo.length > 60) E.undo.shift(); E.redo = []; updTop(); };
  const byId = id => E.objs.find(o => o.id === id);
  const updTop = () => { const t = $('#peTop'); t.querySelector('[data-e=undo]').disabled = !E.undo.length; t.querySelector('[data-e=redo]').disabled = !E.redo.length; };

  /* ---------- enter / exit ---------- */
  E.enter = async (tab, tool) => {
    if (V.kind !== 'pdf' || !V.doc) return;
    if (tab === 'addtext') { tab = 'edit'; tool = 'addtext'; }
    const doc = V.doc, gen = V.gen;
    if (V.reflow) await V.setReflow(false);
    if (V.doc !== doc || V.gen !== gen) return;
    if (!E.active) {
      E.gen++; E.active = true; E.objs = []; E.undo = []; E.redo = []; E.sel = null; E.lineArr = {}; E.blockArr = {}; E.editing = null;
      $('#pvTop').hidden = true; $('#peTop').hidden = false; $('#pvBottom').style.display = 'none';
      const bar = $('#peBar'); bar.hidden = false;
      bar.innerHTML = '<div class="pe-tools"><div class="pe-row" id="peRow"></div><div id="peSign" hidden><button class="pe-addsig" data-k="addsig">' + ic('plus') + 'Add signature</button><div class="pe-sigs" id="peSigs"></div></div><div class="pe-sub" id="peSub"></div></div>' +
        '<div class="pe-tabs"><button data-tab="edit">Edit</button><button data-tab="annotate">Annotate</button><button data-tab="sign">Sign</button></div>';
      V.pages.forEach((p, i) => { const l = document.createElement('div'), content = document.createElement('div'); l.className = 'pe-layer pass'; l.dataset.i = i; l.appendChild(content); p.el.appendChild(l); p.layer = l; p.editContent = content; });
      bind();
      E.hookL = () => renderAll(); E.hookV = () => visible();
      V.layoutHooks.push(E.hookL); V.visibleHooks.push(E.hookV);
      E.backFn = P.pushBack(() => E.topAction('x'));
      updTop();
      V.layout(true);
    }
    setTab(tab || 'annotate', tool);
  };
  E.exit = () => {
    if (!E.active) return;
    E.gen++; E.active = false; G = null;
    if (E.editing) { E.editing.ta.remove(); E.editing = null; }
    V.pages.forEach(p => { if (p.layer) { p.layer.remove(); p.layer = null; p.editContent = null; } });
    V.layoutHooks = V.layoutHooks.filter(f => f !== E.hookL); V.visibleHooks = V.visibleHooks.filter(f => f !== E.hookV);
    P.dropBack(E.backFn);
    $('#pvTop').hidden = false; $('#peTop').hidden = true; $('#pvBottom').style.display = ''; $('#peBar').hidden = true; $('#peBar').innerHTML = '';
    E.objs = []; E.undo = []; E.redo = [];
    if (V.pages.length) V.layout(true);
  };
  E.dirty = () => E.undo.length > 0;
  E.topAction = async a => {
    if (!E.active) return;
    const session = E.gen, doc = V.doc, file = V.file;
    const current = () => E.active && E.gen === session && V.doc === doc && V.file === file;
    closeEditor();
    if (a === 'undo' && E.undo.length) { E.redo.push(clone()); E.objs = E.undo.pop(); E.sel = null; renderAll(); updTop(); subBar(); }
    else if (a === 'redo' && E.redo.length) { E.undo.push(clone()); E.objs = E.redo.pop(); E.sel = null; renderAll(); updTop(); subBar(); }
    else if (a === 'x') {
      if (E.dirty() && !await P.confirm('Discard the changes you made?', 'Discard', true)) { if (current() && !P.stack.includes(E.backFn)) P.stack.push(E.backFn); return; }
      if (current()) E.exit();
    } else if (a === 'done') {
      if (!E.dirty()) return E.exit();
      const objs = clone(), input = V.bytes, pw = V.pw;
      const how = await P.dialog({ title: 'Save changes', cancelValue: null, text: 'Save over "' + file.name + '", or keep the original and save an edited copy?',
        buttons: [{ label: 'Cancel', value: null }, { label: 'Save a copy', value: 'copy' }, { label: 'Save', value: 'over', primary: true }] });
      if (!how || !current()) return;
      const out = await P.run('Saving…', async () => {
        if (!current()) return null;
        const bytes = await E.apply(objs, input, pw, doc);
        if (!current()) return null;
        return FS.write(how === 'over' ? file.name : P.baseName(file.name) + '_edited.pdf', bytes, how === 'over' ? { over: file } : undefined);
      });
      if (!out) return;
      P.touchRecent(out);
      if (!current()) return;
      E.exit();
      if (await V.reload(out)) P.toast('Saved "' + out.name + '"');
    }
  };

  /* ---------- tabs, tools, option bar ---------- */
  const ROWS = { annotate: [['copy', 'copy', 'Copy text'], ['hl', 'highlight', 'Highlight'], ['ul', 'underline', 'Underline'], ['st', 'strike', 'Strikethrough'], ['ink', 'ink', 'Draw']],
    edit: [['edittext', 'edit', 'Edit text'], ['addtext', 'textPlus', 'Add text'], ['addimage', 'image', 'Add image']] };
  function setTab(tab, tool) {
    closeEditor();
    E.tab = tab;
    $$('.pe-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    $('#peRow').style.display = tab === 'sign' ? 'none' : ''; $('#peSign').hidden = tab !== 'sign';
    if (tab === 'sign') { renderSigs(); setTool(null); return; }
    setTool(tool && ROWS[tab].some(r => r[0] === tool) ? tool : tab === 'annotate' ? 'hl' : 'edittext');
  }
  E.setTab = setTab;
  function setTool(tool) {
    closeEditor();
    if (tool === 'addimage') { addImage(); tool = 'edittext'; }
    E.tool = tool;
    if (E.tab !== 'sign') $('#peRow').innerHTML = ROWS[E.tab].map(r => '<button class="pt-ib' + (r[0] === tool ? ' on' : '') + '" data-k="' + r[0] + '" aria-label="' + r[2] + '">' + ic(r[1]) + '</button>').join('');
    const cls = 'pe-layer ' + (DRAW[tool] ? 'draw' : (tool === 'copy' || tool === 'addtext') ? 'tap' : 'pass');
    V.pages.forEach(p => { if (p.layer) p.layer.className = cls; });
    if (DRAW[tool]) select(null, true);
    subBar(); renderAll(); visible();
  }
  E.setTool = setTool;
  const selText = () => { if (E.editing) return E.editing.obj; const o = E.sel && byId(E.sel); return o && o.type === 'text' ? o : null; };
  function subBar() {
    const sub = $('#peSub'); if (!sub) return;
    const dots = (list, cur, key) => list.map(c => '<button class="pe-dot' + (c === cur ? ' on' : '') + '" data-color="' + c + '" data-key="' + key + '" style="background:' + c + '" aria-label="Colour"></button>').join('');
    const t = selText(), tool = E.tool;
    let h = '';
    if (t || (tool === 'addtext' && E.tab === 'edit')) {
      const size = t ? t.size : E.textSize, color = t ? t.color : E.colors.text;
      h = '<button class="pe-step" data-step="size:-1">−</button><span class="pe-val">' + Math.round(size) + '</span><button class="pe-step" data-step="size:1">+</button>' +
        '<button class="pe-step' + (t && t.bold ? ' on' : '') + '" data-tog="bold">B</button><button class="pe-step' + (t && t.italic ? ' on' : '') + '" data-tog="italic" style="font-style:italic">I</button>' + dots(PALETTE.text, color, 'text') +
        (t ? '' : '<span class="pe-hint">Tap the page to add text</span>');
    } else if (E.tab === 'sign') h = '<span class="pe-hint">' + (P.meta().sigs.length ? 'Tap a signature to place it, then drag it into position' : 'Draw a signature once and reuse it') + '</span>';
    else if (tool === 'hl') h = dots(PALETTE.hl, E.colors.hl, 'hl') + '<span class="pe-hint">Drag across the text</span>';
    else if (tool === 'ul' || tool === 'st') h = dots(PALETTE.line, E.colors[tool], tool) + '<span class="pe-hint">Drag across the text</span>';
    else if (tool === 'ink') h = dots(PALETTE.line, E.colors.ink, 'ink') + '<button class="pe-step" data-step="ink:-1">−</button><span class="pe-val">' + E.inkW + '</span><button class="pe-step" data-step="ink:1">+</button><span class="pe-hint">Two fingers to scroll</span>';
    else if (tool === 'copy') h = '<span class="pe-hint">Tap a line of text to copy it</span>';
    else if (tool === 'edittext') h = '<span class="pe-hint">Tap a dashed box to change its text · drag added items to move them</span>';
    sub.innerHTML = h;
  }
  function styleChange(fn) {
    const ed = E.editing, o = selText();
    if (!o) { fn(null); subBar(); return; }
    if (!ed || !ed.isNew) snap();
    fn(o);
    if (ed) styleEditor(); else renderLayer(o.page);
    subBar();
  }
  function barClick(e) {
    const tab = e.target.closest('.pe-tabs button'); if (tab) return setTab(tab.dataset.tab);
    const k = e.target.closest('[data-k]');
    if (k) { if (k.dataset.k === 'addsig') return addSignature(); if (k.dataset.sig != null) return; return setTool(k.dataset.k); }
    const rm = e.target.closest('[data-rmsig]'); if (rm) { const m = P.meta(); m.sigs.splice(+rm.dataset.rmsig, 1); P.saveMeta(); renderSigs(); subBar(); return; }
    const sig = e.target.closest('[data-sig]'); if (sig) return placeImage(P.meta().sigs[+sig.dataset.sig], true);
    const c = e.target.closest('[data-color]');
    if (c) { const key = c.dataset.key, col = c.dataset.color; if (key === 'text') styleChange(o => { if (o) o.color = col; else E.colors.text = col; }); else { E.colors[key] = col; subBar(); } return; }
    const st = e.target.closest('[data-step]');
    if (st) { const [what, d] = st.dataset.step.split(':'); if (what === 'ink') { E.inkW = P.clamp(E.inkW + (+d) * 0.5, 0.5, 12); subBar(); } else styleChange(o => { if (o) { const ns = P.clamp(Math.round(o.size) + (+d), 4, 144); o.lh = o.lh * ns / o.size; o.size = ns; } else E.textSize = P.clamp(E.textSize + (+d), 6, 72); }); return; }
    const tg = e.target.closest('[data-tog]'); if (tg) styleChange(o => { if (o) o[tg.dataset.tog] = !o[tg.dataset.tog]; });
  }

  /* ---------- layers ---------- */
  const fontCss = o => (o.italic ? 'italic ' : '') + (o.bold ? '700 ' : '400 ');
  const textTop = o => o.y0 - (o.lh - o.size) / 2 - BASE * o.size;
  function objHtml(o, k) {
    const sel = o.id === E.sel ? ' sel' : '', handles = '<b class="pe-h del">' + ic('close') + '</b><b class="pe-h size">' + ic('expand') + '</b>';
    if (o.type === 'image') return '<div class="pe-obj' + sel + '" data-id="' + o.id + '" style="left:' + o.x * k + 'px;top:' + o.y * k + 'px;width:' + o.w * k + 'px;height:' + o.h * k + 'px"><img src="' + o.src + '" alt="">' + handles + '</div>';
    if (o.type !== 'text') return '';
    const anchor = o.align === 'center' ? o.x + o.w / 2 : o.align === 'right' ? o.x + o.w : o.x, tr = o.align === 'center' ? 'translateX(-50%)' : o.align === 'right' ? 'translateX(-100%)' : 'none';
    return '<div class="pe-obj' + sel + '" data-id="' + o.id + '" style="left:' + anchor * k + 'px;top:' + textTop(o) * k + 'px;transform:' + tr + ';min-width:14px;min-height:14px;font:' + fontCss(o) + o.size * k + 'px/' + o.lh * k + 'px ' + CSSFAM[o.fam || 'sans'] + ';color:' + o.color + ';text-align:' + (o.align || 'left') + '">' +
      '<div class="pe-txt" style="white-space:pre;line-height:inherit">' + esc(o.text) + '</div>' + handles + '<b class="pe-h edit">' + ic('edit') + '</b></div>';
  }
  function renderLayer(i) {
    const p = V.pages[i]; if (!p || !p.layer) return;
    const k = p.k, objs = E.objs.filter(o => o.page === i);
    let h = '';
    const covers = objs.slice(); if (E.editing && E.editing.obj.page === i && !objs.includes(E.editing.obj)) covers.push(E.editing.obj);
    for (const o of covers) if (o.cover) h += '<div class="pe-mark" style="left:' + o.cover.x * k + 'px;top:' + o.cover.y * k + 'px;width:' + o.cover.w * k + 'px;height:' + o.cover.h * k + 'px;background:' + o.cover.bg + '"></div>';
    for (const o of objs) if (o.type === 'mark') for (const r of o.rects) h += '<div class="pe-mark ' + (o.kind === 'hl' ? 'hl' : '') + '" style="left:' + r.x * k + 'px;top:' + r.y * k + 'px;width:' + r.w * k + 'px;height:' + Math.max(1, r.h * k) + 'px;background:' + o.color + (o.kind === 'hl' ? ';opacity:.5' : '') + '"></div>';
    h += '<svg viewBox="0 0 ' + p.w + ' ' + p.h + '" preserveAspectRatio="none">' + objs.filter(o => o.type === 'ink').map(o => '<polyline fill="none" stroke="' + o.color + '" stroke-width="' + o.width + '" stroke-linecap="round" stroke-linejoin="round" points="' + o.pts.map(q => q[0].toFixed(1) + ',' + q[1].toFixed(1)).join(' ') + '"/>').join('') + '<polyline class="pe-live" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg><div class="pe-livem"></div>';
    if (E.tab === 'edit' && E.tool === 'edittext' && E.blockArr[i]) {
      const used = new Set(objs.filter(o => o.blockKey != null).map(o => o.blockKey));
      if (E.editing && E.editing.obj.page === i && E.editing.obj.blockKey != null) used.add(E.editing.obj.blockKey);
      E.blockArr[i].forEach((b, bi) => { if (!used.has(bi)) h += '<div class="pe-block" data-b="' + bi + '" style="left:' + (b.x - 2) * k + 'px;top:' + (b.y - 1) * k + 'px;width:' + (b.w + 4) * k + 'px;height:' + (b.h + 2) * k + 'px"></div>'; });
    }
    for (const o of objs) if (!(E.editing && E.editing.obj === o)) h += objHtml(o, k);
    // Updating overlays must not detach the focused textarea when the keyboard resizes the view.
    p.editContent.innerHTML = h;
    if (E.editing && E.editing.obj.page === i) { const ta = E.editing.ta; if (ta.parentNode !== p.layer) p.layer.appendChild(ta); styleEditor(); }
  }
  function renderAll() { V.pages.forEach((p, i) => { if (p.layer && (p.vis || p.editContent.firstChild || E.objs.some(o => o.page === i))) renderLayer(i); }); }
  /** Load text lines (and text blocks) for the pages on screen. */
  function visible() {
    if (!E.active) return;
    V.pages.forEach((p, i) => {
      if (!p.vis || E.lineArr[i]) return;
      E.lineArr[i] = 'loading';
      const gen = V.gen, session = E.gen;
      V.lines(i).then(lines => { if (gen !== V.gen || session !== E.gen || !E.active) return; E.lineArr[i] = lines; E.blockArr[i] = O.blocksOf(lines); if (E.tool === 'edittext') renderLayer(i); }).catch(() => { if (gen === V.gen && session === E.gen && E.active) E.lineArr[i] = []; });
    });
  }
  const linesOf = i => Array.isArray(E.lineArr[i]) ? E.lineArr[i] : [];

  /* ---------- selection & inline text editor ---------- */
  function select(id, quiet) {
    if (E.sel === id) return;
    const pages = new Set([E.sel, id].map(x => { const o = x && byId(x); return o ? o.page : -1; }));
    E.sel = id; pages.forEach(i => { if (i >= 0) renderLayer(i); });
    if (!quiet) subBar();
  }
  function styleEditor() {
    const ed = E.editing; if (!ed) return;
    const o = ed.obj, p = V.pages[o.page], k = p.k, ta = ed.ta;
    ta.style.font = fontCss(o) + o.size * k + 'px/' + o.lh * k + 'px ' + CSSFAM[o.fam || 'sans'];
    ta.style.color = o.color; ta.style.background = o.cover ? o.cover.bg : (o.color === '#ffffff' ? '#555' : 'rgba(255,255,255,.96)'); ta.style.textAlign = o.align || 'left';
    ta.style.width = '20px'; ta.style.height = '10px';
    const w = Math.max(40, ta.scrollWidth + 8), hgt = Math.max(o.lh * k, ta.scrollHeight);
    ta.style.width = w + 'px'; ta.style.height = hgt + 'px';
    const anchor = o.align === 'center' ? (o.x + o.w / 2) * k - w / 2 : o.align === 'right' ? (o.x + o.w) * k - w : o.x * k;
    ta.style.left = anchor + 'px'; ta.style.top = textTop(o) * k + 'px';
  }
  function openEditor(o, isNew) {
    closeEditor();
    const ta = document.createElement('textarea'); ta.className = 'pe-ta'; ta.value = o.text; ta.wrap = 'off'; ta.spellcheck = false;
    ta.setAttribute('autocapitalize', 'off');
    E.editing = { obj: o, ta, isNew, orig: o.text, origStyle: Object.assign({}, o) };
    E.sel = null;
    renderLayer(o.page);
    ta.addEventListener('input', styleEditor);
    ta.addEventListener('blur', () => setTimeout(() => { if (E.editing && E.editing.ta === ta && document.activeElement !== ta) closeEditor(); }, 120));
    try { ta.focus({ preventScroll: false }); ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) {}
    subBar();
  }
  function closeEditor() {
    const ed = E.editing; if (!ed) return;
    E.editing = null;
    const text = ed.ta.value.replace(/[ \t]+$/gm, '').replace(/\n+$/, ''), o = ed.obj;
    ed.ta.remove();
    if (ed.isNew) {
      const changed = text !== ed.orig || ['size', 'lh', 'bold', 'italic', 'color', 'fam', 'align'].some(k => o[k] !== ed.origStyle[k]);
      if (o.cover ? changed : !!text.trim()) { snap(); o.text = text; E.objs.push(o); E.sel = o.id; }
    } else if (text !== ed.orig) {
      snap();
      if (!text.trim() && !o.cover) E.objs = E.objs.filter(x => x !== o); else { o.text = text; E.sel = o.id; }
    }
    renderLayer(o.page); subBar();
  }
  E.closeEditor = closeEditor;

  /** Background and ink colour of a block, read from the rendered page. */
  function sample(i, r) {
    const p = V.pages[i], c = p.canvas, res = { bg: '#ffffff', fg: '#000000' };
    if (!c || c.width < 8) return res;
    try {
      const s = c.width / p.w, x0 = Math.max(0, Math.floor((r.x - 2) * s)), y0 = Math.max(0, Math.floor((r.y - 2) * s));
      const w = Math.min(c.width - x0, Math.ceil((r.w + 4) * s)), h = Math.min(c.height - y0, Math.ceil((r.h + 4) * s));
      if (w < 3 || h < 3) return res;
      const d = c.getContext('2d').getImageData(x0, y0, w, h).data, bins = {};
      const edge = (x, y) => { const j = (y * w + x) * 4, key = (d[j] >> 3) + ',' + (d[j + 1] >> 3) + ',' + (d[j + 2] >> 3), b = bins[key] || (bins[key] = [0, 0, 0, 0]); b[0]++; b[1] += d[j]; b[2] += d[j + 1]; b[3] += d[j + 2]; };
      for (let x = 0; x < w; x += 2) { edge(x, 0); edge(x, h - 1); }
      for (let y = 0; y < h; y += 2) { edge(0, y); edge(w - 1, y); }
      const top = Object.values(bins).sort((a, b) => b[0] - a[0])[0], bg = [top[1] / top[0], top[2] / top[0], top[3] / top[0]];
      let far = 0; const step = Math.max(1, Math.floor(Math.sqrt(w * h / 40000)));
      const dist = j => Math.abs(d[j] - bg[0]) + Math.abs(d[j + 1] - bg[1]) + Math.abs(d[j + 2] - bg[2]);
      for (let y = 1; y < h - 1; y += step) for (let x = 1; x < w - 1; x += step) { const v = dist((y * w + x) * 4); if (v > far) far = v; }
      let n = 0; const fg = [0, 0, 0];
      if (far > 60) for (let y = 1; y < h - 1; y += step) for (let x = 1; x < w - 1; x += step) { const j = (y * w + x) * 4; if (dist(j) > far * 0.8) { n++; fg[0] += d[j]; fg[1] += d[j + 1]; fg[2] += d[j + 2]; } }
      const hex = a => '#' + a.map(v => Math.round(P.clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
      res.bg = hex(bg); if (n) res.fg = hex(fg.map(v => v / n)); else res.fg = (bg[0] + bg[1] + bg[2]) / 3 > 128 ? '#000000' : '#ffffff';
    } catch (e) {}
    return res;
  }
  function editBlock(i, bi) {
    const b = E.blockArr[i] && E.blockArr[i][bi]; if (!b) return;
    const col = sample(i, b);
    openEditor({ id: E.seq++, type: 'text', page: i, x: b.x, w: b.w, align: b.align, y0: b.lines[0].base, lh: b.lh, size: b.size, bold: b.bold, italic: b.italic, fam: b.fam, color: col.fg, text: b.text,
      cover: { x: b.x - 1.5, y: b.y - 1, w: b.w + 3, h: b.h + 2, bg: col.bg }, blockKey: bi }, true);
  }

  /* ---------- gestures ---------- */
  const pt = (e, layer, p) => { const r = layer.getBoundingClientRect(); return [(e.clientX - r.left) / p.k, (e.clientY - r.top) / p.k]; };
  function marks(i, a, b, kind) {
    const lines = linesOf(i), top = Math.min(a[1], b[1]), bot = Math.max(a[1], b[1]);
    let ls = lines.filter(l => l.y + l.h > top && l.y < bot).sort((p1, p2) => p1.y - p2.y || p1.x - p2.x);
    const shape = (l, x1, x2) => kind === 'hl' ? { x: x1, y: l.y, w: x2 - x1, h: l.h } : { x: x1, y: (kind === 'ul' ? l.base + l.size * 0.1 : l.base - l.size * 0.28), w: x2 - x1, h: Math.max(0.7, l.size * 0.06) };
    if (!ls.length) { const x1 = Math.min(a[0], b[0]), x2 = Math.max(a[0], b[0]); return x2 - x1 < 2 ? [] : [kind === 'hl' ? { x: x1, y: a[1] - 7, w: x2 - x1, h: 14 } : { x: x1, y: a[1] - 0.6, w: x2 - x1, h: 1.2 }]; }
    const out = [], start = a[1] < b[1] || (a[1] === b[1] && a[0] < b[0]) ? a : b, end = start === a ? b : a;
    const rowOf = y => ls.filter(l => l.y <= y && l.y + l.h >= y), firstRow = rowOf(start[1]), lastRow = rowOf(end[1]);
    const single = firstRow.length && lastRow.length && Math.abs(firstRow[0].base - lastRow[0].base) < firstRow[0].size * 0.4;
    for (const l of ls) {
      let from = -1e9, to = 1e9;
      if (single || ls.every(q => Math.abs(q.base - ls[0].base) < q.size * 0.4)) { from = Math.min(a[0], b[0]); to = Math.max(a[0], b[0]); }
      else { if (firstRow.includes(l)) from = start[0]; if (lastRow.includes(l)) to = end[0]; }
      const x1 = Math.max(l.x, from), x2 = Math.min(l.x + l.w, to);
      if (x2 - x1 > 1) out.push(shape(l, x1, x2));
    }
    return out;
  }
  function bind() {
    if (bound) return; bound = true;
    const host = $('#pvPages'), bar = $('#peBar');
    bar.addEventListener('click', barClick);
    bar.addEventListener('mousedown', e => { if (E.editing && !e.target.closest('.pe-tabs')) e.preventDefault(); });
    host.addEventListener('pointerdown', e => {
      if (!E.active || (e.pointerType === 'mouse' && e.button !== 0)) return;
      const layer = e.target.closest('.pe-layer'); if (!layer || e.target.closest('.pe-ta')) return;
      const i = +layer.dataset.i, p = V.pages[i], q = pt(e, layer, p), hEl = e.target.closest('.pe-h'), oEl = e.target.closest('.pe-obj');
      if (oEl && !DRAW[E.tool]) {
        const o = byId(+oEl.dataset.id); if (!o) return;
        closeEditor();
        if (hEl && hEl.classList.contains('del')) { snap(); E.objs = E.objs.filter(x => x !== o); E.sel = null; renderLayer(i); subBar(); e.preventDefault(); return; }
        if (hEl && hEl.classList.contains('edit')) { openEditor(o, false); e.preventDefault(); return; }
        select(o.id);
        const ox = o.type === 'text' ? (o.align === 'center' ? o.x + o.w / 2 : o.align === 'right' ? o.x + o.w : o.x) : o.x, oy = o.type === 'text' ? textTop(o) : o.y;
        G = hEl ? { type: 'size', o, i, layer, d0: Math.max(4, Math.hypot(q[0] - ox, q[1] - oy)), base: Object.assign({}, o), moved: false }
          : { type: 'move', o, i, layer, q0: q, base: Object.assign({}, o), moved: false, cx: e.clientX, cy: e.clientY };
        try { layer.setPointerCapture(e.pointerId); } catch (er) {}
        e.preventDefault(); return;
      }
      if (!DRAW[E.tool]) return;
      closeEditor();
      G = { type: E.tool, i, layer, p0: q, pts: [q], id: e.pointerId };
      try { layer.setPointerCapture(e.pointerId); } catch (er) {}
      e.preventDefault();
    });
    host.addEventListener('pointermove', e => {
      if (!G) return;
      const p = V.pages[G.i], q = pt(e, G.layer, p);
      if (G.type === 'ink') {
        const last = G.pts[G.pts.length - 1]; if (Math.hypot(q[0] - last[0], q[1] - last[1]) < 0.8) return;
        G.pts.push(q);
        const live = G.layer.querySelector('.pe-live'); if (live) { live.setAttribute('stroke', E.colors.ink); live.setAttribute('stroke-width', E.inkW); live.setAttribute('points', G.pts.map(z => z[0].toFixed(1) + ',' + z[1].toFixed(1)).join(' ')); }
      } else if (G.type === 'hl' || G.type === 'ul' || G.type === 'st') {
        G.p1 = q;
        const box = G.layer.querySelector('.pe-livem'), k = p.k, col = E.colors[G.type];
        if (box) box.innerHTML = marks(G.i, G.p0, q, G.type).map(r => '<div class="pe-mark ' + (G.type === 'hl' ? 'hl' : '') + '" style="left:' + r.x * k + 'px;top:' + r.y * k + 'px;width:' + r.w * k + 'px;height:' + Math.max(1, r.h * k) + 'px;background:' + col + (G.type === 'hl' ? ';opacity:.5' : '') + '"></div>').join('');
      } else if (G.type === 'move') {
        if (!G.moved) { if (Math.hypot(e.clientX - G.cx, e.clientY - G.cy) < 5) return; G.moved = true; snap(); }
        const dx = q[0] - G.q0[0], dy = q[1] - G.q0[1], o = G.o;
        o.x = G.base.x + dx; if (o.type === 'text') o.y0 = G.base.y0 + dy; else o.y = G.base.y + dy;
        renderLayer(G.i);
      } else if (G.type === 'size') {
        const o = G.o, b = G.base, ox = o.type === 'text' ? (b.align === 'center' ? b.x + b.w / 2 : b.align === 'right' ? b.x + b.w : b.x) : b.x, oy = o.type === 'text' ? textTop(b) : b.y;
        const f = P.clamp(Math.hypot(q[0] - ox, q[1] - oy) / G.d0, 0.15, 12);
        if (!G.moved) { if (Math.abs(f - 1) < 0.03) return; G.moved = true; snap(); }
        if (o.type === 'text') { o.size = P.clamp(b.size * f, 4, 200); o.lh = b.lh * o.size / b.size; o.y0 = oy + (o.lh - o.size) / 2 + BASE * o.size; }
        else { o.w = Math.max(8, b.w * f); o.h = o.w * b.h / b.w; }
        renderLayer(G.i);
      }
    });
    const up = () => {
      const g2 = G; if (!g2) return; G = null;
      if (g2.type === 'ink') { if (g2.pts.length === 1) g2.pts.push([g2.pts[0][0] + 0.3, g2.pts[0][1] + 0.3]); snap(); E.objs.push({ id: E.seq++, type: 'ink', page: g2.i, color: E.colors.ink, width: E.inkW, pts: g2.pts }); renderLayer(g2.i); }
      else if (g2.type === 'hl' || g2.type === 'ul' || g2.type === 'st') { const rects = g2.p1 ? marks(g2.i, g2.p0, g2.p1, g2.type) : []; if (rects.length) { snap(); E.objs.push({ id: E.seq++, type: 'mark', kind: g2.type, page: g2.i, color: E.colors[g2.type], rects }); } renderLayer(g2.i); }
      else if (g2.moved) subBar();
    };
    host.addEventListener('pointerup', up); host.addEventListener('pointercancel', () => { const g2 = G; G = null; if (g2) renderLayer(g2.i); });
    host.addEventListener('click', e => {
      if (!E.active) return;
      const layer = e.target.closest('.pe-layer'), blk = e.target.closest('.pe-block');
      if (e.target.closest('.pe-ta')) return;
      if (blk && layer) return editBlock(+layer.dataset.i, +blk.dataset.b);
      if (e.target.closest('.pe-obj')) return;
      if (E.editing) return closeEditor();
      if (layer && E.tool === 'addtext' && E.tab === 'edit') {
        const i = +layer.dataset.i, q = pt(e, layer, V.pages[i]), size = E.textSize;
        return openEditor({ id: E.seq++, type: 'text', page: i, x: q[0], w: 0, align: 'left', y0: q[1] + size * 0.35, lh: size * 1.25, size, bold: false, italic: false, fam: 'sans', color: E.colors.text, text: '' }, true);
      }
      if (layer && E.tool === 'copy') {
        const i = +layer.dataset.i, q = pt(e, layer, V.pages[i]), l = linesOf(i).find(z => q[0] >= z.x - 4 && q[0] <= z.x + z.w + 4 && q[1] >= z.y - 3 && q[1] <= z.y + z.h + 3);
        if (!l) return P.toast('No text there.');
        return copyText(l.text);
      }
      select(null);
    });
  }
  E.cancelGesture = () => { const g2 = G; G = null; if (g2) { if (g2.moved) { Object.assign(g2.o, g2.base); E.undo.pop(); updTop(); } renderLayer(g2.i); } };
  function copyText(t) {
    const done = () => P.toast('Copied: ' + (t.length > 40 ? t.slice(0, 40) + '…' : t));
    const fallback = () => { const a = document.createElement('textarea'); a.value = t; a.style.cssText = 'position:fixed;left:-999px'; document.body.appendChild(a); a.select(); try { document.execCommand('copy'); done(); } catch (e) { P.toast('Could not copy.'); } a.remove(); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, fallback); else fallback();
  }

  /* ---------- images & signatures ---------- */
  function placeImage(src, sig) {
    if (!E.active) return Promise.resolve(null);
    const session = E.gen, doc = V.doc;
    return P.loadImage(src).then(im => {
      if (!E.active || session !== E.gen || doc !== V.doc) return null;
      const i = V.current(), p = V.pages[i], pr = p.el.getBoundingClientRect(), sr = V.stage.getBoundingClientRect();
      const cx = P.clamp(((sr.left + sr.right) / 2 - pr.left) / p.k, 0, p.w), cy = P.clamp(((sr.top + sr.bottom) / 2 - pr.top) / p.k, 0, p.h);
      const w = Math.min(p.w * (sig ? 0.34 : 0.5), im.naturalWidth), h = w * im.naturalHeight / im.naturalWidth;
      snap();
      const o = { id: E.seq++, type: 'image', page: i, x: P.clamp(cx - w / 2, 0, Math.max(0, p.w - w)), y: P.clamp(cy - h / 2, 0, Math.max(0, p.h - h)), w, h, src, sig: !!sig };
      E.objs.push(o); E.sel = o.id; renderLayer(i); subBar();
      return o;
    }).catch(e => P.toast(e.message));
  }
  E.placeImage = placeImage;
  async function addImage() {
    const session = E.gen;
    const got = await P.pickFiles('image/*', false); if (!got.length || !E.active || session !== E.gen) return;
    try {
      const f = got[0]; let src;
      if (/png/i.test(f.type) && f.bytes.length < 1500000) src = 'data:image/png;base64,' + P.toB64(f.bytes);
      else { const j = await O.toJpeg(f.bytes, f.type, 1600, 0.86); src = 'data:image/jpeg;base64,' + P.toB64(j.bytes); }
      if (E.active && session === E.gen) await placeImage(src, false);
    } catch (e) { P.toast('Could not read that image.'); }
  }
  function renderSigs() {
    const m = P.meta();
    $('#peSigs').innerHTML = m.sigs.map((s, i) => '<button class="pe-sig" data-sig="' + i + '"><img src="' + s + '" alt="Signature"><b data-rmsig="' + i + '">×</b></button>').join('');
  }
  async function addSignature() {
    const session = E.gen;
    const src = await E.signPad(); if (!src || !E.active || session !== E.gen) return;
    const m = P.meta(); m.sigs.unshift(src); m.sigs = m.sigs.slice(0, 6); P.saveMeta();
    renderSigs(); subBar();
    if (E.active) placeImage(src, true);
  }
  E.signPad = () => {
    let color = '#111111', strokes = [], cur = null, cv, cx;
    const redraw = () => {
      cx.clearRect(0, 0, cv.width, cv.height); cx.lineCap = cx.lineJoin = 'round';
      for (const s of strokes) {
        cx.strokeStyle = s.c; cx.lineWidth = 5; cx.beginPath();
        if (s.p.length < 2) { cx.arc(s.p[0][0], s.p[0][1], 2.5, 0, 7); cx.fillStyle = s.c; cx.fill(); continue; }
        cx.moveTo(s.p[0][0], s.p[0][1]);
        for (let i = 1; i < s.p.length - 1; i++) cx.quadraticCurveTo(s.p[i][0], s.p[i][1], (s.p[i][0] + s.p[i + 1][0]) / 2, (s.p[i][1] + s.p[i + 1][1]) / 2);
        cx.lineTo(s.p[s.p.length - 1][0], s.p[s.p.length - 1][1]); cx.stroke();
      }
    };
    return P.dialog({
      title: 'Draw your signature', cancelValue: null,
      html: '<canvas class="pe-pad"></canvas><div class="pt-opts" style="margin-top:10px">' + [['#111111', 'Black'], ['#1d4ed8', 'Blue'], ['#b91c1c', 'Red']].map((c, i) => '<button data-c="' + c[0] + '" class="' + (i ? '' : 'on') + '">' + c[1] + '</button>').join('') + '<button data-clear="1">Clear</button></div>',
      buttons: [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, collect: () => {
        if (!strokes.length) { P.toast('Draw your signature first.'); return undefined; }
        let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
        strokes.forEach(s => s.p.forEach(q => { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }));
        x0 = Math.max(0, x0 - 8); y0 = Math.max(0, y0 - 8); x1 = Math.min(cv.width, x1 + 8); y1 = Math.min(cv.height, y1 + 8);
        const out = document.createElement('canvas'); out.width = Math.max(4, Math.round(x1 - x0)); out.height = Math.max(4, Math.round(y1 - y0));
        out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
        return out.toDataURL('image/png');
      } }],
      onOpen: w => {
        cv = w.querySelector('.pe-pad');
        requestAnimationFrame(() => { cv.width = Math.round(cv.clientWidth * 2); cv.height = Math.round(cv.clientHeight * 2); cx = cv.getContext('2d'); });
        const q = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
        cv.addEventListener('pointerdown', e => { cur = { c: color, p: [q(e)] }; strokes.push(cur); try { cv.setPointerCapture(e.pointerId); } catch (er) {} redraw(); e.preventDefault(); });
        cv.addEventListener('pointermove', e => { if (!cur) return; cur.p.push(q(e)); redraw(); });
        ['pointerup', 'pointercancel'].forEach(n => cv.addEventListener(n, () => { cur = null; }));
        w.addEventListener('click', e => { const c = e.target.closest('[data-c]'); if (c) { color = c.dataset.c; $$('[data-c]', w).forEach(b => b.classList.toggle('on', b === c)); } if (e.target.closest('[data-clear]')) { strokes = []; redraw(); } });
        E._pad = { draw: pts => { strokes.push({ c: color, p: pts }); redraw(); } };
      }
    });
  };

  /* ---------- write the changes into the PDF ---------- */
  const inverse = m => { const d = m[0] * m[3] - m[1] * m[2]; return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d]; };
  const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  /** Draw objects into a copy of the document. (objs / bytes default to the current edit session.) */
  E.apply = async (objs, bytes, pw, jsDoc) => {
    objs = objs || E.objs; bytes = bytes || V.bytes; jsDoc = jsDoc || V.doc; if (pw == null) pw = V.pw;
    const doc = await P.loadLib(bytes, pw), Lb = g.PDFLib, fonts = {}, images = {};
    const pagesWith = Array.from(new Set(objs.map(o => o.page))).sort((a, b) => a - b);
    for (const i of pagesWith) {
      const page = doc.getPage(i), vp = (await jsDoc.getPage(i + 1)).getViewport({ scale: 1 }), H = vp.height;
      const cm = mul(inverse(vp.transform), [1, 0, 0, -1, 0, H]);
      page.pushOperators(Lb.pushGraphicsState(), Lb.concatTransformationMatrix(cm[0], cm[1], cm[2], cm[3], cm[4], cm[5]));
      const mine = objs.filter(o => o.page === i);
      for (const o of mine) if (o.cover) page.drawRectangle({ x: o.cover.x, y: H - o.cover.y - o.cover.h, width: o.cover.w, height: o.cover.h, color: O.hexRgb(o.cover.bg) });
      for (const o of mine) {
        if (o.type === 'mark') {
          for (const r of o.rects) page.drawRectangle(Object.assign({ x: r.x, y: H - r.y - r.h, width: r.w, height: r.h, color: O.hexRgb(o.color) }, o.kind === 'hl' ? { opacity: 0.45, blendMode: Lb.BlendMode.Multiply } : {}));
        } else if (o.type === 'ink') {
          const ops = [Lb.pushGraphicsState(), Lb.setLineWidth(o.width), Lb.setLineCap(1), Lb.setLineJoin(1), Lb.setStrokingColor(O.hexRgb(o.color)), Lb.moveTo(o.pts[0][0], H - o.pts[0][1])];
          for (let j = 1; j < o.pts.length; j++) ops.push(Lb.lineTo(o.pts[j][0], H - o.pts[j][1]));
          ops.push(Lb.stroke(), Lb.popGraphicsState());
          page.pushOperators(...ops);
        } else if (o.type === 'image') {
          const emb = images[o.src] || (images[o.src] = /^data:image\/png/i.test(o.src) ? await doc.embedPng(P.dataUrlBytes(o.src)) : await doc.embedJpg(P.dataUrlBytes(o.src)));
          page.drawImage(emb, { x: o.x, y: H - o.y - o.h, width: o.w, height: o.h });
        } else if (o.type === 'text' && o.text.trim()) {
          const fam = o.fam || 'sans', F = fonts[fam] || (fonts[fam] = await O.fonts(doc, fam));
          const lines = O.layoutText([{ t: o.text }], 1e7, { size: o.size, fonts: F, family: fam, bold: o.bold, italic: o.italic, color: o.color });
          for (let j = 0; j < lines.length; j++) {
            const ln = lines[j], lw = ln.w, x = o.align === 'center' ? o.x + (o.w - lw) / 2 : o.align === 'right' ? o.x + o.w - lw : o.x, base = o.size * 0.96;
            await O.drawLine(page, doc, ln, x, o.y0 + j * o.lh - base, lw + 4, { size: o.size, base, pageH: H, color: o.color, align: 'left', keepSide: true });
          }
        }
      }
      page.pushOperators(Lb.popGraphicsState());
    }
    return doc.save();
  };
})(window);
