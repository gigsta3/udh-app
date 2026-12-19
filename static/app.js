/**
 * Ultimate Database Hunter — Direct-Disk HTTPS Application Engine
 * Reads & writes data/database.json and raw binary files in data/media/ directly on your PC.
 */

const appState = {
  currentSaj: null,
  currentUnit: 'All',
  currentSection: 'All',
  currentLevel: 'All',
  projects: [],
  projectListLimit: 200,
  catalogLimit: 250,
  currentProjectDossier: null,
  activeTab: 'tab-project-dossier',
  ovFilter: 'all',
  ovSearch: '',
  ovUnitsLimit: 60,
  editCompId: null,
  editPcId: null,
  stagedMedia: [],
  substituteCount: 0,
  selectedDetailCompId: null,
  standaloneView: null, // null | 'overview' | 'add-part'
  tabId: 'tab_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7)
};

// --- Cross-Tab Real-Time Sync (BroadcastChannel + storage fallback) ---

function broadcastCrossTab(type, payload = {}) {
  const msg = { ...payload, type, senderId: appState.tabId, ts: Date.now() };
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel('udh_channel');
      ch.postMessage(msg);
      ch.close();
    }
  } catch (e) {}
  try {
    if (type === 'db_updated') localStorage.setItem('udh_last_update', JSON.stringify(msg));
  } catch (e) {}
}

function setupCrossTabSync() {
  const handleIncoming = async (data) => {
    if (!data || data.senderId === appState.tabId) return;
    if (data.type === 'theme_changed' && data.theme) {
      applyTheme(data.theme);
      return;
    }
    if (data.type === 'db_updated' && UDH_DB.mode === 'direct-disk') {
      try {
        await UDH_DB.reloadFromDisk();
        refreshAllViews(appState.currentSaj);
        showToast(`⚡ Synced update${data.saj ? ' for SAJ ' + data.saj : ''} from another tab`);
      } catch (e) {}
    }
  };

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel('udh_channel');
      ch.onmessage = (ev) => handleIncoming(ev.data);
    }
  } catch (e) {}

  window.addEventListener('storage', (e) => {
    if (e.key === 'udh_theme' && e.newValue) applyTheme(e.newValue);
    if (e.key === 'udh_last_update' && e.newValue) {
      try { handleIncoming(JSON.parse(e.newValue)); } catch (err) {}
    }
  });
}

function openOverviewInNewTab(saj) {
  const target = saj || appState.currentSaj;
  if (!target) return showToast('Please select an SAJ project first');
  const url = new URL(window.location.href);
  url.search = '';
  url.searchParams.set('view', 'overview');
  url.searchParams.set('saj', target);
  window.open(url.toString(), '_blank');
}

function openAddPartInNewTab(saj, unit = 'All', compId = null, pcId = null) {
  const url = new URL(window.location.href);
  url.search = '';
  url.searchParams.set('view', 'add-part');
  if (saj) url.searchParams.set('saj', saj);
  if (unit) url.searchParams.set('unit', unit);
  if (compId) url.searchParams.set('editComp', String(compId));
  if (pcId) url.searchParams.set('editPc', String(pcId));
  window.open(url.toString(), '_blank');
}

const PLACEHOLDER_IMG = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80"><rect width="80" height="80" fill="#e2e8f0"/><text x="50%" y="54%" text-anchor="middle" font-size="22">📷</text></svg>');

// --- Helpers ---

function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function escapeJs(str) {
  if (str == null) return '';
  return String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, ' ');
}

