/* Catalog tool: "Possible duplicates" report (same part # ignoring dashes/spaces, or same SAP#). Read-only. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  async function load() {
    const box = $('dupReportBody');
    box.innerHTML = '<div class="alt-empty">Checking the catalog…</div>';
    openModal('dupReportModal');
    let d;
    try { d = await (await fetch('/api/parts/duplicates')).json(); } catch (e) { box.innerHTML = '<div class="alt-empty">Could not check: ' + esc(e.message) + '</div>'; return; }
    if (!d.count) { box.innerHTML = '<div class="alt-empty">✅ No duplicates found. Every part number and SAP# appears once.</div>'; return; }
    box.innerHTML = '<p class="text-muted" style="margin-top:0">' + d.count + ' group(s) of parts that look like the same part entered more than once. Open each one to compare. Nothing is changed automatically.</p>'
      + d.groups.map((g) => '<div class="dup-group"><div class="dup-group-title">' + esc(g.kind) + ': <code>' + esc(g.key) + '</code> · ' + g.parts.length + ' entries</div>'
        + g.parts.map((p) => '<div class="dup-row"><div><strong>' + esc(p.material_name || '(no name)') + '</strong> <code>' + esc(p.oem_part_number || '-') + '</code>'
          + (p.sap_number ? ' SAP <code>' + esc(p.sap_number) + '</code>' : ' <span class="text-muted">no SAP#</span>')
          + '<div class="dup-used">' + (p.used_in.length ? p.used_in.slice(0, 5).map((u) => 'SAJ ' + esc(u.saj) + ' (' + esc(u.unit_label) + ')').join(', ') + (p.used_in.length > 5 ? ' +' + (p.used_in.length - 5) + ' more' : '') : 'not used in any project') + '</div></div>'
          + '<button type="button" class="btn btn-secondary btn-sm dup-open" data-id="' + esc(p.component_id) + '">Open</button></div>').join('') + '</div>').join('');
  }

  function init() {
    const btn = $('dupReportBtn'); if (!btn) return;
    btn.addEventListener('click', load);
    $('dupReportClose').addEventListener('click', () => closeModal('dupReportModal'));
    $('dupReportDone').addEventListener('click', () => closeModal('dupReportModal'));
    $('dupReportBody').addEventListener('click', (e) => {
      const b = e.target.closest('.dup-open'); if (!b) return;
      closeModal('dupReportModal');
      if (typeof showComponentDetails === 'function') showComponentDetails(b.dataset.id);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
