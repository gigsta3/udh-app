/* Parts & Alternatives tab: encode a part and its forward alternatives (a one-way web).
   Example: A -> B, C   B -> D   D -> E.  Plain browser JS, talks to the /api/lineage and /api/substitutes routes. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  const RELATIONS = ['Alternative', 'Confirmed Replacement', 'Approved Equivalent', 'Superseded By', 'Compatible (with modification)'];

  const S = { selectedId: null, searchTimer: null, pickTimer: null, linkFrom: null, pickedId: null, editEdge: null };

  async function api(url, body) {
    const opt = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const r = await fetch(url, opt);
    let j = {}; try { j = await r.json(); } catch (e) { /* ignore */ }
    if (!r.ok) throw new Error(j.message || ('Request failed (' + r.status + ')'));
    return j;
  }
  const toast = (m) => (typeof showToast === 'function' ? showToast(m) : alert(m));
  const partLine = (p) => (p.oem_part_number ? '<code class="alt-pn">' + esc(p.oem_part_number) + '</code>' : '<span class="text-muted">no part #</span>')
    + (p.sap_number ? ' <span class="alt-sap">SAP ' + esc(p.sap_number) + '</span>' : ' <span class="alt-nosap">no SAP#</span>');

  // ----- left: search list -----
  async function loadList() {
    const q = $('altSearchInput').value.trim();
    $('altSearchClear').style.display = q ? '' : 'none';
    let data;
    try { data = await api('/api/components?q=' + encodeURIComponent(q)); } catch (e) { return; }
    const list = (data.components || data || []).slice(0, 200);
    const box = $('altPartList');
    if (!list.length) { box.innerHTML = '<div class="alt-empty">No parts found.</div>'; return; }
    box.innerHTML = list.map((c) => {
      const n = (c.all_substitutes || []).length;
      return '<button type="button" class="alt-item' + (String(c.component_id) === String(S.selectedId) ? ' active' : '') + '" data-id="' + esc(c.component_id) + '">'
        + '<span class="alt-item-name">' + esc(c.material_name || '(no name)') + '</span>'
        + '<span class="alt-item-sub">' + esc(c.oem_part_number || '—') + (c.sap_number ? ' · SAP ' + esc(c.sap_number) : '') + '</span>'
        + (n ? '<span class="alt-badge">→ ' + n + '</span>' : '') + '</button>';
    }).join('');
  }

  // ----- right: tree for the selected part -----
  function nodeHtml(n, forward) {
    const p = n.part, e = n.edge;
    const kids = (n.children || []).map((k) => nodeHtml(k, forward)).join('');
    const unlinkFrom = forward ? n.edge_from : n.edge_from, unlinkTo = n.edge_to;
    return '<li><div class="alt-node' + (n.truncated ? ' alt-trunc' : '') + '">'
      + '<div class="alt-node-main"><a href="#" class="alt-open" data-id="' + esc(p.id) + '" title="Open this part as the centre of the web"><strong>' + esc(p.material_name || '(no name)') + '</strong></a><br>' + partLine(p)
      + (n.truncated ? ' <span class="alt-nosap">(chain continues – open this part to see more)</span>' : '') + '</div>'
      + '<div class="alt-node-meta"><span class="alt-rel">' + esc(e.relation_type || 'Alternative') + '</span>'
      + (e.notes ? '<span class="alt-note">' + esc(e.notes) + '</span>' : '') + '</div>'
      + '<div class="alt-node-actions">'
      + (forward ? '<button type="button" class="btn btn-secondary btn-sm alt-add" data-from="' + esc(p.id) + '" title="Add an alternative for this part">+ Alt</button>' : '')
      + '<button type="button" class="btn btn-secondary btn-sm alt-edit" data-from="' + esc(unlinkFrom) + '" data-to="' + esc(unlinkTo) + '" data-rel="' + esc(e.relation_type || '') + '" data-notes="' + esc(e.notes || '') + '" data-source="' + esc(e.reference_source || '') + '" title="Edit relation / note">✎</button>'
      + '<button type="button" class="btn btn-secondary btn-sm alt-unlink" data-from="' + esc(unlinkFrom) + '" data-to="' + esc(unlinkTo) + '" title="Remove this link (the parts stay in the catalog)">✕</button>'
      + '</div></div>' + (kids ? '<ul class="alt-tree">' + kids + '</ul>' : '') + '</li>';
  }

  async function showPart(id) {
    S.selectedId = id;
    const pane = $('altDetail');
    pane.innerHTML = '<div class="alt-empty">Loading…</div>';
    let d;
    try { d = await api('/api/lineage/' + encodeURIComponent(id)); } catch (e) { pane.innerHTML = '<div class="alt-empty">' + esc(e.message) + '</div>'; return; }
    const p = d.part;
    let h = '<div class="alt-head"><div><h3>' + esc(p.material_name || '(no name)') + '</h3><div>' + partLine(p)
      + (p.category ? ' <span class="alt-note">' + esc(p.category) + '</span>' : '') + '</div></div>'
      + '<button type="button" class="btn btn-primary btn-sm alt-add" data-from="' + esc(p.id) + '">+ Add alternative</button></div>';

    if ((d.predecessors || []).length) {
      h += '<div class="alt-sec"><div class="alt-sec-title">⬅ This part replaces / is an alternative of</div><ul class="alt-tree alt-root">'
        + d.predecessors.map((n) => nodeHtml(n, false)).join('') + '</ul></div>';
    }
    h += '<div class="alt-sec"><div class="alt-sec-title">➡ Alternatives (follow the chain forward)</div>';
    h += (d.successors || []).length
      ? '<ul class="alt-tree alt-root">' + d.successors.map((n) => nodeHtml(n, true)).join('') + '</ul>'
      : '<div class="alt-empty">No alternatives encoded yet. Press “+ Add alternative”.</div>';
    h += '</div>';

    h += '<div class="alt-sec"><div class="alt-sec-title">📍 Used in project units</div>';
    h += (d.used_in || []).length
      ? '<div class="alt-used">' + d.used_in.map((u) => '<a class="alt-chip" href="index.html?saj=' + encodeURIComponent(u.saj) + '" title="' + esc(u.project_name) + '">SAJ ' + esc(u.saj) + ' · ' + esc(u.unit_label) + ' ×' + esc(u.quantity) + '</a>').join('') + '</div>'
      : '<div class="alt-empty">This exact part is not used in any project unit yet.</div>';
    h += '</div>';
    pane.innerHTML = h;
    document.querySelectorAll('#altPartList .alt-item').forEach((b) => b.classList.toggle('active', b.dataset.id === String(id)));
  }

  // ----- link modal -----
  function openLink(fromId) {
    S.linkFrom = fromId; S.pickedId = null; S.editEdge = null;
    $('altModalTitle').textContent = '➕ Add alternative';
    $('altPickBlock').style.display = '';
    $('altPickInput').value = ''; $('altPickResults').innerHTML = ''; $('altPicked').textContent = '';
    ['altNewName', 'altNewPart', 'altNewSap', 'altNotes', 'altSource'].forEach((i) => { $(i).value = ''; });
    setRelation('Alternative');
    $('altNewBlock').open = false;
    openModal('altLinkModal');
    setTimeout(() => $('altPickInput').focus(), 50);
  }
  // Links made elsewhere use other wordings (e.g. "Direct Supersession"): offer the current one too, so saving never erases it
  function setRelation(value) {
    const list = RELATIONS.includes(value) ? RELATIONS : [value].concat(RELATIONS);
    $('altRelation').innerHTML = list.map((r) => '<option value="' + esc(r) + '">' + esc(r) + '</option>').join('');
    $('altRelation').value = value;
  }
  function openEdit(from, to, rel, notes, source) {
    S.editEdge = { from, to }; S.linkFrom = from;
    $('altModalTitle').textContent = '✎ Edit link';
    $('altPickBlock').style.display = 'none';
    setRelation(rel || 'Alternative');
    $('altNotes').value = notes || '';
    $('altSource').value = source || '';
    openModal('altLinkModal');
  }
  async function pickSearch() {
    const q = $('altPickInput').value.trim();
    const box = $('altPickResults');
    if (!q) { box.innerHTML = ''; return; }
    let data; try { data = await api('/api/components?q=' + encodeURIComponent(q)); } catch (e) { return; }
    const list = (data.components || data || []).filter((c) => String(c.component_id) !== String(S.linkFrom)).slice(0, 30);
    box.innerHTML = list.length ? list.map((c) => '<button type="button" class="alt-pick" data-id="' + esc(c.component_id) + '"><strong>' + esc(c.material_name || '(no name)')
      + '</strong><br><small>' + esc(c.oem_part_number || '—') + (c.sap_number ? ' · SAP ' + esc(c.sap_number) : '') + '</small></button>').join('')
      : '<div class="alt-empty">No match. Use “Not in the catalog yet?” below to create it.</div>';
  }
  async function submitLink(ev) {
    ev.preventDefault();
    const rel = $('altRelation').value, notes = $('altNotes').value.trim(), src = $('altSource').value.trim();
    try {
      if (S.editEdge) {
        await api('/api/substitutes/update', { original_component_id: S.editEdge.from, substitute_component_id: S.editEdge.to, relation_type: rel, notes, reference_source: src });
      } else {
        const body = { original_component_id: S.linkFrom, relation_type: rel, notes, reference_source: src };
        if (S.pickedId) body.substitute_component_id = S.pickedId;
        else body.new_part = { material_name: $('altNewName').value, oem_part_number: $('altNewPart').value, sap_number: $('altNewSap').value };
        await api('/api/substitutes/link', body);
      }
      closeModal('altLinkModal');
      toast('Saved');
      await showPart(S.selectedId); loadList();
    } catch (e) { toast(e.message); }
  }

  // ----- new part modal -----
  async function submitNewPart(ev) {
    ev.preventDefault();
    try {
      const r = await api('/api/parts/create', { material_name: $('npName').value, oem_part_number: $('npPart').value, sap_number: $('npSap').value });
      closeModal('altNewPartModal');
      ['npName', 'npPart', 'npSap'].forEach((i) => { $(i).value = ''; });
      toast(r.status === 'exists' ? 'Already in the catalog – opened it' : 'Part added');
      await loadList(); showPart(r.component_id);
    } catch (e) { toast(e.message); }
  }

  function init() {
    const tabBtn = document.querySelector('.tab-btn[data-tab="tab-alternatives"]');
    if (!tabBtn) return;
    let loaded = false;
    tabBtn.addEventListener('click', () => { if (!loaded) { loaded = true; loadList(); } });

    const deb = (fn) => { clearTimeout(S.searchTimer); S.searchTimer = setTimeout(fn, 120); };
    $('altSearchInput').addEventListener('input', () => deb(loadList));
    $('altSearchInput').addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('altSearchInput').value = ''; loadList(); } });
    $('altSearchClear').addEventListener('click', () => { $('altSearchInput').value = ''; loadList(); $('altSearchInput').focus(); });
    $('altPartList').addEventListener('click', (e) => { const b = e.target.closest('.alt-item'); if (b) showPart(b.dataset.id); });

    $('altDetail').addEventListener('click', async (e) => {
      const open = e.target.closest('.alt-open'); if (open) { e.preventDefault(); showPart(open.dataset.id); return; }
      const add = e.target.closest('.alt-add'); if (add) { openLink(add.dataset.from); return; }
      const ed = e.target.closest('.alt-edit'); if (ed) { openEdit(ed.dataset.from, ed.dataset.to, ed.dataset.rel, ed.dataset.notes, ed.dataset.source); return; }
      const un = e.target.closest('.alt-unlink');
      if (un && confirm('Remove this link? The parts themselves stay in the catalog.')) {
        try { await api('/api/substitutes/unlink', { original_component_id: un.dataset.from, substitute_component_id: un.dataset.to }); toast('Link removed'); await showPart(S.selectedId); loadList(); }
        catch (err) { toast(err.message); }
      }
    });

    setRelation('Alternative');
    $('altPickInput').addEventListener('input', () => { clearTimeout(S.pickTimer); S.pickTimer = setTimeout(pickSearch, 120); });
    $('altPickResults').addEventListener('click', (e) => {
      const b = e.target.closest('.alt-pick'); if (!b) return;
      S.pickedId = b.dataset.id;
      $('altPicked').innerHTML = '✔ Selected: <strong>' + b.querySelector('strong').innerHTML + '</strong> <small>' + b.querySelector('small').innerHTML + '</small>';
      document.querySelectorAll('#altPickResults .alt-pick').forEach((x) => x.classList.toggle('active', x === b));
    });
    ['altNewName', 'altNewPart', 'altNewSap'].forEach((i) => $(i).addEventListener('input', () => { if ($(i).value) { S.pickedId = null; $('altPicked').textContent = ''; } }));
    $('altLinkForm').addEventListener('submit', submitLink);
    $('altCancelBtn').addEventListener('click', () => closeModal('altLinkModal'));
    $('altCloseBtn').addEventListener('click', () => closeModal('altLinkModal'));

    $('altNewPartBtn').addEventListener('click', () => { openModal('altNewPartModal'); setTimeout(() => $('npName').focus(), 50); });
    $('npForm').addEventListener('submit', submitNewPart);
    $('npCancelBtn').addEventListener('click', () => closeModal('altNewPartModal'));
    $('npCloseBtn').addEventListener('click', () => closeModal('altNewPartModal'));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