function formatFileSize(bytes) {
  const num = Number(bytes || 0);
  if (!num) return '0 KB';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(1)} MB`;
}

function makeCopyBadge(cls, copyValue, toastMsg, titleText, displayText = null) {
  const rawVal = copyValue == null ? '' : String(copyValue).trim();
  const label = displayText != null ? String(displayText) : rawVal;
  if (!rawVal) return `<span class="badge ${cls}">${escapeHtml(label || '-')}</span>`;
  return `<span class="badge ${cls} copy-pill" title="${escapeHtml(titleText || ('Click to copy: ' + rawVal))}" onclick="event.stopPropagation();copyToClipboard('${escapeJs(rawVal)}','${escapeJs(toastMsg || 'Copied!')}')">${escapeHtml(label)}</span>`;
}

function renderComponentMetaHtml(c) {
  const chips = [];
  if (c.part_level) {
    const isSub = c.part_level.toLowerCase().includes('specific') || c.part_level.toLowerCase().includes('sub');
    chips.push(`<span class="badge ${isSub ? 'badge-lvl-part' : 'badge-lvl-asm'}">${isSub ? 'Sub-Part' : 'Assembly'}</span>`);
  }
  if (c.section) chips.push(`<span class="badge badge-micro">${escapeHtml(c.section)}</span>`);
  if (c.set_code) chips.push(`<span class="badge badge-micro" title="Datasheet SET Code">SET ${escapeHtml(c.set_code)}</span>`);
  if (c.datasheet_code && c.datasheet_path) {
    chips.push(`<button type="button" class="datasheet-pill-link" title="Open local PDF: ${escapeHtml(c.datasheet_code)}" onclick="event.stopPropagation();openLocalPdf('${escapeJs(c.datasheet_path)}','${escapeJs(c.datasheet_code)}',null,'modal')">📄 ${escapeHtml(c.datasheet_code)}</button>`);
  }
  return chips.length ? `<div class="meta-chip-row">${chips.join('')}</div>` : '';
}

function syncStickyHeaderHeight() {
  const header = document.querySelector('.app-header');
  if (header) document.documentElement.style.setProperty('--app-header-h', `${header.offsetHeight}px`);
}

function showToast(msg) {
  let toast = document.getElementById('toastNotice');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toastNotice';
    toast.style.cssText = 'position:fixed;bottom:22px;right:22px;background:#1e293b;color:#fff;padding:11px 18px;border-radius:8px;font-size:13px;font-weight:600;box-shadow:0 10px 20px rgba(0,0,0,0.3);z-index:9999;transition:opacity 0.25s ease;border-left:4px solid var(--primary);';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.style.opacity = '1';
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { toast.style.opacity = '0'; }, 3000);
}

function copyToClipboard(text, successMsg = 'Copied!') {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => showToast(successMsg)).catch(() => fallbackCopy(text, successMsg));
  } else {
    fallbackCopy(text, successMsg);
  }
}

function fallbackCopy(text, successMsg) {
  const t = document.createElement('textarea');
  t.value = text;
  document.body.appendChild(t);
  t.select();
  document.execCommand('copy');
  document.body.removeChild(t);
  showToast(successMsg);
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('show');
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('show');
}

// --- On-Demand Local Disk Media Hydration & Opening ---

async function hydrateDiskImages(rootEl = document) {
  const imgs = rootEl.querySelectorAll('img[data-disk-path]');
  for (const img of imgs) {
    const path = img.dataset.diskPath;
    const mid = img.dataset.mediaId ? Number(img.dataset.mediaId) : null;
    if (!path) continue;
    const url = await UDH_DB.resolveMediaUrlAsync(path, mid);
    if (url) {
      img.src = url;
      img.removeAttribute('data-disk-path');
    }
  }
}

async function openLocalLightbox(filePath, caption, mediaId = null) {
  const url = await UDH_DB.resolveMediaUrlAsync(filePath, mediaId);
  if (!url) return showToast('⚠️ Image file not found in local data/media/ folder');
  document.getElementById('lightboxImg').src = url;
  document.getElementById('lightboxCaption').textContent = caption || '';
  openModal('lightboxModal');
}

function openRawLightbox(dataUrl, caption) {
  document.getElementById('lightboxImg').src = dataUrl;
  document.getElementById('lightboxCaption').textContent = caption || '';
  openModal('lightboxModal');
}

async function openLocalPdf(filePath, title, mediaId = null, target = 'modal') {
  const url = await UDH_DB.resolveMediaUrlAsync(filePath, mediaId);
  if (!url) {
    return alert(`Could not locate file on disk:\ndata/${filePath}\n\nVerify the file exists inside your connected project folder.`);
  }
  if (target === 'tab') {
    window.open(url, '_blank', 'noopener');
    return;
  }
  if (target === 'download') {
    const a = document.createElement('a');
    a.href = url;
    a.download = title || 'document.pdf';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return;
  }
  document.getElementById('pdfViewerTitle').textContent = `📄 ${title}`;
  document.getElementById('pdfViewerIframe').src = url;
  document.getElementById('pdfNewTabLink').href = url;
  openModal('pdfViewerModal');
}

function closePdfViewer() {
  document.getElementById('pdfViewerIframe').src = 'about:blank';
  closeModal('pdfViewerModal');
}

// --- Theme ---

function applyTheme(themeName) {
  const isDark = themeName === 'theme-dark';
  document.body.classList.remove('theme-light', 'theme-dark');
  document.body.classList.add(themeName);
  document.documentElement.classList.remove('theme-light', 'theme-dark');
  document.documentElement.classList.add(themeName);
  document.documentElement.style.backgroundColor = isDark ? '#0f172a' : '#f4f6f8';
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  const icon = isDark ? '☀️' : '🌙';
  ['themeToggleBtn', 'ovThemeToggleBtn', 'addThemeToggleBtn'].forEach(id => {
    const b = document.getElementById(id);
    if (b) b.textContent = icon;
  });
}

function initTheme() {
  try { applyTheme(localStorage.getItem('udh_theme') || 'theme-light'); } catch (e) { applyTheme('theme-light'); }
}

function toggleTheme() {
  const next = document.body.classList.contains('theme-dark') ? 'theme-light' : 'theme-dark';
  applyTheme(next);
  try { localStorage.setItem('udh_theme', next); } catch (e) {}
  broadcastCrossTab('theme_changed', { theme: next });
}

// --- Initialization & Service Worker ---

document.addEventListener('DOMContentLoaded', async () => {
  const params = new URLSearchParams(window.location.search);
  const viewParam = (params.get('view') || '').toLowerCase();
  const sajParam = params.get('saj') || null;
  const unitParam = params.get('unit') || 'All';
  const editCompParam = params.get('editComp') ? Number(params.get('editComp')) : null;
  const editPcParam = params.get('editPc') ? Number(params.get('editPc')) : null;

  if (viewParam === 'overview' || viewParam === 'add-part') {
    appState.standaloneView = viewParam;
    document.body.classList.add('standalone-mode');
  }

  initTheme();
  syncStickyHeaderHeight();
  window.addEventListener('resize', syncStickyHeaderHeight);
  setupEventListeners();
  setupPasteListener();
  setupCrossTabSync();

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const initRes = await UDH_DB.init();
  refreshAllViews(sajParam);

  if (appState.standaloneView === 'overview') {
    appState.activeTab = 'tab-project-overview';
    document.querySelectorAll('.tab-content').forEach(c => c.classList.toggle('active', c.id === 'tab-project-overview'));
    if (UDH_DB.isLoaded && (sajParam || appState.currentSaj)) {
      renderOverviewTab(sajParam || appState.currentSaj);
    }
  } else if (appState.standaloneView === 'add-part') {
    if (UDH_DB.isLoaded && editCompParam) {
      openEditPartById(editCompParam, editPcParam);
    } else {
      openAddPartTab(sajParam || appState.currentSaj, unitParam, null, null);
    }
  }

  if (initRes.loaded) {
    showToast(`✓ Connected to ${initRes.source}`);
  }
});

function refreshAllViews(targetSaj = null) {
  renderStatusAndMetrics();
  const st = UDH_DB.getStatus();

  const banner = document.getElementById('loadDbBanner');
  if (banner) banner.classList.toggle('hidden', UDH_DB.isLoaded);

  // Show one-click Reconnect button if we remember the user's previous folder
  const reconnectBtn = document.getElementById('bannerReconnectBtn');
  if (reconnectBtn) {
    if (!UDH_DB.isLoaded && st.savedFolderName && st.supportsDirectDisk) {
      reconnectBtn.textContent = `⚡ Reconnect "${st.savedFolderName}"`;
      reconnectBtn.classList.remove('hidden');
    } else {
      reconnectBtn.classList.add('hidden');
    }
  }

  const headerReloadBtn = document.getElementById('reloadDiskBtn');
  if (headerReloadBtn) headerReloadBtn.classList.toggle('hidden', st.mode !== 'direct-disk');

  const headerManualSaveBtn = document.getElementById('saveDbJsonBtn');
  if (headerManualSaveBtn) {
    // In Direct-Disk mode, saves are automatic — offer manual Backup Download only when loaded
    if (st.mode === 'direct-disk') {
      headerManualSaveBtn.className = 'btn btn-secondary btn-sm';
      headerManualSaveBtn.textContent = '⬇️ Backup JSON';
      headerManualSaveBtn.title = 'Auto-save is active! Click only if you want an extra backup copy.';
    } else {
      headerManualSaveBtn.className = st.isDirty ? 'btn btn-warning btn-sm' : 'btn btn-secondary btn-sm';
      headerManualSaveBtn.textContent = st.isDirty ? '💾 Save JSON*' : '💾 Save JSON';
    }
  }

  appState.projects = UDH_DB.getAllProjects();
  renderProjectsList();
  populateProjectSelectors();
  populateDatasheetDatalist();

  const desiredSaj = targetSaj || appState.currentSaj || (appState.projects[0] ? appState.projects[0].saj : null);
  if (desiredSaj) {
    selectProject(desiredSaj);
  } else {
    document.getElementById('bannerSaj').textContent = '-';
    document.getElementById('bannerProjectName').textContent = 'Connect Your Local Project Folder';
    document.getElementById('bannerSpecSummary').innerHTML = '';
    document.getElementById('dossierTableBody').innerHTML = '<tr><td colspan="10" class="text-center text-muted" style="padding:30px;">Click <strong>📂 Connect Project Folder</strong> above and pick your local <code>ULTIMATE DATABASE HUNTER</code> folder to start.</td></tr>';
  }

  if (appState.activeTab === 'tab-global-catalog') loadGlobalCatalog();
  if (appState.activeTab === 'tab-media-gallery') renderGallery();
  if (appState.activeTab === 'tab-substitutes') renderSubstitutes();
  if (appState.activeTab === 'tab-datasheets') renderDatasheetsTab();
  if (appState.activeTab === 'tab-project-overview' && appState.currentSaj) renderOverviewTab(appState.currentSaj);
}

function renderStatusAndMetrics() {
  const st = UDH_DB.getStatus();
  const statusText = document.getElementById('dbStatusText');
  const dot = document.getElementById('dbStatusDot');

  if (!UDH_DB.isLoaded) {
    statusText.textContent = st.supportsDirectDisk ? 'Ready — Connect Folder' : 'Fallback Mode (Load JSON)';
    dot.className = 'status-dot';
  } else if (st.mode === 'direct-disk') {
    statusText.textContent = `Auto-Save ON • ${st.indexedFiles} media`;
    dot.className = 'status-dot online';
  } else if (st.isDirty) {
    statusText.textContent = `${st.sourceLabel} (Unsaved)`;
    dot.className = 'status-dot dirty';
  } else {
    statusText.textContent = st.sourceLabel;
    dot.className = 'status-dot online';
  }

  const ovDot = document.getElementById('ovStatusDot');
  const ovTxt = document.getElementById('ovStatusText');
  if (ovDot && ovTxt) {
    if (!UDH_DB.isLoaded) { ovDot.className = 'status-dot'; ovTxt.textContent = 'Not Connected'; }
    else if (st.mode === 'direct-disk') { ovDot.className = 'status-dot online'; ovTxt.textContent = 'Auto-Save ON'; }
    else { ovDot.className = st.isDirty ? 'status-dot dirty' : 'status-dot online'; ovTxt.textContent = st.isDirty ? 'Unsaved' : 'Manual Mode'; }
  }

  document.getElementById('statProjects').textContent = st.stats.total_projects;
  document.getElementById('statComponents').textContent = st.stats.total_components;
  document.getElementById('statPhotos').textContent = st.stats.total_media;
  document.getElementById('statDatasheets').textContent = st.stats.total_datasheets;
  document.getElementById('statMissingSap').textContent = st.stats.missing_sap;
  document.getElementById('cardMissingSap').classList.toggle('stat-alert', st.stats.missing_sap > 0);
}

// --- Event Wiring ---

function setupEventListeners() {
  document.getElementById('themeToggleBtn').addEventListener('click', toggleTheme);

  const handleConnectFolder = async () => {
    try {
      const st = await UDH_DB.connectNewFolder();
      const urlSaj = new URLSearchParams(window.location.search).get('saj');
      appState.currentSaj = urlSaj || null;
      refreshAllViews(urlSaj);
      showToast(`✓ Connected directly to local folder (${st.stats.total_projects} projects, ${st.indexedFiles} media files)`);
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      alert(err.message || String(err));
    }
  };

  const handleReconnectFolder = async () => {
    try {
      const st = await UDH_DB.reconnectSavedFolder();
      const urlSaj = new URLSearchParams(window.location.search).get('saj');
      appState.currentSaj = urlSaj || null;
      refreshAllViews(urlSaj);
      showToast(`✓ Reconnected to local folder (${st.indexedFiles} media files linked)`);
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      alert(err.message || String(err));
    }
  };

  document.getElementById('connectFolderHeaderBtn').addEventListener('click', handleConnectFolder);
  document.getElementById('bannerConnectFolderBtn').addEventListener('click', handleConnectFolder);
  document.getElementById('bannerReconnectBtn').addEventListener('click', handleReconnectFolder);

  document.getElementById('reloadDiskBtn').addEventListener('click', async () => {
    try {
      await UDH_DB.reloadFromDisk();
      refreshAllViews(appState.currentSaj);
      showToast('🔄 Reloaded latest data & media from local disk');
    } catch (err) {
      alert(err.message);
    }
  });

  // Manual fallback JSON load/save
  const dbJsonInput = document.getElementById('dbJsonFileInput');
  document.getElementById('bannerLoadJsonFallbackBtn').addEventListener('click', () => dbJsonInput.click());
  dbJsonInput.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      await UDH_DB.loadFromJsonText(await file.text(), file.name);
      appState.currentSaj = null;
      refreshAllViews();
      showToast(`✓ Loaded ${file.name} (Manual mode)`);
    } catch (err) {
      alert('Invalid JSON: ' + err.message);
    } finally {
      dbJsonInput.value = '';
    }
  });

  document.getElementById('saveDbJsonBtn').addEventListener('click', () => {
    if (!UDH_DB.isLoaded) return showToast('Connect a folder first');
    UDH_DB.exportDatabaseJsonDownload();
    renderStatusAndMetrics();
    showToast('⬇️ Downloaded database.json backup copy');
  });

  // Tabs
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.tab === 'tab-project-overview') {
        openOverviewInNewTab(appState.currentSaj);
        return;
      }
      switchTab(btn.dataset.tab);
    });
  });

  // Metrics quick jump
  document.querySelectorAll('.stat-card').forEach(card => {
    card.addEventListener('click', () => {
      const act = card.dataset.action;
      if (act === 'filter-projects') switchTab('tab-project-dossier');
      if (act === 'filter-components') {
        document.getElementById('catalogMissingSapOnly').checked = false;
        switchTab('tab-global-catalog');
      }
      if (act === 'filter-photos') switchTab('tab-media-gallery');
      if (act === 'filter-datasheets') switchTab('tab-datasheets');
      if (act === 'filter-missing-sap') {
        document.getElementById('catalogMissingSapOnly').checked = true;
        switchTab('tab-global-catalog');
      }
    });
  });

  // Global Search
  const gSearch = document.getElementById('globalSearchInput');
  const clearBtn = document.getElementById('clearSearchBtn');
  gSearch.addEventListener('input', (e) => {
    const val = e.target.value.trim();
    clearBtn.style.display = val ? 'block' : 'none';
    if (appState.activeTab === 'tab-project-dossier' && appState.currentSaj) filterDossierTable(val);
    else if (appState.activeTab === 'tab-datasheets') { document.getElementById('datasheetSearchInput').value = val; renderDatasheetsTab(); }
    else { switchTab('tab-global-catalog'); loadGlobalCatalog(val); }
  });
  clearBtn.addEventListener('click', () => {
    gSearch.value = '';
    clearBtn.style.display = 'none';
    if (appState.activeTab === 'tab-project-dossier' && appState.currentSaj) filterDossierTable('');
    else if (appState.activeTab === 'tab-datasheets') { document.getElementById('datasheetSearchInput').value = ''; renderDatasheetsTab(); }
    else loadGlobalCatalog('');
  });

  document.getElementById('projectFilterInput').addEventListener('input', () => { appState.projectListLimit = 200; renderProjectsList(); });
  document.getElementById('dossierSearchInput').addEventListener('input', (e) => filterDossierTable(e.target.value.trim()));
  document.getElementById('catalogCategorySelect').addEventListener('change', () => loadGlobalCatalog());
  document.getElementById('catalogMissingSapOnly').addEventListener('change', () => loadGlobalCatalog());
  document.getElementById('galleryCategoryFilter').addEventListener('change', renderGallery);
  document.getElementById('datasheetSearchInput').addEventListener('input', renderDatasheetsTab);

  // Dossier actions — Open Project Overview in a dedicated new browser tab!
  document.getElementById('openOverviewBtn').addEventListener('click', () => {
    openOverviewInNewTab(appState.currentSaj);
  });
  document.getElementById('addComponentBtn').addEventListener('click', () => {
    openAddPartTab(appState.currentSaj, appState.currentUnit !== 'All' ? appState.currentUnit : 'All', null);
  });
  document.getElementById('exportExcelBtn').addEventListener('click', exportCurrentProjectToCsv);

  // Project modal
  document.getElementById('openNewProjectModalBtn').addEventListener('click', () => openModal('projectModal'));
  document.getElementById('closeProjModalBtn').addEventListener('click', () => closeModal('projectModal'));
  document.getElementById('cancelProjModalBtn').addEventListener('click', () => closeModal('projectModal'));
  document.getElementById('projectForm').addEventListener('submit', handleNewProjectSubmit);

  // Route Chart Import modal
  document.getElementById('openRouteImportBtn').addEventListener('click', () => openModal('routeImportModal'));
  document.getElementById('closeRouteImportBtn').addEventListener('click', () => closeModal('routeImportModal'));
  document.getElementById('cancelRouteImportBtn').addEventListener('click', () => closeModal('routeImportModal'));
  document.getElementById('routeCsvFileInput').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) document.getElementById('routePasteTextarea').value = await f.text();
  });
  document.getElementById('runRouteImportBtn').addEventListener('click', handleRouteChartImport);

  // Component Details modal
  document.getElementById('closeDetailsModalBtn').addEventListener('click', () => closeModal('componentDetailsModal'));
  document.getElementById('closeDetailsFooterBtn').addEventListener('click', () => closeModal('componentDetailsModal'));
  document.getElementById('detailsEditPartBtn').addEventListener('click', () => {
    if (appState.selectedDetailCompId) {
      const cid = appState.selectedDetailCompId;
      closeModal('componentDetailsModal');
      openEditPartById(cid);
    }
  });

  // PDF Viewer & Lightbox
  document.getElementById('closePdfViewerBtn').addEventListener('click', closePdfViewer);
  document.getElementById('closeLightboxBtn').addEventListener('click', () => closeModal('lightboxModal'));
  document.getElementById('lightboxModal').addEventListener('click', (e) => {
    if (e.target.id === 'lightboxModal') closeModal('lightboxModal');
  });

  // Overview Tab (Standalone + Integrated)
  document.getElementById('ovThemeToggleBtn').addEventListener('click', toggleTheme);
  document.getElementById('addThemeToggleBtn').addEventListener('click', toggleTheme);
  document.getElementById('ovBackToDossierBtn').addEventListener('click', () => {
    if (appState.standaloneView === 'overview') {
      if (window.opener && !window.opener.closed) {
        window.close();
        return;
      }
      const url = new URL(window.location.href);
      url.search = appState.currentSaj ? `?saj=${encodeURIComponent(appState.currentSaj)}` : '';
      window.location.href = url.toString();
    } else {
      switchTab('tab-project-dossier');
    }
  });
  document.getElementById('ovSajSwitcher').addEventListener('change', (e) => {
    if (e.target.value) {
      selectProject(e.target.value);
      renderOverviewTab(e.target.value);
      if (appState.standaloneView === 'overview' && window.history && window.history.replaceState) {
        const url = new URL(window.location.href);
        url.searchParams.set('view', 'overview');
        url.searchParams.set('saj', e.target.value);
        window.history.replaceState({}, '', url.toString());
      }
    }
  });
  document.getElementById('ovAddPartBtn').addEventListener('click', () => {
    if (appState.standaloneView === 'overview') {
      openAddPartInNewTab(appState.currentSaj, 'All');
    } else {
      openAddPartTab(appState.currentSaj, 'All', null);
    }
  });
  document.getElementById('ovExportCsvBtn').addEventListener('click', exportCurrentProjectToCsv);
  document.getElementById('openAddUnitModalBtn').addEventListener('click', () => openUnitModal(null));
  document.getElementById('closeUnitModalBtn').addEventListener('click', () => closeModal('unitModalBackdrop'));
  document.getElementById('cancelUnitModalBtn').addEventListener('click', () => closeModal('unitModalBackdrop'));
  document.getElementById('saveUnitModalBtn').addEventListener('click', saveUnitSpecification);

  const pdfDropzone = document.getElementById('pdfDropzone');
  const pdfInput = document.getElementById('pdfFileInput');
  document.getElementById('triggerPdfUploadBtn').addEventListener('click', () => pdfInput.click());
  pdfDropzone.addEventListener('click', () => pdfInput.click());
  pdfDropzone.addEventListener('dragover', (e) => { e.preventDefault(); pdfDropzone.classList.add('drag-over'); });
  pdfDropzone.addEventListener('dragleave', () => pdfDropzone.classList.remove('drag-over'));
  pdfDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    pdfDropzone.classList.remove('drag-over');
    if (e.dataTransfer.files && e.dataTransfer.files[0]) handlePdfUpload(e.dataTransfer.files[0]);
  });
  pdfInput.addEventListener('change', (e) => { if (e.target.files && e.target.files[0]) handlePdfUpload(e.target.files[0]); });

  document.querySelectorAll('#ovPartsFilterPills .filter-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#ovPartsFilterPills .filter-pill').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      appState.ovFilter = btn.dataset.filter;
      renderOverviewPartsTable();
    });
  });
  document.getElementById('ovPartsSearchInput').addEventListener('input', (e) => {
    appState.ovSearch = e.target.value.toLowerCase().trim();
    renderOverviewPartsTable();
  });

  // Add / Edit Part Tab
  document.getElementById('addSajSwitcher').addEventListener('change', (e) => {
    if (e.target.value) {
      document.getElementById('addSajInput').value = e.target.value;
      updateAddPartContextBanner(e.target.value);
    }
  });
  document.getElementById('addSubstituteRowBtn').addEventListener('click', () => addSubstituteRow());
  document.getElementById('addPartCancelBtn').addEventListener('click', () => {
    if (appState.standaloneView === 'add-part') {
      if (window.opener && !window.opener.closed) { window.close(); return; }
      const url = new URL(window.location.href);
      url.search = appState.currentSaj ? `?saj=${encodeURIComponent(appState.currentSaj)}` : '';
      window.location.href = url.toString();
    } else {
      switchTab('tab-project-dossier');
    }
  });
  document.getElementById('addPartSaveAnotherBtn').addEventListener('click', () => submitAddPartForm(true));
  document.getElementById('addPartSaveBtn').addEventListener('click', () => submitAddPartForm(false));

  const imgDropzone = document.getElementById('partImgDropzone');
  const imgInput = document.getElementById('partImgFileInput');
  imgDropzone.addEventListener('click', () => imgInput.click());
  imgInput.addEventListener('change', (e) => handlePartImageFiles(e.target.files));
  imgDropzone.addEventListener('dragover', (e) => { e.preventDefault(); imgDropzone.classList.add('dragover'); });
  imgDropzone.addEventListener('dragleave', () => imgDropzone.classList.remove('dragover'));
  imgDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    imgDropzone.classList.remove('dragover');
    if (e.dataTransfer.files) handlePartImageFiles(e.dataTransfer.files);
  });

  window.addEventListener('beforeunload', (e) => {
    if (UDH_DB.isDirty) { e.preventDefault(); e.returnValue = ''; }
  });
}

// --- Tab Switching ---

function switchTab(tabId) {
  appState.activeTab = tabId;
  document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === tabId));
  document.querySelectorAll('.tab-content').forEach(c => c.classList.toggle('active', c.id === tabId));

  if (tabId === 'tab-global-catalog') loadGlobalCatalog(document.getElementById('globalSearchInput').value.trim());
  if (tabId === 'tab-media-gallery') renderGallery();
  if (tabId === 'tab-substitutes') renderSubstitutes();
  if (tabId === 'tab-datasheets') renderDatasheetsTab();
  if (tabId === 'tab-project-overview' && appState.currentSaj) renderOverviewTab(appState.currentSaj);
  if (tabId === 'tab-add-part' && !document.getElementById('addSajInput').value && appState.currentSaj) {
    openAddPartTab(appState.currentSaj, 'All', null);
  }
}

// --- Tab 1: SAJ Project Dossier ---

function renderProjectsList() {
  const container = document.getElementById('projectsListContainer');
  const q = (document.getElementById('projectFilterInput').value || '').toLowerCase().trim();
  const matched = appState.projects.filter(p => {
    if (!q) return true;
    return String(p.saj).toLowerCase().includes(q) ||
      String(p.project_name || '').toLowerCase().includes(q) ||
      String(p.city || '').toLowerCase().includes(q) ||
      String(p.client_customer || '').toLowerCase().includes(q);
  });

  container.innerHTML = '';
  if (!matched.length) {
    container.innerHTML = '<div class="text-center text-muted" style="padding:18px;font-size:12px;">No projects loaded.</div>';
    return;
  }

  const slice = matched.slice(0, appState.projectListLimit);
  const frag = document.createDocumentFragment();
  slice.forEach(p => {
    const el = document.createElement('div');
    el.className = `project-item ${p.saj === appState.currentSaj ? 'active' : ''}`;
    el.dataset.saj = p.saj;
    el.innerHTML = `
      <div class="project-item-header">
        <span class="project-item-saj">SAJ ${escapeHtml(p.saj)}</span>
        <span class="project-item-count">${p.total_parts || 0} parts • ${p.total_units || 0}u</span>
      </div>
      <div class="project-item-name" title="${escapeHtml(p.project_name || '')}">${escapeHtml(p.project_name || 'Project ' + p.saj)}</div>
      <div class="project-item-meta">${escapeHtml(p.city || '')}${p.client_customer && p.client_customer !== p.project_name ? ' • ' + escapeHtml(p.client_customer) : ''}</div>
    `;
    el.addEventListener('click', () => selectProject(p.saj));
    frag.appendChild(el);
  });

  if (matched.length > slice.length) {
    const moreBtn = document.createElement('button');
    moreBtn.className = 'btn btn-secondary btn-sm';
    moreBtn.style.marginTop = '6px';
    moreBtn.textContent = `Show more (${matched.length - slice.length} remaining)`;
    moreBtn.onclick = () => { appState.projectListLimit += 300; renderProjectsList(); };
    frag.appendChild(moreBtn);
  }
  container.appendChild(frag);
}

function populateProjectSelectors() {
  [document.getElementById('ovSajSwitcher'), document.getElementById('addSajSwitcher')].forEach(sel => {
    if (!sel) return;
    const prev = sel.value || appState.currentSaj || '';
    sel.innerHTML = '<option value="">Select SAJ Project...</option>';
    const frag = document.createDocumentFragment();
    appState.projects.slice(0, 500).forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.saj;
      opt.textContent = `SAJ ${p.saj} — ${p.project_name || 'Project ' + p.saj} (${p.total_parts || 0}p)`;
      frag.appendChild(opt);
    });
    sel.appendChild(frag);
    if (prev) sel.value = prev;
  });
}

function populateDatasheetDatalist() {
  const dl = document.getElementById('datasheetsDatalist');
  if (!dl) return;
  dl.innerHTML = '';
  (UDH_DB.db.datasheets || []).forEach(ds => {
    const opt = document.createElement('option');
    opt.value = ds.doc_code;
    opt.label = `${ds.doc_code} — ${ds.title || ''}`;
    dl.appendChild(opt);
  });
}

function selectProject(saj) {
  appState.currentSaj = saj;
  appState.currentUnit = 'All';
  appState.currentSection = 'All';
  appState.currentLevel = 'All';

  document.querySelectorAll('.project-item').forEach(el => el.classList.toggle('active', el.dataset.saj === saj));

  const dossier = UDH_DB.getProjectDossier(saj);
  appState.currentProjectDossier = dossier;
  if (!dossier) return;

  document.getElementById('bannerSaj').textContent = dossier.saj;
  document.getElementById('bannerProjectName').textContent = dossier.project_name || `Project ${dossier.saj}`;
  renderBannerSpecSummary(dossier);
  setupUnitFilter(dossier);
  renderDossierTable(dossier.components || []);
  syncStickyHeaderHeight();
}

function renderBannerSpecSummary(dossier) {
  const summaryEl = document.getElementById('bannerSpecSummary');
  const chips = [];
  if (dossier.building_type) chips.push(`<span class="spec-pill spec-pill-highlight">🏢 ${escapeHtml(dossier.building_type)}</span>`);
  if (dossier.city) chips.push(`<span class="spec-pill">📍 ${escapeHtml(dossier.city)}</span>`);
  if (dossier.region) chips.push(`<span class="spec-pill">🗺️ ${escapeHtml(dossier.region)}</span>`);
  if (dossier.units && dossier.units.length > 0) chips.push(`<span class="spec-pill">🛗 ${dossier.units.length} Unit${dossier.units.length > 1 ? 's' : ''}</span>`);
  const ctrlUnit = (dossier.units || []).find(u => u.controller_model);
  if (ctrlUnit) chips.push(`<span class="spec-pill">⚡ ${escapeHtml(ctrlUnit.controller_model)}</span>`);
  const cnt = (dossier.components || []).length;
  chips.push(`<span class="spec-pill">📦 ${cnt} Part${cnt === 1 ? '' : 's'} Logged</span>`);
  summaryEl.innerHTML = chips.join('');
}

function setupUnitFilter(dossier) {
  const allBtn = document.getElementById('btnAllUnits');
  const dropdown = document.getElementById('unitSelectDropdown');
  const secDropdown = document.getElementById('sectionSelectDropdown');
  const lvlDropdown = document.getElementById('levelSelectDropdown');

  dropdown.innerHTML = '<option value="">Select Unit / Car...</option>';
  const unitsSet = new Set();
  (dossier.components || []).forEach(c => { if (c.unit_label && c.unit_label !== 'All') unitsSet.add(c.unit_label); });
  Array.from(unitsSet).sort().forEach(u => {
    const opt = document.createElement('option');
    opt.value = u;
    opt.textContent = `Unit ${u}`;
    dropdown.appendChild(opt);
  });

  allBtn.classList.add('active');
  dropdown.value = '';
  secDropdown.value = 'All';
  lvlDropdown.value = 'All';

  const triggerFilter = () => filterDossierTable(document.getElementById('dossierSearchInput').value.trim());
  secDropdown.onchange = () => { appState.currentSection = secDropdown.value || 'All'; triggerFilter(); };
  lvlDropdown.onchange = () => { appState.currentLevel = lvlDropdown.value || 'All'; triggerFilter(); };
  dropdown.onchange = () => {
    appState.currentUnit = dropdown.value || 'All';
    allBtn.classList.toggle('active', appState.currentUnit === 'All');
    triggerFilter();
  };
  allBtn.onclick = () => {
    appState.currentUnit = 'All';
    dropdown.value = '';
    allBtn.classList.add('active');
    triggerFilter();
  };
}

function matchesDossierStateFilters(p) {
  if (appState.currentUnit !== 'All' && p.unit_label !== appState.currentUnit && p.unit_label !== 'All' && p.unit_label) return false;
  if (appState.currentSection !== 'All' && (p.section || '') !== appState.currentSection) return false;
  if (appState.currentLevel !== 'All' && (p.part_level || 'Assembly') !== appState.currentLevel) return false;
  return true;
}

function filterDossierTable(searchTerm) {
  if (!appState.currentProjectDossier) return;
  const q = (searchTerm || '').trim().toLowerCase();
  const qStem = UDH_Utils.normalizeDwgStem(q);
  const matched = (appState.currentProjectDossier.components || []).filter(p => {
    if (!matchesDossierStateFilters(p)) return false;
    if (!q) return true;
    const fields = [
      p.material_name, p.oem_part_number, p.sap_number, p.category, p.item_no,
      p.assembly_dwg, p.parent_assembly_dwg, p.model_type, p.datasheet_code,
      p.specifications, p.project_notes, p.sub_part_number
    ];
    if (fields.some(f => f && String(f).toLowerCase().includes(q))) return true;
    if ((p.all_substitutes || []).some(s =>
      (s.sub_part_number && s.sub_part_number.toLowerCase().includes(q)) ||
      (s.sub_sap_number && String(s.sub_sap_number).toLowerCase().includes(q))
    )) return true;
    if (qStem.length >= 3 && [p.oem_part_number, p.assembly_dwg, p.parent_assembly_dwg]
      .some(f => f && String(f).toLowerCase().includes(qStem))) return true;
    return false;
  });
  renderDossierTable(matched);
}

function renderDossierTable(parts) {
  const tbody = document.getElementById('dossierTableBody');
  const filtered = parts.filter(matchesDossierStateFilters);
  document.getElementById('dossierPartCount').textContent = `Showing ${filtered.length} components`;
  tbody.innerHTML = '';

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="text-center text-muted" style="padding:28px;">No matching parts for current filters. Click "➕ Add Part to this SAJ" to register one.</td></tr>`;
    return;
  }

  const frag = document.createDocumentFragment();
  filtered.forEach(p => {
    const tr = document.createElement('tr');
    const sapHtml = p.sap_number
      ? makeCopyBadge('badge-sap', p.sap_number, 'SAP# copied!', 'Click to copy SAP#')
      : `<span class="badge badge-missing" title="Click to assign SAP#" onclick="promptAssignSap(${p.component_id})">Missing SAP</span>`;
    const partNoHtml = p.oem_part_number
      ? makeCopyBadge('badge-part', p.oem_part_number, 'Part# copied!', 'Click to copy Part#')
      : '<span class="text-muted">-</span>';

    let subHtml = '<span class="text-muted">-</span>';
    if (p.all_substitutes && p.all_substitutes.length) {
      subHtml = p.all_substitutes.map((s, i) => {
        const val = s.sub_sap_number || s.sub_part_number || '';
        const ttl = `Option ${i + 1}: ${s.sub_material_name || ''} | Part: ${s.sub_part_number || '-'} | SAP: ${s.sub_sap_number || '-'} | Ref: ${s.sub_source || ''}`;
        return makeCopyBadge('badge-sub', val, 'Substitute copied!', ttl, val || ('Sub ' + (i + 1)));
      }).join(' ');
    }

    let mediaHtml = '<span class="text-muted">-</span>';
    if (p.media && p.media.length) {
      const first = p.media[0];
      const srcAttr = first.cached_url ? `src="${escapeHtml(first.cached_url)}"` : `src="${PLACEHOLDER_IMG}" data-disk-path="${escapeHtml(first.file_path)}" data-media-id="${first.id}"`;
      mediaHtml = `<div style="display:flex;align-items:center;gap:5px;">
        <img ${srcAttr} class="media-thumbnail-preview" alt="${escapeHtml(first.file_name)}" onclick="openLocalLightbox('${escapeJs(first.file_path)}','${escapeJs(first.caption || first.file_name)}',${first.id})">
        <span style="font-size:11px;color:var(--text-muted);">${p.media.length > 1 ? '+' + (p.media.length - 1) : ''}</span>
      </div>`;
    }

    const itemLabel = p.item_no ? `Item ${p.item_no}` : (p.category || '-');
    tr.innerHTML = `
      <td><strong>${escapeHtml(p.unit_label || 'All')}</strong></td>
      <td><span class="badge badge-category">${escapeHtml(itemLabel)}</span></td>
      <td><strong>${escapeHtml(p.material_name)}</strong>${renderComponentMetaHtml(p)}</td>
      <td>${partNoHtml}</td>
      <td>${sapHtml}</td>
      <td>${p.base_price != null && p.base_price !== '' ? Number(p.base_price).toFixed(2) : '-'}</td>
      <td>${subHtml}</td>
      <td>${mediaHtml}</td>
      <td style="max-width:220px;font-size:11.5px;color:var(--text-muted);">${escapeHtml(p.specifications || p.project_notes || '')}</td>
      <td class="text-right" style="white-space:nowrap;">
        <button class="btn btn-secondary btn-sm" onclick="showComponentDetails(${p.component_id})">Details</button>
        <button class="btn btn-secondary btn-sm" title="Edit Part" onclick="openEditPartById(${p.component_id},${p.project_component_id})">✏️</button>
        <button class="btn btn-secondary btn-sm" title="Remove from SAJ" onclick="deleteProjectComponent(${p.project_component_id})">🗑️</button>
      </td>
    `;
    frag.appendChild(tr);
  });
  tbody.appendChild(frag);
  hydrateDiskImages(tbody);
}

