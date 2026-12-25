/**
 * Ultimate Database Hunter — Frontend Application Engine
 * High-performance vanilla JS Single Page Application (SPA)
 */

let appState = {
  currentSaj: null,
  currentUnit: 'All',
  currentSection: 'All',
  projects: [],
  currentProjectDossier: null,
  allComponents: [],
  serverStatus: null,
  activeTab: 'tab-project-dossier'
};

function hl(text, query) {
  return query ? window.UDHSearch.highlight(text, query) : escapeHtml(text);
}

function makeCopyBadge(cls, copyValue, toastMsg, titleText, displayText = null, hlQuery = '') {
  const rawVal = copyValue == null ? '' : String(copyValue).trim();
  const label = displayText != null ? String(displayText) : rawVal;
  if (!rawVal) return `<span class="badge ${cls}">${escapeHtml(label || '-')}</span>`;
  return `<span class="badge ${cls} copy-pill" title="${escapeHtml(titleText || ('Click to copy: ' + rawVal))}" onclick="event.stopPropagation();copyToClipboard(${udhJsArg(rawVal)}, ${udhJsArg(toastMsg || 'Copied!')})">${hl(label, hlQuery)}</span>`;
}

// Measures the pinned areas of the dossier so the filter bar and table can be sized to fit the screen
function syncDossierStickyVars() {
  const root = document.documentElement.style;
  const header = document.querySelector('.app-header');
  const top = document.querySelector('.dossier-sticky-top');
  const bar = document.querySelector('#tab-project-dossier .table-toolbar');
  if (header) root.setProperty('--app-header-h', header.offsetHeight + 'px');
  if (top) root.setProperty('--dossier-sticky-h', top.offsetHeight + 'px');
  if (bar) root.setProperty('--table-toolbar-h', bar.offsetHeight + 'px');
}

function observeDossierStickyHeights() {
  syncDossierStickyVars();
  window.addEventListener('resize', syncDossierStickyVars);
  if (typeof ResizeObserver === 'undefined') return;
  const ro = new ResizeObserver(syncDossierStickyVars);
  ['.app-header', '.dossier-sticky-top', '#tab-project-dossier .table-toolbar'].forEach((sel) => {
    const el = document.querySelector(sel);
    if (el) ro.observe(el);
  });
}

function syncStickyHeaderHeight() {
  const header = document.querySelector('.app-header');
  if (header) {
    document.documentElement.style.setProperty('--app-header-h', `${header.offsetHeight}px`);
  }
}

function renderComponentMetaHtml(c) {
  const chips = [];
  if (c.set_code) {
    chips.push(`<span class="badge badge-micro" title="Datasheet SET Code">SET ${escapeHtml(c.set_code)}</span>`);
  }
  if (c.datasheet_code && c.datasheet_path) {
    const dsPage = parseInt(c.datasheet_page, 10) > 0 ? parseInt(c.datasheet_page, 10) : 0; // optional
    const dsHref = escapeHtml(udhDatasheetHref(c.datasheet_path, c.component_id));
    chips.push(`<a class="datasheet-pill-link" href="${dsHref}" target="_blank" rel="noopener" title="Open ${escapeHtml(c.datasheet_code)} with this part highlighted${dsPage ? ' (opens at page ' + dsPage + ')' : ''}" onclick="event.stopPropagation()">📄 ${escapeHtml(c.datasheet_code)}${dsPage ? ' · p.' + dsPage : ''}</a>`);
  }
  if (chips.length === 0) return '';
  return `<div class="meta-chip-row">${chips.join('')}</div>`;
}

// --- Initialization ---

document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  syncStickyHeaderHeight();
  window.addEventListener('resize', syncStickyHeaderHeight);
  observeDossierStickyHeights();
  setupEventListeners();
  loadServerStatus();
  loadProjects();
  setupPasteListener();
  setupCrossTabSync();
});

function applyTheme(themeName) {
  const isDark = (themeName === 'theme-dark');
  document.body.className = themeName;
  document.documentElement.classList.remove('theme-light', 'theme-dark');
  document.documentElement.classList.add(themeName);
  document.documentElement.style.backgroundColor = isDark ? '#0f172a' : '#f4f6f8';
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  updateThemeIcon();
}

function initTheme() {
  const saved = localStorage.getItem('udh_theme') || 'theme-light';
  applyTheme(saved);
}

function toggleTheme() {
  const current = document.body.classList.contains('theme-dark') ? 'theme-light' : 'theme-dark';
  applyTheme(current);
  localStorage.setItem('udh_theme', current);
  broadcastThemeChange(current);
}

function broadcastThemeChange(themeName) {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel('udh_channel');
      channel.postMessage({ type: 'theme_changed', theme: themeName });
    }
  } catch (e) {}
}

function updateThemeIcon() {
  const btn = document.getElementById('themeToggleBtn');
  if (btn) {
    btn.textContent = document.body.classList.contains('theme-dark') ? '☀️' : '🌙';
  }
}

// --- Event Listeners ---

