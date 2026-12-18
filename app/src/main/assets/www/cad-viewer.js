/*
 * CAD viewer for DWG Free View — opens AutoCAD DWG (via LibreDWG,
 * compiled to WebAssembly, GPL-3.0) and DXF (via dxf-parser, MIT) fully offline,
 * draws model space on a <canvas>, and measures distance / area / perimeter with
 * object snapping. Results flow into the take-off form (L / W) or the Estimate.
 *
 * Pipeline:  file bytes → parser → normalise() → flatten() → render()
 *   normalise  maps both parsers' entity shapes onto one small schema,
 *   flatten    expands blocks (INSERT / DIMENSION) into world-space polylines,
 *              texts, snap points and closed shapes (for "pick area"),
 *   render     strokes one Path2D per colour, so pan / zoom is cheap.
 */
(function (global) {
  'use strict';

  /* ---------- constants ---------- */
  // AutoCAD Colour Index → 0xRRGGBB (index 0 / 256 are BYBLOCK / BYLAYER).
  const ACI = ('0,9y6tc,9zl6o,1edc,1ekf,73,9y70f,9zldr,50i2o,7ir40,9y6tc,9yvzz,7yjuo,7z42u,5yww0,5zbyk,4ye4g,4yqm7,2yr5s,2yyp2,9yj9c,9z2bj,7ytxc,7z90m,5z4e8,5zfpo,4yk8w,4ytrz,2yuww,2z0h2,9yvwg,9z8n3,7z400,7ze5i,5zbwg,5zjgs,4yqkg,4ywxr,2yyo0,2z2g6,9z8jk,9zeyn,7ze2o,7zj3a,5zjeo,5zn7w,4yww0,4z03j,2z2f4,2z486,9zl6o,9zla7,7zo5c,7zo86,5yccg,5ycek,4z37k,4z39b,2z668,2z67a,7hou8,8qn3z,6016o,6z5gm,4gyrk,57nm4,3q51c,4cm67,28hds,2l4iu,4zshs,7hoxr,40e80,6019i,2zl6o,4gyto,2h6v4,3q533,1hslc,28heu,2hw5c,68qrj,20r9c,4zihy,1i7ls,3qa18,188ow,33nzz,r3sw,1ufqe,1edc,4zslb,14ao,40eau,u0w,2zl8s,p34,2h6wv,f0g,1hsme,1ef3,4zsm7,14c3,40ebj,u1y,2zl9b,p3z,2h6xb,f0z,1hsmn,1egv,4zsn3,14di,40ec9,u30,2zl9u,p4v,2h6xr,f1i,1hsmx,1ein,4zsnz,14ex,40ecy,u42,2zlad,p5r,2h6y7,f21,1hsn6,1ekf,4zsov,14gc,40edo,u54,2zlaw,p6n,2h6yn,f2k,1hsng,11xb,4zmdb,udo,4098s,mmw,2zhjs,iv3,2h3sv,bbg,1hqoc,pa7,4zg1r,kb0,404b0,f4o,2zdso,cjj,2h0n3,7kc,1howc,cn3,4z9q7,a8c,3zz64,7mg,2za1k,67z,2gxhb,3t8,1hmx8,73,4z3en,5o,3zu8c,48,2z6ag,3j,2gubj,24,1hl58,2ghz3,681kv,1zn4c,4yyfg,1hdp4,3pv2w,17jpb,33ben,qouk,1u898,4yebj,7gzr3,3za30,5zh70,2yra0,4gjvc,2ghvj,3pshr,1hdn0,289xo,7ganz,8pxxb,5yx1o,6yle4,4g4uw,578ns,3pg1r,4c9kv,282fg,2kx1o,9y70f,9yw3j,7yk0c,7z45o,5xifs,5xxg8,4ye7z,4yqnz,2yr7w,2yyq4,9y6yn,9yw2n,7yjyx,7z44y,5xieq,5xxfp,4ye73,4yqnj,2yr7d,2yypu,9y6wv,9yw1r,7yjxi,7z449,5xido,5xxf6,4ye67,4yqn3,2yr6u,2yypl,9y6v3,9yw0v,7yjw3,7z43j,5xicm,5xxen,4ye5b,4yqmn,2yr6b,2yypb,1zx2r,3kbq3,56550,6ryjx,8dryu,9zldr').split(',').map(s => parseInt(s, 36));
  // $INSUNITS → [label, metres per unit]
  const INSUNITS = { 1: ['in', 0.0254], 2: ['ft', 0.3048], 3: ['mi', 1609.344], 4: ['mm', 0.001], 5: ['cm', 0.01],
    6: ['m', 1], 7: ['km', 1000], 10: ['yd', 0.9144], 14: ['dm', 0.1], 15: ['dam', 10], 16: ['hm', 100] };
  const UNIT_CHOICES = [4, 5, 6, 7, 1, 2, 10, 3, 14, 15, 16].map(code => INSUNITS[code]);
  const ASSET_ORIGIN = 'https://appassets.cce/';
  const MAX_DEPTH = 8, MAX_PRIMS = 600000;
  const SNAP_PX = 16, TAP_SLOP = 8;
  const SNAP_END = 1, SNAP_MID = 2, SNAP_CEN = 3, SNAP_NODE = 4, SNAP_INS = 5;
  const TAU = Math.PI * 2;

  /* ---------- small helpers ---------- */
  const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const P = p => ({ x: +((p && p.x) || 0), y: +((p && p.y) || 0) });
  const num = (v, d) => (typeof v === 'number' && isFinite(v)) ? v : d;
  const extZneg = e => !!(e && typeof e.z === 'number' && e.z < -1e-9);
  function rgbCss(n) { return '#' + ('00000' + (n >>> 0 & 0xffffff).toString(16)).slice(-6); }

  /* Affine 2D matrix [a,b,c,d,e,f]:  x' = a·x + c·y + e,  y' = b·x + d·y + f */
  const I = [1, 0, 0, 1, 0, 0];
  function mul(m, n) {
    return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  }
  const MIRROR_X = [-1, 0, 0, 1, 0, 0];
  function trs(px, py, rot, sx, sy, bx, by) {
    const c = Math.cos(rot), s = Math.sin(rot);
    // T(p)·R(rot)·S(sx,sy)·T(-b)
    const m = [c * sx, s * sx, -s * sy, c * sy, 0, 0];
    m[4] = px - (m[0] * bx + m[2] * by); m[5] = py - (m[1] * bx + m[3] * by);
    return m;
  }
  const det = m => m[0] * m[3] - m[1] * m[2];
  const isSimilarity = m => Math.abs((m[0] * m[0] + m[1] * m[1]) - (m[2] * m[2] + m[3] * m[3])) < 1e-9 * (m[0] * m[0] + m[1] * m[1] + 1e-300) + 1e-12 &&
    Math.abs(m[0] * m[2] + m[1] * m[3]) < 1e-9 * (m[0] * m[0] + m[1] * m[1] + 1e-300) + 1e-12;

  /* ---------- geometry (pure; unit-tested) ---------- */
  function arcSweep(a0, a1) {
    const delta = a1 - a0;
    return delta >= TAU ? TAU : ((delta % TAU + TAU) % TAU || TAU);
  }
  function arcPoints(cx, cy, r, a0, a1, out) {
    const sweep = arcSweep(a0, a1);
    const n = Math.max(4, Math.ceil(sweep / TAU * 96));
    for (let i = 0; i <= n; i++) { const t = a0 + sweep * i / n; out.push(cx + r * Math.cos(t), cy + r * Math.sin(t)); }
    return out;
  }
  /* Bulge segment p→q (bulge = tan(θ/4), +ve = CCW). Returns {cx,cy,r,a0,sweep,len,segArea} */
  function bulgeArc(x1, y1, x2, y2, b) {
    const dx = x2 - x1, dy = y2 - y1, c = Math.hypot(dx, dy);
    const th = 4 * Math.atan(b);                     // signed included angle
    const r = c / (2 * Math.sin(Math.abs(th) / 2));
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    const h = r * Math.cos(Math.abs(th) / 2);        // centre distance from chord
    const s = b > 0 ? 1 : -1;                        // h < 0 already flips the centre for |θ| > π
    const cx = mx - s * h * dy / c, cy = my + s * h * dx / c;
    const a0 = Math.atan2(y1 - cy, x1 - cx);
    const segArea = (Math.abs(th) - Math.sin(Math.abs(th))) * r * r / 2;
    return { cx, cy, r, a0, sweep: th, len: r * Math.abs(th), segArea: b > 0 ? segArea : -segArea };
  }
  /* Polyline with bulges → flat [x,y,...]; vertices [{x,y,b}] */
  function polyPoints(vs, closed) {
    const out = [];
    const n = vs.length;
    for (let i = 0; i < n; i++) {
      const p = vs[i];
      out.push(p.x, p.y);
      if (!closed && i === n - 1) break;
      const q = vs[(i + 1) % n], b = p.b || 0;
      if (Math.abs(b) > 1e-9 && (p.x !== q.x || p.y !== q.y)) {
        const a = bulgeArc(p.x, p.y, q.x, q.y, b);
        const k = Math.max(2, Math.ceil(Math.abs(a.sweep) / TAU * 96));
        for (let j = 1; j < k; j++) { const t = a.a0 + a.sweep * j / k; out.push(a.cx + a.r * Math.cos(t), a.cy + a.r * Math.sin(t)); }
      }
    }
    if (closed && n > 1) out.push(vs[0].x, vs[0].y);
    return out;
  }
  /* Exact area & perimeter of a closed bulged polyline */
  function polyAreaPerim(vs) {
    if (!vs.length) return { area: 0, perim: 0 };
    let a = 0, per = 0;
    const { x, y } = vs[0];
    const n = vs.length;
    for (let i = 0; i < n; i++) {
      const p = vs[i], q = vs[(i + 1) % n], b = p.b || 0;
      a += (p.x - x) * (q.y - y) - (q.x - x) * (p.y - y);
      if (Math.abs(b) > 1e-9 && (p.x !== q.x || p.y !== q.y)) {
        const arc = bulgeArc(p.x, p.y, q.x, q.y, b);
        a += 2 * arc.segArea; per += arc.len;
      } else per += Math.hypot(q.x - p.x, q.y - p.y);
    }
    return { area: Math.abs(a / 2), perim: per };
  }
  function flatAreaPerim(f, closed) {
    let a = 0, per = 0;
    const ox = f[0], oy = f[1];
    const n = f.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (!closed && j === 0) break;
      const x1 = f[2 * i], y1 = f[2 * i + 1], x2 = f[2 * j], y2 = f[2 * j + 1];
      a += (x1 - ox) * (y2 - oy) - (x2 - ox) * (y1 - oy);
      per += Math.hypot(x2 - x1, y2 - y1);
    }
    return { area: Math.abs(a / 2), perim: per };
  }
  function pointInPoly(f, x, y) {
    let inside = false;
    for (let i = 0, n = f.length / 2, j = n - 1; i < n; j = i++) {
      const xi = f[2 * i], yi = f[2 * i + 1], xj = f[2 * j], yj = f[2 * j + 1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  /* B-spline by de Boor (non-rational), sampled */
  function bspline(deg, knots, ctrl, out) {
    const n = ctrl.length;
    if (n < 2) return out;
    deg = Math.max(1, Math.min(deg || 3, n - 1));
    if (!knots || knots.length !== n + deg + 1) {   // clamped uniform fallback
      knots = [];
      for (let i = 0; i < n + deg + 1; i++) knots.push(i <= deg ? 0 : i >= n ? n - deg : i - deg);
    }
    const lo = knots[deg], hi = knots[n];
    const steps = Math.min(400, Math.max(16, n * 12));
    for (let s = 0; s <= steps; s++) {
      const t = lo + (hi - lo) * s / steps;
      let k = deg;
      while (k < n - 1 && t >= knots[k + 1]) k++;
      const d = [];
      for (let j = 0; j <= deg; j++) { const c = ctrl[k - deg + j]; d.push([c.x, c.y]); }
      for (let r = 1; r <= deg; r++) {
        for (let j = deg; j >= r; j--) {
          const i = k - deg + j, den = knots[i + deg - r + 1] - knots[i];
          const al = den ? (t - knots[i]) / den : 0;
          d[j] = [(1 - al) * d[j - 1][0] + al * d[j][0], (1 - al) * d[j - 1][1] + al * d[j][1]];
        }
      }
      out.push(d[deg][0], d[deg][1]);
    }
    return out;
  }
  function catmull(pts, out) {
    const n = pts.length;
    if (n < 2) return out;
    for (let i = 0; i < n - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
      for (let s = 0; s < 12; s++) {
        const t = s / 12, t2 = t * t, t3 = t2 * t;
        out.push(0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
          0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3));
      }
    }
    out.push(pts[n - 1].x, pts[n - 1].y);
    return out;
  }
  function ellipsePoints(c, maj, ratio, t0, t1, out) {
    let sweep = t1 - t0;
    while (sweep <= 1e-12) sweep += TAU;
    if (sweep > TAU) sweep = TAU;
    const n = Math.max(8, Math.ceil(sweep / TAU * 96));
    const mx = maj.x, my = maj.y, nx = -my * ratio, ny = mx * ratio;
    for (let i = 0; i <= n; i++) {
      const t = t0 + sweep * i / n, ct = Math.cos(t), st = Math.sin(t);
      out.push(c.x + mx * ct + nx * st, c.y + my * ct + ny * st);
    }
    return out;
  }
  /* MTEXT / TEXT control-code cleanup → array of lines */
  function cleanText(s, isM) {
    s = String(s == null ? '' : s);
    s = s.replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[uUoOkK]/g, '').replace(/%%%/g, '%')
      .replace(/%%(\d{3})/g, (m, d) => String.fromCharCode(+d));
    if (isM) {
      s = s.replace(/\\U\+([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/\\\\/g, '\u0001').replace(/\\[Pp]/g, '\n').replace(/\\~/g, ' ')
        .replace(/\\S([^;]*?)[\^#\/]([^;]*?);/g, '$1/$2')
        .replace(/\\[ACFfHQTWpc][^;]*;/g, '').replace(/\\[LlOoKkNX]/g, '')
        .replace(/[{}]/g, '').replace(/\u0001/g, '\\');
    }
    return s.split(/\r?\n/);
  }

  /* ---------- normalise parser output → {layers, blocks, ents, insunits} ---------- */
  function vtx(v) { return { x: +v.x || 0, y: +v.y || 0, b: +v.bulge || 0, f: v.flag | 0 }; }
  function common(e, src) {
    let aci = e.colorIndex;
    if (aci === undefined || aci === null) aci = 256;
    let rgb;
    // dxf-parser resolves `color` from ACI; only trust it as a true colour when no ACI is given.
    if (src === 'dwg' && typeof e.color === 'number' && e.color >= 0 && aci !== 256 && aci !== 0 && (aci < 1 || aci > 255)) rgb = e.color;
    return { layer: e.layer == null ? '0' : String(e.layer), aci, rgb, mir: extZneg(e.extrusionDirection) || (typeof e.extrusionDirectionZ === 'number' && e.extrusionDirectionZ < 0) };
  }
  function normEnt(e, src) {
    if (!e || e.isVisible === false || e.invisible) return null;
    const deg = src === 'dxf' ? Math.PI / 180 : 1;
    const o = common(e, src);
    switch (e.type) {
      case 'LINE': {
        const a = e.startPoint || (e.vertices && e.vertices[0]), b = e.endPoint || (e.vertices && e.vertices[1]);
        if (!a || !b) return null;
        o.t = 'L'; o.a = P(a); o.b = P(b); return o;
      }
      case 'LWPOLYLINE': case 'POLYLINE': case 'POLYLINE2D': case 'POLYLINE3D': {
        if (e.isPolyfaceMesh || e.threeDPolylineMesh || e.polyfaceMeshVertex) return null;
        const vs = (e.vertices || []).filter(v => !((v.flag | 0) & 16) && !((v.flag | 0) & 128)).map(vtx);
        if (vs.length < 2) return null;
        const fl = e.flag | 0;
        o.t = 'P'; o.v = vs;
        o.closed = src === 'dxf' ? !!e.shape : (e.type === 'LWPOLYLINE' ? !!(fl & 0x200) : !!(fl & 1));
        return o;
      }
      case 'CIRCLE': o.t = 'C'; o.c = P(e.center); o.r = +e.radius || 0; return o.r > 0 ? o : null;
      case 'ARC': o.t = 'A'; o.c = P(e.center); o.r = +e.radius || 0; o.a0 = +e.startAngle || 0; o.a1 = +e.endAngle || 0; return o.r > 0 ? o : null;
      case 'ELLIPSE':
        o.t = 'E'; o.c = P(e.center); o.maj = P(e.majorAxisEndPoint); o.ratio = num(+e.axisRatio, 1);
        o.t0 = num(+e.startAngle, 0); o.t1 = num(+e.endAngle, TAU); return o;
      case 'SPLINE':
        o.t = 'S'; o.deg = e.degree || e.degreeOfSplineCurve || 3;
        o.knots = e.knots || e.knotValues || []; o.ctrl = (e.controlPoints || []).map(P); o.fit = (e.fitPoints || []).map(P);
        return (o.ctrl.length > 1 || o.fit.length > 1) ? o : null;
      case 'LEADER':
        if (!e.vertices || e.vertices.length < 2) return null;
        o.t = 'P'; o.v = e.vertices.map(vtx); o.closed = false; return o;
      case 'TEXT': case 'ATTRIB': case 'ATTDEF': {
        if (e.type === 'ATTDEF') return null;                    // definitions show only via ATTRIB
        const t = (e.type === 'ATTRIB' && e.text && typeof e.text === 'object') ? e.text : e;
        if (e.type === 'ATTRIB' && ((e.flags | 0) & 1)) return null; // invisible attribute
        const str = typeof t.text === 'string' ? t.text : (typeof e.text === 'string' ? e.text : '');
        if (!str) return null;
        const ha = t.halign | 0, va = t.valign | 0;
        const useEnd = (ha || va) && t.endPoint && (t.endPoint.x || t.endPoint.y);
        o.t = 'T'; o.p = P(useEnd ? t.endPoint : t.startPoint); o.h = +(t.textHeight || e.textHeight) || 1;
        o.rot = (+t.rotation || 0) * deg; o.lines = cleanText(str, false);
        o.ax = ha === 1 || ha === 4 ? 0.5 : ha === 2 ? 1 : 0;
        o.ay = va === 3 ? 'top' : va === 2 || ha === 4 ? 'middle' : va === 1 ? 'bottom' : 'alphabetic';
        return o;
      }
      case 'MTEXT': {
        const str = e.text; if (!str) return null;
        const ap = (e.attachmentPoint | 0) || 1;
        o.t = 'T'; o.p = P(e.insertionPoint || e.position); o.h = +(e.textHeight || e.height) || 1;
        const dir = e.direction || e.directionVector;
        o.rot = (dir && (dir.x || dir.y) && !(dir.x === 1 && !dir.y)) ? Math.atan2(+dir.y || 0, +dir.x || 0) : (+e.rotation || 0) * deg;
        o.lines = cleanText(str, true); o.m = true; o.w = Math.max(0, +(e.rectWidth || e.width) || 0);
        o.ax = [0, 0, 0.5, 1][((ap - 1) % 3) + 1];
        o.ay = ap <= 3 ? 'top' : ap <= 6 ? 'middle' : 'bottom';
        return o;
      }
      case 'INSERT': {
        o.t = 'I'; o.name = e.name; o.p = P(e.insertionPoint || e.position);
        o.sx = num(+e.xScale, 1) || 1; o.sy = num(+e.yScale, 1) || 1; o.rot = (+e.rotation || 0) * deg;
        o.cols = Math.max(1, e.columnCount | 0); o.rows = Math.max(1, e.rowCount | 0);
        o.cs = +e.columnSpacing || 0; o.rs = +e.rowSpacing || 0;
        o.attribs = (e.attribs || []).map(a => normEnt(Object.assign({ type: 'ATTRIB' }, a), src)).filter(Boolean);
        return o;
      }
      case 'DIMENSION': {
        const name = e.name || e.block; if (!name) return null;
        o.t = 'I'; o.name = name; o.p = { x: 0, y: 0 }; o.sx = o.sy = 1; o.rot = 0; o.cols = o.rows = 1; o.cs = o.rs = 0;
        o.attribs = []; o.dim = true; o.mir = false; return o;
      }
      case 'SOLID': case 'TRACE': case '3DFACE': {
        let pts = e.points || e.vertices;
        if (!pts) pts = [e.corner1, e.corner2, e.corner3, e.corner4].filter(Boolean);
        // dxf-parser can append an empty 5th vertex; a triangle repeats its 3rd corner.
        pts = (pts || []).filter(p => p && typeof p.x === 'number').slice(0, 4).map(P);
        if (pts.length === 4 && pts[3].x === pts[2].x && pts[3].y === pts[2].y && e.type === '3DFACE') pts.pop();
        if (pts.length < 3) return null;
        if (e.type !== '3DFACE' && pts.length === 4) pts = [pts[0], pts[1], pts[3], pts[2]]; // SOLID vertex order is Z-shaped
        o.t = 'F'; o.v = pts.map(p => ({ x: p.x, y: p.y, b: 0 })); o.fill = e.type !== '3DFACE'; return o;
      }
      case 'HATCH': {
        const loops = [];
        (e.boundaryPaths || []).forEach(bp => {
          if (bp.vertices) { if (bp.vertices.length > 1) loops.push({ v: bp.vertices.map(vtx) }); return; }
          const f = [];
          (bp.edges || []).forEach(ed => {
            if (!ed) return;
            if (ed.type === 1 && ed.start && ed.end) { f.push(+ed.start.x, +ed.start.y, +ed.end.x, +ed.end.y); }
            else if (ed.type === 2 && ed.center) {
              const tmp = [];
              const ccw = !(ed.isCCW === false || ed.isCCW === 0);
              arcPoints(0, 0, ed.radius, ed.startAngle, ed.endAngle, tmp);
              // clockwise edges store angles measured clockwise → mirror in Y
              for (let i = 0; i < tmp.length; i += 2) f.push(ed.center.x + tmp[i], ed.center.y + (ccw ? tmp[i + 1] : -tmp[i + 1]));
            } else if (ed.type === 3 && ed.center && ed.end) {
              const tmp = [];
              const ccw = !(ed.isCCW === false || ed.isCCW === 0);
              ellipsePoints(P(ed.center), P(ed.end), +ed.lengthOfMinorAxis || 1, ccw ? ed.startAngle : -ed.endAngle, ccw ? ed.endAngle : -ed.startAngle, tmp);
              f.push(...tmp);
            } else if (ed.type === 4 && ed.controlPoints) {
              bspline(ed.degree, ed.knots, ed.controlPoints.map(P), f);
            }
          });
          if (f.length >= 6) loops.push({ f });
        });
        if (!loops.length) return null;
        o.t = 'H'; o.loops = loops; o.solid = !!e.solidFill;
        if (!o.solid && e.definitionLines && e.definitionLines.length) {
          o.pat = e.definitionLines.map(d => ({ a: +d.angle || 0, bx: +(d.base && d.base.x) || 0, by: +(d.base && d.base.y) || 0,
            ox: +(d.offset && d.offset.x) || 0, oy: +(d.offset && d.offset.y) || 0, d: (d.dashLengths || []).map(Number).filter(isFinite) }));
        }
        return o;
      }
      case 'POINT': o.t = 'O'; o.p = P(e.position || e); return o;
      default: return null;
    }
  }

  function normaliseLibreDwg(db) {
    const layers = Object.create(null);
    ((db.tables && db.tables.LAYER && db.tables.LAYER.entries) || []).forEach(l => {
      layers[l.name] = { aci: Math.abs(l.colorIndex == null ? 7 : l.colorIndex), rgb: undefined, hidden: !!l.off || !!l.frozen || l.colorIndex < 0 };
    });
    const blocks = Object.create(null);
    let msEnts = null;
    const layerByHandle = Object.create(null);
    ((db.tables && db.tables.LAYER && db.tables.LAYER.entries) || []).forEach(l => { if (l.handle != null) layerByHandle[String(l.handle)] = l.name; });
    const layoutInfo = Object.create(null);
    ((db.objects && db.objects.LAYOUT) || []).forEach(l => { if (l.paperSpaceTableId) layoutInfo[String(l.paperSpaceTableId)] = { name: l.layoutName, order: +l.tabOrder || 0 }; });
    // A sheet's first VIEWPORT is the sheet itself; the rest are windows onto model space.
    const viewportsOf = ents => ents.filter(e => e.type === 'VIEWPORT')
      .sort((a, b) => parseInt(a.handle, 16) - parseInt(b.handle, 16)).slice(1)
      .map(e => {
        const d = e.viewDirection || { x: 0, y: 0, z: 1 }, c = common(e, 'dwg');
        return { layer: c.layer, aci: c.aci, rgb: c.rgb, c: P(e.viewportCenter), w: +e.width || 0, h: +e.height || 0,
          vc: P(e.displayCenter), tg: P(e.targetPoint), vh: +e.viewHeight || 0, tw: +e.viewTwistAngle || 0,
          ok: e.isVisible !== false && !((e.statusBitFlags | 0) & 0x20000) && Math.abs(d.x) < 1e-6 && Math.abs(d.y) < 1e-6 && d.z > 0,
          frozen: (e.frozenLayerIds || []).map(h => layerByHandle[String(h)]).filter(Boolean) };
      }).filter(v => v.w > 0 && v.h > 0 && v.vh > 0);
    const records = (db.tables && db.tables.BLOCK_RECORD && db.tables.BLOCK_RECORD.entries) || [];
    records.forEach(b => {
      const ents = (b.entities || []).map(e => normEnt(e, 'dwg')).filter(Boolean);
      blocks[b.name] = { base: P(b.basePoint), ents };
      if (/^\*model_space$/i.test(b.name)) msEnts = ents;
      else if (/^\*paper_space/i.test(b.name)) { blocks[b.name].vps = viewportsOf(b.entities || []); blocks[b.name].lay = layoutInfo[String(b.handle)]; }
    });
    if (!msEnts || !msEnts.length) {
      const ms = records.find(b => /^\*model_space$/i.test(b.name));
      const all = (db.entities || []).filter(e => !ms || !e.ownerBlockRecordSoftId || e.ownerBlockRecordSoftId === ms.handle);
      msEnts = all.map(e => normEnt(e, 'dwg')).filter(Boolean);
    }
    const layouts = [{ name: 'Model', ents: msEnts, vps: [] }];
    Object.keys(blocks).filter(n => /^\*paper_space/i.test(n) && (blocks[n].ents.length || blocks[n].vps.length))
      .sort((a, b) => ((blocks[a].lay ? blocks[a].lay.order : 1e9) - (blocks[b].lay ? blocks[b].lay.order : 1e9)) || (a < b ? -1 : 1))
      .forEach((n, i) => layouts.push({ name: (blocks[n].lay && blocks[n].lay.name) || 'Layout ' + (i + 1), ents: blocks[n].ents, vps: blocks[n].vps, cur: /^\*paper_space$/i.test(n) }));
    // TILEMODE 0 = the drawing was saved with a sheet (paper layout) on screen: open that sheet.
    const active = (db.header && db.header.TILEMODE === 0) ? Math.max(0, layouts.findIndex(l => l.cur)) : 0;
    return { layers, blocks, ents: msEnts, ms: msEnts, vps: [], layouts, active, insunits: (db.header && db.header.INSUNITS) | 0 };
  }
  function normaliseDxf(d) {
    const layers = Object.create(null);
    const lt = d.tables && d.tables.layer && d.tables.layer.layers;
    if (lt) Object.keys(lt).forEach(n => { const l = lt[n]; layers[n] = { aci: l.colorIndex == null ? 7 : l.colorIndex, hidden: l.visible === false || !!l.frozen }; });
    const blocks = Object.create(null);
    Object.keys(d.blocks || {}).forEach(n => {
      const b = d.blocks[n];
      blocks[n] = { base: P(b.position), ents: (b.entities || []).map(e => normEnt(e, 'dxf')).filter(Boolean) };
    });
    const ents = (d.entities || []).map(e => normEnt(e, 'dxf')).filter(Boolean);
    return { layers, blocks, ents, layouts: [{ name: 'Model', ents }], insunits: (d.header && d.header.$INSUNITS) | 0 };
  }

  /* Hatch pattern → flat list of disjoint segments [x1,y1,x2,y2,…] in the hatch's own
     coordinates. Each definition line is a family of parallel (optionally dashed) lines;
     every line is clipped to the boundary loops with the even-odd rule. Returns null
     when the pattern is too dense to be worth drawing. */
  const HATCH_MAX_LINES = 2500, HATCH_MAX_SEGS = 60000;
  function hatchSegments(loops, pat) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    loops.forEach(g => { for (let i = 0; i < g.length; i += 2) { if (g[i] < x0) x0 = g[i]; if (g[i] > x1) x1 = g[i]; if (g[i + 1] < y0) y0 = g[i + 1]; if (g[i + 1] > y1) y1 = g[i + 1]; } });
    if (!(x1 > x0) || !(y1 > y0)) return null;
    const out = [], ts = [];
    for (const dl of pat) {
      const dx = Math.cos(dl.a), dy = Math.sin(dl.a), nx = -dy, ny = dx;
      const sp = dl.ox * nx + dl.oy * ny;                     // perpendicular spacing between lines
      if (Math.abs(sp) < 1e-9) continue;
      let k0 = Infinity, k1 = -Infinity;
      [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].forEach(c => { const k = ((c[0] - dl.bx) * nx + (c[1] - dl.by) * ny) / sp; if (k < k0) k0 = k; if (k > k1) k1 = k; });
      k0 = Math.ceil(k0); k1 = Math.floor(k1);
      if (k1 - k0 > HATCH_MAX_LINES) return null;
      const dash = dl.d.length > 1 ? dl.d : null;
      let period = 0; if (dash) dash.forEach(v => { period += Math.abs(v); });
      const tiny = Math.abs(sp) * 0.02;
      for (let k = k0; k <= k1; k++) {
        const lx = dl.bx + k * dl.ox, ly = dl.by + k * dl.oy;  // a point on line k (also its dash origin)
        ts.length = 0;
        for (const g of loops) {
          const n = g.length;
          for (let i = 0; i < n; i += 2) {
            const j = (i + 2) % n;
            const sa = (g[i] - lx) * nx + (g[i + 1] - ly) * ny, sb = (g[j] - lx) * nx + (g[j + 1] - ly) * ny;
            if ((sa < 0) === (sb < 0)) continue;
            const u = sa / (sa - sb);
            ts.push((g[i] + (g[j] - g[i]) * u - lx) * dx + (g[i + 1] + (g[j + 1] - g[i + 1]) * u - ly) * dy);
          }
        }
        if (ts.length < 2) continue;
        ts.sort((a, b) => a - b);
        for (let q = 0; q + 1 < ts.length; q += 2) {
          const a = ts[q], b = ts[q + 1];
          if (!dash || !(period > 1e-9)) { out.push(lx + a * dx, ly + a * dy, lx + b * dx, ly + b * dy); }
          else {
            if ((b - a) / period > 4000) return null;
            let t = Math.floor(a / period) * period;
            while (t < b) {
              for (let m = 0; m < dash.length && t < b; m++) {
                const len = Math.abs(dash[m]);
                if (dash[m] >= 0) {
                  const s0 = Math.max(t, a), s1 = Math.min(t + (len || tiny), b);
                  if (s1 > s0) out.push(lx + s0 * dx, ly + s0 * dy, lx + s1 * dx, ly + s1 * dy);
                }
                t += len;
              }
            }
          }
          if (out.length > HATCH_MAX_SEGS * 4) return null;
        }
      }
    }
    return out.length ? out : null;
  }

  /* ---------- flatten → world-space primitives ---------- */
  // A ring at an odd nesting depth is a hole in its immediate parent region.
  function hatchRegions(rings) {
    const sorted = rings.slice().sort((a, b) => b.area - a.area);
    const nested = [], regions = [];
    for (const ring of sorted) {
      const [x, y] = ring.f;
      let parent;
      for (let i = nested.length - 1; i >= 0; i--) {
        const outer = nested[i].ring;
        if (outer.area > ring.area && inRect(outer.bbox, x, y) && pointInPoly(outer.f, x, y)) { parent = nested[i]; break; }
      }
      const hole = !!parent && !parent.hole;
      nested.push({ ring, hole });
      if (!hole) {
        ring.holes = [];
        ring.netArea = ring.area;
        ring.totalPerimeter = ring.perim;
        regions.push(ring);
      } else {
        parent.ring.holes.push(ring.f);
        parent.ring.netArea -= ring.area;
        parent.ring.totalPerimeter += ring.perim;
      }
    }
    return regions.map(ring => ({ ...ring, area: ring.netArea, perim: ring.totalPerimeter }));
  }

  function flatten(model, opts) {
    opts = opts || {};
    const out = {
      prims: [],      // {k:colourKey, f:[x,y..], fill}
      texts: [],      // {x,y,h,rot,lines,ax,ay,k}
      snaps: [],      // x,y,kind triples
      shapes: [],     // closed regions {f, bbox, area, perim, label}
      colours: [],    // colourKey → 0xRRGGBB or -1 (ACI 7 → foreground)
      clips: [],      // sheet viewports {r:[x0,y0,x1,y1], s:paper units per model unit}; prim.cl = index + 1
      minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity,
      truncated: false, count: 0, hsegs: 0
    };
    const colourIdx = new Map();
    function colourKey(rgb) { let k = colourIdx.get(rgb); if (k === undefined) { k = out.colours.length; out.colours.push(rgb); colourIdx.set(rgb, k); } return k; }
    function resolveColour(e, inh) {
      if (e.rgb !== undefined) return e.rgb;
      let aci = e.aci, layer = e.layer;
      if (aci === 0) return inh.rgb;                         // BYBLOCK
      if (aci === 256) {                                    // BYLAYER (layer "0" inside blocks inherits)
        if (layer === '0' && inh.depth > 0) return inh.rgb;
        aci = hasOwn(model.layers, layer) ? model.layers[layer].aci : 7;
      }
      return aci === 7 || aci < 1 || aci > 255 ? -1 : ACI[aci];
    }
    const off = opts.off;
    const layerOf = (e, inh) => (e.layer === '0' && inh.depth > 0) ? inh.layer : e.layer;
    function layerHidden(e, inh) {
      const ln = layerOf(e, inh);
      if (curVp && curVp.frozen.indexOf(ln) >= 0) return true;
      if (off) return off.has(ln);
      return hasOwn(model.layers, ln) && !!model.layers[ln].hidden;
    }
    let visited = 0, curTy = '', curLy = '', curClip = 0, curVp = null, cr = null;
    const outside = (x, y) => x < cr[0] || x > cr[2] || y < cr[1] || y > cr[3];
    function ext(x, y) { if (curClip) return; if (x < out.minX) out.minX = x; if (x > out.maxX) out.maxX = x; if (y < out.minY) out.minY = y; if (y > out.maxY) out.maxY = y; }
    function tf(m, f) { const g = new Array(f.length); for (let i = 0; i < f.length; i += 2) { const x = f[i], y = f[i + 1]; g[i] = m[0] * x + m[2] * y + m[4]; g[i + 1] = m[1] * x + m[3] * y + m[5]; ext(g[i], g[i + 1]); } return g; }
    function snap(m, x, y, k) { const X = m[0] * x + m[2] * y + m[4], Y = m[1] * x + m[3] * y + m[5]; if (curClip && outside(X, Y)) return; out.snaps.push(X, Y, k); }
    function prim(k, f, fill, r, seg, circle) {
      if (f.length < 4) return;
      const p = { k, f, fill: !!fill, ty: curTy, ly: curLy };
      if (r && circle) {
        const { c, m, sweep } = circle;
        p.r = r;
        p.center = { x: m[0] * c.x + m[2] * c.y + m[4], y: m[1] * c.x + m[3] * c.y + m[5] };
        p.arc = sweep * r;
      }
      if (seg) p.seg = true;
      if (curClip) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < f.length; i += 2) { if (f[i] < x0) x0 = f[i]; if (f[i] > x1) x1 = f[i]; if (f[i + 1] < y0) y0 = f[i + 1]; if (f[i + 1] > y1) y1 = f[i + 1]; }
        if (x1 < cr[0] || x0 > cr[2] || y1 < cr[1] || y0 > cr[3]) return;
        p.cl = curClip;
      }
      out.prims.push(p); out.count++;
    }
    function shape(m, fLocal, exact, label, shapes = out.shapes) {
      const g = tf(m, fLocal);
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (let i = 0; i < g.length; i += 2) { if (g[i] < bx0) bx0 = g[i]; if (g[i] > bx1) bx1 = g[i]; if (g[i + 1] < by0) by0 = g[i + 1]; if (g[i + 1] > by1) by1 = g[i + 1]; }
      let area, perim;
      const sampled = flatAreaPerim(g, true);
      if (exact) { area = exact.area * Math.abs(det(m)); perim = isSimilarity(m) ? exact.perim * Math.sqrt(Math.abs(det(m))) : sampled.perim; }
      else { area = sampled.area; perim = sampled.perim; }
      if (area > 0 && !(curClip && (bx1 < cr[0] || bx0 > cr[2] || by1 < cr[1] || by0 > cr[3]))) shapes.push({ f: g, bbox: [bx0, by0, bx1, by1], area, perim, label, cl: curClip, ly: curLy });
      return g;
    }
    function walk(ents, m, inh, stack) {
      for (let i = 0; i < ents.length; i++) {
        if (out.truncated || ++visited > MAX_PRIMS * 2 || out.count >= MAX_PRIMS) { out.truncated = true; return; }
        const e = ents[i];
        if (layerHidden(e, inh)) continue;
        const rgb = resolveColour(e, inh);
        const k = colourKey(rgb);
        const M = e.mir ? mul(m, MIRROR_X) : m;
        curTy = e.t; curLy = layerOf(e, inh);
        const rs = (e.t === 'C' || e.t === 'A') && isSimilarity(M) ? e.r * Math.sqrt(Math.abs(det(M))) : 0;
        switch (e.t) {
          case 'L':
            prim(k, tf(M, [e.a.x, e.a.y, e.b.x, e.b.y]));
            snap(M, e.a.x, e.a.y, SNAP_END); snap(M, e.b.x, e.b.y, SNAP_END);
            snap(M, (e.a.x + e.b.x) / 2, (e.a.y + e.b.y) / 2, SNAP_MID);
            break;
          case 'P': case 'F': {
            const closed = e.t === 'F' || e.closed || (e.v.length > 2 && e.v[0].x === e.v[e.v.length - 1].x && e.v[0].y === e.v[e.v.length - 1].y);
            let vs = e.v;
            if (closed && vs.length > 2 && vs[0].x === vs[vs.length - 1].x && vs[0].y === vs[vs.length - 1].y) vs = vs.slice(0, -1);
            const fl = polyPoints(vs, closed);
            if (closed && vs.length >= 2) prim(k, shape(M, fl, polyAreaPerim(vs), e.t === 'F' ? 'Solid' : 'Polyline'), e.fill);
            else prim(k, tf(M, fl), e.fill);
            for (let j = 0; j < vs.length; j++) {
              snap(M, vs[j].x, vs[j].y, SNAP_END);
              if (!closed && j === vs.length - 1) break;
              const q = vs[(j + 1) % vs.length], b = vs[j].b || 0;
              if (Math.abs(b) > 1e-9 && (vs[j].x !== q.x || vs[j].y !== q.y)) {
                const a = bulgeArc(vs[j].x, vs[j].y, q.x, q.y, b), t = a.a0 + a.sweep / 2;
                snap(M, a.cx + a.r * Math.cos(t), a.cy + a.r * Math.sin(t), SNAP_MID); snap(M, a.cx, a.cy, SNAP_CEN);
              } else snap(M, (vs[j].x + q.x) / 2, (vs[j].y + q.y) / 2, SNAP_MID);
            }
            break;
          }
          case 'C': {
            const fl = arcPoints(e.c.x, e.c.y, e.r, 0, TAU, []);
            prim(k, shape(M, fl, { area: Math.PI * e.r * e.r, perim: TAU * e.r }, 'Circle'), false, rs, false, { c: e.c, m: M, sweep: TAU });
            snap(M, e.c.x, e.c.y, SNAP_CEN);
            for (let q = 0; q < 4; q++) snap(M, e.c.x + e.r * Math.cos(q * Math.PI / 2), e.c.y + e.r * Math.sin(q * Math.PI / 2), SNAP_NODE);
            break;
          }
          case 'A': {
            const sw = arcSweep(e.a0, e.a1);
            prim(k, tf(M, arcPoints(e.c.x, e.c.y, e.r, e.a0, e.a1, [])), false, rs, false, { c: e.c, m: M, sweep: sw });
            snap(M, e.c.x + e.r * Math.cos(e.a0), e.c.y + e.r * Math.sin(e.a0), SNAP_END);
            snap(M, e.c.x + e.r * Math.cos(e.a1), e.c.y + e.r * Math.sin(e.a1), SNAP_END);
            snap(M, e.c.x + e.r * Math.cos(e.a0 + sw / 2), e.c.y + e.r * Math.sin(e.a0 + sw / 2), SNAP_MID);
            snap(M, e.c.x, e.c.y, SNAP_CEN);
            break;
          }
          case 'E': {
            const fl = ellipsePoints(e.c, e.maj, e.ratio, e.t0, e.t1, []);
            const full = Math.abs(((e.t1 - e.t0) % TAU + TAU) % TAU) < 1e-6 || Math.abs(e.t1 - e.t0 - TAU) < 1e-6;
            if (full) {
              const a = Math.hypot(e.maj.x, e.maj.y), b = a * e.ratio, h = Math.pow(a - b, 2) / Math.pow(a + b, 2);
              prim(k, shape(M, fl, { area: Math.PI * a * b, perim: Math.PI * (a + b) * (1 + 3 * h / (10 + Math.sqrt(4 - 3 * h))) }, 'Ellipse'));
            } else {
              prim(k, tf(M, fl));
              snap(M, fl[0], fl[1], SNAP_END); snap(M, fl[fl.length - 2], fl[fl.length - 1], SNAP_END);
            }
            snap(M, e.c.x, e.c.y, SNAP_CEN);
            break;
          }
          case 'S': {
            const fl = e.ctrl.length > 1 ? bspline(e.deg, e.knots, e.ctrl, []) : catmull(e.fit, []);
            const n = fl.length;
            if (n < 4) break;
            if (n >= 8 && Math.hypot(fl[0] - fl[n - 2], fl[1] - fl[n - 1]) < 1e-9 * (1 + Math.abs(fl[0]))) prim(k, shape(M, fl, null, 'Spline'));
            else prim(k, tf(M, fl));
            snap(M, fl[0], fl[1], SNAP_END); snap(M, fl[n - 2], fl[n - 1], SNAP_END);
            break;
          }
          case 'H': {
            const local = [], rings = [];
            e.loops.forEach(lp => {
              let path, exact;
              if (lp.v) {
                let vs = lp.v;
                if (vs.length > 2 && vs[0].x === vs[vs.length - 1].x && vs[0].y === vs[vs.length - 1].y) vs = vs.slice(0, -1);
                path = polyPoints(vs, true);
                exact = polyAreaPerim(vs);
              } else path = lp.f.concat(lp.f[0], lp.f[1]);
              local.push(path);
              const boundary = shape(M, path, exact, 'Hatch', rings);
              if (!e.pat) prim(k, boundary);
            });
            const regions = hatchRegions(rings);
            out.shapes.push(...regions);
            if (e.solid && regions.length) {
              const contours = regions.flatMap(region => [region.f, ...region.holes]);
              out.prims.push({ ty: 'H', ly: curLy, k, cl: curClip, f: contours[0], contours });
            }
            // Pattern lines are drawn separately, with the same even-odd holes as the solid fill.
            if (e.pat && out.hsegs < 1500000) {
              const segs = hatchSegments(local, e.pat);
              if (segs?.length) { out.hsegs += segs.length / 4; prim(k, tf(M, segs), false, 0, true); }
              else local.forEach(path => prim(k, tf(M, path)));
            }
            break;
          }
          case 'O': {
            const x = M[0] * e.p.x + M[2] * e.p.y + M[4], y = M[1] * e.p.x + M[3] * e.p.y + M[5];
            if (curClip && outside(x, y)) break;
            ext(x, y); out.snaps.push(x, y, SNAP_NODE);
            prim(k, [x, y, x, y]);
            break;
          }
          case 'T': {
            const x = M[0] * e.p.x + M[2] * e.p.y + M[4], y = M[1] * e.p.x + M[3] * e.p.y + M[5];
            const dx = M[0] * Math.cos(e.rot) + M[2] * Math.sin(e.rot), dy = M[1] * Math.cos(e.rot) + M[3] * Math.sin(e.rot);
            let rot = Math.atan2(dy, dx);
            if (det(M) < 0) rot += Math.PI;                  // mirrored block: keep text readable
            const h = e.h * Math.sqrt(Math.abs(det(M)));
            if (curClip && outside(x, y)) break;
            ext(x, y);
            out.texts.push({ x, y, h, rot, lines: e.lines, ax: e.ax, ay: e.ay, k, m: !!e.m, cl: curClip, ly: curLy, w: e.w > 0 && e.h > 0 ? e.w / e.h : 0 });
            break;
          }
          case 'I': {
            const blk = hasOwn(model.blocks, e.name) ? model.blocks[e.name] : null;
            if (!blk || stack.length >= MAX_DEPTH || stack.indexOf(e.name) >= 0) break;
            const childInh = { rgb, layer: e.layer === '0' && inh.depth > 0 ? inh.layer : e.layer, depth: inh.depth + 1 };
            const c = Math.cos(e.rot), s = Math.sin(e.rot);
            for (let r = 0; r < e.rows && !out.truncated; r++) for (let cI = 0; cI < e.cols && !out.truncated; cI++) {
              if (++visited > MAX_PRIMS * 2) { out.truncated = true; break; }
              const ox = cI * e.cs, oy = r * e.rs;
              const px = e.p.x + ox * c - oy * s, py = e.p.y + ox * s + oy * c;
              const B = e.dim ? M : mul(M, trs(px, py, e.rot, e.sx, e.sy, blk.base.x, blk.base.y));
              stack.push(e.name); walk(blk.ents, B, childInh, stack); stack.pop();
              if (!e.dim) snap(M, px, py, SNAP_INS);
            }
            if (e.attribs.length) walk(e.attribs, M, inh, stack);
            break;
          }
        }
      }
    }
    const root = { rgb: -1, layer: '0', depth: 0 };
    walk(model.ents, I, root, []);
    // Sheet viewports: draw model space through each window, scaled and clipped to it.
    (model.vps || []).forEach(vp => {
      if (out.truncated || ++visited > MAX_PRIMS * 2 || out.count >= MAX_PRIMS) { out.truncated = true; return; }
      const x0 = vp.c.x - vp.w / 2, y0 = vp.c.y - vp.h / 2, x1 = vp.c.x + vp.w / 2, y1 = vp.c.y + vp.h / 2;
      ext(x0, y0); ext(x1, y1);
      if (!layerHidden(vp, root)) { curTy = 'P'; curLy = vp.layer; prim(colourKey(resolveColour(vp, root)), [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0]); }
      const sc = vp.h / vp.vh;
      if (!vp.ok || !model.ms || !Number.isFinite(sc) || sc <= 0) return;
      const c = Math.cos(vp.tw), sn = Math.sin(vp.tw);
      const M = [sc * c, sc * sn, -sc * sn, sc * c,
        vp.c.x - sc * (c * vp.tg.x - sn * vp.tg.y + vp.vc.x), vp.c.y - sc * (sn * vp.tg.x + c * vp.tg.y + vp.vc.y)];
      out.clips.push({ r: [x0, y0, x1, y1], s: sc, transform: M });
      curClip = out.clips.length; cr = [x0, y0, x1, y1]; curVp = vp;
      walk(model.ms, M, root, []);
      curClip = 0; curVp = null; cr = null;
    });
    out.fit = fitBox(out);
    return out;
  }

  /* "Zoom extents" that ignores stray objects far from the main drawing (very common
     in real DWGs and useless on a phone screen): take the 10–90 % range of object
     centres, widen it by its own size on every side, and fit the objects inside. */
  function fitBox(f) {
    const n = f.prims.length;
    if (n < 12) return null;
    const bb = f.prims.map(p => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; const g = p.f;
      for (let i = 0; i < g.length; i += 2) { if (g[i] < x0) x0 = g[i]; if (g[i] > x1) x1 = g[i]; if (g[i + 1] < y0) y0 = g[i + 1]; if (g[i + 1] > y1) y1 = g[i + 1]; }
      return [x0, y0, x1, y1]; });
    const q = (arr, t) => arr[Math.min(arr.length - 1, Math.floor(t * arr.length))];
    const cx = bb.map(b => (b[0] + b[2]) / 2).sort((a, b) => a - b), cy = bb.map(b => (b[1] + b[3]) / 2).sort((a, b) => a - b);
    let x0 = q(cx, 0.1), x1 = q(cx, 0.9), y0 = q(cy, 0.1), y1 = q(cy, 0.9);
    const w = Math.max(x1 - x0, y1 - y0, 1e-9);
    x0 -= w; x1 += w; y0 -= w; y1 += w;
    const r = [Infinity, Infinity, -Infinity, -Infinity];
    let kept = 0;
    bb.forEach(b => { if (b[0] >= x0 && b[2] <= x1 && b[1] >= y0 && b[3] <= y1) { kept++; r[0] = Math.min(r[0], b[0]); r[1] = Math.min(r[1], b[1]); r[2] = Math.max(r[2], b[2]); r[3] = Math.max(r[3], b[3]); } });
    if (kept < n * 0.5 || (r[2] - r[0]) >= (f.maxX - f.minX) * 0.95 && (r[3] - r[1]) >= (f.maxY - f.minY) * 0.95) return null;
    return r;
  }

  /* ---------- engines ---------- */
  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = src; s.async = true;
      s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s);
    });
  }
  async function fetchAsset(rel) {
    const urls = location.protocol === 'file:' ? [ASSET_ORIGIN + 'www/' + rel, rel] : [rel, ASSET_ORIGIN + 'www/' + rel];
    let err;
    for (const u of urls) {
      try { const r = await fetch(u); if (r.ok) return await r.arrayBuffer(); err = new Error('HTTP ' + r.status); } catch (e) { err = e; }
    }
    throw err || new Error('Could not load ' + rel);
  }
  const eng = { wasmModule: null, lib: null, bytesSince: 0, workerUrls: {}, job: null };
  const IN_WORKER = typeof document === 'undefined';
  /* The engine is built to reserve a 1 GB heap up front, which most phones refuse
     ("could not allocate memory") before any file is read. Rewrite the wasm memory
     section to start at 64 MB instead; the heap still grows on demand up to its max. */
  function shrinkInitialHeap(bytes) {
    const d = new Uint8Array(bytes);
    let i = 8;
    while (i < d.length) {
      const id = d[i++]; let size = 0, sh = 0, b;
      do { b = d[i++]; size |= (b & 127) << sh; sh += 7; } while (b & 128);
      if (id === 5) {
        // count=1, flags=1 (has max), initial = 16384 pages as LEB128 80 80 01
        if (d[i] === 1 && d[i + 1] === 1 && d[i + 2] === 0x80 && d[i + 3] === 0x80 && d[i + 4] === 0x01) { d[i + 3] = 0x88; d[i + 4] = 0x00; }
        break;
      }
      i += size;
    }
    return bytes;
  }
  async function wasmModule() {
    if (!eng.wasmModule) eng.wasmModule = fetchAsset('vendor/libredwg/libredwg-web.wasm')
      .then(bytes => WebAssembly.compile(shrinkInitialHeap(bytes)))
      .catch(err => { eng.wasmModule = null; throw err; });
    return eng.wasmModule;
  }
  async function dwgLib(fresh) {
    if (!global.CceLibreDwg) await loadScript('vendor/libredwg/libredwg.bundle.js');
    await wasmModule();
    if (eng.lib && !fresh) return eng.lib;
    const L = global.CceLibreDwg;
    eng.lib = null; L.LibreDwg.instance = null;           // drop the old heap so GC can reclaim it
    const mod = eng.wasmModule;
    const inst = await new Promise((res, rej) => {
      L.createModule({
        instantiateWasm(imports, done) { WebAssembly.instantiate(mod, imports).then(i => done(i, mod)).catch(rej); return {}; },
        print() {}, printErr() {}
      }).then(res, rej);
    });
    eng.lib = L.LibreDwg.createByWasmInstance(inst); eng.bytesSince = 0;
    return eng.lib;
  }
  async function parseDwg(buf, onStage) {
    // LibreDWG has no reliable free(); start a fresh heap every ~40 MB of input, and
    // after any trap (a crashed reader leaves the heap unusable).
    const stage = s => { if (onStage) onStage(s); };
    stage('engine');
    let lib = await dwgLib(eng.bytesSince > 40e6);
    const L = global.CceLibreDwg;
    const read = l => {
      stage('read');
      const ptr = l.dwg_read_data(buf.slice(0), L.Dwg_File_Type.DWG); if (!ptr) throw new Error('empty');
      stage('convert');
      return l.convert(ptr);
    };
    let db;
    try { db = read(lib); }
    catch (e) { lib = await dwgLib(true); db = read(lib); }
    eng.bytesSince += buf.byteLength;
    stage('model');
    return normaliseLibreDwg(db);
  }
  /* Decode drawings in a background worker so the user can cancel large opens.
     Build the worker from the viewer and only the parser needed for the format.
     A Blob URL also works when the app is loaded from file://. */
  function workerUrl(kind) {
    if (!eng.workerUrls[kind]) {
      const parser = kind === 'dwg'
        ? 'vendor/libredwg/libredwg.bundle.js'
        : 'vendor/dxf-parser/dxf-parser.js';
      eng.workerUrls[kind] = Promise.all([fetchAsset(parser), fetchAsset('cad-viewer.js')])
        .then(([bundle, viewer]) => URL.createObjectURL(new Blob(['var window=self;\n', bundle, '\n', viewer], { type: 'text/javascript' })))
        .catch(() => {
          delete eng.workerUrls[kind];
          throw new Error('noworker');
        });
    }
    return eng.workerUrls[kind];
  }
  async function parseInWorker(buf, onStage, kind) {
    const job = eng.job = { cancel: null, cancelled: false };
    if (kind === 'dwg') onStage('engine');
    try {
      const [url, mod] = await Promise.all([workerUrl(kind), kind === 'dwg' ? wasmModule() : null]);
      if (job.cancelled) throw openCancelled();
      return await new Promise((res, rej) => {
        let w, settled = false;
        const end = (fn, value) => { if (!settled) { settled = true; if (w) w.terminate(); fn(value); } };
        job.cancel = () => end(rej, openCancelled());
        try { w = new Worker(url); } catch (e) { end(rej, new Error('noworker')); return; }
        w.onmessage = ev => {
          if (settled) return;
          const d = ev.data || {};
          if (d.stage) onStage(d.stage);
          else if (d.model) end(res, d.model);
          else if (d.error) end(rej, new Error(d.error));
        };
        w.onerror = ev => { ev.preventDefault(); end(rej, new Error('noworker')); };
        const copy = buf.slice(0);
        try { w.postMessage({ kind, mod, buf: copy }, [copy]); } catch (e) { end(rej, new Error('noworker')); }
      });
    } finally {
      if (eng.job === job) eng.job = null;
    }
  }
  let openGeneration = 0;
  function openCancelled() { return Object.assign(new Error('Opening cancelled.'), { name: 'AbortError' }); }
  function cancelOpen() {
    openGeneration++;
    const j = eng.job;
    if (j) { j.cancelled = true; if (j.cancel) j.cancel(); }
    V.loading = false;
    setLoading(false);
  }
  async function parseDxf(buf) {
    const head = new Uint8Array(buf, 0, Math.min(22, buf.byteLength));
    if (String.fromCharCode.apply(null, head).indexOf('AutoCAD Binary DXF') === 0) throw new Error('This is a binary DXF. Save it as an ASCII DXF (or open the DWG) instead.');
    if (!global.DxfParser) await loadScript('vendor/dxf-parser/dxf-parser.js');
    const text = new TextDecoder('utf-8').decode(buf);
    const d = new global.DxfParser().parseSync(text);
    if (!d) throw new Error('empty');
    return normaliseDxf(d);
  }

  /* ---------- viewer state ---------- */
  const V = {
    flat: null, fileName: '', fileKey: '', ext: '', canvas: null, ctx: null, dpr: 1, W: 0, H: 0,
    cx: 0, cy: 0, s: 1, ox: 0, oy: 0,     // view centre (world, offset-relative), pixels per unit, world origin offset
    tool: 'pan', pts: [], closedArea: false, picked: null, snapMark: null,
    unit: 'mm', toM: 0.001, unitFromFile: false, dark: true,
    paths: null, grid: null, pointers: new Map(), gesture: null, lastTap: 0, raf: 0, lastResult: null,
    cache: null, cacheView: null, lastWheel: 0, settle: 0,
    marks: [], undoS: [], redoS: [], color: '#facc15', mono: false, layout: 0, drag: null, moveSel: -1, pend: null, cat: null, toolId: 'pan', single: false, prec: null, layerPrev: null,
    model: null, layerOff: new Set(), info: null, finds: [], findQuery: '', findIdx: -1, findMark: null, pbb: null,
    loading: false
  };

  function buildPaths() {
    const f = V.flat, ox = V.ox, oy = V.oy;
    const groups = [], points = [];
    f.prims.forEach(p => {
      const gr = groups[p.cl | 0] || (groups[p.cl | 0] = { strokes: [], fills: [], hatches: [] });
      if (p.ty === 'O') { points.push(p); return; }
      if (p.contours) {
        const path = new Path2D();
        p.contours.forEach(contour => {
          path.moveTo(contour[0] - ox, contour[1] - oy);
          for (let i = 2; i < contour.length; i += 2) path.lineTo(contour[i] - ox, contour[i + 1] - oy);
          path.closePath();
        });
        gr.hatches.push({ k: p.k, path });
        return;
      }
      const set = p.fill ? gr.fills : gr.strokes;
      const path = set[p.k] || (set[p.k] = new Path2D());
      const g = p.f;
      if (p.seg) { for (let i = 0; i + 3 < g.length; i += 4) { path.moveTo(g[i] - ox, g[i + 1] - oy); path.lineTo(g[i + 2] - ox, g[i + 3] - oy); } return; }
      path.moveTo(g[0] - ox, g[1] - oy);
      for (let i = 2; i < g.length; i += 2) path.lineTo(g[i] - ox, g[i + 1] - oy);
      if (p.fill) path.closePath();
    });
    V.paths = groups; V.pointMarks = points;
    const bb = V.pbb = new Float64Array(f.prims.length * 4);
    f.prims.forEach((p, n) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; const g = p.f;
      for (let i = 0; i < g.length; i += 2) { if (g[i] < x0) x0 = g[i]; if (g[i] > x1) x1 = g[i]; if (g[i + 1] < y0) y0 = g[i + 1]; if (g[i + 1] > y1) y1 = g[i + 1]; }
      bb[4 * n] = x0; bb[4 * n + 1] = y0; bb[4 * n + 2] = x1; bb[4 * n + 3] = y1;
    });
    // Uniform snap grid (~64×64 cells over the extents)
    const w = Math.max(f.maxX - f.minX, 1e-9), h = Math.max(f.maxY - f.minY, 1e-9);
    const cell = Math.max(w, h) / 64, cells = new Map(), s = f.snaps;
    for (let i = 0; i < s.length; i += 3) {
      const key = Math.floor((s[i] - f.minX) / cell) + ',' + Math.floor((s[i + 1] - f.minY) / cell);
      let a = cells.get(key); if (!a) cells.set(key, a = []); a.push(i);
    }
    V.grid = { cell, cells };
  }
  function findSnap(wx, wy, radius) {
    const f = V.flat, g = V.grid; if (!f || !g) return null;
    const s = f.snaps;
    const i0 = Math.floor((wx - radius - f.minX) / g.cell), i1 = Math.floor((wx + radius - f.minX) / g.cell);
    const j0 = Math.floor((wy - radius - f.minY) / g.cell), j1 = Math.floor((wy + radius - f.minY) / g.cell);
    let best = null, bd = radius * radius;
    const visit = idx => { for (const i of idx) { const dx = s[i] - wx, dy = s[i + 1] - wy, d = dx * dx + dy * dy; if (d < bd || (d === bd && best && s[i + 2] < best.k)) { bd = d; best = { x: s[i], y: s[i + 1], k: s[i + 2] }; } } };
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 4096) { g.cells.forEach(visit); return best; }
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const a = g.cells.get(i + ',' + j); if (a) visit(a); }
    return best;
  }
  function pickShape(wx, wy, kind) {
    let best = null;
    for (const sh of V.flat.shapes) {
      if (kind && sh.label !== kind) continue;
      const b = sh.bbox;
      if (sh.cl && !inRect(V.flat.clips[sh.cl - 1].r, wx, wy)) continue;
      if (wx < b[0] || wx > b[2] || wy < b[1] || wy > b[3]) continue;
      if (best && sh.area >= best.area) continue;
      if (pointInPoly(sh.f, wx, wy) && !sh.holes?.some(ring => pointInPoly(ring, wx, wy))) best = sh;
    }
    return best;
  }

  /* Nearest drawn object to a tap (for the Info tool) */
  function pickPrim(wx, wy, tol, curveOnly = false) {
    const f = V.flat, bb = V.pbb; if (!f || !bb) return null;
    let best = null, bd = tol;
    for (let n = 0; n < f.prims.length; n++) {
      if (wx < bb[4 * n] - bd || wx > bb[4 * n + 2] + bd || wy < bb[4 * n + 1] - bd || wy > bb[4 * n + 3] + bd) continue;
      const primitive = f.prims[n];
      if (primitive.seg || primitive.contours || (curveOnly && !primitive.r)) continue;
      if (primitive.cl && !inRect(f.clips[primitive.cl - 1].r, wx, wy)) continue;
      const g = primitive.f;
      for (let i = 0; i + 3 < g.length; i += 2) {
        const ax = g[i], ay = g[i + 1], dx = g[i + 2] - ax, dy = g[i + 3] - ay, l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wy - ay) * dy) / l2)) : 0;
        const d = Math.hypot(wx - ax - t * dx, wy - ay - t * dy);
        if (d < bd) { bd = d; best = primitive; }
      }
    }
    if (!curveOnly) {
      const label = pickLabel(wx, wy);
      if (label) return label;
      if (!best) {
        const region = pickShape(wx, wy, 'Hatch');
        if (region) best = { ...region, ty: 'H', region: true };
      }
    }
    return best;
  }
  function pickLabel(wx, wy) {
    for (let i = V.flat.texts.length - 1; i >= 0; i--) {
      const t = V.flat.texts[i], height = t.h * V.s;
      if (height < 3 || (t.cl && !inRect(V.flat.clips[t.cl - 1].r, wx, wy))) continue;
      const x = wx - t.x, y = wy - t.y, c = Math.cos(t.rot), s = Math.sin(t.rot);
      const px = (x * c + y * s) * V.s, py = (x * s - y * c) * V.s;
      const lines = t.wl || t.lines;
      const width = lines.reduce((max, line) => Math.max(max, line.length), 0) * height * 0.75;
      const totalHeight = height * (1.3 + (lines.length - 1) * 1.667);
      const top = t.ay === 'top' ? 0 : t.ay === 'middle' ? -totalHeight / 2 : -totalHeight;
      if (px >= -width * t.ax - 3 && px <= width * (1 - t.ax) + 3 && py >= top - 3 && py <= top + totalHeight + 3)
        return { ...t, ty: 'T', f: [t.x, t.y, t.x, t.y] };
    }
    return null;
  }
  const TYPE_NAMES = { L: 'Line', P: 'Polyline', F: 'Solid', C: 'Circle', A: 'Arc', E: 'Ellipse', S: 'Spline', H: 'Hatch', O: 'Point', T: 'Text' };
  function describe(p) {
    const g = p.f, n = g.length, closed = n >= 8 && g[0] === g[n - 2] && g[1] === g[n - 1];
    const ap = flatAreaPerim(closed ? g.slice(0, -2) : g, closed);
    const parts = [];
    if (p.ty === 'T') parts.push(p.lines.join(' '), 'Height ' + lenText(p.h));
    else if (p.ty === 'O') {
      const point = modelPoint({ x: g[0], y: g[1] }, p.cl);
      parts.push('X ' + fmtNum(point.x), 'Y ' + fmtNum(point.y));
    } else if (p.region) parts.push('Perimeter ' + lenText(p.perim), 'Area ' + areaText(p.area));
    else if (p.ty === 'L' && n === 4) {
      const a = modelPoint({ x: g[0], y: g[1] }, p.cl), b = modelPoint({ x: g[2], y: g[3] }, p.cl);
      const dx = b.x - a.x, dy = b.y - a.y;
      parts.push('Length ' + lenText(ap.perim), 'Angle ' + fmtDeg((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360),
        'ΔX ' + fmtLen(Math.abs(dx), 1), 'ΔY ' + fmtLen(Math.abs(dy), 1));
    } else if (p.ty === 'C' && p.r) {
      parts.push('Radius ' + lenText(p.r), 'Diameter ' + fmtLen(2 * p.r), 'Circumference ' + fmtLen(TAU * p.r), 'Area ' + areaText(Math.PI * p.r * p.r));
    } else if (p.ty === 'A' && p.r) {
      const al = p.arc;
      parts.push('Radius ' + lenText(p.r), 'Arc length ' + fmtLen(al), 'Angle ' + fmtDeg(al / p.r * 180 / Math.PI));
    } else if (closed) {
      parts.push('Perimeter ' + lenText(ap.perim), 'Area ' + areaText(ap.area));
    } else parts.push('Length ' + lenText(ap.perim));
    return { kind: 'info', title: (TYPE_NAMES[p.ty] || 'Object') + ' · Layer ' + (p.ly || '0'), detail: parts.join(' · ') };
  }

  /* screen ↔ world (world here = absolute drawing coords) */
  function toWorld(sx, sy) { return { x: (sx - V.W / 2) / V.s + V.cx + V.ox, y: (V.H / 2 - sy) / V.s + V.cy + V.oy }; }
  function toScreen(wx, wy) { return { x: (wx - V.ox - V.cx) * V.s + V.W / 2, y: V.H / 2 - (wy - V.oy - V.cy) * V.s }; }

  /* keepBox: re-fit the box that was fitted last time (used when only the canvas size changed) */
  function fit(keepBox) {
    const f = V.flat; if (!f || !V.W) return;
    const b = (keepBox === true && V.fitRect) || (keepBox !== false && f.fit) || [f.minX, f.minY, f.maxX, f.maxY];
    if (!isFinite(b[0]) || !isFinite(b[2])) { requestDraw(); return; }
    V.fitRect = b;
    let w = b[2] - b[0], h = b[3] - b[1];
    if (!(w > 0)) w = h > 0 ? h : 1; if (!(h > 0)) h = w;
    V.s = Math.min(V.W / w, V.H / h) * 0.92;
    V.cx = (b[0] + b[2]) / 2 - V.ox; V.cy = (b[1] + b[3]) / 2 - V.oy;
    V.fitted = true;
    requestDraw();
  }
  function resize() {
    const c = V.canvas; if (!c) return;
    const r = c.getBoundingClientRect();
    if (!r.width || !r.height) return;
    V.dpr = Math.min(global.devicePixelRatio || 1, 3);
    const first = !V.W;
    V.W = r.width; V.H = r.height;
    c.width = Math.round(V.W * V.dpr); c.height = Math.round(V.H * V.dpr);
    if (first) fit(); else if (V.fitted) fit(true); else requestDraw();   // stay fitted while the layout settles
    draw();                                              // resizing clears the canvas — repaint now, not next frame
  }
  function requestDraw() { if (!V.raf) V.raf = requestAnimationFrame(() => { V.raf = 0; draw(); }); }

  /* The drawing is rendered into an offscreen cache; taps only repaint the overlay,
     and while a finger is moving a big drawing is shown as a transformed copy of the
     cache, then re-rendered sharp once the gesture settles. */
  function draw(fresh = false) {
    const c = V.canvas, ctx = V.ctx; if (!c || !ctx) return;
    const cache = V.cache || (V.cache = document.createElement('canvas'));
    const view = [V.cx, V.cy, V.s, c.width, c.height, V.dark, V.flat, V.mono];
    const cv = V.cacheView, same = cv && view.every((x, i) => x === cv[i]);
    const big = V.flat && (V.flat.count > 15000 || V.flat.texts.length > 2000);
    const moving = V.pointers.size > 0 || Date.now() - V.lastWheel < 180;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (!fresh && !same && big && moving && cv && cv[3] === c.width && cv[4] === c.height && cv[6] === V.flat && cv[5] === V.dark && cv[7] === V.mono) {
      const k = V.s / cv[2], dpr = V.dpr;
      ctx.fillStyle = V.dark ? '#000000' : '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.setTransform(k, 0, 0, k, (V.W / 2 * (1 - k) + (cv[0] - V.cx) * V.s) * dpr, (V.H / 2 * (1 - k) - (cv[1] - V.cy) * V.s) * dpr);
      ctx.drawImage(cache, 0, 0);
      ctx.setTransform(V.dpr, 0, 0, V.dpr, 0, 0);
      drawOverlay(ctx);
      clearTimeout(V.settle); V.settle = setTimeout(requestDraw, 200);
      return;
    }
    if (!same) {
      cache.width = c.width; cache.height = c.height;
      renderDrawing(cache, cache.getContext('2d'));
      V.cacheView = view;
    }
    ctx.drawImage(cache, 0, 0);
    ctx.setTransform(V.dpr, 0, 0, V.dpr, 0, 0);
    drawOverlay(ctx);
  }
  function renderDrawing(c, ctx, vw) {
    const f = V.flat;
    vw = vw || { cx: V.cx, cy: V.cy, s: V.s, W: V.W, H: V.H };
    const dpr = V.dpr, fg = V.dark ? '#ffffff' : '#000000';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = V.dark ? '#000000' : '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
    if (!f || !V.paths) return;
    const k = vw.s * dpr;
    const sx = wx => (wx - V.ox - vw.cx) * vw.s + vw.W / 2, sy = wy => vw.H / 2 - (wy - V.oy - vw.cy) * vw.s;
    ctx.setTransform(k, 0, 0, -k, (vw.W / 2 - vw.cx * vw.s) * dpr, (vw.H / 2 + vw.cy * vw.s) * dpr);
    ctx.lineWidth = 1 / vw.s; ctx.lineJoin = 'miter'; ctx.lineCap = 'butt';
    V.paths.forEach((gr, ci) => {
      if (!gr) return;
      if (ci) { const r = f.clips[ci - 1].r; ctx.save(); ctx.beginPath(); ctx.rect(r[0] - V.ox, r[1] - V.oy, r[2] - r[0], r[3] - r[1]); ctx.clip(); }
      gr.hatches.forEach(({ k, path }) => {
        const rgb = f.colours[k];
        ctx.fillStyle = rgb < 0 || V.mono ? fg : rgbCss(rgb);
        ctx.fill(path, 'evenodd');
      });
      f.colours.forEach((rgb, i) => {
        if (!gr.fills[i] && !gr.strokes[i]) return;
        const col = (rgb < 0 || V.mono) ? fg : rgbCss(rgb);
        if (gr.fills[i]) { ctx.fillStyle = col; ctx.fill(gr.fills[i]); }
        if (gr.strokes[i]) { ctx.strokeStyle = col; ctx.stroke(gr.strokes[i]); }
      });
      if (ci) ctx.restore();
    });
    // Text — screen space, culled, skipped when too small to read.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const p of V.pointMarks || []) {
      const x = sx(p.f[0]), y = sy(p.f[1]), rgb = f.colours[p.k];
      ctx.fillStyle = rgb < 0 || V.mono ? fg : rgbCss(rgb);
      ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
    for (const t of f.texts) {
      const hp = t.h * vw.s; if (hp < 3) continue;
      const px = sx(t.x), py = sy(t.y);
      const span = hp * (t.lines.length * 1.7 + 2) + hp * 40;
      if (px < -span || px > vw.W + span || py < -span || py > vw.H + span) continue;
      ctx.save();
      if (t.cl) { const r = f.clips[t.cl - 1].r; ctx.beginPath(); ctx.rect(sx(r[0]), sy(r[3]), (r[2] - r[0]) * vw.s, (r[3] - r[1]) * vw.s); ctx.clip(); }
      ctx.translate(px, py); ctx.rotate(-t.rot);
      ctx.fillStyle = (f.colours[t.k] < 0 || V.mono) ? fg : rgbCss(f.colours[t.k]);
      // Fonts past ~1000 px are unreliable, so very deep zoom draws a 1000 px font scaled
      // up: text keeps growing with the lines instead of stopping at a fixed size.
      const q = Math.max(1, hp * 1.38 / 1000), th = hp / q;
      if (q > 1) ctx.scale(q, q);
      ctx.font = (th * 1.38).toFixed(1) + 'px sans-serif';
      ctx.textBaseline = t.m ? 'top' : t.ay;
      const lines = t.w ? (t.wl || (t.wl = wrapText(ctx, t.lines, t.w * th))) : t.lines;
      const n = lines.length, lh = th * 1.667;
      let y0 = 0;
      if (t.m) y0 = t.ay === 'top' ? 0 : t.ay === 'middle' ? -(n * lh - (lh - th)) / 2 : -(n * lh - (lh - th));
      for (let i = 0; i < n; i++) {
        const str = lines[i]; if (!str) continue;
        const w = t.ax ? ctx.measureText(str).width * t.ax : 0;
        ctx.fillText(str, -w, y0 + i * lh);
      }
      ctx.restore();
    }
  }
  // Word-wrap multi-line text to its box width (px at the current font); cached per text.
  function wrapText(ctx, lines, maxPx) {
    const out = [];
    lines.forEach(line => {
      if (!line || ctx.measureText(line).width <= maxPx * 1.03) { out.push(line); return; }
      let cur = '';
      line.split(' ').forEach(word => {
        const tryLine = cur ? cur + ' ' + word : word;
        if (cur && ctx.measureText(tryLine).width > maxPx * 1.03) { out.push(cur); cur = word; } else cur = tryLine;
      });
      out.push(cur);
    });
    return out;
  }
  /* Magnifier shown while a finger is down in a point-picking tool: 3× view of the
     drawing under the finger, with a crosshair at the exact point that will be used. */
  const LOUPE = 132, LOUPE_ZOOM = 3;
  function drawLoupe(ctx) {
    const a = V.aim; if (!a || !V.flat) return;
    const w = toWorld(a.x, a.y), dpr = V.dpr;
    const lc = V.loupeC || (V.loupeC = document.createElement('canvas'));
    if (lc.width !== LOUPE * dpr) { lc.width = lc.height = LOUPE * dpr; }
    renderDrawing(lc, lc.getContext('2d'), { cx: w.x - V.ox, cy: w.y - V.oy, s: V.s * LOUPE_ZOOM, W: LOUPE, H: LOUPE });
    const r = LOUPE / 2, m = 10, top = 62;                             // clear of the top toolbar
    const left = !(a.x < LOUPE + 3 * m && a.y < top + LOUPE + 3 * m);  // dodge the finger
    const cx = left ? m + r : V.W - m - r, cy = top + m + r;
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.clip();
    ctx.drawImage(lc, cx - r, cy - r, LOUPE, LOUPE);
    const sm = V.snapMark;
    const tx = sm ? cx + (sm.x - w.x) * V.s * LOUPE_ZOOM : cx, ty = sm ? cy - (sm.y - w.y) * V.s * LOUPE_ZOOM : cy;
    ctx.strokeStyle = sm ? '#22d3ee' : '#f43f5e'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(tx - 14, ty); ctx.lineTo(tx - 3, ty); ctx.moveTo(tx + 3, ty); ctx.lineTo(tx + 14, ty);
    ctx.moveTo(tx, ty - 14); ctx.lineTo(tx, ty - 3); ctx.moveTo(tx, ty + 3); ctx.lineTo(tx, ty + 14); ctx.stroke();
    if (sm) { ctx.strokeRect(tx - 6, ty - 6, 12, 12); }
    ctx.restore();
    ctx.strokeStyle = sm ? '#22d3ee' : '#ffffff'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.stroke();
  }
  function drawOverlay(ctx) {
    drawMarks(ctx);
    if (V.drag && V.drag.pts.length > 1) {
      const d = V.drag.pts;
      ctx.lineWidth = 2;
      if (V.tool === 'zoomwin') {
        const a = d[0], b = d[d.length - 1];
        ctx.strokeStyle = '#22d3ee'; ctx.fillStyle = 'rgba(34,211,238,.12)'; ctx.setLineDash([6, 4]);
        ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y); ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y); ctx.setLineDash([]);
      } else { ctx.strokeStyle = V.color; ctx.lineJoin = 'round'; ctx.beginPath(); d.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke(); }
    }
    const pts = V.pts.map(p => toScreen(p.x, p.y));
    ctx.lineWidth = 2; ctx.strokeStyle = '#f59e0b'; ctx.fillStyle = 'rgba(245,158,11,.18)';
    if (V.picked) {
      ctx.save();
      if (V.picked.cl) {
        const r = V.flat.clips[V.picked.cl - 1].r;
        const origin = toScreen(r[0], r[3]);
        ctx.beginPath(); ctx.rect(origin.x, origin.y, (r[2] - r[0]) * V.s, (r[3] - r[1]) * V.s); ctx.clip();
      }
      ctx.beginPath();
      for (const ring of [V.picked.f, ...(V.picked.holes || [])]) {
        for (let i = 0; i < ring.length; i += 2) {
          const p = toScreen(ring[i], ring[i + 1]);
          i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
        }
        ctx.closePath();
      }
      ctx.fill('evenodd'); ctx.stroke(); ctx.restore();
    }
    if (pts.length) {
      ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
      if (V.tool === 'area' && V.closedArea) { ctx.closePath(); ctx.fill(); }
      ctx.stroke();
      ctx.fillStyle = '#f59e0b';
      pts.forEach(p => { ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, TAU); ctx.fill(); });
      // segment labels
      if (V.tool === 'dist' && pts.length > 1) {
        ctx.font = '600 11px sans-serif'; ctx.textBaseline = 'bottom';
        for (let i = 1; i < pts.length; i++) {
          const d = Math.hypot(V.pts[i].x - V.pts[i - 1].x, V.pts[i].y - V.pts[i - 1].y);
          const s = fmtLen(d), mx = (pts[i].x + pts[i - 1].x) / 2, my = (pts[i].y + pts[i - 1].y) / 2;
          const w = ctx.measureText(s).width + 8;
          ctx.fillStyle = 'rgba(0,0,0,.72)'; ctx.fillRect(mx - w / 2, my - 18, w, 16);
          ctx.fillStyle = '#fbbf24'; ctx.fillText(s, mx - w / 2 + 4, my - 4);
        }
      }
    }
    const tag = (s, x, y) => {
      ctx.font = '600 11px sans-serif'; ctx.textBaseline = 'bottom';
      const w = ctx.measureText(s).width + 8;
      ctx.fillStyle = 'rgba(0,0,0,.72)'; ctx.fillRect(x, y - 16, w, 16);
      ctx.fillStyle = '#fbbf24'; ctx.fillText(s, x + 4, y - 2);
    };
    if (V.tool === 'angle' && pts.length === 3) {
      const a0 = Math.atan2(pts[0].y - pts[1].y, pts[0].x - pts[1].x), a1 = Math.atan2(pts[2].y - pts[1].y, pts[2].x - pts[1].x);
      let d = a1 - a0; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU;
      ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(pts[1].x, pts[1].y, 26, a0, a1, d < 0); ctx.stroke();
      tag(fmtDeg(Math.abs(d) * 180 / Math.PI), pts[1].x + 10, pts[1].y - 10);
    }
    if (V.tool === 'coord' && pts.length) tag('X ' + fmtNum(V.pts[0].x) + '  Y ' + fmtNum(V.pts[0].y), pts[0].x + 10, pts[0].y - 8);
    if (V.tool === 'info' && V.info) {
      const g = V.info.f; ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 3; ctx.beginPath();
      for (let i = 0; i < g.length; i += 2) { const p = toScreen(g[i], g[i + 1]); i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); }
      ctx.stroke();
    }
    if (V.findMark) {
      const p = toScreen(V.findMark.x, V.findMark.y);
      ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p.x, p.y, 22, 0, TAU); ctx.stroke();
    }
    const sm = V.snapMark;
    if (sm) {
      const p = toScreen(sm.x, sm.y), r = 7;
      ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2; ctx.beginPath();
      if (sm.k === SNAP_END || sm.k === SNAP_INS) ctx.rect(p.x - r, p.y - r, 2 * r, 2 * r);
      else if (sm.k === SNAP_MID) { ctx.moveTo(p.x, p.y - r); ctx.lineTo(p.x + r, p.y + r); ctx.lineTo(p.x - r, p.y + r); ctx.closePath(); }
      else if (sm.k === SNAP_CEN) ctx.arc(p.x, p.y, r, 0, TAU);
      else { ctx.moveTo(p.x - r, p.y - r); ctx.lineTo(p.x + r, p.y + r); ctx.moveTo(p.x + r, p.y - r); ctx.lineTo(p.x - r, p.y + r); }
      ctx.stroke();
    }
    drawLoupe(ctx);
  }

  /* ---------- markups: drawn / annotated / dimensioned on top of the drawing ---------- */
  const MARK_TOOLS = { m_line: ['line', 2], m_arrow: ['arrow', 2], m_rect: ['rect', 2], m_cloud: ['cloud', 2], m_circle: ['circle', 2], m_ellipse: ['ellipse', 2], m_arc: ['arc', 3], dim: ['dim', 2], diml: ['diml', 2], dima: ['dima', 3] };
  const ALIAS = { dist1: 'dist' };
  const two = ['Tap the first corner', 'Tap the opposite corner'];
  const PROMPTS = {
    m_line: ['Tap the start point', 'Tap the end point'], m_arrow: ['Tap where the arrow starts', 'Tap where it points'],
    m_rect: two, m_cloud: two, m_circle: ['Tap the centre', 'Tap a point on the circle'],
    m_pline: ['Tap the first point', 'Tap the next point', 'Tap the next point — Done to finish'],
    m_free: ['Drag a finger to sketch'], m_text: ['Tap where the note goes'],
    m_ellipse: two, m_arc: ['Tap the start of the arc', 'Tap a point on the arc', 'Tap the end of the arc'],
    m_leader: ['Tap what the note points at', 'Tap where the note goes'], m_num: ['Tap to place the next number'],
    arclen: ['Tap a circle or arc to measure its length'],
    diml: ['Tap the first point', 'Tap the second point'], dimd: ['Tap a circle or arc'], dimarc: ['Tap an arc or circle'],
    layoff: ['Tap an object to turn its layer off'], layiso: ['Tap an object to keep only its layer on'],
    dim: ['Tap the first point', 'Tap the second point'], dimr: ['Tap a circle or arc'],
    dima: ['Tap a point on the first side', 'Tap the corner', 'Tap a point on the other side'],
    erase: ['Tap a markup to delete it'], move: ['Tap the markup to move', 'Tap its new position'],
    zoomwin: ['Drag a box around the area to zoom into']
  };
  const prefKey = name => 'cce_cad_' + name + ':drawing:' + V.fileKey;
  function readPref(name) {
    try {
      const key = prefKey(name), current = localStorage.getItem(key);
      if (current !== null) return current;
      const legacyKey = 'cce_cad_' + name + ':' + V.fileName;
      const legacy = localStorage.getItem(legacyKey);
      if (legacy !== null) {
        localStorage.setItem(key, legacy);
        localStorage.removeItem(legacyKey);
      }
      return legacy;
    } catch (e) { return null; }
  }
  function saveMarks() {
    try { localStorage.setItem(prefKey('marks'), JSON.stringify(V.marks)); }
    catch (e) { toastMsg('Could not save markups on this device.'); }
  }
  function loadMarks() {
    try {
      const marks = JSON.parse(readPref('marks') || '[]');
      return Array.isArray(marks) ? marks.filter(mark => Array.isArray(mark?.pts) && mark.pts.length &&
        mark.pts.every(point => Number.isFinite(point?.x) && Number.isFinite(point?.y)) &&
        (mark.t !== 'leader' || mark.pts.length >= 2)) : [];
    } catch (e) { return []; }
  }
  async function drawingKey(name, bytes) {
    if (global.crypto?.subtle) {
      try {
        const hash = new Uint8Array(await global.crypto.subtle.digest('SHA-256', bytes));
        return JSON.stringify([name, Array.from(hash, b => b.toString(16).padStart(2, '0')).join('')]);
      } catch (e) { /* Older WebViews can lack the native digest in a local page. */ }
    }
    let hash = 2166136261;
    for (const byte of new Uint8Array(bytes)) hash = Math.imul(hash ^ byte, 16777619);
    return JSON.stringify([name, bytes.byteLength, hash >>> 0]);
  }
  function commit(fn) { V.undoS.push(JSON.stringify(V.marks)); if (V.undoS.length > 60) V.undoS.shift(); V.redoS = []; fn(); saveMarks(); requestDraw(); }
  function addMark(t, pts, extra) { commit(() => V.marks.push(Object.assign({ t, pts: pts.map(p => ({ x: p.x, y: p.y })), c: V.color, l: V.layout }, extra || {}))); }
  function topUndo() {
    if (V.pts.length) { undo(); return; }
    if (!V.undoS.length) { toastMsg('Nothing to undo'); return; }
    clear();
    V.redoS.push(JSON.stringify(V.marks)); V.marks = JSON.parse(V.undoS.pop()); saveMarks(); requestDraw();
  }
  function topRedo() {
    if (!V.redoS.length) { toastMsg('Nothing to redo'); return; }
    clear();
    V.undoS.push(JSON.stringify(V.marks)); V.marks = JSON.parse(V.redoS.pop()); saveMarks(); requestDraw();
  }
  function clearMarks() {
    if (!V.marks.some(m => (m.l | 0) === V.layout)) { toastMsg('No markups to delete'); return; }
    clear();
    commit(() => { V.marks = V.marks.filter(m => (m.l | 0) !== V.layout); });
    toastMsg('Markups deleted — Undo brings them back');
  }
  function markOutline(m) {
    const p = m.pts;
    if ((m.t === 'rect' || m.t === 'cloud') && p.length > 1) { const a = p[0], b = p[1]; return [a.x, a.y, b.x, a.y, b.x, b.y, a.x, b.y, a.x, a.y]; }
    if (m.t === 'circle' && p.length > 1) return arcPoints(p[0].x, p[0].y, Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y), 0, TAU, []);
    if (m.t === 'ellipse' && p.length > 1) {
      const cx = (p[0].x + p[1].x) / 2, cy = (p[0].y + p[1].y) / 2, rx = Math.abs(p[1].x - p[0].x) / 2, ry = Math.abs(p[1].y - p[0].y) / 2, f = [];
      for (let i = 0; i <= 64; i++) f.push(cx + rx * Math.cos(TAU * i / 64), cy + ry * Math.sin(TAU * i / 64));
      return f;
    }
    if (m.t === 'arc' && p.length > 2) {
      const c = circum([p[0].x, p[0].y, p[1].x, p[1].y, p[2].x, p[2].y]);
      if (c) {
        const r = Math.hypot(p[0].x - c.x, p[0].y - c.y), nrm = a => ((a % TAU) + TAU) % TAU;
        const a0 = Math.atan2(p[0].y - c.y, p[0].x - c.x), sw = nrm(Math.atan2(p[2].y - c.y, p[2].x - c.x) - a0), mid = nrm(Math.atan2(p[1].y - c.y, p[1].x - c.x) - a0);
        const sweep = mid <= sw ? sw : sw - TAU, f = [];
        for (let i = 0; i <= 48; i++) { const t = a0 + sweep * i / 48; f.push(c.x + r * Math.cos(t), c.y + r * Math.sin(t)); }
        return f;
      }
    }
    if (m.t === 'diml' && p.length > 1) {
      const h = Math.abs(p[1].x - p[0].x) >= Math.abs(p[1].y - p[0].y), c = h ? { x: p[1].x, y: p[0].y } : { x: p[0].x, y: p[1].y };
      return [p[0].x, p[0].y, c.x, c.y, p[1].x, p[1].y];
    }
    const f = []; p.forEach(q => f.push(q.x, q.y));
    if (f.length === 2) f.push(f[0], f[1]);
    return f;
  }
  function markText(mark) {
    return mark.t === 'dimarc' ? '⌒ ' + fmtLen(mark.arc, mark.measureScale) : String(mark.text || '');
  }
  function hitMark(wx, wy, tol) {
    let best = -1, bd = tol;
    V.marks.forEach((m, n) => {
      if ((m.l | 0) !== V.layout) return;
      if ((m.text || m.t === 'dimarc') && ['text', 'dimarc', 'leader', 'num'].includes(m.t)) {
        const a = m.pts[m.t === 'leader' ? 1 : 0], lines = markText(m).split('\n');
        const wpx = m.t === 'num' ? 22 : Math.max.apply(null, lines.map(l => l.length)) * 8.5 + 8;
        const anchored = m.t === 'text' || m.t === 'dimarc', hpx = anchored ? lines.length * 17 : 22;
        const dx = (wx - a.x) * V.s, dy = (a.y - wy) * V.s;                 // screen offset from the anchor (y down)
        const x0 = m.t === 'num' ? -11 : (m.t === 'leader' && m.pts[1].x < m.pts[0].x) ? -wpx : -4, y0 = anchored ? -16 : -11;
        if (dx >= x0 && dx <= x0 + wpx && dy >= y0 && dy <= y0 + hpx) { bd = 0; best = n; return; }
      }
      const g = markOutline(m);
      for (let i = 0; i + 3 < g.length; i += 2) {
        const ax = g[i], ay = g[i + 1], dx = g[i + 2] - ax, dy = g[i + 3] - ay, l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wy - ay) * dy) / l2)) : 0;
        const d = Math.hypot(wx - ax - t * dx, wy - ay - t * dy);
        if (d <= bd) { bd = d; best = n; }               // ties go to the newest (top-most) markup
      }
    });
    return best;
  }
  /* Centre of the circle through three spread-out points of a sampled circle / arc */
  function circum(f) {
    const n = f.length / 2; if (n < 3) return null;
    const j = 2 * Math.floor(n / 3), k = 2 * Math.floor(2 * n / 3);
    const bx = f[j] - f[0], by = f[j + 1] - f[1], cx = f[k] - f[0], cy = f[k + 1] - f[1];
    const d = 2 * (bx * cy - by * cx);
    const b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    if (Math.abs(d) <= Number.EPSILON * Math.max(b2, c2)) return null;
    return { x: f[0] + (b2 * cy - c2 * by) / d, y: f[1] + (c2 * bx - b2 * cx) / d };
  }
  function drawMarks(ctx) {
    const label = (s, x, y, ang) => {
      ctx.save(); ctx.translate(x, y);
      if (ang > Math.PI / 2 || ang < -Math.PI / 2) ang += Math.PI;
      ctx.rotate(ang); ctx.font = '600 12px sans-serif'; ctx.textBaseline = 'bottom'; ctx.textAlign = 'center';
      ctx.fillText(s, 0, -4); ctx.restore();
    };
    const ku0 = KU;
    for (const m of V.marks) {
      if ((m.l | 0) !== V.layout || !m.pts.length) continue;
      KU = m.measureScale || clipScale(clipAt(m.pts[0]));
      const p = m.pts.map(q => toScreen(q.x, q.y)), a = p[0], b = p[1] || p[0];
      ctx.strokeStyle = ctx.fillStyle = m.c || '#facc15'; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      ctx.beginPath();
      switch (m.t) {
        case 'rect': ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y); ctx.stroke(); break;
        case 'circle': ctx.arc(a.x, a.y, Math.hypot(b.x - a.x, b.y - a.y), 0, TAU); ctx.stroke(); break;
        case 'cloud': {
          const c = [[a.x, a.y], [b.x, a.y], [b.x, b.y], [a.x, b.y]];
          const cw = (b.x - a.x) * (b.y - a.y) > 0;
          for (let i = 0; i < 4; i++) {
            const s = c[i], e = c[(i + 1) % 4], len = Math.hypot(e[0] - s[0], e[1] - s[1]), n = Math.max(1, Math.round(len / 16));
            const th = Math.atan2(e[1] - s[1], e[0] - s[0]);
            for (let j = 0; j < n; j++) {
              const mx = s[0] + (e[0] - s[0]) * (j + 0.5) / n, my = s[1] + (e[1] - s[1]) * (j + 0.5) / n;
              ctx.arc(mx, my, len / n / 2, th + Math.PI, th, !cw);
            }
          }
          ctx.stroke(); break;
        }
        case 'dimarc': case 'text': {
          ctx.font = '600 14px sans-serif'; ctx.textBaseline = 'alphabetic';
          markText(m).split('\n').forEach((s, i) => ctx.fillText(s, a.x, a.y + i * 17));
          break;
        }
        case 'arrow': {
          ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(b.x, b.y);
          ctx.lineTo(b.x - 12 * Math.cos(ang - 0.4), b.y - 12 * Math.sin(ang - 0.4));
          ctx.lineTo(b.x - 12 * Math.cos(ang + 0.4), b.y - 12 * Math.sin(ang + 0.4)); ctx.closePath(); ctx.fill();
          break;
        }
        case 'dim': {
          const nx = -Math.sin(ang) * 6, ny = Math.cos(ang) * 6;
          ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
          ctx.moveTo(a.x - nx, a.y - ny); ctx.lineTo(a.x + nx, a.y + ny);
          ctx.moveTo(b.x - nx, b.y - ny); ctx.lineTo(b.x + nx, b.y + ny); ctx.stroke();
          label(fmtLen(Math.hypot(m.pts[1].x - m.pts[0].x, m.pts[1].y - m.pts[0].y)), (a.x + b.x) / 2, (a.y + b.y) / 2, ang);
          break;
        }
        case 'diml': {
          const dxw = Math.abs(m.pts[1].x - m.pts[0].x), dyw = Math.abs(m.pts[1].y - m.pts[0].y), h = dxw >= dyw;
          const c = h ? { x: b.x, y: a.y } : { x: a.x, y: b.y }, la = h ? 0 : -Math.PI / 2;
          const nx = h ? 0 : 6, ny = h ? 6 : 0;
          ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y);
          ctx.moveTo(a.x - nx, a.y - ny); ctx.lineTo(a.x + nx, a.y + ny);
          ctx.moveTo(c.x - nx, c.y - ny); ctx.lineTo(c.x + nx, c.y + ny); ctx.stroke();
          ctx.save(); ctx.lineWidth = 1; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.stroke(); ctx.restore();
          label(fmtLen(h ? dxw : dyw), (a.x + c.x) / 2, (a.y + c.y) / 2, la);
          break;
        }
        case 'dimd': {
          ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          [a, b].forEach(q => { ctx.beginPath(); ctx.arc(q.x, q.y, 2.5, 0, TAU); ctx.fill(); });
          label('Ø ' + fmtLen(Math.hypot(m.pts[1].x - m.pts[0].x, m.pts[1].y - m.pts[0].y)), (a.x + b.x) / 2, (a.y + b.y) / 2, ang);
          break;
        }
        case 'leader': {
          ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(a.x, a.y);
          ctx.lineTo(a.x + 12 * Math.cos(ang - 0.4), a.y + 12 * Math.sin(ang - 0.4));
          ctx.lineTo(a.x + 12 * Math.cos(ang + 0.4), a.y + 12 * Math.sin(ang + 0.4)); ctx.closePath(); ctx.fill();
          ctx.font = '600 14px sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = b.x >= a.x ? 'left' : 'right';
          ctx.fillText(String(m.text || ''), b.x + (b.x >= a.x ? 5 : -5), b.y); ctx.textAlign = 'left';
          break;
        }
        case 'num': {
          ctx.arc(a.x, a.y, 11, 0, TAU); ctx.stroke();
          ctx.font = '700 12px sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
          ctx.fillText(String(m.text || ''), a.x, a.y + 0.5); ctx.textAlign = 'left';
          break;
        }
        case 'arc': case 'ellipse': {
          const g = markOutline(m);
          for (let i = 0; i < g.length; i += 2) { const q = toScreen(g[i], g[i + 1]); i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y); }
          ctx.stroke(); break;
        }
        case 'dimr': {
          ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          ctx.beginPath(); ctx.arc(a.x, a.y, 2.5, 0, TAU); ctx.fill();
          label('R ' + fmtLen(Math.hypot(m.pts[1].x - m.pts[0].x, m.pts[1].y - m.pts[0].y)), (a.x + b.x) / 2, (a.y + b.y) / 2, ang);
          break;
        }
        case 'dima': {
          if (p.length < 3) break;
          const o = p[1], a0 = Math.atan2(p[0].y - o.y, p[0].x - o.x), a1 = Math.atan2(p[2].y - o.y, p[2].x - o.x);
          let d = a1 - a0; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU;
          const r = Math.min(40, Math.hypot(p[0].x - o.x, p[0].y - o.y), Math.hypot(p[2].x - o.x, p[2].y - o.y));
          ctx.moveTo(p[0].x, p[0].y); ctx.lineTo(o.x, o.y); ctx.lineTo(p[2].x, p[2].y); ctx.stroke();
          ctx.beginPath(); ctx.arc(o.x, o.y, r, a0, a1, d < 0); ctx.stroke();
          const mid = a0 + d / 2;
          label(fmtDeg(Math.abs(d) * 180 / Math.PI), o.x + (r + 14) * Math.cos(mid), o.y + (r + 14) * Math.sin(mid) + 8, 0);
          break;
        }
        default:
          p.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)); ctx.stroke();
      }
    }
    KU = ku0;
  }
  function finishDrag() {
    const d = V.drag; V.drag = null; if (!d || d.pts.length < 2) return;
    if (V.tool === 'zoomwin') {
      const a = d.pts[0], b = d.pts[d.pts.length - 1], w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      if (w > 12 && h > 12) {
        const c = toWorld((a.x + b.x) / 2, (a.y + b.y) / 2);
        V.fitted = false;
        V.cx = c.x - V.ox; V.cy = c.y - V.oy; V.s = Math.min(V.s * Math.min(V.W / w, V.H / h), 1e9);
      }
      setTool('pan');
    } else if (V.tool === 'm_free') {
      const out = []; let last = null;
      d.pts.forEach(p => { if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 2) { out.push(toWorld(p.x, p.y)); last = p; } });
      if (out.length > 1) addMark('line', out);
    }
    requestDraw();
  }
  function askText() { const b = document.getElementById('cadText'), i = document.getElementById('cadTextInput'); if (!b) return; b.style.display = ''; if (i) { i.value = ''; i.focus(); } }
  function addText(cancel) {
    const b = document.getElementById('cadText'), i = document.getElementById('cadTextInput');
    const s = i ? i.value.trim() : '';
    if (i) i.blur();
    if (b) b.style.display = 'none';
    if (!cancel && s && V.pend) addMark(V.pend.t, V.pend.pts, { text: s });
    V.pend = null; V.pts = []; V.snapMark = null; updateResult(); requestDraw();
  }
  function keepLayers() { V.layerPrev = new Set(V.layerOff); }
  function layPrev() {
    if (!V.layerPrev) { toastMsg('No earlier layer state'); return; }
    const cur = new Set(V.layerOff); V.layerOff = V.layerPrev; V.layerPrev = cur; relayer(); renderLayers();
  }
  function cyclePrec() {
    const order = [null, 0, 1, 2, 3, 4], i = order.indexOf(V.prec);
    V.prec = order[(i + 1) % order.length];
    toastMsg('Precision: ' + (V.prec === null ? 'automatic' : (0).toFixed(V.prec)));
    updateResult(); requestDraw();
  }
  function setColor(c) { V.color = c; renderSub(); }
  function setMono(on) { V.mono = !!on; requestDraw(); renderSub(); }
  function setLayout(i) {
    const L = V.model && V.model.layouts; if (!L || !L[i]) return;
    V.layout = i; V.model.ents = L[i].ents; V.model.vps = L[i].vps || [];
    setTool('pan');
    relayer(true); renderSub();
  }
  function saveImage() {
    const canvas = V.canvas;
    if (!canvas || !V.flat || !canvas.width || !canvas.height) return;
    draw(true);
    const name = (V.fileName || 'drawing').replace(/\.[^.]+$/, '') || 'drawing';
    if (typeof global.Android?.saveImage === 'function') {
      try {
        const base64 = canvas.toDataURL('image/png').split(',')[1];
        if (!base64) throw new Error('Empty image');
        toastMsg('Saving image…');
        global.Android.saveImage(base64, name);
      } catch (e) { toastMsg('Could not save the image.'); }
      return;
    }
    canvas.toBlob(blob => {
      if (!blob) { toastMsg('Could not save the image.'); return; }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name + '.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  }

  /* ---------- immersive viewer chrome (top bar, bottom categories, sub-tools) ---------- */
  const COLORS = ['#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ffffff', '#ff8080', '#ffff80', '#80ff80', '#80ffff', '#8080ff', '#ff80ff', '#cccccc',
    '#a65353', '#a6a653', '#53a653', '#53a6a6', '#5353a6', '#a653a6', '#999999', '#804040', '#808040', '#408040', '#408080', '#404080', '#804080', '#666666'];
  const MENU = [
    { id: 'measure', label: 'Measure', ic: 'fa-ruler', tools: [['dist1', 'Distance', 'fa-ruler-horizontal'], ['dist', 'Continuous', 'fa-ruler'], ['area', 'Area', 'fa-draw-polygon'], ['pick', 'Pick shape', 'fa-vector-square'], ['coord', 'ID Point', 'fa-crosshairs'], ['arclen', 'Arc Length', 'fa-bezier-curve'], ['info', 'Entity', 'fa-info-circle'], ['angle', 'Angle', 'fa-drafting-compass'], ['!toggleMore', 'Scale', 'fa-ruler-combined'], ['!cyclePrec', 'Precision', 'fa-sliders-h']] },
    { id: 'annot', label: 'Annotation', ic: 'fa-comment-alt', tools: [['m_free', 'Sketch', 'fa-pen'], ['m_arrow', 'Arrow', 'fa-long-arrow-alt-right'], ['m_text', 'Text', 'fa-font'], ['m_cloud', 'Revcloud', 'fa-cloud'], ['m_leader', 'Leader', 'fa-comment-alt'], ['m_line', 'Line', 'fa-minus'], ['m_rect', 'Rectangle', 'fa-vector-square'], ['m_ellipse', 'Ellipse', 'fa-circle'], ['m_num', 'Numbering', 'fa-list-ol']] },
    { id: 'draw', label: 'Draw', ic: 'fa-pencil-alt', tools: [['m_pline', 'Polyline', 'fa-draw-polygon'], ['m_line', 'Line', 'fa-minus'], ['m_text', 'Text', 'fa-font'], ['m_circle', 'Circle', 'fa-circle'], ['m_arc', 'Arc', 'fa-bezier-curve'], ['m_rect', 'Rectangle', 'fa-vector-square'], ['m_ellipse', 'Ellipse', 'fa-circle'], ['m_free', 'Sketch', 'fa-pen'], ['m_cloud', 'Revcloud', 'fa-cloud']] },
    { id: 'edit', label: 'Edit', ic: 'fa-edit', tools: [['move', 'Move', 'fa-arrows-alt'], ['erase', 'Erase', 'fa-eraser'], ['!clearMarks', 'Delete all', 'fa-trash'], ['!undo', 'Undo', 'fa-undo'], ['!redo', 'Redo', 'fa-redo']] },
    { id: 'layer', label: 'Layer', ic: 'fa-layer-group', tools: [['!toggleLayers', 'Layer List', 'fa-list'], ['layoff', 'Layer Off', 'fa-eye-slash'], ['layiso', 'Off Other layers', 'fa-filter'], ['!layPrev', 'Layer Previous', 'fa-undo'], ['!layAllOn', 'Turn All Layers On', 'fa-lightbulb']] },
    { id: 'dim', label: 'Dimension', ic: 'fa-ruler-horizontal', tools: [['dim', 'Aligned', 'fa-ruler'], ['diml', 'Linear', 'fa-arrows-alt-h'], ['dima', 'Angular', 'fa-drafting-compass'], ['dimr', 'Radius', 'fa-circle'], ['dimd', 'Diameter', 'fa-adjust'], ['dimarc', 'Arc Length', 'fa-bezier-curve']] },
    { id: 'color', label: 'Color', ic: 'fa-palette' },
    { id: 'tool', label: 'Tool', ic: 'fa-toolbox', tools: [['!toggleFind', 'Find', 'fa-search'], ['zoomwin', 'Zoom window', 'fa-search-plus'], ['pan', 'Pan', 'fa-arrows-alt'], ['!save', 'Save image', 'fa-save'], ['!pickFile', 'Open file', 'fa-folder-open']] },
    { id: 'layout', label: 'Layout', ic: 'fa-th-large' },
    { id: 'style', label: 'Visual style', ic: 'fa-eye', tools: [['!styleColor', '2D Colour', 'fa-palette'], ['!styleMono', 'Monochrome', 'fa-adjust'], ['!toggleBg', 'Background', 'fa-moon']] }
  ];
  const ACTIONS = {
    clearMarks, layPrev, cyclePrec, layAllOn: () => allLayers(true), toggleLayers: () => toggleLayers(), toggleFind: () => toggleFind(), toggleBg: () => toggleBg(),
    toggleMore: () => togglePanel('cadMore'),
    pickFile: () => { if (typeof global.pickDrawing === 'function') global.pickDrawing(); },
    toTakeoff: () => { if (typeof global.openDrawTakeoff === 'function') global.openDrawTakeoff(); },
    close: () => { cancelOpen(); if (typeof global.goBack === 'function') global.goBack(); },
    styleColor: () => setMono(false), styleMono: () => setMono(true),
    save: saveImage, undo: topUndo, redo: topRedo, fit: () => fit(false), zoomwin: () => setTool('zoomwin'), full: () => fullscreen()
  };
  const escapeText = text => String(text).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const ico = c => '<i class="fas ' + c + '"></i>';
  function buildChrome() {
    const wrap = document.getElementById('dwCadWrap'), stage = V.canvas && V.canvas.parentElement;
    if (!wrap || !stage || document.getElementById('cadBar')) return;
    const top = document.createElement('div'); top.id = 'cadTop';
    top.innerHTML = '<button type="button" class="cad-x" data-act="close" aria-label="Close viewer">' + ico('fa-times') + '</button><div class="cad-top-main">' +
      [['save', 'fa-save', 'Save as image'], ['undo', 'fa-undo', 'Undo'], ['redo', 'fa-redo', 'Redo'], ['zoomwin', 'fa-search-plus', 'Zoom window'], ['fit', 'fa-compress-arrows-alt', 'Zoom extents'], ['full', 'fa-expand', 'Full screen'], ['toggleMore', 'fa-ellipsis-h', 'More']]
        .map(b => '<button type="button" data-act="' + b[0] + '" aria-label="' + b[2] + '">' + ico(b[1]) + '</button>').join('') + '</div>' +
      '<button type="button" id="cadBareExit" data-act="full" aria-label="Exit full screen">' + ico('fa-compress') + '</button>';
    stage.appendChild(top);
    const mk = (id, html) => { const d = document.createElement('div'); d.id = id; d.innerHTML = html; wrap.appendChild(d); return d; };
    mk('cadText', '<input type="text" id="cadTextInput" placeholder="Type the note…" aria-label="Note text" maxlength="200"><button type="button" class="ra-btn" data-act="textOk">Add</button><button type="button" class="ra-btn" data-act="textCancel" aria-label="Cancel">' + ico('fa-times') + '</button>').style.display = 'none';
    mk('cadMore', '<label>Drawing units <select id="cadUnits2" aria-label="Drawing units">' + UNIT_CHOICES.map(u => '<option value="' + u[0] + '">' + u[0] + '</option>').join('') + '</select></label>' +
      '<button type="button" class="ra-btn" data-act="pickFile">' + ico('fa-folder-open') + ' Open another file</button>').style.display = 'none';
    mk('cadSub', '').style.display = 'none';
    mk('cadBar', MENU.map(m => '<button type="button" data-cat="' + m.id + '">' + ico(m.ic) + '<span>' + m.label + '</span></button>').join(''));
    ACTIONS.textOk = () => addText(false); ACTIONS.textCancel = () => addText(true);
    wrap.addEventListener('click', e => {
      const b = e.target.closest && e.target.closest('[data-act],[data-cat],[data-mtool],[data-col],[data-lay]'); if (!b || !wrap.contains(b)) return;
      if (b.dataset.act) { const f = ACTIONS[b.dataset.act]; if (f) f(); }
      else if (b.dataset.cat) openCat(b.dataset.cat);
      else if (b.dataset.mtool) setTool(b.dataset.mtool === V.toolId ? 'pan' : b.dataset.mtool);   // tapping the active tool again turns it off
      else if (b.dataset.col) setColor(b.dataset.col);
      else if (b.dataset.lay) setLayout(+b.dataset.lay);
    });
    const u2 = document.getElementById('cadUnits2'); u2.value = V.unit; u2.addEventListener('change', () => setUnit(u2.value, true));
    const units = document.getElementById('cadUnits');
    if (units) units.replaceChildren(...UNIT_CHOICES.map(([unit]) => new Option(unit, unit, false, V.unit === unit)));
    document.getElementById('cadTextInput').addEventListener('keydown', e => { if (e.key === 'Enter') addText(false); });
  }
  function openCat(id) {
    const m = MENU.find(x => x.id === id); if (!m) return;
    V.cat = V.cat === id ? null : id; renderSub();
  }
  function renderSub() {
    const sub = document.getElementById('cadSub'); if (!sub) return;
    document.querySelectorAll('#cadBar [data-cat]').forEach(b => b.classList.toggle('on', b.dataset.cat === V.cat));
    const m = MENU.find(x => x.id === V.cat);
    if (!m) { sub.style.display = 'none'; return; }
    let h = '';
    if (m.id === 'color') h = COLORS.map(c => '<button type="button" class="cad-swatch' + (c === V.color ? ' on' : '') + '" data-col="' + c + '" style="background:' + c + '" aria-label="Colour ' + c + '"></button>').join('');
    else if (m.id === 'layout') h = ((V.model && V.model.layouts) || []).map((l, i) => '<button type="button" data-lay="' + i + '"' + (i === V.layout ? ' class="on"' : '') + '>' + ico(i ? 'fa-th-large' : 'fa-vector-square') + '<span>' + escapeText(l.name) + '</span></button>').join('');
    else h = m.tools.map(t => t[0][0] === '!'
      ? '<button type="button" data-act="' + t[0].slice(1) + '"' + ((t[0] === '!styleMono' && V.mono) || (t[0] === '!styleColor' && !V.mono) ? ' class="on"' : '') + '>' + ico(t[2]) + '<span>' + t[1] + '</span></button>'
      : '<button type="button" data-mtool="' + t[0] + '"' + (t[0] === V.toolId ? ' class="on"' : '') + '>' + ico(t[2]) + '<span>' + t[1] + '</span></button>').join('');
    sub.innerHTML = h; sub.style.display = ''; sub.className = m.id === 'color' ? 'cad-colors' : '';
  }

  /* ---------- units & formatting ---------- */
  function fmtNum(v) {
    const a = Math.abs(v), d = V.prec !== null ? V.prec : a >= 1000 ? 1 : a >= 100 ? 2 : a >= 1 ? 3 : 4;
    return v.toLocaleString('en', { minimumFractionDigits: V.prec ?? 0, maximumFractionDigits: d });
  }
  function fmtDeg(a) { return Number(a.toFixed(2)) + '°'; }
  // Sheet measurements use the scale of the selected geometry or point viewport.
  let KU = 1;
  const inRect = (r, x, y) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3];
  function clipAt(p) {
    const clips = V.flat?.clips || [];
    for (let i = clips.length - 1; i >= 0; i--) if (inRect(clips[i].r, p.x, p.y)) return i + 1;
    return 0;
  }
  function clipScale(clip) { return clip ? 1 / V.flat.clips[clip - 1].s : 1; }
  function modelPoint(p, clip) {
    if (!clip) return p;
    const [a, b, c, d, tx, ty] = V.flat.clips[clip - 1].transform;
    const x = p.x - tx, y = p.y - ty, determinant = a * d - b * c;
    return { x: (d * x - c * y) / determinant, y: (a * y - b * x) / determinant };
  }
  function fmtLen(d, scale = KU) { return fmtNum(d * scale) + ' ' + V.unit; }
  function lenText(d) { return fmtLen(d) + (V.unit !== 'm' ? '  (' + fmtNum(d * KU * V.toM) + ' m)' : ''); }
  function areaText(a) { a *= KU * KU; return fmtNum(a) + ' ' + V.unit + '²' + (V.unit !== 'm' ? '  (' + fmtNum(a * V.toM * V.toM) + ' m²)' : ''); }
  function setUnit(u, persist) {
    const c = UNIT_CHOICES.find(x => x[0] === u) || UNIT_CHOICES[0];
    V.unit = c[0]; V.toM = c[1];
    ['cadUnits', 'cadUnits2'].forEach(id => { const sel = document.getElementById(id); if (sel) sel.value = V.unit; });
    if (persist) {
      try { localStorage.setItem(prefKey('units'), V.unit); } catch (e) {}
      const note = document.getElementById('cadUnitNote');
      if (note) note.style.display = 'none';
    }
    updateResult(); requestDraw();
  }

  /* ---------- tools ---------- */
  function setTool(t) {
    V.toolId = t; V.single = t === 'dist1'; t = ALIAS[t] || t;
    V.tool = t; V.pts = []; V.closedArea = false; V.picked = null; V.snapMark = null; V.info = null; V.drag = null; V.moveSel = -1;
    if (V.pend) addText(true);
    document.querySelectorAll('#cadTools [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
    document.querySelectorAll('#cadSub [data-mtool]').forEach(b => b.classList.toggle('on', b.dataset.mtool === V.toolId));
    const hint = document.getElementById('cadHint');
    if (hint) hint.textContent = {
      pan: 'Drag to pan · pinch or scroll to zoom · double-tap to fit',
      dist: 'Tap points to measure — taps snap to ends, midpoints & centres. Keep tapping to chain.',
      area: 'Tap the corners of the area, then tap the first point (or Done) to close it.',
      pick: 'Tap inside a closed polyline, circle or hatch to read its area & perimeter.',
      angle: 'Tap three points: one side, the corner, then the other side.',
      coord: 'Tap a point to read its X, Y coordinates (snaps to ends, midpoints & centres).',
      info: 'Tap an object to see its type, layer, length or radius.'
    }[t] || '';
    updateResult(); requestDraw();
  }
  function handleTap(sx, sy) {
    if (!V.flat) return;
    const raw = toWorld(sx, sy);
    const sp = findSnap(raw.x, raw.y, SNAP_PX / V.s);
    const w = sp || raw;
    V.snapMark = sp;
    if (V.pend) return;
    const restarts = (V.single && V.pts.length >= 2) || (V.tool === 'angle' && V.pts.length >= 3) || V.closedArea;
    if (restarts) { V.pts = []; V.closedArea = false; }
    const clip = clipAt(w);
    const isMeasurement = ['dist', 'area', 'angle', 'dim', 'diml', 'dima'].includes(V.tool);
    if (isMeasurement && V.pts.length && clip !== clipAt(V.pts[0])) {
      V.snapMark = null;
      toastMsg('Keep all points in the same viewport or on the same sheet.');
      requestDraw();
      return;
    }
    if (!V.pts.length) KU = clipScale(clip);
    const mt = MARK_TOOLS[V.tool];
    if (mt) {
      V.pts.push({ x: w.x, y: w.y });
      if (V.pts.length === mt[1]) {
        addMark(mt[0], V.pts, isMeasurement ? { measureScale: KU } : undefined);
        V.pts = []; V.snapMark = null;
      }
    }
    else if (V.tool === 'm_pline') V.pts.push({ x: w.x, y: w.y });
    else if (V.tool === 'm_text') { V.pts = [{ x: w.x, y: w.y }]; V.pend = { t: 'text', pts: V.pts }; askText(); }
    else if (V.tool === 'm_leader') {
      if (V.pend) return;
      V.pts.push({ x: w.x, y: w.y });
      if (V.pts.length === 2) { V.pend = { t: 'leader', pts: V.pts }; askText(); }
    }
    else if (V.tool === 'm_num') {
      V.snapMark = null;
      const last = V.marks.reduce((n, m) => m.t === 'num' && (m.l | 0) === V.layout ? Math.max(n, Number(m.text) || 0) : n, 0);
      addMark('num', [w], { text: String(last + 1) });
    }
    else if (['dimr', 'dimd', 'dimarc'].includes(V.tool)) {
      V.snapMark = null;
      const curve = pickPrim(raw.x, raw.y, SNAP_PX / V.s, true);
      if (!curve) { toastMsg('Tap right on a circle or arc'); return; }
      const c = curve.center, scale = clipScale(curve.cl);
      const a = Math.atan2(raw.y - c.y, raw.x - c.x), dx = curve.r * Math.cos(a), dy = curve.r * Math.sin(a);
      const edge = { x: c.x + dx, y: c.y + dy };
      if (V.tool === 'dimr') addMark('dimr', [c, edge], { measureScale: scale });
      else if (V.tool === 'dimd') addMark('dimd', [{ x: c.x - dx, y: c.y - dy }, edge], { measureScale: scale });
      else addMark('dimarc', [raw], { arc: curve.arc, measureScale: scale });
    }
    else if (V.tool === 'layoff' || V.tool === 'layiso') {
      V.snapMark = null;
      const pr = pickPrim(raw.x, raw.y, SNAP_PX / V.s);
      if (!pr) toastMsg('No object there — tap right on a line');
      else {
        keepLayers();
        if (V.tool === 'layoff') V.layerOff.add(pr.ly); else V.layerOff = new Set(Object.keys(V.model.layers).filter(n => n !== pr.ly));
        relayer(); renderLayers();
        toastMsg(V.tool === 'layoff' ? 'Layer “' + pr.ly + '” turned off' : 'Only layer “' + pr.ly + '” is on');
      }
    }
    else if (V.tool === 'erase') {
      V.snapMark = null;
      const i = hitMark(raw.x, raw.y, SNAP_PX * 1.5 / V.s);
      if (i >= 0) commit(() => V.marks.splice(i, 1)); else toastMsg('No markup there');
    }
    else if (V.tool === 'move') {
      if (V.moveSel < 0) {
        V.snapMark = null;
        const i = hitMark(raw.x, raw.y, SNAP_PX * 1.5 / V.s);
        if (i >= 0) { V.moveSel = i; V.pts = [{ x: raw.x, y: raw.y }]; } else toastMsg('No markup there');
      } else {
        const dx = w.x - V.pts[0].x, dy = w.y - V.pts[0].y, i = V.moveSel;
        commit(() => V.marks[i].pts.forEach(p => { p.x += dx; p.y += dy; }));
        V.moveSel = -1; V.pts = []; V.snapMark = null;
      }
    }
    else if (V.tool === 'pick') { V.picked = pickShape(raw.x, raw.y); if (!V.picked) toastMsg('No closed shape there — try the Area tool to trace it'); }
    else if (V.tool === 'dist' || V.tool === 'angle') V.pts.push({ x: w.x, y: w.y });
    else if (V.tool === 'coord') { V.pts = [{ x: w.x, y: w.y }]; }
    else if (V.tool === 'info' || V.tool === 'arclen') {
      V.snapMark = null;
      V.info = pickPrim(raw.x, raw.y, SNAP_PX / V.s, V.tool === 'arclen');
      if (!V.info) toastMsg(V.tool === 'arclen' ? 'Tap right on a circle or arc' : 'No object there — tap right on a line');
    }
    else if (V.tool === 'area') {
      if (V.pts.length >= 3) {
        const f = toScreen(V.pts[0].x, V.pts[0].y);
        if (Math.hypot(f.x - sx, f.y - sy) <= SNAP_PX) { V.closedArea = true; V.snapMark = null; updateResult(); requestDraw(); return; }
      }
      V.pts.push({ x: w.x, y: w.y });
    }
    updateResult(); requestDraw();
  }
  function measure() {
    if (V.tool === 'pick' && V.picked) KU = clipScale(V.picked.cl);
    else if (V.info) KU = clipScale(V.info.cl);
    else if (V.pts.length) KU = clipScale(clipAt(V.pts[0]));
    if (V.tool === 'dist' && V.pts.length >= 2) {
      let tot = 0; for (let i = 1; i < V.pts.length; i++) tot += Math.hypot(V.pts[i].x - V.pts[i - 1].x, V.pts[i].y - V.pts[i - 1].y);
      const a = V.pts[V.pts.length - 2], b = V.pts[V.pts.length - 1], clip = clipAt(a);
      const start = modelPoint(a, clip), end = modelPoint(b, clip);
      return { kind: 'dist', value: tot, last: Math.hypot(b.x - a.x, b.y - a.y),
        dx: end.x - start.x, dy: end.y - start.y, segs: V.pts.length - 1 };
    }
    if (V.tool === 'area' && V.pts.length >= 3 && V.closedArea) {
      const f = []; V.pts.forEach(p => f.push(p.x, p.y));
      const r = flatAreaPerim(f, true); return { kind: 'area', value: r.area, perim: r.perim, label: 'Traced area' };
    }
    if (V.tool === 'angle' && V.pts.length === 3) {
      const [a, o, b] = V.pts;
      let d = Math.abs(Math.atan2(b.y - o.y, b.x - o.x) - Math.atan2(a.y - o.y, a.x - o.x)) * 180 / Math.PI;
      if (d > 180) d = 360 - d;
      return { kind: 'angle', value: d, title: 'Angle ' + fmtDeg(d), detail: 'Other side ' + fmtDeg(360 - d) + ' · tap again to measure another' };
    }
    if (V.tool === 'coord' && V.pts.length) {
      const clip = clipAt(V.pts[0]), p = modelPoint(V.pts[0], clip);
      return { kind: 'coord', x: p.x, y: p.y, title: 'X ' + fmtNum(p.x) + '   Y ' + fmtNum(p.y), detail: (clip ? 'Model units: ' : 'Drawing units: ') + V.unit + (V.unit !== 'm' ? ' · X ' + fmtNum(p.x * V.toM) + ' m, Y ' + fmtNum(p.y * V.toM) + ' m' : '') };
    }
    if (V.tool === 'info' && V.info) return describe(V.info);
    if (V.tool === 'arclen' && V.info) {
      const curve = V.info;
      return { kind: 'arc', value: curve.arc * KU, title: (curve.ty === 'C' ? 'Circumference ' : 'Arc length ') + lenText(curve.arc),
        detail: 'Radius ' + fmtLen(curve.r) + ' · ' + fmtDeg(curve.arc / curve.r * 180 / Math.PI) };
    }
    if (V.tool === 'pick' && V.picked) return { kind: 'area', value: V.picked.area, perim: V.picked.perim, label: V.picked.label };
    return null;
  }
  function updateResult() {
    const box = document.getElementById('cadResult'); if (!box) return;
    const r = measure(); V.lastResult = r;
    const main = document.getElementById('cadResMain'), sub = document.getElementById('cadResSub');
    const show = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };
    let m = '', s = '';
    if (r && r.kind === 'dist') {
      m = (r.segs > 1 ? 'Total ' : 'Distance ') + lenText(r.value);
      s = (r.segs > 1 ? 'Last segment ' + fmtLen(r.last) + ' · ' + r.segs + ' segments · ' : '') + 'ΔX ' + fmtLen(Math.abs(r.dx), 1) + ' · ΔY ' + fmtLen(Math.abs(r.dy), 1);
    } else if (r && r.kind === 'area') {
      m = 'Area ' + areaText(r.value);
      s = (r.label ? r.label + ' · ' : '') + 'Perimeter ' + lenText(r.perim);
    } else if (r) { m = r.title; s = r.detail;
    } else if (PROMPTS[V.tool]) { const q = PROMPTS[V.tool]; m = q[Math.min(V.pts.length, q.length - 1)];
    } else if (V.tool === 'angle') m = ['Tap a point on the first side', 'Tap the corner', 'Tap a point on the other side'][V.pts.length] || '';
    else if (V.tool === 'coord') m = 'Tap a point';
    else if (V.tool === 'info') m = 'Tap an object';
    else if (V.tool === 'dist') m = V.pts.length ? 'Tap the next point…' : 'Tap the first point';
    else if (V.tool === 'area') m = V.pts.length ? V.pts.length + ' point' + (V.pts.length > 1 ? 's' : '') + ' — tap the first point or Done to close' : 'Tap the first corner';
    else if (V.tool === 'pick') m = 'Tap inside a closed shape';
    if (main) main.textContent = m;
    if (sub) sub.textContent = s;
    box.style.display = V.tool === 'pan' ? 'none' : '';
    show('cadUndo', V.pts.length > 0 && V.tool !== 'coord' && !V.pend);
    show('cadDone', (V.tool === 'area' && V.pts.length >= 3 && !V.closedArea) || (V.tool === 'm_pline' && V.pts.length >= 2));
    show('cadCopy', !!r); show('cadAddEst', !!r && (r.kind === 'dist' || r.kind === 'area'));
    show('cadUseL', !!r && r.kind === 'dist'); show('cadUseW', !!r && r.kind === 'dist');
  }
  function toastMsg(s) { if (typeof global.toast === 'function') global.toast(s); }

  /* ---------- gestures ---------- */
  function bindGestures(c) {
    const pos = e => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    c.addEventListener('pointerdown', e => {
      c.setPointerCapture && c.setPointerCapture(e.pointerId);
      V.pointers.set(e.pointerId, pos(e));
      if (V.pointers.size === 1) {
        const aim = V.flat && V.tool !== 'pan' && V.tool !== 'm_free' && V.tool !== 'zoomwin';
        V.gesture = { type: aim ? 'aim' : 'tap', start: pos(e), last: pos(e), moved: false };
        if (aim) { V.aim = pos(e); const w = toWorld(V.aim.x, V.aim.y); V.snapMark = findSnap(w.x, w.y, SNAP_PX / V.s); requestDraw(); }
      }
      else if (V.pointers.size === 2) {
        V.drag = null; V.aim = null; V.snapMark = null;
        startPinch();
        requestDraw();
      }
      e.preventDefault();
    });
    function startPinch() {
      const [a, b] = V.pointers.values();
      V.gesture = { type: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), m: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
    }
    c.addEventListener('pointermove', e => {
      if (!V.pointers.has(e.pointerId)) return;
      const p = pos(e); V.pointers.set(e.pointerId, p);
      const g = V.gesture; if (!g) return;
      if (g.type === 'pinch' && V.pointers.size >= 2) {
        const [a, b] = [...V.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (g.d > 0 && d > 0) zoomAt(g.m.x, g.m.y, d / g.d);
        V.cx -= (m.x - g.m.x) / V.s; V.cy += (m.y - g.m.y) / V.s;
        g.d = d; g.m = m; requestDraw();
      } else if (g.type === 'aim') {
        g.last = p; V.aim = p; const w = toWorld(p.x, p.y); V.snapMark = findSnap(w.x, w.y, SNAP_PX / V.s); requestDraw();
      } else {
        if (g.type === 'tap' && Math.hypot(p.x - g.start.x, p.y - g.start.y) > TAP_SLOP) {
          if (V.flat && (V.tool === 'm_free' || V.tool === 'zoomwin')) { g.type = 'drag'; V.drag = { pts: [g.start] }; }
          else g.type = 'pan';
        }
        if (g.type === 'pan') { V.fitted = false; V.cx -= (p.x - g.last.x) / V.s; V.cy += (p.y - g.last.y) / V.s; requestDraw(); }
        if (g.type === 'drag' && V.drag) { V.drag.pts.push(p); requestDraw(); }
        g.last = p;
      }
    });
    const up = e => {
      if (!V.pointers.has(e.pointerId)) return;
      V.pointers.delete(e.pointerId);
      const g = V.gesture;
      if (g && g.type === 'tap' && e.type === 'pointerup') {
        const now = Date.now();
        if (V.tool === 'pan') { if (now - V.lastTap < 320) { fit(); V.lastTap = 0; } else V.lastTap = now; }
        else handleTap(g.start.x, g.start.y);
      }
      if (g && g.type === 'aim') {
        V.aim = null;
        if (e.type === 'pointerup') { const p = pos(e); handleTap(p.x, p.y); } else V.snapMark = null;
      }
      if (g && g.type === 'drag' && V.drag) {
        if (e.type === 'pointerup') { V.drag.pts.push(pos(e)); finishDrag(); } else V.drag = null;
      }
      if (V.pointers.size === 0) { V.gesture = null; requestDraw(); }
      else if (V.pointers.size >= 2) startPinch();
      else if (g && g.type === 'pinch') { const p = V.pointers.values().next().value; V.gesture = { type: 'pan', start: p, last: p }; }
    };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('lostpointercapture', up);
    c.addEventListener('wheel', e => { e.preventDefault(); V.lastWheel = Date.now(); const p = pos(e); zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015)); requestDraw(); }, { passive: false });
  }
  function zoomAt(sx, sy, factor) {
    V.fitted = false;
    const before = toWorld(sx, sy);
    V.s = Math.max(1e-9, Math.min(V.s * factor, 1e9));
    const after = toWorld(sx, sy);
    V.cx += before.x - after.x; V.cy += before.y - after.y;
  }

  /* ---------- public API (called from index.html) ---------- */
  function ensureCanvas() {
    if (V.canvas) return;
    const c = document.getElementById('cadCanvas'); if (!c) return;
    V.canvas = c; V.ctx = c.getContext('2d');
    bindGestures(c);
    buildChrome();
    if (global.ResizeObserver) new ResizeObserver(resize).observe(c); else global.addEventListener('resize', resize);
  }
  const load = { t0: 0, timer: 0, msg: '' };
  function paintLoading() {
    const t = document.getElementById('cadLoadingMsg'); if (!t) return;
    const s = Math.round((Date.now() - load.t0) / 1000);
    t.textContent = load.msg + (s >= 3 ? ' ' + s + ' s' : '') + (s >= 20 ? ' — large drawings can take a minute or two' : '');
  }
  function setLoading(on, msg) {
    const el = document.getElementById('cadLoading'); if (!el) return;
    el.style.display = on ? '' : 'none';
    const c = document.getElementById('cadLoadingCancel'); if (c) c.style.display = on ? '' : 'none';
    if (!on) { clearInterval(load.timer); load.timer = 0; return; }
    if (msg) load.msg = msg;
    if (!load.timer) { load.t0 = Date.now(); load.timer = setInterval(paintLoading, 1000); }
    paintLoading();
  }
  const STAGES = { engine: 'Starting the DWG engine…', read: 'Reading ', convert: 'Decoding objects in ', model: 'Building the drawing…' };
  async function open(buf, name, ext) {
    ext = String(ext || '').toLowerCase();
    if (ext !== 'dwg' && ext !== 'dxf') throw new Error('Choose a DWG or DXF drawing.');
    const fname = name || ('drawing.' + ext);
    cancelOpen();
    const request = openGeneration;
    const check = () => { if (request !== openGeneration) throw openCancelled(); };
    const onStage = stage => {
      if (request === openGeneration) setLoading(true,
        stage === 'read' || stage === 'convert' ? STAGES[stage] + fname + '…' : STAGES[stage]);
    };
    V.loading = true;
    setLoading(true, 'Reading ' + fname + '…');
    try {
      await new Promise(resolve => setTimeout(resolve, 30));
      check();
      let model;
      try { model = await parseInWorker(buf, onStage, ext); }
      catch (error) {
        check();
        if (error.message !== 'noworker') throw error;
        await new Promise(resolve => setTimeout(resolve, 30));
        check();
        model = ext === 'dxf' ? await parseDxf(buf) : await parseDwg(buf, onStage);
      }
      check();
      setLoading(true, 'Drawing ' + fname + '…');
      await new Promise(resolve => setTimeout(resolve, 30));
      check();
      const key = await drawingKey(fname, buf);
      check();
      return installDrawing(model, fname, ext, key);
    } catch (error) {
      check();
      if (error.name === 'AbortError' || /binary DXF|No visible geometry/.test(error.message)) throw error;
      if (/could not allocate|Cannot enlarge|out of memory|array buffer allocation|invalid array (buffer )?length|DataCloneError/i.test(error.message))
        throw new Error('This drawing needs more memory than the phone could give the app. Close other apps and try again.');
      console.warn('CAD open failed:', error.message);
      throw new Error('Could not read “' + fname + '”. It may be corrupt, password-protected or saved by an unsupported AutoCAD version — try saving it as DWG 2018 or DXF.');
    } finally {
      if (request === openGeneration) {
        V.loading = false;
        setLoading(false);
      }
    }
  }
  function installDrawing(model, fname, ext, key) {
    const layerOff = new Set(Object.keys(model.layers).filter(n => model.layers[n].hidden));
    let lay = model.active | 0, flat = null;
    if (lay && model.layouts[lay]) {                         // saved on a sheet: show the sheet
      model.ents = model.layouts[lay].ents; model.vps = model.layouts[lay].vps || [];
      flat = flatten(model, { off: layerOff });
      if (!flat.count && !flat.texts.length) flat = null;
    }
    if (!flat) { lay = 0; model.ents = model.layouts[0].ents; model.vps = []; flat = flatten(model, { off: layerOff }); }
    if (!flat.count && !flat.texts.length) throw new Error('No visible geometry found in “' + fname + '”.');
    V.flat = flat; V.fileName = fname; V.fileKey = key; V.ext = ext; V.model = model; V.layerOff = layerOff;
    V.finds = []; V.findQuery = ''; V.findIdx = -1; V.findMark = null;
    const search = document.getElementById('cadFindInput'); if (search) search.value = '';
    findCount('');
    V.marks = loadMarks(); V.undoS = []; V.redoS = []; V.layout = lay; KU = 1; V.aim = null; V.cat = null; V.drag = null; V.pend = null; V.layerPrev = null;
    ['cadLayers', 'cadFind', 'cadMore', 'cadText', 'cadSub'].forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });
    const ob = flat.fit || [flat.minX, flat.minY, flat.maxX, flat.maxY];
    V.ox = isFinite(ob[0]) ? (ob[0] + ob[2]) / 2 : 0; V.oy = isFinite(ob[1]) ? (ob[1] + ob[3]) / 2 : 0;
    buildPaths();
    // Units: drawing header → remembered choice → mm
    const saved = readPref('units');
    const hu = INSUNITS[model.insunits];
    V.unitFromFile = !!hu;
    setUnit(UNIT_CHOICES.some(u => u[0] === saved) ? saved : hu ? hu[0] : 'mm', false);
    ensureCanvas();
    V.W = 0; V.fitRect = null; V.pointers.clear(); V.gesture = null; V.lastTap = 0;
    setTool('pan'); renderSub(); resize();
    showInfoLine();
    const unitNote = document.getElementById('cadUnitNote');
    if (unitNote) unitNote.style.display = (!hu && !UNIT_CHOICES.some(u => u[0] === saved)) ? '' : 'none';
    return { count: flat.count, texts: flat.texts.length, unitFromFile: V.unitFromFile, unit: V.unit };
  }
  function showInfoLine() {
    const info = document.getElementById('cadInfo'), f = V.flat; if (!info || !f) return;
    const nl = Object.keys(V.model.layers).length;
    info.textContent = V.fileName + ' · ' + f.count.toLocaleString('en') + ' objects' + (nl ? ' · ' + (nl - V.layerOff.size) + '/' + nl + ' layers' : '') + (f.truncated ? ' (very large — partially shown)' : '');
  }

  /* ---------- layers ---------- */
  function relayer(refit) {
    V.flat = flatten(V.model, { off: V.layerOff });
    if (refit) {
      const f = V.flat, ob = f.fit || [f.minX, f.minY, f.maxX, f.maxY];
      V.ox = isFinite(ob[0]) ? (ob[0] + ob[2]) / 2 : 0; V.oy = isFinite(ob[1]) ? (ob[1] + ob[3]) / 2 : 0;
    }
    buildPaths();
    if (refit) fit();
    V.info = null; V.picked = null; V.snapMark = null;
    refreshFind();
    showInfoLine(); updateResult(); requestDraw();
  }
  function setLayer(name, on) { if (!V.model || !hasOwn(V.model.layers, name)) return; keepLayers(); if (on) V.layerOff.delete(name); else V.layerOff.add(name); relayer(); }
  function allLayers(on) {
    if (!V.model) return;
    keepLayers();
    V.layerOff = new Set(on ? [] : Object.keys(V.model.layers));
    relayer(); renderLayers();
  }
  function renderLayers() {
    const box = document.getElementById('cadLayerList'); if (!box || !V.model) return;
    box.textContent = '';
    const names = Object.keys(V.model.layers).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (!names.length) { box.textContent = 'This drawing has no layer table.'; return; }
    names.forEach(n => {
      const L = V.model.layers[n], row = document.createElement('label'), cb = document.createElement('input'), sw = document.createElement('span'), tx = document.createElement('span');
      row.className = 'cad-layer'; cb.type = 'checkbox'; cb.checked = !V.layerOff.has(n);
      cb.addEventListener('change', () => setLayer(n, cb.checked));
      sw.className = 'cad-sw'; sw.style.background = (L.aci === 7 || L.aci < 1 || L.aci > 255) ? '#ffffff' : rgbCss(ACI[L.aci]);
      tx.textContent = n;
      row.append(cb, sw, tx); box.appendChild(row);
    });
  }
  const PANELS = ['cadLayers', 'cadFind', 'cadMore'];
  function hidePanel(id) {
    const panel = document.getElementById(id);
    if (!panel || panel.style.display === 'none') return false;
    panel.style.display = 'none';
    if (id === 'cadFind') {
      document.getElementById('cadFindInput')?.blur();
      V.findMark = null;
      requestDraw();
    }
    return true;
  }
  function togglePanel(id) {
    const panel = document.getElementById(id);
    if (!panel || hidePanel(id)) return false;
    PANELS.forEach(other => { if (other !== id) hidePanel(other); });
    panel.style.display = '';
    return true;
  }
  function toggleLayers() { if (V.model && togglePanel('cadLayers')) renderLayers(); }

  /* ---------- find text ---------- */
  function toggleFind() {
    if (!V.flat || !togglePanel('cadFind')) return;
    document.getElementById('cadFindInput')?.focus();
    if (V.findIdx >= 0) selectFind(V.findIdx, false);
  }
  function refreshFind() {
    const q = V.findQuery;
    const previous = V.finds[V.findIdx];
    V.finds = q && V.flat ? V.flat.texts.filter(t => t.lines.join(' ').toLowerCase().includes(q)) : [];
    const samePosition = previous ? V.finds.findIndex(t => t.x === previous.x && t.y === previous.y && t.cl === previous.cl) : -1;
    V.findIdx = -1; V.findMark = null;
    if (V.finds.length) selectFind(Math.max(0, samePosition), false);
    else findCount(q ? 'No match' : '');
  }
  function find(q) {
    V.findQuery = String(q || '').trim().toLowerCase();
    V.finds = []; V.findIdx = -1;
    refreshFind();
    if (V.finds.length) selectFind(0, true); else requestDraw();
    return V.finds.length;
  }
  function findStep(direction) {
    const n = V.finds.length; if (!n) return;
    const from = V.findIdx < 0 ? (direction < 0 ? 0 : -1) : V.findIdx;
    selectFind((from + direction + n) % n, true);
  }
  function selectFind(index, center) {
    V.findIdx = index;
    const t = V.finds[index];
    if (center) {
      if (t.h > 0 && (t.h * V.s < 14 || t.h * V.s > 60)) V.s = 18 / t.h;
      V.fitted = false;
      V.cx = t.x - V.ox;
      V.cy = t.y - V.oy;
    }
    if (center || document.getElementById('cadFind')?.style.display !== 'none') V.findMark = { x: t.x, y: t.y };
    findCount((index + 1) + ' / ' + V.finds.length); requestDraw();
  }
  function findCount(s) { const el = document.getElementById('cadFindCount'); if (el) el.textContent = s; }

  /* ---------- full screen ---------- */
  function fullscreen(on) {
    const w = document.getElementById('dwCadWrap'); if (!w) return false;
    const cls = w.classList.contains('cad-solo') ? 'cad-bare' : 'cad-full';
    if (on === undefined) on = !w.classList.contains(cls);
    w.classList.toggle(cls, !!on);
    if (cls === 'cad-full') document.documentElement.classList.toggle('cad-noscroll', !!on);
    return !!on;
  }
  const isFull = () => { const w = document.getElementById('dwCadWrap'); return !!(w && (w.classList.contains('cad-full') || w.classList.contains('cad-bare'))); };

  function back() {
    if (V.loading) { cancelOpen(); return true; }
    if (isFull()) { fullscreen(false); return true; }
    if (V.pend) { addText(true); return true; }
    if (PANELS.some(hidePanel)) return true;
    if (V.tool !== 'pan') { setTool('pan'); return true; }
    if (V.cat) { openCat(V.cat); return true; }
    return false;
  }

  function afterShown() { ensureCanvas(); resize(); }
  function snapshotJpeg() { try { draw(true); return V.canvas ? V.canvas.toDataURL('image/jpeg', 0.85).split(',')[1] : null; } catch (e) { return null; } }
  function copyResult() {
    const r = V.lastResult; if (!r) return;
    const s = r.kind === 'dist' ? lenText(r.value) : r.kind === 'area' ? areaText(r.value) + ', perimeter ' + lenText(r.perim) : r.title + (r.detail && r.kind !== 'angle' ? ' — ' + r.detail : '');
    const done = () => toastMsg('Copied: ' + s);
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(s).then(done, () => fallback());
    else fallback();
    function fallback() {
      const input = document.createElement('textarea');
      input.value = s; input.style.cssText = 'position:fixed;top:0;left:-9999px';
      document.body.appendChild(input); input.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch (e) {}
      input.remove();
      if (copied) done(); else toastMsg('Could not copy the measurement.');
    }
  }
  function useAs(which) {
    const r = V.lastResult; if (!r || r.kind !== 'dist') return;
    const el = document.getElementById(which === 'W' ? 'dwW' : 'dwL'); if (!el) return;
    el.value = +(r.value * KU * V.toM).toFixed(4);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    toastMsg((which === 'W' ? 'Width' : 'Length') + ' set to ' + el.value + ' m');
  }
  function addToEstimate() {
    const r = V.lastResult; if (!r || typeof global.addLineItem !== 'function') return;
    const src = V.fileName ? ' (' + V.fileName + ')' : '';
    if (r.kind !== 'dist' && r.kind !== 'area') return;
    if (r.kind === 'dist') global.addLineItem('Measured length' + src, +(r.value * KU * V.toM).toFixed(3), 'm', 'From CAD drawing: ' + lenText(r.value));
    else global.addLineItem((r.label || 'Measured area') + src, +(r.value * KU * KU * V.toM * V.toM).toFixed(3), 'm²', 'From CAD drawing — perimeter ' + lenText(r.perim));
  }
  function undo() { if (V.tool === 'area' && V.closedArea) V.closedArea = false; else V.pts.pop(); V.snapMark = null; V.moveSel = -1; updateResult(); requestDraw(); }
  function clear() { if (V.pend) addText(true); V.pts = []; V.closedArea = false; V.picked = null; V.snapMark = null; V.info = null; V.moveSel = -1; updateResult(); requestDraw(); }
  function done() {
    if (V.tool === 'm_pline' && V.pts.length >= 2) { addMark('line', V.pts); V.pts = []; V.snapMark = null; updateResult(); return; } if (V.tool === 'area' && V.pts.length >= 3) { V.closedArea = true; updateResult(); requestDraw(); } }
  function toggleBg() { V.dark = !V.dark; requestDraw(); }
  function zoom(f) { zoomAt(V.W / 2, V.H / 2, f); requestDraw(); }

  if (IN_WORKER) {
    global.onmessage = async ev => {
      const d = ev.data || {};
      try {
        if (d.kind === 'dxf') { global.postMessage({ model: await parseDxf(d.buf) }); return; }
        eng.wasmModule = d.mod;
        global.postMessage({ model: await parseDwg(d.buf, s => global.postMessage({ stage: s })) });
      } catch (e) { global.postMessage({ error: String((e && e.message) || e) }); }
    };
    return;
  }
  global.CAD = {
    open, cancelOpen, afterShown, back, exitTool: () => { setTool('pan'); updateResult(); requestDraw(); }, fit, zoom, setTool, setUnit, undo, clear, done, toggleBg, copyResult, useAs, addToEstimate, snapshotJpeg,
    topUndo, topRedo, clearMarks, layPrev, cyclePrec, addText, setColor, setMono, setLayout, saveImage, openCat,
    toggleLayers, setLayer, allLayers, toggleFind, find, findStep, fullscreen, isFull,
    unitChoices: UNIT_CHOICES, state: V, tap: handleTap, toScreen,
    _t: { ACI, INSUNITS, bulgeArc, polyPoints, polyAreaPerim, flatAreaPerim, pointInPoly, bspline, cleanText, normEnt, normaliseDxf, normaliseLibreDwg, flatten, hatchSegments, mul, trs }
  };
})(window);
