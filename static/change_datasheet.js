/* "Change datasheet" popup: link a part (or every part with the same drawing number) to another PDF, or remove the link.
   Shared by the main page, the Project Overview and the PDF viewer. Load at the end of <body>.
   After a save the page gets a "udh:part-edited" event with detail.datasheet = true. The old PDF always stays in the folder. */
(function (g) {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const NONE = '-none-', UPLOAD = '-upload-';
  let ctx = null, chosen = '', upload = null;          // chosen: a file path, NONE, UPLOAD or '' (nothing yet)

  const box = document.createElement('div');
  box.className = 'modal-backdrop'; box.id = 'changeDsModal';
  box.innerHTML = `
    <div class="modal-dialog">
      <div class="modal-header"><h3 id="cdTitle">📄 Change datasheet</h3><button type="button" class="modal-close-btn" id="cdClose">✕</button></div>
      <form id="cdForm">
        <div class="modal-body">
          <div class="cd-now" id="cdNow"></div>
          <div class="cd-find">
            <input type="text" id="cdSearch" placeholder="Search PDFs by code, title or drawing number…" autocomplete="off">
            <button type="button" class="btn btn-secondary" id="cdUpload">📤 Upload a new PDF</button>
            <input type="file" id="cdFile" accept="application/pdf,.pdf" hidden>
          </div>
          <div class="cd-hint" id="cdHint"></div>
          <div class="cd-list" id="cdList" role="radiogroup" aria-label="Datasheets"></div>
          <fieldset class="cd-scope" id="cdScope">
            <legend>Change it for</legend>
            <label><input type="radio" name="cdScope" value="part"> <span>Only this part</span></label>
            <label id="cdDrawingRow"><input type="radio" name="cdScope" value="drawing"> <span id="cdDrawing"></span></label>
          </fieldset>
          <div class="cd-note" id="cdNote"></div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="cdCancel">Cancel</button>
          <button type="submit" class="btn btn-primary" id="cdSave" disabled>Save</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(box);

  const close = () => { box.classList.remove('show'); ctx = null; upload = null; };
  const scope = () => (box.querySelector('input[name="cdScope"]:checked') || {}).value || 'part';
  const target = () => (chosen === NONE ? '' : chosen === UPLOAD ? null : chosen);          // null: a file that is not in the folder yet
  const parts = (n) => n + (n === 1 ? ' part' : ' parts');

  function row(value, title, sub, tag, path) {
    return '<div class="cd-row"><label><input type="radio" name="cdPick" value="' + esc(value) + '"' + (value === chosen ? ' checked' : '') + '><span><strong>' + esc(title) + '</strong>' + tag
      + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span></label>'
      + (path ? '<a href="/' + path.split('/').map(encodeURIComponent).join('/') + '" target="_blank" rel="noopener" title="Look at this PDF first (opens in a new tab)">👁️ View</a>' : '') + '</div>';
  }
  function list() {
    const q = $('cdSearch').value.trim();
    const files = ctx.files.filter((f) => g.UDHSearch.test(q, [f.doc_code, f.title, f.file_path].concat(f.drawings), f.drawings));
    let html = upload ? row(UPLOAD, upload.name, 'New file, added to your data folder when you save', ' <em class="cd-tag">New</em>') : '';
    html += files.map((f) => row(f.file_path, f.doc_code, f.title, (f.current ? ' <em class="cd-tag cd-cur">Linked now</em>' : '')
      + (f.lists_drawing ? ' <em class="cd-tag cd-sug">Covers ' + esc(ctx.part.assembly_dwg) + '</em>' : ''), f.file_path)).join('');
    if (!files.length) html += '<div class="cd-empty">' + (q ? 'No PDF matches your search.' : 'There are no datasheet PDFs in your data folder yet. Upload one.') + '</div>';
    if (ctx.part.datasheet_path) html += row(NONE, 'No datasheet', 'Remove the link. The PDF stays in your folder.', '');
    $('cdList').innerHTML = html;
  }
  function update() {
    const to = target(), paths = scope() === 'drawing' ? ctx.drawing_paths : [ctx.part.datasheet_path];
    const n = chosen ? paths.filter((p) => p !== to).length : 0;
    const save = $('cdSave'); save.disabled = !n;
    save.textContent = !chosen ? 'Save' : !n ? 'Nothing to change' : (chosen === NONE ? 'Remove from ' : 'Change ') + parts(n);
    const other = scope() === 'drawing' && n ? new Set(ctx.drawing_paths.filter((p) => p !== to && p !== ctx.part.datasheet_path)).size : 0;
    $('cdNote').textContent = [
      other ? 'Some of these parts are linked to a different PDF now. They will all get the same one.' : '',
      n && ctx.has_page ? 'A page number saved for the old PDF is cleared, because it would not fit the new one.' : ''
    ].filter(Boolean).join(' ');
  }

  g.openChangeDatasheet = async function (componentId) {
    try {
      const res = await fetch('/api/parts/datasheet?part=' + encodeURIComponent(componentId));
      const c = await res.json();
      if (!res.ok) throw new Error(c.message);
      ctx = c; upload = null; chosen = c.part.datasheet_path; $('cdSearch').value = ''; $('cdFile').value = '';
      const cur = c.files.find((f) => f.current);
      if (!cur) chosen = '';
      $('cdTitle').textContent = c.part.datasheet_path ? '📄 Change datasheet' : '📄 Add datasheet';
      $('cdNow').innerHTML = '<strong>' + esc(c.part.material_name || '(no name)') + '</strong> <code>' + esc(c.part.oem_part_number || '-') + '</code>'
        + (c.part.assembly_dwg ? '<br>Drawing number: <code>' + esc(c.part.assembly_dwg) + '</code>' : '')
        + '<br>Linked now: ' + (c.part.datasheet_path ? esc(c.part.datasheet_code || c.part.datasheet_path) + (cur ? '' : ' (this file is not in your data folder)') : 'no datasheet');
      $('cdHint').textContent = c.not_in_folder.length && !c.files.some((f) => f.lists_drawing) ? '💡 Your records say ' + c.not_in_folder.join(' and ') + (c.not_in_folder.length > 1 ? ' cover' : ' covers') + ' this drawing number, but the PDF is not in your data folder. If you have it, upload it here.' : '';
      const many = c.drawing_paths.length > 1;
      $('cdScope').style.display = many ? '' : 'none';
      $('cdDrawing').textContent = 'All ' + parts(c.drawing_paths.length) + ' with drawing number ' + c.part.assembly_dwg;
      // The whole drawing is offered first only when all its parts share the same link today
      const together = many && c.drawing_paths.every((p) => p === c.part.datasheet_path);
      box.querySelector('input[name="cdScope"][value="' + (together ? 'drawing' : 'part') + '"]').checked = true;
      list(); update(); box.classList.add('show'); $('cdList').scrollTop = 0; $('cdSearch').focus();
    } catch (e) { alert('Could not open this: ' + (e.message || e)); }
  };

  function take(file) {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name)) { alert('Please choose a PDF file.'); return; }
    upload = file; chosen = UPLOAD; $('cdSearch').value = ''; list(); update(); $('cdList').scrollTop = 0;
  }
  const readFile = (file) => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => bad(new Error('The file could not be read.')); r.readAsDataURL(file); });

  $('cdForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!ctx || $('cdSave').disabled) return;
    const id = ctx.part.component_id, label = $('cdSave').textContent; $('cdSave').disabled = true; $('cdSave').textContent = 'Saving…';
    try {
      const body = { component_id: id, scope: scope(), file_path: target() };
      if (chosen === UPLOAD) body.upload = { file_name: upload.name, dataUrl: await readFile(upload) };
      const res = await fetch('/api/parts/datasheet', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const r = await res.json();
      if (!res.ok) throw new Error(r.message || 'not saved');
      close();
      if (g.udhToast) g.udhToast('✅ ' + r.message);
      document.dispatchEvent(new CustomEvent('udh:part-edited', { detail: { component_id: id, datasheet: true, removed: !r.datasheet_path } }));
    } catch (e) { alert('The datasheet was not changed: ' + (e.message || e)); $('cdSave').disabled = false; $('cdSave').textContent = label; }
  });
  $('cdList').addEventListener('change', (e) => { if (e.target.name === 'cdPick') { chosen = e.target.value; update(); } });
  $('cdScope').addEventListener('change', update);
  $('cdSearch').addEventListener('input', (e) => { if (ctx) list(); e.stopPropagation(); });
  $('cdSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });      // Enter searches, it never saves
  $('cdUpload').addEventListener('click', () => $('cdFile').click());
  $('cdFile').addEventListener('change', () => { take($('cdFile').files[0]); $('cdFile').value = ''; });
  box.addEventListener('dragover', (e) => e.preventDefault());
  box.addEventListener('drop', (e) => { e.preventDefault(); if (ctx) take(e.dataTransfer.files[0]); });
  $('cdClose').addEventListener('click', close);
  $('cdCancel').addEventListener('click', close);
})(window);
