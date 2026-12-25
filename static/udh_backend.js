/**
 * Ultimate Database Hunter - in-browser backend (no scripts, no server)
 *
 * This file replaces the old server.ps1 / server.py. The original pages still call
 * fetch('/api/...'); this file answers those calls inside the browser, reading and
 * writing the SAME files the old server used:
 *
 *     <your folder>/data/database.json
 *     <your folder>/data/media/...        (photos, PDFs, datasheets, parts lists)
 *
 * It uses the browser's File System Access API (Edge / Chrome). Nothing is uploaded
 * anywhere; the data stays in your folder on your PC.
 *
 * Must be loaded BEFORE app.js / the page scripts.
 */
(function (global) {
  'use strict';

  const NATIVE_FETCH = global.fetch ? global.fetch.bind(global) : null;
  const IDB_NAME = 'udh_folder_handle_v1';
  const IDB_STORE = 'handles';

  // ------------------------------------------------------------------ helpers
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const trim = (v) => str(v).trim();
  const safeStr = (o, k) => (o && o[k] !== null && o[k] !== undefined ? String(o[k]) : '');
  const ci = (a, b) => str(a).toLowerCase() === str(b).toLowerCase(); // PowerShell -eq on strings
  const idEq = (a, b) => a !== null && a !== undefined && b !== null && b !== undefined && str(a).trim() === str(b).trim();
  // PowerShell truthiness for JSON scalars: null, "", 0 and false are false
  const truthy = (v) => !(v === null || v === undefined || v === '' || v === 0 || v === false);
  const cleanSajKey = (v) => str(v).replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  const pad = (n) => String(n).padStart(2, '0');
  const localStamp = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  const utcIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const maxId = (arr, field = 'id') => (arr || []).reduce((m, x) => (Number(x[field]) > m ? Number(x[field]) : m), 0);
  const MIME = {
    pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', txt: 'text/plain', json: 'application/json'
  };
  // Optional "open at page" value: a whole number >= 1, otherwise nothing (no page link)
  const parsePage = (v) => { const n = parseInt(trim(v), 10); return Number.isFinite(n) && n >= 1 && n <= 99999 ? n : null; };
  const mimeOf = (name) => MIME[(str(name).split('.').pop() || '').toLowerCase()] || 'application/octet-stream';

  // ------------------------------------------------------------- handle store
  function idbOpen() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function idbGet(key) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const r = db.transaction(IDB_STORE).objectStore(IDB_STORE).get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function idbPut(key, val) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // -------------------------------------------------------------------- state
  const S = {
    rootHandle: null,
    dataDir: null,
    mediaDir: null,
    folderName: '',
    connected: false,
    check: null,
    blobCache: new Map()
  };
  let readyResolve;
  const readyPromise = new Promise((res) => { readyResolve = res; });

  const EMPTY_DB = () => ({
    version: '1.0',
    lastUpdated: utcIso(),
    projects: [], datasheets: [], components: [], project_components: [], substitutes: [], media: []
  });

  // ---------------------------------------------------------------- file I/O
  async function getFileHandle(dir, name, create) {
    try { return await dir.getFileHandle(name, { create: !!create }); } catch (e) { return null; }
  }

  // Resolve "media/sub/file.pdf" (relative to data dir) -> {dir, name}
  async function resolveParent(relPath, create) {
    const parts = str(relPath).replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..');
    if (!parts.length) return null;
    let dir = S.dataDir;
    for (let i = 0; i < parts.length - 1; i++) {
      try { dir = await dir.getDirectoryHandle(parts[i], { create: !!create }); } catch (e) { return null; }
    }
    return { dir, name: parts[parts.length - 1] };
  }
  async function readFileByPath(relPath) {
    const loc = await resolveParent(relPath, false);
    if (!loc) return null;
    const fh = await getFileHandle(loc.dir, loc.name, false);
    return fh ? fh.getFile() : null;
  }

  // An empty, missing or damaged file is never treated as "an empty database": that would let the next save wipe real data.
  async function readDb() {
    const r = await global.UDHBackup.readMain(S.dataDir);
    if (r.state !== 'good') {
      const e = new Error('database.json is ' + r.state + '. Nothing was saved.');
      e.udhDbProblem = true;
      throw e;
    }
    noteCounts(r.db);
    return r.db;
  }

  // ---- Safety check: remember the largest row counts seen this session and warn before a save that would shrink them sharply
  // (e.g. an empty/partial database.json from a sync glitch, or a mass delete) so good data is not overwritten by accident.
  const WATCHED = [['components', 'parts'], ['project_components', 'project part rows'], ['projects', 'projects'], ['substitutes', 'alternative links'], ['media', 'photos/documents']];
  S.peak = S.peak || {};
  function noteCounts(db) { WATCHED.forEach(([k]) => { S.peak[k] = Math.max(S.peak[k] || 0, (db[k] || []).length); }); }
  function shrinkProblems(db) {
    const out = [];
    WATCHED.forEach(([k, label]) => {
      const peak = S.peak[k] || 0, now = (db[k] || []).length;
      if (global.UDHBackup.shrunk(peak, now)) out.push(label + ': ' + peak + ' \u2192 ' + now);
    });
    return out;
  }

  async function writeDb(db) {
    const shrink = shrinkProblems(db);
    if (shrink.length) {
      const okGo = global.confirm('Safety check: this save would make your database much smaller than it was a moment ago:\n\n  ' + shrink.join('\n  ')
        + '\n\nIf you did not just delete a lot on purpose, press Cancel. Nothing will be saved, and your data file stays untouched.\n\nSave anyway?');
      if (!okGo) throw new Error('Save cancelled by the safety check (the database would have shrunk sharply). Nothing was changed.');
      WATCHED.forEach(([k]) => { S.peak[k] = (db[k] || []).length; });   // accepted: new baseline
    }
    const B = global.UDHBackup; let backupProblem = null;
    try { await B.beforeSave(S.dataDir, shrink.length > 0); } catch (e) { backupProblem = e; }
    db.lastUpdated = utcIso();
    const text = JSON.stringify(db, null, 2);
    await B.save(S.dataDir, text);
    try { await B.afterSave(S.dataDir, text); } catch (e) { backupProblem = e; }
    if (backupProblem) {
      console.warn('UDH: backup copy failed', backupProblem);
      S.check = { warning: 'The last save worked, but its backup copy could not be written: ' + (backupProblem.message || backupProblem) };
      if (typeof global.showToast === 'function') setTimeout(() => global.showToast('\u26a0\ufe0f Saved, but the backup copy could not be written'), 0);
    } else S.check = { saved: true };
    updateBadges();
  }

  // One writer at a time, across tabs where Web Locks exist.
  function withLock(fn) {
    if (global.navigator && navigator.locks && navigator.locks.request) {
      return navigator.locks.request('udh-database-lock', fn);
    }
    return fn();
  }

  // -------------------------------------------------------------- connection
  async function hasEntry(dir, name) {
    try { await dir.getFileHandle(name); return true; } catch (e) { return false; }
  }

  async function adopt(handle, allowCreate) {
    const B = global.UDHBackup;
    const createEmpty = (dir) => B.save(dir, JSON.stringify(EMPTY_DB(), null, 2));
    const hasDir = async (dir, name) => { try { await dir.getDirectoryHandle(name); return true; } catch (e) { return false; } };
    let dataDir = null;
    if (await hasEntry(handle, 'database.json')) {
      dataDir = handle;
    } else {
      try { dataDir = await handle.getDirectoryHandle('data'); } catch (e) { dataDir = null; }
      // The data folder itself was picked, but its database.json is gone
      if (!dataDir && (await hasEntry(handle, 'database.backup.json') || await hasDir(handle, 'backups'))) dataDir = handle;
    }
    if (!dataDir) {
      if (!allowCreate) throw new Error('No database found in that folder.');
      const ok = global.confirm(
        'No "data" folder with database.json was found inside "' + handle.name + '".\n\n' +
        'Create a NEW empty database here?\n\n' +
        '(Choose Cancel and pick your existing ULTIMATE DATABASE HUNTER folder instead if you already have one.)'
      );
      if (!ok) throw new Error('cancelled');
      dataDir = await handle.getDirectoryHandle('data', { create: true });
      await createEmpty(dataDir);
    }
    // Compare the database with the last good save before anything is shown or saved
    const res = await withLock(() => B.check(dataDir));
    if (res.state !== 'good') {
      hideOverlay();
      await B.askRecovery(dataDir, res, withLock, pickFolder, () => createEmpty(dataDir));
      S.check = { resolved: true };
    } else S.check = res;
    S.rootHandle = handle;
    S.dataDir = dataDir; S.peak = {};   // a different folder starts with fresh safety baselines
    S.mediaDir = await dataDir.getDirectoryHandle('media', { create: true });
    S.folderName = handle.name;
    S.connected = true;
    await idbPut('root', handle);
    hideOverlay();
    updateBadges();
    readyResolve(true);
  }

  async function pickFolder() {
    const handle = await global.showDirectoryPicker({ id: 'udh-folder', mode: 'readwrite', startIn: 'documents' });
    await adopt(handle, true);
  }

  async function init() {
    if (typeof global.showDirectoryPicker !== 'function') {
      showOverlay('unsupported');
      return;
    }
    let saved = null;
    try { saved = await idbGet('root'); } catch (e) { saved = null; }
    if (saved) {
      try {
        const perm = await saved.queryPermission({ mode: 'readwrite' });
        if (perm === 'granted') { await adopt(saved, false); return; }
      } catch (e) { /* fall through to overlay */ }
      showOverlay('reconnect', saved);
    } else {
      showOverlay('first');
    }
  }

  // ----------------------------------------------------------------- overlay
  let overlayEl = null;
  function hideOverlay() { if (overlayEl) { overlayEl.remove(); overlayEl = null; } }
  function showOverlay(mode, handle) {
    hideOverlay();
    const wrap = document.createElement('div');
    wrap.id = 'udhConnectOverlay';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.88);display:flex;align-items:center;justify-content:center;font-family:Roboto,Segoe UI,Arial,sans-serif;';
    const card = document.createElement('div');
    card.style.cssText = 'background:#fff;color:#1e293b;max-width:520px;width:92%;border-radius:14px;padding:28px 30px;box-shadow:0 20px 60px rgba(0,0,0,.45);';
    const h = document.createElement('h2');
    h.style.cssText = 'margin:0 0 10px;font-size:20px;';
    const p = document.createElement('p');
    p.style.cssText = 'margin:0 0 18px;font-size:14px;line-height:1.55;color:#475569;';
    const btn = document.createElement('button');
    btn.style.cssText = 'background:#2563eb;color:#fff;border:0;border-radius:8px;padding:11px 18px;font-size:14px;font-weight:600;cursor:pointer;';
    const err = document.createElement('div');
    err.style.cssText = 'margin-top:14px;font-size:13px;color:#b91c1c;white-space:pre-wrap;';
    card.append(h, p);

    if (mode === 'unsupported') {
      h.textContent = 'Please open this in Microsoft Edge or Google Chrome';
      p.textContent = 'This app saves directly to a folder on your PC. That feature is available in Edge and Chrome, but not in this browser.';
    } else if (mode === 'reconnect') {
      h.textContent = 'Reconnect to your database folder';
      p.textContent = 'Your browser needs a click to allow access to "' + (handle && handle.name) + '" again. Your data has not been touched.';
      btn.textContent = '🔓 Reconnect to "' + (handle && handle.name) + '"';
      btn.onclick = async () => {
        try {
          const perm = await handle.requestPermission({ mode: 'readwrite' });
          if (perm !== 'granted') throw new Error('Permission was not granted.');
          await adopt(handle, false);
        } catch (e) { err.textContent = 'Could not reconnect: ' + (e.message || e); }
      };
      const other = document.createElement('button');
      other.textContent = 'Choose a different folder';
      other.style.cssText = 'margin-left:10px;background:#e2e8f0;color:#1e293b;border:0;border-radius:8px;padding:11px 14px;font-size:13px;cursor:pointer;';
      other.onclick = async () => { try { await pickFolder(); } catch (e) { if (e.name !== 'AbortError') err.textContent = e.message || String(e); } };
      card.append(btn, other, err);
    } else {
      h.textContent = 'Select your ULTIMATE DATABASE HUNTER folder';
      p.innerHTML = 'Pick the folder that contains your <b>data</b> folder (the one with <code>database.json</code> and <code>media</code>). ' +
        'The app reads and saves there directly. Nothing is uploaded anywhere.';
      btn.textContent = '📁 Select folder';
      btn.onclick = async () => { try { await pickFolder(); } catch (e) { if (e.name !== 'AbortError' && e.message !== 'cancelled') err.textContent = e.message || String(e); } };
      card.append(btn, err);
    }
    wrap.append(card);
    overlayEl = wrap;
    (document.body || document.documentElement).append(wrap);
    if (!document.body) document.addEventListener('DOMContentLoaded', () => document.body.append(wrap), { once: true });
  }

  /** One line about the last comparison, shown in the Backups window. */
  function backupStatus() {
    const c = S.check || {};
    if (c.warning) return '\u26a0\ufe0f ' + c.warning;
    if (c.saved) return '\u2713 Your last save was checked and copied.';
    if (c.resolved) return '\u2713 Your database was checked and is in use.';
    if (!c.diff) return '\u2713 First backup made. From now on every load is compared with the last save.';
    if (c.diff.same) return '\u2713 Checked on opening: your database matches the last save.';
    return '\u2713 Checked on opening: your database is newer than the last save, and nothing big is missing.';
  }

  function updateBadges() {
    const apply = () => {
      const bk = document.getElementById('backupBtn');
      if (bk && S.connected) {
        const bad = !!(S.check && S.check.warning);
        bk.textContent = bad ? '\u26a0\ufe0f Backups' : '\ud83d\udee1\ufe0f Backups \u2713';
        bk.title = backupStatus() + ' Click to see or restore backups.';
        bk.onclick = () => global.UDHBackup.openPanel(S.dataDir, withLock, backupStatus);
      }
      const t = document.getElementById('lanUrlText');
      if (t && S.connected) t.textContent = '📁 ' + S.folderName;
      const badge = document.getElementById('lanStatusBadge');
      if (badge) {
        badge.title = 'Connected to folder "' + S.folderName + '". Click to change folder.';
        badge.style.cursor = 'pointer';
        if (!badge.__udhBound) {
          badge.__udhBound = true;
          badge.addEventListener('click', async () => {
            try { await pickFolder(); global.location.reload(); } catch (e) { /* cancelled */ }
          });
        }
      }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply, { once: true });
    else apply();
  }

  // --------------------------------------------------------- media -> blob URL
  const MEDIA_RE = /^\/?(?:data\/)?(media\/[^?#]+)(?:\?[^#]*)?(#.*)?$/i;
  async function blobUrlFor(relPath) {
    if (S.blobCache.has(relPath)) return S.blobCache.get(relPath);
    await readyPromise;
    const file = await readFileByPath(relPath);
    if (!file) throw new Error('File not found: ' + relPath);
    const url = URL.createObjectURL(new Blob([file], { type: mimeOf(relPath) }));
    S.blobCache.set(relPath, url);
    return url;
  }
  // returns {rel, hash}; hash keeps things like "#page=12" so PDFs can open at a page
  function relFromAttr(v) {
    const m = str(v).match(MEDIA_RE);
    if (!m) return null;
    let rel = m[1];
    try { rel = decodeURIComponent(rel); } catch (e) { /* keep raw */ }
    return { rel, hash: m[2] || '' };
  }
  function swapAttr(el, attr) {
    const raw = el.getAttribute(attr);
    const info = relFromAttr(raw);
    if (!info) return;
    blobUrlFor(info.rel).then((u) => { if (el.getAttribute(attr) === raw) el.setAttribute(attr, u + info.hash); })
      .catch(() => { el.setAttribute('data-udh-missing', info.rel); });
  }
  function scan(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.hasAttribute('src')) swapAttr(root, 'src');
    if (root.hasAttribute('href')) swapAttr(root, 'href');
    root.querySelectorAll('[src],[href]').forEach((el) => {
      if (el.hasAttribute('src')) swapAttr(el, 'src');
      if (el.hasAttribute('href')) swapAttr(el, 'href');
    });
  }
  function startMediaObserver() {
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === 'attributes') swapAttr(m.target, m.attributeName);
        else m.addedNodes.forEach((n) => scan(n));
      }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'href'] });
    // Clicking a media link before it was swapped still works
    document.addEventListener('click', (e) => {
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      const info = relFromAttr(a.getAttribute('href'));
      if (!info) return;
      e.preventDefault();
      e.stopPropagation();
      const w = a.target === '_blank' ? global.open('', '_blank') : null;
      blobUrlFor(info.rel).then((u) => { if (w) w.location.href = u + info.hash; else global.location.href = u + info.hash; })
        .catch((err) => { if (w) w.close(); global.alert('Could not open file: ' + (err.message || err)); });
    }, true);
  }

  // ------------------------------------------------------------------ routes
  const ok = (json, status = 200) => ({ status, json });
  const notFound = (msg) => ({ status: 404, json: { status: 'error', message: msg || 'Not found' } });

  function findComponent(db, id) { return db.components.find((c) => idEq(c.id, id)) || null; }

  function compFields(c) {
    return {
      section: safeStr(c, 'section'), item_no: safeStr(c, 'item_no'),
      assembly_dwg: safeStr(c, 'assembly_dwg'), parent_assembly_dwg: safeStr(c, 'parent_assembly_dwg'),
      gl_code: safeStr(c, 'gl_code'), model_type: safeStr(c, 'model_type'), factory: safeStr(c, 'factory'),
      set_code: safeStr(c, 'set_code'), manuf_period: safeStr(c, 'manuf_period'), part_level: safeStr(c, 'part_level'),
      callout_no: safeStr(c, 'callout_no'), datasheet_code: safeStr(c, 'datasheet_code'), datasheet_path: safeStr(c, 'datasheet_path'),
      datasheet_page: safeStr(c, 'datasheet_page')
    };
  }

  async function routeStatus() {
    const db = await readDb();
    let mediaCount = 0;
    try { for await (const [, h] of S.mediaDir.entries()) if (h.kind === 'file') mediaCount++; } catch (e) { /* ignore */ }
    const missingSap = db.components.filter((c) => !c.sap_number || trim(c.sap_number) === '').length;
    return ok({
      status: 'online', app: 'Ultimate Database Hunter (local, no server)', version: '1.0',
      hostname: S.folderName, local_ip: '', port: '', lan_url: '', ip_url: '',
      stats: { total_projects: db.projects.length, total_components: db.components.length, total_media: mediaCount, missing_sap: missingSap }
    });
  }

  async function routeProjectsList() {
    const db = await readDb();
    const counts = new Map();
    db.project_components.forEach((pc) => { const k = trim(pc.saj); counts.set(k, (counts.get(k) || 0) + 1); });
    const list = db.projects.map((p) => ({
      saj: p.saj, base_saj: safeStr(p, 'base_saj'), suffix: safeStr(p, 'suffix'),
      project_name: p.project_name, client_customer: p.client_customer, city: p.city,
      route: safeStr(p, 'route'), remarks: p.remarks,
      unit_count: Array.isArray(p.units) ? p.units.length : (p.units ? 1 : 0),
      total_parts: counts.get(trim(p.saj)) || 0
    }));
    list.sort((a, b) => {
      const ra = a.total_parts > 0 ? 0 : 1, rb = b.total_parts > 0 ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return str(a.saj).localeCompare(str(b.saj), undefined, { sensitivity: 'base' });
    });
    return ok({ projects: list });
  }

  // ---------- Unit names ("01", "1" and "Unit 1" are one unit; "1" and "10" are not; "1~4" and "1, 3" mean several) ----------
  const unitKey = (x) => trim(x).toLowerCase().replace(/^(unit|car)\s*/, '').replace(/^0+(?=\d)/, '');
  function unitToken(label) {
    const key = unitKey(label); const nums = key.match(/\d+/g) || [];
    return { label: trim(label), key, pure: /^\d+$/.test(key), num: nums.length === 1 ? Number(nums[0]) : null };
  }
  // Same name, or a plain number against a name holding just that number ("1" and "Elevator 1")
  const sameUnit = (a, b) => a.key === b.key || (a.num !== null && a.num === b.num && (a.pure || b.pure));
  /** The units one part row belongs to. "All" belongs to no unit in particular. */
  function unitTokens(label) {
    const raw = trim(label); const low = raw.toLowerCase();
    if (!raw || low === 'all' || low === 'all units') return [];
    const out = [];
    raw.split(/[,/&]/).forEach((piece) => {
      const p = piece.trim(); if (!p) return;
      const m = p.match(/^(?:units?|cars?)?\s*(\d+)\s*[~-]\s*(\d+)$/i);
      if (m && Number(m[2]) >= Number(m[1]) && Number(m[2]) - Number(m[1]) < 100) {
        for (let n = Number(m[1]); n <= Number(m[2]); n++) out.push(unitToken(String(n)));
      } else p.split('~').forEach((x) => { if (x.trim()) out.push(unitToken(x)); });
    });
    return out.filter((t, i) => out.findIndex((x) => x.key === t.key) === i);
  }

  async function routeDossier(targetSajRaw) {
    const targetSaj = trim(decodeURIComponent(targetSajRaw));
    const db = await readDb();
    const proj = db.projects.find((p) => ci(trim(p.saj), targetSaj));
    if (!proj) return notFound('Project not found');

    const compById = new Map(db.components.map((c) => [str(c.id).trim(), c]));
    const compList = [];
    for (const pc of db.project_components) {
      if (!ci(trim(pc.saj), targetSaj)) continue;
      const mComp = compById.get(str(pc.component_id).trim()) || null;

      const subsList = [];
      for (const s of db.substitutes) {
        if (!idEq(s.original_component_id, pc.component_id)) continue;
        const sc = compById.get(str(s.substitute_component_id).trim());
        if (sc) {
          subsList.push({
            sub_material_name: sc.material_name, sub_part_number: sc.oem_part_number, sub_sap_number: sc.sap_number,
            sub_source: s.reference_source, relation_type: s.relation_type, notes: s.modification_notes
          });
        }
      }
      const firstSub = subsList[0] || null;

      const mediaList = db.media
        .filter((m) => ci(m.entity_type, 'component') && idEq(m.entity_id, pc.component_id))
        .map((m) => ({ file_name: m.file_name, file_path: m.file_path, category: m.category, caption: m.caption }));

      compList.push({
        project_component_id: pc.id, saj: pc.saj, unit_label: pc.unit_label, quantity: pc.quantity, project_notes: pc.notes,
        component_id: mComp ? mComp.id : pc.component_id,
        category: mComp ? mComp.category : 'Elevator Spare',
        material_name: mComp ? mComp.material_name : 'Unknown',
        oem_part_number: mComp ? mComp.oem_part_number : '',
        sap_number: mComp ? mComp.sap_number : null,
        base_price: mComp ? mComp.base_price : null,
        currency: mComp ? mComp.currency : 'SAR',
        specifications: mComp ? mComp.specifications : '',
        ...compFields(mComp),
        sub_material_name: firstSub ? firstSub.sub_material_name : '',
        sub_part_number: firstSub ? firstSub.sub_part_number : '',
        sub_sap_number: firstSub ? firstSub.sub_sap_number : '',
        sub_source: firstSub ? firstSub.sub_source : '',
        all_substitutes: subsList,
        media: mediaList
      });
    }

    // Project documents (PDFs / schematics)
    const targetUpper = targetSaj.toUpperCase();
    const docs = [];
    for (const m of db.media) {
      const ent = m.entity_id ? str(m.entity_id).trim().toUpperCase() : '';
      const msaj = m.saj ? str(m.saj).trim().toUpperCase() : '';
      const cat = str(m.category).toLowerCase();
      let isDoc = false;
      if (ci(m.entity_type, 'project') && (ent === targetUpper || msaj === targetUpper)) isDoc = true;
      else if (msaj === targetUpper && (str(m.file_name).toLowerCase().endsWith('.pdf') || cat.includes('document') || cat.includes('pdf') || cat.includes('schematic'))) isDoc = true;
      if (!isDoc) continue;
      let size = m.file_size ? Number(m.file_size) : 0;
      if (!size && m.file_path) {
        try { const f = await readFileByPath(m.file_path); size = f ? f.size : 0; } catch (e) { size = 0; }
      }
      docs.push({
        id: m.id, entity_type: 'project', saj: proj.saj, file_name: m.file_name, file_path: m.file_path, file_size: size,
        unit_tag: m.unit_tag ? m.unit_tag : 'All Units Combined',
        category: m.category ? m.category : 'As-Built PDF',
        caption: m.caption ? m.caption : '',
        created_at: m.created_at ? m.created_at : '',
        open_page: parsePage(m.open_page)
      });
    }

    // Unit specifications: the saved cards first, then units that only appear in the parts list
    const countParts = (label) => compList.filter((c) => unitTokens(c.unit_label).some((t) => sameUnit(t, unitToken(label)))).length;
    const units = Array.isArray(proj.units) ? proj.units : (proj.units ? [proj.units] : []);
    const unitSpecs = units.map((u) => ({
      unit_label: u.unit_label, equipment_no: safeStr(u, 'equipment_no'), factory: safeStr(u, 'factory'),
      spec_source: safeStr(u, 'spec_source'), elevator_type: safeStr(u, 'elevator_type'), capacity: safeStr(u, 'capacity'),
      speed: safeStr(u, 'speed'), drive_model: safeStr(u, 'drive_model'), controller_model: safeStr(u, 'controller_model'),
      floors: safeStr(u, 'floors'), door_type: safeStr(u, 'door_type'), notes: safeStr(u, 'notes'),
      parts_count: countParts(u.unit_label), auto: false
    }));
    const found = [];
    for (const c of compList) {
      for (const t of unitTokens(c.unit_label)) {
        if (!units.some((u) => sameUnit(t, unitToken(u.unit_label))) && !found.some((x) => sameUnit(t, x))) found.push(t);
      }
    }
    if (!units.length && !found.length) found.push(unitToken('1'));
    found.sort((a, b) => (a.num === null) - (b.num === null) || a.num - b.num);
    for (const t of found) {
      const label = t.label.toLowerCase().startsWith('unit') ? t.label : 'Unit ' + t.label;
      unitSpecs.push({
        unit_label: label, equipment_no: '', factory: '', spec_source: 'Auto-discovered (Pending Specs)', elevator_type: '',
        capacity: '', speed: '', drive_model: '', controller_model: '', floors: '', door_type: '',
        notes: 'Auto-detected from project components', parts_count: countParts(label), auto: true
      });
    }

    return ok({
      saj: proj.saj, project_name: proj.project_name, client_customer: proj.client_customer, region: proj.region,
      city: proj.city, building_type: proj.building_type, remarks: proj.remarks,
      units: unitSpecs, documents: docs, components: compList
    });
  }

  async function routeComponents(q) {
    const db = await readDb();
    const qStr = trim(q.get('q'));
    const cat = trim(q.get('category'));
    const hasSap = q.get('has_sap');
    const compById = new Map(db.components.map((c) => [str(c.id).trim(), c]));

    const usagesBy = new Map();
    db.project_components.forEach((pc) => {
      const k = str(pc.component_id).trim();
      if (!usagesBy.has(k)) usagesBy.set(k, []);
      usagesBy.get(k).push('SAJ ' + str(pc.saj) + ' (' + str(pc.unit_label) + ')');
    });
    const subsBy = new Map();
    db.substitutes.forEach((s) => {
      const k = str(s.original_component_id).trim();
      if (!subsBy.has(k)) subsBy.set(k, []);
      subsBy.get(k).push(s);
    });
    const mediaCount = new Map();
    db.media.forEach((m) => {
      if (ci(m.entity_type, 'component')) { const k = str(m.entity_id).trim(); mediaCount.set(k, (mediaCount.get(k) || 0) + 1); }
    });

    const results = [];
    for (const c of db.components) {
      if (cat && cat !== 'All' && !ci(c.category, cat)) continue;
      const sapHas = !!(c.sap_number && trim(c.sap_number) !== '');
      if (hasSap === 'false' && sapHas) continue;
      if (hasSap === 'true' && !sapHas) continue;

      if (qStr) {
        const fields = ['material_name', 'oem_part_number', 'sap_number', 'category', 'assembly_dwg', 'parent_assembly_dwg', 'datasheet_code', 'model_type', 'item_no'].map((f) => safeStr(c, f));
        const stemF = ['oem_part_number', 'assembly_dwg', 'parent_assembly_dwg'].map((f) => safeStr(c, f));
        if (!global.UDHSearch.test(qStr, fields, stemF)) continue;
      }

      const key = str(c.id).trim();
      const usages = usagesBy.get(key) || [];
      const subsList = [];
      for (const s of subsBy.get(key) || []) {
        const sc = compById.get(str(s.substitute_component_id).trim());
        if (sc) subsList.push({
          sub_id: sc.id, sub_material_name: sc.material_name, sub_part_number: sc.oem_part_number, sub_sap_number: sc.sap_number,
          sub_source: s.reference_source, relation_type: s.relation_type
        });
      }
      const firstSub = subsList[0] || null;
      results.push({
        component_id: c.id, category: c.category, material_name: c.material_name, oem_part_number: c.oem_part_number,
        sap_number: c.sap_number, base_price: c.base_price, currency: c.currency,
        specifications: safeStr(c, 'specifications'),
        ...compFields(c),
        sub_material_name: firstSub ? firstSub.sub_material_name : '',
        sub_part_number: firstSub ? firstSub.sub_part_number : '',
        sub_sap_number: firstSub ? firstSub.sub_sap_number : '',
        all_substitutes: subsList,
        used_in_text: usages.join(', '),
        saj: usages.length ? usages[0].replace(/SAJ\s*(\S+).*/i, '$1') : '',
        unit_label: 'All',
        media_count: mediaCount.get(key) || 0
      });
    }
    return ok({ count: results.length, components: results });
  }

  /** Every project row that uses a part, with the project name. */
  function usagesOf(db, compId) {
    return db.project_components.filter((pc) => idEq(pc.component_id, compId)).map((pc) => {
      const pr = db.projects.find((x) => ci(trim(x.saj), trim(pc.saj)));
      return { project_component_id: pc.id, saj: pc.saj, unit_label: pc.unit_label, quantity: pc.quantity, notes: pc.notes, project_name: pr ? (pr.project_name || '') : '' };
    });
  }

  async function routeComponentDetail(idStr) {
    const id = parseInt(trim(idStr), 10);
    if (Number.isNaN(id)) return notFound('Invalid component id');
    const db = await readDb();
    const c = findComponent(db, id);
    if (!c) return notFound('Component not found');
    const media = db.media.filter((m) => ci(m.entity_type, 'component') && idEq(m.entity_id, id));
    const subs = [];
    for (const s of db.substitutes) {
      if (!idEq(s.original_component_id, id)) continue;
      const sc = findComponent(db, s.substitute_component_id);
      if (sc) subs.push({
        sub_id: sc.id, material_name: sc.material_name, oem_part_number: sc.oem_part_number, sap_number: sc.sap_number,
        reference_source: s.reference_source, relation_type: s.relation_type, notes: s.modification_notes
      });
    }
    return ok({
      id: c.id, category: c.category, material_name: c.material_name, oem_part_number: c.oem_part_number,
      sap_number: c.sap_number, base_price: c.base_price, currency: c.currency, specifications: c.specifications,
      ...compFields(c), media, substitutes: subs, usages: usagesOf(db, id), project_pdfs: projectPdfsOf(db, c)
    });
  }

  async function routeSaveProjectComponent(p) {
    return withLock(async () => {
      const db = await readDb();

      // "Assign SAP" from the table only sends component_id + sap_number: update that part in place.
      if (truthy(p.component_id) && !truthy(p.material_name) && !truthy(p.oem_part_number)) {
        const c = findComponent(db, p.component_id);
        if (!c) return notFound('Component not found');
        if (truthy(p.sap_number)) {
          const other = db.components.find((x) => !idEq(x.id, c.id) && sameSap(x.sap_number, p.sap_number));
          if (other && !p.allow_duplicate) return duplicateReply(other);
          c.sap_number = trim(p.sap_number);
        }
        await writeDb(db);
        return ok({ status: 'ok', message: 'Saved successfully', component_id: c.id, project_component_id: null });
      }

      const cleanSaj = truthy(p.saj) ? cleanSajKey(p.saj) : 'GENERAL';
      const unitLabel = truthy(p.unit_label) ? p.unit_label : 'All';
      const matName = truthy(p.material_name) ? trim(p.material_name) : '';
      const partNo = truthy(p.oem_part_number) ? trim(p.oem_part_number) : '';
      const sapNo = truthy(p.sap_number) ? trim(p.sap_number) : '';
      const category = truthy(p.category) ? p.category : 'Elevator Spare';

      let existing = null;
      for (const c of db.components) {
        if (sapNo && sameSap(c.sap_number, sapNo)) { existing = c; break; }
        if (partNo && global.UDHSearch.sameCode(c.oem_part_number, partNo)) { existing = c; break; }   // ignores dashes/spaces/case
        if (matName && ci(c.material_name, matName) && ci(c.oem_part_number, partNo)) { existing = c; break; }
      }

      let compId;
      const notices = [];                              // anything typed that was not used is reported, never dropped silently
      const hasPrice = (v) => v !== null && v !== undefined && v !== '' && Number(v) > 0;
      if (existing) {
        compId = existing.id;
        if (sapNo && !existing.sap_number) existing.sap_number = sapNo;
        else if (sapNo && !sameSap(existing.sap_number, sapNo)) notices.push('This part already has SAP# ' + existing.sap_number + '. The SAP# you typed (' + sapNo + ') was not used.');
        if (hasPrice(p.base_price)) {
          if (!hasPrice(existing.base_price)) existing.base_price = p.base_price;
          else if (Number(existing.base_price) !== Number(p.base_price)) notices.push('This part already has a price of ' + existing.base_price + '. The price you typed (' + p.base_price + ') was not used.');
        }
      } else {
        compId = maxId(db.components) + 1;
        db.components.push({
          id: compId, category, material_name: matName, oem_part_number: partNo, sap_number: sapNo,
          base_price: p.base_price === undefined ? null : p.base_price, currency: 'SAR',
          specifications: p.notes === undefined ? null : p.notes
        });
      }

      let qty = 1;
      if (truthy(p.quantity)) { const n = Math.round(Number(p.quantity)); qty = Number.isFinite(n) ? n : 1; }
      const pcId = maxId(db.project_components) + 1;
      db.project_components.push({
        id: pcId, saj: cleanSaj, unit_label: unitLabel, component_id: compId, quantity: qty,
        notes: p.notes === undefined ? null : p.notes
      });

      const addSub = (sMat, sPart, sSap, price, notes, relType, source, defaultSpec) => {
        const label = sPart || sSap || sMat;
        const old = db.components.find((c) => sameSap(c.sap_number, sSap) || global.UDHSearch.sameCode(c.oem_part_number, sPart)
          || (!sPart && !sSap && ci(c.material_name, sMat) && !trim(c.oem_part_number) && !trim(c.sap_number)));
        if (old) {                                     // already in the catalog: link it, don't add a second copy
          if (idEq(old.id, compId)) { notices.push('Substitute ' + label + ' is the same part, so it was not linked.'); return; }
          if (db.substitutes.some((e) => idEq(e.original_component_id, compId) && idEq(e.substitute_component_id, old.id))) { notices.push('Substitute ' + label + ' was already linked.'); return; }
          if (reachable(db, old.id, compId)) { notices.push('Substitute ' + label + ' was not linked: its own alternatives already lead back to this part.'); return; }
          if (hasPrice(price) && !hasPrice(old.base_price)) old.base_price = price;
        }
        const subId = old ? old.id : maxId(db.components) + 1;
        if (!old) db.components.push({
          id: subId, category, material_name: sMat || (matName + ' (SUB)'), oem_part_number: sPart, sap_number: sSap,
          base_price: price === undefined ? null : price, currency: 'SAR', specifications: notes ? str(notes) : defaultSpec
        });
        db.substitutes.push({
          original_component_id: compId, substitute_component_id: subId,
          relation_type: relType, reference_source: source, modification_notes: notes ? str(notes) : ''
        });
      };

      if (Array.isArray(p.substitutes) && p.substitutes.length) {
        for (const s of p.substitutes) {
          const sMat = truthy(s.sub_material_name) ? trim(s.sub_material_name) : '';
          const sPart = truthy(s.sub_part_number) ? trim(s.sub_part_number) : '';
          const sSap = truthy(s.sub_sap_number) ? trim(s.sub_sap_number) : '';
          if (sMat || sPart || sSap) {
            addSub(sMat, sPart, sSap, s.sub_price, s.notes,
              truthy(s.relation_type) ? str(s.relation_type) : 'Approved Equivalent',
              truthy(s.sub_source) ? str(s.sub_source) : 'SPARQS / Standard', 'Substitute for ' + matName);
          }
        }
      } else if (truthy(p.sub_material_name) || truthy(p.sub_part_number) || truthy(p.sub_sap_number)) {
        addSub(truthy(p.sub_material_name) ? str(p.sub_material_name) : '', truthy(p.sub_part_number) ? str(p.sub_part_number) : '',
          truthy(p.sub_sap_number) ? str(p.sub_sap_number) : '', p.sub_price, null,
          'Approved Equivalent', truthy(p.sub_source) ? str(p.sub_source) : 'SPARQS / Standard', 'Substitute for ' + matName);
      }

      await writeDb(db);
      return ok({ status: 'ok', message: 'Saved successfully', component_id: compId, project_component_id: pcId, notices });
    });
  }

  async function routeDeleteProjectComponent(idStr) {
    const target = parseInt(trim(idStr), 10);
    return withLock(async () => {
      const db = await readDb();
      db.project_components = db.project_components.filter((pc) => !idEq(pc.id, target));
      await writeDb(db);
      return ok({ status: 'ok', message: 'Deleted' });
    });
  }

  async function routeSaveProject(p) {
    return withLock(async () => {
      const db = await readDb();
      const cleanSaj = cleanSajKey(p.saj);
      if (!cleanSaj) return badRequest('Enter an SAJ number.');
      const pName = truthy(p.project_name) ? p.project_name : 'Project ' + cleanSaj;
      const found = db.projects.find((x) => ci(x.saj, cleanSaj));
      if (found && !p.update) {
        return { status: 409, json: { status: 'exists', saj: found.saj, project_name: found.project_name, message: 'SAJ ' + found.saj + ' already exists: ' + (found.project_name || '(no name)') + '.' } };
      }
      if (found) {                                     // only what was filled in changes; blanks never erase anything
        ['project_name', 'client_customer', 'city', 'remarks'].forEach((k) => { if (truthy(p[k])) found[k] = p[k]; });
      } else {
        db.projects.push({
          saj: cleanSaj, project_name: pName, client_customer: p.client_customer === undefined ? null : p.client_customer,
          city: p.city === undefined ? null : p.city, remarks: p.remarks === undefined ? null : p.remarks
        });
      }
      await writeDb(db);
      return ok({ status: 'ok', saj: cleanSaj });
    });
  }

  async function routeSaveUnits(p) {
    return withLock(async () => {
      const db = await readDb();
      const cleanSaj = truthy(p.saj) ? cleanSajKey(p.saj) : '';
      const proj = db.projects.find((x) => trim(x.saj).toUpperCase() === cleanSaj);
      if (!proj) return notFound('Project not found');
      if (!Array.isArray(proj.units)) proj.units = proj.units ? [proj.units] : [];
      if (truthy(p.unit_label)) {
        const lbl = trim(p.unit_label);
        const u = proj.units.find((x) => trim(x.unit_label).toLowerCase() === lbl.toLowerCase());
        const t = (k) => trim(p[k]);
        if (u) {
          ['elevator_type', 'capacity', 'speed', 'drive_model', 'controller_model', 'floors', 'door_type'].forEach((k) => { if (p[k] !== null && p[k] !== undefined) u[k] = t(k); });   // an emptied field is saved as empty
          if (p.notes !== null && p.notes !== undefined) u.notes = t('notes');
        } else {
          // "1", "01" and "Unit 1" are the same unit: don't create a second card for it
          const clash = proj.units.find((x) => unitKey(x.unit_label) === unitKey(lbl));
          if (clash) return badRequest('Unit "' + clash.unit_label + '" already exists and means the same unit as "' + lbl + '". Use Edit Specifications on that card instead.');
          proj.units.push({
            unit_label: lbl,
            elevator_type: truthy(p.elevator_type) ? t('elevator_type') : '',
            capacity: truthy(p.capacity) ? t('capacity') : '',
            speed: truthy(p.speed) ? t('speed') : '',
            drive_model: truthy(p.drive_model) ? t('drive_model') : '',
            controller_model: truthy(p.controller_model) ? t('controller_model') : '',
            floors: truthy(p.floors) ? t('floors') : '',
            door_type: truthy(p.door_type) ? t('door_type') : '',
            notes: truthy(p.notes) ? t('notes') : ''
          });
        }
      } else if (truthy(p.units)) {
        proj.units = p.units;
      }
      await writeDb(db);
      return ok({ status: 'ok', message: 'Unit specifications saved successfully' });
    });
  }

  /** Removes only the unit's specification card. Parts already logged for the project are NOT touched. */
  async function routeDeleteUnit(p) {
    return withLock(async () => {
      const db = await readDb();
      const cleanSaj = trim(p.saj).toUpperCase();
      const proj = db.projects.find((x) => trim(x.saj).toUpperCase() === cleanSaj);
      if (!proj) return notFound('Project not found');
      const lbl = trim(p.unit_label).toLowerCase();
      const before = Array.isArray(proj.units) ? proj.units.length : 0;
      proj.units = (Array.isArray(proj.units) ? proj.units : []).filter((x) => trim(x.unit_label).toLowerCase() !== lbl);
      if (proj.units.length === before) return notFound('Unit specification not found');
      await writeDb(db);
      return ok({ status: 'ok', message: 'Unit specification removed' });
    });
  }

  function dataUrlToBytes(dataUrl) {
    const comma = dataUrl.indexOf(',');
    const head = dataUrl.slice(0, comma);
    const bin = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const m = head.match(/^data:([^;,]+)/i);
    return { bytes, mime: m ? m[1] : '' };
  }

  async function routeUpload(p) {
    const dataUrl = str(p.dataUrl);
    if (!dataUrl.startsWith('data:')) return ok({ status: 'error', message: 'Invalid upload data' }, 400);
    return withLock(async () => {
      const fileName = truthy(p.file_name) ? str(p.file_name) : 'document.pdf';
      const entityType = truthy(p.entity_type) ? p.entity_type : 'component';
      const cleanSaj = truthy(p.saj) ? cleanSajKey(p.saj) : '';
      const unitTag = truthy(p.unit_tag) ? p.unit_tag : 'All Units Combined';
      const isPdf = fileName.toLowerCase().endsWith('.pdf');
      const category = truthy(p.category) ? p.category : (isPdf ? 'As-Built PDF' : 'Photo');
      const caption = truthy(p.caption) ? p.caption : '';
      const asProject = entityType === 'project' || !!cleanSaj;

      const { bytes, mime } = dataUrlToBytes(dataUrl);
      const ticks = (BigInt(Date.now()) * 10000n + 621355968000000000n).toString();
      const prefix = asProject ? 'doc_saj_' + cleanSaj + '_' : 'att_comp_' + str(p.entity_id) + '_';
      const safeName = prefix + ticks + '_' + fileName.replace(/[^a-zA-Z0-9_\-.]/g, '_');
      const fh = await S.mediaDir.getFileHandle(safeName, { create: true });
      const w = await fh.createWritable();
      await w.write(bytes);
      await w.close();

      const db = await readDb();
      const entry = {
        id: maxId(db.media) + 1,
        entity_type: asProject ? 'project' : 'component',
        entity_id: asProject ? cleanSaj : parseInt(p.entity_id, 10),
        saj: cleanSaj ? cleanSaj : null,
        unit_tag: unitTag, category, file_name: fileName, file_path: 'media/' + safeName, file_size: bytes.length,
        mime_type: isPdf ? 'application/pdf' : (/^image\//i.test(mime) ? mime : 'image/png'),
        caption, created_at: localStamp()
      };
      const pg = parsePage(p.open_page);
      if (pg) entry.open_page = pg;
      db.media.push(entry);
      try { await writeDb(db); } catch (e) {
        try { await S.mediaDir.removeEntry(safeName); } catch (x) { /* leave it */ }
        throw e;
      }
      return ok({ status: 'ok', message: 'Uploaded', media_id: entry.id, file_path: entry.file_path, file_name: entry.file_name, file_size: entry.file_size });
    });
  }

  /** All photos attached to parts, with the part's details (one read for the whole gallery). */
  async function routeMediaList() {
    const db = await readDb();
    const byId = new Map(db.components.map((c) => [str(c.id).trim(), c]));
    const media = [];
    db.media.forEach((m) => {
      const c = ci(m.entity_type, 'component') ? byId.get(str(m.entity_id).trim()) : null;
      if (c) media.push({ ...m, component_id: c.id, material_name: c.material_name, oem_part_number: c.oem_part_number, sap_number: c.sap_number });
    });
    return ok({ count: media.length, media });
  }

  // ---------- PDF viewer: which file, which part, and the user's own highlights ----------
  // Highlights live on the part: component.pdf_marks = [{file, page, x, y, w, h}], x..h as fractions of the page. PDFs are never changed.
  const markFor = (c, file) => (c && Array.isArray(c.pdf_marks) ? c.pdf_marks : []).find((m) => m.file === file) || null;
  async function routePdfContext(q) {
    const db = await readDb();
    const part = q.get('part') ? findComponent(db, q.get('part')) : null;
    if (q.get('part') && !part) return notFound('This part is no longer in the database.');
    let file, title, page, docId = null, fileOf = null, ids;
    if (q.get('doc')) {
      const m = db.media.find((x) => idEq(x.id, q.get('doc')));
      if (!m) return notFound('This document is no longer in the database.');
      file = m.file_path; title = m.file_name; page = parsePage(m.open_page); docId = m.id;
      const saj = trim(m.saj || m.entity_id);
      ids = new Set(db.project_components.filter((pc) => ci(trim(pc.saj), saj)).map((pc) => str(pc.component_id).trim()));
    } else {
      const owner = q.get('file_of') ? findComponent(db, q.get('file_of')) : part;      // the part whose datasheet is open
      if (!owner || !trim(owner.datasheet_path)) return notFound('This part has no linked datasheet.');
      file = owner.datasheet_path; title = owner.datasheet_code || file.split('/').pop(); fileOf = owner.id;
      page = part && part.datasheet_path === file ? parsePage(part.datasheet_page) : null;
      ids = new Set(db.components.filter((c) => c.datasheet_path === file).map((c) => str(c.id).trim()));
    }
    const brief = (c) => ({ component_id: c.id, material_name: c.material_name || '', oem_part_number: c.oem_part_number || '', sap_number: c.sap_number || '', marked: !!markFor(c, file) });
    return ok({
      file, title, page, doc_id: docId, file_of: fileOf, mark: markFor(part, file),
      part: part ? { ...brief(part), assembly_dwg: safeStr(part, 'assembly_dwg') } : null,
      parts: db.components.filter((c) => ids.has(str(c.id).trim())).map(brief)
    });
  }
  /** Save (or, with box null, remove) the user's highlight of one part in one PDF. */
  async function routePdfMark(p) {
    return withLock(async () => {
      const db = await readDb();
      const c = findComponent(db, p.component_id);
      if (!c) return notFound('This part is no longer in the database.');
      if (!trim(p.file)) return badRequest('No PDF was given.');
      const rest = (Array.isArray(c.pdf_marks) ? c.pdf_marks : []).filter((m) => m.file !== p.file);
      if (p.box) {
        const page = parsePage(p.page); const v = ['x', 'y', 'w', 'h'].map((k) => Number(p.box[k]));
        if (!page || v.some((n) => !Number.isFinite(n) || n < 0 || n > 1) || !v[2] || !v[3]) return badRequest('The highlight is not valid.');
        const [x, y, w, h] = v.map((n) => Math.round(n * 1e5) / 1e5);
        rest.push({ file: p.file, page, x, y, w, h });
      }
      if (rest.length) c.pdf_marks = rest; else delete c.pdf_marks;
      await writeDb(db);
      return ok({ status: 'ok', message: p.box ? 'Highlight saved' : 'Highlight removed' });
    });
  }
  /** As-Built PDFs of the projects a part is used in. */
  function projectPdfsOf(db, c) {
    const sajs = new Set(usagesOf(db, c.id).map((u) => trim(u.saj).toUpperCase()));
    return db.media.filter((m) => /\.pdf$/i.test(str(m.file_path)) && !ci(m.entity_type, 'component') && sajs.has(trim(m.saj || m.entity_id).toUpperCase()))
      .map((m) => ({ id: m.id, saj: m.saj || m.entity_id, file_name: m.file_name, unit_tag: m.unit_tag || '', marked: !!markFor(c, m.file_path) }));
  }

  async function routeDeleteMedia(idStr) {
    const target = parseInt(trim(idStr), 10);
    return withLock(async () => {
      const db = await readDb();
      let deletedPath = null;
      db.media = db.media.filter((m) => {
        if (idEq(m.id, target)) { deletedPath = m.file_path; return false; }
        return true;
      });
      await writeDb(db);
      if (deletedPath) {
        try {
          const loc = await resolveParent(deletedPath, false);
          if (loc) await loc.dir.removeEntry(loc.name);
          const cached = S.blobCache.get(deletedPath);
          if (cached) { URL.revokeObjectURL(cached); S.blobCache.delete(deletedPath); }
        } catch (e) { /* file already gone */ }
      }
      return ok({ status: 'ok', message: 'Deleted' });
    });
  }

  // Set or clear the optional "open at page" of an attached PDF
  async function routeUpdateMediaPage(idStr, p) {
    const target = parseInt(trim(idStr), 10);
    return withLock(async () => {
      const db = await readDb();
      const m = db.media.find((x) => idEq(x.id, target));
      if (!m) return notFound('Document not found');
      const pg = parsePage(p.open_page);
      if (pg) m.open_page = pg; else delete m.open_page;
      await writeDb(db);
      return ok({ status: 'ok', message: pg ? 'Page saved' : 'Page cleared', open_page: pg });
    });
  }

  // Set or clear the optional datasheet page of a part (opens the linked datasheet PDF at that page)
  // ---------- Change which datasheet PDF a part (or a whole drawing number) is linked to ----------
  const DS_DIR = 'media/datasheets';
  const drawingKey = (v) => global.UDHSearch.norm(v);
  const drawingStem = (v) => drawingKey(v).replace(/^[A-Z]{1,2}(?=\d{3}[A-Z]\d{3})/, '');          // YA118A708 -> 118A708
  const sameDrawing = (db, part) => {
    const k = drawingKey(part.assembly_dwg);
    return k ? db.components.filter((c) => drawingKey(c.assembly_dwg) === k) : [part];
  };
  async function fileExists(rel) {
    const loc = await resolveParent(rel, false);
    if (!loc) return false;
    try { await loc.dir.getFileHandle(loc.name); return true; } catch (e) { return false; }
  }
  /** The part, the PDFs it could be linked to (only files that are really in the folder), and what its drawing's parts use now. */
  async function routeDatasheetChoices(q) {
    const db = await readDb();
    const part = findComponent(db, q.get('part'));
    if (!part) return notFound('This part is no longer in the database.');
    const now = safeStr(part, 'datasheet_path'); const paths = new Set();
    const loc = await resolveParent(DS_DIR + '/x', false);
    if (loc) for await (const [name, h] of loc.dir.entries()) if (h.kind === 'file' && /\.pdf$/i.test(name)) paths.add(DS_DIR + '/' + name);
    if (now && !paths.has(now) && await fileExists(now)) paths.add(now);
    const known = new Map(db.datasheets.map((d) => [str(d.file_path), d]));
    const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(str);
    const stem = drawingStem(part.assembly_dwg);
    const covers = (d) => !!stem && (arr(d.dwg_stems).some((x) => drawingKey(x) === stem) || arr(d.assembly_dwgs).some((x) => drawingStem(x) === stem));
    const files = Array.from(paths).map((p) => {
      const d = known.get(p) || {}; const drawings = arr(d.assembly_dwgs);
      return {
        file_path: p, doc_code: safeStr(d, 'doc_code') || p.split('/').pop().replace(/\.pdf$/i, ''), title: safeStr(d, 'title'), drawings, current: p === now,
        lists_drawing: covers(d)
      };
    }).sort((a, b) => b.current - a.current || b.lists_drawing - a.lists_drawing || a.doc_code.localeCompare(b.doc_code, undefined, { numeric: true }));
    const group = sameDrawing(db, part);
    return ok({
      part: { component_id: part.id, material_name: safeStr(part, 'material_name'), oem_part_number: safeStr(part, 'oem_part_number'), assembly_dwg: safeStr(part, 'assembly_dwg'), datasheet_code: safeStr(part, 'datasheet_code'), datasheet_path: now },
      files, not_in_folder: db.datasheets.filter((d) => covers(d) && !paths.has(str(d.file_path))).map((d) => safeStr(d, 'file_name') || safeStr(d, 'doc_code')),
      drawing_paths: group.map((c) => safeStr(c, 'datasheet_path')), has_page: group.some((c) => parsePage(c.datasheet_page))
    });
  }
  /** Puts an uploaded PDF in media/datasheets. Never overwrites: the same file is reused, a different one with the same name gets "_2". */
  async function storeDatasheet(up) {
    const { bytes } = dataUrlToBytes(str(up.dataUrl));
    if (!new TextDecoder('latin1').decode(bytes.slice(0, 1024)).includes('%PDF')) throw new Error('This file is not a PDF.');
    const base = str(up.file_name).split(/[\\/]/).pop().replace(/\.pdf$/i, '').replace(/[^\p{L}\p{N}_\-.()]+/gu, '_').replace(/^[._]+/, '') || 'datasheet';
    const { dir } = await resolveParent(DS_DIR + '/x', true);
    for (let i = 1; ; i++) {
      const name = base + (i > 1 ? '_' + i : '') + '.pdf'; let old = null;
      try { old = await (await dir.getFileHandle(name)).getFile(); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
      if (old) {
        const b = old.size === bytes.length ? new Uint8Array(await old.arrayBuffer()) : null;
        if (b && b.every((v, k) => v === bytes[k])) return { path: DS_DIR + '/' + name, name, size: bytes.length, undo: async () => {} };
        continue;
      }
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(bytes); await w.close();
      return { path: DS_DIR + '/' + name, name, size: bytes.length, undo: async () => { try { await dir.removeEntry(name); } catch (e) { /* leave it */ } } };
    }
  }
  /** {component_id, scope: 'part'|'drawing', file_path: path or '' to remove, upload?: {file_name, dataUrl}} */
  async function routeChangeDatasheet(p) {
    return withLock(async () => {
      const db = await readDb();
      const part = findComponent(db, p.component_id);
      if (!part) return notFound('This part is no longer in the database.');
      let path = trim(p.file_path), added = null;
      if (p.upload) {
        try { added = await storeDatasheet(p.upload); } catch (e) { return badRequest(e.message || 'The PDF could not be stored.'); }
        path = added.path;
      } else if (path && (!/^media\//.test(path) || !/\.pdf$/i.test(path) || path.includes('..') || !(await fileExists(path)))) return notFound('That PDF is not in your data folder.');
      let sheet = path ? db.datasheets.find((d) => str(d.file_path) === path) : null;
      if (path && !sheet) {
        const name = path.split('/').pop();
        sheet = { doc_code: name.replace(/\.pdf$/i, ''), file_name: name, file_path: path, file_size: added ? added.size : null, factory: '', series_key: '', item_nos: [], title: '', revision: '', assembly_dwgs: [], dwg_stems: [], model_types: [] };
        db.datasheets.push(sheet);
      }
      const list = (p.scope === 'drawing' ? sameDrawing(db, part) : [part]).filter((c) => safeStr(c, 'datasheet_path') !== path);
      list.forEach((c) => {
        c.datasheet_path = path; c.datasheet_code = path ? safeStr(sheet, 'doc_code') : '';
        delete c.datasheet_page;                         // a page number of the old PDF means nothing in the new one
      });
      if (list.length) {
        try { await writeDb(db); } catch (e) { if (added) await added.undo(); throw e; }
      }
      const n = list.length + (list.length === 1 ? ' part' : ' parts');
      return ok({ status: 'ok', changed: list.length, datasheet_path: path, message: path ? n + ' now linked to ' + safeStr(sheet, 'doc_code') : 'Datasheet removed from ' + n });
    });
  }

  async function routeSetDatasheetPage(p) {
    return withLock(async () => {
      const db = await readDb();
      const c = findComponent(db, p.component_id);
      if (!c) return notFound('Component not found');
      const pg = parsePage(p.datasheet_page);
      if (pg) c.datasheet_page = pg; else delete c.datasheet_page;
      await writeDb(db);
      return ok({ status: 'ok', message: pg ? 'Page saved' : 'Page cleared', datasheet_page: pg });
    });
  }

  async function routeDatasheets(q) {
    const db = await readDb();
    const qStr = trim(q.get('q'));
    const list = (v) => (Array.isArray(v) ? v : (v === null || v === undefined ? [] : [v])).map((x) => str(x));
    const out = [];
    for (const ds of db.datasheets) {
      if (qStr) {
        const dwgs = list(ds.assembly_dwgs).concat(list(ds.dwg_stems));
        const fields = ['doc_code', 'title', 'factory'].map((f) => safeStr(ds, f)).concat(dwgs, list(ds.model_types), list(ds.item_nos));
        if (!global.UDHSearch.test(qStr, fields, dwgs)) continue;
      }
      out.push(ds);
    }
    return ok({ count: out.length, datasheets: out });
  }

  // ---------- Duplicate guard ----------
  const sameSap = (a, b) => { const x = trim(a), y = trim(b); return x !== '' && y !== '' && x.toLowerCase() === y.toLowerCase(); };
  function usedInList(db, compId) {
    return db.project_components.filter((pc) => idEq(pc.component_id, compId)).map((pc) => ({ saj: pc.saj, unit_label: pc.unit_label }));
  }
  function dupBrief(db, c, reasons) {
    return {
      component_id: c.id, material_name: c.material_name || '', oem_part_number: c.oem_part_number || '', sap_number: c.sap_number || '',
      reasons, used_in: usedInList(db, c.id),
      alt_count: db.substitutes.filter((e) => idEq(e.original_component_id, c.id)).length
    };
  }
  /** Parts that already exist for this part #/SAP#.  same = identical ignoring dashes/spaces/case;  similar = only the 2-letter family prefix differs. */
  function findDuplicates(db, pn, sap, excludeId) {
    const same = [], similar = [];
    for (const c of db.components) {
      if (excludeId !== undefined && excludeId !== null && excludeId !== '' && idEq(c.id, excludeId)) continue;
      const reasons = [];
      if (global.UDHSearch.sameCode(pn, c.oem_part_number)) reasons.push('Same part #');
      if (sameSap(sap, c.sap_number)) reasons.push('Same SAP#');
      if (reasons.length) { same.push(dupBrief(db, c, reasons)); continue; }
      if (global.UDHSearch.similarCode(pn, c.oem_part_number)) similar.push(dupBrief(db, c, ['Similar part # (only the first 1-2 characters differ)']));
    }
    return { same, similar: similar.slice(0, 8) };
  }
  async function routeCheckPart(q) {
    const db = await readDb();
    const pn = trim(q.get('pn')), sap = trim(q.get('sap'));
    if (!pn && !sap) return ok({ same: [], similar: [] });
    return ok(findDuplicates(db, pn, sap, q.get('exclude')));
  }
  /** Groups of parts that look like the same part entered more than once (same part # ignoring punctuation, or same SAP#). */
  async function routeDuplicateGroups() {
    const db = await readDb();
    const byPn = new Map(), bySap = new Map();
    for (const c of db.components) {
      const k = global.UDHSearch.norm(c.oem_part_number);
      if (k.length >= 3) { if (!byPn.has(k)) byPn.set(k, []); byPn.get(k).push(c); }
      const sp = trim(c.sap_number).toLowerCase();
      if (sp) { if (!bySap.has(sp)) bySap.set(sp, []); bySap.get(sp).push(c); }
    }
    const seen = new Set(), groups = [];
    const add = (kind, key, list) => {
      if (list.length < 2) return;
      const ids = list.map((c) => str(c.id)).sort().join(',');
      if (seen.has(ids)) return; seen.add(ids);
      groups.push({ kind, key, parts: list.map((c) => dupBrief(db, c, [])) });
    };
    byPn.forEach((l, k) => add('Same part #', l[0].oem_part_number, l));
    bySap.forEach((l, k) => add('Same SAP#', l[0].sap_number, l));
    groups.sort((a, b) => b.parts.length - a.parts.length);
    return ok({ count: groups.length, groups });
  }

  // ---------- Parts & Alternatives (a one-way "web": A -> B, C ; B -> D ; D -> E ...) ----------
  const badRequest = (msg) => ({ status: 400, json: { status: 'error', message: msg } });
  const partBrief = (c) => ({
    id: c.id, material_name: c.material_name || '', oem_part_number: c.oem_part_number || '',
    sap_number: c.sap_number || '', category: c.category || ''
  });

  // Is `target` reachable by following original -> substitute links starting at `start`?
  function reachable(db, start, target) {
    const seen = new Set(); const stack = [str(start).trim()]; const goal = str(target).trim();
    while (stack.length) {
      const cur = stack.pop();
      if (cur === goal) return true;
      if (seen.has(cur)) continue; seen.add(cur);
      for (const e of db.substitutes) if (str(e.original_component_id).trim() === cur) stack.push(str(e.substitute_component_id).trim());
    }
    return false;
  }

  async function routeLineage(idStr) {
    const id = parseInt(trim(idStr), 10);
    if (Number.isNaN(id)) return notFound('Invalid component id');
    const db = await readDb();
    const root = findComponent(db, id);
    if (!root) return notFound('Component not found');
    const MAX_DEPTH = 15, MAX_NODES = 400; let nodes = 0;
    const edgeInfo = (e) => ({ relation_type: e.relation_type || '', notes: e.modification_notes || '', reference_source: e.reference_source || '' });

    const walk = (compId, forward, path) => {
      const out = [];
      for (const e of db.substitutes) {
        const from = forward ? e.original_component_id : e.substitute_component_id;
        const to = forward ? e.substitute_component_id : e.original_component_id;
        if (!idEq(from, compId)) continue;
        const c = findComponent(db, to); if (!c) continue;
        const key = str(c.id).trim();
        const node = { part: partBrief(c), edge: edgeInfo(e), edge_from: forward ? compId : c.id, edge_to: forward ? c.id : compId, children: [] };
        if (++nodes > MAX_NODES || path.includes(key) || path.length >= MAX_DEPTH) { node.truncated = true; out.push(node); continue; }
        node.children = walk(c.id, forward, path.concat(key));
        out.push(node);
      }
      return out;
    };

    const rootKey = str(root.id).trim();
    const used_in = usagesOf(db, root.id);
    return ok({
      part: partBrief(root), successors: walk(root.id, true, [rootKey]), predecessors: walk(root.id, false, [rootKey]), used_in
    });
  }

  async function routeLinkSubstitute(p) {
    return withLock(async () => {
      const db = await readDb();
      const orig = findComponent(db, p.original_component_id);
      if (!orig) return notFound('Original part not found');

      let sub = null; let created = false;
      if (truthy(p.substitute_component_id)) {
        sub = findComponent(db, p.substitute_component_id);
        if (!sub) return notFound('Alternative part not found');
      } else if (p.new_part && typeof p.new_part === 'object') {
        const np = p.new_part;
        const name = truthy(np.material_name) ? trim(np.material_name) : '';
        const pn = truthy(np.oem_part_number) ? trim(np.oem_part_number) : '';
        const sap = truthy(np.sap_number) ? trim(np.sap_number) : '';
        if (!name && !pn && !sap) return badRequest('Enter a name, part number or SAP# for the new part.');
        sub = db.components.find((c) => sameSap(c.sap_number, sap) || global.UDHSearch.sameCode(c.oem_part_number, pn)) || null;   // reuse if it already exists
        if (!sub) {
          sub = {
            id: maxId(db.components) + 1, category: truthy(np.category) ? trim(np.category) : 'Elevator Spare',
            material_name: name || (orig.material_name + ' (ALT)'), oem_part_number: pn, sap_number: sap,
            base_price: null, currency: 'SAR', specifications: null
          };
          db.components.push(sub); created = true;
        }
      } else return badRequest('Choose an existing part or enter a new one.');

      if (idEq(orig.id, sub.id)) return badRequest('A part cannot be its own alternative.');
      if (db.substitutes.some((e) => idEq(e.original_component_id, orig.id) && idEq(e.substitute_component_id, sub.id))) {
        return badRequest('This link already exists.');
      }
      if (reachable(db, sub.id, orig.id)) return badRequest('That would create a loop (the chain already leads back to the original part).');

      db.substitutes.push({
        original_component_id: orig.id, substitute_component_id: sub.id,
        relation_type: truthy(p.relation_type) ? str(p.relation_type) : 'Alternative',
        reference_source: truthy(p.reference_source) ? str(p.reference_source) : '',
        modification_notes: truthy(p.notes) ? str(p.notes) : ''
      });
      await writeDb(db);
      return ok({ status: 'ok', message: 'Linked', substitute_component_id: sub.id, created_new_part: created });
    });
  }

  async function routeUnlinkSubstitute(p) {
    return withLock(async () => {
      const db = await readDb();
      const before = db.substitutes.length;
      db.substitutes = db.substitutes.filter((e) => !(idEq(e.original_component_id, p.original_component_id) && idEq(e.substitute_component_id, p.substitute_component_id)));
      if (db.substitutes.length === before) return notFound('Link not found');
      await writeDb(db);
      return ok({ status: 'ok', message: 'Link removed' });
    });
  }

  async function routeUpdateSubstitute(p) {
    return withLock(async () => {
      const db = await readDb();
      const e = db.substitutes.find((x) => idEq(x.original_component_id, p.original_component_id) && idEq(x.substitute_component_id, p.substitute_component_id));
      if (!e) return notFound('Link not found');
      if (p.relation_type !== undefined) e.relation_type = str(p.relation_type);
      if (p.notes !== undefined) e.modification_notes = str(p.notes);
      if (p.reference_source !== undefined) e.reference_source = str(p.reference_source);
      await writeDb(db);
      return ok({ status: 'ok', message: 'Saved' });
    });
  }

  /** Edit an existing part; `row` (optional) also edits one project's unit, quantity and remarks. All or nothing. */
  async function routeUpdatePart(p) {
    return withLock(async () => {
      const db = await readDb();
      const c = findComponent(db, p.component_id);
      if (!c) return notFound('Part not found');
      const name = trim(p.material_name), pn = trim(p.oem_part_number), sap = trim(p.sap_number);
      if (!name) return badRequest('Enter a name for the part.');
      const price = trim(p.base_price) === '' ? null : Number(p.base_price);
      if (price !== null && !(price >= 0 && Number.isFinite(price))) return badRequest('The price must be a number of 0 or more.');
      let row = null, qty = 1;
      if (p.row) {
        row = db.project_components.find((x) => idEq(x.id, p.row.project_component_id) && idEq(x.component_id, c.id));
        if (!row) return notFound('This part is no longer in that project.');
        qty = Number(trim(p.row.quantity) || 1);
        if (!Number.isInteger(qty) || qty < 1) return badRequest('The quantity must be a whole number of 1 or more.');
      }
      if (!p.allow_duplicate) {                        // only when a number was changed into one that another part already has
        const dup = db.components.find((x) => !idEq(x.id, c.id)
          && ((!global.UDHSearch.sameCode(pn, c.oem_part_number) && global.UDHSearch.sameCode(pn, x.oem_part_number)) || (!sameSap(sap, c.sap_number) && sameSap(sap, x.sap_number))));
        if (dup) return duplicateReply(dup);
      }
      const set = (o, k, v) => { if (str(o[k]) !== str(v)) o[k] = v; };   // untouched fields keep their stored form
      set(c, 'material_name', name); set(c, 'oem_part_number', pn); set(c, 'sap_number', sap); set(c, 'base_price', price || null);
      if (truthy(p.category)) set(c, 'category', trim(p.category));
      set(c, 'specifications', str(p.specifications));
      if (row) { set(row, 'unit_label', trim(p.row.unit_label) || 'All'); set(row, 'quantity', qty); set(row, 'notes', str(p.row.notes)); }
      await writeDb(db);
      return ok({ status: 'ok', message: 'Saved', component_id: c.id });
    });
  }
  const duplicateReply = (x) => ({ status: 409, json: { status: 'duplicate', component_id: x.id, message: 'Another part already has this number: ' + (x.material_name || '(no name)') + ' (part # ' + (x.oem_part_number || '-') + ', SAP# ' + (x.sap_number || '-') + ').' } });

  async function routeCreatePart(p) {
    return withLock(async () => {
      const db = await readDb();
      const name = truthy(p.material_name) ? trim(p.material_name) : '';
      const pn = truthy(p.oem_part_number) ? trim(p.oem_part_number) : '';
      const sap = truthy(p.sap_number) ? trim(p.sap_number) : '';
      if (!name && !pn) return badRequest('Enter at least a part name or part number.');
      const dup = db.components.find((c) => sameSap(c.sap_number, sap) || global.UDHSearch.sameCode(c.oem_part_number, pn));
      if (dup) return ok({ status: 'exists', message: 'This part already exists in the catalog.', component_id: dup.id });
      const c = {
        id: maxId(db.components) + 1, category: truthy(p.category) ? trim(p.category) : 'Elevator Spare',
        material_name: name || pn, oem_part_number: pn, sap_number: sap, base_price: null, currency: 'SAR', specifications: null
      };
      db.components.push(c);
      await writeDb(db);
      return ok({ status: 'ok', message: 'Part added', component_id: c.id });
    });
  }


  async function handleApi(method, apiPath, query, body) {
    await readyPromise;
    const p = apiPath.replace(/\/+$/, '');
    if (p === '/api/heartbeat' || p === '/api/disconnect' || p === '/api/client-disconnect') return ok({ status: 'ok' });
    if (p === '/api/status') return routeStatus();
    if (p === '/api/projects' && method === 'GET') return routeProjectsList();
    if (p === '/api/projects' && method === 'POST') return routeSaveProject(body || {});
    if (p === '/api/projects/units' && method === 'POST') return routeSaveUnits(body || {});
    if (/^\/api\/projects\/.+\/units$/.test(p) && method === 'POST') {
      const b = body || {};
      if (!truthy(b.saj)) b.saj = decodeURIComponent(p.split('/')[3]);
      return routeSaveUnits(b);
    }
    if (p.startsWith('/api/projects/') && method === 'GET') return routeDossier(p.slice('/api/projects/'.length));
    if (p === '/api/components' && method === 'GET') return routeComponents(query);
    if (p === '/api/components/update' && method === 'POST') return routeUpdatePart(body || {});
    if (p.startsWith('/api/components/') && method === 'GET') return routeComponentDetail(p.slice('/api/components/'.length));
    if (p === '/api/project-components' && method === 'POST') return routeSaveProjectComponent(body || {});
    if (p.startsWith('/api/project-components/delete/') && method === 'POST') return routeDeleteProjectComponent(p.slice('/api/project-components/delete/'.length));
    if (p === '/api/pdf' && method === 'GET') return routePdfContext(query);
    if (p === '/api/pdf/mark' && method === 'POST') return routePdfMark(body || {});
    if (p === '/api/media' && method === 'GET') return routeMediaList();
    if (p === '/api/media/upload' && method === 'POST') return routeUpload(body || {});
    if (p.startsWith('/api/media/update/') && method === 'POST') return routeUpdateMediaPage(p.slice('/api/media/update/'.length), body || {});
    if (p === '/api/components/datasheet-page' && method === 'POST') return routeSetDatasheetPage(body || {});
    if (p.startsWith('/api/media/delete/') && method === 'POST') return routeDeleteMedia(p.slice('/api/media/delete/'.length));
    if (p === '/api/datasheets' && method === 'GET') return routeDatasheets(query);
    if (p === '/api/projects/units/delete' && method === 'POST') return routeDeleteUnit(body || {});
    if (p === '/api/parts/datasheet' && method === 'GET') return routeDatasheetChoices(query);
    if (p === '/api/parts/datasheet' && method === 'POST') return routeChangeDatasheet(body || {});
    if (p === '/api/parts/check' && method === 'GET') return routeCheckPart(query);
    if (p === '/api/parts/duplicates' && method === 'GET') return routeDuplicateGroups();
    if (p.startsWith('/api/lineage/') && method === 'GET') return routeLineage(p.slice('/api/lineage/'.length));
    if (p === '/api/substitutes/link' && method === 'POST') return routeLinkSubstitute(body || {});
    if (p === '/api/substitutes/unlink' && method === 'POST') return routeUnlinkSubstitute(body || {});
    if (p === '/api/substitutes/update' && method === 'POST') return routeUpdateSubstitute(body || {});
    if (p === '/api/parts/create' && method === 'POST') return routeCreatePart(body || {});
    return notFound('Unknown API route');
  }

  // The database file went missing or bad while the page was open: ask what to do, once.
  let recovering = false;
  async function recoverNow() {
    if (recovering) return;
    recovering = true;
    try {
      const res = await withLock(() => global.UDHBackup.check(S.dataDir));
      if (res.state !== 'good') await global.UDHBackup.askRecovery(S.dataDir, res, withLock, async () => { await pickFolder(); global.location.reload(); }, () => global.UDHBackup.save(S.dataDir, JSON.stringify(EMPTY_DB(), null, 2)));
      // A half-filled Add Part form must survive; the other pages just reload their data.
      if (!/add_part/.test(global.location.pathname)) global.location.reload();
    } finally { recovering = false; }
  }

  // ---------------------------------------------------------- fetch override
  if (NATIVE_FETCH) {
    global.fetch = async function (input, init) {
      let reqUrl = typeof input === 'string' ? input : (input && input.url) || String(input);
      let u = null;
      try { u = new URL(reqUrl, global.location.href); } catch (e) { u = null; }
      const idx = u ? u.pathname.indexOf('/api/') : -1;
      if (u && idx !== -1 && u.protocol === global.location.protocol && u.host === global.location.host) {
        const method = ((init && init.method) || (typeof input !== 'string' && input && input.method) || 'GET').toUpperCase();
        let body = null;
        const rawBody = init && init.body !== undefined ? init.body : null;
        if (typeof rawBody === 'string' && rawBody.length) { try { body = JSON.parse(rawBody); } catch (e) { body = null; } }
        let result;
        try {
          result = await handleApi(method, u.pathname.slice(idx), u.searchParams, body);
        } catch (e) {
          console.error('UDH backend error', e);
          result = { status: 500, json: { status: 'error', message: String((e && e.message) || e) } };
          if (e && e.udhDbProblem) recoverNow();
        }
        return new Response(JSON.stringify(result.json), { status: result.status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
      }
      return NATIVE_FETCH(input, init);
    };
  }

  // -------------------------------------------------------------- public API
  global.UDH = Object.assign(global.UDH || {}, {
    ready: readyPromise,
    state: S,
    pickFolder,
    readDb, writeDb, withLock,
    blobUrlFor,
    _handleApi: handleApi
  });

  startMediaObserver();
  init();
})(window);