// --- Tab 2: Global Parts Catalog ---

function populateCatalogItemOptions() {
  const select = document.getElementById('catalogCategorySelect');
  const prevVal = select.value || 'All';
  const itemSet = new Set();
  (UDH_DB.db.components || []).forEach(c => {
    const lbl = c.item_no ? `Item ${c.item_no}` : (c.category || '');
    if (lbl) itemSet.add(lbl);
  });
  const sorted = Array.from(itemSet).sort((a, b) => {
    const na = parseInt(a.replace(/\D/g, ''), 10);
    const nb = parseInt(b.replace(/\D/g, ''), 10);
    if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
    return a.localeCompare(b);
  });
  select.innerHTML = '<option value="All">All Items</option>';
  sorted.forEach(lbl => {
    const opt = document.createElement('option');
    opt.value = lbl;
    opt.textContent = lbl;
    select.appendChild(opt);
  });
  select.value = sorted.includes(prevVal) ? prevVal : 'All';
}

function loadGlobalCatalog(searchQuery = null) {
  populateCatalogItemOptions();
  const q = searchQuery !== null ? searchQuery : document.getElementById('globalSearchInput').value.trim();
  const cat = document.getElementById('catalogCategorySelect').value;
  const missingOnly = document.getElementById('catalogMissingSapOnly').checked;
  const list = UDH_DB.searchComponents({ q, category: cat, has_sap: missingOnly ? false : null, limit: 5000 });
  renderCatalogTable(list);
}

