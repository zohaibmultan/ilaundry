/**
 * Green Process WebPOS — Shared Auth & Public Page Shell
 * Zero-dependency (works with or without jQuery).
 * Handles:
 *  - Theme persistence (cookie + localStorage) for auth pages (#auth_theme_toggle)
 *    and legal pages (#legalThemeToggleBtn)
 *  - Password visibility toggle (window.togglePasswordVisibility)
 *  - Unified Toastr defaults (if window.toastr is loaded)
 *  - Language selector (.lang[data-value])
 */
(function (window, document) {
  'use strict';

  function setCookie(name, value, days) {
    var expires = '';
    if (days) {
      var date = new Date();
      date.setTime(date.getTime() + (days * 24 * 60 * 60 * 1000));
      expires = '; expires=' + date.toUTCString();
    }
    document.cookie = name + '=' + (value || '') + expires + '; path=/; SameSite=Lax';
  }

  function getCookie(name) {
    var nameEQ = name + '=';
    var ca = document.cookie.split(';');
    for (var i = 0; i < ca.length; i++) {
      var c = ca[i];
      while (c.charAt(0) === ' ') c = c.substring(1, c.length);
      if (c.indexOf(nameEQ) === 0) return c.substring(nameEQ.length, c.length);
    }
    return null;
  }

  function applyAuthTheme(theme) {
    var next = (theme === 'dark') ? 'dark' : 'light';
    var htmlEl = document.documentElement;
    var bodyEl = document.body;

    htmlEl.setAttribute('data-theme-version', next);
    if (bodyEl) bodyEl.setAttribute('data-theme-version', next);

    if (next === 'dark') {
      htmlEl.classList.add('dark-only');
      if (bodyEl) bodyEl.classList.add('dark-only');
    } else {
      htmlEl.classList.remove('dark-only');
      if (bodyEl) bodyEl.classList.remove('dark-only');
    }

    // Sync Auth toggle icons & label
    var lightIcons = document.querySelectorAll('.lighticon');
    var darkIcons = document.querySelectorAll('.darkicon');
    Array.prototype.forEach.call(lightIcons, function (el) {
      el.classList.toggle('d-none', next === 'dark');
    });
    Array.prototype.forEach.call(darkIcons, function (el) {
      el.classList.toggle('d-none', next !== 'dark');
    });

    var themeLabel = document.getElementById('theme_label');
    if (themeLabel) {
      themeLabel.textContent = (next === 'dark') ? 'Light Mode' : 'Dark Mode';
    }

    // Sync Legal page toggle icon
    var legalIcon = document.getElementById('legalThemeToggleIcon');
    if (legalIcon) {
      legalIcon.className = (next === 'dark') ? 'fas fa-sun' : 'fas fa-moon';
    }
  }

  function toggleTheme(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    var current = document.documentElement.getAttribute('data-theme-version') || 'light';
    var next = (current === 'dark') ? 'light' : 'dark';
    try {
      setCookie('theme_version', next, 365);
      window.localStorage.setItem('theme_version', next);
    } catch (err) { /* ignore storage errors */ }
    applyAuthTheme(next);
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

  function initToastr(positionClass) {
    if (typeof window.toastr === 'undefined') return;
    window.toastr.options = window.toastr.options || {};
    window.toastr.options.closeButton = true;
    window.toastr.options.closeHtml = '<button type="button" class="toast-close-button" aria-label="Close">&times;</button>';
    window.toastr.options.progressBar = true;
    window.toastr.options.positionClass = positionClass || 'toast-top-right';
    window.toastr.options.timeOut = 5000;
    window.toastr.options.extendedTimeOut = 1500;
    window.toastr.options.newestOnTop = true;
  }

  function init() {
    var posAttr = document.body ? document.body.getAttribute('data-toastr-position') : null;
    initToastr(posAttr || 'toast-top-right');

    var stored = null;
    try {
      stored = getCookie('theme_version') || window.localStorage.getItem('theme_version');
    } catch (e) { /* ignore */ }
    var initial = stored || document.documentElement.getAttribute('data-theme-version') || 'light';
    applyAuthTheme(initial);

    var authBtn = document.getElementById('auth_theme_toggle');
    if (authBtn && !authBtn.dataset.authShellBound) {
      authBtn.dataset.authShellBound = '1';
      authBtn.addEventListener('click', toggleTheme);
    }

    var legalBtn = document.getElementById('legalThemeToggleBtn');
    if (legalBtn && !legalBtn.dataset.authShellBound) {
      legalBtn.dataset.authShellBound = '1';
      legalBtn.addEventListener('click', toggleTheme);
    }

    // Language switcher support (e.g. Login page)
    document.addEventListener('click', function (e) {
      var target = e.target && e.target.closest ? e.target.closest('.lang[data-value]') : null;
      if (!target) return;
      var lang = target.getAttribute('data-value');
      if (!lang) return;
      window.fetch(window.location.origin + '/lang/' + encodeURIComponent(lang), {
        method: 'GET',
        headers: { 'Accept': 'application/json' }
      }).then(function () {
        window.location.reload();
      }).catch(function () {
        window.location.reload();
      });
    });
  }

  window.AuthShell = {
    setCookie: setCookie,
    getCookie: getCookie,
    applyAuthTheme: applyAuthTheme,
    toggleTheme: toggleTheme,
    togglePasswordVisibility: togglePasswordVisibility,
    initToastr: initToastr
  };

  // Backwards-compatible globals
  window.setCookie = setCookie;
  window.getCookie = getCookie;
  window.applyAuthTheme = applyAuthTheme;
  window.togglePasswordVisibility = togglePasswordVisibility;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window, document);
