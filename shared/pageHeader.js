/**
 * PageHeaderRegistry - Unified Dynamic Page Header (UI-1.0.1)
 *
 * ONE top bar per page. Every page owns a header element marked with [data-ph]
 * (identity: icon / title / subtitle, optional status, optional .ph-actions or
 * .ph-primary groups). The three global controls that used to live in the
 * separate .topbar are MOVED (not cloned) into the active page's header:
 *
 *    #mobile-hamburger   (mobile sidebar toggle)
 *    #wf-stepper         (Batch Payments workflow, only for pages with stepper:true)
 *    .tb-right           (#theme-toggle-btn, #active-network-pill, #wchip)
 *
 * Because the very same DOM nodes are moved, their ids, inline handlers and the
 * listeners other modules attached to them keep working. Nothing is duplicated
 * and no business logic lives here: the registry never signs, approves, sends or
 * fetches anything.
 *
 * Pages that must keep their own chrome register mode:'park': the global
 * controls stay in the .topbar, exactly as before. Swap uses a mode FUNCTION: on mobile
 * Standard it mounts into its own header (hamburger, network, wallet and the settings gear
 * all in the top bar, like every other tab); on desktop and in Advanced it stays parked.
 *
 * Public API (window.PageHeaderRegistry):
 *    register(pageId, spec)   spec = { mode:'mount'|'park'|function, transient:Boolean, stepper:Boolean, onEnter(root), onLeave(root) }
 *    activate(pageId)         called by showPage(); idempotent
 *    current()                { page, root, mode }
 *    list()                   registered page ids
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.PageHeaderRegistry) return;

  var REG = Object.create(null);
  var state = { page: null, root: null, mode: 'park' };
  var els = null;       // cached references to the three movable slots
  var wired = false;

  function byId(id) { return document.getElementById(id); }

  function slots() {
    if (els) return els;
    var topbar = document.querySelector('.topbar');
    if (!topbar) return null;
    els = {
      topbar: topbar,
      hamburger: byId('mobile-hamburger'),
      stepper: byId('wf-stepper'),
      controls: topbar.querySelector('.tb-right'),
      more: null
    };
    return els;
  }

  function spec(id) { return REG[id] || { mode: 'mount' }; }

  function register(id, s) {
    if (!id) return;
    var o = s || {};
    REG[id] = {
      mode: typeof o.mode === 'function' ? o.mode : (o.mode === 'park' ? 'park' : 'mount'),
      transient: !!o.transient,       // header only borrows the bar styling while mounted (Swap)
      stepper: !!o.stepper,
      onEnter: typeof o.onEnter === 'function' ? o.onEnter : null,
      onLeave: typeof o.onLeave === 'function' ? o.onLeave : null
    };
  }

  function modeOf(sp) {
    try { return (typeof sp.mode === 'function' ? sp.mode() : sp.mode) === 'park' ? 'park' : 'mount'; } catch (_) { return 'park'; }
  }

  function rootOf(id) {
    var pg = byId('page-' + id);
    return pg ? pg.querySelector('[data-ph]') : null;
  }

  function moreButton() {
    var e = slots();
    if (!e) return null;
    if (e.more) return e.more;
    var b = document.createElement('button');
    b.type = 'button';
    b.id = 'ph-more';
    b.className = 'ph-more';
    b.setAttribute('aria-haspopup', 'true');
    b.setAttribute('aria-expanded', 'false');
    b.setAttribute('aria-label', 'More actions');
    b.title = 'More actions';
    b.innerHTML = '<i class="ti ti-dots"></i>';
    e.more = b;
    return b;
  }

  function closeMore() {
    if (state.root && state.root.classList) state.root.classList.remove('ph-more-open');
    var b = els && els.more;
    if (b) b.setAttribute('aria-expanded', 'false');
  }

  function syncTopbar() {
    var e = slots();
    if (!e) return;
    // the workflow stepper may stay parked here (hidden unless Batch is active): it does not count as content
    var left = e.topbar.querySelector(':scope > :not(#wf-stepper)');
    e.topbar.classList.toggle('ph-empty', !left);
  }

  // Put the controls back into the original .topbar (original DOM order).
  function park() {
    var e = slots();
    if (!e) return;
    closeMore();
    if (e.more && e.more.parentNode) e.more.parentNode.removeChild(e.more);
    if (e.hamburger && e.hamburger.parentNode !== e.topbar) e.topbar.insertBefore(e.hamburger, e.topbar.firstChild);
    if (e.stepper && e.stepper.parentNode !== e.topbar) e.topbar.insertBefore(e.stepper, e.controls || null);
    if (e.controls && e.controls.parentNode !== e.topbar) e.topbar.appendChild(e.controls);
    syncTopbar();
  }

  function mount(root, s) {
    var e = slots();
    if (!e) return;
    root.classList.add('ph-bar');
    if (e.hamburger && e.hamburger.parentNode !== root) root.insertBefore(e.hamburger, root.firstChild);
    if (e.stepper) {
      if (s.stepper) { if (e.stepper.parentNode !== root) root.appendChild(e.stepper); }
      else if (e.stepper.parentNode !== e.topbar) e.topbar.appendChild(e.stepper);
    }
    var hasActions = !!root.querySelector(':scope > .ph-actions');
    var more = moreButton();
    if (more) {
      if (hasActions) { if (more.parentNode !== root) root.appendChild(more); }
      else if (more.parentNode) more.parentNode.removeChild(more);
    }
    if (e.controls && e.controls.parentNode !== root) root.appendChild(e.controls);
    syncTopbar();
  }

  function activate(id, force) {
    if (!id) return;
    var s = spec(id);
    var e = slots();
    if (!e) return;
    var root = modeOf(s) === 'park' ? null : rootOf(id);
    var inPlace = !force && state.page === id && (root ? e.controls && e.controls.parentNode === root : e.controls && e.controls.parentNode === e.topbar);
    if (inPlace) return;
    var prev = spec(state.page);
    if (state.page && prev.onLeave) { try { prev.onLeave(state.root); } catch (_) {} }
    closeMore();
    if (state.root && prev.transient && state.root !== root) state.root.classList.remove('ph-bar', 'ph-more-open');
    if (root) { mount(root, s); } else { park(); }
    state.page = id;
    state.root = root;
    state.mode = root ? 'mount' : 'park';
    if (document.body) document.body.setAttribute('data-ph-page', id);
    if (s.onEnter) { try { s.onEnter(root); } catch (_) {} }
  }

  // Re-evaluate the current page when its mode may have changed (viewport crossing the
  // mobile breakpoint, or Swap switching Standard <-> Advanced). Cheap and idempotent.
  function refresh() {
    var id = state.page;
    if (!id) return;
    if (modeOf(spec(id)) === state.mode) return;          // already in the right place
    activate(id, true);
  }

  // One delegated listener pair for the overflow popover (registered once).
  function wire() {
    if (wired) return;
    wired = true;
    try {
      if (window.matchMedia) {
        var mq = window.matchMedia('(max-width:768px)');
        if (mq.addEventListener) mq.addEventListener('change', refresh); else if (mq.addListener) mq.addListener(refresh);
      }
      var sw = byId('page-swap');                         // one observer, class attribute only
      if (sw && window.MutationObserver) new window.MutationObserver(refresh).observe(sw, { attributes: true, attributeFilter: ['class'] });
    } catch (_) {}
    document.addEventListener('click', function (ev) {
      var t = ev.target;
      var btn = t && t.closest ? t.closest('#ph-more') : null;
      var root = state.root;
      if (!root) return;
      if (btn) {
        var open = !root.classList.contains('ph-more-open');
        root.classList.toggle('ph-more-open', open);
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        return;
      }
      if (root.classList.contains('ph-more-open') && !(t.closest && t.closest('.ph-actions'))) closeMore();
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && state.root && state.root.classList.contains('ph-more-open')) {
        closeMore();
        if (els && els.more && els.more.focus) els.more.focus();
      }
    });
  }

  function init() {
    wire();
    var e = slots();
    if (e && e.controls) {
      var pill = byId('active-network-pill');
      if (pill && !pill.getAttribute('aria-label')) pill.setAttribute('aria-label', 'Network selector');
      var tg = byId('theme-toggle-btn');
      if (tg && !tg.getAttribute('aria-label')) tg.setAttribute('aria-label', 'Toggle light/dark theme');
    }
    var act = document.querySelector('.page.active');
    if (act && act.id) activate(act.id.replace(/^page-/, ''));
  }

  // Pages that need non-default behaviour. Everything else mounts into its [data-ph] header.
  // Swap keeps its own chrome, except on mobile Standard where its header becomes the single top bar.
  register('swap', {
    transient: true,
    mode: function () {
      var pg = byId('page-swap');
      var mobile = !!(window.matchMedia && window.matchMedia('(max-width:768px)').matches);
      return (mobile && pg && pg.classList.contains('swp-standard')) ? 'mount' : 'park';
    }
  });
  register('batch', { stepper: true });        // workflow stepper lives in the Batch bar

  window.PageHeaderRegistry = {
    register: register,
    activate: activate,
    refresh: refresh,
    current: function () { return { page: state.page, root: state.root, mode: state.mode }; },
    list: function () { return Object.keys(REG); },
    _closeMore: closeMore
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