function renderCatalogTable(components) {
  const tbody = document.getElementById('catalogTableBody');
  document.getElementById('catalogResultsCount').textContent = `${components.length} components found`;
  tbody.innerHTML = '';

  if (!components.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted" style="padding:28px;">No matching components found.</td></tr>';
    return;
  }

  const slice = components.slice(0, appState.catalogLimit);
  const frag = document.createDocumentFragment();
  slice.forEach(c => {
    const tr = document.createElement('tr');
    const sapHtml = c.sap_number
      ? makeCopyBadge('badge-sap', c.sap_number, 'SAP# copied!', 'Click to copy SAP#')
      : `<span class="badge badge-missing" onclick="promptAssignSap(${c.component_id})">Missing SAP</span>`;
    const partNoHtml = c.oem_part_number
      ? makeCopyBadge('badge-part', c.oem_part_number, 'Part# copied!', 'Click to copy Part#')
      : '<span class="text-muted">-</span>';
    const usedInHtml = c.saj
      ? `<span class="badge badge-category" style="cursor:pointer;" onclick="selectProject('${escapeJs(c.saj)}');switchTab('tab-project-dossier');">🏢 SAJ ${escapeHtml(c.saj)} (${escapeHtml(c.unit_label || 'All')})${c.usages_count > 1 ? ' +' + (c.usages_count - 1) : ''}</span>`
      : '<span class="text-muted">Master Only</span>';

    let subHtml = '<span class="text-muted">-</span>';
    if (c.all_substitutes && c.all_substitutes.length) {
      subHtml = c.all_substitutes.map((s, i) => {
        const val = s.sub_sap_number || s.sub_part_number || '';
        return makeCopyBadge('badge-sub', val, 'Substitute copied!', `${s.sub_material_name || ''} | ${s.sub_source || ''}`, val || ('Sub ' + (i + 1)));
      }).join(' ');
    }

    const itemLabel = c.item_no ? `Item ${c.item_no}` : (c.category || '-');
    tr.innerHTML = `
      <td><span class="badge badge-category">${escapeHtml(itemLabel)}</span></td>
      <td><strong>${escapeHtml(c.material_name)}</strong>${renderComponentMetaHtml(c)}</td>
      <td>${partNoHtml}</td>
      <td>${sapHtml}</td>
      <td>${subHtml}</td>
      <td>${usedInHtml}</td>
      <td>${c.media_count > 0 ? '📷 ' + c.media_count : '-'}</td>
      <td><button class="btn btn-secondary btn-sm" onclick="showComponentDetails(${c.component_id})">Details</button></td>
    `;
    frag.appendChild(tr);
  });

  if (components.length > slice.length) {
    const trMore = document.createElement('tr');
    trMore.innerHTML = `<td colspan="8" class="text-center"><button class="btn btn-secondary btn-sm" id="loadMoreCatalogBtn">Load more (${components.length - slice.length} remaining)</button></td>`;
    frag.appendChild(trMore);
  }
  tbody.appendChild(frag);
  const moreBtn = document.getElementById('loadMoreCatalogBtn');
  if (moreBtn) moreBtn.onclick = () => { appState.catalogLimit += 300; renderCatalogTable(components); };
}

// --- Tab 3: Datasheets Library ---

