/* Small UI conveniences shared by all three pages (plain browser JavaScript).
 *
 * Click outside a popup to close it:
 *  - runs the popup's own "X" button, so it does exactly what clicking X does
 *  - only when the mouse was pressed AND released on the dark backdrop, so
 *    selecting text inside a popup and letting go outside never closes it
 *  - popups where you have typed or changed something ignore outside clicks,
 *    so a slip of the mouse can't throw away a half-filled form
 */
(function () {
  'use strict';
  var BACKDROPS = '.modal-backdrop, .ov-modal-backdrop';
  var pressedOn = null;

  function isOpen(el) { return el && el.classList && el.classList.contains('show'); }
  function backdropOf(target) {
    return target && target.matches && target.matches(BACKDROPS) && isOpen(target) ? target : null;
  }

  document.addEventListener('mousedown', function (e) { pressedOn = backdropOf(e.target); }, true);

  document.addEventListener('click', function (e) {
    var bd = backdropOf(e.target);
    var started = pressedOn;
    pressedOn = null;
    if (!bd || bd !== started) return;
    if (bd.dataset.udhDirty === '1') return;            // unsaved edits: keep it open
    var closeBtn = bd.querySelector('.modal-close-btn, .ov-modal-close');
    if (closeBtn) closeBtn.click(); else bd.classList.remove('show');
  }, true);

  // remember when something inside a popup has been edited
  function markDirty(e) {
    var bd = e.target && e.target.closest ? e.target.closest(BACKDROPS) : null;
    if (bd) bd.dataset.udhDirty = '1';
  }
  document.addEventListener('input', markDirty, true);
  document.addEventListener('change', markDirty, true);

  // forget the "edited" flag whenever a popup is closed
  function watch(bd) {
    new MutationObserver(function () { if (!isOpen(bd)) delete bd.dataset.udhDirty; })
      .observe(bd, { attributes: true, attributeFilter: ['class'] });
  }
  function init() { document.querySelectorAll(BACKDROPS).forEach(watch); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
