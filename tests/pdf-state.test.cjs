#!/usr/bin/env node
'use strict';

/* Deterministic regression tests for asynchronous PDF viewer/editor state.
 * The real modules run with a small DOM substitute; the existing pdf.test.cjs
 * additionally exercises rendering, gestures and saved PDFs in Chromium.
 */
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
async function settle() { for (let i = 0; i < 24; i++) await Promise.resolve(); }
function check(value, message) { if (!value) throw new Error(message); }

function harness(sources) {
  const nodes = new Map(), timers = new Map(), observers = [], docs = [];
  let nextTimer = 1, sheet;
  class Node {
    constructor(id) {
      this.id = id || ''; this.style = {}; this.dataset = {}; this.events = {};
      this.children = []; this.hidden = false; this.className = ''; this.textContent = '';
      this.value = ''; this.scrollTop = this.scrollLeft = 0;
      this.clientWidth = 360; this.clientHeight = 600; this.scrollWidth = 120; this.scrollHeight = 30;
      this.classList = {
        contains: c => this.className.split(/\s+/).includes(c),
        add: c => { if (!this.classList.contains(c)) this.className += ' ' + c; },
        remove: c => { this.className = this.className.split(/\s+/).filter(x => x !== c).join(' '); },
        toggle: (c, on) => { on = on == null ? !this.classList.contains(c) : on; this.classList[on ? 'add' : 'remove'](c); }
      };
    }
    get innerHTML() { return (this.html || '') + this.children.map(n => n.innerHTML).join(''); }
    get parentNode() { return this.parent || null; }
    get isConnected() { return !this.removed; }
    contains(node) { for (; node; node = node.parent) if (node === this) return true; return false; }
    set innerHTML(value) {
      this.children.slice().forEach(child => child.remove()); this.html = value;
      if (this.id === 'pmGrid') {
        for (const m of value.matchAll(/class="pm-card[^"]*" data-key="(\d+)"/g)) { const card = new Node(); card.className = 'pm-card'; card.dataset.key = m[1]; this.appendChild(card); }
      }
      if (this.id === 'pvPages') {
        for (const m of value.matchAll(/class="pv-slot" data-i="(\d+)"/g)) {
          const slot = new Node(); slot.className = 'pv-slot'; slot.dataset.i = m[1];
          const page = new Node(); page.className = 'pv-page'; slot.appendChild(page); this.appendChild(slot);
        }
      }
    }
    get firstElementChild() { return this.children[0] || null; }
    get firstChild() { return this.children[0] || (this.html ? {} : null); }
    get offsetWidth() { return parseFloat(this.style.width) || this.clientWidth; }
    get offsetHeight() { return parseFloat(this.style.height) || this.clientHeight; }
    get offsetTop() {
      if (!this.parent || !this.classList.contains('pv-slot') || get('pvScroll').classList.contains('h')) return 0;
      return this.parent.children.slice(0, this.parent.children.indexOf(this)).reduce((s, n) => s + n.offsetHeight + 8, 0);
    }
    get offsetLeft() {
      if (!this.parent || !this.classList.contains('pv-slot') || !get('pvScroll').classList.contains('h')) return 0;
      return this.parent.children.slice(0, this.parent.children.indexOf(this)).reduce((s, n) => s + n.offsetWidth + 8, 0);
    }
    appendChild(child) { if (child.parent) child.remove(); this.children.push(child); child.parent = this; child.removed = false; return child; }
    insertBefore(child) { if (child.parent) child.remove(); this.children.unshift(child); child.parent = this; child.removed = false; }
    remove() { if (this.contains(document.activeElement)) document.activeElement = document.body; if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); this.parent = null; this.removed = true; }
    scrollIntoView() {}
    getContext() { return { drawImage() {} }; }
    addEventListener(type, fn) { (this.events[type] || (this.events[type] = [])).push(fn); }
    querySelector(selector) { return get(this.id + ':' + selector); }
    querySelectorAll() { return []; }
    setAttribute() {}
    focus() { document.activeElement = this; }
    setSelectionRange() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: this.offsetWidth, bottom: this.offsetHeight, width: this.offsetWidth, height: this.offsetHeight }; }
  }
  function get(id) { if (!nodes.has(id)) nodes.set(id, new Node(id)); return nodes.get(id); }
  function all(selector, root) {
    if (selector === '.pv-slot') return get('pvPages').children;
    if (selector === '.pe-tabs button') return ['edit', 'annotate', 'sign'].map(tab => { const n = get('tab-' + tab); n.dataset.tab = tab; return n; });
    if (selector === '[data-a=toword],[data-a=search]') return [get('pdf-word-button'), get('pdf-search-button')];
    const classes = selector.split(',').map(s => s.slice(1));
    const found = [];
    function walk(n) { for (const c of n.children) { if (classes.some(k => c.classList.contains(k))) found.push(c); walk(c); } }
    walk(root || get('root')); return found;
  }
  const document = {
    activeElement: null, body: get('body'), documentElement: { style: {} },
    createElement: () => new Node(),
    createDocumentFragment: () => new Node()
  };
  const view = { dir: 'v', bg: 'orig', pbp: false, keep: false };
  const meta = { view, recent: [], fav: {}, folders: [], trash: [], sigs: [] };
  const P = {
    stack: [], $: s => get(s.slice(1)), $$: all, esc: s => String(s), ic: () => '',
    el: html => { const m = /id="([^"]+)"/.exec(html), n = m ? get(m[1]) : new Node(); const c = /class="([^"]+)"/.exec(html); if (c) n.className = c[1]; n.innerHTML = html; return n; },
    root: () => get('root'), isOpen: () => true, open: () => {}, renderList: () => {},
    clamp: (n, a, b) => Math.max(a, Math.min(b, n)), meta: () => meta,
    saveMeta: () => {}, pushBack: fn => { P.stack.push(fn); return fn; },
    dropBack: fn => { P.stack = P.stack.filter(f => f !== fn); },
    run: async (label, fn) => { try { return await fn({ set() {} }); } catch (e) { return undefined; } },
    sleep: () => Promise.resolve(), toast: () => {}, confirm: async () => true,
    sheet: () => { sheet = new Node(); return { el: sheet, close: () => {} }; },
    FS: { read: async file => new Uint8Array([+file.id]), keepScreenOn: () => {}, orientation: () => {} },
    ops: {
      SIZES: { a4: [595, 842] },
      renderPage: async () => { const n = new Node(); n.width = 200; n.height = 300; return n; },
      pageLines: async () => [{ text: 'report', x: 20, y: 40, w: 80, h: 14, size: 12, base: 50 }],
      blocksOf: lines => lines.map(l => Object.assign({}, l, { lines: [l], lh: 15, align: 'left' }))
    },
    openPdf: async bytes => {
      const id = bytes[0];
      const doc = {
        id, numPages: 4, _pw: '',
        getPage: async i => ({ id, index: i, getViewport: () => ({ width: 595, height: 842 }) }),
        destroy: async () => { doc.destroyed = true; }
      };
      docs.push(doc); return doc;
    }
  };
  class Observer {
    constructor(fn) { this.fn = fn; this.targets = []; observers.push(this); }
    observe(n) { this.targets.push(n); }
    disconnect() { this.targets = []; }
    flush() { this.fn(this.targets.map(target => ({ target, isIntersecting: true }))); }
  }
  const window = { PDFT: P, devicePixelRatio: 1, addEventListener: () => {} };
  const timeout = fn => { const id = nextTimer++; timers.set(id, fn); return id; };
  const clear = id => timers.delete(id);
  new Function('window', 'document', 'IntersectionObserver', 'setTimeout', 'clearTimeout', 'navigator', sources.viewer)(window, document, Observer, timeout, clear, {});
  new Function('window', 'document', 'setTimeout', 'navigator', sources.editor)(window, document, timeout, {});
  if (sources.home) new Function('window', 'document', 'setTimeout', sources.home)(window, document, timeout);
  if (sources.manage) new Function('window', 'document', 'IntersectionObserver', 'setTimeout', 'clearTimeout', 'navigator', sources.manage)(window, document, Observer, timeout, clear, {});
  P.renderList = () => {};
  function fire(node, type, matches) {
    const target = { closest: selector => matches[selector] || null };
    return Promise.all((get(node).events[type] || []).map(fn => fn({ target, preventDefault() {}, clientX: 10, clientY: 10, pointerId: 1 })));
  }
  return {
    P, V: P.viewer, E: P.edit, M: P.manage, get, docs, view, timers, document,
    open: id => P.viewer.open({ id: String(id), name: id + '.pdf', kind: 'pdf' }),
    show: () => observers.forEach(o => o.flush()),
    clickViewer: (action, i) => fire('ptViewer', 'click', { '[data-a]': { dataset: { a: action, i: String(i == null ? 0 : i) } } }),
    clickManage: action => fire('ptManage', 'click', { '#ptManage': get('ptManage'), '[data-m]': { dataset: { m: action } } }),
    pressManage: () => fire('pmGrid', 'pointerdown', { '.pm-card': get('pmGrid').children[0] }),
    direction: dir => { P.viewer.viewSheet(); for (const fn of sheet.events.click) fn({ target: { closest: s => s === '[data-d]' ? { dataset: { d: dir } } : null } }); },
    clickBlock: () => fire('pvPages', 'click', { '.pe-layer': P.viewer.pages[0].layer, '.pe-block': { dataset: { b: '0' } } }),
    textColor: color => fire('peBar', 'click', { '[data-color]': { dataset: { key: 'text', color } } })
  };
}

