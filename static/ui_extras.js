/* UI extras shared by the pages: lazy row rendering, click-to-copy, small toast (plain browser JS). */
(function (g) {
  'use strict';

  /** Fills <tbody> with rows built from `items`, 100 at a time. More rows are added automatically
   *  when the user scrolls to the end of the list, so huge lists open instantly. */
  g.renderLazyRows = function (tbody, items, buildRow, colspan, batch) {
    const BATCH = batch || 100;
    if (tbody._lazyObs) { tbody._lazyObs.disconnect(); tbody._lazyObs = null; }
    tbody.innerHTML = '';
    let i = 0;
    const sentinel = document.createElement('tr');
    sentinel.className = 'lazy-sentinel';
    const addBatch = () => {
      const end = Math.min(i + BATCH, items.length);
      const frag = document.createDocumentFragment();
      for (; i < end; i++) frag.appendChild(buildRow(items[i]));
      if (sentinel.parentNode) sentinel.parentNode.removeChild(sentinel);
      tbody.appendChild(frag);
      if (i < items.length) {
        sentinel.innerHTML = '<td colspan="' + colspan + '" style="text-align:center;padding:10px;color:var(--text-muted);font-size:12px">Showing ' + i + ' of ' + items.length + ' · scroll for more</td>';
        tbody.appendChild(sentinel);
      } else if (tbody._lazyObs) { tbody._lazyObs.disconnect(); tbody._lazyObs = null; }
    };
    addBatch();
    if (i < items.length && 'IntersectionObserver' in g) {
      tbody._lazyObs = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting) && i < items.length) { addBatch(); }
      }, { rootMargin: '300px' });
      tbody._lazyObs.observe(sentinel);   // the sentinel is removed/re-added per batch; the observer keeps watching it
    }
  };

  /** A text as an argument inside an inline handler, safe for quotes, apostrophes and HTML:  onclick="f(${udhJsArg(x)})" */
  g.udhJsArg = (v) => JSON.stringify(v === null || v === undefined ? '' : String(v))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

  /** Link to a part's datasheet: PDFs open in the app's viewer with the part highlighted, other files as they are. */
  g.udhDatasheetHref = (path, partId) => (/\.pdf$/i.test(path) ? 'pdf_view.html#part=' + encodeURIComponent(partId) : '/' + path);
  /** "Find this part in the project's As-Built PDFs" links for the part detail popups. */
  g.udhProjectPdfLinks = (comp) => {
    const e = (s) => String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    return (comp.project_pdfs || []).map((d) => '<a class="datasheet-pill-link" href="pdf_view.html#doc=' + encodeURIComponent(d.id) + '&amp;part=' + encodeURIComponent(comp.id) + '" target="_blank" rel="noopener" title="'
      + (d.marked ? 'Opens at your highlight' : 'Open and highlight this part') + '">' + (d.marked ? '\ud83d\udd8d ' : '\ud83d\udcc4 ') + 'SAJ ' + e(d.saj) + ' \u00b7 ' + e(d.file_name) + '</a>').join(' ');
  };

  g.udhToast = function (msg) {
    if (typeof g.showToast === 'function') return g.showToast(msg);
    let t = document.getElementById('udhToast');
    if (!t) {
      t = document.createElement('div'); t.id = 'udhToast';
      t.style.cssText = 'position:fixed;bottom:24px;right:24px;background:#1e293b;color:#fff;padding:12px 20px;border-radius:8px;font-size:13.5px;font-weight:600;box-shadow:0 10px 15px -3px rgba(0,0,0,.3);z-index:9999;transition:opacity .3s';
      document.body.appendChild(t);
    }
    t.textContent = msg; t.style.opacity = '1'; clearTimeout(t._h); t._h = setTimeout(() => { t.style.opacity = '0'; }, 2200);
  };

  g.udhCopy = function (text, msg) {
    const done = () => g.udhToast(msg || 'Copied!');
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(() => fallback());
    else fallback();
    function fallback() {
      const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
      try { document.execCommand('copy'); } catch (e) { /* ignore */ }
      document.body.removeChild(t); done();
    }
  };

  // Any element with data-copy="..." copies that value when clicked.
  document.addEventListener('click', (e) => {
    const el = e.target.closest && e.target.closest('[data-copy]');
    if (!el) return;
    e.stopPropagation();
    g.udhCopy(el.getAttribute('data-copy'), el.getAttribute('data-copy-msg') || 'Copied!');
  }, true);
})(window);