function renderDatasheetsTab() {
  const q = document.getElementById('datasheetSearchInput').value.trim();
  const list = UDH_DB.searchDatasheets(q);
  document.getElementById('datasheetsCount').textContent = `${list.length} datasheets`;
  const tbody = document.getElementById('datasheetsTableBody');
  tbody.innerHTML = '';

  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted" style="padding:28px;">No datasheets match your query.</td></tr>';
    return;
  }

  list.forEach(ds => {
    const tr = document.createElement('tr');
    const itemsText = (ds.item_nos || []).slice(0, 6).join(', ') + ((ds.item_nos || []).length > 6 ? '...' : '');
    const dwgsText = (ds.assembly_dwgs || []).slice(0, 4).join(', ') + ((ds.assembly_dwgs || []).length > 4 ? ` (+${ds.assembly_dwgs.length - 4})` : '');
    tr.innerHTML = `
      <td><span class="badge badge-part">${escapeHtml(ds.doc_code)}</span></td>
      <td><span class="badge badge-category">${escapeHtml(ds.factory || '-')}</span></td>
      <td><strong>${escapeHtml(ds.title || ds.file_name)}</strong><div style="font-size:11px;color:var(--text-muted);margin-top:2px;">Models: ${escapeHtml((ds.model_types || []).slice(0, 6).join(', '))}</div></td>
      <td>${escapeHtml(itemsText || '-')}</td>
      <td style="font-family:var(--font-mono);font-size:11px;">${escapeHtml(dwgsText || '-')}</td>
      <td class="text-right" style="white-space:nowrap;">
        <button class="btn btn-primary btn-sm" onclick="openLocalPdf('${escapeJs(ds.file_path)}','${escapeJs(ds.file_name)}',null,'modal')">👁️ View</button>
        <button class="btn btn-secondary btn-sm" onclick="openLocalPdf('${escapeJs(ds.file_path)}','${escapeJs(ds.file_name)}',null,'tab')">↗ Tab</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

// --- Tab 4: Photo Gallery ---

function renderGallery() {
  const container = document.getElementById('galleryGridContainer');
  const filterCat = document.getElementById('galleryCategoryFilter').value;
  const items = UDH_DB.getGalleryItems(filterCat);
  container.innerHTML = '';

  if (!items.length) {
    container.innerHTML = '<div class="text-center text-muted" style="grid-column:1/-1;padding:36px;">No component photos recorded yet. Paste a screenshot (Ctrl+V) anywhere or attach photos in the Add Part tab — saved directly into local data/media/photos/.</div>';
    return;
  }

  items.forEach(m => {
    const card = document.createElement('div');
    card.className = 'gallery-card';
    const srcAttr = m.cached_url ? `src="${escapeHtml(m.cached_url)}"` : `src="${PLACEHOLDER_IMG}" data-disk-path="${escapeHtml(m.file_path)}" data-media-id="${m.id}"`;
    card.innerHTML = `
      <div class="gallery-card-img-wrapper" onclick="openLocalLightbox('${escapeJs(m.file_path)}','${escapeJs(m.caption || m.material_name)}',${m.id})">
        <img ${srcAttr} alt="${escapeHtml(m.file_name)}" loading="lazy">
      </div>
      <div class="gallery-card-body">
        <div class="gallery-card-title">${escapeHtml(m.material_name)}</div>
        <div class="gallery-card-meta">Part: ${escapeHtml(m.oem_part_number || '-')} • SAP: ${escapeHtml(m.sap_number || '-')}</div>
        <div style="margin-top:8px;display:flex;justify-content:space-between;align-items:center;">
          <span class="badge badge-category">${escapeHtml(m.category)}</span>
          <div style="display:flex;gap:4px;">
            <button class="btn btn-secondary btn-sm" title="Download copy" onclick="openLocalPdf('${escapeJs(m.file_path)}','${escapeJs(m.file_name)}',${m.id},'download')">⬇️</button>
            <button class="btn btn-secondary btn-sm" title="Unlink photo" onclick="deleteMediaItem(${m.id})">🗑️</button>
          </div>
        </div>
      </div>
    `;
    container.appendChild(card);
  });
  hydrateDiskImages(container);
}

// --- Tab 5: Substitutes ---

function renderSubstitutes() {
  const container = document.getElementById('substitutesGridContainer');
  const subs = UDH_DB.searchComponents({ limit: 5000 }).filter(c => c.all_substitutes && c.all_substitutes.length > 0);
  container.innerHTML = '';

  if (!subs.length) {
    container.innerHTML = '<div class="text-center text-muted" style="grid-column:1/-1;padding:36px;">No substitute items recorded yet.</div>';
    return;
  }

  subs.forEach(s => {
    const card = document.createElement('div');
    card.className = 'substitute-card';
    const branches = s.all_substitutes.map((sub, idx) => `
      <div style="display:flex;align-items:center;gap:10px;margin-top:${idx > 0 ? '10px' : '0'};">
        <div class="sub-arrow">➔</div>
        <div class="sub-part-box" style="border-color:rgba(46,125,50,0.4);background-color:var(--success-bg);flex:1;">
          <div style="font-size:10.5px;color:var(--success);font-weight:700;">${escapeHtml(sub.relation_type || 'APPROVED REPLACEMENT')}</div>
          <div style="font-weight:700;margin-top:3px;">${escapeHtml(sub.sub_material_name || s.material_name)}</div>
          <div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;">
            ${makeCopyBadge('badge-part', sub.sub_part_number || '', 'Part# copied!', 'Copy Substitute Part#', sub.sub_part_number || '-')}
            ${makeCopyBadge('badge-sap', sub.sub_sap_number || '', 'SAP# copied!', 'Copy Substitute SAP#', sub.sub_sap_number || 'Pending SAP')}
          </div>
          ${sub.sub_source ? `<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">Ref: ${escapeHtml(sub.sub_source)}</div>` : ''}
          ${sub.notes ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${escapeHtml(sub.notes)}</div>` : ''}
        </div>
      </div>
    `).join('');

    card.innerHTML = `
      <div class="sub-part-box">
        <div style="font-size:10.5px;color:var(--text-muted);font-weight:700;">ORIGINAL / BASE PART</div>
        <div style="font-weight:700;margin-top:3px;">${escapeHtml(s.material_name)}</div>
        <div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;">
          ${makeCopyBadge('badge-part', s.oem_part_number || '', 'Part# copied!', 'Copy Original Part#', s.oem_part_number || '-')}
          ${makeCopyBadge('badge-sap', s.sap_number || '', 'SAP# copied!', 'Copy Original SAP#', s.sap_number || 'No SAP')}
        </div>
        ${s.used_in_text ? `<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">Used in: ${escapeHtml(s.used_in_text)}</div>` : ''}
      </div>
      <div>${branches}</div>
    `;
    container.appendChild(card);
  });
}

// --- Tab 6: Project Overview & As-Built Hub ---

function renderOverviewTab(saj) {
  const dossier = UDH_DB.getProjectDossier(saj);
  if (!dossier) return;
  appState.currentProjectDossier = dossier;
  appState.ovUnitsLimit = 60;

  document.getElementById('ovSajSwitcher').value = dossier.saj;
  document.getElementById('ovHeaderSaj').textContent = `SAJ ${dossier.saj}`;
  document.getElementById('ovHeaderName').textContent = dossier.project_name || `Project ${dossier.saj}`;
  if (appState.standaloneView === 'overview') {
    document.title = `SAJ ${dossier.saj} Overview — Ultimate Database Hunter`;
  }
  document.getElementById('ovHeaderSub').textContent = [dossier.client_customer, dossier.city, dossier.remarks].filter(Boolean).join(' • ');

  renderOverviewUnits(dossier.units || []);
  renderOverviewPdfs(dossier.documents || []);
  renderOverviewReadiness(dossier.components || []);
}

function renderOverviewUnits(units) {
  const container = document.getElementById('ovUnitsGrid');
  document.getElementById('ovUnitsCountTag').textContent = `${units.length} Unit${units.length === 1 ? '' : 's'} Configured`;

  const pdfUnitSelect = document.getElementById('pdfUnitTagSelect');
  pdfUnitSelect.innerHTML = '<option value="All Units Combined">All Units Combined</option>';
  units.slice(0, 100).forEach(u => {
    const opt = document.createElement('option');
    opt.value = u.unit_label;
    opt.textContent = u.unit_label;
    pdfUnitSelect.appendChild(opt);
  });

  if (!units.length) {
    container.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:22px;color:var(--text-muted);border:1px dashed var(--border);border-radius:6px;">No unit specifications saved yet. Click "➕ Add / Edit Unit Spec" above.</div>';
    return;
  }

  container.innerHTML = '';
  const slice = units.slice(0, appState.ovUnitsLimit);
  const frag = document.createDocumentFragment();
  slice.forEach(u => {
    const box = document.createElement('div');
    box.className = 'unit-box';
    box.innerHTML = `
      <div class="unit-box-top">
        <span class="unit-pill-badge">${escapeHtml(u.unit_label)}</span>
        <span class="badge badge-category">⚙️ ${u.parts_count || 0} Parts</span>
      </div>
      <div class="unit-spec-list">
        <span class="spec-k">Equip / Serial:</span><span class="spec-v">${escapeHtml(u.equipment_no || '-')}</span>
        <span class="spec-k">Elevator Type:</span><span class="spec-v">${escapeHtml(u.elevator_type || 'Pending Parts List')}</span>
        <span class="spec-k">Capacity:</span><span class="spec-v">${escapeHtml(u.capacity || '-')}</span>
        <span class="spec-k">Rated Speed:</span><span class="spec-v">${escapeHtml(u.speed || '-')}</span>
        <span class="spec-k">Drive / VFD:</span><span class="spec-v">${escapeHtml(u.drive_model || '-')}</span>
        <span class="spec-k">Controller:</span><span class="spec-v">${escapeHtml(u.controller_model || '-')}</span>
        <span class="spec-k">Stops / Floors:</span><span class="spec-v">${escapeHtml(u.floors || '-')}</span>
        <span class="spec-k">Door System:</span><span class="spec-v">${escapeHtml(u.door_type || '-')}</span>
      </div>
      ${u.notes ? `<div style="font-size:11px;color:var(--text-muted);font-style:italic;">${escapeHtml(u.notes)}</div>` : ''}
      <div class="unit-box-footer">
        <button class="btn btn-secondary btn-sm" onclick="openUnitModal('${escapeJs(u.unit_label)}')">✏️ Edit Specs</button>
        <button class="btn btn-primary btn-sm" onclick="appState.standaloneView==='overview'?openAddPartInNewTab('${escapeJs(appState.currentSaj)}','${escapeJs(u.unit_label)}'):openAddPartTab('${escapeJs(appState.currentSaj)}','${escapeJs(u.unit_label)}',null)">➕ Add Part</button>
      </div>
    `;
    frag.appendChild(box);
  });

  if (units.length > slice.length) {
    const more = document.createElement('div');
    more.style.cssText = 'grid-column:1/-1;text-align:center;';
    more.innerHTML = `<button class="btn btn-secondary btn-sm" id="ovLoadMoreUnitsBtn">Show more units (${units.length - slice.length} remaining)</button>`;
    frag.appendChild(more);
  }
  container.appendChild(frag);
  const moreBtn = document.getElementById('ovLoadMoreUnitsBtn');
  if (moreBtn) moreBtn.onclick = () => { appState.ovUnitsLimit += 100; renderOverviewUnits(units); };
}

function renderOverviewPdfs(documents) {
  const grid = document.getElementById('ovPdfDocsGrid');
  document.getElementById('ovPdfCountTag').textContent = `${documents.length} PDF${documents.length === 1 ? '' : 's'} Attached`;

  if (!documents.length) {
    grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:20px;color:var(--text-muted);border:1px dashed var(--border);border-radius:6px;">No As-Built PDFs attached yet for this SAJ. Drop a PDF above — it saves directly into <code>data/media/parts_lists/</code>.</div>';
    return;
  }

  grid.innerHTML = '';
  documents.forEach(doc => {
    const card = document.createElement('div');
    card.className = 'pdf-doc-card';
    card.innerHTML = `
      <div style="font-size:28px;line-height:1;">📄</div>
      <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;">
        <div style="font-size:12.5px;font-weight:700;word-break:break-all;">${escapeHtml(doc.file_name)}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--text-muted);">
          <span class="badge badge-sap">${escapeHtml(doc.unit_tag || 'All Units')}</span>
          <span class="badge badge-category">${escapeHtml(doc.category || 'As-Built PDF')}</span>
          <span>💾 ${formatFileSize(doc.file_size)}</span>
        </div>
        ${doc.caption ? `<div style="font-size:11.5px;font-style:italic;color:var(--text-muted);">${escapeHtml(doc.caption)}</div>` : ''}
        <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" onclick="openLocalPdf('${escapeJs(doc.file_path)}','${escapeJs(doc.file_name)}',${doc.id},'modal')">👁️ View PDF</button>
          <button class="btn btn-secondary btn-sm" onclick="openLocalPdf('${escapeJs(doc.file_path)}','${escapeJs(doc.file_name)}',${doc.id},'tab')">↗ New Tab</button>
          <button class="btn btn-secondary btn-sm" onclick="openLocalPdf('${escapeJs(doc.file_path)}','${escapeJs(doc.file_name)}',${doc.id},'download')">⬇️</button>
          <button class="btn btn-secondary btn-sm" style="color:var(--danger);" onclick="deleteMediaItem(${doc.id})">🗑️</button>
        </div>
      </div>
    `;
    grid.appendChild(card);
  });
}

function renderOverviewReadiness(components) {
  const total = components.length;
  let ready = 0, missingSap = 0, unpriced = 0;
  components.forEach(c => {
    const hasOem = Boolean(c.oem_part_number && String(c.oem_part_number).trim());
    const hasSap = Boolean(c.sap_number && String(c.sap_number).trim());
    const hasPrice = c.base_price != null && Number(c.base_price) > 0;
    if (!hasSap) missingSap++;
    if (!hasPrice) unpriced++;
    if (hasOem && hasSap && hasPrice) ready++;
  });

  document.getElementById('kpiTotalParts').textContent = total;
  document.getElementById('kpiReadyToQuote').textContent = ready;
  document.getElementById('kpiMissingSap').textContent = missingSap;
  document.getElementById('kpiNeedsPrice').textContent = unpriced;

  const readyPct = total ? Math.round((ready / total) * 100) : 0;
  const sapPct = total ? Math.round((missingSap / total) * 100) : 0;
  const pricePct = total ? Math.round((unpriced / total) * 100) : 0;

  document.getElementById('ovReadinessTag').textContent = `${readyPct}% Commercial Ready`;
  document.getElementById('ovSaturationText').textContent = `${readyPct}% Ready (${ready} / ${total} parts)`;
  document.getElementById('barFillReady').style.width = `${readyPct}%`;
  document.getElementById('barFillSapGap').style.width = `${Math.min(100 - readyPct, sapPct)}%`;
  document.getElementById('barFillPriceGap').style.width = `${Math.min(100 - readyPct - sapPct, pricePct)}%`;

  document.getElementById('pillFilterAll').textContent = `All Parts (${total})`;
  document.getElementById('pillFilterMissingSap').textContent = `⚠️ Missing SAP# (${missingSap})`;
  document.getElementById('pillFilterUnpriced').textContent = `🛑 Unpriced (${unpriced})`;
  document.getElementById('pillFilterReady').textContent = `✅ Ready (${ready})`;

  renderOverviewPartsTable();
}

