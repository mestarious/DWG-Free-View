/* PDF Tools — Documents home (Home / Recent / Favorite / Tools) and the tool flows. */
(function (g) {
  'use strict';
  const P = g.PDFT, FS = P.FS, O = P.ops, { $, $$, esc, ic } = P;
  let scanGeneration = 0;
  const S = P.state = { tab: 'home', q: '', sel: null, folder: null, built: false, loading: false };

  const TOOLS = [
    ['Convert', [['img2pdf', 'Image to PDF', 'image', '#3b82f6'], ['scan', 'Scan to PDF', 'scan', '#22c55e'], ['word2pdf', 'Word to PDF', 'toPdf', '#38bdf8'], ['pdf2word', 'PDF to Word', 'toWord', '#f43f5e'],
      ['text2pdf', 'Text to PDF', 'text', '#f59e0b'], ['pdf2img', 'PDF to image', 'toImage', '#fb7185'], ['pdf2long', 'PDF to long image', 'longImage', '#8b5cf6']]],
    ['Edit', [['edittext', 'Edit text', 'edit', '#38bdf8'], ['addtext', 'Add text', 'textPlus', '#3b82f6'], ['annotate', 'Annotate', 'highlight', '#f97316'], ['sign', 'Sign', 'sign', '#8b5cf6'], ['numberpages', 'Page numbers', 'page', '#6366f1']]],
    ['Manage', [['import', 'Import files', 'import', '#3b82f6'], ['newfolder', 'Create folder', 'folderPlus', '#8b5cf6'], ['bin', 'Recycle bin', 'trash', '#22c55e'], ['print', 'Print', 'print', '#f97316']]],
    ['Other', [['merge', 'Merge PDF', 'merge', '#f59e0b'], ['split', 'Split PDF', 'split', '#22c55e'], ['managepages', 'Manage pages', 'manage', '#8b5cf6'], ['compress', 'Compress', 'compress', '#f59e0b'],
      ['lock', 'Lock PDF', 'lock', '#f43f5e'], ['unlock', 'Unlock PDF', 'unlock', '#6366f1']]]
  ];
  P.TOOLS = TOOLS;
  const toolBtn = t => '<button class="pt-tool" data-tool="' + t[0] + '" style="--tc:' + t[3] + '"><i>' + ic(t[2]) + '</i><span>' + esc(t[1]) + '</span></button>';

  function build() {
    if (S.built) return;
    S.built = true;
    const root = P.el('<div id="pdfTool" class="pt-root" hidden></div>');
    root.innerHTML =
      '<div class="pt-screen" id="ptHome">' +
        '<header class="pt-top" id="ptTop"><button class="pt-ib" data-act="close" aria-label="Back">' + ic('back') + '</button><h1 id="ptTitle">PDF Tools</h1>' +
          '<button class="pt-ib" data-act="search" aria-label="Search">' + ic('search') + '</button></header>' +
        '<header class="pt-top pt-seltop" id="ptSelTop" hidden><button class="pt-ib" data-act="sel-x">' + ic('close') + '</button><h1 id="ptSelTitle">0 selected</h1>' +
          '<button class="pt-ib" data-act="sel-all" aria-label="Select all">' + ic('select') + '</button><button class="pt-ib" data-act="sel-share" aria-label="Share">' + ic('share') + '</button>' +
          '<button class="pt-ib" data-act="sel-folder" aria-label="Add to folder">' + ic('folderPlus') + '</button><button class="pt-ib" data-act="sel-del" aria-label="Delete">' + ic('trash') + '</button></header>' +
        '<div class="pt-searchbar" id="ptSearchBar" hidden><input id="ptSearch" type="search" placeholder="Search documents" autocomplete="off"><button class="pt-ib" data-act="search-x">' + ic('close') + '</button></div>' +
        '<div class="pt-body" id="ptBody">' +
          '<div id="ptListTab"><div class="pt-hero"><h2 id="ptHeroT">Documents</h2><p id="ptHeroS"></p></div>' +
            '<div class="pt-bar"><button class="pt-filter" data-act="filter"><span id="ptFilterL">All</span>' + ic('chevd') + '</button>' +
              '<button class="pt-ib" data-act="newfolder" aria-label="New folder">' + ic('folderPlus') + '</button><button class="pt-ib" data-act="sort" aria-label="Sort">' + ic('sort') + '</button>' +
              '<button class="pt-ib" data-act="select" aria-label="Select">' + ic('select') + '</button></div>' +
            '<div id="ptBanner"></div><div id="ptCrumb"></div><div id="ptList"></div></div>' +
          '<div id="ptToolsTab" hidden>' + TOOLS.map(s => '<div class="pt-sec">' + s[0] + '</div><div class="pt-grid">' + s[1].map(toolBtn).join('') + '</div>').join('') + '</div>' +
        '</div>' +
        '<button class="pt-fab" data-act="fab" aria-label="Add">' + ic('plus') + '</button>' +
        '<nav class="pt-nav">' + [['home', 'Home', 'home'], ['recent', 'Recent', 'recent'], ['fav', 'Favorite', 'star'], ['tools', 'Tools', 'tools']]
          .map(t => '<button data-tab="' + t[0] + '">' + ic(t[2]) + '<span>' + t[1] + '</span></button>').join('') + '</nav>' +
      '</div>' +
      '<div id="ptToast"></div><div id="ptBusy"><div class="pt-spin"></div><div class="pt-busy-msg"></div><div class="pt-busy-bar"><i></i></div></div>';
    document.body.appendChild(root);

    root.addEventListener('click', onClick);
    $('#ptSearch').addEventListener('input', e => { S.q = e.target.value.trim().toLowerCase(); renderList(); });
    // long-press a file to start selecting
    let lp = 0, lpMoved = false;
    const list = $('#ptList');
    list.addEventListener('pointerdown', e => {
      const it = e.target.closest('.pt-item[data-id]'); if (!it || S.sel) return;
      lpMoved = false; clearTimeout(lp);
      lp = setTimeout(() => { if (!lpMoved) { S.lpFired = true; startSelect(it.dataset.id); } }, 480);
    });
    ['pointermove', 'pointerup', 'pointercancel', 'scroll'].forEach(ev => list.addEventListener(ev, e => { if (ev !== 'pointermove' || Math.abs(e.movementX) + Math.abs(e.movementY) > 6) { lpMoved = true; clearTimeout(lp); } }, { passive: true }));
  }

  /* ---------- open / close / back ---------- */
  P.isOpen = () => { const r = P.root(); return !!r && !r.hidden; };
  P.open = async tab => {
    build();
    P.root().hidden = false; document.documentElement.style.overflow = 'hidden';
    g.syncWorkspace?.();
    setTab(tab || S.tab || 'home');
    await P.refresh();
  };
  P.close = () => {
    scanGeneration++;
    if (P.manage) P.manage.close();
    if (P.viewer) P.viewer.close(true);
    const r = P.root();
    if (r) r.hidden = true;
    document.documentElement.style.overflow = '';
    while (P.stack.length) P.stack.pop()();
    g.syncWorkspace?.();
  };
  P.back = () => { const f = P.stack.pop(); if (f) f(); else P.close(); };

  async function askPerm() {
    const ok = await P.dialog({
      title: 'Show all your documents?', cancelValue: false,
      html: '<p>To list every PDF and Word file on this phone automatically, allow <b>access to all files</b> on the next screen.</p><p class="pt-note">Files are only read on this phone — nothing is uploaded. Without it you can still add files yourself with Import.</p>',
      buttons: [{ label: 'Not now', value: false }, { label: 'Allow', value: true, primary: true }]
    });
    if (!ok) return;
    await FS.requestPerm();
    await P.refresh();
  }
  P.askPerm = askPerm;

  P.refresh = async () => {
    S.loading = true; renderList();
    try { await FS.list(); } catch (e) {}
    S.loading = false; renderList();
  };

  function setTab(tab) {
    S.tab = tab; S.folder = null; endSelect(true);
    $$('.pt-nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    $('#ptToolsTab').hidden = tab !== 'tools'; $('#ptListTab').hidden = tab === 'tools';
    $('#ptTitle').textContent = tab === 'tools' ? 'Tools' : 'PDF Tools';
    $('.pt-fab').hidden = tab === 'tools';
    $('#ptBody').scrollTop = 0;
    renderList();
  }

  /* ---------- list ---------- */
  const docs = () => FS.cache.filter(f => f.kind === 'pdf' || f.kind === 'word');
  const SORTS = { date: ['Newest first', (a, b) => b.mtime - a.mtime], dateAsc: ['Oldest first', (a, b) => a.mtime - b.mtime], name: ['Name A–Z', (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })],
    nameDesc: ['Name Z–A', (a, b) => b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' })], size: ['Largest first', (a, b) => b.size - a.size], sizeAsc: ['Smallest first', (a, b) => a.size - b.size] };
  function visible() {
    const m = P.meta(); let files = docs();
    if (S.tab === 'recent') { const by = new Map(files.map(f => [f.id, f])); files = m.recent.map(r => by.get(r.id)).filter(Boolean); }
    else if (S.tab === 'fav') files = files.filter(f => m.fav[f.id]);
    else if (S.folder) { const fo = m.folders.find(x => x.id === S.folder); const set = new Set(fo ? fo.items : []); files = files.filter(f => set.has(f.id)); }
    if (m.filter !== 'all') files = files.filter(f => f.kind === m.filter);
    if (S.q) files = files.filter(f => f.name.toLowerCase().includes(S.q));
    if (S.tab !== 'recent') files = files.slice().sort((SORTS[m.sort] || SORTS.date)[1]);
    return files;
  }
  const itemHtml = f => {
    const m = P.meta(), sel = S.sel && S.sel.has(f.id);
    return '<div class="pt-item' + (sel ? ' sel' : '') + '" data-id="' + esc(f.id) + '"><div class="pt-thumb"><div class="pt-badge ' + f.kind + '">' + (f.kind === 'pdf' ? 'PDF' : 'DOC') + '</div></div>' +
      '<div class="pt-meta"><div class="pt-name">' + esc(f.name) + '</div><div class="pt-sub">' + (m.fav[f.id] ? ic('star') : '') + '<span>' + P.fmtDate(f.mtime) + '</span><span>·</span><span>' + P.fmtSize(f.size) + '</span></div></div>' +
      (S.sel ? '<div class="pt-check">' + ic('check') + '</div>' : '<button class="pt-ib" data-act="item-menu" aria-label="More">' + ic('more') + '</button>') + '</div>';
  };
  function renderList() {
    if (!S.built || S.tab === 'tools') return;
    const m = P.meta(), all = docs(), files = visible();
    $('#ptFilterL').textContent = m.filter === 'pdf' ? 'PDF' : m.filter === 'word' ? 'Word' : 'All';
    $('#ptHeroT').textContent = S.tab === 'recent' ? 'Recent' : S.tab === 'fav' ? 'Favorites' : 'Documents';
    $('#ptHeroS').textContent = S.loading && !all.length ? 'Looking for documents…' : all.length + ' file' + (all.length === 1 ? '' : 's') + (FS.native && FS.perm() === 'all' ? ' on this phone' : '');
    $('#ptBanner').innerHTML = (FS.native && FS.perm() !== 'all' && S.tab === 'home' && !S.folder)
      ? '<div class="pt-banner"><span>Allow file access to list every PDF and Word file on this phone automatically.</span><button class="pt-btn" data-act="perm">Allow</button></div>' : '';
    const fo = S.folder && m.folders.find(x => x.id === S.folder);
    $('#ptCrumb').innerHTML = fo ? '<div class="pt-crumb"><button class="pt-ib" data-act="folder-up">' + ic('back') + '</button><span>' + esc(fo.name) + '</span></div>' : '';
    let html = '';
    if (S.tab === 'home' && !S.folder && !S.q && m.filter === 'all' && !S.sel) {
      html += m.folders.map(d => '<div class="pt-item" data-folder="' + esc(d.id) + '"><div class="pt-thumb"><div class="pt-badge dir">' + ic('folder') + '</div></div><div class="pt-meta"><div class="pt-name">' + esc(d.name) + '</div><div class="pt-sub"><span>' +
        d.items.filter(id => FS.byId(id)).length + ' files</span></div></div><button class="pt-ib" data-act="folder-menu" aria-label="More">' + ic('more') + '</button></div>').join('');
    }
    html += files.map(itemHtml).join('');
    if (!html) {
      const msg = S.loading ? 'Looking for documents…' : S.q ? 'No documents match "' + esc(S.q) + '".' : S.tab === 'recent' ? 'Files you open will show here.' : S.tab === 'fav' ? 'Tap ⋮ on a file and choose Favorite to keep it here.'
        : S.folder ? 'This folder is empty. Tap ⋮ on a file and choose "Add to folder".' : 'No PDF or Word files yet.';
      html = '<div class="pt-empty">' + ic(S.tab === 'fav' ? 'star' : S.tab === 'recent' ? 'recent' : 'pdfFile') + '<div>' + msg + '</div>' + (S.tab === 'home' && !S.q && !S.loading && !S.folder ? '<button class="pt-btn" data-act="import">Import files</button>' : '') + '</div>';
    }
    $('#ptList').innerHTML = html;
    if (S.sel) $('#ptSelTitle').textContent = S.sel.size + ' selected';
  }
  P.renderList = renderList;

  /* ---------- selection ---------- */
  function startSelect(id) {
    if (S.sel) return;
    S.sel = new Set(id ? [id] : []);
    $('#ptSelTop').hidden = false;
    S.selBack = P.pushBack(() => endSelect());
    renderList();
  }
  function endSelect(silent) {
    if (!S.sel) return;
    S.sel = null; $('#ptSelTop').hidden = true; P.dropBack(S.selBack);
    if (!silent) renderList();
  }
  const selected = () => docs().filter(f => S.sel && S.sel.has(f.id));

  /* ---------- clicks ---------- */
  async function onClick(e) {
    if (!e.target.closest('#ptHome')) return;
    const tabB = e.target.closest('.pt-nav button'); if (tabB) { setTab(tabB.dataset.tab); return; }
    const toolB = e.target.closest('[data-tool]'); if (toolB) { P.tool(toolB.dataset.tool); return; }
    const actB = e.target.closest('[data-act]'), item = e.target.closest('.pt-item');
    const act = actB && actB.dataset.act;
    if (S.lpFired) { S.lpFired = false; return; }
    if (act === 'item-menu') { fileMenu(FS.byId(item.dataset.id)); return; }
    if (act === 'folder-menu') { folderMenu(item.dataset.folder); return; }
    if (act) { ACTS[act] && ACTS[act](); return; }
    if (!item) return;
    if (item.dataset.folder) { S.folder = item.dataset.folder; S.folderBack = P.pushBack(() => { S.folder = null; renderList(); }); renderList(); $('#ptBody').scrollTop = 0; return; }
    const f = FS.byId(item.dataset.id); if (!f) return;
    if (S.sel) { if (S.sel.has(f.id)) S.sel.delete(f.id); else S.sel.add(f.id); renderList(); return; }
    P.openFile(f);
  }
  const ACTS = {
    close: () => P.close(),
    perm: () => askPerm(),
    import: () => P.tool('import'),
    newfolder: () => P.tool('newfolder'),
    select: () => startSelect(),
    'folder-up': () => { P.dropBack(S.folderBack); S.folder = null; renderList(); },
    search: () => { const bar = $('#ptSearchBar'); if (!bar.hidden) return ACTS['search-x'](); bar.hidden = false; if (S.tab === 'tools') setTab('home'); S.searchBack = P.pushBack(ACTS['search-x']); setTimeout(() => $('#ptSearch').focus(), 50); },
    'search-x': () => { $('#ptSearchBar').hidden = true; $('#ptSearch').value = ''; S.q = ''; P.dropBack(S.searchBack); renderList(); },
    filter: async () => { const m = P.meta(); const v = await P.menu('Show', [['all', 'All documents', 'home'], ['pdf', 'PDF only', 'pdfFile'], ['word', 'Word only', 'wordFile']].map(x => ({ value: x[0], label: x[1], icon: x[2], on: m.filter === x[0] }))); if (v) { m.filter = v; P.saveMeta(); renderList(); } },
    sort: async () => { const m = P.meta(); const v = await P.menu('Sort by', Object.keys(SORTS).map(k => ({ value: k, label: SORTS[k][0], icon: 'sort', on: m.sort === k }))); if (v) { m.sort = v; P.saveMeta(); renderList(); } },
    fab: async () => {
      const v = await P.menu('Add', [{ value: 'import', label: 'Import files', sub: 'PDF or Word from this phone', icon: 'import' }, { value: 'scan', label: 'Scan to PDF', sub: 'Use the camera', icon: 'scan' },
        { value: 'img2pdf', label: 'Image to PDF', icon: 'image' }, { value: 'text2pdf', label: 'Text to PDF', icon: 'text' }, { value: 'newfolder', label: 'Create folder', icon: 'folderPlus' }]);
      if (v) P.tool(v);
    },
    'sel-x': () => endSelect(),
    'sel-all': () => { const v = visible(); if (S.sel.size === v.length) S.sel.clear(); else v.forEach(f => S.sel.add(f.id)); renderList(); },
    'sel-share': () => { const fs = selected(); if (!fs.length) return P.toast('Select at least one file.'); FS.share(fs); endSelect(); },
    'sel-folder': async () => { const fs = selected(); if (!fs.length) return P.toast('Select at least one file.'); if (await addToFolder(fs)) endSelect(); },
    'sel-del': async () => { const fs = selected(); if (!fs.length) return P.toast('Select at least one file.'); if (await P.deleteFiles(fs)) endSelect(); }
  };

  /* ---------- per-file actions ---------- */
  P.deleteFiles = async files => {
    if (!await P.confirm((files.length === 1 ? 'Move "' + files[0].name + '" to the recycle bin?' : 'Move ' + files.length + ' files to the recycle bin?') + ' Files in the bin are deleted for good after ' + P.BIN_DAYS + ' days, or if you uninstall this app.', 'Delete', true)) return false;
    let fail = 0;
    for (const f of files) { try { await FS.trash(f); } catch (e) { fail++; } }
    renderList();
    P.toast(fail ? fail + ' file' + (fail === 1 ? '' : 's') + ' could not be deleted.' : 'Moved to the recycle bin.');
    return true;
  };
  P.renameFile = async f => {
    const ext = P.extOf(f.name), v = await P.promptText('Rename', P.baseName(f.name), { ok: 'Rename' });
    if (v == null || P.safeName(v) === P.baseName(f.name)) return f;
    try { const out = await FS.rename(f, P.safeName(v) + (ext ? '.' + ext : '')); renderList(); return out; } catch (e) { await P.alert(e.message); return f; }
  };
  P.toggleFav = f => { const m = P.meta(); if (m.fav[f.id]) delete m.fav[f.id]; else m.fav[f.id] = 1; P.saveMeta(); renderList(); P.toast(m.fav[f.id] ? 'Added to favorites.' : 'Removed from favorites.'); };
  P.details = f => P.dialog({ title: 'Details', html: '<p><b>Name</b><br>' + esc(f.name) + '</p><p><b>Size</b><br>' + P.fmtSize(f.size) + ' (' + f.size.toLocaleString() + ' bytes)</p><p><b>Modified</b><br>' + esc(new Date(f.mtime).toLocaleString()) + '</p>' +
      (FS.native ? '<p><b>Location</b><br><span style="word-break:break-all">' + esc(f.path) + '</span></p>' : ''), buttons: [{ label: 'OK', value: 1, primary: true }] });
  async function addToFolder(files) {
    const m = P.meta();
    const v = await P.menu('Add to folder', m.folders.map(d => ({ value: d.id, label: d.name, icon: 'folder' })).concat([{ value: '+', label: 'New folder…', icon: 'folderPlus' }]));
    if (!v) return false;
    let fo = m.folders.find(d => d.id === v);
    if (v === '+') { fo = await newFolder(); if (!fo) return false; }
    files.forEach(f => { if (!fo.items.includes(f.id)) fo.items.push(f.id); });
    P.saveMeta(); renderList(); P.toast('Added to "' + fo.name + '".');
    return true;
  }
  async function newFolder() {
    const name = await P.promptText('New folder', '', { placeholder: 'Folder name', ok: 'Create' });
    if (name == null) return null;
    const m = P.meta(), fo = { id: 'd' + Date.now().toString(36), name: name.trim().slice(0, 60), items: [] };
    m.folders.push(fo); P.saveMeta(); renderList();
    return fo;
  }
  async function fileMenu(f) {
    if (!f) return;
    const m = P.meta(), inFolder = S.folder && m.folders.find(x => x.id === S.folder);
    const v = await P.menu(f.name, [{ value: 'open', label: 'Open', icon: 'open' }, { value: 'rename', label: 'Rename', icon: 'rename' },
      { value: 'fav', label: m.fav[f.id] ? 'Remove from favorites' : 'Favorite', icon: 'star' },
      inFolder ? { value: 'unfolder', label: 'Remove from this folder', icon: 'folder' } : { value: 'folder', label: 'Add to folder', icon: 'folderPlus' },
      { value: 'share', label: 'Share', icon: 'share' }].concat(f.kind === 'pdf' ? [{ value: 'print', label: 'Print', icon: 'print' }] : [{ value: 'topdf', label: 'Convert to PDF', icon: 'toPdf' }],
      [{ value: 'details', label: 'Details', icon: 'info' }, { value: 'delete', label: 'Delete', icon: 'trash', danger: true }]));
    if (v === 'open') P.openFile(f);
    else if (v === 'rename') P.renameFile(f);
    else if (v === 'fav') P.toggleFav(f);
    else if (v === 'folder') addToFolder([f]);
    else if (v === 'unfolder') { inFolder.items = inFolder.items.filter(x => x !== f.id); P.saveMeta(); renderList(); }
    else if (v === 'share') FS.share([f]);
    else if (v === 'print') FS.print(f);
    else if (v === 'topdf') P.tool('word2pdf', f);
    else if (v === 'details') P.details(f);
    else if (v === 'delete') P.deleteFiles([f]);
  }
  async function folderMenu(id) {
    const m = P.meta(), fo = m.folders.find(x => x.id === id); if (!fo) return;
    const v = await P.menu(fo.name, [{ value: 'rename', label: 'Rename folder', icon: 'rename' }, { value: 'delete', label: 'Delete folder', sub: 'The files inside are kept', icon: 'trash', danger: true }]);
    if (v === 'rename') { const n = await P.promptText('Rename folder', fo.name, { ok: 'Rename' }); if (n != null) { fo.name = n.trim().slice(0, 60); P.saveMeta(); renderList(); } }
    else if (v === 'delete') { m.folders = m.folders.filter(x => x !== fo); P.saveMeta(); renderList(); }
  }

  P.touchRecent = f => { if (f.transient) return; const m = P.meta(); m.recent = [{ id: f.id, ts: Date.now() }].concat(m.recent.filter(r => r.id !== f.id)).slice(0, 60); P.saveMeta(); };
  P.openFile = async (f, opts) => {
    if (f.kind === 'word' && P.extOf(f.name) === 'doc') {
      const v = await P.dialog({ text: 'Old-style .doc files cannot be shown here. Open it with another app, or save it as .docx first.', cancelValue: false, buttons: [{ label: 'Cancel', value: false }, { label: 'Open with…', value: true, primary: true }] });
      if (v) FS.openWith(f);
      return;
    }
    P.touchRecent(f);
    await P.viewer.open(f, opts);
  };

  /* ---------- choosing source files ---------- */
  const ACCEPT = { pdf: '.pdf,application/pdf', word: '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document', docs: '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document', image: 'image/*' };
  /** Let the user choose one or several documents of a kind. Resolves an array (or null). */
  P.chooseFile = (kind, o) => new Promise(res => {
    o = o || {};
    const files = docs().filter(f => f.kind === kind && (kind !== 'word' || P.extOf(f.name) === 'docx')).sort((a, b) => b.mtime - a.mtime);
    const picked = [];
    const row = f => '<div class="pt-item" data-id="' + esc(f.id) + '"><div class="pt-thumb"><div class="pt-badge ' + kind + '">' + (kind === 'pdf' ? 'PDF' : 'DOC') + '</div></div><div class="pt-meta"><div class="pt-name">' + esc(f.name) + '</div><div class="pt-sub"><span>' + P.fmtDate(f.mtime) + ' · ' + P.fmtSize(f.size) + '</span></div></div>' + (o.multiple ? '<div class="pt-check">' + ic('check') + '</div>' : '') + '</div>';
    P.dialog({
      title: o.title || (kind === 'pdf' ? 'Choose a PDF' : 'Choose a Word file'), cancelValue: null,
      html: (o.note ? '<p class="pt-note">' + esc(o.note) + '</p>' : '') + '<div class="pt-pick">' + (files.length ? files.map(row).join('') : '<div class="pt-empty" style="padding:24px 10px">No ' + (kind === 'pdf' ? 'PDF' : 'Word (.docx)') + ' files in the list yet. Use "Browse phone".</div>') + '</div>',
      buttons: [{ label: 'Cancel', value: null }, { label: 'Browse phone', collect: () => 'browse' }].concat(o.multiple ? [{ label: 'Next', primary: true, collect: () => picked.length >= (o.min || 1) ? picked.slice() : (P.toast('Choose at least ' + (o.min || 1) + ' files.'), undefined) }] : []),
      onOpen: (w, close) => w.querySelector('.pt-pick').addEventListener('click', e => {
        const it = e.target.closest('.pt-item'); if (!it) return;
        const f = files.find(x => x.id === it.dataset.id);
        if (!o.multiple) return close([f]);
        const i = picked.indexOf(f); if (i >= 0) picked.splice(i, 1); else picked.push(f);
        it.classList.toggle('sel', i < 0);
      })
    }).then(async v => {
      if (v !== 'browse') return res(v);
      const got = (await P.pickFiles(ACCEPT[kind], !!o.multiple)).filter(x => P.kindOf(x.name) === kind || (kind === 'pdf' && /pdf/.test(x.type)));
      if (!got.length) return res(null);
      const tr = got.map(x => ({ id: 'tmp:' + x.name, name: x.name, bytes: x.bytes, size: x.bytes.length, mtime: Date.now(), kind, transient: true }));
      res(o.multiple ? picked.concat(tr) : tr);
    });
  });
  /** Read a PDF and, if it is locked, get its password from the user. → { bytes, pw } or null */
  P.source = async file => {
    const bytes = await FS.read(file);
    if (!await O.isLocked(bytes)) return { bytes, pw: '' };
    try { await g.PDFLib.PDFDocument.load(bytes, { updateMetadata: false, password: '' }); return { bytes, pw: '' }; } catch (e) {}
    for (let again = false; ; again = true) {
      const pw = await P.promptText(again ? 'Wrong password — try again' : '"' + file.name + '" is locked', '', { type: 'password', placeholder: 'Password', ok: 'Continue' });
      if (pw == null) return null;
      try { await g.PDFLib.PDFDocument.load(bytes, { updateMetadata: false, password: pw }); return { bytes, pw }; } catch (e) {}
    }
  };
  const optRow = (name, opts, cur) => '<div class="pt-opts" data-opt="' + name + '">' + opts.map(o => '<button data-v="' + o[0] + '" class="' + (o[0] === cur ? 'on' : '') + '">' + esc(o[1]) + '</button>').join('') + '</div>';
  /** Small options dialog. fields: [{ name, label, opts:[[v,label]], value }] → { name: value } or null */
  P.options = (title, fields, okLabel, extraHtml) => P.dialog({
    title, cancelValue: null,
    html: fields.map(f => '<div class="pt-field">' + esc(f.label) + '</div>' + optRow(f.name, f.opts, f.value)).join('') + (extraHtml || ''),
    buttons: [{ label: 'Cancel', value: null }, { label: okLabel || 'Continue', primary: true, collect: w => { const r = {}; $$('.pt-opts', w).forEach(g2 => { r[g2.dataset.opt] = (g2.querySelector('.on') || {}).dataset.v; }); $$('.pt-input[data-name]', w).forEach(i => { r[i.dataset.name] = i.value; }); return r; } }],
    onOpen: w => w.addEventListener('click', e => { const b = e.target.closest('.pt-opts button'); if (!b) return; $$('button', b.parentNode).forEach(x => x.classList.toggle('on', x === b)); w.dispatchEvent(new CustomEvent('opt', { detail: { name: b.parentNode.dataset.opt, value: b.dataset.v } })); })
  });

  const saved = async (file, msg) => { renderList(); P.toast(msg || ('Saved "' + file.name + '"'), file.kind === 'pdf' || file.kind === 'word' ? { label: 'Open', fn: () => P.openFile(file) } : null); };
  P.saved = saved;
  /** Save a result either over the source file or as a copy. Transient (browsed) sources are always saved new. */
  const saveResult = async (srcFile, bytes, suffix, msg) => {
    if (srcFile && !srcFile.transient && FS.byId(srcFile.id)) {
      const how = await P.dialog({ title: 'Save', cancelValue: null,
        text: 'Replace "' + srcFile.name + '", or keep it and save a separate copy?',
        buttons: [{ label: 'Cancel', value: null }, { label: 'Save a copy', value: 'copy' }, { label: 'Replace', value: 'over', primary: true }] });
      if (!how) return null;
      if (how === 'over') { const out = await FS.write(srcFile.name, bytes, { over: srcFile }); saved(out, msg); return out; }
    }
    const out = await FS.write(P.baseName((srcFile && srcFile.name) || 'file') + suffix, bytes); saved(out, msg); return out;
  };
  const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()); };

  /* ---------- tools ---------- */
  const T = {};
  /** Run a tool by id. `file` skips the "choose a file" step (used from the viewer). */
  P.tool = async (id, file) => {
    const fn = T[id]; if (!fn) return;
    try { await fn(file); } catch (e) { if (!(e && e.silent)) await P.alert(e && e.message ? e.message : 'Something went wrong.'); }
  };
  const need = async (kind, file, o) => file ? [file] : await P.chooseFile(kind, o);

  T.import = async () => {
    const got = (await P.pickFiles(ACCEPT.docs, true)).filter(x => { const k = P.kindOf(x.name); return k === 'pdf' || k === 'word'; });
    if (!got.length) return;
    const n = await P.run('Importing…', async b => { let k = 0; for (const x of got) { b.set('Importing ' + x.name, k / got.length); await FS.write(x.name, x.bytes); k++; } return k; });
    if (n) { if (S.tab !== 'home') setTab('home'); renderList(); P.toast(n + ' file' + (n === 1 ? '' : 's') + ' added.'); }
  };
  T.newfolder = async () => { if (await newFolder()) { if (S.tab !== 'home') setTab('home'); P.toast('Folder created.'); } };
  T.bin = () => P.bin();
  T.print = async file => { const fs = await need('pdf', file); if (!fs) return; let f = fs[0]; if (f.transient) f = await FS.write(f.name, f.bytes); FS.print(f); };

  T.img2pdf = async () => {
    const imgs = await P.pickFiles(ACCEPT.image, true); if (!imgs.length) return;
    const o = await P.options('Image to PDF', [{ name: 'page', label: imgs.length + ' picture' + (imgs.length === 1 ? '' : 's') + ' · page size', opts: [['fit', 'Same as picture'], ['a4', 'A4'], ['letter', 'Letter']], value: 'fit' }], 'Create PDF'); if (!o) return;
    const out = await P.run('Creating PDF…', b => O.imagesToPdf(imgs, o, (t, f) => b.set(t, f))); if (!out) return;
    saved(await FS.write('Images_' + stamp() + '.pdf', out));
  };
  T.scan = async () => {
    const shots = await P.scanner(); if (!shots || !shots.length) return;
    const o = await P.options('Scan to PDF', [{ name: 'filter', label: shots.length + ' page' + (shots.length === 1 ? '' : 's') + ' · look', opts: [['', 'Original'], ['gray', 'Grayscale'], ['bw', 'Black & white']], value: '' },
      { name: 'page', label: 'Page size', opts: [['a4', 'A4'], ['fit', 'Same as photo'], ['letter', 'Letter']], value: 'a4' }], 'Create PDF'); if (!o) return;
    const out = await P.run('Creating PDF…', b => O.imagesToPdf(shots.map(s => ({ bytes: s, type: 'image/jpeg' })), { page: o.page, filter: o.filter, margin: 0 }, (t, f) => b.set(t, f))); if (!out) return;
    saved(await FS.write('Scan_' + stamp() + '.pdf', out));
  };
  T.word2pdf = async file => {
    const fs = await need('word', file); if (!fs) return; const f = fs[0];
    if (P.extOf(f.name) !== 'docx') throw new Error('Only .docx files can be converted. Open the .doc in Word and save it as .docx first.');
    const out = await P.run('Converting to PDF…', async b => O.docxToPdf(await FS.read(f), (t, fr) => b.set(t, fr))); if (!out) return;
    saved(await FS.write(P.baseName(f.name) + '.pdf', out));
  };
  T.pdf2word = async file => {
    const fs = await need('pdf', file); if (!fs) return; const src = await P.source(fs[0]); if (!src) return;
    const out = await P.run('Converting to Word…', b => O.pdfToDocx(src.bytes, src.pw, (t, f) => b.set(t, f))); if (!out) return;
    saved(await FS.write(P.baseName(fs[0].name) + '.docx', out), 'Saved as Word (text only — pictures and exact layout are not kept).');
  };
  T.text2pdf = async () => {
    const o = await P.dialog({
      title: 'Text to PDF', cancelValue: null,
      html: '<input class="pt-input" data-k="title" placeholder="Title (optional)" autocomplete="off" style="margin-bottom:8px"><textarea class="pt-input" data-k="text" rows="9" placeholder="Type or paste the text here"></textarea>' +
        '<div class="pt-field">Text size</div>' + optRow('size', [['10', 'Small'], ['12', 'Normal'], ['14', 'Large']], '12'),
      buttons: [{ label: 'Cancel', value: null }, { label: 'Create PDF', primary: true, collect: w => { const text = w.querySelector('[data-k=text]').value; if (!text.trim()) { P.toast('Type some text first.'); return undefined; } return { text, title: w.querySelector('[data-k=title]').value.trim(), size: +w.querySelector('.pt-opts .on').dataset.v }; } }],
      onOpen: w => w.addEventListener('click', e => { const b = e.target.closest('.pt-opts button'); if (b) $$('button', b.parentNode).forEach(x => x.classList.toggle('on', x === b)); })
    });
    if (!o) return;
    const out = await P.run('Creating PDF…', () => O.textToPdf(o.text, { title: o.title, size: o.size })); if (!out) return;
    saved(await FS.write((o.title ? P.safeName(o.title) : 'Text_' + stamp()) + '.pdf', out));
  };
  T.pdf2img = async file => {
    const fs = await need('pdf', file); if (!fs) return; const src = await P.source(fs[0]); if (!src) return;
    const o = await P.options('PDF to image', [{ name: 'type', label: 'Format', opts: [['jpg', 'JPG'], ['png', 'PNG']], value: 'jpg' }, { name: 'scale', label: 'Quality', opts: [['1.5', 'Normal'], ['2.5', 'High']], value: '1.5' }], 'Convert'); if (!o) return;
    const base = P.baseName(fs[0].name);
    const outs = await P.run('Rendering pages…', async b => {
      const imgs = await O.pdfToImages(src.bytes, { pw: src.pw, type: o.type, scale: +o.scale }, (t, f) => b.set(t, f * 0.9)), res = [];
      for (const im of imgs) { b.set('Saving picture ' + im.page, 0.9 + 0.1 * im.page / imgs.length); res.push(await FS.write(base + '_page' + im.page + '.' + o.type, im.bytes)); }
      return res;
    });
    if (outs) imagesDone(outs);
  };
  T.pdf2long = async file => {
    const fs = await need('pdf', file); if (!fs) return; const src = await P.source(fs[0]); if (!src) return;
    const r = await P.run('Rendering pages…', async b => { const li = await O.pdfToLongImage(src.bytes, { pw: src.pw }, (t, f) => b.set(t, f)); return { li, file: await FS.write(P.baseName(fs[0].name) + '_long.jpg', li.bytes) }; });
    if (r) imagesDone([r.file], r.li.pages < r.li.total ? 'Only the first ' + r.li.pages + ' of ' + r.li.total + ' pages fit in one picture.' : '');
  };
  async function imagesDone(files, note) {
    const v = await P.dialog({ title: files.length + ' picture' + (files.length === 1 ? '' : 's') + ' saved', cancelValue: false,
      html: '<p>' + (FS.native && files.every(f => f.path.startsWith('content://')) ? 'Saved to <b>Pictures/DWGFreeView</b> in your gallery.' : 'Images saved.') + '</p>' + (note ? '<p class="pt-note">' + esc(note) + '</p>' : ''),
      buttons: [{ label: 'Share', value: true }, { label: 'Done', value: false, primary: true }] });
    if (v) FS.share(files);
  }
  const editIn = tab => async file => { const fs = await need('pdf', file, { title: 'Choose a PDF to edit' }); if (!fs) return; let f = fs[0]; if (f.transient) f = await FS.write(f.name, f.bytes); P.touchRecent(f); await P.viewer.open(f, { edit: tab }); };
  T.edittext = editIn('edit'); T.addtext = editIn('addtext'); T.annotate = editIn('annotate'); T.sign = editIn('sign');
  T.managepages = async file => { const fs = await need('pdf', file); if (!fs) return; let f = fs[0]; if (f.transient) f = await FS.write(f.name, f.bytes); const src = await P.source(f); if (!src) return; await P.manage.open(f, src); };

  T.merge = async file => {
    let fs = await P.chooseFile('pdf', { multiple: true, min: file ? 1 : 2, title: file ? 'Choose PDFs to add' : 'Choose PDFs to merge', note: 'Tap the files in the order you want them.' }); if (!fs) return;
    if (file) fs = [file].concat(fs.filter(x => x.id !== file.id));
    if (fs.length < 2) return P.toast('Choose at least 2 PDFs.');
    const order = await orderDialog(fs); if (!order) return;
    const list = []; for (const f of order) { const s = await P.source(f); if (!s) return; list.push(s); }
    const out = await P.run('Merging…', b => O.merge(list, (t, fr) => b.set(t, fr))); if (!out) return;
    saved(await FS.write(P.baseName(order[0].name) + '_merged.pdf', out));
  };
  function orderDialog(files) {
    const list = files.slice();
    const html = () => list.map((f, i) => '<div class="pt-order"><b>' + (i + 1) + '</b><span>' + esc(f.name) + '</span><button class="pt-ib" data-up="' + i + '"' + (i ? '' : ' disabled') + '>' + ic('up') + '</button><button class="pt-ib" data-down="' + i + '"' + (i < list.length - 1 ? '' : ' disabled') + '>' + ic('down') + '</button></div>').join('');
    return P.dialog({ title: 'Merge order', cancelValue: null, html: '<div id="ptOrder">' + html() + '</div>', buttons: [{ label: 'Cancel', value: null }, { label: 'Merge', primary: true, collect: () => list }],
      onOpen: w => w.addEventListener('click', e => { const u = e.target.closest('[data-up]'), d = e.target.closest('[data-down]'); if (!u && !d) return; const i = +(u || d).dataset[u ? 'up' : 'down'], j = u ? i - 1 : i + 1; [list[i], list[j]] = [list[j], list[i]]; w.querySelector('#ptOrder').innerHTML = html(); }) });
  }
  T.split = async file => {
    const fs = await need('pdf', file); if (!fs) return; const src = await P.source(fs[0]); if (!src) return;
    const n = await P.run('Reading…', () => O.pageCount(src.bytes, src.pw)); if (!n) return;
    if (n < 2) return P.alert('This PDF has only one page, so there is nothing to split.');
    const o = await P.options('Split PDF · ' + n + ' pages', [{ name: 'mode', label: 'How', opts: [['each', 'Every page'], ['n', 'Every N pages'], ['range', 'Page ranges']], value: 'each' }], 'Split',
      '<div class="pt-field">N, or ranges like 1-3, 4-6 (each range becomes one file)</div><input class="pt-input" data-name="val" inputmode="text" placeholder="e.g. 2   or   1-3, 4-6" autocomplete="off">');
    if (!o) return;
    let groups = [];
    if (o.mode === 'each') groups = Array.from({ length: n }, (_, i) => [i]);
    else if (o.mode === 'n') { const k = parseInt(o.val, 10); if (!(k >= 1 && k < n)) throw new Error('Type how many pages each part should have (1 to ' + (n - 1) + ').'); for (let i = 0; i < n; i += k) groups.push(Array.from({ length: Math.min(k, n - i) }, (_, j) => i + j)); }
    else groups = String(o.val || '').split(/[,;]+/).map(s => s.trim()).filter(Boolean).map(s => O.parseRange(s, n));
    if (!groups.length) throw new Error('Type the page ranges, for example 1-3, 4-6.');
    if (groups.length > 200) throw new Error('That would make ' + groups.length + ' files. Split into fewer parts.');
    const base = P.baseName(fs[0].name);
    const outs = await P.run('Splitting…', async b => { const parts = await O.split(src.bytes, groups, src.pw, (t, f) => b.set(t, f)), res = []; for (let i = 0; i < parts.length; i++) res.push(await FS.write(base + '_part' + (i + 1) + '.pdf', parts[i])); return res; });
    if (outs) { renderList(); P.toast('Split into ' + outs.length + ' files.', { label: 'Open', fn: () => P.openFile(outs[0]) }); }
  };
  T.extract = async file => {
    const fs = await need('pdf', file); if (!fs) return; const src = await P.source(fs[0]); if (!src) return;
    const n = await O.pageCount(src.bytes, src.pw);
    const v = await P.promptText('Extract pages', '', { placeholder: 'e.g. 1-3, 5', note: 'This PDF has ' + n + ' page' + (n === 1 ? '' : 's') + '. The pages you type are copied into a new PDF.', ok: 'Extract' }); if (v == null) return;
    const idx = O.parseRange(v, n);
    const out = await P.run('Extracting…', () => O.extract(src.bytes, idx, src.pw)); if (!out) return;
    saved(await FS.write(P.baseName(fs[0].name) + '_pages.pdf', out));
  };
  T.numberpages = async file => {
    const fs = await need('pdf', file); if (!fs) return; const f = fs[0];
    const src = await P.source(f); if (!src) return;
    const options = await P.options('Add page numbers', [{ name: 'align', label: 'Footer position', opts: [['left', 'Left'], ['center', 'Center'], ['right', 'Right']], value: 'center' }], 'Save numbered copy',
      '<label class="pt-field" for="ptNumberRange">Pages (blank for all)</label><input class="pt-input" id="ptNumberRange" data-name="range" placeholder="e.g. 2-5, 8" autocomplete="off">' +
      '<label class="pt-field" for="ptNumberStart">Starting number</label><input class="pt-input" id="ptNumberStart" data-name="start" type="number" min="1" step="1" value="1">' +
      (src.pw ? '<p class="pt-note">The numbered copy can be opened without a password.</p>' : ''));
    if (!options) return;
    const out = await P.run('Adding page numbers…', b => O.numberPages(src.bytes, options, src.pw, (t, f) => b.set(t, f))); if (!out) return;
    saved(await FS.write(P.baseName(f.name) + '_numbered.pdf', out));
  };
  T.delpages = async file => {
    const fs = await need('pdf', file); if (!fs) return; const src = await P.source(fs[0]); if (!src) return;
    const n = await O.pageCount(src.bytes, src.pw);
    if (n < 2) return P.alert('This PDF has only one page.');
    const v = await P.promptText('Delete pages', '', { placeholder: 'e.g. 2, 5-7', note: 'This PDF has ' + n + ' pages. A copy without the pages you type is saved; the original is kept.', ok: 'Delete' }); if (v == null) return;
    const drop = new Set(O.parseRange(v, n)), keep = Array.from({ length: n }, (_, i) => i).filter(i => !drop.has(i));
    if (!keep.length) throw new Error('You cannot delete every page.');
    const out = await P.run('Removing pages…', () => O.extract(src.bytes, keep, src.pw)); if (!out) return;
    saved(await FS.write(P.baseName(fs[0].name) + '_edited.pdf', out));
  };
  T.compress = async file => {
    const fs = await need('pdf', file); if (!fs) return; const src = await P.source(fs[0]); if (!src) return;
    const o = await P.options('Compress PDF', [{ name: 'level', label: 'Current size ' + P.fmtSize(src.bytes.length) + ' · compression', opts: [['low', 'Light'], ['medium', 'Medium'], ['high', 'Strong']], value: 'medium' }], 'Compress',
      '<p class="pt-note" style="margin-top:10px">Pictures inside the PDF are made smaller. Text stays sharp. Stronger means smaller files and softer pictures.</p>'); if (!o) return;
    const r = await P.run('Compressing…', b => O.compress(src.bytes, o.level, src.pw, (t, f) => b.set(t, f))); if (!r) return;
    if (r.after >= r.before * 0.97) return P.alert('This PDF is already as small as it can be made (' + P.fmtSize(r.before) + ').');
    const out = await FS.write(P.baseName(fs[0].name) + '_compressed.pdf', r.bytes);
    saved(out, P.fmtSize(r.before) + ' → ' + P.fmtSize(r.after) + ' (' + Math.round((1 - r.after / r.before) * 100) + '% smaller)');
  };
  T.lock = async file => {
    const fs = await need('pdf', file); if (!fs) return; const src = await P.source(fs[0]); if (!src) return;
    const pw = await P.dialog({ title: 'Lock PDF', cancelValue: null,
      html: '<p class="pt-note">Anyone opening this PDF will have to type the password — it cannot be recovered if you forget it.</p><input class="pt-input" type="password" data-k="a" placeholder="Password" autocomplete="new-password" style="margin-bottom:8px"><input class="pt-input" type="password" data-k="b" placeholder="Type it again" autocomplete="new-password">',
      buttons: [{ label: 'Cancel', value: null }, { label: 'Lock', primary: true, collect: w => { const a = w.querySelector('[data-k=a]').value, b = w.querySelector('[data-k=b]').value; if (a.length < 4) { P.toast('Use at least 4 characters.'); return undefined; } if (a !== b) { P.toast('The two passwords do not match.'); return undefined; } return a; } }] });
    if (pw == null) return;
    const out = await P.run('Locking…', () => O.lock(src.bytes, pw, src.pw)); if (!out) return;
    await saveResult(fs[0], out, '_locked.pdf', 'PDF locked with a password.');
  };
  T.unlock = async file => {
    const fs = await need('pdf', file); if (!fs) return; const bytes = await FS.read(fs[0]);
    if (!await O.isLocked(bytes)) return P.alert('This PDF is not locked.');
    const src = await P.source(fs[0]); if (!src) return;
    const out = await P.run('Unlocking…', () => O.unlock(src.bytes, src.pw)); if (!out) return;
    await saveResult(fs[0], out, '_unlocked.pdf', 'Password removed.');
  };

  /* ---------- recycle bin ---------- */
  P.bin = () => {
    const m = P.meta();
    const html = () => m.trash.length ? m.trash.map((t, i) => '<div class="pt-order"><span>' + esc(t.name) + '<br><small class="pt-note">' + P.fmtDate(t.ts) + ' · ' + P.fmtSize(t.size) + '</small></span><button class="pt-ib" data-res="' + i + '" aria-label="Restore">' + ic('restore') + '</button><button class="pt-ib" data-del="' + i + '" aria-label="Delete forever" style="color:var(--red)">' + ic('trash') + '</button></div>').join('')
      : '<div class="pt-empty" style="padding:26px 10px">The recycle bin is empty.</div>';
    return P.dialog({ title: 'Recycle bin', cancelValue: null, html: '<p class="pt-note">Files here are deleted for good after ' + P.BIN_DAYS + ' days.</p><div id="ptBin">' + html() + '</div>',
      buttons: [{ label: 'Empty bin', collect: w => { if (!m.trash.length) return null; P.confirm('Delete all ' + m.trash.length + ' files in the bin for good?', 'Delete', true).then(async ok => { if (!ok) return; for (const t of m.trash.slice()) await FS.purge(t); w.querySelector('#ptBin').innerHTML = html(); }); return undefined; } }, { label: 'Close', value: null, primary: true }],
      onOpen: w => w.addEventListener('click', async e => {
        const r = e.target.closest('[data-res]'), d = e.target.closest('[data-del]'); if (!r && !d) return;
        const t = m.trash[+(r || d).dataset[r ? 'res' : 'del']]; if (!t) return;
        try { if (r) { await FS.restore(t); await FS.list(); renderList(); P.toast('Restored "' + t.name + '".'); } else await FS.purge(t); } catch (er) { P.toast(er.message); }
        w.querySelector('#ptBin').innerHTML = html();
      }) });
  };

  /* ---------- camera scanner ---------- */
  P.scanner = async () => {
    const generation = ++scanGeneration;
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } }, audio: false }); }
    catch (e) {
      if (generation !== scanGeneration) return null;
      const picked = await P.pickFiles('image/*', true, true);
      return generation === scanGeneration ? picked.map(p => p.bytes) : null;
    }
    if (generation !== scanGeneration) {
      stream.getTracks().forEach(track => track.stop());
      return null;
    }
    return showScanner(stream);
  };

  function showScanner(stream) {
    return new Promise(res => {
      const shots = [];
      const scr = P.el('<div class="pt-screen" style="z-index:40;background:#000"><header class="pt-top pv-top"><button class="pt-ib" data-a="x">' + ic('close') + '</button><h1>Scan to PDF</h1></header>' +
        '<div class="ps-video"><video playsinline muted autoplay></video></div><div class="ps-strip"></div>' +
        '<div class="ps-ctl"><button class="pt-btn ghost" data-a="x">Cancel</button><button class="ps-shot" data-a="shot" aria-label="Take photo"></button><button class="pt-btn" data-a="done" disabled>Done</button></div></div>');
      P.root().appendChild(scr);
      const video = scr.querySelector('video'); video.srcObject = stream;
      const strip = scr.querySelector('.ps-strip'), doneB = scr.querySelector('[data-a=done]');
      const draw = () => { strip.innerHTML = shots.map((s, i) => '<div><img src="' + s.url + '"><b data-rm="' + i + '">×</b></div>').join(''); doneB.disabled = !shots.length; doneB.textContent = shots.length ? 'Done (' + shots.length + ')' : 'Done'; };
      const finish = v => { P.dropBack(back); try { stream.getTracks().forEach(t => t.stop()); } catch (e) {} shots.forEach(s => URL.revokeObjectURL(s.url)); scr.remove(); res(v); };
      const back = P.pushBack(() => finish(null));
      scr.addEventListener('click', async e => {
        const rm = e.target.closest('[data-rm]');
        if (rm) { URL.revokeObjectURL(shots.splice(+rm.dataset.rm, 1)[0].url); draw(); return; }
        const a = (e.target.closest('[data-a]') || {}).dataset; if (!a) return;
        if (a.a === 'x') finish(null);
        else if (a.a === 'done') finish(shots.map(s => s.bytes));
        else if (a.a === 'shot') {
          if (!video.videoWidth) return;
          const c = document.createElement('canvas'); c.width = video.videoWidth; c.height = video.videoHeight; c.getContext('2d').drawImage(video, 0, 0);
          const blob = await P.canvasBlob(c, 'image/jpeg', 0.9);
          if (!blob || !scr.isConnected) return;
          const bytes = await P.blobBytes(blob);
          if (!scr.isConnected) return;
          shots.push({ bytes, url: URL.createObjectURL(blob) }); draw();
          strip.scrollLeft = strip.scrollWidth;
        }
      });
    });
  }
})(window);
