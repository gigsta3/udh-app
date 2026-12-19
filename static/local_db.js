/**
 * Ultimate Database Hunter — Direct-Disk HTTPS Edition (File System Access API)
 * Zero scripts (.bat/.cmd/.ps1/.py/.vbs), zero server, 100% original file fidelity.
 * Reads & writes data/database.json and raw binary files in data/media/ directly on local disk.
 * Automatically falls back to manual Load/Save JSON when opened via file:// or unsupported browsers.
 */
(function (global) {
  'use strict';

  const IDB_NAME = 'UDH_DirectDisk_Store_v2';
  const IDB_VERSION = 1;
  const STORE_META = 'meta';
  const STORE_BLOBS = 'blobs';

  const EMPTY_DB = () => ({
    version: '1.0',
    lastUpdated: new Date().toISOString(),
    projects: [],
    datasheets: [],
    components: [],
    project_components: [],
    substitutes: [],
    media: []
  });

  function nowSql() {
    return new Date().toISOString().replace('T', ' ').slice(0, 19);
  }

  function normalizeSaj(sajStr) {
    if (!sajStr) return '';
    const clean = String(sajStr).trim();
    const m = clean.match(/(\d+[A-Za-z]*)/);
    if (m && m[1].length >= 3) return m[1].toUpperCase();
    return clean.toUpperCase();
  }

  function normalizeDwgStem(val) {
    if (!val) return '';
    return String(val).trim().toLowerCase().replace(/^(ya|ba|ca|km|ye|be|ka|bx|ke|yx)/i, '');
  }

  function openIdb() {
    return new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = (e) => {
          const idb = e.target.result;
          if (!idb.objectStoreNames.contains(STORE_META)) idb.createObjectStore(STORE_META);
          if (!idb.objectStoreNames.contains(STORE_BLOBS)) idb.createObjectStore(STORE_BLOBS);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (err) {
        reject(err);
      }
    });
  }

  async function idbGet(storeName, key) {
    const idb = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPut(storeName, key, val) {
    const idb = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).put(val, key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbDelete(storeName, key) {
    const idb = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = idb.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).delete(key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }

  function dataUrlToBlob(dataUrl) {
    const parts = dataUrl.split(',');
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
    const bstr = atob(parts[1] || '');
    let n = bstr.length;
    const u8 = new Uint8Array(n);
    while (n--) u8[n] = bstr.charCodeAt(n);
    return new Blob([u8], { type: mime });
  }

  function nextId(arr, field = 'id') {
    let max = 0;
    for (let i = 0; i < arr.length; i++) {
      const v = Number(arr[i][field]);
      if (!isNaN(v) && v > max) max = v;
    }
    return max + 1;
  }

  function parseDelimitedText(text) {
    const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = clean.split('\n').filter(l => l.trim().length > 0);
    if (!lines.length) return [];
    const first = lines[0];
    const sep = (first.split('\t').length > first.split(',').length) ? '\t' : ',';

    const rows = [];
    for (const line of lines) {
      const cols = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
          if (ch === '"' && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else if (ch === '"') {
            inQuotes = false;
          } else {
            cur += ch;
          }
        } else {
          if (ch === '"') {
            inQuotes = true;
          } else if (ch === sep) {
            cols.push(cur.trim());
            cur = '';
          } else {
            cur += ch;
          }
        }
      }
      cols.push(cur.trim());
      rows.push(cols);
    }
    return rows;
  }

  function normalizeRelPath(filePath) {
    if (!filePath) return '';
    return String(filePath).replace(/\\/g, '/').replace(/^\/+/, '').replace(/^data\//i, '').toLowerCase();
  }

  class DirectDiskDatabaseEngine {
    constructor() {
      this.db = EMPTY_DB();
      this.isLoaded = false;
      this.isDirty = false;
      this.sourceLabel = 'Not Connected';
      this.mode = 'none'; // 'direct-disk' | 'manual' | 'none'

      this.supportsDirectDisk = typeof global.showDirectoryPicker === 'function' && global.isSecureContext;
      this.savedDirHandle = null;
      this.rootDirHandle = null;
      this.dataDirHandle = null;

      this.fileHandleIndex = new Map();
      this.blobUrlCache = new Map();
      this.writeLock = Promise.resolve();
    }

    ensureSchema(raw) {
      const d = raw && typeof raw === 'object' ? raw : EMPTY_DB();
      return {
        version: d.version || '1.0',
        lastUpdated: d.lastUpdated || new Date().toISOString(),
        projects: Array.isArray(d.projects) ? d.projects : [],
        datasheets: Array.isArray(d.datasheets) ? d.datasheets : [],
        components: Array.isArray(d.components) ? d.components : [],
        project_components: Array.isArray(d.project_components) ? d.project_components : [],
        substitutes: Array.isArray(d.substitutes) ? d.substitutes : [],
        media: Array.isArray(d.media) ? d.media : []
      };
    }

    async init() {
      if (this.supportsDirectDisk) {
        try {
          const handle = await idbGet(STORE_META, 'last_dir_handle');
          if (handle && handle.kind === 'directory') {
            this.savedDirHandle = handle;
            if (typeof handle.queryPermission === 'function') {
              const perm = await handle.queryPermission({ mode: 'readwrite' });
              if (perm === 'granted') {
                await this._attachDirectoryHandle(handle);
                return { loaded: true, mode: 'direct-disk', source: this.sourceLabel };
              }
            }
          }
        } catch (e) {
          console.warn('Could not inspect saved directory handle:', e);
        }
      }

      if (global.UDH_PRELOADED_DB && typeof global.UDH_PRELOADED_DB === 'object') {
        this.db = this.ensureSchema(global.UDH_PRELOADED_DB);
        this.isLoaded = true;
        this.isDirty = false;
        this.mode = 'manual';
        this.sourceLabel = 'data/database.js (Fallback)';
        return { loaded: true, mode: 'manual', source: this.sourceLabel };
      }

      return { loaded: false, mode: 'none', hasSavedFolder: Boolean(this.savedDirHandle) };
    }

    async connectNewFolder() {
      if (!this.supportsDirectDisk) {
        throw new Error('Direct folder write requires Microsoft Edge or Google Chrome on an HTTPS URL (like GitHub Pages).');
      }
      const handle = await global.showDirectoryPicker({ id: 'udh-project-folder', mode: 'readwrite' });
      await this._attachDirectoryHandle(handle);
      try { await idbPut(STORE_META, 'last_dir_handle', handle); } catch (e) {}
      this.savedDirHandle = handle;
      return this.getStatus();
    }

    async reconnectSavedFolder() {
      if (!this.savedDirHandle) return this.connectNewFolder();
      const perm = await this.savedDirHandle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        throw new Error('Read/Write permission was denied. Please approve "Edit files" to save directly to disk.');
      }
      await this._attachDirectoryHandle(this.savedDirHandle);
      return this.getStatus();
    }

    async reloadFromDisk() {
      if (this.mode !== 'direct-disk' || !this.rootDirHandle) {
        throw new Error('Connect your local project folder first.');
      }
      await this._attachDirectoryHandle(this.rootDirHandle);
      return this.getStatus();
    }

    async _attachDirectoryHandle(selectedHandle) {
      this.rootDirHandle = selectedHandle;
      this.fileHandleIndex.clear();
      this._revokeAllBlobUrls();

      let dataDir = null;
      try {
        dataDir = await selectedHandle.getDirectoryHandle('data');
      } catch (e) {
        try {
          await selectedHandle.getFileHandle('database.json');
          dataDir = selectedHandle;
        } catch (e2) {
          dataDir = await selectedHandle.getDirectoryHandle('data', { create: true });
        }
      }
      this.dataDirHandle = dataDir;

      let loadedExisting = false;
      try {
        const dbFileHandle = await dataDir.getFileHandle('database.json');
        const file = await dbFileHandle.getFile();
        const text = await file.text();
        this.db = this.ensureSchema(JSON.parse(text));
        loadedExisting = true;
      } catch (e) {
        this.db = EMPTY_DB();
        await this._writeDatabaseJsonToDisk();
      }

      try {
        const mediaDir = await dataDir.getDirectoryHandle('media');
        await this._indexDirectoryHandles(mediaDir, 'media');
      } catch (e) {}

      this.isLoaded = true;
      this.isDirty = false;
      this.mode = 'direct-disk';
      this.sourceLabel = `Direct Disk: ${selectedHandle.name} (${this.fileHandleIndex.size} files)`;
      return loadedExisting;
    }

    async _indexDirectoryHandles(dirHandle, prefix) {
      for await (const [name, entry] of dirHandle.entries()) {
        const rel = `${prefix}/${name}`;
        if (entry.kind === 'file') {
          this.fileHandleIndex.set(rel.toLowerCase(), entry);
        } else if (entry.kind === 'directory') {
          await this._indexDirectoryHandles(entry, rel);
        }
      }
    }

    _revokeAllBlobUrls() {
      this.blobUrlCache.forEach((url) => {
        try { URL.revokeObjectURL(url); } catch (e) {}
      });
      this.blobUrlCache.clear();
    }

    async _writeDatabaseJsonToDisk() {
      if (!this.dataDirHandle) return false;
      const run = async () => {
        const fh = await this.dataDirHandle.getFileHandle('database.json', { create: true });
        const writable = await fh.createWritable();
        await writable.write(JSON.stringify(this.db, null, 2));
        await writable.close();
      };
      this.writeLock = this.writeLock.then(run, run);
      await this.writeLock;
      return true;
    }

    async _ensureSubDir(parentHandle, parts) {
      let cur = parentHandle;
      for (const p of parts) {
        if (!p) continue;
        cur = await cur.getDirectoryHandle(p, { create: true });
      }
      return cur;
    }

    async _saveChange() {
      this.db.lastUpdated = new Date().toISOString();
      if (this.mode === 'direct-disk' && this.dataDirHandle) {
        await this._writeDatabaseJsonToDisk();
        this.isDirty = false;
      } else {
        this.isDirty = true;
      }
    }

    async loadFromJsonText(jsonText, fileName = 'database.json') {
      const parsed = JSON.parse(jsonText);
      this.db = this.ensureSchema(parsed);
      this.isLoaded = true;
      this.isDirty = false;
      this.mode = 'manual';
      this.sourceLabel = `${fileName} (Manual Mode)`;
      return this.getStatus();
    }

    getCachedMediaUrl(filePath, mediaId = null) {
      if (mediaId != null) {
        const byId = this.blobUrlCache.get('media_' + String(mediaId));
        if (byId) return byId;
      }
      if (!filePath) return '';
      if (/^(blob:|data:|https?:)/i.test(filePath)) return filePath;
      const norm = normalizeRelPath(filePath);
      const cached = this.blobUrlCache.get(norm);
      if (cached) return cached;
      if (this.mode !== 'direct-disk') {
        const clean = String(filePath).replace(/^\/+/, '');
        return clean.toLowerCase().startsWith('data/') ? clean : ('data/' + clean);
      }
      return '';
    }

    async resolveMediaUrlAsync(filePath, mediaId = null) {
      const existing = this.getCachedMediaUrl(filePath, mediaId);
      if (existing) return existing;
      if (!filePath) return '';
      const norm = normalizeRelPath(filePath);

      let handle = this.fileHandleIndex.get(norm);
      if (!handle && this.dataDirHandle) {
        try {
          const segs = norm.split('/').filter(Boolean);
          const fileName = segs.pop();
          let dir = this.dataDirHandle;
          for (const s of segs) dir = await dir.getDirectoryHandle(s);
          handle = await dir.getFileHandle(fileName);
          this.fileHandleIndex.set(norm, handle);
        } catch (e) {
          handle = null;
        }
      }

      if (handle) {
        const file = await handle.getFile();
        const url = URL.createObjectURL(file);
        this.blobUrlCache.set(norm, url);
        if (mediaId != null) this.blobUrlCache.set('media_' + String(mediaId), url);
        return url;
      }

      if (mediaId != null) {
        try {
          const blob = await idbGet(STORE_BLOBS, 'media_' + String(mediaId));
          if (blob instanceof Blob) {
            const url = URL.createObjectURL(blob);
            this.blobUrlCache.set('media_' + String(mediaId), url);
            return url;
          }
        } catch (e) {}
      }

      return '';
    }

    getStatus() {
      const missingSap = this.db.components.filter(c => !c.sap_number || !String(c.sap_number).trim()).length;
      return {
        status: this.isLoaded ? 'online' : 'unloaded',
        mode: this.mode,
        supportsDirectDisk: this.supportsDirectDisk,
        savedFolderName: this.savedDirHandle ? this.savedDirHandle.name : null,
        sourceLabel: this.sourceLabel,
        isDirty: this.isDirty,
        lastUpdated: this.db.lastUpdated,
        indexedFiles: this.fileHandleIndex.size,
        stats: {
          total_projects: this.db.projects.length,
          total_components: this.db.components.length,
          total_media: this.db.media.length,
          total_datasheets: this.db.datasheets.length,
          missing_sap: missingSap
        }
      };
    }

    _buildLookupMaps() {
      const compMap = new Map();
      for (const c of this.db.components) compMap.set(Number(c.id), c);

      const subsByOrig = new Map();
      for (const s of this.db.substitutes) {
        const origId = Number(s.original_component_id);
        const subComp = compMap.get(Number(s.substitute_component_id));
        if (!subComp) continue;
        if (!subsByOrig.has(origId)) subsByOrig.set(origId, []);
        subsByOrig.get(origId).push({
          sub_id: subComp.id,
          sub_material_name: subComp.material_name || '',
          sub_part_number: subComp.oem_part_number || '',
          sub_sap_number: subComp.sap_number || '',
          sub_price: subComp.base_price ?? null,
          sub_currency: subComp.currency || 'SAR',
          sub_source: s.reference_source || '',
          relation_type: s.relation_type || 'Approved Equivalent',
          notes: s.modification_notes || ''
        });
      }

      const mediaByComp = new Map();
      for (const m of this.db.media) {
        if (m.entity_type === 'component') {
          const cid = Number(m.entity_id);
          if (!mediaByComp.has(cid)) mediaByComp.set(cid, []);
          mediaByComp.get(cid).push(m);
        }
      }

      return { compMap, subsByOrig, mediaByComp };
    }

    getAllProjects() {
      const partCountBySaj = new Map();
      for (const pc of this.db.project_components) {
        const key = String(pc.saj || '').toUpperCase();
        partCountBySaj.set(key, (partCountBySaj.get(key) || 0) + 1);
      }
      return this.db.projects
        .map(p => {
          const key = String(p.saj || '').toUpperCase();
          return {
            ...p,
            total_parts: partCountBySaj.get(key) || 0,
            total_units: Array.isArray(p.units) ? p.units.length : 0
          };
        })
        .sort((a, b) => {
          if (b.total_parts !== a.total_parts) return b.total_parts - a.total_parts;
          return String(a.saj).localeCompare(String(b.saj), undefined, { numeric: true });
        });
    }

    getProjectDossier(saj) {
      const targetUpper = String(saj || '').trim().toUpperCase();
      const norm = normalizeSaj(saj);
      const proj = this.db.projects.find(p => {
        const ps = String(p.saj || '').toUpperCase();
        return ps === targetUpper || ps === norm;
      });
      if (!proj) return null;

      const actualSajUpper = String(proj.saj).toUpperCase();
      const { compMap, subsByOrig, mediaByComp } = this._buildLookupMaps();

      const pcs = this.db.project_components.filter(pc => String(pc.saj || '').toUpperCase() === actualSajUpper);
      const unitPartCount = new Map();

      const components = [];
      for (const pc of pcs) {
        const comp = compMap.get(Number(pc.component_id));
        if (!comp) continue;
        const uKey = String(pc.unit_label || 'All').toLowerCase();
        unitPartCount.set(uKey, (unitPartCount.get(uKey) || 0) + 1);

        const allSubs = subsByOrig.get(Number(comp.id)) || [];
        const firstSub = allSubs[0] || null;
        const compMedia = (mediaByComp.get(Number(comp.id)) || []).map(m => ({
          ...m,
          cached_url: this.getCachedMediaUrl(m.file_path, m.id)
        }));

        components.push({
          ...comp,
          component_id: comp.id,
          project_component_id: pc.id,
          saj: proj.saj,
          unit_label: pc.unit_label || 'All',
          quantity: pc.quantity || 1,
          project_notes: pc.notes || '',
          all_substitutes: allSubs,
          sub_material_name: firstSub ? firstSub.sub_material_name : '',
          sub_part_number: firstSub ? firstSub.sub_part_number : '',
          sub_sap_number: firstSub ? firstSub.sub_sap_number : '',
          sub_source: firstSub ? firstSub.sub_source : '',
          media: compMedia
        });
      }

      const units = (Array.isArray(proj.units) ? proj.units : []).map(u => {
        const uLbl = String(u.unit_label || '');
        const cleanNum = uLbl.replace(/^unit\s*/i, '').toLowerCase();
        const cnt = (unitPartCount.get(uLbl.toLowerCase()) || 0) +
                    (cleanNum !== uLbl.toLowerCase() ? (unitPartCount.get(cleanNum) || 0) : 0);
        return { ...u, parts_count: cnt };
      });

      const documents = this.db.media
        .filter(m => m.entity_type === 'project' &&
          (String(m.saj || m.entity_id || '').toUpperCase() === actualSajUpper))
        .map(m => ({ ...m, cached_url: this.getCachedMediaUrl(m.file_path, m.id) }));

      return { ...proj, units, documents, components };
    }

    searchComponents({ q = '', category = 'All', saj = '', has_sap = null, limit = 1000 } = {}) {
      const { subsByOrig, mediaByComp } = this._buildLookupMaps();
      const projNameMap = new Map();
      for (const p of this.db.projects) projNameMap.set(String(p.saj).toUpperCase(), p.project_name || '');

      const usagesByComp = new Map();
      for (const pc of this.db.project_components) {
        const cid = Number(pc.component_id);
        if (!usagesByComp.has(cid)) usagesByComp.set(cid, []);
        usagesByComp.get(cid).push(pc);
      }

      const qLower = String(q || '').trim().toLowerCase();
      const qStem = normalizeDwgStem(qLower);
      const sajUpper = String(saj || '').trim().toUpperCase();

      const results = [];
      for (const c of this.db.components) {
        if (category && category !== 'All') {
          const itemLabel = c.item_no ? `Item ${c.item_no}` : (c.category || '');
          if (itemLabel !== category && c.category !== category) continue;
        }
        const hasSapVal = Boolean(c.sap_number && String(c.sap_number).trim());
        if (has_sap === true && !hasSapVal) continue;
        if (has_sap === false && hasSapVal) continue;

        const usages = usagesByComp.get(Number(c.id)) || [];
        if (sajUpper && !usages.some(u => String(u.saj || '').toUpperCase() === sajUpper)) continue;

        const allSubs = subsByOrig.get(Number(c.id)) || [];
        const firstSub = allSubs[0] || null;
        const firstUsage = usages[0] || null;
        const usedInText = usages.map(u => `SAJ ${u.saj}${u.unit_label ? ' (' + u.unit_label + ')' : ''}`).join(', ');

        if (qLower) {
          const haystack = [
            c.material_name, c.oem_part_number, c.sap_number, c.category, c.item_no,
            c.assembly_dwg, c.parent_assembly_dwg, c.model_type, c.datasheet_code,
            c.specifications, usedInText,
            firstUsage ? projNameMap.get(String(firstUsage.saj).toUpperCase()) : ''
          ];
          const directMatch = haystack.some(f => f && String(f).toLowerCase().includes(qLower));
          const subMatch = allSubs.some(s =>
            (s.sub_part_number && s.sub_part_number.toLowerCase().includes(qLower)) ||
            (s.sub_sap_number && String(s.sub_sap_number).toLowerCase().includes(qLower)) ||
            (s.sub_material_name && s.sub_material_name.toLowerCase().includes(qLower))
          );
          const stemMatch = qStem.length >= 3 && [c.oem_part_number, c.assembly_dwg, c.parent_assembly_dwg]
            .some(f => f && String(f).toLowerCase().includes(qStem));
          if (!directMatch && !subMatch && !stemMatch) continue;
        }

        const mediaList = mediaByComp.get(Number(c.id)) || [];
        results.push({
          ...c,
          component_id: c.id,
          saj: firstUsage ? firstUsage.saj : '',
          unit_label: firstUsage ? (firstUsage.unit_label || 'All') : '',
          project_name: firstUsage ? (projNameMap.get(String(firstUsage.saj).toUpperCase()) || '') : '',
          used_in_text: usedInText,
          usages_count: usages.length,
          all_substitutes: allSubs,
          sub_material_name: firstSub ? firstSub.sub_material_name : '',
          sub_part_number: firstSub ? firstSub.sub_part_number : '',
          sub_sap_number: firstSub ? firstSub.sub_sap_number : '',
          sub_source: firstSub ? firstSub.sub_source : '',
          media_count: mediaList.length
        });

        if (results.length >= limit) break;
      }
      return results;
    }

    getComponentDetail(compId) {
      const cid = Number(compId);
      const comp = this.db.components.find(c => Number(c.id) === cid);
      if (!comp) return null;

      const projMap = new Map();
      for (const p of this.db.projects) projMap.set(String(p.saj).toUpperCase(), p);

      const usages = this.db.project_components
        .filter(pc => Number(pc.component_id) === cid)
        .map(pc => {
          const p = projMap.get(String(pc.saj || '').toUpperCase());
          return {
            pc_id: pc.id,
            saj: pc.saj,
            project_name: p ? p.project_name : '',
            unit_label: pc.unit_label || 'All',
            quantity: pc.quantity || 1,
            notes: pc.notes || ''
          };
        });

      const compMap = new Map();
      for (const c of this.db.components) compMap.set(Number(c.id), c);

      const substitutes = this.db.substitutes
        .filter(s => Number(s.original_component_id) === cid)
        .map(s => {
          const sc = compMap.get(Number(s.substitute_component_id));
          if (!sc) return null;
          return {
            sub_id: sc.id,
            material_name: sc.material_name || '',
            oem_part_number: sc.oem_part_number || '',
            sap_number: sc.sap_number || '',
            base_price: sc.base_price ?? null,
            currency: sc.currency || 'SAR',
            relation_type: s.relation_type || 'Approved Equivalent',
            reference_source: s.reference_source || '',
            notes: s.modification_notes || ''
          };
        })
        .filter(Boolean);

      const media = this.db.media
        .filter(m => m.entity_type === 'component' && Number(m.entity_id) === cid)
        .map(m => ({ ...m, cached_url: this.getCachedMediaUrl(m.file_path, m.id) }));

      return { ...comp, component_id: comp.id, usages, substitutes, media };
    }

    getGalleryItems(filterCat = 'All') {
      const compMap = new Map();
      for (const c of this.db.components) compMap.set(Number(c.id), c);

      return this.db.media
        .filter(m => m.entity_type === 'component')
        .filter(m => filterCat === 'All' || m.category === filterCat)
        .map(m => {
          const comp = compMap.get(Number(m.entity_id)) || {};
          return {
            ...m,
            cached_url: this.getCachedMediaUrl(m.file_path, m.id),
            material_name: comp.material_name || m.caption || m.file_name,
            oem_part_number: comp.oem_part_number || '',
            sap_number: comp.sap_number || ''
          };
        });
    }

    searchDatasheets(q = '') {
      const qLower = String(q || '').trim().toLowerCase();
      const qStem = normalizeDwgStem(qLower);
      return this.db.datasheets.filter(ds => {
        if (!qLower) return true;
        const fields = [
          ds.doc_code, ds.file_name, ds.title, ds.factory, ds.series_key,
          ...(ds.item_nos || []), ...(ds.assembly_dwgs || []), ...(ds.dwg_stems || []), ...(ds.model_types || [])
        ];
        if (fields.some(f => f && String(f).toLowerCase().includes(qLower))) return true;
        if (qStem.length >= 3 && (ds.dwg_stems || []).some(s => String(s).toLowerCase().includes(qStem))) return true;
        return false;
      });
    }

    async saveProject(payload) {
      const normSaj = normalizeSaj(payload.saj);
      if (!normSaj) throw new Error('SAJ number is required.');
      const existing = this.db.projects.find(p => String(p.saj).toUpperCase() === normSaj);
      const ts = nowSql();
      if (existing) {
        if (payload.project_name) existing.project_name = payload.project_name.trim();
        if (payload.client_customer !== undefined) existing.client_customer = payload.client_customer.trim();
        if (payload.city !== undefined) existing.city = payload.city.trim();
        if (payload.building_type !== undefined) existing.building_type = payload.building_type.trim();
        if (payload.remarks !== undefined) existing.remarks = payload.remarks.trim();
        existing.updated_at = ts;
      } else {
        this.db.projects.push({
          saj: normSaj,
          project_name: (payload.project_name || `Project ${normSaj}`).trim(),
          client_customer: (payload.client_customer || '').trim(),
          region: (payload.region || 'WR').trim(),
          city: (payload.city || '').trim(),
          building_type: (payload.building_type || '').trim() || null,
          remarks: (payload.remarks || '').trim(),
          created_at: ts,
          updated_at: ts,
          units: []
        });
      }
      this.isLoaded = true;
      await this._saveChange();
      return { status: 'ok', saj: normSaj };
    }

    async saveUnit(payload) {
      const normSaj = normalizeSaj(payload.saj);
      const proj = this.db.projects.find(p => String(p.saj).toUpperCase() === normSaj);
      if (!proj) throw new Error(`Project SAJ ${normSaj} not found.`);
      if (!Array.isArray(proj.units)) proj.units = [];

      const label = (payload.unit_label || '').trim();
      if (!label) throw new Error('Unit label is required.');

      const existing = proj.units.find(u => String(u.unit_label || '').toLowerCase() === label.toLowerCase());
      const unitObj = {
        unit_label: label,
        equipment_no: (payload.equipment_no || (existing && existing.equipment_no) || '').trim(),
        elevator_type: (payload.elevator_type || '').trim(),
        capacity: (payload.capacity || '').trim(),
        speed: (payload.speed || '').trim(),
        drive_model: (payload.drive_model || '').trim(),
        controller_model: (payload.controller_model || '').trim(),
        floors: (payload.floors || '').trim(),
        door_type: (payload.door_type || '').trim(),
        spec_source: payload.spec_source || 'Manual Entry (Verified)',
        notes: (payload.notes || '').trim()
      };

      if (existing) Object.assign(existing, unitObj);
      else proj.units.push(unitObj);
      proj.updated_at = nowSql();
      await this._saveChange();
      return { status: 'ok', saj: proj.saj, unit_label: label };
    }

    _getOrCreateComponent(fields) {
      const sap = fields.sap_number != null ? String(fields.sap_number).trim() : '';
      const partNo = fields.oem_part_number != null ? String(fields.oem_part_number).trim() : '';
      const name = fields.material_name != null ? String(fields.material_name).trim() : '';
      let comp = null;

      if (fields.component_id) comp = this.db.components.find(c => Number(c.id) === Number(fields.component_id));
      if (!comp && sap) comp = this.db.components.find(c => c.sap_number && String(c.sap_number).trim() === sap);
      if (!comp && partNo) comp = this.db.components.find(c => c.oem_part_number && String(c.oem_part_number).trim().toLowerCase() === partNo.toLowerCase());

      if (comp) {
        if (name) comp.material_name = name;
        if (partNo) comp.oem_part_number = partNo;
        if (sap) comp.sap_number = sap;
        if (fields.category) comp.category = fields.category;
        if (fields.base_price !== undefined && fields.base_price !== null && fields.base_price !== '') comp.base_price = Number(fields.base_price);
        if (fields.specifications) comp.specifications = fields.specifications;
        if (fields.section !== undefined && fields.section !== '') comp.section = fields.section;
        if (fields.item_no !== undefined && fields.item_no !== '') comp.item_no = fields.item_no;
        if (fields.part_level !== undefined && fields.part_level !== '') comp.part_level = fields.part_level;
        if (fields.set_code !== undefined) comp.set_code = fields.set_code;
        if (fields.datasheet_code !== undefined) comp.datasheet_code = fields.datasheet_code;
        if (fields.datasheet_path !== undefined) comp.datasheet_path = fields.datasheet_path;
        comp.updated_at = nowSql();
        return comp.id;
      }

      const newId = nextId(this.db.components);
      const ts = nowSql();
      this.db.components.push({
        id: newId,
        category: fields.category || (fields.item_no ? `Item ${fields.item_no}` : 'Elevator Spare'),
        material_name: name || 'UNKNOWN COMPONENT',
        oem_part_number: partNo,
        sap_number: sap || null,
        specifications: fields.specifications || '',
        base_price: (fields.base_price !== undefined && fields.base_price !== null && fields.base_price !== '') ? Number(fields.base_price) : null,
        currency: fields.currency || 'SAR',
        status: 'Active',
        section: fields.section || '',
        item_no: fields.item_no || '',
        assembly_dwg: fields.assembly_dwg || '',
        parent_assembly_dwg: fields.parent_assembly_dwg || '',
        gl_code: fields.gl_code || '',
        model_type: fields.model_type || '',
        factory: fields.factory || '',
        set_code: fields.set_code || '',
        manuf_period: fields.manuf_period || '',
        part_level: fields.part_level || 'Assembly',
        callout_no: fields.callout_no || '',
        datasheet_code: fields.datasheet_code || '',
        datasheet_path: fields.datasheet_path || '',
        created_at: ts,
        updated_at: ts
      });
      return newId;
    }

    async saveProjectComponent(payload) {
      if (payload.component_id && payload.sap_number && !payload.material_name && !payload.edit_mode) {
        const comp = this.db.components.find(c => Number(c.id) === Number(payload.component_id));
        if (!comp) throw new Error('Component not found.');
        comp.sap_number = String(payload.sap_number).trim();
        comp.updated_at = nowSql();
        await this._saveChange();
        return { status: 'ok', component_id: comp.id, saj: payload.saj };
      }

      const normSaj = normalizeSaj(payload.saj);
      if (!normSaj) throw new Error('SAJ number is required.');

      if (!this.db.projects.some(p => String(p.saj).toUpperCase() === normSaj)) {
        await this.saveProject({ saj: normSaj, project_name: `Project ${normSaj}` });
      }

      const compId = this._getOrCreateComponent({
        component_id: payload.component_id || null,
        material_name: payload.material_name,
        oem_part_number: payload.oem_part_number,
        sap_number: payload.sap_number,
        category: payload.category,
        base_price: payload.base_price,
        currency: payload.currency || 'SAR',
        specifications: payload.specifications || payload.notes || '',
        section: payload.section,
        item_no: payload.item_no,
        part_level: payload.part_level,
        set_code: payload.set_code,
        datasheet_code: payload.datasheet_code,
        datasheet_path: payload.datasheet_path
      });

      const subsList = Array.isArray(payload.substitutes) ? payload.substitutes.slice() : [];
      if (payload.edit_mode && Array.isArray(payload.substitutes)) {
        this.db.substitutes = this.db.substitutes.filter(s => Number(s.original_component_id) !== Number(compId));
      }

      for (const s of subsList) {
        if (!s.sub_material_name && !s.sub_part_number && !s.sub_sap_number) continue;
        const subId = this._getOrCreateComponent({
          material_name: s.sub_material_name || `${payload.material_name || 'Part'} (Substitute)`,
          oem_part_number: s.sub_part_number || '',
          sap_number: s.sub_sap_number || '',
          category: payload.category || 'Elevator Spare',
          base_price: s.sub_price ?? null,
          specifications: `Substitute for ${payload.material_name || ''}`
        });
        const dup = this.db.substitutes.find(
          x => Number(x.original_component_id) === Number(compId) && Number(x.substitute_component_id) === Number(subId)
        );
        if (dup) {
          dup.relation_type = s.relation_type || dup.relation_type;
          dup.reference_source = s.sub_source || dup.reference_source;
          dup.modification_notes = s.notes || dup.modification_notes;
        } else {
          this.db.substitutes.push({
            id: nextId(this.db.substitutes),
            original_component_id: compId,
            substitute_component_id: subId,
            relation_type: s.relation_type || 'Approved Equivalent',
            reference_source: s.sub_source || '',
            modification_notes: s.notes || '',
            created_at: nowSql()
          });
        }
      }

      let pcId = payload.project_component_id ? Number(payload.project_component_id) : null;
      if (pcId) {
        const pc = this.db.project_components.find(x => Number(x.id) === pcId);
        if (pc) {
          pc.saj = normSaj;
          pc.unit_label = (payload.unit_label || 'All').trim();
          pc.quantity = Number(payload.quantity) || 1;
          pc.notes = (payload.notes || '').trim();
        }
      } else {
        pcId = nextId(this.db.project_components);
        this.db.project_components.push({
          id: pcId,
          saj: normSaj,
          unit_label: (payload.unit_label || 'All').trim(),
          component_id: compId,
          quantity: Number(payload.quantity) || 1,
          notes: (payload.notes || '').trim(),
          created_at: nowSql()
        });
      }

      this.isLoaded = true;
      await this._saveChange();
      return { status: 'ok', component_id: compId, project_component_id: pcId, saj: normSaj };
    }

    async deleteProjectComponent(pcId) {
      const target = Number(pcId);
      const before = this.db.project_components.length;
      this.db.project_components = this.db.project_components.filter(pc => Number(pc.id) !== target);
      if (this.db.project_components.length !== before) await this._saveChange();
      return { status: 'ok' };
    }

    async uploadMedia(payload) {
      const mediaId = nextId(this.db.media);
      let blob = null;
      let mime = payload.mime_type || 'application/octet-stream';
      let size = payload.file_size || 0;

      if (payload.file instanceof Blob) {
        blob = payload.file;
        mime = blob.type || mime;
        size = blob.size;
      } else if (payload.dataUrl) {
        blob = dataUrlToBlob(payload.dataUrl);
        mime = blob.type || mime;
        size = blob.size;
      }
      if (!blob) throw new Error('No file data provided.');

      const origName = payload.file_name || `attachment_${Date.now()}`;
      const cleanName = origName.replace(/[^a-zA-Z0-9_.\-]/g, '_');
      const isProjectPdf = payload.entity_type === 'project';
      const subParts = isProjectPdf ? ['media', 'parts_lists'] : ['media', 'photos'];
      const diskFileName = isProjectPdf
        ? `SAJ-${normalizeSaj(payload.saj || payload.entity_id)}_${cleanName}`
        : `comp_${payload.entity_id}_${Date.now()}_${cleanName}`;
      const relPath = `${subParts.join('/')}/${diskFileName}`;

      let writtenToDisk = false;
      if (this.mode === 'direct-disk' && this.dataDirHandle) {
        const targetDir = await this._ensureSubDir(this.dataDirHandle, subParts);
        const fh = await targetDir.getFileHandle(diskFileName, { create: true });
        const writable = await fh.createWritable();
        await writable.write(blob);
        await writable.close();
        this.fileHandleIndex.set(relPath.toLowerCase(), fh);
        writtenToDisk = true;
      } else {
        await idbPut(STORE_BLOBS, 'media_' + String(mediaId), blob);
      }

      const objUrl = URL.createObjectURL(blob);
      this.blobUrlCache.set(relPath.toLowerCase(), objUrl);
      this.blobUrlCache.set('media_' + String(mediaId), objUrl);

      const rec = {
        id: mediaId,
        entity_type: payload.entity_type || 'component',
        entity_id: isProjectPdf ? normalizeSaj(payload.saj || payload.entity_id) : Number(payload.entity_id),
        saj: payload.saj ? normalizeSaj(payload.saj) : undefined,
        unit_tag: payload.unit_tag || undefined,
        category: payload.category || (isProjectPdf ? 'As-Built Parts List' : 'Photo'),
        file_name: origName,
        file_path: relPath,
        file_size: size,
        mime_type: mime,
        caption: payload.caption || '',
        created_at: new Date().toISOString()
      };

      this.db.media.push(rec);
      await this._saveChange();
      return { status: 'ok', media_id: mediaId, file_path: relPath, writtenToDisk, resolved_url: objUrl };
    }

    async deleteMedia(mediaId) {
      const target = Number(mediaId);
      this.db.media = this.db.media.filter(m => Number(m.id) !== target);
      try { await idbDelete(STORE_BLOBS, 'media_' + String(target)); } catch (e) {}
      this.blobUrlCache.delete('media_' + String(target));
      await this._saveChange();
      return { status: 'ok' };
    }

    async importRouteChartText(rawText) {
      const rows = parseDelimitedText(rawText);
      if (rows.length < 2) throw new Error('Need at least a header row and 1 data row.');

      const headers = rows[0].map(h => h.toLowerCase().replace(/[^a-z0-9#]/g, ''));
      const findCol = (patterns) => headers.findIndex(h => patterns.some(p => h.includes(p)));

      const idxSaj = findCol(['saj', 'contract', 'jobno', 'projectno']);
      const idxName = findCol(['projectname', 'building', 'customer', 'client', 'site', 'name']);
      const idxCity = findCol(['city', 'location', 'area']);
      const idxRoute = findCol(['route']);
      const idxRegion = findCol(['region', 'branch']);
      const idxUnit = findCol(['unit', 'car', 'elev', 'eleno', 'lift']);
      const idxEquip = findCol(['equip', 'sapequip', 'serial', 'mfg']);

      if (idxSaj === -1) throw new Error('Could not find an SAJ column in the header row.');

      let projectsAdded = 0, unitsAdded = 0;
      const projBySaj = new Map();
      for (const p of this.db.projects) projBySaj.set(String(p.saj).toUpperCase(), p);

      const ts = nowSql();
      for (let i = 1; i < rows.length; i++) {
        const r = rows[i];
        const saj = normalizeSaj(r[idxSaj] || '');
        if (!saj) continue;

        const name = idxName !== -1 ? (r[idxName] || '') : '';
        const city = idxCity !== -1 ? (r[idxCity] || '') : '';
        const route = idxRoute !== -1 ? (r[idxRoute] || '') : '';
        const region = idxRegion !== -1 ? (r[idxRegion] || 'WR') : 'WR';
        const unitRaw = idxUnit !== -1 ? (r[idxUnit] || '') : '';
        const equipNo = idxEquip !== -1 ? (r[idxEquip] || '') : '';

        let proj = projBySaj.get(saj);
        if (!proj) {
          proj = {
            saj,
            project_name: name || `Project ${saj}`,
            client_customer: name || `Project ${saj}`,
            region: region || 'WR',
            city: city || '',
            building_type: null,
            remarks: `${route ? 'Route: ' + route + ' | ' : ''}Source: Route Chart (Specs Unverified)`,
            created_at: ts,
            updated_at: ts,
            units: []
          };
          this.db.projects.push(proj);
          projBySaj.set(saj, proj);
          projectsAdded++;
        } else {
          if (!Array.isArray(proj.units)) proj.units = [];
          if (!proj.city && city) proj.city = city;
        }

        if (unitRaw || equipNo) {
          const uLabel = unitRaw
            ? (/^unit\b/i.test(unitRaw) ? unitRaw : `Unit ${unitRaw}`)
            : `Unit ${proj.units.length + 1}`;
          const exists = proj.units.some(u =>
            (equipNo && u.equipment_no && String(u.equipment_no) === String(equipNo)) ||
            String(u.unit_label || '').toLowerCase() === uLabel.toLowerCase()
          );
          if (!exists) {
            proj.units.push({
              unit_label: uLabel,
              equipment_no: equipNo,
              elevator_type: '',
              capacity: '',
              speed: '',
              drive_model: '',
              controller_model: '',
              floors: '',
              door_type: '',
              spec_source: 'Route Chart (Unverified)',
              notes: equipNo ? `SAP Equip#: ${equipNo} | Specs pending Parts List verification` : 'Imported from Route Chart'
            });
            unitsAdded++;
          }
        }
      }

      this.isLoaded = true;
      await this._saveChange();
      return { projectsAdded, unitsAdded, totalRows: rows.length - 1 };
    }

    exportDatabaseJsonDownload() {
      this.db.lastUpdated = new Date().toISOString();
      const blob = new Blob([JSON.stringify(this.db, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'database.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      this.isDirty = false;
    }
  }

  global.UDH_DB = new DirectDiskDatabaseEngine();
  global.UDH_Utils = { normalizeSaj, normalizeDwgStem };
})(window);