function coreHarness(source) {
  const loaded = [], doc = { numPages: 1 };
  const window = {};
  const document = {
    createElement: () => ({}),
    head: { appendChild(s) {
      loaded.push(s.src);
      Promise.resolve().then(() => {
        if (s.src === 'vendor/pdfjs/pdf.min.js') window.pdfjsLib = {
          GlobalWorkerOptions: {},
          getDocument: () => ({ promise: Promise.resolve(doc), destroy: async () => {} })
        };
        if (s.src === 'vendor/pdf-lib/pdf-lib.min.js') window.PDFLib = {};
        s.onload();
      });
    } }
  };
  new Function('window', 'document', 'location', 'fetch', 'URL', 'Blob', source)(
    window, document, { protocol: 'http:' }, async () => ({ ok: true, text: async () => 'worker' }),
    { createObjectURL: () => 'blob:worker' }, class {});
  return { P: window.PDFT, loaded };
}

function opsHarness(sources) {
  const mod = { exports: {} };
  new Function('module', 'exports', 'setTimeout', sources.pdfLib)(mod, mod.exports, setTimeout);
  const L = mod.exports, P = {
    libs: async () => {}, sleep: async () => {},
    loadLib: (bytes, pw) => L.PDFDocument.load(bytes, { password: pw || undefined, updateMetadata: false })
  };
  new Function('window', sources.ops)({ PDFT: P, PDFLib: L });
  return { O: P.ops, L };
}