function renderOverviewPartsTable() {
  const tbody = document.getElementById('ovQuickPartsBody');
  const dossier = appState.currentProjectDossier;
  if (!dossier || !dossier.components) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted" style="padding:20px;">No components logged yet.</td></tr>';
    return;
  }

  let parts = dossier.components;
  if (appState.ovFilter === 'missing-sap') parts = parts.filter(c => !c.sap_number || !String(c.sap_number).trim());
  if (appState.ovFilter === 'unpriced') parts = parts.filter(c => c.base_price == null || Number(c.base_price) <= 0);
  if (appState.ovFilter === 'ready') parts = parts.filter(c => c.oem_part_number && c.sap_number && Number(c.base_price) > 0);
  if (appState.ovSearch) {
    const q = appState.ovSearch;
    parts = parts.filter(c => [c.material_name, c.oem_part_number, c.sap_number, c.category, c.unit_label].some(f => f && String(f).toLowerCase().includes(q)));
  }

  tbody.innerHTML = '';
  if (!parts.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted" style="padding:22px;">No parts match filter.</td></tr>';
    return;
  }

  const frag = document.createDocumentFragment();
  parts.forEach(c => {
    const tr = document.createElement('tr');
    const sapHtml = c.sap_number
      ? makeCopyBadge('badge-sap', c.sap_number, 'SAP# copied!')
      : `<span class="badge badge-missing" onclick="promptAssignSap(${c.component_id})">+ Assign SAP</span>`;
    const priceHtml = (c.base_price != null && Number(c.base_price) > 0)
      ? `<strong>${Number(c.base_price).toFixed(2)}</strong>`
      : '<span class="badge" style="background:var(--danger-bg);color:var(--danger);">Unquoted</span>';
    tr.innerHTML = `
      <td><strong>${escapeHtml(c.unit_label || 'All')}</strong></td>
      <td><span class="badge badge-category">${escapeHtml(c.item_no ? 'Item ' + c.item_no : (c.category || 'Spare'))}</span></td>
      <td><a href="javascript:void(0)" style="font-weight:700;color:var(--text-heading);text-decoration:none;" onclick="showComponentDetails(${c.component_id})">${escapeHtml(c.material_name)}</a></td>
      <td>${makeCopyBadge('badge-part', c.oem_part_number || '', 'Part# copied!', 'Copy Part#', c.oem_part_number || '-')}</td>
      <td>${sapHtml}</td>
      <td>${priceHtml}</td>
      <td>${c.sub_part_number ? `<span class="badge badge-sub">${escapeHtml(c.sub_part_number)}</span>` : '<span class="text-muted">-</span>'}</td>
      <td class="text-right" style="white-space:nowrap;">
        <button class="btn btn-secondary btn-sm" onclick="showComponentDetails(${c.component_id})">🔍</button>
        <button class="btn btn-primary btn-sm" onclick="openEditPartById(${c.component_id},${c.project_component_id})">✏️</button>
      </td>
    `;
    frag.appendChild(tr);
  });
  tbody.appendChild(frag);
}

// --- Tab 7: Add / Edit Part ---

function openAddPartTab(saj, unitLabel = 'All', editComp = null, editPcId = null) {
  appState.editCompId = editComp ? editComp.component_id : null;
  appState.editPcId = editPcId || null;
  appState.stagedMedia = [];
  appState.substituteCount = 0;

  const targetSaj = saj || appState.currentSaj || (appState.projects[0] ? appState.projects[0].saj : '');
  document.getElementById('addSajInput').value = targetSaj;
  document.getElementById('addSajSwitcher').value = targetSaj;
  updateAddPartContextBanner(targetSaj);

  document.getElementById('addFormModeTitle').textContent = editComp ? `✏️ Editing Component #${editComp.component_id}` : '➕ Register Engineering Spare Part';
  document.getElementById('addPartSaveBtn').textContent = editComp ? '💾 Update Part on Disk' : '💾 Save Part to Disk';

  document.getElementById('addMaterialName').value = editComp ? (editComp.material_name || '') : '';
  document.getElementById('addOemPartNo').value = editComp ? (editComp.oem_part_number || '') : '';
  document.getElementById('addSapNumber').value = editComp ? (editComp.sap_number || '') : '';
  document.getElementById('addCategory').value = editComp ? (editComp.category || 'Elevator Spare') : 'Elevator Spare';
  document.getElementById('addItemNo').value = editComp ? (editComp.item_no || '') : '';
  document.getElementById('addSection').value = editComp ? (editComp.section || '') : '';
  document.getElementById('addPartLevel').value = editComp ? (editComp.part_level || 'Assembly') : 'Assembly';
  document.getElementById('addDatasheetCode').value = editComp ? (editComp.datasheet_code || '') : '';
  document.getElementById('addSpecs').value = editComp ? (editComp.specifications || '') : '';
  document.getElementById('addUnitInput').value = unitLabel || 'All';
  document.getElementById('addQtyInput').value = editComp ? (editComp.quantity || 1) : 1;
  document.getElementById('addPriceInput').value = (editComp && editComp.base_price != null) ? editComp.base_price : '';
  document.getElementById('addRemarksInput').value = editComp ? (editComp.project_notes || '') : '';

  document.getElementById('addSubstitutesContainer').innerHTML = '<div class="text-muted text-center" id="subEmptyPlaceholder" style="padding:14px;border:1px dashed var(--border);border-radius:6px;font-size:12.5px;">No substitute parts configured. Click "➕ Add Substitute Option" above if applicable.</div>';
  if (editComp && Array.isArray(editComp.substitutes) && editComp.substitutes.length) {
    editComp.substitutes.forEach(s => addSubstituteRow({
      sub_material_name: s.material_name,
      sub_part_number: s.oem_part_number,
      sub_sap_number: s.sap_number,
      sub_source: s.reference_source,
      relation_type: s.relation_type,
      sub_price: s.base_price,
      notes: s.notes
    }));
  }

  renderStagedMedia();
  switchTab('tab-add-part');
  document.getElementById('addMaterialName').focus();
}

function openEditPartById(compId, pcId = null) {
  if (appState.standaloneView === 'overview') {
    openAddPartInNewTab(appState.currentSaj, 'All', compId, pcId);
    return;
  }
  const detail = UDH_DB.getComponentDetail(compId);
  if (!detail) return showToast('Component not found');
  let targetSaj = appState.currentSaj;
  let unitLabel = 'All';
  if (pcId) {
    const usage = (detail.usages || []).find(u => Number(u.pc_id) === Number(pcId));
    if (usage) {
      targetSaj = usage.saj;
      unitLabel = usage.unit_label || 'All';
      detail.quantity = usage.quantity || 1;
      detail.project_notes = usage.notes || '';
    }
  } else if (detail.usages && detail.usages.length) {
    targetSaj = detail.usages[0].saj;
    unitLabel = detail.usages[0].unit_label || 'All';
    pcId = detail.usages[0].pc_id;
    detail.quantity = detail.usages[0].quantity || 1;
    detail.project_notes = detail.usages[0].notes || '';
  }
  openAddPartTab(targetSaj, unitLabel, detail, pcId);
}

function updateAddPartContextBanner(saj) {
  const dossier = UDH_DB.getProjectDossier(saj);
  document.getElementById('addBannerSaj').textContent = saj ? `SAJ ${saj}` : 'SAJ ?';
  document.getElementById('addBannerTitle').textContent = dossier ? (dossier.project_name || `Project ${saj}`) : 'Select Target SAJ Project';
  document.getElementById('addBannerMeta').textContent = dossier
    ? [dossier.client_customer, dossier.city, dossier.remarks].filter(Boolean).join(' • ')
    : 'Choose an active SAJ contract from the dropdown.';

  const dl = document.getElementById('projectUnitsDatalist');
  dl.innerHTML = '<option value="All">All Units</option>';
  if (dossier) {
    const uSet = new Set();
    (dossier.units || []).forEach(u => uSet.add(u.unit_label));
    (dossier.components || []).forEach(c => { if (c.unit_label) uSet.add(c.unit_label); });
    Array.from(uSet).slice(0, 60).forEach(u => {
      const opt = document.createElement('option');
      opt.value = u;
      dl.appendChild(opt);
    });
  }
}

