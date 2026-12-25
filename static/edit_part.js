/* Edit an existing part (name, part #, SAP#, price, category, specifications) and, when opened from a project,
   that project's unit, quantity and remarks. Shared by the main page and the Project Overview.
   Load at the end of <body>. After a save the page gets a "udh:part-edited" event. */
(function (g) {
  'use strict';
  const CATEGORIES = ['Door System', 'Traction & Machine', 'Brake System', 'Drive & Inverter', 'Controller & Electronics', 'Car & Cabin',
    'Shaft & Hoistway', 'Safety & Governor', 'Pit Equipment', 'Escalator Specific', 'Elevator Spare'];
  const $ = (id) => document.getElementById(id);
  let current = null;                                  // { id, rowId }

  const box = document.createElement('div');
  box.className = 'modal-backdrop'; box.id = 'editPartModal';
  box.innerHTML = `
    <div class="modal-dialog">
      <div class="modal-header"><h3>✏️ Edit Part</h3><button type="button" class="modal-close-btn" id="epClose">✕</button></div>
      <form id="epForm">
        <div class="modal-body">
          <div class="form-group"><label for="epName">Component / Material Name *:</label><input type="text" id="epName" required></div>
          <div class="form-row">
            <div class="form-group col-6"><label for="epPart">Part Number:</label><input type="text" id="epPart"></div>
            <div class="form-group col-6"><label for="epSap">SAP#:</label><input type="text" id="epSap"></div>
          </div>
          <div class="form-row">
            <div class="form-group col-6"><label for="epPrice">Base Price (SAR):</label><input type="number" step="0.01" min="0" id="epPrice" placeholder="empty = no price yet"></div>
            <div class="form-group col-6"><label for="epCategory">Category:</label><select id="epCategory"></select></div>
          </div>
          <div class="form-group"><label for="epSpecs">Specifications / Remarks:</label><textarea id="epSpecs" rows="3"></textarea></div>
          <div class="ep-shared" id="epShared"></div>
          <div id="epRow">
            <h4 class="ep-row-title" id="epRowTitle"></h4>
            <div class="form-row">
              <div class="form-group col-6"><label for="epUnit">Unit / Car:</label><input type="text" id="epUnit"></div>
              <div class="form-group col-6"><label for="epQty">Quantity:</label><input type="number" step="1" min="1" id="epQty"></div>
            </div>
            <div class="form-group"><label for="epNotes">Project remarks:</label><textarea id="epNotes" rows="2"></textarea></div>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="epCancel">Cancel</button>
          <button type="submit" class="btn btn-primary" id="epSave">Save changes</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(box);

  const close = () => { box.classList.remove('show'); current = null; };
  const val = (v) => (v === null || v === undefined ? '' : String(v));

  g.openEditPart = async function (componentId, projectComponentId) {
    try {
      const res = await fetch('/api/components/' + componentId);
      const c = await res.json();
      if (!res.ok) throw new Error(c.message);
      const row = (c.usages || []).find((u) => String(u.project_component_id) === String(projectComponentId)) || null;
      current = { id: c.id, rowId: row ? row.project_component_id : null };
      $('epName').value = val(c.material_name); $('epPart').value = val(c.oem_part_number); $('epSap').value = val(c.sap_number);
      $('epPrice').value = Number(c.base_price) > 0 ? c.base_price : ''; $('epSpecs').value = val(c.specifications);
      const cats = CATEGORIES.includes(c.category) || !c.category ? CATEGORIES : [c.category].concat(CATEGORIES);
      $('epCategory').replaceChildren(...cats.map((x) => new Option(x, x)));
      $('epCategory').value = c.category || 'Elevator Spare';
      const sajs = Array.from(new Set((c.usages || []).map((u) => 'SAJ ' + u.saj)));
      $('epShared').textContent = sajs.length > 1 ? 'The fields above are shared: this part is used in ' + sajs.join(', ') + ', and changes show in all of them.' : '';
      $('epRow').style.display = row ? '' : 'none';
      if (row) {
        $('epRowTitle').textContent = 'Only for SAJ ' + row.saj;
        $('epUnit').value = val(row.unit_label); $('epQty').value = val(row.quantity) || 1; $('epNotes').value = val(row.notes);
      }
      box.classList.add('show');
      $('epName').focus();
    } catch (e) { alert('Could not open this part: ' + (e.message || e)); }
  };

  async function send(allowDuplicate) {
    const body = {
      component_id: current.id, material_name: $('epName').value, oem_part_number: $('epPart').value, sap_number: $('epSap').value,
      base_price: $('epPrice').value, category: $('epCategory').value, specifications: $('epSpecs').value, allow_duplicate: allowDuplicate
    };
    if (current.rowId !== null) body.row = { project_component_id: current.rowId, unit_label: $('epUnit').value, quantity: $('epQty').value, notes: $('epNotes').value };
    return (await fetch('/api/components/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  }
  $('epForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!current || $('epSave').disabled) return;
    $('epSave').disabled = true;
    try {
      let r = await send(false);
      if (r.status === 'duplicate') {
        if (!confirm(r.message + '\n\nSave anyway?')) return;
        r = await send(true);
      }
      if (r.status !== 'ok') throw new Error(r.message || 'not saved');
      const id = current.id;
      close();
      g.udhToast('✅ Part saved');
      document.dispatchEvent(new CustomEvent('udh:part-edited', { detail: { component_id: id } }));
    } catch (e) { alert('The part was not saved: ' + (e.message || e)); } finally { $('epSave').disabled = false; }
  });
  $('epClose').addEventListener('click', close);
  $('epCancel').addEventListener('click', close);
})(window);
