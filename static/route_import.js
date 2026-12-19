/**
 * Ultimate Database Hunter - Route Chart importer (replaces import_route_chart.ps1)
 *
 * Reads a Route Chart Excel file (.xlsx / .xlsm) directly in the browser (an Excel file is a zip of
 * XML files; the browser's built-in DecompressionStream unzips it - no libraries, no scripts) and
 * merges it into database.json exactly like the old PowerShell importer did:
 *   - new SAJ(+suffix) projects are added with their units
 *   - existing projects get identity sync (SAJ, name, customer, city) and only MISSING units appended;
 *     verified unit specs and parts are never overwritten.
 */
(function (global) {
  'use strict';

  // ---- minimal zip reader (stored + deflate) ----
  async function inflateRaw(bytes) {
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function openZip(buf) {
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('This does not look like an Excel (.xlsx/.xlsm) file.');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const entries = new Map();
    const dec = new TextDecoder('utf-8');
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const offset = dv.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(buf, p + 46, nameLen));
      entries.set(name, { method, csize, offset });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return {
      has: (name) => entries.has(name),
      async text(name) {
        const e = entries.get(name);
        if (!e) return null;
        const lh = e.offset;
        const nLen = dv.getUint16(lh + 26, true);
        const xLen = dv.getUint16(lh + 28, true);
        const start = lh + 30 + nLen + xLen;
        const raw = new Uint8Array(buf, start, e.csize);
        const data = e.method === 0 ? raw : await inflateRaw(raw);
        return dec.decode(data);
      }
    };
  }

  const parseXml = (text) => new DOMParser().parseFromString(text, 'application/xml');
  const kids = (el, tag) => Array.from(el.children).filter((c) => c.localName === tag);
  const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

  /** Parse the Route Chart sheet -> ordered Map(sajKey -> project) */
  async function parseRouteChart(arrayBuffer) {
    const zip = await openZip(arrayBuffer);

    const shared = [];
    const ssText = await zip.text('xl/sharedStrings.xml');
    if (ssText) {
      const ss = parseXml(ssText);
      for (const si of Array.from(ss.getElementsByTagName('si'))) {
        const t = kids(si, 't');
        if (t.length) shared.push(t[0].textContent);
        else {
          const runs = kids(si, 'r');
          shared.push(runs.map((r) => kids(r, 't').map((x) => x.textContent).join('')).join(''));
        }
      }
    }

    const wb = parseXml(await zip.text('xl/workbook.xml'));
    const rels = parseXml(await zip.text('xl/_rels/workbook.xml.rels'));
    const relMap = new Map();
    for (const r of Array.from(rels.getElementsByTagName('Relationship'))) relMap.set(r.getAttribute('Id'), r.getAttribute('Target'));

    let sheetPath = null;
    for (const sh of Array.from(wb.getElementsByTagName('sheet'))) {
      if (/Route\s*chart/i.test(sh.getAttribute('name') || '')) {
        const rid = sh.getAttributeNS(REL_NS, 'id') || sh.getAttribute('r:id');
        let target = (relMap.get(rid) || '').replace(/^\//, '');
        if (!target.startsWith('xl/')) target = 'xl/' + target;
        sheetPath = target;
        break;
      }
    }
    if (!sheetPath) throw new Error("Could not find a 'Route chart' sheet in this file.");

    const sheet = parseXml(await zip.text(sheetPath));
    const rows = Array.from(sheet.getElementsByTagName('row'));
    if (rows.length < 3) throw new Error('Route chart sheet has fewer than 3 rows.');

    // Row 2 = headers, row 3+ = data.  B equip#, C SAJ, D suffix, E unit, M project, N customer, T district, V city, AD route
    const WANT = new Set(['B', 'C', 'D', 'E', 'M', 'N', 'T', 'V', 'AD']);
    const grouped = new Map();
    for (const row of rows.slice(2)) {
      const cols = {};
      for (const c of kids(row, 'c')) {
        const col = (c.getAttribute('r') || '').replace(/[0-9]/g, '');
        if (!WANT.has(col)) continue;
        const t = c.getAttribute('t');
        const v = kids(c, 'v')[0];
        let val = '';
        if (t === 's' && v) val = shared[parseInt(v.textContent, 10)] || '';
        else if (t === 'inlineStr') { const is = kids(c, 'is')[0]; val = is ? is.textContent : ''; }
        else if (v) val = v.textContent;
        cols[col] = String(val).trim();
      }
      const rawSaj = cols.C;
      if (!rawSaj) continue;
      const suffix = cols.D || '';
      const key = (rawSaj + suffix).toUpperCase();
      if (!grouped.has(key)) {
        grouped.set(key, {
          saj: key,
          project_name: cols.M || 'Project ' + key,
          customer: cols.N || cols.M,
          city: cols.V || null,
          district: cols.T || null,
          route: cols.AD || '',
          units: []
        });
      }
      const g = grouped.get(key);
      const unitNo = cols.E || '1';
      const unitLabel = /^\d+$/.test(unitNo) ? 'Unit ' + unitNo : unitNo;
      const equipNo = cols.B || '';
      if (!g.units.some((u) => u.unit_label === unitLabel)) {
        g.units.push({
          unit_label: unitLabel, equipment_no: equipNo, elevator_type: '', capacity: '', speed: '', drive_model: '',
          controller_model: '', floors: '', door_type: '', spec_source: 'Route Chart (Unverified)',
          notes: equipNo ? 'SAP Equip#: ' + equipNo + ' | Specs pending Parts List verification' : 'Specs pending Parts List verification'
        });
      }
    }
    return grouped;
  }

  /**
   * @param {File} file
   * @param {{limit?:number, all?:boolean, includeSaj?:string[]}} opts  (limit default 15 like the old tool; all=true imports everything)
   */
  async function importRouteChart(file, opts) {
    const o = Object.assign({ limit: 15, all: false, includeSaj: [] }, opts || {});
    const grouped = await parseRouteChart(await file.arrayBuffer());

    return global.UDH.withLock(async () => {
      const db = await global.UDH.readDb();
      const existing = new Map();
      db.projects.forEach((p, i) => existing.set(String(p.saj).trim().toUpperCase(), i));

      const selected = [];
      for (const inc of o.includeSaj) {
        const k = String(inc || '').trim().toUpperCase();
        if (k && grouped.has(k) && !selected.includes(k)) selected.push(k);
      }
      for (const k of grouped.keys()) {
        if (!o.all && o.limit > 0 && selected.length >= o.limit) break;
        if (!selected.includes(k)) selected.push(k);
      }

      const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
      let added = 0, unitsAppended = 0, synced = 0;
      for (const k of selected) {
        const src = grouped.get(k);
        if (existing.has(k)) {
          const p = db.projects[existing.get(k)];
          p.saj = src.saj;
          p.project_name = src.project_name;
          p.client_customer = src.customer;
          if (src.city) p.city = src.city;
          const have = new Set((Array.isArray(p.units) ? p.units : []).map((u) => String(u.unit_label).trim().toUpperCase()));
          const list = Array.isArray(p.units) ? p.units.slice() : [];
          for (const su of src.units) {
            const uk = su.unit_label.trim().toUpperCase();
            if (!have.has(uk)) { list.push(su); have.add(uk); unitsAppended++; }
          }
          p.units = list;
          synced++;
        } else {
          db.projects.push({
            saj: src.saj, project_name: src.project_name, client_customer: src.customer, region: 'WR', city: src.city,
            building_type: null,
            remarks: src.route ? 'Route: ' + src.route + ' | Source: Route Chart (Specs Unverified)' : 'Source: Route Chart (Specs Unverified)',
            created_at: now, updated_at: now, units: src.units
          });
          existing.set(k, db.projects.length - 1);
          added++;
        }
      }
      await global.UDH.writeDb(db);
      return { totalInChart: grouped.size, processed: selected.length, newProjects: added, updatedProjects: synced, unitsAppended };
    });
  }

  global.UDH = global.UDH || {};
  global.UDH.importRouteChart = importRouteChart;
  global.UDH.parseRouteChart = parseRouteChart;
})(window);
