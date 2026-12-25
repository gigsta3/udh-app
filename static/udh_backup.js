/* UDH Backups - plain browser JavaScript, no server. Loaded BEFORE udh_backend.js on every page.
 *
 *   data/database.json                       the live database
 *   data/database.backup.json                exact copy of the last good save. Compared with database.json on every load.
 *   data/backups/database_DATE_TIME.json     dated history copies (see KEEP_* below)
 *   data/backups/damaged_DATE_TIME.json      a broken database.json that was set aside before a restore (never deleted)
 *
 * An empty, missing or damaged database is never opened silently: the user is asked what to do.
 */
(function (global) {
  'use strict';

  const MAIN = 'database.json';
  const LAST = 'database.backup.json';
  const DIR = 'backups';
  const NAME_RE = /^database_(\d{4}-\d{2}-\d{2})_(\d{6})(?:_[a-z0-9-]+)*\.json$/;
  const EVERY_MS = 10 * 60 * 1000;   // while you work: at most one dated copy per 10 minutes
  const KEEP_NEWEST = 10;            // always keep the 10 newest dated copies...
  const KEEP_DAYS = 30;              // ...plus the last copy of each of the 30 most recent days that have one
  const TABLES = [
    ['projects', 'projects'], ['components', 'parts'], ['project_components', 'project part rows'],
    ['substitutes', 'alternative links'], ['media', 'photos/documents'], ['datasheets', 'datasheets']
  ];

  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const niceDate = (v) => {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? 'unknown date' : d.toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  // ------------------------------------------------------------------ files
  /** Text of a file, or null when the file does not exist. Any other problem (locked, no permission) throws. */
  async function readText(dir, name) {
    let fh;
    try { fh = await dir.getFileHandle(name); } catch (e) { if (e && e.name === 'NotFoundError') return null; throw e; }
    return (await (await fh.getFile()).text()).replace(/^\uFEFF/, '');
  }
  async function writeText(dir, name, text) {
    const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await w.write(text);
    await w.close();
  }

  // ------------------------------------------------------------ understanding
  /** -> {state:'good'|'missing'|'empty'|'damaged', db, text} */
  function inspect(text) {
    if (text === null || text === undefined) return { state: 'missing', text: '' };
    if (!text.trim()) return { state: 'empty', text };
    let db;
    try { db = JSON.parse(text); } catch (e) { return { state: 'damaged', text }; }
    if (!db || typeof db !== 'object' || Array.isArray(db) || !('projects' in db) || !('components' in db)) return { state: 'damaged', text };
    TABLES.forEach(([k]) => { if (!Array.isArray(db[k])) db[k] = db[k] ? [db[k]] : []; });
    return { state: 'good', db, text };
  }
  /** Reads database.json; a file that is being written or synced right now gets a few more chances. */
  async function readMain(dir) {
    let last = null; let err = null;
    for (let i = 0; i < 4; i++) {
      if (i) await sleep(200);
      try { err = null; last = inspect(await readText(dir, MAIN)); if (last.state === 'good') return last; } catch (e) { err = e; }
    }
    if (err) throw err;
    return last;
  }
  const rowKey = (table, r) => (table === 'substitutes' ? r.original_component_id + '>' + r.substitute_component_id : table === 'projects' ? String(r.saj) : String(r.id !== undefined ? r.id : r.doc_code));
  /** Row-by-row comparison: what `cur` has more, less or different than `ref`. */
  function compare(cur, ref) {
    const rows = TABLES.map(([k, label]) => {
      const a = new Map(cur[k].map((r) => [rowKey(k, r), JSON.stringify(r)]));
      const b = new Map(ref[k].map((r) => [rowKey(k, r), JSON.stringify(r)]));
      let added = 0, removed = 0, changed = 0;
      a.forEach((v, key) => { if (!b.has(key)) added++; else if (b.get(key) !== v) changed++; });
      b.forEach((v, key) => { if (!a.has(key)) removed++; });
      return { table: k, label, cur: cur[k].length, ref: ref[k].length, added, removed, changed };
    });
    const tC = Date.parse(cur.lastUpdated), tR = Date.parse(ref.lastUpdated);
    return {
      rows,
      same: rows.every((r) => !r.added && !r.removed && !r.changed),
      smaller: rows.some((r) => shrunk(r.ref, r.cur)),
      older: tC < tR                                   // false when a date is missing
    };
  }
  /** Same rule for the save check and the load check. */
  function shrunk(before, now) {
    const drop = before - now;
    return (before >= 20 && drop >= 5 && drop / before > 0.10) || (before >= 3 && now === 0);
  }

  // ------------------------------------------------------------ dated copies
  async function list(dir) {
    const out = [];
    let sub; try { sub = await dir.getDirectoryHandle(DIR); } catch (e) { return out; }
    for await (const [name, h] of sub.entries()) {
      const m = name.match(NAME_RE);
      if (h.kind === 'file' && m) out.push({ name, day: m[1], time: new Date(m[1] + 'T' + m[2].replace(/(..)(..)(..)/, '$1:$2:$3')).getTime() });
    }
    return out.sort((a, b) => (a.name < b.name ? 1 : -1));     // newest first
  }
  /** Which dated copies may go: everything that is neither among the newest nor the last one of a recent day. */
  function toDelete(items) {
    const keep = new Set(items.slice(0, KEEP_NEWEST).map((i) => i.name)); const days = new Set();
    items.forEach((i) => { if (!days.has(i.day) && days.size < KEEP_DAYS) { days.add(i.day); keep.add(i.name); } });
    return items.filter((i) => !keep.has(i.name));
  }
  /** Stores `text` as a dated copy. Skipped when identical to the newest one, or (unless forced) when the newest is recent. */
  async function addDated(dir, text, opt) {
    const o = opt || {};
    if (inspect(text).state !== 'good') return null;            // never store a broken copy as a backup
    const items = await list(dir);
    const sub = await dir.getDirectoryHandle(DIR, { create: true });
    if (items.length) {
      const age = Date.now() - items[0].time;
      if (!o.force && age >= 0 && age < EVERY_MS) return null;
      if ((await readText(sub, items[0].name)) === text) return null;
    }
    const base = 'database_' + stamp(new Date()) + (o.label ? '_' + o.label : '');
    let name = base + '.json';
    for (let i = 2; items.some((x) => x.name === name); i++) name = base + '_' + i + '.json';
    await writeText(sub, name, text);
    for (const old of toDelete(await list(dir))) { try { await sub.removeEntry(old.name); } catch (e) { /* in use: next time */ } }
    return name;
  }

  // ----------------------------------------------------------- load and save
  /** Called on every page load, before anything is shown. */
  async function check(dir) {
    const main = await readMain(dir);
    const lastText = await readText(dir, LAST).catch(() => null);
    const last = inspect(lastText);
    const res = { state: main.state, db: main.db, last: last.state === 'good' ? last.db : null, diff: null, warning: '' };
    if (main.state !== 'good') return res;
    if (res.last) {
      res.diff = main.text === last.text ? { same: true, rows: [], smaller: false, older: false } : compare(main.db, last.db);
      if (res.diff.smaller) { res.state = 'smaller'; return res; }
      if (res.diff.older && !res.diff.same) { res.state = 'older'; return res; }
    }
    try {
      if (!res.last) await writeText(dir, LAST, main.text);
      const items = await list(dir);
      if (!items.length || items[0].day !== stamp(new Date()).slice(0, 10)) await addDated(dir, main.text, { force: true });
    } catch (e) { res.warning = 'The backup copy could not be written: ' + (e.message || e); }
    return res;
  }
  /** Before a save: keep what is on disk now. */
  async function beforeSave(dir, bigChange) {
    const cur = await readText(dir, MAIN);
    if (cur !== null) await addDated(dir, cur, bigChange ? { force: true, label: 'before-big-change' } : {});
  }
  /** Writes the database, reads it back to be sure it is complete. */
  async function save(dir, text) {
    await writeText(dir, MAIN, text);
    if ((await readText(dir, MAIN)) !== text) throw new Error('The database file could not be verified after saving. Your last good copy is in ' + LAST + '.');
  }
  const afterSave = (dir, text) => writeText(dir, LAST, text);

  /** Every usable copy, newest content first: [{id, title, db, text}] */
  async function candidates(dir) {
    const out = [];
    const add = (id, title, text) => { const i = inspect(text); if (i.state === 'good') out.push({ id, title, db: i.db, text }); };
    add(LAST, 'Last save', await readText(dir, LAST).catch(() => null));
    const items = await list(dir);
    if (items.length) {
      const sub = await dir.getDirectoryHandle(DIR);
      for (const it of items) add(it.name, 'Backup of ' + niceDate(it.time) + (it.name.includes('before-restore') ? ' (before a restore)' : it.name.includes('big-change') ? ' (before a big change)' : ''), await readText(sub, it.name).catch(() => null));
    }
    return out;
  }
  /** Puts a copy back as the live database. What was there is always kept: as a dated copy, or as damaged_*.json. */
  async function restore(dir, copy) {
    const cur = await readText(dir, MAIN).catch(() => null);
    if (cur !== null && cur.trim()) {
      if (inspect(cur).state === 'good') await addDated(dir, cur, { force: true, label: 'before-restore' });
      else await writeText(await dir.getDirectoryHandle(DIR, { create: true }), 'damaged_' + stamp(new Date()) + '.json', cur);
    }
    const last = await readText(dir, LAST).catch(() => null);
    if (last !== null && last !== copy.text) await addDated(dir, last, { force: true, label: 'before-restore' });
    // A restored copy counts as the newest version from now on (otherwise the next load would call it "older").
    const db = JSON.parse(copy.text); db.lastUpdated = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const text = JSON.stringify(db, null, 2);
    await save(dir, text);
    await afterSave(dir, text);
  }
  /** "Use the current file": the last save is kept as a dated copy, then the current file becomes the reference. */
  async function keepCurrent(dir) {
    const cur = await readText(dir, MAIN);
    const last = await readText(dir, LAST).catch(() => null);
    if (last !== null) await addDated(dir, last, { force: true, label: 'before-big-change' });
    await afterSave(dir, cur);
  }

  // --------------------------------------------------------------------- UI
  const el = (tag, css, text) => { const n = document.createElement(tag); if (css) n.style.cssText = css; if (text !== undefined) n.textContent = text; return n; };
  const BTN = 'border:0;border-radius:8px;padding:9px 14px;font-size:13px;font-weight:600;cursor:pointer;';
  const button = (label, kind, fn) => {
    const b = el('button', BTN + (kind === 'main' ? 'background:#2563eb;color:#fff;' : 'background:#e2e8f0;color:#1e293b;'), label);
    b.type = 'button'; b.onclick = fn; return b;
  };
  function shell(id, title) {
    const old = document.getElementById(id); if (old) old.remove();
    const wrap = el('div', 'position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.88);display:flex;align-items:center;justify-content:center;font-family:Roboto,Segoe UI,Arial,sans-serif;');
    wrap.id = id;
    const card = el('div', 'background:#fff;color:#1e293b;width:min(720px,94vw);max-height:90vh;overflow:auto;border-radius:14px;padding:24px 26px;box-shadow:0 20px 60px rgba(0,0,0,.45);font-size:14px;line-height:1.5;');
    card.append(el('h2', 'margin:0 0 10px;font-size:20px;color:#1e293b;', title));
    wrap.append(card);
    (document.body || document.documentElement).append(wrap);
    return { wrap, card, close: () => wrap.remove() };
  }
  const summary = (db) => db.projects.length + ' projects, ' + db.components.length + ' parts, ' + db.project_components.length + ' project rows, ' + db.substitutes.length + ' alternatives, ' + db.media.length + ' photos/documents';
  function diffText(d) {
    if (d.same) return 'Same as the current database';
    return 'Current database compared with this copy: ' + d.rows.filter((r) => r.added || r.removed || r.changed).map((r) => {
      const bits = []; if (r.added) bits.push('+' + r.added); if (r.removed) bits.push('\u2212' + r.removed); if (r.changed) bits.push(r.changed + ' changed');
      return r.label + ' ' + bits.join(', ');
    }).join(' \u00b7 ');
  }
  function copyRow(c, cur, onRestore) {
    const row = el('div', 'display:flex;gap:12px;align-items:center;justify-content:space-between;border:1px solid #cbd5e1;border-radius:8px;padding:10px 12px;margin-top:8px;');
    row.className = 'udh-backup-row'; row.dataset.id = c.id;
    const txt = el('div', 'min-width:0;');
    txt.append(el('div', 'font-weight:700;', c.title), el('div', 'font-size:12.5px;color:#475569;', 'Data last changed ' + niceDate(c.db.lastUpdated) + ' \u00b7 ' + summary(c.db)));
    if (cur) txt.append(el('div', 'font-size:12.5px;color:#475569;', diffText(compare(cur, c.db))));
    row.append(txt);
    const same = cur && compare(cur, c.db).same;
    if (!same) { const b = button('Restore', 'plain', () => onRestore(c, b)); b.style.flex = 'none'; row.append(b); }
    return row;
  }

  const PROBLEM = {
    missing: ['Your database file is missing', 'database.json was not found in your data folder. Nothing has been changed or created.'],
    empty: ['Your database file is empty', 'database.json is there but has nothing in it. This can happen when a sync is interrupted. Nothing has been changed.'],
    damaged: ['Your database file is damaged', 'database.json could not be read as a database. Nothing has been changed.'],
    smaller: ['Your database is much smaller than your last save', 'Compare the two below. If you did not remove this data on purpose, restore the last save.'],
    older: ['Your database is older than your last save', 'An older version of database.json seems to have come back, for example through a sync. Compare the two below.']
  };
  /** Full-screen question at load. Resolves once the database is good to use. */
  function askRecovery(dir, res, lock, chooseOther, createNew) {
    return new Promise((resolve) => {
      (async () => {
        const ui = shell('udhRecoverOverlay', '\u26a0\ufe0f ' + PROBLEM[res.state][0]);
        ui.card.append(el('p', 'margin:0 0 10px;color:#475569;', PROBLEM[res.state][1]));
        const err = el('div', 'color:#b91c1c;margin-top:10px;white-space:pre-wrap;');
        const run = async (fn, b) => { if (b) b.disabled = true; try { await lock(fn); ui.close(); resolve(); } catch (e) { err.textContent = 'That did not work: ' + (e.message || e); if (b) b.disabled = false; } };
        if (res.db) {
          const t = el('table', 'border-collapse:collapse;width:100%;margin:6px 0 10px;font-size:13px;'); t.id = 'udhCompareTable';
          const line = (cells, head) => { const tr = el('tr'); cells.forEach((c, i) => tr.append(el(head ? 'th' : 'td', 'border:1px solid #cbd5e1;padding:5px 8px;color:#1e293b;text-align:' + (i ? 'right' : 'left') + ';' + (head ? 'background:#f1f5f9;' : ''), String(c)))); t.append(tr); };
          line(['', 'Current file', 'Last save', 'Missing now', 'Changed'], true);
          line(['Last changed', niceDate(res.db.lastUpdated), niceDate(res.last.lastUpdated), '', '']);
          res.diff.rows.forEach((r) => line([r.label, r.cur, r.ref, r.removed || '-', r.changed || '-']));
          ui.card.append(t);
        }
        const copies = await candidates(dir);
        if (copies.length) {
          ui.card.append(el('div', 'font-weight:700;margin-top:6px;', 'Copies you can restore'));
          const box = el('div', 'max-height:38vh;overflow:auto;');
          copies.forEach((c) => box.append(copyRow(c, res.db, (copy, b) => run(() => restore(dir, copy), b))));
          ui.card.append(box);
        } else ui.card.append(el('p', 'margin:0 0 10px;', 'No backup copy was found in this folder. If you use OneDrive, right-click database.json there and look at "Version history" before you continue.'));
        const foot = el('div', 'display:flex;gap:8px;flex-wrap:wrap;margin-top:16px;');
        foot.append(button('Check again', 'main', () => global.location.reload()));
        if (res.db) { const k = button('Keep the current file', 'plain', () => run(() => keepCurrent(dir), k)); foot.append(k); }
        foot.append(button('Choose a different folder', 'plain', async () => { try { await chooseOther(); ui.close(); } catch (e) { if (e.name !== 'AbortError' && e.message !== 'cancelled') err.textContent = e.message || String(e); } }));
        if (!res.db && !copies.length) {
          const n = button('Start a new empty database', 'plain', () => { if (global.confirm('Start with an EMPTY database in this folder?\n\nOnly do this if you have no data yet.')) run(createNew, n); });
          foot.append(n);
        }
        ui.card.append(foot, err);
      })();
    });
  }

  /** The "Backups" window on the main page. */
  async function openPanel(dir, lock, status) {
    const ui = shell('udhBackupPanel', '\ud83d\udee1\ufe0f Backups');
    ui.wrap.addEventListener('mousedown', (e) => { if (e.target === ui.wrap) ui.close(); });
    const x = button('\u2715', 'plain', ui.close); x.style.cssText += 'float:right;margin-top:-42px;'; x.title = 'Close'; ui.card.append(x);
    ui.card.append(el('p', 'margin:0 0 10px;color:#475569;', 'Copies are made for you: when you first open the app each day, and while you save changes. They are in your data folder under "' + DIR + '". Each time the app opens, your database is compared with the last save.'));
    const st = el('p', 'margin:0 0 10px;font-weight:600;', status()); st.id = 'udhBackupStatus'; ui.card.append(st);
    const bar = el('div', 'display:flex;gap:8px;flex-wrap:wrap;'); const err = el('div', 'color:#b91c1c;margin-top:8px;'); const box = el('div', 'margin-top:10px;');
    const refresh = async () => {
      const main = await readMain(dir); const copies = await candidates(dir);
      box.replaceChildren(...copies.map((c) => copyRow(c, main.db, async (copy, b) => {
        if (!global.confirm('Replace your current database with this copy?\n\n' + copy.title + '\n' + summary(copy.db) + '\n\nYour current database is kept as a backup first, so you can undo this.')) return;
        b.disabled = true;
        try { await lock(() => restore(dir, copy)); global.location.reload(); } catch (e) { err.textContent = 'Restore failed: ' + (e.message || e); b.disabled = false; }
      })));
    };
    const guarded = (fn) => async () => { err.textContent = ''; try { await fn(); } catch (e) { err.textContent = e.message || String(e); } };
    bar.append(
      button('Back up now', 'main', guarded(async () => {
        const name = await lock(async () => { const m = await readMain(dir); if (m.state !== 'good') throw new Error('The database cannot be read right now.'); return addDated(dir, m.text, { force: true }); });
        st.textContent = name ? '\u2713 Backup made: ' + name : '\u2713 Nothing has changed since the newest backup, so no new copy was needed.';
        await refresh();
      })),
      button('Download a copy', 'plain', guarded(async () => {
        const m = await readMain(dir); if (m.state !== 'good') throw new Error('The database cannot be read right now.');
        const a = el('a'); a.href = URL.createObjectURL(new Blob([m.text], { type: 'application/json' })); a.download = 'database_' + stamp(new Date()) + '.json'; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      }))
    );
    ui.card.append(bar, err, box, el('p', 'margin:12px 0 0;font-size:12.5px;color:#475569;', 'Photos and PDFs (the media folder) are not part of these copies. Copy the whole data folder now and then to cover those too.'));
    await guarded(refresh)();
  }

  global.UDHBackup = { inspect, compare, shrunk, readMain, check, beforeSave, save, afterSave, addDated, list, toDelete, candidates, restore, keepCurrent, askRecovery, openPanel, niceDate, TABLES };
})(window);
