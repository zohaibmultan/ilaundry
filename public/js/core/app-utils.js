/**
 * Green Process WebPOS — Shared Frontend Core Utilities
 * Zero-build, reusable helpers loaded globally via views/templet/script.ejs.
 * Also exposes backwards-compatible window.escapeHtml and window.togglePasswordVisibility.
 */
(function (window, document) {
  'use strict';

  var HTML_ESCAPE_MAP = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  };

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, function (ch) {
      return HTML_ESCAPE_MAP[ch] || ch;
    });
  }

  function debounce(fn, delay) {
    var wait = typeof delay === 'number' ? delay : 350;
    var timer = null;
    return function debounced() {
      var ctx = this;
      var args = arguments;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        fn.apply(ctx, args);
      }, wait);
    };
  }

  function formatMoney(amount, symbol) {
    var sym = typeof symbol === 'string' && symbol.length ? symbol : '$';
    var num = parseFloat(amount);
    if (isNaN(num)) num = 0;
    return sym + num.toFixed(2);
  }

  function togglePasswordVisibility(fieldId, btn) {
    var input = document.getElementById(fieldId);
    if (!input) return;
    var icon = btn ? btn.querySelector('i') : null;
    if (input.type === 'password') {
      input.type = 'text';
      if (icon) {
        icon.classList.remove('fa-eye');
        icon.classList.add('fa-eye-slash');
      }
    } else {
      input.type = 'password';
      if (icon) {
        icon.classList.remove('fa-eye-slash');
        icon.classList.add('fa-eye');
      }
    }
  }

  var TOAST_CLOSE_SVG =
    '<button type="button" class="toast-close-button" aria-label="Close">' +
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>' +
      '</svg>' +
    '</button>';

  var TOAST_DEFAULT_TITLES = {
    success: 'Success',
    error: 'Error',
    warning: 'Warning',
    info: 'Notice'
  };

  function patchToastrMethods() {
    if (typeof window.toastr === 'undefined' || window.toastr.__lgEnhanced) return;
    window.toastr.__lgEnhanced = true;

    ['success', 'error', 'warning', 'info'].forEach(function (type) {
      var orig = window.toastr[type];
      if (typeof orig !== 'function') return;
      window.toastr[type] = function (message, title, optionsOverride) {
        var resolvedTitle = title;
        var resolvedOpts = optionsOverride;
        // Support legacy 2-arg calls: toastr.success(msg, { timeOut: ... })
        if (resolvedTitle && typeof resolvedTitle === 'object' && !resolvedOpts) {
          resolvedOpts = resolvedTitle;
          resolvedTitle = TOAST_DEFAULT_TITLES[type];
        } else if (resolvedTitle === undefined || resolvedTitle === null || resolvedTitle === '') {
          resolvedTitle = TOAST_DEFAULT_TITLES[type];
        }
        return orig.call(window.toastr, message, resolvedTitle, resolvedOpts);
      };
    });
  }

  function initToastrDefaults(overrides) {
    if (typeof window.toastr === 'undefined') return;
    var defaults = {
      closeButton: true,
      closeHtml: TOAST_CLOSE_SVG,
      progressBar: true,
      positionClass: 'toast-top-right',
      timeOut: 4500,
      extendedTimeOut: 1500,
      showDuration: 220,
      hideDuration: 280,
      newestOnTop: true,
      preventDuplicates: true,
      tapToDismiss: false
    };
    window.toastr.options = window.toastr.options || {};
    Object.keys(defaults).forEach(function (k) {
      window.toastr.options[k] = defaults[k];
    });
    if (overrides && typeof overrides === 'object') {
      Object.keys(overrides).forEach(function (k) {
        window.toastr.options[k] = overrides[k];
      });
    }
    patchToastrMethods();
  }

  function notify(type, message) {
    var text = message || '';
    if (typeof window.toastr !== 'undefined' && typeof window.toastr[type] === 'function') {
      window.toastr[type](text);
      return;
    }
    if (type === 'error' || type === 'warning') {
      window.alert(text);
    }
  }

  function bindModalFormGuard(formSelector, fallbackMessage) {
    var msg = fallbackMessage || 'Invalid destination: please re-open the dialog and try again.';
    var forms = typeof formSelector === 'string'
      ? document.querySelectorAll(formSelector)
      : (formSelector ? [formSelector] : []);

    Array.prototype.forEach.call(forms, function (form) {
      if (!form || form.dataset.appGuardBound === '1') return;
      form.dataset.appGuardBound = '1';
      form.addEventListener('submit', function (e) {
        var action = (form.getAttribute('action') || '').trim();
        if (!action || action === '#' || action.endsWith('/') || action.indexOf('undefined') !== -1) {
          e.preventDefault();
          notify('error', msg);
          return false;
        }
        return true;
      });
    });
  }

  function requestJson(url, options) {
    var opts = options ? Object.assign({}, options) : {};
    opts.headers = Object.assign({ 'Accept': 'application/json' }, opts.headers || {});
    if (opts.body && typeof opts.body === 'object' && !(opts.body instanceof window.FormData)) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    return window.fetch(url, opts).then(function (resp) {
      return resp.json().catch(function () {
        return { success: false, message: 'Unexpected server response (' + resp.status + ')' };
      }).then(function (data) {
        if (!resp.ok) {
          var err = new Error((data && data.message) || ('Request failed (' + resp.status + ')'));
          err.status = resp.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  function getJson(url) {
    return requestJson(url, { method: 'GET' });
  }

  function postJson(url, payload) {
    return requestJson(url, { method: 'POST', body: payload || {} });
  }

  function enforceStaticModalBackdrop() {
    if (window.__APP_MODAL_STATIC_ENFORCED__) return;
    window.__APP_MODAL_STATIC_ENFORCED__ = true;

    if (window.bootstrap && window.bootstrap.Modal && window.bootstrap.Modal.Default) {
      window.bootstrap.Modal.Default.backdrop = 'static';
    }
    if (
      window.jQuery &&
      window.jQuery.fn &&
      window.jQuery.fn.modal &&
      window.jQuery.fn.modal.Constructor &&
      window.jQuery.fn.modal.Constructor.Default
    ) {
      window.jQuery.fn.modal.Constructor.Default.backdrop = 'static';
    }

    function applyStaticAttr(root) {
      var scope = (root && root.querySelectorAll) ? root : document;
      var modals = scope.querySelectorAll('.modal');
      Array.prototype.forEach.call(modals, function (el) {
        if (el.getAttribute('data-allow-outside-close') === 'true') return;
        var cur = el.getAttribute('data-bs-backdrop');
        if (!cur || cur === 'true') {
          el.setAttribute('data-bs-backdrop', 'static');
        }
        if (el.getAttribute('data-backdrop') === 'true') {
          el.setAttribute('data-backdrop', 'static');
        }
      });
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { applyStaticAttr(document); });
    } else {
      applyStaticAttr(document);
    }

    document.addEventListener('show.bs.modal', function (e) {
      var modalEl = e.target;
      if (!modalEl || modalEl.getAttribute('data-allow-outside-close') === 'true') return;
      var cur = modalEl.getAttribute('data-bs-backdrop');
      if (!cur || cur === 'true') {
        modalEl.setAttribute('data-bs-backdrop', 'static');
      }
      if (window.bootstrap && window.bootstrap.Modal && typeof window.bootstrap.Modal.getInstance === 'function') {
        var inst = window.bootstrap.Modal.getInstance(modalEl);
        if (inst && inst._config && inst._config.backdrop !== false) {
          inst._config.backdrop = 'static';
        }
      }
    }, true);
  }

  var AppUtils = {
    escapeHtml: escapeHtml,
    debounce: debounce,
    formatMoney: formatMoney,
    togglePasswordVisibility: togglePasswordVisibility,
    initToastrDefaults: initToastrDefaults,
    notify: notify,
    bindModalFormGuard: bindModalFormGuard,
    enforceStaticModalBackdrop: enforceStaticModalBackdrop,
    requestJson: requestJson,
    getJson: getJson,
    postJson: postJson
  };

  window.AppUtils = AppUtils;
  window.escapeHtml = escapeHtml;
  window.togglePasswordVisibility = togglePasswordVisibility;

  // Auto-apply Toastr defaults and prevent closing modals on outside click
  initToastrDefaults();
  enforceStaticModalBackdrop();
})(window, document);