function addSubstituteRow(subData = {}) {
  const container = document.getElementById('addSubstitutesContainer');
  const ph = document.getElementById('subEmptyPlaceholder');
  if (ph) ph.style.display = 'none';
  appState.substituteCount++;
  const idx = appState.substituteCount;
  const card = document.createElement('div');
  card.className = 'substitute-item-card';
  card.id = `subCard_${idx}`;
  card.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <strong style="font-size:12.5px;color:var(--success);">🔄 Substitute Option #${idx}</strong>
      <button type="button" class="btn btn-secondary btn-sm" style="color:var(--danger);" onclick="removeSubstituteRow(${idx})">✕ Remove</button>
    </div>
    <div class="field-row">
      <div class="form-control-group"><label>Substitute Material Name</label><input type="text" class="sub-material-name" value="${escapeHtml(subData.sub_material_name || '')}"></div>
      <div class="form-control-group"><label>Substitute Part Number</label><input type="text" class="sub-part-number" value="${escapeHtml(subData.sub_part_number || '')}"></div>
    </div>
    <div class="field-row">
      <div class="form-control-group"><label>Substitute SAP#</label><input type="text" class="sub-sap-number" value="${escapeHtml(subData.sub_sap_number || '')}"></div>
      <div class="form-control-group"><label>SPARQS / Datasheet Ref</label><input type="text" class="sub-source" value="${escapeHtml(subData.sub_source || '')}"></div>
    </div>
    <div class="field-row">
      <div class="form-control-group">
        <label>Relation Type</label>
        <select class="sub-relation-type">
          <option value="Confirmed Replacement" ${subData.relation_type === 'Confirmed Replacement' ? 'selected' : ''}>Confirmed Replacement</option>
          <option value="Approved Equivalent" ${subData.relation_type === 'Approved Equivalent' ? 'selected' : ''}>Approved Equivalent</option>
          <option value="Direct Supersession" ${subData.relation_type === 'Direct Supersession' ? 'selected' : ''}>Direct Supersession</option>
          <option value="Modified Fit Required" ${subData.relation_type === 'Modified Fit Required' ? 'selected' : ''}>Modified Fit Required</option>
        </select>
      </div>
      <div class="form-control-group"><label>Sub Price (SAR)</label><input type="number" step="0.01" class="sub-price" value="${subData.sub_price != null ? subData.sub_price : ''}"></div>
    </div>
    <div class="form-control-group"><label>Compatibility Notes</label><input type="text" class="sub-notes" value="${escapeHtml(subData.notes || '')}"></div>
  `;
  container.appendChild(card);
}

function removeSubstituteRow(idx) {
  const el = document.getElementById(`subCard_${idx}`);
  if (el) el.remove();
  if (!document.querySelectorAll('.substitute-item-card').length) {
    const ph = document.getElementById('subEmptyPlaceholder');
    if (ph) ph.style.display = 'block';
  }
}

function handlePartImageFiles(files) {
  Array.from(files || []).forEach(file => {
    if (!file.type.startsWith('image/')) return;
    const previewUrl = URL.createObjectURL(file);
    appState.stagedMedia.push({
      file,
      previewUrl,
      file_name: file.name,
      file_size: file.size,
      category: 'Nameplate',
      caption: document.getElementById('addMaterialName').value.trim() || file.name
    });
    renderStagedMedia();
  });
}

function renderStagedMedia() {
  const grid = document.getElementById('stagedMediaGrid');
  document.getElementById('stagedPhotoCountBadge').textContent = `${appState.stagedMedia.length} photo(s) staged`;
  grid.innerHTML = '';
  appState.stagedMedia.forEach((m, idx) => {
    const card = document.createElement('div');
    card.className = 'staged-item-card';
    card.innerHTML = `
      <div class="staged-thumb-wrapper" onclick="openRawLightbox('${escapeJs(m.previewUrl)}','${escapeJs(m.caption || m.file_name)}')">
        <img src="${m.previewUrl}" alt="staged">
      </div>
      <div style="padding:10px;display:flex;flex-direction:column;gap:6px;">
        <div style="font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(m.file_name)} (${formatFileSize(m.file_size)})</div>
        <select style="font-size:11.5px;padding:4px;" onchange="appState.stagedMedia[${idx}].category=this.value">
          ${['Nameplate', 'Damaged', 'Replacement', 'Original', 'Wiring', 'Photo'].map(opt => `<option value="${opt}" ${m.category === opt ? 'selected' : ''}>${opt}</option>`).join('')}
        </select>
        <input type="text" style="font-size:11.5px;padding:4px;" placeholder="Caption..." value="${escapeHtml(m.caption || '')}" oninput="appState.stagedMedia[${idx}].caption=this.value">
        <button type="button" class="btn btn-secondary btn-sm" style="color:var(--danger);" onclick="appState.stagedMedia.splice(${idx},1);renderStagedMedia();">🗑️ Remove</button>
      </div>
    `;
    grid.appendChild(card);
  });
}

async function submitAddPartForm(addAnother = false) {
  const saj = document.getElementById('addSajInput').value.trim();
  const materialName = document.getElementById('addMaterialName').value.trim();
  if (!saj) return alert('Select or enter a Target SAJ project.');
  if (!materialName) return alert('Enter a Material / Component Name.');

  const dsCode = document.getElementById('addDatasheetCode').value.trim();
  const dsMatch = (UDH_DB.db.datasheets || []).find(d => d.doc_code.toLowerCase() === dsCode.toLowerCase());

  const substitutes = [];
  document.querySelectorAll('.substitute-item-card').forEach(card => {
    const mat = card.querySelector('.sub-material-name').value.trim();
    const part = card.querySelector('.sub-part-number').value.trim();
    const sap = card.querySelector('.sub-sap-number').value.trim();
    if (mat || part || sap) {
      substitutes.push({
        sub_material_name: mat,
        sub_part_number: part,
        sub_sap_number: sap,
        sub_source: card.querySelector('.sub-source').value.trim(),
        relation_type: card.querySelector('.sub-relation-type').value,
        sub_price: card.querySelector('.sub-price').value ? parseFloat(card.querySelector('.sub-price').value) : null,
        notes: card.querySelector('.sub-notes').value.trim()
      });
    }
  });

  const payload = {
    edit_mode: Boolean(appState.editCompId),
    component_id: appState.editCompId,
    project_component_id: appState.editPcId,
    saj,
    unit_label: document.getElementById('addUnitInput').value.trim() || 'All',
    material_name: materialName,
    oem_part_number: document.getElementById('addOemPartNo').value.trim(),
    sap_number: document.getElementById('addSapNumber').value.trim(),
    category: document.getElementById('addCategory').value,
    item_no: document.getElementById('addItemNo').value.trim(),
    section: document.getElementById('addSection').value,
    part_level: document.getElementById('addPartLevel').value,
    datasheet_code: dsCode,
    datasheet_path: dsMatch ? dsMatch.file_path : '',
    specifications: document.getElementById('addSpecs').value.trim(),
    quantity: parseInt(document.getElementById('addQtyInput').value, 10) || 1,
    base_price: document.getElementById('addPriceInput').value ? parseFloat(document.getElementById('addPriceInput').value) : null,
    notes: document.getElementById('addRemarksInput').value.trim(),
    substitutes
  };

  try {
    const res = await UDH_DB.saveProjectComponent(payload);
    for (const m of appState.stagedMedia) {
      await UDH_DB.uploadMedia({
        file: m.file,
        file_name: m.file_name,
        file_size: m.file_size,
        category: m.category,
        entity_type: 'component',
        entity_id: res.component_id,
        caption: m.caption || materialName
      });
    }

    broadcastCrossTab('db_updated', { saj: res.saj });
    refreshAllViews(res.saj);
    const savedNote = UDH_DB.mode === 'direct-disk' ? 'written directly to disk!' : 'staged — click Save JSON';
    showToast(`✓ Saved "${materialName}" to SAJ ${res.saj} (${savedNote})`);
    if (addAnother) {
      openAddPartTab(res.saj, payload.unit_label, null, null);
    } else if (appState.standaloneView === 'add-part') {
      if (window.opener && !window.opener.closed) setTimeout(() => window.close(), 600);
    } else {
      switchTab('tab-project-dossier');
    }
  } catch (err) {
    alert('Save failed: ' + err.message);
  }
}

// --- Modals & Mutations ---

function showComponentDetails(compId) {
  const comp = UDH_DB.getComponentDetail(compId);
  if (!comp) return showToast('Component not found');
  appState.selectedDetailCompId = comp.component_id;

  document.getElementById('detailsModalTitle').textContent = `⚙️ ${comp.material_name}`;
  const usagesHtml = (comp.usages && comp.usages.length)
    ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">${comp.usages.map(u => `<span class="badge badge-category" style="cursor:pointer;" onclick="closeModal('componentDetailsModal');selectProject('${escapeJs(u.saj)}');switchTab('tab-project-dossier');">🏢 SAJ ${escapeHtml(u.saj)} (${escapeHtml(u.unit_label || 'All')}) ×${u.quantity || 1} — ${escapeHtml(u.project_name || '')}</span>`).join('')}</div>`
    : '<div class="text-muted" style="font-size:12px;">Not assigned to any project.</div>';

  const subsHtml = (comp.substitutes && comp.substitutes.length)
    ? comp.substitutes.map((s, i) => `
        <div style="padding:9px;background:var(--success-bg);border:1px solid rgba(46,125,50,0.35);border-radius:6px;margin-top:6px;">
          <div style="font-weight:700;color:var(--success);font-size:12px;">Option ${i + 1}: ${escapeHtml(s.material_name)} (${escapeHtml(s.relation_type)})</div>
          <div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;">
            ${makeCopyBadge('badge-part', s.oem_part_number || '', 'Part# copied!', 'Copy Sub Part#', 'Part: ' + (s.oem_part_number || '-'))}
            ${makeCopyBadge('badge-sap', s.sap_number || '', 'SAP# copied!', 'Copy Sub SAP#', 'SAP: ' + (s.sap_number || 'None'))}
          </div>
          ${s.reference_source ? `<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">Ref: ${escapeHtml(s.reference_source)}</div>` : ''}
          ${s.notes ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${escapeHtml(s.notes)}</div>` : ''}
        </div>`).join('')
    : '<div class="text-muted" style="font-size:12px;margin-top:4px;">No approved substitute recorded.</div>';

  const mediaHtml = (comp.media && comp.media.length)
    ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;">${comp.media.map(m => {
        const srcAttr = m.cached_url ? `src="${escapeHtml(m.cached_url)}"` : `src="${PLACEHOLDER_IMG}" data-disk-path="${escapeHtml(m.file_path)}" data-media-id="${m.id}"`;
        return `<div style="cursor:pointer;" onclick="openLocalLightbox('${escapeJs(m.file_path)}','${escapeJs(m.caption || comp.material_name)}',${m.id})">
          <img ${srcAttr} style="width:72px;height:72px;object-fit:cover;border-radius:6px;border:1px solid var(--border);">
          <div style="font-size:10px;color:var(--text-muted);max-width:72px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(m.category)}</div>
        </div>`;
      }).join('')}</div>`
    : '<div class="text-muted" style="font-size:12px;margin-top:4px;">No photos attached yet.</div>';

  const body = document.getElementById('detailsModalBody');
  body.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;background:var(--bg-page);padding:12px;border-radius:8px;border:1px solid var(--border);gap:12px;">
      <div>
        <div style="font-size:15px;font-weight:800;color:var(--text-heading);">${escapeHtml(comp.material_name)}</div>
        <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <span class="badge badge-category">${escapeHtml(comp.item_no ? 'Item ' + comp.item_no : (comp.category || 'Spare'))}</span>
          ${makeCopyBadge('badge-part', comp.oem_part_number || '', 'Part# copied!', 'Copy Part#', comp.oem_part_number || 'No Part#')}
          ${comp.sap_number ? makeCopyBadge('badge-sap', comp.sap_number, 'SAP# copied!') : `<span class="badge badge-missing" onclick="promptAssignSap(${comp.component_id})">Missing SAP</span>`}
        </div>
        ${renderComponentMetaHtml(comp)}
      </div>
      <div style="text-align:right;white-space:nowrap;">
        <div style="font-size:10.5px;color:var(--text-muted);font-weight:700;">BASE PRICE</div>
        <div style="font-size:16px;font-weight:800;color:var(--primary);">${comp.base_price != null ? Number(comp.base_price).toFixed(2) + ' ' + (comp.currency || 'SAR') : 'TBC'}</div>
      </div>
    </div>
    <div><h4 style="font-size:11.5px;color:var(--text-muted);text-transform:uppercase;">🏢 Where Used</h4>${usagesHtml}</div>
    <div><h4 style="font-size:11.5px;color:var(--text-muted);text-transform:uppercase;">🔄 Approved Substitutes</h4>${subsHtml}</div>
    <div><h4 style="font-size:11.5px;color:var(--text-muted);text-transform:uppercase;">📷 Photos & Nameplates</h4>${mediaHtml}</div>
    ${comp.specifications ? `<div><h4 style="font-size:11.5px;color:var(--text-muted);text-transform:uppercase;">📝 Technical Specifications</h4><div style="font-size:12px;background:var(--bg-page);padding:9px 12px;border-radius:6px;border:1px solid var(--border);margin-top:4px;">${escapeHtml(comp.specifications)}</div></div>` : ''}
  `;
  openModal('componentDetailsModal');
  hydrateDiskImages(body);
}