function setupEventListeners() {
  // Theme toggle
  document.getElementById('themeToggleBtn').addEventListener('click', toggleTheme);

  // Header Refresh Button
  const headerRefreshBtn = document.getElementById('headerRefreshBtn');
  if (headerRefreshBtn) {
    headerRefreshBtn.addEventListener('click', async () => {
      headerRefreshBtn.classList.add('spinning');
      headerRefreshBtn.disabled = true;
      try {
        await Promise.all([
          loadServerStatus(),
          loadProjects(appState.currentSaj)
        ]);
        if (appState.currentSaj) {
          await selectProject(appState.currentSaj);
        }
        showToast('✓ Database and active project refreshed');
      } catch (err) {
        showToast('⚠️ Refresh failed: ' + err.message);
      } finally {
        setTimeout(() => {
          headerRefreshBtn.classList.remove('spinning');
          headerRefreshBtn.disabled = false;
        }, 600);
      }
    });
  }

  // Tab navigation
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Metrics cards click
  document.querySelectorAll('.stat-card').forEach(card => {
    card.addEventListener('click', () => {
      const action = card.dataset.action;
      if (action === 'filter-projects') switchTab('tab-project-dossier');
      if (action === 'filter-components') switchTab('tab-global-catalog');
      if (action === 'filter-photos') switchTab('tab-media-gallery');
      if (action === 'filter-missing-sap') {
        switchTab('tab-global-catalog');
        document.getElementById('catalogMissingSapOnly').checked = true;
        loadGlobalCatalog();
      }
    });
  });

  // Global Search
  const searchInput = document.getElementById('globalSearchInput');
  const clearBtn = document.getElementById('clearSearchBtn');

  // Typing delay (debounce): wait until you pause for a moment before searching,
  // so a big database isn't re-filtered on every single keystroke.
  const SEARCH_DELAY_MS = 120;
  const makeDebounced = (fn) => {
    let timer = null;
    const run = (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), SEARCH_DELAY_MS); };
    run.cancel = () => clearTimeout(timer);
    return run;
  };

  const runGlobalSearch = makeDebounced((val) => {
    if (appState.activeTab === 'tab-project-dossier' && appState.currentSaj) {
      filterDossierTable(val);
    } else {
      switchTab('tab-global-catalog');                 // loads the catalog with the text in the search box
    }
  });

  searchInput.addEventListener('input', (e) => {
    const val = e.target.value.trim();
    clearBtn.style.display = val ? 'block' : 'none';   // the X reacts instantly
    runGlobalSearch(val);
  });

  clearBtn.addEventListener('click', () => {
    runGlobalSearch.cancel();
    searchInput.value = '';
    clearBtn.style.display = 'none';
    if (appState.activeTab === 'tab-project-dossier' && appState.currentSaj) {
      filterDossierTable('');
    } else {
      loadGlobalCatalog('');
    }
  });

  // Sidebar Project filter
  document.getElementById('projectFilterInput').addEventListener('input', (e) => {
    const q = e.target.value.trim();
    document.querySelectorAll('.project-item').forEach(el => {
      const match = window.UDHSearch.test(q, [el.dataset.saj, el.dataset.name]);
      el.style.display = match ? 'flex' : 'none';
    });
  });

  // Dossier Table internal filter
  const runDossierSearch = makeDebounced((val) => filterDossierTable(val));
  document.getElementById('dossierSearchInput').addEventListener('input', (e) => {
    runDossierSearch(e.target.value.trim());
  });

  // Catalog category filter
  document.getElementById('catalogCategorySelect').addEventListener('change', () => loadGlobalCatalog());
  document.getElementById('catalogMissingSapOnly').addEventListener('change', () => loadGlobalCatalog());
  document.getElementById('catalogSortSelect').addEventListener('change', () => renderCatalogTable(appState.allComponents || []));

  // Gallery filter
  document.getElementById('galleryCategoryFilter').addEventListener('change', renderGallery);

  // Modals
  document.getElementById('openNewProjectModalBtn').addEventListener('click', () => openModal('projectModal'));
  document.getElementById('closeProjModalBtn').addEventListener('click', () => closeModal('projectModal'));
  document.getElementById('cancelProjModalBtn').addEventListener('click', () => closeModal('projectModal'));

  document.getElementById('addComponentBtn').addEventListener('click', () => {
    const targetSaj = appState.currentSaj || '';
    const targetUnit = appState.currentUnit !== 'All' ? appState.currentUnit : '';
    let url = 'add_part.html';
    const params = [];
    if (targetSaj) params.push(`saj=${encodeURIComponent(targetSaj)}`);
    if (targetUnit) params.push(`unit=${encodeURIComponent(targetUnit)}`);
    if (params.length > 0) url += `?${params.join('&')}`;
    window.open(url, '_blank');
  });

  const openOverviewBtn = document.getElementById('openOverviewBtn');
  if (openOverviewBtn) {
    openOverviewBtn.addEventListener('click', () => {
      const targetSaj = appState.currentSaj || '';
      if (!targetSaj) {
        showToast('Please select a project first');
        return;
      }
      const url = `project_overview.html?saj=${encodeURIComponent(targetSaj)}`;
      window.open(url, '_blank');
    });
  }

  // Details Modal
  const closeDetBtn = document.getElementById('closeDetailsModalBtn');
  if (closeDetBtn) closeDetBtn.addEventListener('click', () => closeModal('componentDetailsModal'));
  const closeDetFootBtn = document.getElementById('closeDetailsFooterBtn');
  if (closeDetFootBtn) closeDetFootBtn.addEventListener('click', () => closeModal('componentDetailsModal'));

  // Forms
  document.getElementById('projectForm').addEventListener('submit', handleNewProjectSubmit);

  // Lightbox
  document.getElementById('closeLightboxBtn').addEventListener('click', () => {
    document.getElementById('lightboxModal').classList.remove('show');
  });
  document.getElementById('lightboxModal').addEventListener('click', (e) => {
    if (e.target.id === 'lightboxModal') {
      document.getElementById('lightboxModal').classList.remove('show');
    }
  });
}

// --- Navigation & Tabs ---

function switchTab(tabId) {
  appState.activeTab = tabId;
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });
  document.querySelectorAll('.tab-content').forEach(c => {
    c.classList.toggle('active', c.id === tabId);
  });

  if (tabId === 'tab-global-catalog') loadGlobalCatalog();
  if (tabId === 'tab-media-gallery') renderGallery();
  if (tabId === 'tab-substitutes') renderSubstitutes();
}

// --- API Calls & Data Loaders ---

async function loadServerStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    appState.serverStatus = data;

    // Update LAN Badge
    const lanText = document.getElementById('lanUrlText');
    lanText.textContent = '📁 ' + data.hostname;
    document.getElementById('lanStatusBadge').title = 'Connected data folder: ' + data.hostname + ' (click to change)';

    // Update Metrics
    document.getElementById('statProjects').textContent = data.stats.total_projects;
    document.getElementById('statComponents').textContent = data.stats.total_components;
    document.getElementById('statPhotos').textContent = data.stats.total_media;
    document.getElementById('statMissingSap').textContent = data.stats.missing_sap;

    if (data.stats.missing_sap > 0) {
      document.getElementById('cardMissingSap').classList.add('stat-alert');
    } else {
      document.getElementById('cardMissingSap').classList.remove('stat-alert');
    }
  } catch (err) {
    document.getElementById('lanUrlText').textContent = 'Not connected';
    document.getElementById('lanStatusBadge').querySelector('.status-dot').className = 'status-dot';
  }
}

// Cross-tab synchronization via BroadcastChannel and localStorage events
function setupCrossTabSync() {
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const channel = new BroadcastChannel('udh_channel');
      appState.channel = channel;
      channel.onmessage = (event) => {
        if (!event.data) return;

        // Instant cross-tab real-time theme synchronization
        if (event.data.type === 'theme_changed' && event.data.theme) {
          applyTheme(event.data.theme);
        } else if (event.data.type === 'part_added' || event.data.type === 'project_updated') {
          showToast(`⚡ Project data updated for SAJ ${event.data.saj}! Syncing...`);
          loadServerStatus();
          if (appState.currentSaj && appState.currentSaj.toString().toUpperCase() === (event.data.saj || '').toString().toUpperCase()) {
            selectProject(appState.currentSaj);
          } else if (event.data.saj) {
            loadProjects(null, true);                  // another project changed: refresh the list, stay where the user is
          }
        }
      };
    } catch (e) {
      console.warn('BroadcastChannel error', e);
    }
  }

  // A part was edited on this page: refresh what is on screen and tell the other tabs
  document.addEventListener('udh:part-edited', (e) => {
    // the datasheet popup opens over the details: show the new link there too
    if (e.detail.datasheet && document.getElementById('componentDetailsModal').classList.contains('show')) showComponentDetails(e.detail.component_id);
    if (appState.currentSaj) selectProject(appState.currentSaj);
    if (appState.activeTab === 'tab-global-catalog') loadGlobalCatalog();
    loadServerStatus();
    if (appState.channel) appState.channel.postMessage({ type: 'project_updated', saj: appState.currentSaj });
  });

  window.addEventListener('storage', (e) => {
    if (e.key === 'udh_theme' && e.newValue) {
      applyTheme(e.newValue);
    }
    if (e.key === 'udh_last_update') {
      loadServerStatus();
      if (appState.currentSaj) {
        selectProject(appState.currentSaj);
      }
    }
  });
}

