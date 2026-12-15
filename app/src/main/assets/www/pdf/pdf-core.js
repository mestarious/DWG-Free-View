/* PDF Tools — core: namespace, icons, library loading, file storage, dialogs. */
(function (g) {
  'use strict';
  const P = g.PDFT = { stack: [] };
  const ASSET_ORIGIN = 'https://appassets.cce/';

  P.$ = (s, r) => (r || document).querySelector(s);
  P.$$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  P.esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  P.el = html => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  P.clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  P.sleep = ms => new Promise(r => setTimeout(r, ms));
  P.nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));

  /* ---------- icons (24px stroke set) ---------- */
  const I = {
    back: 'M19 12H5M11 6l-6 6 6 6', close: 'M6 6l12 12M18 6L6 18', search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4',
    more: 'M12 5v.01M12 12v.01M12 19v.01', plus: 'M12 5v14M5 12h14', check: 'M5 12l5 5 9-10',
    chevd: 'M6 9l6 6 6-6', chevr: 'M9 6l6 6-6 6', chevl: 'M15 6l-6 6 6 6',
    home: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5', recent: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 3',
    star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z', tools: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
    folder: 'M3 6h6l2 2h10v11H3z', folderPlus: 'M3 6h6l2 2h10v11H3zM12 11v5M9.5 13.5h5', sort: 'M4 6h10M4 12h7M4 18h4M17 5v14M14 16l3 3 3-3',
    select: 'M4 4h16v16H4zM8 12l3 3 5-6', share: 'M12 15V4M8 8l4-4 4 4M5 13v6h14v-6', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
    edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4', rename: 'M4 20h16M6 16l9-9 3 3-9 9H6z', info: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 11v6M12 7.5v.01',
    print: 'M7 8V3h10v5M5 8h14v9h-3M8 14h8v7H8zM5 17h3', view: 'M3 5c3-1 6-1 9 1 3-2 6-2 9-1v14c-3-1-6-1-9 1-3-2-6-2-9-1zM12 6v14',
    manage: 'M6 3h9l4 4v14H6zM14 3v5h5M12.5 12.5a2 2 0 100 4 2 2 0 000-4zM12.5 10.5v2M12.5 16.5v2', toWord: 'M5 4h14v16H5zM8 9l1.5 6 2.5-5 2.5 5L16 9',
    rotate: 'M4 12a8 8 0 0113.7-5.7L20 8M20 4v4h-4M20 12a8 8 0 01-13.7 5.7L4 16M4 20v-4h4',
    mirror: 'M12 3v18M6 9l-4 3 4 3M18 9l4 3-4 3', rotScreen: 'M8.5 3.5l12 12-5 5-12-12zM3 15a6 6 0 006 6M21 9a6 6 0 00-6-6',
    undo: 'M9 7L4 12l5 5M4 12h10a5 5 0 010 10h-2', redo: 'M15 7l5 5-5 5M20 12H10a5 5 0 000 10h2',
    text: 'M5 6V4h14v2M12 4v16M9 20h6', textPlus: 'M4 6V4h10v2M9 4v14M7 18h4M18 13v7M14.5 16.5h7', image: 'M4 5h16v14H4zM4 16l4.5-4.5 3.5 3.5 3-3 5 5M9 9.5v.01',
    highlight: 'M4 20h7M14 4l5 5-8 8H7v-4zM12 6l5 5', underline: 'M7 4v7a5 5 0 0010 0V4M5 20h14', strike: 'M5 12h14M8 7a4 3 0 018 0M16 17a4 3 0 01-8 0',
    ink: 'M3 17c3-8 5-8 6-3s3 4 5-2 4-4 7 1', sign: 'M3 17c2-6 4-9 5-8s-2 8 0 8 3-5 5-5 0 4 2 4 3-2 6-2M3 21h18', copy: 'M8 8h11v12H8zM5 16V4h10',
    insert: 'M6 3h8l4 4v14H6zM13 3v5h5M12 11v6M9 14h6', extract: 'M6 3h8l4 4v6M13 3v5h5M6 3v18h6M14 18h7M18 15l3 3-3 3', gear: 'M12 9a3 3 0 100 6 3 3 0 000-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1',
    merge: 'M4 4h10v10H4zM10 10h10v10H10z', split: 'M4 4h8v8H4zM12 12h8v8h-8zM14 6h4v4M10 18H6v-4', compress: 'M7 4v16M17 4v16M10 9l2 2 2-2M10 15l2-2 2 2M12 4v7M12 20v-7',
    lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 017 0v3M12 14.5v2', unlock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 016.8-1M12 14.5v2',
    scan: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M7 9h10M7 12h10M7 15h10', camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 10.5a3 3 0 100 6 3 3 0 000-6z',
    toImage: 'M4 4h10v10H4zM10 10h10v10H10zM13 17l2-2 3 3', longImage: 'M7 3h10v18H7zM7 9h10M7 15h10', toPdf: 'M6 3h8l4 4v14H6zM13 3v5h5M9 17v-5h1.5a1.5 1.5 0 010 3H9M14 12v5',
    import: 'M6 3h8l4 4v14H6zM13 3v5h5M12 11v7M9 15l3 3 3-3', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 100 6 3 3 0 000-6z',
    horiz: 'M4 7h16v12H4zM9 4h6M13 2l2 2-2 2', vert: 'M4 4h12v16H4zM20 9v6M18 13l2 2 2-2', reflow: 'M4 5h16M4 10h10M4 15h16M4 20h8M17 9l-2 6M19 9l2 6M15.7 13h4.6',
    page: 'M6 3h12v18H6zM14 21v-5h4', phone: 'M7 3h10v18H7zM11 18h2', expand: 'M9 4H4v5M15 20h5v-5M4 4l6 6M20 20l-6-6', up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6',
    restore: 'M4 12a8 8 0 108-8H7M10 1L7 4l3 3', pdfFile: 'M6 3h8l4 4v14H6zM13 3v5h5', wordFile: 'M6 3h8l4 4v14H6zM13 3v5h5M9 12l1 5 2-4 2 4 1-5',
    bold: 'M7 4h6a4 4 0 010 8H7zM7 12h7a4 4 0 010 8H7z', italic: 'M10 4h8M6 20h8M14 4l-4 16', open: 'M14 4h6v6M20 4l-9 9M18 13v7H4V6h7', goto: 'M5 4v16M19 4v16M9 12h6M13 9l3 3-3 3'
  };
  P.ic = (n, cls) => '<svg class="pt-ic' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + (I[n] || I.info) + '"/></svg>';

  /* ---------- formatting ---------- */
  P.fmtSize = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB' : (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
  P.fmtDate = t => { const d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate() + '/' + d.getFullYear(); };
  P.extOf = n => { const m = /\.([A-Za-z0-9]+)$/.exec(n || ''); return m ? m[1].toLowerCase() : ''; };
  P.kindOf = n => { const e = P.extOf(n); return e === 'pdf' ? 'pdf' : (e === 'doc' || e === 'docx') ? 'word' : (e === 'dwg' || e === 'dxf') ? 'cad' : e === 'txt' ? 'text' : /^(jpe?g|png|webp|gif|bmp)$/.test(e) ? 'image' : 'other'; };
  P.baseName = n => String(n || '').replace(/\.[A-Za-z0-9]+$/, '');
  P.safeName = n => {
    const name = String(n || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'file';
    const extension = name.match(/\.[A-Za-z0-9]{1,10}$/)?.[0] || '';
    return name.length <= 120 ? name : name.slice(0, 120 - extension.length) + extension;
  };

  /* ---------- bytes ---------- */
  P.toB64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
  P.fromB64 = b64 => { const s = atob(b64), out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; };
  P.dataUrlBytes = u => P.fromB64(u.slice(u.indexOf(',') + 1));
  P.blobBytes = async b => new Uint8Array(await b.arrayBuffer());
  P.canvasBlob = (c, type, q) => new Promise(res => c.toBlob(res, type || 'image/png', q));
  P.loadImage = src => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('Could not read that image.')); im.src = src; });
  P.bytesImage = async (bytes, type) => { const u = URL.createObjectURL(new Blob([bytes], { type: type || 'image/jpeg' })); try { return await P.loadImage(u); } finally { setTimeout(() => URL.revokeObjectURL(u), 4000); } };

  /* ---------- libraries ---------- */
  const scripts = {};
  P.loadScript = rel => scripts[rel] || (scripts[rel] = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = rel; s.onload = () => res(); s.onerror = () => { delete scripts[rel]; rej(new Error('Could not load ' + rel)); };
    document.head.appendChild(s);
  }));
  async function fetchAssetText(rel) {
    const urls = location.protocol === 'file:' ? [ASSET_ORIGIN + 'www/' + rel, rel] : [rel, ASSET_ORIGIN + 'www/' + rel];
    let err;
    for (const u of urls) { try { const r = await fetch(u); if (r.ok) return await r.text(); err = new Error('HTTP ' + r.status); } catch (e) { err = e; } }
    throw err;
  }
  let readerP = null, libsP = null;
  P.readerLibs = () => readerP || (readerP = (async () => {
    await P.loadScript('vendor/pdfjs/pdf.min.js');
    try {
      const src = await fetchAssetText('vendor/pdfjs/pdf.worker.min.js');
      g.pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    } catch (e) {
      await P.loadScript('vendor/pdfjs/pdf.worker.min.js');   // main-thread fallback
      g.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js';
    }
  })().catch(e => { readerP = null; throw e; }));
  // Reading a PDF does not need the larger editing library.
  P.libs = () => libsP || (libsP = Promise.all([P.readerLibs(), P.loadScript('vendor/pdf-lib/pdf-lib.min.js')])
    .then(() => undefined).catch(e => { libsP = null; throw e; }));
  P.mammoth = async () => { await P.loadScript('vendor/mammoth/mammoth.browser.min.js'); return g.mammoth; };

  /** Open bytes with pdf.js. Asks for the password when the file is locked. */
  P.openPdf = async (bytes, opts) => {
    await P.readerLibs();
    opts = opts || {};
    const task = g.pdfjsLib.getDocument({ data: bytes.slice(), password: opts.password || undefined, isEvalSupported: false, useSystemFonts: true });
    let pw = opts.password || '';
    task.onPassword = (update, reason) => {
      if (opts.noPrompt) { task.destroy(); return; }
      P.promptText(reason === 2 ? 'Wrong password — try again' : 'This PDF is locked', '', { type: 'password', placeholder: 'Password', ok: 'Open' })
        .then(v => { if (v == null) task.destroy(); else { pw = v; update(v); } });
    };
    try { const doc = await task.promise; doc._pw = pw; return doc; }
    catch (e) {
      if (e && (e.name === 'PasswordException' || /destroy/i.test(e.message || ''))) { const er = new Error('Password needed'); er.locked = true; er.silent = true; throw er; }
      throw new Error('This file could not be opened as a PDF.');
    }
  };
  /** Open bytes with pdf-lib (for writing). */
  P.loadLib = async (bytes, password) => {
    await P.libs();
    const L = g.PDFLib;
    try { return await L.PDFDocument.load(bytes, { updateMetadata: false, password: password || undefined }); }
    catch (e) {
      if (/encrypt|password/i.test(e.message || '')) {
        if (!password) { try { return await L.PDFDocument.load(bytes, { updateMetadata: false, password: '' }); } catch (e2) {} }
        const er = new Error('This PDF is locked. Unlock it first (Tools › Unlock PDF).'); er.locked = true; throw er;
      }
      throw new Error('This PDF is damaged or uses a format that cannot be edited.');
    }
  };

  /* ---------- settings / metadata ---------- */
  const KEY = 'pdft.meta.v1';
  let meta = null;
  P.meta = () => {
    if (meta) return meta;
    try { meta = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { meta = null; }
    meta = Object.assign({ recent: [], fav: {}, folders: [], trash: [], sort: 'date', filter: 'all', sigs: [], view: { dir: 'v', bg: 'orig', pbp: false, keep: false }, asked: false }, meta || {});
    return meta;
  };
  P.saveMeta = () => { try { localStorage.setItem(KEY, JSON.stringify(P.meta())); } catch (e) {} };

  /* ---------- file storage ---------- */
  const A = g.PdfAndroid;
  const NATIVE = !!(A && A.docList);
  const mem = new Map();
  let memSeq = 1, cbSeq = 1;
  const cbs = {};
  P._cb = (id, payload) => { const f = cbs[id]; if (f) { delete cbs[id]; f(payload); } };
  const nativeAsync = fn => new Promise(res => { const id = 'c' + (cbSeq++); cbs[id] = res; fn(id); });
  const parse = s => { try { return JSON.parse(s); } catch (e) { return null; } };
  const rec = o => ({ id: o.path, path: o.path, name: o.name, size: o.size, mtime: o.mtime, kind: P.kindOf(o.name), app: !!o.app });
  const uniqueMemName = name => {
    const names = new Set(Array.from(mem.values()).map(f => f.name));
    if (!names.has(name)) return name;
    const b = P.baseName(name), e = P.extOf(name);
    for (let i = 1; ; i++) { const n = b + ' (' + i + ')' + (e ? '.' + e : ''); if (!names.has(n)) return n; }
  };

  const BIN_DAYS = P.BIN_DAYS = 30;
  const FS = P.FS = {
    native: NATIVE,
    cache: [],
    /** 'all' = every document on the phone is visible, 'none' = only files added to the app. */
    perm() { return NATIVE ? A.docPerm() : 'all'; },
    requestPerm() { return NATIVE ? nativeAsync(id => A.docRequestPerm(id)) : Promise.resolve('all'); },
    async list() {
      await FS.emptyOldBin();
      if (NATIVE) {
        const arr = parse(await nativeAsync(id => A.docList(id))) || [];
        FS.cache = arr.map(rec);
      } else {
        FS.cache = Array.from(mem.values()).map(f => ({ id: f.id, path: f.id, name: f.name, size: f.bytes.length, mtime: f.mtime, kind: P.kindOf(f.name), app: true }));
      }
      return FS.cache;
    },
    byId(id) { return FS.cache.find(f => f.id === id) || null; },
    async read(file) {
      if (file.bytes) return file.bytes;
      if (NATIVE) {
        const r = await fetch(ASSET_ORIGIN + 'doc?p=' + encodeURIComponent(file.path));
        if (!r.ok) throw new Error('Could not read "' + file.name + '".');
        return new Uint8Array(await r.arrayBuffer());
      }
      const f = mem.get(file.id); if (!f) throw new Error('File not found.');
      return f.bytes;
    },
    /** A listed file with these exact bytes, saved as `name` or a "name (n)" copy, so reopening
        the same shared PDF does not save another copy each time. */
    async findCopy(name, bytes) {
      const want = P.safeName(name), base = P.baseName(want), ext = want.slice(base.length);
      const named = n => n === want || (n.startsWith(base + ' (') && n.endsWith(')' + ext) && /^\d+$/.test(n.slice(base.length + 2, n.length - ext.length - 1)));
      for (const f of FS.cache) {
        if (f.size !== bytes.length || !named(f.name)) continue;
        try {
          const have = await FS.read(f);
          if (have.length === bytes.length && have.every((b, i) => b === bytes[i])) return f;
        } catch (e) {}
      }
      return null;
    },
    /** Save bytes. opts.over = existing file to replace; otherwise a new, uniquely named file. */
    async write(name, bytes, opts) {
      opts = opts || {};
      name = P.safeName(name);
      let out;
      if (NATIVE) {
        const tok = A.docWriteBegin();
        if (!tok) throw new Error('Could not save the file (storage is not available).');
        const STEP = 384 * 1024;
        for (let i = 0; i < bytes.length; i += STEP) {
          if (!A.docWriteChunk(tok, P.toB64(bytes.subarray(i, i + STEP)))) { A.docWriteAbort(tok); throw new Error('Could not save the file (storage is full?).'); }
          if ((i / STEP) % 8 === 7) await P.sleep(0);
        }
        const r = parse(A.docWriteEnd(tok, name, opts.over ? opts.over.path : ''));
        if (!r || r.error) throw new Error((r && r.error) || 'Could not save the file.');
        out = rec(r);
      } else {
        if (opts.over && mem.has(opts.over.id)) { const f = mem.get(opts.over.id); f.bytes = bytes; f.mtime = Date.now(); out = { id: f.id, path: f.id, name: f.name, size: bytes.length, mtime: f.mtime, kind: P.kindOf(f.name), app: true }; }
        else { const id = 'm' + (memSeq++), nm = uniqueMemName(name); mem.set(id, { id, name: nm, bytes, mtime: Date.now() }); out = { id, path: id, name: nm, size: bytes.length, mtime: Date.now(), kind: P.kindOf(nm), app: true }; }
      }
      const i = FS.cache.findIndex(f => f.id === out.id);
      if (i >= 0) FS.cache[i] = out; else FS.cache.unshift(out);
      return out;
    },
    async rename(file, newName) {
      newName = P.safeName(newName);
      if (NATIVE) {
        const r = parse(A.docRename(file.path, newName));
        if (!r || r.error) throw new Error((r && r.error) || 'Could not rename the file.');
        const out = rec(r); FS._swapId(file.id, out); return out;
      }
      const f = mem.get(file.id); if (!f) throw new Error('File not found.');
      f.name = uniqueMemName(newName); const out = Object.assign({}, file, { name: f.name, kind: P.kindOf(f.name) }); FS._swapId(file.id, out); return out;
    },
    _swapId(oldId, out) {
      const m = P.meta(), i = FS.cache.findIndex(f => f.id === oldId);
      if (i >= 0) FS.cache[i] = out;
      if (oldId !== out.id) {
        m.recent.forEach(r => { if (r.id === oldId) r.id = out.id; });
        if (m.fav[oldId]) { delete m.fav[oldId]; m.fav[out.id] = 1; }
        m.folders.forEach(fo => { fo.items = fo.items.map(x => x === oldId ? out.id : x); });
        P.saveMeta();
      }
    },
    /** Move to the recycle bin. */
    async trash(file) {
      const m = P.meta();
      if (NATIVE) {
        const r = parse(A.docTrash(file.path));
        if (!r || r.error) throw new Error((r && r.error) || 'Could not delete "' + file.name + '".');
        m.trash.unshift({ tpath: r.path, name: file.name, orig: file.path, size: file.size, ts: Date.now() });
      } else {
        const f = mem.get(file.id); if (!f) return;
        mem.delete(file.id); m.trash.unshift({ tpath: 't' + file.id, name: f.name, orig: file.id, size: f.bytes.length, ts: Date.now(), _f: null }); trashMem.set('t' + file.id, f);
      }
      FS.cache = FS.cache.filter(f => f.id !== file.id);
      m.recent = m.recent.filter(r => r.id !== file.id); delete m.fav[file.id];
      m.folders.forEach(fo => { fo.items = fo.items.filter(x => x !== file.id); });
      P.saveMeta();
    },
    async restore(t) {
      const m = P.meta();
      if (NATIVE) { const r = parse(A.docRestore(t.tpath, t.orig)); if (!r || r.error) throw new Error((r && r.error) || 'Could not restore the file.'); }
      else { const f = trashMem.get(t.tpath); if (f) { mem.set(f.id, f); trashMem.delete(t.tpath); } }
      m.trash = m.trash.filter(x => x !== t); P.saveMeta();
    },
    async purge(t) {
      const m = P.meta();
      if (NATIVE) A.docDelete(t.tpath); else trashMem.delete(t.tpath);
      m.trash = m.trash.filter(x => x !== t); P.saveMeta();
    },
    /** Files stay in the recycle bin for BIN_DAYS, then are deleted for good. */
    async emptyOldBin(now = Date.now()) {
      for (const t of P.meta().trash.filter(t => t.ts > 0 && now - t.ts >= BIN_DAYS * 864e5)) { try { await FS.purge(t); } catch (e) {} }
    },
    share(files) {
      if (!files.length) return;
      if (NATIVE) { A.docShare(JSON.stringify(files.map(f => f.path))); return; }
      P.toast('Sharing is available in the Android app.');
    },
    print(file) {
      if (NATIVE) { A.docPrint(file.path); return; }
      P.toast('Printing is available in the Android app.');
    },
    openWith(file) { if (NATIVE) A.docOpenWith(file.path); else P.toast('Not available here.'); },
    keepScreenOn(on) { try { if (NATIVE && A.docKeepScreen) A.docKeepScreen(!!on); } catch (e) {} },
    orientation(mode) { try { if (NATIVE && A.docOrientation) A.docOrientation(mode); } catch (e) {} }
  };
  const trashMem = new Map();

  /* ---------- transient UI: toast, busy, sheet, dialogs ---------- */
  P.root = () => P.$('#pdfTool');
  let toastT = 0;
  P.toast = (msg, action) => {
    const t = P.$('#ptToast'); if (!t) return;
    t.innerHTML = '<span>' + P.esc(msg) + '</span>' + (action ? '<button>' + P.esc(action.label) + '</button>' : '');
    if (action) t.querySelector('button').onclick = () => { t.classList.remove('show'); action.fn(); };
    t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), action ? 6000 : 2600);
  };
  P.busy = msg => {
    const b = P.$('#ptBusy'); b.querySelector('.pt-busy-msg').textContent = msg || 'Working…';
    const bar = b.querySelector('.pt-busy-bar i'); bar.style.width = '0%'; b.querySelector('.pt-busy-bar').style.visibility = 'hidden';
    b.classList.add('show');
    return {
      set(text, frac) { if (text) b.querySelector('.pt-busy-msg').textContent = text; if (frac != null) { b.querySelector('.pt-busy-bar').style.visibility = 'visible'; bar.style.width = Math.round(P.clamp(frac, 0, 1) * 100) + '%'; } },
      done() { b.classList.remove('show'); }
    };
  };
  /** Run a long job with the busy overlay; errors become a message box. */
  P.run = async (msg, fn) => {
    const b = P.busy(msg);
    try { await P.nextFrame(); return await fn(b); }
    catch (e) { b.done(); if (!(e && e.silent)) await P.alert(e && e.message ? e.message : 'Something went wrong.'); return undefined; }
    finally { b.done(); }
  };

  P.pushBack = fn => { P.stack.push(fn); return fn; };
  P.dropBack = fn => { const i = P.stack.lastIndexOf(fn); if (i >= 0) P.stack.splice(i, 1); };

  /** Bottom sheet. Returns { el, close }. */
  P.sheet = (html, opts) => {
    opts = opts || {};
    const wrap = P.el('<div class="pt-sheet-wrap"><div class="pt-sheet' + (opts.cls ? ' ' + opts.cls : '') + '">' + html + '</div></div>');
    P.root().appendChild(wrap);
    let closed = false;
    const close = v => { if (closed) return; closed = true; P.dropBack(back); wrap.classList.remove('show'); setTimeout(() => wrap.remove(), 180); if (opts.onClose) opts.onClose(v); };
    const back = P.pushBack(() => close());
    wrap.addEventListener('click', e => { if (e.target === wrap) close(); });
    requestAnimationFrame(() => wrap.classList.add('show'));
    return { el: wrap.firstElementChild, close };
  };
  /** Action list sheet: items [{icon,label,sub,danger,value}] → resolves the chosen value. */
  P.menu = (title, items) => new Promise(res => {
    let chosen;
    const s = P.sheet((title ? '<div class="pt-sheet-title">' + P.esc(title) + '</div>' : '') + '<div class="pt-menu">' +
      items.map((it, i) => '<button class="pt-menu-item' + (it.danger ? ' danger' : '') + '" data-i="' + i + '">' + P.ic(it.icon || 'info') + '<span><b>' + P.esc(it.label) + '</b>' + (it.sub ? '<small>' + P.esc(it.sub) + '</small>' : '') + '</span>' + (it.on ? P.ic('check', 'pt-on') : '') + '</button>').join('') + '</div>',
      { onClose: () => res(chosen) });
    s.el.addEventListener('click', e => { const b = e.target.closest('.pt-menu-item'); if (b) { chosen = items[+b.dataset.i].value; s.close(); } });
  });
  /** Centered dialog. buttons [{label,value,primary,danger}] ; body may be HTML. onOpen(el) can wire inputs; collect(el) builds the result for primary. */
  P.dialog = o => new Promise(res => {
    const wrap = P.el('<div class="pt-dlg-wrap"><div class="pt-dlg">' + (o.title ? '<div class="pt-dlg-title">' + P.esc(o.title) + '</div>' : '') +
      '<div class="pt-dlg-body">' + (o.html || '<p>' + P.esc(o.text || '') + '</p>') + '</div><div class="pt-dlg-btns">' +
      o.buttons.map((b, i) => '<button data-i="' + i + '" class="' + (b.primary ? 'primary' : '') + (b.danger ? ' danger' : '') + '">' + P.esc(b.label) + '</button>').join('') + '</div></div></div>');
    P.root().appendChild(wrap);
    let closed = false;
    const close = v => { if (closed) return; closed = true; P.dropBack(back); wrap.remove(); res(v); };
    const back = P.pushBack(() => close(o.cancelValue));
    wrap.addEventListener('click', e => {
      const b = e.target.closest('.pt-dlg-btns button'); if (!b) return;
      const def = o.buttons[+b.dataset.i];
      if (def.collect) { const v = def.collect(wrap); if (v === undefined) return; close(v); } else close(def.value);
    });
    requestAnimationFrame(() => wrap.classList.add('show'));
    if (o.onOpen) o.onOpen(wrap, close);
  });
  P.alert = text => P.dialog({ text, buttons: [{ label: 'OK', value: true, primary: true }] });
  P.confirm = (text, okLabel, danger) => P.dialog({ text, cancelValue: false, buttons: [{ label: 'Cancel', value: false }, { label: okLabel || 'OK', value: true, primary: !danger, danger: !!danger }] });
  P.promptText = (title, value, o) => {
    o = o || {};
    return P.dialog({
      title, cancelValue: null,
      html: (o.note ? '<p class="pt-note">' + P.esc(o.note) + '</p>' : '') + (o.multiline
        ? '<textarea class="pt-input" rows="' + (o.rows || 8) + '" placeholder="' + P.esc(o.placeholder || '') + '">' + P.esc(value || '') + '</textarea>'
        : '<input class="pt-input" type="' + (o.type || 'text') + '" value="' + P.esc(value || '') + '" placeholder="' + P.esc(o.placeholder || '') + '" autocomplete="off">'),
      buttons: [{ label: 'Cancel', value: null }, { label: o.ok || 'OK', primary: true, collect: w => { const v = w.querySelector('.pt-input').value; return (!o.allowEmpty && !v.trim()) ? undefined : v; } }],
      onOpen: w => { const i = w.querySelector('.pt-input'); setTimeout(() => { try { i.focus(); if (i.select && !o.multiline) i.select(); } catch (e) {} }, 60); }
    });
  };

  /** Pick files from the phone through the system picker. Resolves [{name, bytes, type}]. */
  P.pickFiles = (accept, multiple, capture) => new Promise(res => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = accept || '*/*'; if (multiple) inp.multiple = true; if (capture) inp.setAttribute('capture', 'environment');
    inp.style.cssText = 'position:fixed;left:-999px;top:0;opacity:0';
    document.body.appendChild(inp);
    let done = false;
    const finish = async () => {
      if (done) return; done = true;
      const out = [];
      for (const f of Array.from(inp.files || [])) { try { out.push({ name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) }); } catch (e) {} }
      inp.remove(); res(out);
    };
    inp.addEventListener('change', finish);
    inp.addEventListener('cancel', finish);
    P._lastInput = inp;
    inp.click();
  });
})(window);