async function run(sources, report) {
  const results = [];
  async function test(name, fn) {
    try { await fn(); results.push({ name, passed: true }); }
    catch (e) { results.push({ name, passed: false, error: e.message }); }
    if (report) report(results[results.length - 1]);
  }
  await test('a slower file open cannot replace a newer document', async () => {
    const h = harness(sources), slow = deferred();
    h.P.FS.read = async f => f.id === '1' ? slow.promise : new Uint8Array([2]);
    const old = h.open(1); await settle(); await h.open(2);
    slow.resolve(new Uint8Array([1])); check(await old === false, 'stale open should be cancelled');
    check(h.V.file.id === '2' && h.V.doc.id === 2, 'stale open replaced the current file or PDF');
  });
  await test('closing during a file read leaves the viewer closed and empty', async () => {
    const h = harness(sources), read = deferred(); h.P.FS.read = () => read.promise;
    const opening = h.open(1); await settle(); await h.V.close(true);
    read.resolve(new Uint8Array([1])); await opening;
    check(!h.V.file && !h.V.doc && !h.V.bytes && h.V.pages.length === 0, 'closed viewer was repopulated');
  });
  await test('closing PDF Tools cancels a pending viewer open', async () => {
    const h = harness(sources), read = deferred(); h.P.FS.read = () => read.promise;
    const opening = h.open(1); await settle(); h.P.close();
    read.resolve(new Uint8Array([1])); await opening;
    check(!h.V.file && !h.V.doc && h.V.pages.length === 0, 'PDF Tools closed without cancelling its pending viewer');
  });
  await test('a cancelled page-metadata load destroys only its own PDF', async () => {
    const h = harness(sources), page = deferred(), original = h.P.openPdf;
    h.P.openPdf = async bytes => { const doc = await original(bytes); if (doc.id === 1) doc.getPage = () => page.promise; return doc; };
    const opening = h.open(1); await settle(); await h.open(2);
    page.resolve({ getViewport: () => ({ width: 595, height: 842 }) }); await opening;
    check(h.V.file.id === '2' && h.V.doc.id === 2 && h.V.pages.length === 4, 'page load corrupted the new viewer');
    check(h.docs.find(d => d.id === 1).destroyed, 'cancelled PDF was not released');
    check(!h.docs.find(d => d.id === 2).destroyed, 'active PDF was released');
  });
  await test('rendering resumes after an old document render is cancelled', async () => {
    const h = harness(sources), render = deferred(), original = h.P.ops.renderPage;
    let first = true;
    h.P.ops.renderPage = (pg, k, opts) => { if (first) { first = false; return render.promise; } return original(pg, k, opts); };
    await h.open(1); h.show(); await settle();
    await h.open(2); h.show(); await settle();
    render.resolve(await original()); await settle();
    check(h.V.pages.some(p => p.canvas && p.canvas.parent === p.el), 'new document is stuck with blank pages');
  });
  await test('zoom goes far past the old 6x limit', async () => {
    const h = harness(sources); await h.open(1); h.show(); await settle();
    h.V.setZoom(40); check(h.V.zoom === 40, 'zoom stopped at ' + h.V.zoom);
    h.V.setZoom(1e6); check(h.V.zoom === 1000, 'zoom ceiling is ' + h.V.zoom);
    h.V.setZoom(0.2); check(h.V.zoom === 1, 'zoom went below fit: ' + h.V.zoom);
  });
  await test('a page already at the size cap is not redrawn when zooming further in', async () => {
    const h = harness(sources), original = h.P.ops.renderPage; let renders = 0;
    h.P.ops.renderPage = (...a) => { renders++; return original(...a); };
    await h.open(1); h.show(); await settle();
    h.V.setZoom(20); h.show(); await settle(); const before = renders;
    h.V.setZoom(200); h.show(); await settle();
    check(renders === before, 'capped page was redrawn ' + (renders - before) + ' times');
  });
  await test('closing search cancels in-flight results', async () => {
    const h = harness(sources), lines = deferred(); await h.open(1);
    h.V.lines = () => lines.promise; h.clickViewer('search');
    const search = h.V.searchFor('report'); await settle(); h.clickViewer('s-x');
    lines.resolve([{ text: 'report', x: 20, y: 40, w: 80, h: 14 }]); await search;
    check(h.V.search === null && h.get('pvCount').textContent === '', 'closed search restored its highlights');
  });
  await test('closing search clears a pending input debounce', async () => {
    const h = harness(sources); await h.open(1); h.clickViewer('search');
    for (const fn of h.get('pvSearch').events.input) fn({ target: { value: 'report' } });
    h.clickViewer('s-x');
    const pending = Array.from(h.timers.values()); h.timers.clear(); pending.forEach(fn => fn()); await settle();
    check(h.V.search === null && h.get('pvCount').textContent === '', 'debounced search ran after it closed');
  });
  await test('typing a new query immediately invalidates the previous search', async () => {
    const h = harness(sources), lines = deferred(); await h.open(1);
    h.V.lines = () => lines.promise; h.clickViewer('search');
    const search = h.V.searchFor('report'); await settle();
    for (const fn of h.get('pvSearch').events.input) fn({ target: { value: 'slab' } });
    lines.resolve([{ text: 'site report', x: 20, y: 40, w: 80, h: 14 }]); await search;
    check(h.V.search === null && h.get('pvCount').textContent === '…', 'the old query showed results while waiting for the new query');
    h.clickViewer('s-x');
  });
  await test('changing reading direction preserves the current page', async () => {
    const h = harness(sources); await h.open(1); h.V.goTo(2);
    check(h.V.current() === 2, 'fixture did not reach page 3'); h.direction('h');
    check(h.V.current() === 2, 'switching direction jumped to another page');
  });
  await test('serif and monospace text keep valid style attributes', async () => {
    const h = harness(sources); await h.open(1); await h.E.enter('edit');
    for (const fam of ['serif', 'mono']) {
      h.E.objs = [{ id: 1, type: 'text', page: 0, text: 'Report', fam, x: 20, w: 100, y0: 60, size: 14, lh: 18, color: '#ef4444', align: 'left' }];
      h.E.setTool('edittext');
      const m = /class="pe-obj[^"]*"[^>]*style="([^"]*)"/.exec(h.V.pages[0].layer.innerHTML);
      check(m && m[1].includes('color:#ef4444') && m[1].includes('text-align:left'), fam + ' font broke its style attribute');
    }
  });
  await test('formatting existing text saves even when its wording is unchanged', async () => {
    const h = harness(sources); await h.open(1); await h.E.enter('edit'); await settle();
    h.E.blockArr[0] = [{ x: 20, y: 40, w: 100, h: 14, size: 12, lh: 15, text: 'Report', fam: 'sans', align: 'left', lines: [{ base: 50 }] }];
    h.clickBlock(); check(!!h.E.editing, 'text editor did not open'); h.textColor('#ef4444'); h.E.closeEditor();
    check(h.E.objs.length === 1 && h.E.objs[0].color === '#ef4444' && h.E.dirty(), 'format-only edit was discarded');
  });
  await test('opening and closing unchanged original text creates no edit', async () => {
    const h = harness(sources); await h.open(1); await h.E.enter('edit'); await settle();
    h.E.blockArr[0] = [{ x: 20, y: 40, w: 100, h: 14, size: 12, lh: 15, text: 'Report', fam: 'sans', align: 'left', lines: [{ base: 50 }] }];
    h.clickBlock(); h.E.closeEditor();
    check(h.E.objs.length === 0 && !h.E.dirty(), 'unchanged text was marked as edited');
  });
  await test('a pending edit-mode transition cannot reopen a closed document', async () => {
    const h = harness(sources), reflow = deferred(); await h.open(1);
    h.V.reflow = true; h.V.setReflow = () => reflow.promise;
    const entering = h.E.enter('edit'); await settle(); await h.V.close(true);
    reflow.resolve(); await entering;
    check(!h.E.active && !h.V.file && !h.V.doc, 'edit mode activated after its document closed');
  });
  await test('an image load cannot insert into a later edit session', async () => {
    const h = harness(sources), image = deferred(); await h.open(1); await h.E.enter('sign');
    h.P.loadImage = () => image.promise;
    const placing = h.E.placeImage('data:image/png;base64,AA==', true);
    h.E.exit(); await h.E.enter('sign');
    image.resolve({ naturalWidth: 200, naturalHeight: 60 }); await placing;
    check(h.E.objs.length === 0 && !h.E.dirty(), 'old image was inserted into a new session');
  });
  await test('old text extraction cannot overwrite a later edit session', async () => {
    const h = harness(sources), oldLines = deferred(), newLines = deferred(); await h.open(1);
    h.V.pages[0].vis = true; let calls = 0; h.V.lines = () => (++calls === 1 ? oldLines.promise : newLines.promise);
    await h.E.enter('edit'); h.E.exit(); await h.E.enter('edit');
    oldLines.resolve([{ text: 'OLD', x: 20, y: 40, w: 80, h: 14 }]); await settle();
    check(h.E.lineArr[0] === 'loading', 'stale text overwrote the current extraction');
    newLines.resolve([{ text: 'NEW', x: 20, y: 40, w: 80, h: 14 }]); await settle();
    check(h.E.lineArr[0][0].text === 'NEW', 'current extraction did not finish');
  });
  await test('opening a PDF does not load the editing library', async () => {
    const h = coreHarness(sources.core); await h.P.openPdf(new Uint8Array([1]));
    check(h.loaded.includes('vendor/pdfjs/pdf.min.js'), 'reader was not loaded');
    check(!h.loaded.includes('vendor/pdf-lib/pdf-lib.min.js'), 'viewer unnecessarily loaded the editing library');
  });
  await test('parallel reads share one reader and worker setup', async () => {
    const h = coreHarness(sources.core);
    await Promise.all([h.P.openPdf(new Uint8Array([1])), h.P.openPdf(new Uint8Array([2]))]);
    check(h.loaded.filter(s => s === 'vendor/pdfjs/pdf.min.js').length === 1, 'reader script loaded more than once');
    await h.P.libs();
    check(h.loaded.filter(s => s === 'vendor/pdf-lib/pdf-lib.min.js').length === 1, 'editing library did not load once when requested');
  });
  await test('a large PDF opens before later-page metadata is available', async () => {
    const h = harness(sources), original = h.P.openPdf, later = deferred(), requested = [];
    h.P.openPdf = async bytes => {
      const doc = await original(bytes); doc.numPages = 500;
      doc.getPage = async i => { requested.push(i); return i === 1 ? { getViewport: () => ({ width: 595, height: 842 }) } : later.promise; };
      return doc;
    };
    let ready = false; h.open(1).then(() => { ready = true; }); await settle();
    check(ready && h.V.pages.length === 500 && requested.join() === '1', 'viewer waited for metadata from pages after the first');
  });
  await test('visible mixed-size pages resolve their actual dimensions', async () => {
    const h = harness(sources), original = h.P.openPdf;
    h.P.openPdf = async bytes => {
      const doc = await original(bytes);
      doc.getPage = async i => ({ getViewport: () => i === 2 ? { width: 842, height: 595 } : { width: 595, height: 842 } });
      return doc;
    };
    await h.open(1); h.show(); await settle();
    check(h.V.pages[1].w === 842 && h.V.pages[1].h === 595, 'mixed page dimensions were not resolved');
  });
  await test('failed page rendering shows a retry action and can recover', async () => {
    const h = harness(sources), original = h.P.ops.renderPage; let fail = true;
    h.P.ops.renderPage = async (...args) => { if (fail) { fail = false; throw new Error('temporary render failure'); } return original(...args); };
    await h.open(1); h.show(); await settle();
    check(!!h.V.pages[0].error && !h.V.pages[0].canvas, 'render failure silently left a blank page');
    await h.clickViewer('retry-page', 0); await settle();
    check(!!h.V.pages[0].canvas && !h.V.pages[0].error, 'page retry did not recover');
  });
  await test('search errors clear the pending count instead of rejecting', async () => {
    const h = harness(sources); await h.open(1); h.V.lines = async () => { throw new Error('bad text stream'); };
    await h.V.searchFor('report');
    check(h.V.search === null && h.get('pvCount').textContent === '', 'failed search stayed pending');
  });
  await test('a text extraction failure can be retried', async () => {
    const h = harness(sources); await h.open(1); let calls = 0;
    h.P.ops.pageLines = async () => { if (++calls === 1) throw new Error('temporary text failure'); return [{ text: 'recovered' }]; };
    try { await h.V.lines(0); } catch (e) {}
    const lines = await h.V.lines(0);
    check(calls === 2 && lines[0].text === 'recovered', 'a rejected text promise was cached permanently');
  });
  await test('reflow handles text extraction errors without rejecting', async () => {
    const h = harness(sources); await h.open(1); h.V.lines = async () => { throw new Error('bad text stream'); };
    await h.V.setReflow(true);
    check(h.get('pvStage').children.some(n => n.children.some(c => /Could not load/.test(c.textContent))), 'reflow did not explain the text failure');
  });
  await test('layout changes preserve the focused inline text editor', async () => {
    const h = harness(sources); await h.open(1); await h.E.enter('edit'); await settle();
    h.E.blockArr[0] = [{ x: 20, y: 40, w: 100, h: 14, size: 12, lh: 15, text: 'Report', fam: 'sans', align: 'left', lines: [{ base: 50 }] }];
    h.clickBlock(); const ta = h.E.editing.ta; ta.value = 'Still typing';
    check(h.document.activeElement === ta, 'fixture editor did not focus'); h.V.layout(true);
    check(h.document.activeElement === ta && ta.parentNode === h.V.pages[0].layer && h.E.editing.ta === ta, 'layout detached the focused editor');
  });
  await test('a save dialog cannot save or exit a later edit session', async () => {
    const h = harness(sources), dialog = deferred(); await h.open(1); await h.E.enter('edit');
    h.E.objs = [{ type: 'text', page: 0, text: 'old' }]; h.E.undo = [[]];
    let writes = 0; h.P.dialog = () => dialog.promise; h.E.apply = async () => new Uint8Array([1]);
    h.P.FS.write = async () => { writes++; return { id: '1', name: '1.pdf', kind: 'pdf' }; };
    h.V.reload = async () => true;
    const saving = h.E.topAction('done'); await settle(); h.E.exit(); await h.E.enter('edit');
    dialog.resolve('over'); await saving;
    check(writes === 0 && h.E.active, 'old dialog wrote a file or exited a newer session');
  });
  await test('closing while edits are generated cancels the pending file write', async () => {
    const h = harness(sources), apply = deferred(); await h.open(1); await h.E.enter('edit');
    h.E.objs = [{ type: 'text', page: 0, text: 'old' }]; h.E.undo = [[]];
    let writes = 0; h.P.dialog = async () => 'over'; h.E.apply = () => apply.promise;
    h.P.FS.write = async () => { writes++; return { id: '1', name: '1.pdf', kind: 'pdf' }; };
    h.V.reload = async () => true;
    const saving = h.E.topAction('done'); await settle(); h.E.exit();
    apply.resolve(new Uint8Array([1])); await saving;
    check(writes === 0, 'discarded edits were written after the editor closed');
  });
  await test('a completed save cannot reopen a different document', async () => {
    const h = harness(sources), write = deferred(); await h.open(1); await h.E.enter('edit');
    h.E.objs = [{ type: 'text', page: 0, text: 'old' }]; h.E.undo = [[]];
    h.P.dialog = async () => 'over'; h.E.apply = async () => new Uint8Array([1]); h.P.FS.write = () => write.promise;
    let reloads = 0; h.V.reload = async () => { reloads++; return true; };
    const saving = h.E.topAction('done'); await settle(); h.E.exit(); await h.open(2);
    write.resolve({ id: '1', name: '1.pdf', kind: 'pdf' }); await saving;
    check(reloads === 0 && h.V.file.id === '2', 'save completion tried to reopen the old PDF');
  });
  await test('an ordinary save still writes and reloads its document', async () => {
    const h = harness(sources); await h.open(1); await h.E.enter('edit');
    h.E.objs = [{ type: 'text', page: 0, text: 'new' }]; h.E.undo = [[]];
    h.P.dialog = async () => 'over'; h.E.apply = async () => new Uint8Array([9]);
    let writes = 0, reloads = 0;
    h.P.FS.write = async (name, bytes, opts) => { writes++; check(name === '1.pdf' && bytes[0] === 9 && opts.over.id === '1', 'wrong save target'); return { id: '1', name, kind: 'pdf' }; };
    h.V.reload = async () => { reloads++; return true; };
    await h.E.topAction('done');
    check(writes === 1 && reloads === 1 && !h.E.active, 'ordinary save stopped working');
  });
  await test('closing PDF Tools cancels an in-flight page manager open', async () => {
    const h = harness(sources), pending = deferred(); h.P.openPdf = () => pending.promise;
    const opening = h.M.open({ id: '1', name: '1.pdf' }, { bytes: new Uint8Array([1]) }); await settle();
    h.P.close(); let destroyed = false;
    pending.resolve({ numPages: 4, destroy: async () => { destroyed = true; } }); await opening;
    check(!h.M.file && Object.keys(h.M.sources).length === 0 && destroyed, 'closed manager reopened or leaked its PDF');
  });
  await test('the page manager releases only documents it owns', async () => {
    const h = harness(sources); await h.open(1); const doc = h.V.doc;
    await h.M.open(h.V.file, { bytes: h.V.bytes }); await h.M.close();
    check(h.V.doc === doc && !doc.destroyed, 'closing the manager destroyed the viewer PDF');
  });
  await test('closing page management clears pending long-press actions', async () => {
    const h = harness(sources); await h.open(1); await h.M.open(h.V.file, { bytes: h.V.bytes });
    h.pressManage(); check(h.timers.size > 0, 'fixture did not schedule long press'); await h.M.close();
    check(!h.M.press && h.timers.size <= 1, 'manager retained its pending drag');
  });
  await test('a pending insert cannot modify a new page-manager session', async () => {
    const h = harness(sources), menu = deferred(); await h.open(1); await h.M.open(h.V.file, { bytes: h.V.bytes });
    h.P.menu = () => menu.promise; const inserting = h.M.insert(); await settle();
    await h.M.close(); await h.M.open(h.V.file, { bytes: h.V.bytes });
    menu.resolve('blank'); await inserting;
    check(h.M.items.length === 4 && !h.M.dirty, 'old insert changed the new document session');
  });
  await test('closing page management before generation prevents saving', async () => {
    const h = harness(sources), build = deferred(); await h.open(1); await h.M.open(h.V.file, { bytes: h.V.bytes });
    h.M.dirty = true; h.P.dialog = async () => 'over'; h.P.ops.build = () => build.promise;
    let writes = 0; h.P.FS.write = async () => { writes++; return { id: '1', name: '1.pdf' }; };
    const saving = h.clickManage('done'); await settle(); await h.M.close(); await h.open(2);
    build.resolve(new Uint8Array([1])); await saving;
    check(writes === 0 && h.V.file.id === '2', 'closed manager saved or reopened an old PDF');
  });
  await test('page ranges accept spaces and open-ended ranges', async () => {
    const { O } = opsHarness(sources);
    check(O.parseRange('1 - 3, 5 -', 8).join() === '0,1,2,4,5,6,7', 'spaced ranges were rejected or misread');
    check(O.parseRange('- 2; 5 - 3', 8).join() === '0,1,4,3,2', 'open-start or reverse range failed');
  });
  await test('invalid page ranges are rejected', async () => {
    const { O } = opsHarness(sources);
    for (const s of ['', '0', '9', '1--3', 'one']) {
      let rejected = false; try { O.parseRange(s, 8); } catch (e) { rejected = true; }
      check(rejected, 'invalid range accepted: ' + s);
    }
  });
  await test('real PDF text conversion paginates and reloads', async () => {
    const { O } = opsHarness(sources);
    const bytes = await O.textToPdf('line\n'.repeat(130), { title: 'Site report' });
    check(bytes.length > 500 && await O.pageCount(bytes) >= 3, 'text conversion failed to paginate');
  });
  await test('real PDF merge, extract and split preserve page order', async () => {
    const { O, L } = opsHarness(sources), doc = await L.PDFDocument.create();
    doc.addPage([200, 300]); doc.addPage([400, 500]); const bytes = await doc.save();
    const merged = await O.merge([{ bytes }, { bytes }]); check(await O.pageCount(merged) === 4, 'merge lost pages');
    const extracted = await L.PDFDocument.load(await O.extract(merged, [3, 0]));
    check(extracted.getPage(0).getWidth() === 400 && extracted.getPage(1).getWidth() === 200, 'extract lost page order');
    const parts = await O.split(merged, [[0], [1, 2, 3]]);
    check(await O.pageCount(parts[0]) === 1 && await O.pageCount(parts[1]) === 3, 'split lost pages');
  });
  await test('real PDF page rebuilding preserves rotation and blank page sizes', async () => {
    const { O, L } = opsHarness(sources), doc = await L.PDFDocument.create();
    doc.addPage([200, 300]); doc.addPage([400, 500]).setRotation(L.degrees(90));
    const bytes = await doc.save(), built = await L.PDFDocument.load(await O.build(
      [{ src: 'main', idx: 1, rot: 90 }, { blank: [123, 456] }, { src: 'main', idx: 0, rot: 0 }], { main: { bytes } }));
    check(built.getPageCount() === 3 && built.getPage(0).getRotation().angle === 180, 'page rotation was not preserved');
    check(built.getPage(1).getWidth() === 123 && built.getPage(1).getHeight() === 456 && built.getPage(2).getWidth() === 200, 'blank size or reordered page was changed');
  });
  await test('long Word table cells continue onto another PDF page', async () => {
    const { O } = opsHarness(sources), draw = O.drawLine, positions = [];
    O.drawLine = async (...args) => { positions.push({ y: args[4], height: args[6].pageH, size: args[6].size }); return draw(...args); };
    const cell = { tagName: 'TD', childNodes: [{ nodeType: 3, nodeValue: 'A long table cell with concrete quantities. '.repeat(280) }] };
    const box = { children: [{ tagName: 'TABLE', querySelectorAll: () => [{ children: [cell] }] }] };
    const bytes = await O.htmlToPdf(box);
    check(await O.pageCount(bytes) > 1 && positions.length > 70, 'oversized table row was not paginated');
    check(positions.every(r => r.y >= 56 && r.y + r.size < r.height - 55), 'table text was drawn outside the page');
  });
  await test('immediately closing the viewer cancels an open before its first read', async () => {
    const h = harness(sources), opening = h.open(1);
    await h.V.close(true); await opening;
    check(!h.V.file && !h.V.doc, 'an immediate close was overtaken by the pending open');
  });
  await test('two immediate viewer opens select the last request', async () => {
    const h = harness(sources), a = h.open(1), b = h.open(2);
    await Promise.all([a, b]);
    check(h.V.file.id === '2' && h.V.doc.id === 2, 'the last viewer request did not win');
  });
  await test('immediately closing page management cancels its pending open', async () => {
    const h = harness(sources), opening = h.M.open({ id: '1', name: '1.pdf' }, { bytes: new Uint8Array([1]) });
    await h.M.close(); await opening;
    check(!h.M.file && Object.keys(h.M.sources).length === 0, 'manager opened after an immediate close');
  });
  await test('two immediate page-manager opens select the last request', async () => {
    const h = harness(sources), a = h.M.open({ id: '1', name: '1.pdf' }, { bytes: new Uint8Array([1]) });
    const b = h.M.open({ id: '2', name: '2.pdf' }, { bytes: new Uint8Array([2]) });
    await Promise.all([a, b]);
    check(h.M.file.id === '2' && h.M.sources.main.doc.id === 2, 'the last page manager request did not win');
  });
  await test('closing a PDF releases cached extracted text', async () => {
    const h = harness(sources); await h.open(1); await h.V.lines(0);
    check(Object.keys(h.V.lineCache).length > 0, 'fixture did not cache text');
    await h.V.close(true);
    check(Object.keys(h.V.lineCache).length === 0, 'closed viewer retained text from its old PDF');
  });
  await test('reopening the same shared PDF reuses its saved copy', async () => {
    const { P } = coreHarness(sources.core), FS = P.FS;
    const saved = await FS.write('report.pdf', new Uint8Array([1, 2, 3]));
    const second = await FS.write('report.pdf', new Uint8Array([4, 5, 6]));
    check(second.name === 'report (1).pdf', 'fixture did not make a numbered copy');
    check((await FS.findCopy('report.pdf', new Uint8Array([1, 2, 3]))).id === saved.id, 'same bytes were not matched');
    check((await FS.findCopy('report.pdf', new Uint8Array([4, 5, 6]))).id === second.id, 'numbered copy was not matched');
    check(await FS.findCopy('report.pdf', new Uint8Array([1, 2, 4])) === null, 'different bytes were matched');
    check(await FS.findCopy('other.pdf', new Uint8Array([1, 2, 3])) === null, 'a different name was matched');
  });
  await test('the recycle bin deletes files older than 30 days', async () => {
    const { P } = coreHarness(sources.core), FS = P.FS;
    const old = await FS.write('old.pdf', new Uint8Array([1])), fresh = await FS.write('fresh.pdf', new Uint8Array([2]));
    await FS.trash(old); await FS.trash(fresh);
    const day = 864e5, now = Date.now();
    P.meta().trash.find(t => t.name === 'old.pdf').ts = now - 31 * day;
    P.meta().trash.find(t => t.name === 'fresh.pdf').ts = now - 29 * day;
    await FS.list();
    check(P.meta().trash.map(t => t.name).join() === 'fresh.pdf', 'bin kept an expired file or dropped a recent one');
  });
  return results;
}

if (typeof module !== 'undefined') module.exports = { run };
if (typeof require === 'function' && require.main === module) {
  const fs = require('fs'), path = require('path');
  const pdf = path.resolve(__dirname, '../app/src/main/assets/www/pdf');
  run({ viewer: fs.readFileSync(path.join(pdf, 'pdf-viewer.js'), 'utf8'), editor: fs.readFileSync(path.join(pdf, 'pdf-edit.js'), 'utf8'), home: fs.readFileSync(path.join(pdf, 'pdf-home.js'), 'utf8'), core: fs.readFileSync(path.join(pdf, 'pdf-core.js'), 'utf8'), manage: fs.readFileSync(path.join(pdf, 'pdf-manage.js'), 'utf8'), ops: fs.readFileSync(path.join(pdf, 'pdf-ops.js'), 'utf8'), pdfLib: fs.readFileSync(path.join(pdf, '../vendor/pdf-lib/pdf-lib.min.js'), 'utf8') },
    r => console.log((r.passed ? '  ok   ' : '  FAIL ') + r.name + (r.error ? ' — ' + r.error : '')))
    .then(results => { const failed = results.filter(r => !r.passed).length; console.log((results.length - failed) + ' passed, ' + failed + ' failed'); if (failed) process.exitCode = 1; })
    .catch(e => { console.error(e); process.exitCode = 1; });
}