async function loadProjects(selectSaj = null, listOnly = false) {
  try {
    const res = await fetch('/api/projects');
    const data = await res.json();
    appState.projects = data.projects || [];

    renderProjectsList();
    if (listOnly) return;

    // Check URL param if no explicit saj passed
    const urlParams = new URLSearchParams(window.location.search);
    const paramSaj = urlParams.get('saj');
    const targetSaj = selectSaj || paramSaj;

    if (appState.projects.length > 0) {
      const target = targetSaj 
        ? appState.projects.find(p => p.saj.toString().toUpperCase() === targetSaj.toString().toUpperCase()) 
        : appState.projects[0];
      if (target) selectProject(target.saj);
      else selectProject(appState.projects[0].saj);
    }
  } catch (err) {
    console.error('Failed to load projects', err);
  }
}

function renderProjectsList() {
  const container = document.getElementById('projectsListContainer');
  container.innerHTML = '';

  appState.projects.forEach(p => {
    const el = document.createElement('div');
    el.className = `project-item ${p.saj === appState.currentSaj ? 'active' : ''}`;
    el.dataset.saj = p.saj;
    el.dataset.name = p.project_name || '';

    el.innerHTML = `
      <div class="project-item-header">
        <span class="project-item-saj">SAJ ${escapeHtml(p.saj)}</span>
        <span class="project-item-count">${p.total_parts || 0} parts</span>
      </div>
      <div class="project-item-name" title="${escapeHtml(p.project_name)}">${escapeHtml(p.project_name || 'Project ' + p.saj)}</div>
      <div class="project-item-meta">${escapeHtml(p.city)} ${p.client_customer ? '• ' + escapeHtml(p.client_customer) : ''}</div>
    `;

    el.addEventListener('click', () => selectProject(p.saj));
    container.appendChild(el);
  });
}

