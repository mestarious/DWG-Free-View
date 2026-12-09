/* PDF Tools — document operations. Everything here takes and returns bytes, with no UI. */
(function (g) {
  'use strict';
  const P = g.PDFT, O = P.ops = {};
  const A4 = [595.28, 841.89];
  O.SIZES = { a4: A4, a3: [841.89, 1190.55], a5: [419.53, 595.28], letter: [612, 792], legal: [612, 1008] };
  const L = () => g.PDFLib;
  const tick = () => P.sleep(0);

  /* ---------- page ranges ---------- */
  /** "1-3, 5, 8-" → zero-based indices, in the order written. Throws on nonsense. */
  O.parseRange = (str, n) => {
    const out = [];
    for (const part of String(str || '').replace(/\s*-\s*/g, '-').split(/[,;\s]+/).filter(Boolean)) {
      const m = /^(\d*)\s*(-)?\s*(\d*)$/.exec(part);
      if (!m || (!m[1] && !m[3])) throw new Error('"' + part + '" is not a page range. Use something like 1-3, 5, 8-10.');
      let a = m[1] ? +m[1] : 1, b = m[2] ? (m[3] ? +m[3] : n) : a;
      if (a < 1 || b < 1 || a > n || b > n) throw new Error('This PDF has ' + n + ' page' + (n === 1 ? '' : 's') + '; "' + part + '" is outside that.');
      const step = a <= b ? 1 : -1;
      for (let i = a; ; i += step) { out.push(i - 1); if (i === b) break; }
    }
    if (!out.length) throw new Error('Type the pages to use, for example 1-3, 5.');
    return out;
  };

  /* ---------- structure ---------- */
  O.pageCount = async (bytes, pw) => (await P.loadLib(bytes, pw)).getPageCount();
  O.numberPages = async (bytes, options, pw, prog) => {
    const start = Number(options.start);
    if (!Number.isSafeInteger(start) || start < 1) throw new Error('Enter a whole starting number of 1 or more.');
    const doc = await P.loadLib(bytes, pw), range = String(options.range || '').trim();
    const pages = range ? Array.from(new Set(O.parseRange(range, doc.getPageCount()))).sort((a, b) => a - b) : doc.getPageIndices();
    if (!Number.isSafeInteger(start + (pages.length - 1))) throw new Error('Choose a smaller starting number.');
    const lib = L(), font = await doc.embedFont(lib.StandardFonts.Helvetica);
    for (let i = 0; i < pages.length; i++) {
      if (i % 12 === 0) { if (prog) prog('Numbering page ' + (i + 1) + ' of ' + pages.length, i / pages.length); await tick(); }
      const page = doc.getPage(pages[i]), box = page.getCropBox();
      const rot = ((page.getRotation().angle % 360) + 360) % 360;
      const sideways = rot === 90 || rot === 270;
      const width = sideways ? box.height : box.width, height = sideways ? box.width : box.height;
      const label = String(start + i), textUnits = font.widthOfTextAtSize(label, 1);
      const size = Math.min(11, width * 0.8 / textUnits, height * 0.25);
      const margin = Math.min(18, width * 0.1, height * 0.1);
      const textWidth = textUnits * size;
      const across = options.align === 'left' ? margin : options.align === 'right' ? width - textWidth - margin : (width - textWidth) / 2;
      // Map the visible footer baseline into page coordinates, including the CropBox origin.
      let x = box.x + across, y = box.y + margin;
      if (rot === 90) { x = box.x + box.width - margin; y = box.y + across; }
      else if (rot === 180) { x = box.x + box.width - across; y = box.y + box.height - margin; }
      else if (rot === 270) { x = box.x + margin; y = box.y + box.height - across; }
      page.drawText(label, { x, y, size, font, color: lib.rgb(0, 0, 0), rotate: lib.degrees(rot) });
    }
    return doc.save();
  };
  O.merge = async (list, prog) => {
    await P.libs();
    const out = await L().PDFDocument.create();
    for (let i = 0; i < list.length; i++) {
      if (prog) prog('Merging ' + (i + 1) + ' of ' + list.length, i / list.length);
      const src = await P.loadLib(list[i].bytes, list[i].pw);
      (await out.copyPages(src, src.getPageIndices())).forEach(p => out.addPage(p));
      await tick();
    }
    return out.save();
  };
  O.extract = async (bytes, indices, pw) => {
    const src = await P.loadLib(bytes, pw), out = await L().PDFDocument.create();
    (await out.copyPages(src, indices)).forEach(p => out.addPage(p));
    return out.save();
  };
  O.split = async (bytes, groups, pw, prog) => {
    const src = await P.loadLib(bytes, pw), res = [];
    for (let i = 0; i < groups.length; i++) {
      if (prog) prog('Writing part ' + (i + 1) + ' of ' + groups.length, i / groups.length);
      const out = await L().PDFDocument.create();
      (await out.copyPages(src, groups[i])).forEach(p => out.addPage(p));
      res.push(await out.save()); await tick();
    }
    return res;
  };
  /**
   * Rebuild a document from a page list.
   * items: [{ src: key, idx, rot }] | [{ blank: [w,h] }] | [{ image: bytes }] ; sources: { key: { bytes, pw } }
   */
  O.build = async (items, sources, prog) => {
    await P.libs();
    const out = await L().PDFDocument.create(), loaded = {};
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (prog && i % 5 === 0) prog('Building page ' + (i + 1) + ' of ' + items.length, i / items.length);
      if (it.blank) out.addPage(it.blank);
      else if (it.image) await addImagePage(out, it.image, { page: 'a4' });
      else if (it.flipH) {
        const s = loaded[it.src] || (loaded[it.src] = await P.loadLib(sources[it.src].bytes, sources[it.src].pw));
        const srcPage = s.getPage(it.idx);
        const { width, height } = srcPage.getSize();
        const baseRot = srcPage.getRotation().angle;
        const embedded = await out.embedPage(srcPage);
        const pg = out.addPage([width, height]);
        const finalRot = (((baseRot + (it.rot || 0)) % 360) + 360) % 360;
        if (finalRot) pg.setRotation(L().degrees(finalRot));
        pg.drawPage(embedded, { x: width, y: 0, xScale: -1, yScale: 1 });
      } else {
        const s = loaded[it.src] || (loaded[it.src] = await P.loadLib(sources[it.src].bytes, sources[it.src].pw));
        const [pg] = await out.copyPages(s, [it.idx]);
        if (it.rot) pg.setRotation(L().degrees(((pg.getRotation().angle + it.rot) % 360 + 360) % 360));
        out.addPage(pg);
      }
      if (i % 8 === 7) await tick();
    }
    return out.save();
  };

  /* ---------- lock / unlock ---------- */
  O.lock = async (bytes, password, pw) => {
    const doc = await P.loadLib(bytes, pw);
    doc.encrypt({ userPassword: password, ownerPassword: password, permissions: { printing: 'highResolution', modifying: true, copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true } });
    return doc.save({ useObjectStreams: false });
  };
  O.isLocked = async bytes => {
    await P.libs();
    try { await L().PDFDocument.load(bytes, { updateMetadata: false }); return false; } catch (e) { return /encrypt|password/i.test(e.message || ''); }
  };
  O.unlock = async (bytes, password) => {
    await P.libs();
    let doc;
    try { doc = await L().PDFDocument.load(bytes, { updateMetadata: false, password: password || '' }); }
    catch (e) { throw new Error(/incorrect|password/i.test(e.message || '') ? 'That password is not correct.' : 'This PDF could not be unlocked.'); }
    return doc.save();
  };

  /* ---------- images → PDF ---------- */
  /** Normalise any picture (EXIF rotation, transparency, huge size) to a JPEG. */
  O.toJpeg = async (bytes, type, maxDim, q, filter) => {
    const im = await P.bytesImage(bytes, type || 'image/jpeg');
    const k = Math.min(1, (maxDim || 2400) / Math.max(im.naturalWidth, im.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    if (filter === 'gray') x.filter = 'grayscale(1) contrast(1.15)';
    else if (filter === 'bw') x.filter = 'grayscale(1) contrast(1.9) brightness(1.12)';
    x.drawImage(im, 0, 0, c.width, c.height);
    return { bytes: await P.blobBytes(await P.canvasBlob(c, 'image/jpeg', q || 0.86)), w: c.width, h: c.height };
  };
  async function addImagePage(doc, bytes, o) {
    const j = bytes.w ? bytes : await O.toJpeg(bytes, o.type, 2400, 0.86, o.filter);
    const emb = await doc.embedJpg(j.bytes);
    if (o.page === 'fit' || !o.page) { const w = A4[0], h = w * j.h / j.w; doc.addPage([w, h]).drawImage(emb, { x: 0, y: 0, width: w, height: h }); return; }
    let [pw, ph] = O.SIZES[o.page] || A4;
    if (j.w > j.h) [pw, ph] = [ph, pw];
    const m = o.margin == null ? 24 : o.margin, k = Math.min((pw - 2 * m) / j.w, (ph - 2 * m) / j.h), w = j.w * k, h = j.h * k;
    doc.addPage([pw, ph]).drawImage(emb, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  }
  O.imagesToPdf = async (imgs, o, prog) => {
    await P.libs(); o = o || {};
    const doc = await L().PDFDocument.create();
    for (let i = 0; i < imgs.length; i++) {
      if (prog) prog('Adding picture ' + (i + 1) + ' of ' + imgs.length, i / imgs.length);
      await addImagePage(doc, imgs[i].bytes, { page: o.page || 'fit', margin: o.margin, type: imgs[i].type, filter: o.filter });
      await tick();
    }
    return doc.save();
  };

  /* ---------- flowing text layout (Text → PDF, Word → PDF) ---------- */
  const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
  const charsets = new WeakMap();
  function canEncode(font, s) {
    let set = charsets.get(font);
    if (!set) { set = new Set(font.getCharacterSet()); charsets.set(font, set); }
    for (const ch of s) { const c = ch.codePointAt(0); if (c !== 10 && c !== 13 && !set.has(c)) return false; }
    return true;
  }
  O.canEncode = canEncode;
  const clean = s => String(s).replace(/\t/g, '    ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f​﻿]/g, '').replace(/\r\n?/g, '\n');
  const hexRgb = c => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c || ''); return m ? L().rgb(parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255) : L().rgb(0, 0, 0); };
  O.hexRgb = hexRgb;

  O.fonts = async (doc, family) => {
    const S = L().StandardFonts, f = {
      sans: [S.Helvetica, S.HelveticaBold, S.HelveticaOblique, S.HelveticaBoldOblique],
      serif: [S.TimesRoman, S.TimesRomanBold, S.TimesRomanItalic, S.TimesRomanBoldItalic],
      mono: [S.Courier, S.CourierBold, S.CourierOblique, S.CourierBoldOblique]
    }[family] || null;
    const use = f || [S.Helvetica, S.HelveticaBold, S.HelveticaOblique, S.HelveticaBoldOblique];
    const e = []; for (const n of use) e.push(await doc.embedFont(n));
    return { r: e[0], b: e[1], i: e[2], bi: e[3], pick(b, i) { return b ? (i ? e[3] : e[1]) : (i ? e[2] : e[0]); } };
  };
  const cssFamily = fam => fam === 'serif' ? 'Georgia, "Times New Roman", serif' : fam === 'mono' ? '"Courier New", monospace' : 'Roboto, "Noto Sans", Arial, sans-serif';

  /**
   * Break styled runs into lines no wider than `width`.
   * runs: [{ t, b, i, color }] ; returns [{ segs:[{t,font,x,w,color}] , w } | { raster:text, rtl, w }]
   */
  O.layoutText = (runs, width, o) => {
    const size = o.size, F = o.fonts, whole = clean(runs.map(r => r.t).join(''));
    if (!canEncode(F.r, whole)) return rasterLines(whole, width, o, runs.some(r => r.b) && runs.every(r => r.b || !r.t.trim()), runs.length && runs.every(r => r.i || !r.t.trim()));
    const lines = []; let cur = { segs: [], w: 0 }, pendingSpace = 0;
    const push = () => { lines.push(cur); cur = { segs: [], w: 0 }; pendingSpace = 0; };
    for (const r of runs) {
      const font = F.pick(r.b || o.bold, r.i || o.italic), sp = font.widthOfTextAtSize(' ', size);
      const parts = clean(r.t).split(/(\n| +)/);
      for (const part of parts) {
        if (!part) continue;
        if (part === '\n') { push(); continue; }
        if (/^ +$/.test(part)) { pendingSpace += sp * part.length; continue; }
        let word = part, w = font.widthOfTextAtSize(word, size);
        if (cur.segs.length && cur.w + pendingSpace + w > width) push();
        while (w > width && word.length > 1) {             // a single word wider than the line: split it
          let n = word.length; while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > width) n--;
          const head = word.slice(0, n), hw = font.widthOfTextAtSize(head, size);
          cur.segs.push({ t: head, font, x: cur.w + pendingSpace, w: hw, color: r.color }); cur.w += pendingSpace + hw; push();
          word = word.slice(n); w = font.widthOfTextAtSize(word, size);
        }
        if (cur.segs.length) cur.w += pendingSpace;
        const last = cur.segs[cur.segs.length - 1];
        if (last && last.font === font && last.color === r.color && pendingSpace) { last.t += ' '.repeat(Math.max(1, Math.round(pendingSpace / sp))) + word; last.w = cur.w + w - last.x; }
        else if (last && last.font === font && last.color === r.color) { last.t += word; last.w += w; }
        else cur.segs.push({ t: word, font, x: cur.w, w, color: r.color });
        cur.w += w; pendingSpace = 0;
      }
    }
    if (cur.segs.length || !lines.length) lines.push(cur);
    return lines;
  };
  let measCtx = null;
  function rasterLines(text, width, o, bold, italic) {
    measCtx = measCtx || document.createElement('canvas').getContext('2d');
    const font = (italic || o.italic ? 'italic ' : '') + (bold || o.bold ? 'bold ' : '') + o.size + 'px ' + cssFamily(o.family);
    measCtx.font = font;
    const out = [];
    for (const para of text.split('\n')) {
      const rtl = RTL.test(para), words = para.split(/ +/);
      let line = '';
      for (const wd of words) {
        const t = line ? line + ' ' + wd : wd;
        if (line && measCtx.measureText(t).width > width) { out.push({ raster: line, rtl, w: measCtx.measureText(line).width, font, color: o.color }); line = wd; } else line = t;
      }
      out.push({ raster: line, rtl, w: measCtx.measureText(line).width, font, color: o.color });
    }
    return out;
  }
  /** Draw one laid-out line. (x, yTop) is its top-left in a y-up page of height pageH. */
  O.drawLine = async (page, doc, line, x, yTop, width, o) => {
    const size = o.size, align = o.align || 'left', base = o.base == null ? size * 0.96 : o.base;
    if (line.raster != null) {
      if (!line.raster.trim()) return;
      const K = 3, RH = size * 1.45, c = document.createElement('canvas'), wpx = Math.max(4, Math.ceil(Math.min(width, line.w + 4) * K));
      c.width = wpx; c.height = Math.ceil(RH * K);
      const cx = c.getContext('2d'); cx.scale(K, K); cx.font = line.font; cx.fillStyle = line.color || o.color || '#000'; cx.textBaseline = 'alphabetic';
      cx.direction = line.rtl ? 'rtl' : 'ltr'; cx.textAlign = line.rtl ? 'right' : 'left';
      cx.fillText(line.raster, line.rtl ? wpx / K - 1 : 1, size);
      const emb = await doc.embedPng(await P.blobBytes(await P.canvasBlob(c, 'image/png')));
      const w = wpx / K, a = line.rtl && align === 'left' && !o.keepSide ? 'right' : align;
      const dx = a === 'center' ? (width - w) / 2 : a === 'right' ? width - w : 0;
      page.drawImage(emb, { x: x + dx, y: o.pageH - (yTop + base - size) - RH, width: w, height: RH });
      return;
    }
    const dx = align === 'center' ? (width - line.w) / 2 : align === 'right' ? width - line.w : 0;
    for (const s of line.segs) page.drawText(s.t, { x: x + dx + s.x, y: o.pageH - yTop - base, size, font: s.font, color: hexRgb(s.color || o.color || '#000000') });
  };

  class Flow {
    constructor(doc, fonts, o) { o = o || {}; this.doc = doc; this.F = fonts; this.family = o.family || 'sans'; [this.W, this.H] = o.size || A4; this.m = o.margin == null ? 56 : o.margin; this.page = null; this.pages = 0; this.newPage(); }
    get cw() { return this.W - 2 * this.m; }
    newPage() { this.page = this.doc.addPage([this.W, this.H]); this.y = this.m; this.pages++; }
    room(h) { if (this.y + h > this.H - this.m + 0.01 && this.y > this.m) this.newPage(); }
    gap(h) { if (this.y > this.m) this.y = Math.min(this.H - this.m, this.y + h); }
    async para(runs, o) {
      o = Object.assign({ size: 11, align: 'left', indent: 0, after: 6 }, o || {});
      const lh = o.lh || o.size * 1.38, x = this.m + o.indent, width = this.cw - o.indent;
      const lines = O.layoutText(runs, width, { size: o.size, fonts: this.F, family: this.family, bold: o.bold, italic: o.italic, color: o.color });
      for (let i = 0; i < lines.length; i++) {
        this.room(lh);
        if (i === 0 && o.bullet) this.page.drawText(o.bullet, { x: x - o.bulletW, y: this.H - this.y - o.size * 0.96, size: o.size, font: this.F.r, color: hexRgb('#000000') });
        await O.drawLine(this.page, this.doc, lines[i], x, this.y, width, { size: o.size, lh, align: o.align, pageH: this.H, color: o.color });
        this.y += lh;
        if (i % 40 === 39) await tick();
      }
      this.gap(o.after);
    }
    async image(jpeg) {
      const emb = await this.doc.embedJpg(jpeg.bytes);
      const k = Math.min(1, this.cw / (jpeg.w * 0.75), (this.H - 2 * this.m) / (jpeg.h * 0.75)), w = jpeg.w * 0.75 * k, h = jpeg.h * 0.75 * k;
      this.room(h);
      this.page.drawImage(emb, { x: this.m, y: this.H - this.y - h, width: w, height: h });
      this.y += h; this.gap(8);
    }
    async table(rows) {
      const n = Math.max(1, ...rows.map(r => r.length)), cwid = this.cw / n, pad = 4, size = 9.5, lh = size * 1.32;
      for (const row of rows) {
        const cells = row.map(c => O.layoutText(c.runs, cwid - 2 * pad, { size, fonts: this.F, family: this.family, bold: c.head }));
        const count = Math.max(1, ...cells.map(c => c.length)), fullH = count * lh + 2 * pad;
        this.room(Math.min(fullH, this.H - 2 * this.m));
        for (let offset = 0; offset < count;) {
          const fit = Math.floor((this.H - this.m - this.y - 2 * pad) / lh);
          if (fit < 1) { this.newPage(); continue; }
          const take = Math.min(fit, count - offset), h = take * lh + 2 * pad;
          for (let ci = 0; ci < n; ci++) {
            const x = this.m + ci * cwid;
            this.page.drawRectangle({ x, y: this.H - this.y - h, width: cwid, height: h, borderColor: L().rgb(0.6, 0.6, 0.6), borderWidth: 0.6 });
            const ls = cells[ci] || [];
            for (let li = offset; li < Math.min(ls.length, offset + take); li++) await O.drawLine(this.page, this.doc, ls[li], x + pad, this.y + pad + (li - offset) * lh, cwid - 2 * pad, { size, lh, pageH: this.H });
          }
          this.y += h; offset += take;
          if (offset < count) { this.newPage(); await tick(); }
        }
      }
      this.gap(10);
    }
  }
  O.Flow = Flow;

  O.textToPdf = async (text, o) => {
    await P.libs(); o = o || {};
    const doc = await L().PDFDocument.create(), fam = o.family || 'sans', fonts = await O.fonts(doc, fam);
    const flow = new Flow(doc, fonts, { size: O.SIZES[o.page] || A4, margin: o.margin, family: fam });
    const size = o.size || 12, paras = clean(text).split('\n');
    if (o.title) await flow.para([{ t: o.title, b: true }], { size: size * 1.5, after: size });
    for (let i = 0; i < paras.length; i++) { await flow.para([{ t: paras[i] }], { size, after: paras[i].trim() ? size * 0.35 : 0 }); if (i % 30 === 29) await tick(); }
    return doc.save();
  };

  /* ---------- Word ---------- */
  O.docxToHtml = async bytes => {
    const mm = await P.mammoth();
    let res;
    try { res = await mm.convertToHtml({ arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }); }
    catch (e) { throw new Error('This Word file could not be read. Only .docx files are supported (old .doc files are not).'); }
    const box = document.createElement('div'); box.innerHTML = res.value;
    box.querySelectorAll('script,style,iframe,object,embed,link,meta').forEach(n => n.remove());
    box.querySelectorAll('*').forEach(n => { for (const a of Array.from(n.attributes)) { if (/^on/i.test(a.name) || (a.name === 'href' && !/^(https?:|mailto:|#)/i.test(a.value)) || (a.name === 'src' && !/^data:image\//i.test(a.value))) n.removeAttribute(a.name); } });
    return box;
  };
  O.htmlToPdf = async (box, prog) => {
    await P.libs();
    const doc = await L().PDFDocument.create(), fonts = await O.fonts(doc, 'sans'), flow = new Flow(doc, fonts, { margin: 56 });
    const HEAD = { H1: 20, H2: 16, H3: 13.5, H4: 12, H5: 11, H6: 11 };
    const runsOf = async (el, st, out, flush) => {
      for (const n of Array.from(el.childNodes)) {
        if (n.nodeType === 3) { const t = n.nodeValue.replace(/\s+/g, ' '); if (t) out.push(Object.assign({ t }, st)); continue; }
        if (n.nodeType !== 1) continue;
        const tag = n.tagName;
        if (tag === 'BR') out.push(Object.assign({ t: '\n' }, st));
        else if (tag === 'IMG') { if (flush) { await flush(); await addImg(n); } }
        else await runsOf(n, Object.assign({}, st, (tag === 'STRONG' || tag === 'B') ? { b: true } : (tag === 'EM' || tag === 'I') ? { i: true } : tag === 'A' ? { color: '#1d4ed8' } : {}), out, flush);
      }
    };
    const addImg = async im => {
      const src = im.getAttribute('src') || ''; if (!/^data:image\//i.test(src)) return;
      try { await flow.image(await O.toJpeg(P.dataUrlBytes(src), src.slice(5, src.indexOf(';')), 1800, 0.86)); } catch (e) {}
    };
    const block = async (el, o) => {
      let runs = [];
      const flush = async () => { const r = runs; runs = []; if (r.some(x => x.t.trim())) { r[0].t = r[0].t.replace(/^ +/, ''); await flow.para(r, o); } };
      await runsOf(el, {}, runs, flush); await flush();
    };
    const list = async (el, depth) => {
      let k = 0;
      for (const li of Array.from(el.children)) {
        if (li.tagName !== 'LI') continue; k++;
        const own = li.cloneNode(true); own.querySelectorAll('ul,ol').forEach(n => n.remove());
        const bullet = el.tagName === 'OL' ? k + '.' : '•';
        await block(own, { size: 11, indent: 18 * (depth + 1), bullet, bulletW: el.tagName === 'OL' ? 16 : 11, after: 3 });
        for (const sub of Array.from(li.children)) if (sub.tagName === 'UL' || sub.tagName === 'OL') await list(sub, depth + 1);
      }
      flow.gap(4);
    };
    const kids = Array.from(box.children);
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i], tag = el.tagName;
      if (prog && i % 20 === 0) { prog('Laying out the document', i / kids.length); await tick(); }
      if (HEAD[tag]) await block(el, { size: HEAD[tag], bold: true, after: HEAD[tag] * 0.5 });
      else if (tag === 'UL' || tag === 'OL') await list(el, 0);
      else if (tag === 'TABLE') {
        const rows = [];
        for (const tr of Array.from(el.querySelectorAll('tr'))) {
          const cells = [];
          for (const td of Array.from(tr.children)) { const r = []; await runsOf(td, {}, r, null); cells.push({ runs: r.length ? r : [{ t: '' }], head: td.tagName === 'TH' }); }
          if (cells.length) rows.push(cells);
        }
        if (rows.length) await flow.table(rows);
      }
      else if (tag === 'IMG') await addImg(el);
      else await block(el, { size: 11, after: 7 });
    }
    return doc.save();
  };
  O.docxToPdf = async (bytes, prog) => O.htmlToPdf(await O.docxToHtml(bytes), prog);

  /* ---------- text extraction ---------- */
  /** Lines of text on a page, in view space (points, y down, page rotation applied). */
  O.pageLines = async (page, wantFonts) => {
    const U = g.pdfjsLib.Util, vp = page.getViewport({ scale: 1 }), tc = await page.getTextContent();
    if (wantFonts) { try { await page.getOperatorList(); } catch (e) {} }
    const fontInfo = {};
    const info = name => {
      if (fontInfo[name]) return fontInfo[name];
      const st = tc.styles[name] || {}; let real = '';
      if (wantFonts) { try { const f = page.commonObjs.get(name); real = (f && f.name) || ''; } catch (e) {} }
      const fam = /mono|courier|consol/i.test(real + ' ' + st.fontFamily) ? 'mono' : (/serif/i.test(st.fontFamily || '') && !/sans/i.test(st.fontFamily || '')) || /times|georgia|garamond|minion|cambria/i.test(real) ? 'serif' : 'sans';
      return (fontInfo[name] = { asc: isFinite(st.ascent) && st.ascent > 0 ? st.ascent : 0.85, desc: isFinite(st.descent) && st.descent < 0 ? -st.descent : 0.2, bold: /bold|black|heavy|semibold|demi/i.test(real), italic: /italic|oblique/i.test(real), fam });
    };
    const segs = [];
    for (const it of tc.items) {
      if (it.str == null || !it.str.length) continue;
      const tx = U.transform(vp.transform, it.transform), fh = Math.hypot(tx[2], tx[3]);
      if (fh < 1 || Math.abs(Math.atan2(tx[1], tx[0])) > 0.02) { if (it.str.trim()) segs.push({ skew: true, x: tx[4], base: tx[5], w: 0, size: fh, text: it.str, f: info(it.fontName) }); continue; }
      segs.push({ x: tx[4], base: tx[5], w: it.width, size: fh, text: it.str, f: info(it.fontName) });
    }
    const flat = segs.filter(s => !s.skew).sort((a, b) => Math.abs(a.base - b.base) < Math.min(a.size, b.size) * 0.4 ? a.x - b.x : a.base - b.base);
    const lines = [];
    let cur = null;
    for (const s of flat) {
      const gap = cur ? s.x - (cur.x + cur.w) : 0;
      if (cur && Math.abs(s.base - cur.base) < cur.size * 0.4 && gap < cur.size * 2.2 && gap > -cur.size * 0.6) {
        if (gap > cur.size * 0.18 && !/\s$/.test(cur.text) && !/^\s/.test(s.text)) cur.text += ' ';
        cur.text += s.text; cur.w = Math.max(cur.w, s.x + s.w - cur.x);
        if (s.text.trim() && s.size > cur.size) cur.size = s.size;
      } else {
        if (!s.text.trim()) continue;
        cur = { x: s.x, base: s.base, w: s.w, size: s.size, text: s.text, f: s.f }; lines.push(cur);
      }
    }
    const out = lines.filter(l => l.text.trim()).map(l => ({ x: l.x, y: l.base - l.size * l.f.asc, w: l.w, h: l.size * (l.f.asc + l.f.desc), base: l.base, size: l.size, text: l.text.replace(/\s+$/, ''), bold: l.f.bold, italic: l.f.italic, fam: l.f.fam }));
    out.pageW = vp.width; out.pageH = vp.height;
    return out;
  };
  /** Group lines into paragraphs / text blocks. */
  O.blocksOf = lines => {
    const sorted = lines.slice().sort((a, b) => a.y - b.y || a.x - b.x), blocks = [];
    for (const l of sorted) {
      let hit = null;
      for (let i = blocks.length - 1; i >= 0 && i >= blocks.length - 6; i--) {
        const b = blocks[i], last = b.lines[b.lines.length - 1];
        const gap = l.y - (last.y + last.h), overlap = Math.min(l.x + l.w, b.x + b.w) - Math.max(l.x, b.x);
        if (gap > -last.h * 0.3 && gap < last.size * 0.75 && overlap > -l.size * 0.5 && Math.abs(l.size - last.size) < last.size * 0.12 && l.bold === last.bold && Math.abs(l.base - last.base) > last.size * 0.5) { hit = b; break; }
      }
      if (hit) { hit.lines.push(l); const r = Math.max(hit.x + hit.w, l.x + l.w), bt = Math.max(hit.y + hit.h, l.y + l.h); hit.x = Math.min(hit.x, l.x); hit.w = r - hit.x; hit.h = bt - hit.y; }
      else blocks.push({ x: l.x, y: l.y, w: l.w, h: l.h, lines: [l] });
    }
    for (const b of blocks) {
      const ls = b.lines, f = ls[0];
      b.size = f.size; b.bold = f.bold; b.italic = f.italic; b.fam = f.fam;
      b.lh = ls.length > 1 ? (ls[ls.length - 1].base - ls[0].base) / (ls.length - 1) : f.size * 1.25;
      b.text = ls.map(l => l.text).join('\n');
      b.align = 'left';
      if (ls.length > 1) {
        const dev = fn => { const v = ls.map(fn), m = v.reduce((a, c) => a + c, 0) / v.length; return Math.max(...v.map(x => Math.abs(x - m))); };
        const dl = dev(l => l.x), dc = dev(l => l.x + l.w / 2), dr = dev(l => l.x + l.w), tol = f.size * 0.25;
        if (dl > tol && dc < dl * 0.5 && dc <= dr) b.align = 'center'; else if (dl > tol && dr < dl * 0.5) b.align = 'right';
      } else if (lines.pageW && Math.abs((f.x + f.w / 2) - lines.pageW / 2) < 2 && f.w < lines.pageW * 0.8) b.align = 'center';
    }
    return blocks;
  };
  O.pageText = async page => O.blocksOf(await O.pageLines(page)).map(b => b.lines.map(l => l.text).join(' ')).join('\n\n');

  /* ---------- PDF → Word ---------- */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  /** Minimal ZIP writer (stored, no compression). files: [{ name, bytes }] */
  O.zip = files => {
    const enc = new TextEncoder(), parts = [], central = []; let off = 0;
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.bytes), h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, 0, true); h.setUint16(12, 0x21, true);
      h.setUint32(14, crc, true); h.setUint32(18, f.bytes.length, true); h.setUint32(22, f.bytes.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      parts.push(new Uint8Array(h.buffer), name, f.bytes);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, 0, true); c.setUint16(14, 0x21, true);
      c.setUint32(16, crc, true); c.setUint32(20, f.bytes.length, true); c.setUint32(24, f.bytes.length, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
      central.push(new Uint8Array(c.buffer), name);
      off += 30 + name.length + f.bytes.length;
    }
    const csize = central.reduce((a, b) => a + b.length, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
    const all = parts.concat(central, [new Uint8Array(e.buffer)]), out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
    let p = 0; for (const a of all) { out.set(a, p); p += a.length; }
    return out;
  };
  const xml = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  /** paragraphs: [{ text, size, bold, italic, align, pageBreak }] → .docx bytes */
  O.makeDocx = paras => {
    const body = paras.map(p => {
      if (p.pageBreak) return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
      const rpr = (p.bold ? '<w:b/>' : '') + (p.italic ? '<w:i/>' : '') + '<w:sz w:val="' + Math.round(P.clamp(p.size || 11, 6, 72) * 2) + '"/>';
      const lines = String(p.text).split('\n');
      return '<w:p><w:pPr>' + (p.align && p.align !== 'left' ? '<w:jc w:val="' + p.align + '"/>' : '') + '<w:spacing w:after="120"/></w:pPr>' +
        lines.map((t, i) => '<w:r><w:rPr>' + rpr + '</w:rPr>' + (i ? '<w:br/>' : '') + '<w:t xml:space="preserve">' + xml(t) + '</w:t></w:r>').join('') + '</w:p>';
    }).join('');
    const enc = new TextEncoder(), H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    return O.zip([
      { name: '[Content_Types].xml', bytes: enc.encode(H + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>') },
      { name: '_rels/.rels', bytes: enc.encode(H + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>') },
      { name: 'word/document.xml', bytes: enc.encode(H + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>') }
    ]);
  };
  O.pdfToDocx = async (bytes, pw, prog) => {
    const doc = await P.openPdf(bytes, { password: pw });
    try {
      const paras = []; let chars = 0;
      for (let i = 1; i <= doc.numPages; i++) {
        if (prog) prog('Reading page ' + i + ' of ' + doc.numPages, (i - 1) / doc.numPages);
        const page = await doc.getPage(i), blocks = O.blocksOf(await O.pageLines(page, true));
        if (i > 1) paras.push({ pageBreak: true });
        for (const b of blocks) { const text = b.lines.map(l => l.text).join(' '); chars += text.trim().length; paras.push({ text, size: Math.round(b.size * 2) / 2, bold: b.bold, italic: b.italic, align: b.align }); }
        page.cleanup(); await tick();
      }
      if (!chars) throw new Error('This PDF has no selectable text (it is probably a scan), so there is nothing to put in a Word file.');
      return O.makeDocx(paras);
    } finally { doc.destroy(); }
  };

  /* ---------- rendering ---------- */
  O.renderPage = async (page, scale, o) => {
    o = o || {};
    let vp = page.getViewport({ scale });
    const maxPx = o.maxPx || 8e6;
    if (vp.width * vp.height > maxPx) { scale *= Math.sqrt(maxPx / (vp.width * vp.height)); vp = page.getViewport({ scale }); }
    const c = o.canvas || document.createElement('canvas'); c.width = Math.max(1, Math.floor(vp.width)); c.height = Math.max(1, Math.floor(vp.height));
    const ctx = c.getContext('2d', { alpha: false }); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    const task = page.render({ canvasContext: ctx, viewport: vp, background: '#ffffff' });
    if (o.onTask) o.onTask(task);
    await task.promise;
    return c;
  };
  O.pdfToImages = async (bytes, o, prog) => {
    o = o || {};
    const doc = await P.openPdf(bytes, { password: o.pw });
    try {
      const out = [], type = o.type === 'png' ? 'image/png' : 'image/jpeg', pages = o.pages || Array.from({ length: doc.numPages }, (_, i) => i);
      for (let k = 0; k < pages.length; k++) {
        if (prog) prog('Rendering page ' + (k + 1) + ' of ' + pages.length, k / pages.length);
        const page = await doc.getPage(pages[k] + 1), c = await O.renderPage(page, o.scale || 2);
        out.push({ page: pages[k] + 1, w: c.width, h: c.height, bytes: await P.blobBytes(await P.canvasBlob(c, type, o.q || 0.9)) });
        c.width = c.height = 1; page.cleanup(); await tick();
      }
      return out;
    } finally { doc.destroy(); }
  };
  O.pdfToLongImage = async (bytes, o, prog) => {
    o = o || {};
    const doc = await P.openPdf(bytes, { password: o.pw });
    try {
      const sizes = [];
      for (let i = 1; i <= doc.numPages; i++) { const vp = (await doc.getPage(i)).getViewport({ scale: 1 }); sizes.push([vp.width, vp.height]); }
      const MAXH = 30000, gap = 8;
      let W = o.width || 1080, used = sizes.length;
      const total = w => sizes.slice(0, used).reduce((a, s) => a + Math.round(s[1] * w / s[0]) + gap, -gap);
      while (total(W) > MAXH && W > 620) W = Math.max(620, Math.floor(W * 0.9));
      while (used > 1 && total(W) > MAXH) used--;
      const c = document.createElement('canvas'); c.width = W; c.height = Math.min(MAXH, total(W));
      const ctx = c.getContext('2d'); ctx.fillStyle = '#e5e7eb'; ctx.fillRect(0, 0, c.width, c.height);
      let y = 0;
      for (let i = 0; i < used; i++) {
        if (prog) prog('Rendering page ' + (i + 1) + ' of ' + used, i / used);
        const page = await doc.getPage(i + 1), pc = await O.renderPage(page, W / sizes[i][0]);
        ctx.drawImage(pc, 0, y, W, Math.round(sizes[i][1] * W / sizes[i][0])); y += Math.round(sizes[i][1] * W / sizes[i][0]) + gap;
        pc.width = pc.height = 1; page.cleanup(); await tick();
      }
      return { bytes: await P.blobBytes(await P.canvasBlob(c, 'image/jpeg', 0.88)), pages: used, total: sizes.length, w: c.width, h: c.height };
    } finally { doc.destroy(); }
  };

  /* ---------- compress ---------- */
  O.LEVELS = { low: { max: 2200, q: 0.78 }, medium: { max: 1500, q: 0.62 }, high: { max: 1000, q: 0.45 } };
  O.compress = async (bytes, level, pw, prog) => {
    const doc = await P.loadLib(bytes, pw), Lb = L(), N = s => Lb.PDFName.of(s), cfg = O.LEVELS[level] || O.LEVELS.medium;
    const objs = doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof Lb.PDFRawStream && o.dict.get(N('Subtype')) === N('Image'));
    let done = 0, changed = 0;
    for (const [ref, st] of objs) {
      if (prog && done % 3 === 0) prog('Compressing pictures (' + (done + 1) + ' of ' + objs.length + ')', done / Math.max(1, objs.length));
      done++;
      try {
        const d = st.dict, look = k => d.lookup(N(k));
        if (look('ImageMask') === Lb.PDFBool.True || d.has(N('Mask')) || d.has(N('Decode'))) continue;
        let filter = look('Filter'); if (filter instanceof Lb.PDFArray) { if (filter.size() !== 1) continue; filter = filter.lookup(0); }
        const w = look('Width').asNumber(), h = look('Height').asNumber(), cs = look('ColorSpace');
        const bpc = look('BitsPerComponent') ? look('BitsPerComponent').asNumber() : 8;
        if (!(w > 0 && h > 0) || w * h < 96 * 96 || st.contents.length < 12000) continue;
        const comps = cs === N('DeviceRGB') ? 3 : cs === N('DeviceGray') ? 1 : (cs instanceof Lb.PDFArray && cs.lookup(0) === N('ICCBased')) ? (cs.lookup(1).dict.lookup(N('N')) || { asNumber: () => 0 }).asNumber() : 0;
        if (comps !== 1 && comps !== 3) continue;
        let src;
        if (filter === N('DCTDecode')) src = await P.bytesImage(st.contents, 'image/jpeg');
        else if (filter === N('FlateDecode') && bpc === 8 && !d.has(N('DecodeParms')) && !d.has(N('SMask'))) {
          const raw = Lb.decodePDFRawStream(st).decode();
          if (raw.length < w * h * comps) continue;
          const c0 = document.createElement('canvas'); c0.width = w; c0.height = h;
          const id = new ImageData(w, h), px = id.data;
          for (let i = 0, j = 0; i < w * h; i++, j += 4) { if (comps === 3) { px[j] = raw[i * 3]; px[j + 1] = raw[i * 3 + 1]; px[j + 2] = raw[i * 3 + 2]; } else px[j] = px[j + 1] = px[j + 2] = raw[i]; px[j + 3] = 255; }
          c0.getContext('2d').putImageData(id, 0, 0); src = c0;
        } else continue;
        const sw = src.naturalWidth || src.width, sh = src.naturalHeight || src.height, k = Math.min(1, cfg.max / Math.max(sw, sh));
        const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
        const cx = c.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height); cx.drawImage(src, 0, 0, c.width, c.height);
        const jpg = await P.blobBytes(await P.canvasBlob(c, 'image/jpeg', cfg.q));
        if (jpg.length >= st.contents.length * 0.92) continue;
        d.set(N('Filter'), N('DCTDecode')); d.set(N('Width'), Lb.PDFNumber.of(c.width)); d.set(N('Height'), Lb.PDFNumber.of(c.height));
        d.set(N('ColorSpace'), N('DeviceRGB')); d.set(N('BitsPerComponent'), Lb.PDFNumber.of(8)); d.delete(N('DecodeParms')); d.delete(N('Intent'));
        doc.context.assign(ref, Lb.PDFRawStream.of(d, jpg)); changed++;
      } catch (e) { /* leave this picture as it is */ }
      if (done % 4 === 0) await tick();
    }
    const out = await doc.save({ useObjectStreams: true });
    return { bytes: out.length < bytes.length ? out : bytes, before: bytes.length, after: Math.min(out.length, bytes.length), images: changed };
  };
})(window);
