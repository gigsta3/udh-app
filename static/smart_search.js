/* UDH Smart Search - one shared engine for every search box (plain browser JS, no server).
 *
 *  - Ignores punctuation/spacing:     "YA203B30416"  finds  "YA203B304-16"
 *  - Prefix tolerance (1-2 chars):    "YX123456G01"  finds  "BX123456G01" / "Y123456G01"  (rest must match exactly)
 *  - Several terms with |  (ALL must match):   YS* | DOR-545A
 *  - "Quoted" = exact match, never inside a longer code:   "YA328C586-10" does not find YA328C586-100
 *  - * and ? are wildcards
 *  - highlight(text, query) returns safe HTML with <mark class="udh-hit"> around what matched
 */
(function (g) {
  'use strict';

  const norm = (s) => (s === null || s === undefined ? '' : String(s)).replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  const escRe = (s) => s.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
  const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  // Drawing numbers sometimes start with a 2-letter family code that changes between revisions.
  const stem = (v) => { const t = v === null || v === undefined ? '' : String(v).trim().toLowerCase(); return t ? t.replace(/^(ya|ba|ca|km|ye|be|ka|bx|ke|yx)/, '') : ''; };

  // Split on "|" but not inside double quotes.
  function splitTerms(q) {
    if (!q || !String(q).trim()) return [];
    const out = []; let cur = ''; let inQ = false;
    for (const ch of String(q)) {
      if (ch === '"') inQ = !inQ;
      if (ch === '|' && !inQ) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out.map((t) => t.trim()).filter((t) => t.length > 0 && t.replace(/"/g, '').trim().length > 0);
  }

  function parseTerm(raw) {
    const t = raw.trim();
    if (t.startsWith('"')) {                                   // exact (an unclosed quote still counts while typing)
      const closed = t.length > 1 && t.endsWith('"');
      const text = (closed ? t.slice(1, -1) : t.slice(1)).trim();
      const pre = /^[A-Za-z0-9]/.test(text) ? '(?<![A-Za-z0-9])' : '';
      const post = /[A-Za-z0-9]$/.test(text) ? '(?![A-Za-z0-9])' : '';
      const src = pre + escRe(text) + post;
      return { kind: 'exact', text, src, rx: safeRx(src, 'i'), hl: [src] };
    }
    if (t.includes('*') || t.includes('?')) {                  // wildcard
      const e = t.replace(/[-\/\\^$+.()|[\]{}]/g, '\\$&');
      return { kind: 'wild', text: t, rx: safeRx(e.replace(/\*/g, '.*').replace(/\?/g, '.'), 'i'), hl: [e.replace(/\*/g, '.*?').replace(/\?/g, '.')] };
    }
    // fuzzy (default)
    const SEP = '[^a-zA-Z0-9]*';
    const alnum = t.replace(/[^a-zA-Z0-9]/g, '');
    const toPat = (s) => s.split('').map(escRe).join(SEP);
    const hl = [alnum.length >= 3 ? toPat(alnum) : escRe(t)];
    if (alnum.length >= 6) {
      hl.push(toPat(alnum.substring(1)));
      if (alnum.substring(2).length >= 5) hl.push(toPat(alnum.substring(2)));
    }
    return { kind: 'fuzzy', text: t, low: t.toLowerCase(), nq: norm(t), stem: stem(t), hl };
  }

  function safeRx(src, flags) { try { return new RegExp(src, flags); } catch (e) { return null; } }

  // Does one search term match one field value?
  function termHitsField(term, value) {
    if (value === null || value === undefined || value === '') return false;
    const v = String(value);
    if (term.kind === 'exact' || term.kind === 'wild') return term.rx ? term.rx.test(v) : false;
    if (v.toLowerCase().includes(term.low)) return true;
    const nq = term.nq; const nt = norm(v);
    if (!nq || !nt) return false;
    if (nt.includes(nq)) return true;
    if (nq.length >= 6 && nt.length >= 6) {
      if (nt.length === nq.length && nt.substring(1) === nq.substring(1)) return true;      // 1-char prefix differs
      const core2 = nq.substring(2);
      if (core2.length >= 5) {
        if (nt.length === nq.length && nt.substring(2) === core2) return true;             // 2-char prefix differs
        if (Math.abs(nt.length - nq.length) === 1 && nt.endsWith(core2) && nq.endsWith(core2)) return true;  // prefix is 1 char shorter/longer
      }
    }
    return false;
  }

  const cache = new Map();
  function compile(query) {
    const key = query === null || query === undefined ? '' : String(query);
    if (cache.has(key)) return cache.get(key);
    const terms = splitTerms(key).map(parseTerm);
    // Combined highlight regex (longest alternatives first so the widest match wins)
    const pats = [];
    terms.forEach((t) => pats.push(...t.hl));
    const uniq = Array.from(new Set(pats)).sort((a, b) => b.length - a.length);
    const hlRx = uniq.length ? safeRx('(' + uniq.join('|') + ')', 'gi') : null;
    const c = { empty: terms.length === 0, terms, hlRx };
    if (cache.size > 200) cache.clear();
    cache.set(key, c);
    return c;
  }

  /** test(query, fields, stemFields?) -> true when EVERY |-term matches at least one field.
   *  stemFields: extra values (part/drawing numbers) that also match when the 2-letter family prefix is ignored. */
  function test(query, fields, stemFields) {
    const c = compile(query);
    if (c.empty) return true;
    return c.terms.every((term) => {
      for (let i = 0; i < fields.length; i++) if (termHitsField(term, fields[i])) return true;
      if (term.kind === 'fuzzy' && term.stem.length >= 3 && stemFields) {
        for (let i = 0; i < stemFields.length; i++) {
          const f = stemFields[i];
          if (f !== null && f !== undefined && String(f).toLowerCase().includes(term.stem)) return true;
        }
      }
      return false;
    });
  }

  /** Safe HTML for `text` with the matches wrapped in <mark class="udh-hit">. */
  function highlight(text, query) {
    if (text === null || text === undefined || text === '') return '';
    const s = String(text);
    const c = compile(query);
    if (c.empty || !c.hlRx) return escHtml(s);
    const rx = new RegExp(c.hlRx.source, 'gi');
    let out = ''; let last = 0; let m;
    while ((m = rx.exec(s)) !== null) {
      if (m[0] === '') { rx.lastIndex++; continue; }                       // never loop on empty matches
      out += escHtml(s.slice(last, m.index)) + '<mark class="udh-hit">' + escHtml(m[0]) + '</mark>';
      last = m.index + m[0].length;
    }
    return out + escHtml(s.slice(last));
  }

  /** Same code ignoring punctuation/case: "YA304C930-01" == "ya304c93001". */
  function sameCode(a, b) { const x = norm(a); return x !== '' && x === norm(b); }
  /** Same body, family prefix differs by 1-2 chars: "YX123456G01" ~ "BX123456G01". Not true for identical codes. */
  function similarCode(a, b) {
    const x = norm(a), y = norm(b);
    if (!x || !y || x === y || x.length < 6 || y.length < 6) return false;
    if (x.length === y.length && x.substring(1) === y.substring(1)) return true;
    const c2 = x.substring(2);
    if (c2.length >= 5) {
      if (x.length === y.length && y.substring(2) === c2) return true;
      if (Math.abs(x.length - y.length) === 1 && y.endsWith(c2) && x.endsWith(c2)) return true;
    }
    return false;
  }

  g.UDHSearch = { test, highlight, compile, norm, stem, splitTerms, sameCode, similarCode };
})(typeof window !== 'undefined' ? window : globalThis);