let projectRequest = 0;
async function selectProject(saj) {
  const refresh = appState.currentSaj === saj && !!appState.currentProjectDossier;   // same project again: keep the filters
  const request = ++projectRequest;
  appState.currentSaj = saj;

  // keep the address bar in step with the selected project (no extra history entries)
  try {
    const u = new URL(window.location.href);
    u.searchParams.set('saj', saj);
    window.history.replaceState(null, '', u.toString());
  } catch (e) { /* address bar update is cosmetic */ }

  document.querySelectorAll('.project-item').forEach(el => {
    el.classList.toggle('active', el.dataset.saj === saj);
  });

  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(saj)}`);
    const dossier = await res.json();
    if (request !== projectRequest) return;            // another project was chosen meanwhile
    if (!res.ok) throw new Error(dossier.message || 'HTTP ' + res.status);
    appState.currentProjectDossier = dossier;

    renderProjectBanner(dossier);
    setupUnitFilter(dossier, refresh);
    filterDossierTable(appState.dossierQuery);         // what is typed in the box stays applied
  } catch (err) {
    console.error('Failed to load dossier', err);
  }
}

function renderProjectBanner(dossier) {
  document.getElementById('bannerSaj').textContent = dossier.saj;
  document.getElementById('bannerProjectName').textContent = dossier.project_name || `Project ${dossier.saj}`;
  renderBannerSpecSummary(dossier);
  syncStickyHeaderHeight();
}

function renderBannerSpecSummary(dossier) {
  const summaryEl = document.getElementById('bannerSpecSummary');
  if (!summaryEl) return;

  const chips = [];

  // Building Type
  if (dossier.building_type && dossier.building_type.trim()) {
    chips.push(`<span class="spec-pill spec-pill-highlight">🏢 ${escapeHtml(dossier.building_type.trim())}</span>`);
  }

  // Region
  if (dossier.region && dossier.region.trim()) {
    chips.push(`<span class="spec-pill">📍 ${escapeHtml(dossier.region.trim())}</span>`);
  }

  // Units count & labels
  const unitsSet = new Set();
  (dossier.components || []).forEach(c => {
    if (c.unit_label) {
      const parts = c.unit_label.split(/[,~/]+/).map(s => s.trim()).filter(Boolean);
      parts.forEach(p => {
        if (p.toLowerCase() !== 'all') unitsSet.add(p);
      });
    }
  });

  if (dossier.units && Array.isArray(dossier.units) && dossier.units.length > 0) {
    chips.push(`<span class="spec-pill">🛗 ${dossier.units.length} Unit${dossier.units.length > 1 ? 's' : ''}</span>`);
  } else if (unitsSet.size > 0) {
    const unitList = unitsSet.size <= 4 ? ` (${escapeHtml(Array.from(unitsSet).sort().join(', '))})` : '';
    chips.push(`<span class="spec-pill">🛗 ${unitsSet.size} Unit${unitsSet.size > 1 ? 's' : ''}${unitList}</span>`);
  }

  // Controller / Key system
  let controllerInfo = dossier.controller_model || dossier.controller || null;
  if (!controllerInfo && Array.isArray(dossier.units)) {
    const unitWithCtrl = dossier.units.find(u => u.controller_model && u.controller_model !== 'Microprocessor Controller');
    if (unitWithCtrl) controllerInfo = unitWithCtrl.controller_model;
  }
  if (!controllerInfo && Array.isArray(dossier.components)) {
    const ctrlComp = dossier.components.find(c => 
      (c.category && c.category.toLowerCase().includes('controller')) ||
      (c.material_name && /controller|inverter|elepaq|nexway|mp-ex|motherboard|cpu/i.test(c.material_name))
    );
    if (ctrlComp) {
      controllerInfo = ctrlComp.material_name;
    }
  }
  if (controllerInfo) {
    chips.push(`<span class="spec-pill">⚡ Controller: ${escapeHtml(controllerInfo)}</span>`);
  }

  // Total recorded parts
  const partCount = (dossier.components || []).length;
  chips.push(`<span class="spec-pill">📦 ${partCount} Part${partCount === 1 ? '' : 's'} Logged</span>`);

  summaryEl.innerHTML = chips.join('');
}

// Unit Filter: "All Units" button + Dropdown of units. Clicking "All Units" makes the dropdown blank!
function setupUnitFilter(dossier, keep = false) {
  const before = { unit: appState.currentUnit, section: appState.currentSection };
  const allBtn = document.getElementById('btnAllUnits');
  const dropdown = document.getElementById('unitSelectDropdown');
  const secDropdown = document.getElementById('sectionSelectDropdown');
  dropdown.innerHTML = '<option value="">Select Unit / Car...</option>';

  const unitsSet = new Set();
  (dossier.components || []).forEach(c => {
    if (c.unit_label && c.unit_label !== 'All') {
      unitsSet.add(c.unit_label);
    }
  });

  Array.from(unitsSet).sort().forEach(u => {
    const opt = document.createElement('option');
    opt.value = u;
    opt.textContent = `Unit ${u}`;
    dropdown.appendChild(opt);
  });

  // Reset to All Units / All Sections
  allBtn.classList.add('active');
  dropdown.value = '';
  appState.currentUnit = 'All';
  if (secDropdown) {
    secDropdown.value = 'All';
    appState.currentSection = 'All';
    secDropdown.onchange = () => {
      appState.currentSection = secDropdown.value || 'All';
      filterDossierTable(appState.dossierQuery);
    };
  }
  if (keep) {
    if (before.unit !== 'All' && unitsSet.has(before.unit)) {
      appState.currentUnit = before.unit; dropdown.value = before.unit; allBtn.classList.remove('active');
    }
    if (secDropdown && before.section) { appState.currentSection = before.section; secDropdown.value = before.section; }
  }
  // Dropdown change: filter by chosen unit, unselect "All Units"
  dropdown.onchange = () => {
    const val = dropdown.value;
    if (val) {
      appState.currentUnit = val;
      allBtn.classList.remove('active');
    } else {
      appState.currentUnit = 'All';
      allBtn.classList.add('active');
    }
    filterDossierTable(appState.dossierQuery);
  };

  // Clicking "All Units" button: makes this filter blank and resets table to all units!
  allBtn.onclick = () => {
    appState.currentUnit = 'All';
    dropdown.value = ''; // makes dropdown blank!
    allBtn.classList.add('active');
    filterDossierTable(appState.dossierQuery);
  };
}

function matchesDossierStateFilters(p) {
  if (appState.currentUnit !== 'All' && p.unit_label !== appState.currentUnit && p.unit_label !== 'All' && p.unit_label) {
    return false;
  }
  if (appState.currentSection !== 'All' && (p.section || '') !== appState.currentSection) {
    return false;
  }
  return true;
}

function renderDossierTable(parts) {
  const tbody = document.getElementById('dossierTableBody');
  tbody.innerHTML = '';

  const filtered = parts.filter(matchesDossierStateFilters);

  appState.shownParts = filtered;                      // pasted photos can go to any of these
  document.getElementById('dossierPartCount').textContent = `Showing ${filtered.length} components`;

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="10" class="text-center text-muted" style="padding: 30px;">
      No matching parts for Unit ${escapeHtml(appState.currentUnit)} / ${escapeHtml(appState.currentSection)}. Click "➕ Add Part to this SAJ" above to create one.
    </td></tr>`;
    return;
  }

  renderLazyRows(tbody, filtered, (p) => {
    const tr = document.createElement('tr');

    // SAP badge (no icon, click-to-copyable)
    const dq = appState.dossierQuery || '';
    const sapHtml = p.sap_number
      ? makeCopyBadge('badge-sap', p.sap_number, 'SAP# copied!', 'Click to copy SAP#', null, dq)
      : `<span class="badge badge-missing" title="Click to assign SAP#" onclick="promptAssignSap(${p.component_id})">Missing SAP</span>`;

    // Part number badge (no icon, click-to-copyable)
    const partNoHtml = p.oem_part_number
      ? makeCopyBadge('badge-part', p.oem_part_number, 'Part# copied!', 'Click to copy Part#', null, dq)
      : `<span class="text-muted">-</span>`;

    // Multiple & Branching Substitute status (no icons, all click-to-copyable)
    let subHtml = `<span class="text-muted">-</span>`;
    if (p.all_substitutes && p.all_substitutes.length > 0) {
      subHtml = p.all_substitutes.map((s, idx) => {
        const subVal = s.sub_sap_number || s.sub_part_number || '';
        const titleTxt = `Option ${idx + 1}: ${s.sub_material_name || ''} (Part: ${s.sub_part_number || '-'} | SAP: ${s.sub_sap_number || '-'}) - Ref: ${s.sub_source || ''} | Click to copy`;
        return makeCopyBadge('badge-sub', subVal, 'Substitute copied!', titleTxt, subVal || ('Sub ' + (idx + 1)));
      }).join(' ');
    } else if (p.sub_material_name || p.sub_part_number || p.sub_sap_number) {
      const subVal = p.sub_sap_number || p.sub_part_number || '';
      const titleTxt = `Replaced by: ${p.sub_material_name || ''} | Part: ${p.sub_part_number || ''} | SAP: ${p.sub_sap_number || ''} | Click to copy`;
      subHtml = makeCopyBadge('badge-sub', subVal, 'Substitute copied!', titleTxt, subVal || 'Sub');
    }

    // Media thumbnails
    let mediaHtml = `<span class="text-muted">-</span>`;
    if (p.media && p.media.length > 0) {
      const first = p.media[0];
      mediaHtml = `
        <div style="display:flex;align-items:center;gap:6px;">
          <img src="/${escapeHtml(first.file_path)}" class="media-thumbnail-preview" alt="${escapeHtml(first.file_name)}" onclick="openLightbox(${udhJsArg('/' + first.file_path)}, ${udhJsArg(first.caption || first.file_name)})">
          <span style="font-size:11px;color:var(--text-muted);">${p.media.length > 1 ? '+' + (p.media.length - 1) : ''}</span>
        </div>
      `;
    }

    const metaChipsHtml = renderComponentMetaHtml(p);
    const itemLabel = p.item_no ? `Item ${p.item_no}` : (p.category || '-');

    tr.innerHTML = `
      <td><strong>${escapeHtml(p.unit_label || 'All')}</strong></td>
      <td><span class="badge badge-category">${escapeHtml(itemLabel)}</span></td>
      <td><strong>${hl(p.material_name, dq)}</strong>${metaChipsHtml}</td>
      <td>${partNoHtml}</td>
      <td>${sapHtml}</td>
      <td>${p.base_price ? parseFloat(p.base_price).toFixed(2) : '-'}</td>
      <td>${subHtml}</td>
      <td>${mediaHtml}</td>
      <td style="max-width:220px;font-size:12px;color:var(--text-muted);">${escapeHtml(p.specifications || p.project_notes || '')}</td>
      <td class="text-right">
        <button class="btn btn-secondary btn-sm" title="View details, usage across sites, and lineage" onclick="showComponentDetails(${p.component_id})">Details</button>
        <button class="btn btn-secondary btn-sm" title="Edit this part" onclick="openEditPart(${p.component_id}, ${p.project_component_id})">✏️</button>
        <button class="btn btn-secondary btn-sm" title="Delete from project" onclick="deleteProjectComponent(${p.project_component_id})">🗑️</button>
      </td>
    `;
    return tr;
  }, 10);
}

