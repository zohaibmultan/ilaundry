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

  function initToastrDefaults(overrides) {
    if (typeof window.toastr === 'undefined') return;
    var defaults = {
      closeButton: true,
      closeHtml: '<button type="button" class="toast-close-button" aria-label="Close">&times;</button>',
      progressBar: true,
      positionClass: 'toast-bottom-right',
      timeOut: 5000,
      extendedTimeOut: 1500,
      newestOnTop: true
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

  var AppUtils = {
    escapeHtml: escapeHtml,
    debounce: debounce,
    formatMoney: formatMoney,
    togglePasswordVisibility: togglePasswordVisibility,
    initToastrDefaults: initToastrDefaults,
    notify: notify,
    bindModalFormGuard: bindModalFormGuard,
    requestJson: requestJson,
    getJson: getJson,
    postJson: postJson
  };

  window.AppUtils = AppUtils;
  window.escapeHtml = escapeHtml;
  window.togglePasswordVisibility = togglePasswordVisibility;

  // Auto-apply Toastr defaults if Toastr is already present
  initToastrDefaults();
})(window, document);
