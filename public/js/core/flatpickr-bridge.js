/* ==========================================================================
   iCleaners Global Flatpickr Bridge (flatpickr v4.6.13)
   Non-destructively upgrades every <input type="date"> across all pages while
   preserving exact YYYY-MM-DD values, native HTML5 required validation,
   .input-group layouts, programmatic .value / jQuery .val() assignments,
   dynamic min/max/readonly/disabled attributes, and Bootstrap 5 modal focus.
   ========================================================================== */
(function (window, document) {
  "use strict";

  if (window.FlatpickrBridge) return;

  var SKIP_ATTR = "data-flatpickr";
  var NATIVE_SKIP_ATTR = "data-native-date";
  var BRIDGED_CLASS = "fp-date-input";
  var PROTECTED_POS_DATE_RE = /^(edit_)?POS_(order|ready|pickup|delivery)_date$/;
  var instances = new Set();

  var PREV_ARROW_SVG =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="10 3.5 5.5 8 10 12.5"></polyline>' +
    "</svg>";

  var NEXT_ARROW_SVG =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="6 3.5 10.5 8 6 12.5"></polyline>' +
    "</svg>";

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function getTodayIso() {
    var now = new Date();
    return now.getFullYear() + "-" + pad2(now.getMonth() + 1) + "-" + pad2(now.getDate());
  }

  function normalizeIsoDate(raw) {
    if (raw == null) return "";
    var s = String(raw).trim();
    if (!s) return "";
    var m = s.match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : s;
  }

  function isTouchDevice() {
    try {
      return Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
    } catch (e) {
      return false;
    }
  }

  function isRtlMode() {
    return (
      Boolean(window.APP_IS_RTL) ||
      document.documentElement.getAttribute("dir") === "rtl" ||
      document.documentElement.getAttribute("direction") === "rtl" ||
      document.documentElement.classList.contains("rtl")
    );
  }

  function hasSiblingCalendarAddon(el) {
    if (!el || !el.parentElement || !el.parentElement.classList.contains("input-group")) {
      return false;
    }
    var addons = el.parentElement.querySelectorAll(".input-group-text");
    for (var i = 0; i < addons.length; i++) {
      if (addons[i].querySelector(".fa-calendar, .fa-calendar-alt, .fa-calendar-days, .bi-calendar, .bi-calendar3, .bi-calendar-event")) {
        return true;
      }
    }
    return false;
  }

  function isProtectedPosDate(el) {
    return Boolean(el && el.id && PROTECTED_POS_DATE_RE.test(el.id));
  }

  function isClearable(el) {
    if (!el) return false;
    if (el.getAttribute("data-allow-clear") === "true") return true;
    if (el.getAttribute("data-allow-clear") === "false") return false;
    if (el.required || el.disabled || el.hasAttribute("readonly")) return false;
    if (isProtectedPosDate(el)) return false;
    return true;
  }

  function isEligibleDateInput(el) {
    if (!el || el.tagName !== "INPUT") return false;
    if (!el.parentNode) return false;
    if (el.__fpBridge) return false;
    if (el.getAttribute(SKIP_ATTR) === "false" || el.getAttribute(NATIVE_SKIP_ATTR) === "true") return false;
    if (el.classList.contains("fp-skip")) return false;
    if (el.closest && el.closest(".flatpickr-calendar")) return false;

    var rawType = (el.getAttribute("type") || el.type || "").toLowerCase();
    if (rawType !== "date" && el.getAttribute(SKIP_ATTR) !== "true") return false;

    if (el.classList.contains("d-none") || el.hidden || el.style.display === "none") return false;
    return true;
  }

  function formatSelectedIso(fp) {
    if (!fp || !fp.selectedDates || fp.selectedDates.length === 0) return "";
    try {
      return fp.formatDate(fp.selectedDates[0], "Y-m-d");
    } catch (e) {
      return "";
    }
  }

  function syncFooterButtons(bridge) {
    if (!bridge || !bridge.fp) return;
    var fp = bridge.fp;
    var el = bridge.input;

    if (bridge.todayBtn) {
      var today = new Date();
      today.setHours(0, 0, 0, 0);
      var todayAllowed = true;
      try {
        if (typeof fp.isEnabled === "function") {
          todayAllowed = fp.isEnabled(today, true);
        }
      } catch (e) {}
      bridge.todayBtn.disabled = !todayAllowed || Boolean(el.disabled || el.hasAttribute("readonly"));
    }

    if (bridge.clearBtn) {
      var canClear = isClearable(el);
      bridge.clearBtn.style.display = canClear ? "" : "none";
      bridge.clearBtn.disabled = !canClear || !el.value;
    }
  }

  function syncConstraintsFromAttributes(bridge) {
    if (!bridge || !bridge.fp || !bridge.input) return;
    var el = bridge.input;
    var fp = bridge.fp;
    var minAttr = normalizeIsoDate(el.getAttribute("min"));
    var maxAttr = normalizeIsoDate(el.getAttribute("max"));
    var isLocked = Boolean(el.disabled || el.hasAttribute("readonly"));

    bridge.syncingFromFP = true;
    try {
      if (minAttr !== bridge.lastMin) {
        bridge.lastMin = minAttr;
        fp.set("minDate", minAttr || null);
      }
      if (maxAttr !== bridge.lastMax) {
        bridge.lastMax = maxAttr;
        fp.set("maxDate", maxAttr || null);
      }
      if (isLocked !== bridge.lastLocked) {
        bridge.lastLocked = isLocked;
        fp.set("clickOpens", !isLocked);
        fp.set("allowInput", !isLocked);
      }
      el.classList.toggle("fp-readonly", el.hasAttribute("readonly"));
      if (isLocked && fp.isOpen) {
        fp.close();
      }
      syncFooterButtons(bridge);
    } catch (e) {
      // Ignore transient errors while DOM is detaching
    } finally {
      bridge.syncingFromFP = false;
    }
  }

  function initBridge(input, overrides) {
    if (typeof window.flatpickr !== "function") return null;

    if (input && input.__fpBridge) {
      input.__fpBridge.syncFromNativeValue(input.value);
      syncConstraintsFromAttributes(input.__fpBridge);
      return input.__fpBridge;
    }

    if (!isEligibleDateInput(input)) return null;

    overrides = overrides || {};
    var wasReadonly = input.hasAttribute("readonly");
    var wasDisabled = Boolean(input.disabled);
    var isLocked = wasReadonly || wasDisabled;
    var initialVal = normalizeIsoDate(input.value);
    var minAttr = normalizeIsoDate(input.getAttribute("min"));
    var maxAttr = normalizeIsoDate(input.getAttribute("max"));
    var addedPlaceholder = false;

    if (!input.getAttribute("placeholder")) {
      var ph = input.getAttribute("data-placeholder") || "YYYY-MM-DD";
      input.setAttribute("placeholder", ph);
      addedPlaceholder = true;
    }

    // Prevent browser text-autofill dropdown from overlapping Flatpickr popup
    if (!input.getAttribute("autocomplete")) {
      input.setAttribute("autocomplete", "off");
    }

    // On coarse touch devices, suppress soft keyboard without adding readonly (preserves native required validation)
    if (isTouchDevice() && !wasReadonly && !input.getAttribute("inputmode")) {
      input.setAttribute("inputmode", "none");
    }

    input.classList.add(BRIDGED_CLASS);
    if (hasSiblingCalendarAddon(input)) {
      input.classList.add("fp-has-addon-icon");
    }
    if (wasReadonly) {
      input.classList.add("fp-readonly");
    }

    var bridge = {
      input: input,
      fp: null,
      todayBtn: null,
      clearBtn: null,
      observer: null,
      syncingFromFP: false,
      lastMin: minAttr,
      lastMax: maxAttr,
      lastLocked: isLocked,
      addedPlaceholder: addedPlaceholder,

      syncFromNativeValue: function (rawVal) {
        if (bridge.syncingFromFP || !bridge.fp) return;
        var norm = normalizeIsoDate(rawVal);
        var current = formatSelectedIso(bridge.fp);
        if (norm === current) {
          syncFooterButtons(bridge);
          return;
        }
        bridge.syncingFromFP = true;
        try {
          if (!norm) {
            bridge.fp.clear(false);
          } else if (/^\d{4}-\d{2}-\d{2}$/.test(norm)) {
            bridge.fp.setDate(norm, false, "Y-m-d");
          }
          syncFooterButtons(bridge);
        } catch (e) {
          // Ignore unparseable transitional input
        } finally {
          bridge.syncingFromFP = false;
        }
      },

      open: function () {
        if (bridge.fp && !bridge.input.disabled && !bridge.input.hasAttribute("readonly")) {
          bridge.fp.open();
        }
      },

      close: function () {
        if (bridge.fp) bridge.fp.close();
      },

      destroy: function () {
        instances.delete(bridge);
        if (bridge.observer) {
          try {
            bridge.observer.disconnect();
          } catch (e) {}
          bridge.observer = null;
        }
        if (bridge.fp) {
          try {
            bridge.fp.destroy();
          } catch (e) {}
          bridge.fp = null;
        }
        if (bridge.input) {
          bridge.input.classList.remove(BRIDGED_CLASS, "fp-has-addon-icon", "fp-readonly", "fp-open");
          if (bridge.addedPlaceholder) {
            bridge.input.removeAttribute("placeholder");
          }
          delete bridge.input.__fpBridge;
        }
      },
    };

    var fpConfig = Object.assign(
      {
        dateFormat: "Y-m-d",
        altInput: false,
        disableMobile: true,
        allowInput: !isLocked,
        clickOpens: !isLocked,
        allowInvalidPreload: true,
        monthSelectorType: "dropdown",
        animate: true,
        position: "auto",
        appendTo: document.body,
        prevArrow: PREV_ARROW_SVG,
        nextArrow: NEXT_ARROW_SVG,
        defaultDate: initialVal || undefined,
        minDate: minAttr || undefined,
        maxDate: maxAttr || undefined,
        onReady: function (selectedDates, dateStr, instance) {
          if (!instance || !instance.calendarContainer) return;
          bridge.fp = instance;
          var cal = instance.calendarContainer;
          cal.classList.add("fp-glass-calendar");
          if (isRtlMode()) cal.classList.add("fp-rtl");

          // Mark Flatpickr's internal month <select> so VirtualSelect never hijacks it
          var monthSel = cal.querySelector(".flatpickr-monthDropdown-months");
          if (monthSel) {
            monthSel.setAttribute("data-native-select", "true");
            monthSel.classList.add("vs-skip");
          }

          // Add sleek Today / Clear action footer
          if (!cal.querySelector(".fp-calendar-footer")) {
            var footer = document.createElement("div");
            footer.className = "fp-calendar-footer";

            var todayBtn = document.createElement("button");
            todayBtn.type = "button";
            todayBtn.className = "fp-footer-btn fp-btn-today";
            todayBtn.textContent =
              typeof window.__ === "function" ? window.__("Today", "Today") : "Today";
            todayBtn.addEventListener("mousedown", function (ev) {
              ev.preventDefault();
            });
            todayBtn.addEventListener("click", function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              if (todayBtn.disabled) return;
              instance.setDate(getTodayIso(), true, "Y-m-d");
              instance.close();
            });
            footer.appendChild(todayBtn);
            bridge.todayBtn = todayBtn;

            var clearBtn = document.createElement("button");
            clearBtn.type = "button";
            clearBtn.className = "fp-footer-btn fp-btn-clear";
            clearBtn.textContent =
              typeof window.__ === "function" ? window.__("Clear", "Clear") : "Clear";
            clearBtn.addEventListener("mousedown", function (ev) {
              ev.preventDefault();
            });
            clearBtn.addEventListener("click", function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              if (clearBtn.disabled) return;
              instance.clear(true);
              instance.close();
            });
            footer.appendChild(clearBtn);
            bridge.clearBtn = clearBtn;

            cal.appendChild(footer);
          }

          syncFooterButtons(bridge);
        },
        onOpen: function (selectedDates, dateStr, instance) {
          if (input.disabled || input.hasAttribute("readonly")) {
            instance.close();
            return;
          }
          syncConstraintsFromAttributes(bridge);
          bridge.syncFromNativeValue(input.value);
          syncFooterButtons(bridge);
          input.classList.add("fp-open");
        },
        onClose: function () {
          input.classList.remove("fp-open");
          // If user cleared manually by typing empty string, keep internal selectedDates synced
          if (!input.value && bridge.fp && bridge.fp.selectedDates.length > 0) {
            bridge.syncFromNativeValue("");
          }
        },
        onChange: function (selectedDates, dateStr) {
          if (dateStr && input.classList.contains("is-invalid")) {
            input.classList.remove("is-invalid");
          }
          syncFooterButtons(bridge);
        },
        onMonthChange: function (selectedDates, dateStr, instance) {
          if (!instance || !instance.calendarContainer) return;
          var monthSel = instance.calendarContainer.querySelector(".flatpickr-monthDropdown-months");
          if (monthSel) {
            monthSel.setAttribute("data-native-select", "true");
            monthSel.classList.add("vs-skip");
          }
        },
      },
      overrides
    );

    bridge.syncingFromFP = true;
    try {
      bridge.fp = window.flatpickr(input, fpConfig);
    } finally {
      bridge.syncingFromFP = false;
    }

    // Observe dynamic min, max, disabled, readonly attribute updates from page scripts
    if (typeof MutationObserver !== "undefined") {
      var attrObserver = new MutationObserver(function () {
        if (!bridge.syncingFromFP) {
          syncConstraintsFromAttributes(bridge);
        }
      });
      attrObserver.observe(input, {
        attributes: true,
        attributeFilter: ["min", "max", "disabled", "readonly"],
      });
      bridge.observer = attrObserver;
    }

    input.__fpBridge = bridge;
    instances.add(bridge);
    return bridge;
  }

  function upgradeAll(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var inputs = scope.querySelectorAll('input[type="date"], input[data-flatpickr="true"]');
    for (var i = 0; i < inputs.length; i++) {
      initBridge(inputs[i]);
    }
  }

  function closeAll() {
    instances.forEach(function (bridge) {
      try {
        if (bridge && bridge.fp && bridge.fp.isOpen) {
          bridge.fp.close();
        }
      } catch (e) {}
    });
  }

  // Hook HTMLInputElement.prototype.value so vanilla JS and jQuery .val() stay synced with Flatpickr
  function installNativeInputHook() {
    if (window.__FP_NATIVE_HOOKED__) return;
    window.__FP_NATIVE_HOOKED__ = true;

    try {
      var desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
      if (desc && desc.set && desc.get) {
        Object.defineProperty(HTMLInputElement.prototype, "value", {
          configurable: true,
          enumerable: desc.enumerable,
          get: function () {
            return desc.get.call(this);
          },
          set: function (v) {
            desc.set.call(this, v);
            if (this.__fpBridge && !this.__fpBridge.syncingFromFP) {
              this.__fpBridge.syncFromNativeValue(v);
            }
          },
        });
      }
    } catch (e) {
      // Fallback: onOpen still syncs from input.value
    }
  }

  function installDocumentListeners() {
    // Allow interacting with Flatpickr's year input & month dropdown inside Bootstrap 5 modals (FocusTrap guard)
    document.addEventListener(
      "focusin",
      function (e) {
        if (e.target && e.target.closest && e.target.closest(".flatpickr-calendar")) {
          e.stopPropagation();
        }
      },
      true
    );

    // Sync after form.reset()
    document.addEventListener("reset", function (e) {
      var form = e.target;
      if (!form || !form.querySelectorAll) return;
      setTimeout(function () {
        var dateInputs = form.querySelectorAll("input." + BRIDGED_CLASS);
        for (var i = 0; i < dateInputs.length; i++) {
          if (dateInputs[i].__fpBridge) {
            dateInputs[i].__fpBridge.syncFromNativeValue(dateInputs[i].value);
          }
        }
      }, 0);
    });

    // Clicking a leading/trailing calendar .input-group-text addon opens its sibling Flatpickr input
    document.addEventListener("click", function (e) {
      var addon = e.target && e.target.closest ? e.target.closest(".input-group-text") : null;
      if (!addon || !addon.parentElement || !addon.parentElement.classList.contains("input-group")) return;
      if (!addon.querySelector(".fa-calendar, .fa-calendar-alt, .fa-calendar-days, .bi-calendar, .bi-calendar3, .bi-calendar-event")) return;
      var dateInput = addon.parentElement.querySelector("input." + BRIDGED_CLASS);
      if (dateInput && dateInput.__fpBridge && !dateInput.disabled && !dateInput.hasAttribute("readonly")) {
        e.preventDefault();
        if (dateInput.__fpBridge.fp && dateInput.__fpBridge.fp.isOpen) {
          dateInput.__fpBridge.close();
        } else {
          dateInput.focus();
          dateInput.__fpBridge.open();
        }
      }
    });

    // Close open calendars when any Bootstrap modal hides; upgrade/sync on modal open
    document.addEventListener("hide.bs.modal", function () {
      closeAll();
    });

    document.addEventListener("shown.bs.modal", function (e) {
      var modal = e.target;
      if (!modal || !modal.querySelectorAll) return;
      upgradeAll(modal);
      var dateInputs = modal.querySelectorAll("input." + BRIDGED_CLASS);
      for (var i = 0; i < dateInputs.length; i++) {
        if (dateInputs[i].__fpBridge) {
          dateInputs[i].__fpBridge.syncFromNativeValue(dateInputs[i].value);
          syncConstraintsFromAttributes(dateInputs[i].__fpBridge);
        }
      }
    });

    // Auto-upgrade dynamically injected date inputs and clean up removed ones
    if (typeof MutationObserver !== "undefined" && document.body) {
      var bodyObserver = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var m = mutations[i];
          if (m.addedNodes && m.addedNodes.length) {
            for (var a = 0; a < m.addedNodes.length; a++) {
              var node = m.addedNodes[a];
              if (node.nodeType !== 1) continue;
              if (node.classList && node.classList.contains("flatpickr-calendar")) continue;
              if (node.tagName === "INPUT") {
                initBridge(node);
              } else if (node.querySelectorAll) {
                var nested = node.querySelectorAll('input[type="date"], input[data-flatpickr="true"]');
                for (var n = 0; n < nested.length; n++) {
                  initBridge(nested[n]);
                }
              }
            }
          }
          if (m.removedNodes && m.removedNodes.length) {
            for (var r = 0; r < m.removedNodes.length; r++) {
              var rem = m.removedNodes[r];
              if (rem.nodeType !== 1) continue;
              if (rem.tagName === "INPUT" && rem.__fpBridge) {
                rem.__fpBridge.destroy();
              } else if (rem.querySelectorAll) {
                var remInputs = rem.querySelectorAll("input." + BRIDGED_CLASS);
                for (var k = 0; k < remInputs.length; k++) {
                  if (remInputs[k].__fpBridge) remInputs[k].__fpBridge.destroy();
                }
              }
            }
          }
        }
      });
      bodyObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  installNativeInputHook();

  function boot() {
    upgradeAll(document);
    installDocumentListeners();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  window.FlatpickrBridge = {
    upgrade: initBridge,
    upgradeAll: upgradeAll,
    sync: function (el) {
      if (!el) return;
      var target = typeof el === "string" ? document.querySelector(el) : el;
      if (target && target.__fpBridge) {
        target.__fpBridge.syncFromNativeValue(target.value);
        syncConstraintsFromAttributes(target.__fpBridge);
      } else if (target) {
        initBridge(target);
      }
    },
    destroy: function (el) {
      var target = typeof el === "string" ? document.querySelector(el) : el;
      if (target && target.__fpBridge) target.__fpBridge.destroy();
    },
    closeAll: closeAll,
  };
})(window, document);