function filterDossierTable(searchTerm) {
  if (!appState.currentProjectDossier) return;
  const q = (searchTerm || '').trim();
  appState.dossierQuery = q;                       // used to highlight matches in the table
  const allParts = appState.currentProjectDossier.components || [];

  const matched = allParts.filter(p => {
    if (!matchesDossierStateFilters(p)) return false;
    if (!q) return true;
    const fields = [
      p.material_name, p.oem_part_number, p.sap_number, p.category, p.item_no, p.assembly_dwg,
      p.parent_assembly_dwg, p.model_type, p.datasheet_code, p.specifications, p.project_notes, p.sub_part_number
    ];
    (p.all_substitutes || []).forEach(s => { fields.push(s.sub_part_number, s.sub_sap_number); });
    return window.UDHSearch.test(q, fields, [p.oem_part_number, p.assembly_dwg, p.parent_assembly_dwg]);
  });

  renderDossierTable(matched);
}

// --- Tab 2: Global Parts Catalog (Price column hidden per user request) ---

function populateCatalogItemOptions(components) {
  const select = document.getElementById('catalogCategorySelect');
  if (!select) return;
  const prevVal = select.value || 'All';
  const itemSet = new Set();
  (components || []).forEach(c => {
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

let catalogRequest = 0;
async function loadGlobalCatalog(searchQuery = document.getElementById('globalSearchInput').value.trim()) {
  const request = ++catalogRequest;
  appState.catalogQuery = searchQuery || '';
  const catSelect = document.getElementById('catalogCategorySelect');
  const cat = catSelect ? catSelect.value : 'All';
  const missingSapOnly = document.getElementById('catalogMissingSapOnly').checked;

  let url = `/api/components?q=${encodeURIComponent(searchQuery)}`;
  if (cat && cat !== 'All') url += `&category=${encodeURIComponent(cat)}`;
  if (missingSapOnly) url += `&has_sap=false`;

  try {
    const res = await fetch(url);
    const data = await res.json();
    if (request !== catalogRequest) return;            // a newer search is already on its way
    appState.allComponents = data.components || [];
    if (catSelect && catSelect.options.length < 2 && searchQuery) {
      populateCatalogItemOptions((await (await fetch('/api/components')).json()).components);
    }
    if ((!cat || cat === 'All') && !searchQuery && !missingSapOnly) {
      populateCatalogItemOptions(appState.allComponents);
    }
    renderCatalogTable(appState.allComponents);
  } catch (err) {
    console.error('Failed to load catalog', err);
  }
}

function sortCatalog(list) {
  const mode = (document.getElementById('catalogSortSelect') || {}).value || 'default';
  if (mode === 'default') return list;
  const txt = (v) => (v === null || v === undefined ? '' : String(v));
  const byText = (f) => (a, b) => txt(a[f]).localeCompare(txt(b[f]), undefined, { numeric: true, sensitivity: 'base' });
  const arr = list.slice();
  const empty = (v) => txt(v).trim() === '';
  const emptyLast = (f) => (a, b) => (empty(a[f]) - empty(b[f])) || byText(f)(a, b);
  if (mode === 'name') arr.sort(byText('material_name'));
  else if (mode === 'part') arr.sort(emptyLast('oem_part_number'));
  else if (mode === 'sap') arr.sort(emptyLast('sap_number'));
  else if (mode === 'missing-sap') arr.sort((a, b) => (empty(b.sap_number) - empty(a.sap_number)) || byText('material_name')(a, b));
  else if (mode === 'alts') arr.sort((a, b) => ((b.all_substitutes || []).length - (a.all_substitutes || []).length) || byText('material_name')(a, b));
  else if (mode === 'photos') arr.sort((a, b) => ((b.media_count || 0) - (a.media_count || 0)) || byText('material_name')(a, b));
  return arr;
}

function renderCatalogTable(components) {
  const searchQuery = appState.catalogQuery || '';
  const tbody = document.getElementById('catalogTableBody');
  tbody.innerHTML = '';
  document.getElementById('catalogResultsCount').textContent = `${components.length} components found`;

  if (components.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center text-muted" style="padding: 30px;">
      No matching components found across the global library.
    </td></tr>`;
    return;
  }

  renderLazyRows(tbody, sortCatalog(components), (c) => {
    const tr = document.createElement('tr');

    const sapHtml = c.sap_number
      ? makeCopyBadge('badge-sap', c.sap_number, 'SAP# copied!', 'Click to copy SAP#', null, searchQuery)
      : `<span class="badge badge-missing" title="Click to assign SAP#" onclick="promptAssignSap(${c.component_id})">Missing SAP</span>`;

    const partNoHtml = c.oem_part_number
      ? makeCopyBadge('badge-part', c.oem_part_number, 'Part# copied!', 'Click to copy Part#', null, searchQuery)
      : `<span class="text-muted">-</span>`;

    const usedInHtml = c.saj
      ? `<span class="badge badge-category" style="cursor:pointer;" onclick="selectProject(${udhJsArg(c.saj)});switchTab('tab-project-dossier');">🏢 SAJ ${escapeHtml(c.saj)} (${escapeHtml(c.unit_label || 'All')})</span>`
      : `<span class="text-muted">Master Only</span>`;

    let subHtml = `<span class="text-muted">-</span>`;
    if (c.all_substitutes && c.all_substitutes.length > 0) {
      subHtml = c.all_substitutes.map((s, idx) => {
        const subVal = s.sub_sap_number || s.sub_part_number || '';
        const titleTxt = `Option ${idx + 1}: ${s.sub_material_name || ''} (Part: ${s.sub_part_number || '-'} | SAP: ${s.sub_sap_number || '-'}) - Ref: ${s.sub_source || ''} | Click to copy`;
        return makeCopyBadge('badge-sub', subVal, 'Substitute copied!', titleTxt, subVal || ('Sub ' + (idx + 1)));
      }).join(' ');
    } else if (c.sub_part_number || c.sub_sap_number) {
      const subVal = c.sub_sap_number || c.sub_part_number || '';
      subHtml = makeCopyBadge('badge-sub', subVal, 'Substitute copied!', 'Click to copy Substitute');
    }

    const metaChipsHtml = renderComponentMetaHtml(c);
    const catalogMediaCell = c.media_count > 0 ? `📷 ${c.media_count}` : '-';
    const itemLabel = c.item_no ? `Item ${c.item_no}` : (c.category || '-');

    tr.innerHTML = `
      <td><span class="badge badge-category">${escapeHtml(itemLabel)}</span></td>
      <td><strong>${hl(c.material_name, searchQuery)}</strong>${metaChipsHtml}</td>
      <td>${partNoHtml}</td>
      <td>${sapHtml}</td>
      <td>${subHtml}</td>
      <td>${usedInHtml}</td>
      <td>${catalogMediaCell}</td>
      <td>
        <button class="btn btn-secondary btn-sm" onclick="showComponentDetails(${c.component_id})">Details</button>
      </td>
    `;
    return tr;
  }, 8);
}

// --- Component Details Modal ---

// Optional: choose (or clear) the page a part's linked datasheet opens at
async function saveDatasheetPage(compId) {
  const input = document.getElementById('datasheetPageInput');
  try {
    const res = await fetch('/api/components/datasheet-page', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ component_id: compId, datasheet_page: input ? input.value.trim() : '' })
    });
    const data = await res.json();
    if (data.status !== 'ok') { alert('Could not save page: ' + data.message); return; }
    showToast(data.datasheet_page ? '📍 Datasheet will open at page ' + data.datasheet_page : '📍 Page link removed');
    if (appState.currentSaj) selectProject(appState.currentSaj);
    showComponentDetails(compId);
  } catch (err) {
    alert('Failed to save page: ' + err);
  }
}

async function showComponentDetails(compId) {
  try {
    const res = await fetch(`/api/components/${compId}`);
    const comp = await res.json();

    document.getElementById('detailsModalTitle').textContent = `⚙️ ${comp.material_name}`;

    const body = document.getElementById('detailsModalBody');

    let usagesHtml = '<div class="text-muted" style="font-size:12px;">Not assigned to any project yet.</div>';
    if (comp.usages && comp.usages.length > 0) {
      usagesHtml = `
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;">
          ${comp.usages.map(u => `
            <span class="badge badge-category" style="cursor:pointer;" onclick="closeModal('componentDetailsModal');selectProject(${udhJsArg(u.saj)});switchTab('tab-project-dossier');">
              🏢 SAJ ${escapeHtml(u.saj)} (${escapeHtml(u.unit_label || 'All')}) - ${escapeHtml(u.project_name || '')}
            </span>
          `).join('')}
        </div>
      `;
    }

    let subsHtml = '<div class="text-muted" style="font-size:12px;">No approved substitute recorded.</div>';
    if (comp.substitutes && comp.substitutes.length > 0) {
      subsHtml = `
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:6px;">
          ${comp.substitutes.map((s, idx) => `
            <div style="padding:10px;background:var(--success-bg);border:1px solid #bbf7d0;border-radius:6px;">
              <div style="font-weight:700;color:var(--success);font-size:12px;">Option ${idx + 1}: ${escapeHtml(s.material_name || '')}</div>
              <div style="margin-top:4px;display:flex;gap:6px;">
                ${makeCopyBadge('badge-part', s.oem_part_number || '', 'Part# copied!', 'Click to copy Substitute Part#', 'Part: ' + (s.oem_part_number || '-'))}
                ${makeCopyBadge('badge-sap', s.sap_number || '', 'SAP# copied!', 'Click to copy Substitute SAP#', 'SAP: ' + (s.sap_number || 'No SAP'))}
              </div>
              ${s.reference_source ? `<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">Reference: ${escapeHtml(s.reference_source)}</div>` : ''}
              ${s.notes ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">Notes: ${escapeHtml(s.notes)}</div>` : ''}
            </div>
          `).join('')}
        </div>
      `;
    }

    let mediaHtml = '<div class="text-muted" style="font-size:12px;">No photos uploaded yet.</div>';
    if (comp.media && comp.media.length > 0) {
      mediaHtml = `
        <div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:6px;">
          ${comp.media.map(m => `
            <div style="cursor:pointer;" onclick="openLightbox(${udhJsArg('/' + m.file_path)}, ${udhJsArg(m.caption || comp.material_name)})">
              <img src="/${escapeHtml(m.file_path)}" style="width:70px;height:70px;object-fit:cover;border-radius:6px;border:1px solid var(--border);">
              <div style="font-size:10px;color:var(--text-muted);max-width:70px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(m.category)}</div>
            </div>
          `).join('')}
        </div>
      `;
    }

    body.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:14px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;background:var(--bg-page);padding:12px;border-radius:8px;border:1px solid var(--border);">
          <div>
            <div style="font-size:15px;font-weight:800;">${escapeHtml(comp.material_name)}</div>
            <div style="margin-top:4px;display:flex;gap:6px;align-items:center;">
              <span class="badge badge-category">${escapeHtml(comp.category || 'Spare')}</span>
              ${makeCopyBadge('badge-part', comp.oem_part_number || '', 'Part# copied!', 'Click to copy Part#', comp.oem_part_number || 'No Part#')}
              ${comp.sap_number ? makeCopyBadge('badge-sap', comp.sap_number, 'SAP# copied!', 'Click to copy SAP#') : '<span class="badge badge-missing">Missing SAP</span>'}
            </div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:11px;color:var(--text-muted);font-weight:700;">BASE PRICE</div>
            <div style="font-size:16px;font-weight:800;color:var(--primary);">${comp.base_price ? parseFloat(comp.base_price).toFixed(2) + ' ' + escapeHtml(comp.currency || 'SAR') : 'TBC'}</div>
          </div>
        </div>

        ${(comp.datasheet_code && comp.datasheet_path) ? `
          <div>
            <h4 style="font-size:12px;font-weight:700;color:var(--text-muted);text-transform:uppercase;">📄 Linked Datasheet</h4>
            <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:6px;">
              <a class="datasheet-pill-link" href="${escapeHtml(udhDatasheetHref(comp.datasheet_path, comp.id))}" target="_blank" rel="noopener">📄 ${escapeHtml(comp.datasheet_code)}${parseInt(comp.datasheet_page, 10) > 0 ? ' · p.' + parseInt(comp.datasheet_page, 10) : ''}</a>
              <label style="font-size:12px;color:var(--text-muted);">Open at page (optional):</label>
              <input type="number" id="datasheetPageInput" min="1" step="1" value="${parseInt(comp.datasheet_page, 10) > 0 ? parseInt(comp.datasheet_page, 10) : ''}" placeholder="e.g. 12" style="width:90px;padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-page);color:var(--text-main);">
              <button class="btn btn-secondary btn-sm" onclick="saveDatasheetPage(${comp.id})">Save page</button>
              <button class="btn btn-secondary btn-sm" title="Link another PDF, or remove this one" onclick="openChangeDatasheet(${comp.id})">🔁 Change datasheet</button>
            </div>
            <div style="font-size:11px;color:var(--text-muted);margin-top:4px;">Leave empty and the viewer finds the part by itself.</div>
          </div>
        ` : `
          <div>
            <h4 style="font-size:12px;font-weight:700;color:var(--text-muted);text-transform:uppercase;">📄 Linked Datasheet</h4>
            <div style="margin-top:6px;font-size:13px;color:var(--text-muted);">None yet. <button class="btn btn-secondary btn-sm" onclick="openChangeDatasheet(${comp.id})">➕ Add datasheet</button></div>
          </div>
        `}

        ${(comp.project_pdfs || []).length ? `
          <div>
            <h4 style="font-size:12px;font-weight:700;color:var(--text-muted);text-transform:uppercase;">🔎 Find this part in the As-Built PDFs</h4>
            <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;">${udhProjectPdfLinks(comp)}</div>
          </div>
        ` : ''}

        <div>
          <h4 style="font-size:12px;font-weight:700;color:var(--text-muted);text-transform:uppercase;">🏢 Where Used (Projects & Units)</h4>
          ${usagesHtml}
        </div>

        <div>
          <h4 style="font-size:12px;font-weight:700;color:var(--text-muted);text-transform:uppercase;">🔄 Approved Substitutes & Interchangeability</h4>
          ${subsHtml}
        </div>

        <div>
          <h4 style="font-size:12px;font-weight:700;color:var(--text-muted);text-transform:uppercase;">📷 Attached Photos & Nameplates</h4>
          ${mediaHtml}
        </div>

        ${comp.specifications ? `
          <div>
            <h4 style="font-size:12px;font-weight:700;color:var(--text-muted);text-transform:uppercase;">📝 Engineering Remarks</h4>
            <div style="font-size:12px;background:var(--bg-page);padding:8px 12px;border-radius:6px;border:1px solid var(--border);">${escapeHtml(comp.specifications)}</div>
          </div>
        ` : ''}
      </div>
    `;

    document.getElementById('editDetailsBtn').onclick = () => { closeModal('componentDetailsModal'); openEditPart(comp.id); };
    openModal('componentDetailsModal');
  } catch (err) {
    alert('Failed to load component details: ' + err);
  }
}

// --- Tab 3: Media Gallery ---

async function renderGallery() {
  const container = document.getElementById('galleryGridContainer');
  container.innerHTML = '<div class="loading-spinner">Loading gallery...</div>';

  try {
    const res = await fetch('/api/media');
    const data = await res.json();
    if (!res.ok) throw new Error(data.message);
    const filterCat = document.getElementById('galleryCategoryFilter').value;
    const items = (data.media || []).filter(m => filterCat === 'All' || m.category === filterCat);
    container.innerHTML = '';

    const totalRendered = items.length;
    const cards = document.createDocumentFragment();
    items.forEach(m => {
      const card = document.createElement('div');
      card.className = 'gallery-card';
      card.innerHTML = `
        <div class="gallery-card-img-wrapper" onclick="openLightbox(${udhJsArg('/' + m.file_path)}, ${udhJsArg(m.caption || m.material_name)})">
          <img src="/${escapeHtml(m.file_path)}" alt="${escapeHtml(m.file_name)}" loading="lazy">
        </div>
        <div class="gallery-card-body">
          <div class="gallery-card-title">${escapeHtml(m.material_name)}</div>
          <div class="gallery-card-meta">
            <span>Part: ${escapeHtml(m.oem_part_number || '-')}</span> • <span>SAP: ${escapeHtml(m.sap_number || '-')}</span>
          </div>
          <div style="margin-top:6px;">
            <span class="badge badge-category">${escapeHtml(m.category)}</span>
          </div>
        </div>
      `;
      cards.appendChild(card);
    });
    container.appendChild(cards);

    if (totalRendered === 0) {
      container.innerHTML = '<div class="text-center text-muted" style="grid-column: 1/-1; padding: 40px;">No media found. You can upload photos to any component using Ctrl+V or the Add Component dialog.</div>';
    }
  } catch (err) {
    console.error('Gallery render failed', err);
    container.innerHTML = '<div class="text-center text-muted" style="grid-column: 1/-1; padding: 40px;">The gallery could not be loaded. Press Refresh to try again.</div>';
  }
}

// --- Tab 4: Substitutes Matrix (Branching & Multiple) ---

async function renderSubstitutes() {
  const container = document.getElementById('substitutesGridContainer');
  container.innerHTML = '<div class="loading-spinner">Loading substitute lineages...</div>';

  try {
    const res = await fetch('/api/components?limit=1000');
    const data = await res.json();
    const subs = (data.components || []).filter(c => (c.all_substitutes && c.all_substitutes.length > 0) || c.sub_part_number || c.sub_sap_number || c.sub_material_name);

    container.innerHTML = '';
    if (subs.length === 0) {
      container.innerHTML = '<div class="text-center text-muted" style="grid-column:1/-1;padding:40px;">No substitute items recorded yet.</div>';
      return;
    }

    subs.forEach(s => {
      const card = document.createElement('div');
      card.className = 'substitute-card';

      const subItems = s.all_substitutes && s.all_substitutes.length > 0 
        ? s.all_substitutes 
        : [{
            sub_material_name: s.sub_material_name,
            sub_part_number: s.sub_part_number,
            sub_sap_number: s.sub_sap_number,
            sub_source: s.sub_source,
            relation_type: 'Approved Equivalent'
          }];

      let subBranchesHtml = subItems.map((sub, idx) => `
        <div style="display:flex;align-items:center;gap:12px;margin-top:${idx > 0 ? '12px' : '0'};">
          <div class="sub-arrow">➔ ${subItems.length > 1 ? '<span style="font-size:11px;font-weight:bold;color:var(--text-muted);display:block;">Branch ' + (idx+1) + ':</span>' : ''}</div>
          <div class="sub-part-box" style="border-color:#bbf7d0;background-color:var(--success-bg);flex:1;">
            <div style="font-size:11px;color:var(--success);font-weight:700;">APPROVED REPLACEMENT</div>
            <div style="font-weight:700;margin-top:4px;">${escapeHtml(sub.sub_material_name || s.material_name)}</div>
            <div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;">
              ${makeCopyBadge('badge-part', sub.sub_part_number || '', 'Part# copied!', 'Click to copy Substitute Part#', sub.sub_part_number || '-')}
              ${makeCopyBadge('badge-sap', sub.sub_sap_number || '', 'SAP# copied!', 'Click to copy Substitute SAP#', sub.sub_sap_number || 'Pending SAP')}
            </div>
            ${sub.sub_source ? `<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">Ref: ${escapeHtml(sub.sub_source)}</div>` : ''}
          </div>
        </div>
      `).join('');

      card.innerHTML = `
        <div class="sub-flow" style="flex-direction:column;align-items:stretch;">
          <div class="sub-part-box">
            <div style="font-size:11px;color:var(--text-muted);font-weight:700;">ORIGINAL / BASE PART</div>
            <div style="font-weight:700;margin-top:4px;">${escapeHtml(s.material_name)}</div>
            <div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;">
              ${makeCopyBadge('badge-part', s.oem_part_number || '', 'Part# copied!', 'Click to copy Original Part#', s.oem_part_number || '-')}
              ${makeCopyBadge('badge-sap', s.sap_number || '', 'SAP# copied!', 'Click to copy Original SAP#', s.sap_number || 'No SAP')}
            </div>
            ${s.used_in_text ? `<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">Used in: ${escapeHtml(s.used_in_text)}</div>` : ''}
          </div>

          <div style="margin-top:10px;">
            ${subBranchesHtml}
          </div>
        </div>
      `;
      container.appendChild(card);
    });
  } catch (err) {
    console.error('Substitutes failed', err);
  }
}

// --- Form Submissions ---

async function handleNewProjectSubmit(e) {
  e.preventDefault();
  const saj = document.getElementById('newSajInput').value.trim();
  const name = document.getElementById('newProjectNameInput').value.trim();
  const client = document.getElementById('newCustomerInput').value.trim();
  const city = document.getElementById('newCityInput').value.trim();
  const remarks = document.getElementById('newProjRemarksInput').value.trim();

  const send = async (update) => (await fetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ saj, project_name: name, client_customer: client, city, remarks, update })
  })).json();

  try {
    let result = await send(false);
    if (result.status === 'exists') {
      if (!confirm(result.message + '\n\nUpdate it with what you typed? Fields you left blank stay as they are.\n\nPress Cancel to keep the existing project unchanged.')) return;
      result = await send(true);
    }
    if (result.status === 'ok') {
      closeModal('projectModal');
      document.getElementById('projectForm').reset();
      await loadProjects(result.saj);
      loadServerStatus();
    } else {
      alert(result.message || 'Error saving project');
    }
  } catch (err) {
    alert('Network error while saving project: ' + err);
  }
}

async function deleteProjectComponent(pcId) {
  if (!confirm('Are you sure you want to remove this component from the project?')) return;
  try {
    const res = await fetch(`/api/project-components/delete/${pcId}`, { method: 'POST' });
    const result = await res.json();
    if (result.status === 'ok') {
      if (appState.currentSaj) selectProject(appState.currentSaj);
      loadServerStatus();
    } else alert('Not removed: ' + (result.message || 'unknown error'));
  } catch (err) {
    alert('Failed to remove component: ' + err);
  }
}

async function promptAssignSap(compId) {
  const sap = prompt('Enter 7-digit SAP Material # for this component:');
  if (!sap || !sap.trim()) return;
  try {
    const send = async (allow_duplicate) => (await fetch('/api/project-components', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ saj: appState.currentSaj || 'GENERAL', component_id: compId, sap_number: sap.trim(), allow_duplicate })
    })).json();
    let data = await send(false);
    if (data.status === 'duplicate') {
      if (!confirm(data.message + '\n\nUse it here too?')) return;
      data = await send(true);
    }
    if (data.status !== 'ok') throw new Error(data.message || 'not saved');
    showToast('✅ SAP# saved');
    if (appState.currentSaj) selectProject(appState.currentSaj);
    if (appState.activeTab === 'tab-global-catalog') loadGlobalCatalog();
    loadServerStatus();
  } catch (err) { alert('The SAP# was not saved: ' + err.message); }
}

// --- Image Paste (Ctrl+V) Handler ---

function setupPasteListener() {
  window.addEventListener('paste', async (e) => {
    const items = (e.clipboardData || e.originalEvent.clipboardData).items;
    for (const item of items) {
      if (item.type.indexOf('image') !== -1) {
        const file = item.getAsFile();
        const reader = new FileReader();
        reader.onload = async (event) => {
          const dataUrl = event.target.result;
          handlePastedImage(dataUrl);
        };
        reader.readAsDataURL(file);
      }
    }
  });
}

function handlePastedImage(dataUrl) {
  if (!appState.currentProjectDossier || !appState.currentProjectDossier.components || appState.currentProjectDossier.components.length === 0) {
    alert('Please select an SAJ project with components first before pasting a photo.');
    return;
  }

  const parts = appState.shownParts || [];
  if (!parts.length) { alert('No part is shown right now. Clear the search first, then paste again.'); return; }
  let promptText = 'Select which component to attach this photo to:\n\n';
  parts.slice(0, 15).forEach((p, idx) => {
    promptText += `${idx + 1}. ${p.material_name} (${p.oem_part_number || p.sap_number || 'No Part#'})\n`;
  });
  if (parts.length > 15) promptText += `...and ${parts.length - 15} more. To reach another part, press Cancel, search for it, then paste again.\n`;
  promptText += '\nEnter component number (1-' + Math.min(parts.length, 15) + '):';

  const choice = prompt(promptText, parts.length === 1 ? '1' : '');
  if (!choice) return;
  const idx = parseInt(choice) - 1;
  if (idx >= 0 && idx < Math.min(parts.length, 15)) {
    const targetComp = parts[idx];
    const category = prompt('Tag for this photo (Nameplate / Damaged / Replacement / Original / Wiring):', 'Nameplate') || 'Nameplate';
    const caption = prompt('Caption / Note for this photo:', targetComp.material_name) || '';

    fetch('/api/media/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataUrl,
        file_name: `pasted_${Date.now()}.png`,
        category,
        entity_type: 'component',
        entity_id: targetComp.component_id,
        caption
      })
    }).then(res => res.json()).then(data => {
      if (data.status === 'ok') {
        alert('Photo attached successfully!');
        selectProject(appState.currentSaj);
        loadServerStatus();
      } else {
        alert('Upload failed: ' + data.message);
      }
    });
  }
}

// --- Utilities ---

function copyToClipboard(text, successMsg = 'Copied to clipboard!') {
  navigator.clipboard.writeText(text).then(() => {
    showToast(successMsg);
  }).catch(() => {
    const t = document.createElement('textarea');
    t.value = text;
    document.body.appendChild(t);
    t.select();
    document.execCommand('copy');
    document.body.removeChild(t);
    showToast(successMsg);
  });
}

function openModal(id) {
  document.getElementById(id).classList.add('show');
}

function closeModal(id) {
  document.getElementById(id).classList.remove('show');
}

function openLightbox(imgSrc, caption) {
  document.getElementById('lightboxImg').src = imgSrc;
  document.getElementById('lightboxCaption').textContent = caption || '';
  document.getElementById('lightboxModal').classList.add('show');
}

function showToast(msg) {
  let toast = document.getElementById('toastNotice');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toastNotice';
    toast.style.cssText = `
      position: fixed; bottom: 24px; right: 24px;
      background: #1e293b; color: #ffffff;
      padding: 12px 20px; border-radius: 8px;
      font-size: 13.5px; font-weight: 600;
      box-shadow: 0 10px 15px -3px rgba(0,0,0,0.3);
      z-index: 9999; transition: opacity 0.3s ease;
    `;
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.style.opacity = '1';
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    toast.style.opacity = '0';
  }, 2500);
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