async function handleNewProjectSubmit(e) {
  e.preventDefault();
  try {
    const res = await UDH_DB.saveProject({
      saj: document.getElementById('newSajInput').value.trim(),
      project_name: document.getElementById('newProjectNameInput').value.trim(),
      client_customer: document.getElementById('newCustomerInput').value.trim(),
      city: document.getElementById('newCityInput').value.trim(),
      remarks: document.getElementById('newProjRemarksInput').value.trim()
    });
    closeModal('projectModal');
    document.getElementById('projectForm').reset();
    broadcastCrossTab('db_updated', { saj: res.saj });
    refreshAllViews(res.saj);
    showToast(`✓ Project SAJ ${res.saj} saved to disk`);
  } catch (err) {
    alert(err.message);
  }
}

async function handleRouteChartImport() {
  const txt = document.getElementById('routePasteTextarea').value.trim();
  if (!txt) return alert('Paste Route Chart rows or choose a CSV file first.');
  try {
    const res = await UDH_DB.importRouteChartText(txt);
    closeModal('routeImportModal');
    document.getElementById('routePasteTextarea').value = '';
    document.getElementById('routeCsvFileInput').value = '';
    broadcastCrossTab('db_updated', {});
    refreshAllViews();
    showToast(`✓ Route Chart merged to disk: +${res.projectsAdded} projects, +${res.unitsAdded} units`);
  } catch (err) {
    alert('Import error: ' + err.message);
  }
}

async function promptAssignSap(compId) {
  const sap = prompt('Enter 7-digit SAP Material # for this component:');
  if (!sap || !sap.trim()) return;
  await UDH_DB.saveProjectComponent({ saj: appState.currentSaj || 'GENERAL', component_id: compId, sap_number: sap.trim() });
  broadcastCrossTab('db_updated', { saj: appState.currentSaj });
  refreshAllViews(appState.currentSaj);
  showToast('✓ SAP# saved to disk');
}

async function deleteProjectComponent(pcId) {
  if (!confirm('Remove this component from the current SAJ project?')) return;
  await UDH_DB.deleteProjectComponent(pcId);
  broadcastCrossTab('db_updated', { saj: appState.currentSaj });
  refreshAllViews(appState.currentSaj);
  showToast('🗑️ Component removed and saved');
}

function openUnitModal(unitLabel) {
  const dossier = appState.currentProjectDossier;
  const existing = (unitLabel && dossier && dossier.units)
    ? dossier.units.find(u => String(u.unit_label || '').toLowerCase() === unitLabel.toLowerCase())
    : null;

  document.getElementById('unitModalTitle').textContent = existing ? `✏️ Edit Unit: ${existing.unit_label}` : `➕ Add Unit (SAJ ${appState.currentSaj})`;
  document.getElementById('unitInputLabel').value = existing ? existing.unit_label : `Unit ${(dossier && dossier.units ? dossier.units.length : 0) + 1}`;
  document.getElementById('unitInputEquipNo').value = existing ? (existing.equipment_no || '') : '';
  document.getElementById('unitInputType').value = existing ? (existing.elevator_type || '') : 'Passenger Elevator (Traction)';
  document.getElementById('unitInputCapacity').value = existing ? (existing.capacity || '') : '';
  document.getElementById('unitInputSpeed').value = existing ? (existing.speed || '') : '';
  document.getElementById('unitInputDrive').value = existing ? (existing.drive_model || '') : '';
  document.getElementById('unitInputController').value = existing ? (existing.controller_model || '') : '';
  document.getElementById('unitInputFloors').value = existing ? (existing.floors || '') : '';
  document.getElementById('unitInputDoor').value = existing ? (existing.door_type || '') : '';
  document.getElementById('unitInputNotes').value = existing ? (existing.notes || '') : '';
  openModal('unitModalBackdrop');
}

async function saveUnitSpecification() {
  try {
    await UDH_DB.saveUnit({
      saj: appState.currentSaj,
      unit_label: document.getElementById('unitInputLabel').value.trim(),
      equipment_no: document.getElementById('unitInputEquipNo').value.trim(),
      elevator_type: document.getElementById('unitInputType').value.trim(),
      capacity: document.getElementById('unitInputCapacity').value.trim(),
      speed: document.getElementById('unitInputSpeed').value.trim(),
      drive_model: document.getElementById('unitInputDrive').value.trim(),
      controller_model: document.getElementById('unitInputController').value.trim(),
      floors: document.getElementById('unitInputFloors').value.trim(),
      door_type: document.getElementById('unitInputDoor').value.trim(),
      notes: document.getElementById('unitInputNotes').value.trim()
    });
    closeModal('unitModalBackdrop');
    broadcastCrossTab('db_updated', { saj: appState.currentSaj });
    refreshAllViews(appState.currentSaj);
    showToast('✓ Unit specification saved to disk');
  } catch (err) {
    alert(err.message);
  }
}

async function handlePdfUpload(file) {
  if (!appState.currentSaj) return alert('Select a project first.');
  if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') return alert('Please select a valid .pdf file.');
  try {
    const res = await UDH_DB.uploadMedia({
      file,
      file_name: file.name,
      entity_type: 'project',
      saj: appState.currentSaj,
      unit_tag: document.getElementById('pdfUnitTagSelect').value || 'All Units Combined',
      category: document.getElementById('pdfDocTypeSelect').value || 'As-Built Parts List',
      caption: document.getElementById('pdfCaptionInput').value.trim()
    });
    document.getElementById('pdfCaptionInput').value = '';
    document.getElementById('pdfFileInput').value = '';
    broadcastCrossTab('db_updated', { saj: appState.currentSaj });
    refreshAllViews(appState.currentSaj);
    showToast(res.writtenToDisk ? `✓ Saved original PDF to data/${res.file_path}` : `✓ Attached ${file.name} (manual mode)`);
  } catch (err) {
    alert('PDF save failed: ' + err.message);
  }
}

async function deleteMediaItem(mediaId) {
  if (!confirm('Remove this attachment link from database.json? (The file in data/media/ is kept safe on disk.)')) return;
  await UDH_DB.deleteMedia(mediaId);
  broadcastCrossTab('db_updated', { saj: appState.currentSaj });
  refreshAllViews(appState.currentSaj);
  showToast('🗑️ Attachment unlinked from database.json');
}

// --- Clipboard Paste (Ctrl+V) ---

function setupPasteListener() {
  window.addEventListener('paste', (e) => {
    const items = (e.clipboardData || (e.originalEvent && e.originalEvent.clipboardData) || {}).items || [];
    for (const item of items) {
      if (item.type && item.type.indexOf('image') !== -1) {
        const file = item.getAsFile();
        if (!file) continue;
        if (appState.activeTab === 'tab-add-part') {
          const previewUrl = URL.createObjectURL(file);
          appState.stagedMedia.push({
            file,
            previewUrl,
            file_name: `pasted_${Date.now()}.png`,
            file_size: file.size,
            category: 'Nameplate',
            caption: document.getElementById('addMaterialName').value.trim() || 'Clipboard Screenshot'
          });
          renderStagedMedia();
          showToast('📷 Screenshot staged — will save full-resolution PNG to data/media/photos/');
        } else {
          handleQuickPasteToDossier(file);
        }
      }
    }
  });
}

async function handleQuickPasteToDossier(file) {
  if (!appState.currentProjectDossier || !appState.currentProjectDossier.components || !appState.currentProjectDossier.components.length) {
    return showToast('Select an SAJ project with components first to attach a pasted photo');
  }
  const parts = appState.currentProjectDossier.components;
  let msg = 'Attach pasted photo to which component?\n\n';
  parts.slice(0, 15).forEach((p, i) => {
    msg += `${i + 1}. ${p.material_name} (${p.oem_part_number || p.sap_number || 'No Part#'})\n`;
  });
  msg += `\nEnter number (1-${Math.min(parts.length, 15)}):`;
  const choice = prompt(msg, '1');
  if (!choice) return;
  const idx = parseInt(choice, 10) - 1;
  if (idx < 0 || idx >= parts.length) return;
  const target = parts[idx];
  const category = prompt('Photo tag (Nameplate / Damaged / Replacement / Original / Wiring):', 'Nameplate') || 'Nameplate';
  const caption = prompt('Caption / Note:', target.material_name) || target.material_name;
  const res = await UDH_DB.uploadMedia({
    file,
    file_name: `pasted_${Date.now()}.png`,
    file_size: file.size,
    category,
    entity_type: 'component',
    entity_id: target.component_id,
    caption
  });
  broadcastCrossTab('db_updated', { saj: appState.currentSaj });
  refreshAllViews(appState.currentSaj);
  showToast(res.writtenToDisk ? `✓ Saved full-resolution PNG to data/${res.file_path}` : '✓ Photo attached');
}

// --- Excel CSV Export ---

function exportCurrentProjectToCsv() {
  if (!appState.currentProjectDossier) return alert('Select a project first.');
  const d = appState.currentProjectDossier;
  const headers = ['SAJ#', 'Project Name', 'Customer', 'Unit', 'Section', 'Item #', 'Level', 'Component Name', 'Part Number', 'SAP#', 'Qty', 'Price (SAR)', 'Datasheet', 'Substitute Material', 'Sub Part Number', 'Sub SAP#', 'Sub Reference', 'Remarks'];
  const rows = [headers];
  (d.components || []).forEach(p => {
    rows.push([
      d.saj, d.project_name || '', d.client_customer || '', p.unit_label || 'All',
      p.section || '', p.item_no || '', p.part_level || '', p.material_name || '',
      p.oem_part_number || '', p.sap_number || '', p.quantity || 1, p.base_price ?? '',
      p.datasheet_code || '', p.sub_material_name || '', p.sub_part_number || '',
      p.sub_sap_number || '', p.sub_source || '', p.specifications || p.project_notes || ''
    ]);
  });
  const csv = '\uFEFF' + rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `SAJ_${d.saj}_Parts_Library.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('📥 Excel CSV downloaded');
}
