/* PDF viewer with part highlighting (plain browser JavaScript + the PDF.js library in static/pdfjs).
 *
 *   pdf_view.html#part=130          the datasheet linked to part 130
 *   pdf_view.html#doc=2             an As-Built PDF of a project
 *   pdf_view.html#doc=2&part=130    the same PDF, highlighting part 130
 *
 * Highlights are drawn over the page on screen. The PDF files are never changed.
 * Where the highlight comes from, in this order:
 *   1. the user's own highlight (saved per part AND per PDF in database.json, so one PDF can serve many parts)
 *   2. the part number in the PDF's text; datasheets often list a shorter form, see keysFor()
 * Text can be selected as in any PDF viewer. Copying it follows the file's own protection settings (V.canCopy).
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const norm = (s) => window.UDHSearch.norm(s);
  const LIB = new URL('static/pdfjs/', document.baseURI).href;
  const REAL = 96 / 72;                                  // 100% = printed size, the same measure Edge and Acrobat use
  const START_ZOOM = 1.3 * REAL;                         // default zoom: 130%
  const V = {
    ctx: null, pdf: null, lib: null, canCopy: false, sheets: [], zoom: null, run: 0, matches: [], at: -1, level: null, hasText: false,
    current: 1, marking: false, ask: ''                  // ask: text typed in the find box
  };

  const api = async (url, body) => {
    const r = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    const j = await r.json();
    if (!r.ok) throw new Error(j.message || 'Request failed');
    return j;
  };
  const say = (text, kind) => { const s = $('pvStatus'); s.textContent = text; s.dataset.kind = kind || ''; };

  // ----------------------------------------------------------------- reading a page
  /** The page's letters and digits in reading order, each remembering where it is on the page (fractions of the page). */
  async function readText(sheet) {
    if (sheet.text) return sheet.text;
    const page = await V.pdf.getPage(sheet.num);
    const vp = page.getViewport({ scale: 1 });
    const items = []; let str = ''; const at = [];
    (await page.getTextContent()).items.forEach((it) => {
      if (!it.str || !it.str.trim()) return;
      const [a, b, c, d, e, f] = it.transform; const m = vp.transform;
      const px = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
      const size = Math.hypot(c, d) || Math.hypot(a, b); const run = Math.hypot(a, b) || 1; const up = Math.hypot(c, d) || 1;
      const [x0, y0] = px(e, f);
      const [x1, y1] = px(e + (a / run) * it.width, f + (b / run) * it.width);
      const [x2, y2] = px(e + (c / up) * size * 0.88, f + (d / up) * size * 0.88);
      const i = items.length;
      items.push({ x0, y0, x1, y1, ux: x2 - x0, uy: y2 - y0, size: Math.hypot(x2 - x0, y2 - y0) / 0.88, raw: it.str });
      Array.from(it.str).forEach((ch, k, all) => {
        const n = ch.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
        for (const z of n) { str += z; at.push({ i, k, len: all.length }); }
      });
    });
    sheet.text = { str, at, items, w: vp.width, h: vp.height };
    return sheet.text;
  }
  /** Two pieces of text belong to one number when they touch, or when the second continues right below the first. */
  function joined(a, b) {
    const s = Math.max(a.size, b.size), dy = b.y0 - a.y0, gap = b.x0 - a.x1;
    return (Math.abs(dy) < s * 0.5 && gap > -s && gap < s * 1.2) || (dy > 0 && dy < s * 2.2 && Math.abs(b.x0 - a.x0) < s * 1.5);
  }
  function boxOf(t, from, to) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let p = from; p < to; p++) {
      const c = t.at[p], it = t.items[c.i];
      [c.k / c.len, (c.k + 1) / c.len].forEach((q) => {
        const x = it.x0 + (it.x1 - it.x0) * q, y = it.y0 + (it.y1 - it.y0) * q;
        [[x, y], [x + it.ux, y + it.uy]].forEach(([u, v]) => { x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); });
      });
    }
    return { x: x0 / t.w, y: y0 / t.h, w: (x1 - x0) / t.w, h: (y1 - y0) / t.h };
  }
  /** All places of `key` on a page. whole: not in the middle of a longer number. prefix: up to 2 letters may stand before it. */
  function findOn(t, key, opt) {
    const out = [];
    for (let p = t.str.indexOf(key); p !== -1; p = t.str.indexOf(key, p + 1)) {
      let from = p; const to = p + key.length;
      const glued = (q) => q > 0 && q < t.str.length && t.at[q].i === t.at[q - 1].i && t.at[q].k - t.at[q - 1].k <= 1;
      if (opt.prefix) while (p - from < 2 && glued(from) && /[A-Z]/.test(t.str[from - 1])) from--;
      if (opt.whole && glued(from)) continue;
      if (opt.whole && glued(to) && /\d/.test(t.str[to]) && /\d/.test(t.str[to - 1])) continue;
      let good = true;
      for (let q = from + 1; q < to && good; q++) if (t.at[q].i !== t.at[q - 1].i) good = joined(t.items[t.at[q - 1].i], t.items[t.at[q].i]);
      if (good) out.push({ box: boxOf(t, from, to), found: t.str.slice(from, to), t });
    }
    return out;
  }
  /** What to look for, best first. "YA118A708G01L02" is often listed as "YA118A708G01", and the 2-letter prefix can differ (BA/YA). */
  function keysFor(part) {
    const pn = norm(part.oem_part_number), out = [];
    const DWG = /^[A-Z]{1,2}(?=\d{3}[A-Z]\d{3})/;
    const add = (key, kind, prefix) => { if (key && key.length >= 4 && !out.some((k) => k.key === key)) out.push({ key, kind, prefix: !!prefix }); };
    add(pn, 'exact');
    if (DWG.test(pn)) {
      const base = pn.replace(/(L\d+)+$/, '');
      add(base, 'short');
      add(pn.replace(DWG, ''), 'prefix', true);
      add(base.replace(DWG, ''), 'short', true);
      add(pn.replace(DWG, '').slice(0, 7), 'drawing', true);
    }
    const asm = norm(part.assembly_dwg);
    if (DWG.test(asm)) add(asm.replace(DWG, '').slice(0, 7), 'assembly', true); else add(asm, 'assembly');
    return out;
  }

  // -------------------------------------------------------- finding the table row around a spot
  /** A small grey picture of the page, used to see the table lines. Works for scans too. */
  async function picture(sheet) {
    if (sheet.pic) return sheet.pic;
    const page = await V.pdf.getPage(sheet.num);
    const vp = page.getViewport({ scale: Math.min(3, 1800 / page.getViewport({ scale: 1 }).width) });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const g = c.getContext('2d', { willReadFrequently: true });
    await page.render({ canvas: c, canvasContext: g, viewport: vp }).promise;
    const d = g.getImageData(0, 0, c.width, c.height).data; const lum = new Uint8Array(c.width * c.height);
    for (let i = 0, j = 0; i < lum.length; i++, j += 4) lum[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    V.sheets.forEach((s) => { if (Math.abs(s.num - sheet.num) > 6) s.pic = null; });     // keep memory small
    sheet.pic = { lum, w: c.width, h: c.height };
    return sheet.pic;
  }
  function rowAround(pic, box) {
    const { lum, w, h } = pic;
    const x0 = Math.max(0, Math.floor(box.x * w)), x1 = Math.min(w - 1, Math.ceil((box.x + box.w) * w));
    const top = Math.floor(box.y * h), bottom = Math.ceil((box.y + box.h) * h); const reach = Math.round(h * 0.06);
    // the paper colour here (some cells are grey): a line must be clearly darker than that
    const seen = []; for (let y = Math.max(0, top); y < Math.min(h, bottom + 1); y++) for (let x = x0; x <= x1; x += 2) seen.push(lum[y * w + x]);
    seen.sort((a, b) => a - b); const dark = Math.max(60, (seen[Math.floor(seen.length * 0.8)] || 255) - 60);
    const isLine = (y) => { let n = 0; for (let x = x0; x <= x1; x++) if (lum[y * w + x] < dark) n++; return n / (x1 - x0 + 1) >= 0.92; };
    let a = -1, b = -1;
    for (let y = top; y >= 0 && y > top - reach; y--) if (isLine(y)) { a = y; break; }
    for (let y = bottom; y < h && y < bottom + reach; y++) if (isLine(y)) { b = y; break; }
    if (a < 0 || b < 0 || b - a < 4) return null;
    const black = (x, y) => Math.min(lum[Math.max(0, y - 1) * w + x], lum[y * w + x], lum[Math.min(h - 1, y + 1) * w + x]) < 145;
    const follow = (y, dir) => { let last = dir < 0 ? x0 : x1, gap = 0; for (let x = last; x >= 0 && x < w; x += dir) { if (black(x, y)) { last = x; gap = 0; } else if (++gap > w * 0.006) break; } return last; };
    const l = Math.min(follow(a, -1), follow(b, -1)), r = Math.max(follow(a, 1), follow(b, 1));
    return { x: l / w, y: a / h, w: (r - l) / w, h: (b - a) / h };
  }
  /** Table row when there are lines, otherwise the whole line of text. */
  async function rowFor(sheet, m) {
    const r = rowAround(await picture(sheet), m.box);
    if (r) return r;
    const t = m.t, mid = (m.box.y + m.box.h / 2) * t.h; let x0 = m.box.x, x1 = m.box.x + m.box.w;
    t.items.forEach((it) => { if (Math.abs(it.y0 + it.uy / 2 - mid) < it.size * 0.4) { x0 = Math.min(x0, it.x0 / t.w); x1 = Math.max(x1, it.x1 / t.w); } });
    return { x: x0 - 0.004, y: m.box.y - m.box.h * 0.25, w: x1 - x0 + 0.008, h: m.box.h * 1.5 };
  }

  // -------------------------------------------------------------------- showing pages
  const fitWidth = () => { const s = $('pvScroll'); return Math.max(0.2, (s.clientWidth - 28) / Math.max(...V.sheets.map((x) => x.w))); };
  function layout() {
    $('pvZoom').textContent = Math.round(V.zoom / REAL * 100) + '%';
    $('pvScroll').style.setProperty('--total-scale-factor', V.zoom);          // the text layers follow the zoom by themselves
    V.sheets.forEach((s) => { s.div.style.width = Math.round(s.w * V.zoom) + 'px'; s.div.style.height = Math.round(s.h * V.zoom) + 'px'; });
  }
  async function draw(sheet) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2); let k = V.zoom * dpr;
    k = Math.min(k, Math.sqrt(30e6 / (sheet.w * sheet.h)));                   // very large pages: limit the picture size
    if (sheet.drawn === k || !sheet.near) return;
    sheet.drawn = k; if (sheet.task) sheet.task.cancel();
    try {
      const page = await V.pdf.getPage(sheet.num); const vp = page.getViewport({ scale: k });
      const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      sheet.task = page.render({ canvas: c, canvasContext: c.getContext('2d'), viewport: vp });
      await sheet.task.promise; sheet.task = null;
      if (sheet.drawn !== k) return;
      const old = sheet.div.querySelector('canvas'); if (old) old.remove();
      sheet.div.prepend(c);
      addText(sheet, page);
    } catch (e) { if (!e || e.name !== 'RenderingCancelledException') { sheet.drawn = 0; console.warn('PDF page ' + sheet.num, e); } }
  }
  /** Invisible, selectable text exactly over the picture of the page. */
  async function addText(sheet, page) {
    if (sheet.words) return;
    const div = sheet.words = document.createElement('div'); div.className = 'textLayer';
    try {
      await new V.lib.TextLayer({ textContentSource: page.streamTextContent(), container: div, viewport: page.getViewport({ scale: 1 }) }).render();
    } catch (e) { sheet.words = null; return; }
    if (sheet.words !== div || !sheet.near) return;
    const end = document.createElement('div'); end.className = 'endOfContent'; div.append(end);      // keeps a selection from jumping in empty areas
    div.addEventListener('mousedown', () => div.classList.add('selecting'));
    const c = sheet.div.querySelector('canvas'); if (c) c.after(div); else sheet.div.prepend(div);
  }
  /** Zoom and keep the spot at (px, py) of the viewing area where it is. Default: the middle. */
  let sharpen = null;
  function zoomTo(z, px, py) {
    const s = $('pvScroll'); const x = px === undefined ? s.clientWidth / 2 : px, y = py === undefined ? s.clientHeight / 2 : py;
    const at = s.scrollTop + y; let sheet = V.sheets[0]; V.sheets.forEach((q) => { if (q.div.offsetTop <= at) sheet = q; });
    const fx = (s.scrollLeft + x - sheet.div.offsetLeft) / sheet.div.offsetWidth, fy = (at - sheet.div.offsetTop) / sheet.div.offsetHeight;
    V.zoom = Math.max(0.3, Math.min(5, z)); layout();
    s.scrollTop = sheet.div.offsetTop + fy * sheet.div.offsetHeight - y; s.scrollLeft = sheet.div.offsetLeft + fx * sheet.div.offsetWidth - x;
    clearTimeout(sharpen); sharpen = setTimeout(() => V.sheets.forEach((q) => { if (q.near) draw(q); }), 120);      // stretch now, redraw sharp when the wheel rests
  }
  const normalZoom = () => Math.min(fitWidth(), START_ZOOM);          // a window too narrow for that: fit the page
  function goPage(n) { const s = V.sheets[n - 1]; if (s) $('pvScroll').scrollTop = s.div.offsetTop - 8; }
  function notePage() {
    const y = $('pvScroll').scrollTop + $('pvScroll').clientHeight / 3; let n = 1;
    V.sheets.forEach((s) => { if (s.div.offsetTop <= y) n = s.num; });
    if (n === V.current && $('pvNative').hasAttribute('href')) return;
    V.current = n; if (document.activeElement !== $('pvPage')) $('pvPage').value = n;
    $('pvNative').setAttribute('href', '/' + V.ctx.file.split('/').map(encodeURIComponent).join('/') + '#page=' + n);
  }

  // ---------------------------------------------------------------------- highlights
  const place = (el, b) => { el.style.left = b.x * 100 + '%'; el.style.top = b.y * 100 + '%'; el.style.width = b.w * 100 + '%'; el.style.height = b.h * 100 + '%'; return el; };
  const box = (cls, b) => { const d = document.createElement('div'); d.className = cls; return place(d, b); };
  function paint() {
    document.querySelectorAll('.pv-hl,.pv-frame').forEach((n) => n.remove());
    V.matches.forEach((m, i) => {
      const div = V.sheets[m.page - 1].div; const near = m.kind !== 'exact' && m.kind !== 'mark' && m.kind !== 'find';
      if (m.row) div.append(box('pv-hl pv-row', m.row));
      else [m.box].concat(m.more || []).forEach((b) => div.append(box('pv-hl pv-cell', b)));      // the number itself is only marked while there is no row
      div.append(box('pv-frame' + (near ? ' near' : '') + (i === V.at ? ' current' : ''), m.row || m.box));
    });
    const n = V.matches.length;
    $('pvCount').textContent = n ? (V.at + 1) + ' of ' + n : '–';
    $('pvPrev').disabled = $('pvNext').disabled = n < 2;
    $('pvUnmark').hidden = !(V.ctx.part && V.ctx.mark) || !!V.ask;
  }
  async function show(i) {
    const run = V.run; V.at = i; const m = V.matches[i]; const sheet = V.sheets[m.page - 1];
    if (!m.row && m.box && m.kind !== 'mark') { try { m.row = await rowFor(sheet, m); } catch (e) { /* the number itself is still marked */ } if (run !== V.run || V.at !== i) return; }
    paint(); tell();
    const s = $('pvScroll'), b = m.row || m.box;
    s.scrollTop = sheet.div.offsetTop + (b.y + b.h / 2) * sheet.div.offsetHeight - s.clientHeight * 0.4;
    const left = sheet.div.offsetLeft + b.x * sheet.div.offsetWidth, right = left + b.w * sheet.div.offsetWidth;
    if (left < s.scrollLeft || right > s.scrollLeft + s.clientWidth) s.scrollLeft = left - 20;
    notePage();
  }
  function tell() {
    const p = V.ctx.part, m = V.matches[V.at];
    if (V.marking) return say('Click the part\u2019s table row, or drag a box around the part. The PDF file is not changed. Press Esc to stop.', 'mark');
    if (V.ask) return m ? say('Found \u201c' + V.ask + '\u201d on page ' + m.page + '.', 'ok') : say(V.hasText ? '\u201c' + V.ask + '\u201d is not in this PDF.' : 'This PDF is a scanned picture, so there is no text to search.', 'bad');
    if (!p) return say(V.ctx.parts.length ? 'Choose a part above to highlight it in this PDF.' : 'No parts are linked to this PDF yet.');
    const pn = p.oem_part_number || p.material_name;
    if (m) {
      if (m.kind === 'mark') return say('\ud83d\udd8d Your own highlight for ' + pn + ', page ' + m.page + '.', 'mark');
      if (m.kind === 'exact') return say('\u2714 ' + pn + ' is on page ' + m.page + '.', 'ok');
      if (m.kind === 'prefix') return say('\u2248 Page ' + m.page + ' lists ' + m.found + '. Only the first letters differ from ' + pn + '.', 'near');
      if (m.kind === 'short') return say('\u2248 Page ' + m.page + ' lists ' + m.found + ', a shorter form of ' + pn + '. Check that this is the right row.', 'near');
      if (m.kind === 'drawing') return say('\u2248 Page ' + m.page + ' lists drawing ' + m.found + ', but not the full number ' + pn + '. Check that this is the right row.', 'near');
      return say('\u2248 ' + pn + ' is not listed. Page ' + m.page + ' shows its assembly drawing ' + m.found + '.', 'near');
    }
    if (!V.hasText) return say('This PDF is a scanned picture, so the part can\u2019t be found by itself. Press \u201cHighlight by hand\u201d and mark it once. The app remembers it for this part.', 'near');
    say(pn + ' was not found in this PDF. Press \u201cHighlight by hand\u201d to mark it once. The app remembers it for this part.', 'bad');
  }

  // ------------------------------------------------------------------------ search
  async function search() {
    const run = ++V.run; const p = V.ctx.part; const ask = V.ask;
    V.matches = []; V.at = -1;
    const mark = !ask && p && V.ctx.mark && V.ctx.mark.page <= V.sheets.length ? { kind: 'mark', page: V.ctx.mark.page, row: V.ctx.mark } : null;
    if (mark) { V.matches = [mark]; await show(0); } else paint();
    const keys = ask ? [{ key: norm(ask), kind: 'find' }] : (p ? keysFor(p) : []);
    if (!mark && keys.length) say('Looking for ' + (ask || p.oem_part_number || p.material_name) + '\u2026');
    const hits = keys.map(() => []); let letters = 0;
    for (const sheet of V.sheets) {
      let t; try { t = await readText(sheet); } catch (e) { continue; }
      if (run !== V.run) return;
      letters += t.str.length;
      keys.forEach((k, i) => { if (k.key) findOn(t, k.key, { whole: !ask, prefix: k.prefix }).forEach((h) => hits[i].push({ ...h, kind: k.kind, page: sheet.num })); });
    }
    V.hasText = letters >= 50;
    const best = sameRow(hits.find((h) => h.length) || []);
    V.matches = (mark ? [mark] : []).concat(best);
    if (mark) { paint(); tell(); return; }
    if (!best.length) { paint(); tell(); if (!ask && V.ctx.page) goPage(V.ctx.page); return; }
    // a page number chosen by the user wins over the first place found
    const own = !ask && V.ctx.page ? best.findIndex((m) => m.page === V.ctx.page) : 0;
    if (own >= 0) return show(own);
    V.at = 0; paint(); tell(); goPage(V.ctx.page);
  }
  /** The same number twice in one table row (MELINA and Supplier columns) is one match. */
  function sameRow(list) {
    const out = [];
    list.forEach((m) => {
      const mid = (b) => b.y + b.h / 2;
      const twin = out.find((o) => o.page === m.page && Math.abs(mid(o.box) - mid(m.box)) < Math.max(o.box.h, m.box.h) * 0.5);
      if (twin) (twin.more = twin.more || []).push(m.box); else out.push(m);
    });
    return out;
  }
  const step = (d) => { const n = V.matches.length; if (n) show((V.at + d + n) % n); };

  // ---------------------------------------------------------------- choosing a part
  const partLabel = (p) => esc(p.material_name || '(no name)') + (p.oem_part_number ? ' <code>' + esc(p.oem_part_number) + '</code>' : '');
  function showPartName() {
    const p = V.ctx.part;
    $('pvPartBtn').innerHTML = (p ? partLabel(p) : 'Choose a part to highlight') + ' \u25be';
    $('pvPartBtn').title = (p ? (p.material_name || '') + ' ' + (p.oem_part_number || '') + ' \u00b7 ' : '') + V.ctx.title + '\nClick to choose another part to highlight in this PDF';
    $('pvWrong').hidden = !p || !!V.ctx.doc_id;
    $('pvCopy').hidden = !(p && p.oem_part_number); if (p) $('pvCopy').dataset.copy = p.oem_part_number || '';
    $('pvMark').textContent = V.ctx.mark ? '\ud83d\udd8d Change my highlight' : '\ud83d\udd8d Highlight by hand';
    document.title = (p ? (p.oem_part_number || p.material_name) + ' \u2014 ' : '') + V.ctx.title;
  }
  function pickList() {
    const q = $('pvPickInput').value.trim();
    const list = V.ctx.parts.filter((p) => window.UDHSearch.test(q, [p.material_name, p.oem_part_number, p.sap_number], [p.oem_part_number]));
    $('pvPickList').innerHTML = list.slice(0, 150).map((p) => '<button type="button" class="pv-pick" data-id="' + esc(p.component_id) + '">' + partLabel(p) + (p.marked ? ' \ud83d\udd8d' : '')
      + (p.sap_number ? '<br><small>SAP ' + esc(p.sap_number) + '</small>' : '') + '</button>').join('')
      + (list.length > 150 ? '<div class="pv-empty">' + (list.length - 150) + ' more. Type to narrow the list.</div>' : '')
      || '<div class="pv-empty">No matching part.</div>';
  }
  function openPicker(open) { $('pvPicker').hidden = !open; if (open) { $('pvPickInput').value = ''; pickList(); $('pvPickInput').focus(); } }
  async function choose(id) {
    openPicker(false); setMarking(false);
    const u = new URLSearchParams(location.hash.slice(1)); u.set('part', id);
    if (!V.ctx.doc_id) u.set('file_of', V.ctx.file_of);
    history.replaceState(null, '', '#' + u);
    await loadContext(); V.ask = ''; $('pvFind').value = ''; showPartName(); search();
  }

  // ------------------------------------------------------------ highlighting by hand
  function setMarking(on) {
    V.marking = on; document.body.classList.toggle('pv-marking', on); $('pvMark').setAttribute('aria-pressed', String(on)); tell();
  }
  let drag = null;
  const spot = (sheet, e) => { const r = sheet.div.getBoundingClientRect(); const c = (v) => Math.max(0, Math.min(1, v)); return { x: c((e.clientX - r.left) / r.width), y: c((e.clientY - r.top) / r.height) }; };
  function startDrag(sheet, e) {
    if (!V.marking || e.button) return;
    e.preventDefault(); const p = spot(sheet, e); drag = { sheet, p, el: box('pv-draw', { x: p.x, y: p.y, w: 0, h: 0 }) }; sheet.div.append(drag.el);
    sheet.div.setPointerCapture(e.pointerId);
  }
  const between = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
  async function endDrag(e) {
    if (!drag) return;
    const d = drag; drag = null; d.el.remove();
    let b = between(d.p, spot(d.sheet, e));
    if (b.w * d.sheet.div.offsetWidth < 6 && b.h * d.sheet.div.offsetHeight < 6) {           // a click: take the table row there
      b = rowAround(await picture(d.sheet), { x: d.p.x - 0.01, y: d.p.y, w: 0.02, h: 0.001 });
      if (!b) return say('No table row was found at that spot. Drag a box around the part instead.', 'near');
    }
    if (b.w < 0.003 || b.h < 0.002) return;
    try {
      await api('/api/pdf/mark', { component_id: V.ctx.part.component_id, file: V.ctx.file, page: d.sheet.num, box: b });
      await loadContext(); showPartName(); setMarking(false); window.udhToast('\ud83d\udd8d Saved. This part opens here from now on.'); search();
    } catch (err) { alert('The highlight was not saved: ' + err.message); }
  }

  // --------------------------------------------------------------------------- start
  async function loadContext() { V.ctx = await api('/api/pdf?' + location.hash.slice(1)); }
  async function start() {
    try {
      await loadContext();
      $('pvFile').textContent = V.ctx.title; $('pvFile').title = V.ctx.title; notePageLink(1); showPartName();
      const data = await (await fetch(await window.UDH.blobUrlFor(V.ctx.file))).arrayBuffer();
      const lib = await import(LIB + 'pdf.min.mjs');
      V.lib = lib; lib.GlobalWorkerOptions.workerSrc = LIB + 'pdf.worker.min.mjs';
      V.pdf = await lib.getDocument({ data, cMapUrl: LIB + 'cmaps/', cMapPacked: true, standardFontDataUrl: LIB + 'standard_fonts/', wasmUrl: LIB + 'wasm/', useWasm: false }).promise;
      const allowed = await V.pdf.getPermissions();                              // null: the file has no restrictions
      V.canCopy = !allowed || Array.from(allowed).includes(lib.PermissionFlag.COPY);
    } catch (e) {
      console.error(e);
      return say('This PDF could not be opened here: ' + (e.message || e) + (V.ctx ? '. Try \u201cBrowser viewer\u201d.' : ''), 'bad');
    }
    $('pvPages').textContent = 'of ' + V.pdf.numPages; $('pvPage').max = V.pdf.numPages; $('pvPage').value = 1;
    const seen = new IntersectionObserver((es) => es.forEach((e) => {
      const s = V.sheets[Number(e.target.dataset.page) - 1]; s.near = e.isIntersecting;
      if (s.near) draw(s); else { if (s.task) s.task.cancel(); s.drawn = 0; s.words = null; s.div.querySelectorAll('canvas,.textLayer').forEach((n) => n.remove()); }
    }), { root: $('pvScroll'), rootMargin: '1200px' });
    for (let n = 1; n <= V.pdf.numPages; n++) {
      const vp = (await V.pdf.getPage(n)).getViewport({ scale: 1 });
      const div = document.createElement('div'); div.className = 'pv-sheet'; div.dataset.page = n;
      const sheet = { num: n, w: vp.width, h: vp.height, div, near: false, drawn: 0 };
      div.addEventListener('pointerdown', (e) => startDrag(sheet, e));
      div.addEventListener('pointermove', (e) => { if (drag) place(drag.el, between(drag.p, spot(drag.sheet, e))); });
      div.addEventListener('pointerup', endDrag);
      div.addEventListener('pointercancel', () => { if (drag) { drag.el.remove(); drag = null; } });
      V.sheets.push(sheet);
    }
    V.zoom = normalZoom(); layout();
    $('pvScroll').append(...V.sheets.map((s) => s.div)); V.sheets.forEach((s) => seen.observe(s.div));
    if (V.ctx.page) goPage(V.ctx.page);
    notePage(); search();
  }
  function notePageLink(n) { $('pvNative').setAttribute('href', '/' + V.ctx.file.split('/').map(encodeURIComponent).join('/') + '#page=' + n); }

  $('pvPartBtn').addEventListener('click', () => V.ctx && openPicker($('pvPicker').hidden));
  $('pvPickInput').addEventListener('input', pickList);
  $('pvPickList').addEventListener('click', (e) => { const b = e.target.closest('.pv-pick'); if (b) choose(b.dataset.id); });
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('.pv-part')) openPicker(false); });
  $('pvWrong').addEventListener('click', () => V.ctx && V.ctx.part && window.openChangeDatasheet(V.ctx.part.component_id));
  document.addEventListener('udh:part-edited', (e) => {
    if (e.detail.removed) { say('The link was removed. This part has no datasheet now, so you can close this tab.', 'ok'); $('pvWrong').hidden = true; return; }
    setTimeout(() => { history.replaceState(null, '', '#part=' + encodeURIComponent(e.detail.component_id)); location.reload(); }, 700);          // open the new PDF at this part
  });
  $('pvPrev').addEventListener('click', () => step(-1));
  $('pvNext').addEventListener('click', () => step(1));
  let timer = null;
  const find = () => { clearTimeout(timer); if (!V.pdf) return; const q = $('pvFind').value.trim(); if (q === V.ask) return false; V.ask = norm(q).length >= 2 ? q : ''; search(); return true; };
  $('pvFind').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(find, 300); });
  $('pvFind').addEventListener('keydown', (e) => { if (e.key === 'Enter') { if (!find()) step(e.shiftKey ? -1 : 1); } else if (e.key === 'Escape') { $('pvFind').value = ''; find(); } });
  $('pvMark').addEventListener('click', () => {
    if (!V.pdf) return;
    if (!V.ctx.part) { say('First choose which part this highlight is for.', 'mark'); openPicker(true); return; }
    if (V.ask) { V.ask = ''; $('pvFind').value = ''; }
    setMarking(!V.marking);
  });
  $('pvUnmark').addEventListener('click', async () => {
    if (!confirm('Remove your own highlight for this part in this PDF?')) return;
    try { await api('/api/pdf/mark', { component_id: V.ctx.part.component_id, file: V.ctx.file, box: null }); await loadContext(); showPartName(); search(); } catch (e) { alert('Not removed: ' + e.message); }
  });
  $('pvPage').addEventListener('change', () => { const n = Math.max(1, Math.min(V.sheets.length, parseInt($('pvPage').value, 10) || 1)); $('pvPage').value = n; goPage(n); });
  $('pvIn').addEventListener('click', () => V.zoom && zoomTo(V.zoom * 1.2));
  $('pvOut').addEventListener('click', () => V.zoom && zoomTo(V.zoom / 1.2));
  $('pvZoom').addEventListener('click', () => V.sheets.length && zoomTo(normalZoom()));
  $('pvFit').addEventListener('click', () => V.sheets.length && zoomTo(fitWidth()));
  $('pvScroll').addEventListener('scroll', () => { if (V.sheets.length) notePage(); }, { passive: true });
  // Ctrl + mouse wheel (or a pinch on the touchpad) zooms the document, never the whole web page
  window.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault(); if (!V.sheets.length || !V.zoom) return;
    const r = $('pvScroll').getBoundingClientRect(); const lines = e.deltaMode === 1 ? 33 : 1;
    const d = Math.max(-150, Math.min(150, e.deltaY * lines)); const over = e.clientY >= r.top;
    zoomTo(V.zoom * Math.exp(-d * 0.0014), over ? e.clientX - r.left : undefined, over ? e.clientY - r.top : undefined);
  }, { passive: false });
  // Selecting is always possible; copying only when the PDF allows it
  document.addEventListener('copy', (e) => {
    const sel = document.getSelection(); if (V.canCopy || !sel.rangeCount) return;
    if (/^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName) || ![...document.querySelectorAll('.textLayer')].some((t) => sel.containsNode(t, true))) return;
    e.preventDefault(); window.udhToast('This PDF is protected against copying. Use \ud83d\udccb at the top to copy the part number from your database.');
  });
  document.addEventListener('dragstart', (e) => { if (!V.canCopy && e.target.nodeType && (e.target.parentElement || e.target).closest('.textLayer')) e.preventDefault(); });
  document.addEventListener('pointerup', () => document.querySelectorAll('.textLayer.selecting').forEach((t) => t.classList.remove('selecting')));
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && V.zoom && ['+', '=', '-', '0'].includes(e.key)) {
      e.preventDefault(); zoomTo(e.key === '0' ? normalZoom() : e.key === '-' ? V.zoom / 1.2 : V.zoom * 1.2);
    }
    if (document.querySelector('.modal-backdrop.show')) return;            // a popup is open: leave the keys to it
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('pvFind').focus(); $('pvFind').select(); }
    if (e.key === 'Escape') { openPicker(false); if (V.marking) setMarking(false); }
  });
  window.addEventListener('hashchange', () => location.reload());
  start();
})();
