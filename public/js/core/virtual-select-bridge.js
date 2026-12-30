/* ==========================================================================
   iCleaners Global Virtual Select Bridge (sa-si-dev/virtual-select v1.1.0)
   Non-destructively upgrades every visible <select> across all pages while
   keeping the native <select> in sync for forms, AJAX loaders, jQuery .val(),
   inline onchange handlers, validation, and legacy select2/selectpicker calls.
   ========================================================================== */
(function (window, document) {
  "use strict";

  if (window.VirtualSelectBridge) return;

  var EMPTY_SENTINEL = "__VS_EMPTY__";
  var SKIP_ATTR = "data-native-select";
  var BRIDGED_CLASS = "vs-native-select";
  var HOST_CLASS = "vs-bridge-host";
  var SEARCH_THRESHOLD = 6;

  function escapeHtml(str) {
    if (window.AppUtils && typeof window.AppUtils.escapeHtml === "function") {
      return window.AppUtils.escapeHtml(str);
    }
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function encodeVal(v) {
    return v === "" ? EMPTY_SENTINEL : String(v);
  }

  function decodeVal(v) {
    return v === EMPTY_SENTINEL ? "" : String(v == null ? "" : v);
  }

  function isEligibleSelect(el) {
    if (!el || el.tagName !== "SELECT") return false;
    if (!el.parentNode) return false;
    if (el.getAttribute(SKIP_ATTR) === "true" || el.classList.contains("vs-skip")) return false;
    if (el.classList.contains("flatpickr-monthDropdown-months") || (el.closest && el.closest(".flatpickr-calendar"))) return false;
    if (el.hasAttribute("size") && Number(el.getAttribute("size")) > 1) return false;
    if (el.classList.contains("d-none") || el.hidden || el.style.display === "none") return false;
    return true;
  }

  function renderColorOptionLabel(data) {
    var safeLabel = escapeHtml(data && data.label != null ? data.label : "");
    var cd = data && data.customData;
    if (!cd) return safeLabel;
    if (cd.none) {
      return (
        '<span class="d-inline-flex align-items-center gap-2">' +
        '<i class="fas fa-ban text-muted" style="font-size:11px;"></i>' +
        "<span>" + safeLabel + "</span>" +
        "</span>"
      );
    }
    if (!cd.hex) return safeLabel;
    var bgRule = cd.gradient ? "background:" + cd.hex + ";" : "background-color:" + cd.hex + ";";
    var borderCls = cd.border ? " vs-swatch-bordered" : "";
    return (
      '<span class="d-inline-flex align-items-center gap-2">' +
      '<span class="vs-color-swatch' + borderCls + '" style="' + bgRule + '"></span>' +
      "<span>" + safeLabel + "</span>" +
      "</span>"
    );
  }

  function extractSelectData(select, overrides) {
    overrides = overrides || {};
    var options = [];
    var disabledOptions = [];
    var hasSwatches = false;
    var totalCount = 0;
    var placeholderFromEmptyDisabled = "";

    function readOption(opt) {
      var rawVal = opt.value;
      var label = (opt.textContent || "").replace(/\s+/g, " ").trim();
      var hex = opt.getAttribute("data-hex") || "";
      var isNone = opt.getAttribute("data-none") === "true" || opt.getAttribute("data-none") === "1";
      if (hex || isNone) hasSwatches = true;

      // Disabled empty option acts as native placeholder
      if (rawVal === "" && opt.disabled) {
        if (!placeholderFromEmptyDisabled && label) {
          placeholderFromEmptyDisabled = label;
        }
        return null;
      }

      var vsVal = encodeVal(rawVal);
      if (opt.disabled) {
        disabledOptions.push(vsVal);
      }
      totalCount++;

      var item = {
        value: vsVal,
        label: label || rawVal,
      };
      if (hex || isNone) {
        item.customData = {
          hex: hex,
          gradient: opt.getAttribute("data-gradient") === "true" || opt.getAttribute("data-gradient") === "1",
          border: opt.getAttribute("data-border") === "true" || opt.getAttribute("data-border") === "1",
          none: isNone,
        };
      }
      return item;
    }

    var children = Array.from(select.children);
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (child.tagName === "OPTGROUP") {
        var groupOpts = [];
        var groupChildren = Array.from(child.children);
        for (var j = 0; j < groupChildren.length; j++) {
          if (groupChildren[j].tagName === "OPTION") {
            var gItem = readOption(groupChildren[j]);
            if (gItem) groupOpts.push(gItem);
          }
        }
        options.push({
          label: child.getAttribute("label") || "",
          options: groupOpts,
        });
      } else if (child.tagName === "OPTION") {
        var oItem = readOption(child);
        if (oItem) options.push(oItem);
      }
    }

    var placeholder =
      overrides.placeholder ||
      select.getAttribute("data-placeholder") ||
      select.getAttribute("placeholder") ||
      placeholderFromEmptyDisabled ||
      "Select...";

    var selectedValue;
    if (select.multiple) {
      selectedValue = [];
      for (var k = 0; k < select.options.length; k++) {
        var mo = select.options[k];
        if (mo.selected && !(mo.value === "" && mo.disabled)) {
          selectedValue.push(encodeVal(mo.value));
        }
      }
    } else {
      var idx = select.selectedIndex;
      var selOpt = idx >= 0 ? select.options[idx] : null;
      if (selOpt && !(selOpt.value === "" && selOpt.disabled)) {
        selectedValue = encodeVal(selOpt.value);
      } else {
        selectedValue = "";
      }
    }

    return {
      options: options,
      disabledOptions: disabledOptions,
      selectedValue: selectedValue,
      placeholder: placeholder,
      hasSwatches: hasSwatches,
      totalCount: totalCount,
    };
  }

  function applySelectedSwatch(bridge) {
    if (!bridge || !bridge.hasSwatches || !bridge.host) return;
    var valEl = bridge.host.querySelector(".vscomp-value");
    if (!valEl) return;
    var sel = bridge.select;
    var opt = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
    if (!opt || (opt.value === "" && opt.disabled)) return;
    var hex = opt.getAttribute("data-hex") || "";
    var isNone = opt.getAttribute("data-none") === "true" || opt.getAttribute("data-none") === "1";
    var label = (opt.textContent || "").replace(/\s+/g, " ").trim();
    if (!hex && !isNone) return;
    valEl.innerHTML = renderColorOptionLabel({
      label: label,
      customData: {
        hex: hex,
        gradient: opt.getAttribute("data-gradient") === "true" || opt.getAttribute("data-gradient") === "1",
        border: opt.getAttribute("data-border") === "true" || opt.getAttribute("data-border") === "1",
        none: isNone,
      },
    });
  }

  function syncValidationClasses(bridge) {
    if (!bridge || !bridge.host) return;
    var sel = bridge.select;
    var wrapper = bridge.host.querySelector(".vscomp-wrapper");
    var isInvalid = sel.classList.contains("is-invalid") || sel.classList.contains("invalid-select");
    var isValid = sel.classList.contains("is-valid");
    bridge.host.classList.toggle("vs-invalid", isInvalid);
    bridge.host.classList.toggle("vs-valid", isValid);
    if (wrapper) {
      wrapper.classList.toggle("has-error", isInvalid);
    }
  }

  function syncInlineSizing(select, host, isDataTableLength) {
    if (isDataTableLength) return;
    if (select.style.minWidth) host.style.minWidth = select.style.minWidth;
    if (select.style.maxWidth) host.style.maxWidth = select.style.maxWidth;
    if (select.style.width && select.style.width !== "0px") {
      host.style.width = select.style.width;
    }
  }

  function computeSearchEnabled(select, totalCount, isDataTableLength, overrides) {
    if (isDataTableLength) return false;
    if (overrides && typeof overrides.search === "boolean") return overrides.search;
    var dataSearch = select.getAttribute("data-search");
    var liveSearch = select.getAttribute("data-live-search");
    if (dataSearch === "false" || liveSearch === "false") return false;
    if (dataSearch === "true" || liveSearch === "true") return true;
    if (select.multiple) return true;
    if (totalCount >= SEARCH_THRESHOLD) return true;
    return false;
  }

  function initBridge(select, overrides) {
    if (typeof window.VirtualSelect === "undefined") return null;
    if (!isEligibleSelect(select)) return null;

    if (select.__vsBridge) {
      if (overrides && Object.keys(overrides).length > 0) {
        select.__vsBridge.updateOverrides(overrides);
      } else {
        select.__vsBridge.syncFromNative();
      }
      return select.__vsBridge;
    }

    overrides = overrides || {};
    var isDataTableLength = Boolean(select.closest && select.closest(".dataTables_length"));
    var isSmall =
      !isDataTableLength &&
      (select.classList.contains("form-select-sm") ||
        select.classList.contains("form-control-sm") ||
        select.classList.contains("pos-input-sm") ||
        Boolean(select.closest && select.closest(".input-group-sm")));
    var isLarge =
      !isDataTableLength &&
      (select.classList.contains("form-select-lg") ||
        select.classList.contains("form-control-lg") ||
        Boolean(select.closest && select.closest(".input-group-lg")));
    var isInputGroup = Boolean(select.parentElement && select.parentElement.classList.contains("input-group"));
    var isMultiple = Boolean(select.multiple);
    var isRtl =
      Boolean(window.APP_IS_RTL) ||
      document.documentElement.getAttribute("dir") === "rtl" ||
      document.documentElement.classList.contains("rtl");

    var data = extractSelectData(select, overrides);
    var searchEnabled = computeSearchEnabled(select, data.totalCount, isDataTableLength, overrides);
    var allowClear =
      Boolean(overrides.allowClear) ||
      select.getAttribute("data-allow-clear") === "true" ||
      isMultiple;

    var host = document.createElement("div");
    host.className = HOST_CLASS;
    if (isDataTableLength) host.classList.add("vs-compact-dt");
    if (isSmall) host.classList.add("vs-sm");
    if (isLarge) host.classList.add("vs-lg");
    if (isInputGroup) host.classList.add("vs-in-input-group");
    if (isMultiple) host.classList.add("vs-multiple");
    if (select.id) host.setAttribute("data-vs-for", select.id);

    syncInlineSizing(select, host, isDataTableLength);

    // Visually hide native <select> while keeping it alive for forms & scripts
    select.classList.add(BRIDGED_CLASS);
    select.setAttribute("tabindex", "-1");
    select.setAttribute("aria-hidden", "true");
    // If <select> is nested inside a <label> (e.g. DataTables length menu), place host right after <label>
    // so clicking the VirtualSelect toggle does not trigger <label> activation on the hidden <select>
    if (select.parentNode && select.parentNode.tagName === "LABEL" && select.parentNode.parentNode) {
      select.parentNode.parentNode.insertBefore(host, select.parentNode.nextSibling);
    } else {
      select.parentNode.insertBefore(host, select.nextSibling);
    }

    var additionalClasses = ["vs-glass-wrapper"];
    if (isDataTableLength) additionalClasses.push("vs-compact-dt-wrapper");
    if (isSmall) additionalClasses.push("vs-sm-wrapper");
    if (isLarge) additionalClasses.push("vs-lg-wrapper");

    var additionalDropboxClasses = ["vs-glass-dropbox"];
    if (isDataTableLength) additionalDropboxClasses.push("vs-dropbox-compact-dt");

    var vsConfig = {
      ele: host,
      options: data.options,
      disabledOptions: data.disabledOptions,
      selectedValue: data.selectedValue,
      placeholder: data.placeholder,
      multiple: isMultiple,
      search: searchEnabled,
      searchPlaceholderText: "Search...",
      noOptionsText: "No options available",
      noSearchResultsText: "No matching results",
      hideClearButton: !allowClear,
      showValueAsTags: isMultiple,
      disableSelectAll: !isMultiple,
      disabled: Boolean(select.disabled),
      required: false,
      disableValidation: true,
      silentInitialValueSet: true,
      name: "",
      maxWidth: isDataTableLength ? "82px" : "100%",
      dropboxWidth: isDataTableLength ? "92px" : undefined,
      dropboxWrapper: "body",
      position: isDataTableLength ? "top left" : "auto",
      zIndex: 1090,
      textDirection: isRtl ? "rtl" : "ltr",
      showDropboxAsPopup: !isDataTableLength,
      popupDropboxBreakpoint: "576px",
      focusSelectedOptionOnOpen: true,
      additionalClasses: additionalClasses.join(" "),
      additionalDropboxClasses: additionalDropboxClasses.join(" "),
      optionHeight: isDataTableLength ? "32px" : "36px",
      optionsCount: isDataTableLength ? 4 : 6,
      showDuration: 180,
      hideDuration: 120,
    };

    if (data.hasSwatches) {
      vsConfig.labelRenderer = renderColorOptionLabel;
    }

    window.VirtualSelect.init(vsConfig);

    var bridge = {
      select: select,
      host: host,
      overrides: overrides,
      isDataTableLength: isDataTableLength,
      searchEnabled: searchEnabled,
      hasSwatches: data.hasSwatches,
      syncingFromVS: false,
      syncingFromNative: false,
      suppressChangeDepth: 0,
      syncScheduled: false,
      observer: null,

      beginNativeSync: function () {
        bridge.syncingFromNative = true;
        bridge.suppressChangeDepth += 1;
      },

      endNativeSync: function () {
        bridge.syncingFromNative = false;
        setTimeout(function () {
          if (bridge.suppressChangeDepth > 0) {
            bridge.suppressChangeDepth -= 1;
          }
        }, 0);
      },

      syncValueFromNative: function () {
        if (bridge.syncingFromVS || !bridge.host || !bridge.host.virtualSelect) return;
        bridge.beginNativeSync();
        try {
          var sel = bridge.select;
          var nextVal;
          if (sel.multiple) {
            nextVal = [];
            for (var i = 0; i < sel.options.length; i++) {
              var mo = sel.options[i];
              if (mo.selected && !(mo.value === "" && mo.disabled)) {
                nextVal.push(encodeVal(mo.value));
              }
            }
          } else {
            var idx = sel.selectedIndex;
            var opt = idx >= 0 ? sel.options[idx] : null;
            nextVal = opt && !(opt.value === "" && opt.disabled) ? encodeVal(opt.value) : "";
          }
          bridge.host.setValue(nextVal, true);
          applySelectedSwatch(bridge);
          syncValidationClasses(bridge);
        } catch (err) {
          // Ignore transient sync errors while DOM is detaching
        } finally {
          bridge.endNativeSync();
        }
      },

      syncFromNative: function () {
        if (bridge.syncingFromVS || !bridge.host || !bridge.host.virtualSelect) return;
        var nextData = extractSelectData(bridge.select, bridge.overrides);

        // If option list grew past search threshold or gained color swatches, re-initialize cleanly
        var shouldHaveSearch = computeSearchEnabled(
          bridge.select,
          nextData.totalCount,
          bridge.isDataTableLength,
          bridge.overrides
        );
        if (
          (shouldHaveSearch && !bridge.searchEnabled) ||
          (nextData.hasSwatches && !bridge.hasSwatches)
        ) {
          var savedOverrides = bridge.overrides;
          bridge.destroy();
          initBridge(select, savedOverrides);
          return;
        }

        bridge.beginNativeSync();
        try {
          // Pass keepValue=true so VirtualSelect.afterSetOptions does not call reset() and dispatch a delayed async 'change' event
          bridge.host.setOptions(nextData.options, true);
          if (bridge.host.setDisabledOptions) {
            bridge.host.setDisabledOptions(nextData.disabledOptions, true);
          }
          bridge.host.setValue(nextData.selectedValue, true);
          if (bridge.select.disabled) {
            bridge.host.disable();
          } else {
            bridge.host.enable();
          }
          applySelectedSwatch(bridge);
          syncValidationClasses(bridge);
        } catch (err) {
          // Ignore transient sync errors
        } finally {
          bridge.endNativeSync();
        }
      },

      scheduleSync: function () {
        if (bridge.syncScheduled || bridge.syncingFromVS) return;
        bridge.syncScheduled = true;
        Promise.resolve().then(function () {
          bridge.syncScheduled = false;
          if (!bridge.select || !bridge.select.isConnected || !bridge.host || !bridge.host.isConnected) {
            return;
          }
          bridge.syncFromNative();
        });
      },

      updateOverrides: function (nextOverrides) {
        bridge.overrides = Object.assign({}, bridge.overrides, nextOverrides || {});
        var shouldClear =
          Boolean(bridge.overrides.allowClear) ||
          bridge.select.getAttribute("data-allow-clear") === "true" ||
          Boolean(bridge.select.multiple);
        var currentClear = !bridge.host.virtualSelect.hideClearButton;
        var nextPlaceholder = bridge.overrides.placeholder;
        var needsReinit =
          shouldClear !== currentClear ||
          (nextPlaceholder && bridge.host.virtualSelect.placeholder !== nextPlaceholder);
        if (needsReinit) {
          var merged = bridge.overrides;
          bridge.destroy();
          initBridge(select, merged);
          return;
        }
        bridge.syncFromNative();
      },

      open: function () {
        if (bridge.host && typeof bridge.host.open === "function") {
          bridge.host.open();
        }
      },

      close: function () {
        if (bridge.host && typeof bridge.host.close === "function") {
          bridge.host.close();
        }
      },

      destroy: function () {
        if (bridge.observer) {
          try {
            bridge.observer.disconnect();
          } catch (e) {}
          bridge.observer = null;
        }
        try {
          if (bridge.host && typeof bridge.host.destroy === "function") {
            bridge.host.destroy();
          }
        } catch (e) {}
        if (bridge.host && bridge.host.parentNode) {
          bridge.host.parentNode.removeChild(bridge.host);
        }
        if (bridge.select) {
          bridge.select.classList.remove(BRIDGED_CLASS);
          bridge.select.removeAttribute("tabindex");
          bridge.select.removeAttribute("aria-hidden");
          delete bridge.select.__vsBridge;
        }
      },
    };

    // VirtualSelect -> Native <select> synchronization
    host.addEventListener("change", function () {
      if (bridge.syncingFromNative || bridge.suppressChangeDepth > 0) return;
      bridge.syncingFromVS = true;
      try {
        var raw = host.value;
        var sel = bridge.select;
        if (sel.multiple) {
          var arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
          var selectedSet = {};
          for (var i = 0; i < arr.length; i++) {
            selectedSet[decodeVal(arr[i])] = true;
          }
          for (var j = 0; j < sel.options.length; j++) {
            sel.options[j].selected = Boolean(selectedSet[sel.options[j].value]);
          }
        } else {
          var mapped = raw == null || raw === "" ? "" : decodeVal(raw);
          var matched = false;
          for (var m = 0; m < sel.options.length; m++) {
            if (sel.options[m].value === mapped) {
              sel.selectedIndex = m;
              matched = true;
              break;
            }
          }
          if (!matched) {
            if (mapped === "") {
              sel.selectedIndex = -1;
            } else {
              sel.value = mapped;
            }
          }
        }

        // Clear invalid state once a valid selection is picked
        if (sel.value !== "" && sel.classList.contains("is-invalid")) {
          sel.classList.remove("is-invalid");
        }
        applySelectedSwatch(bridge);
        syncValidationClasses(bridge);

        // Fire native change event (also triggers jQuery .on('change') and inline onchange)
        var ev = new Event("change", { bubbles: true, cancelable: true });
        sel.dispatchEvent(ev);
      } finally {
        bridge.syncingFromVS = false;
      }
    });

    // Native <select> change / focus / invalid listeners
    select.addEventListener("change", function () {
      if (!bridge.syncingFromVS) {
        bridge.syncValueFromNative();
      }
    });

    select.addEventListener("invalid", function () {
      bridge.host.classList.add("vs-invalid");
      var w = bridge.host.querySelector(".vscomp-wrapper");
      if (w) w.classList.add("has-error");
      try {
        bridge.host.scrollIntoView({ behavior: "smooth", block: "center" });
        if (typeof bridge.host.focus === "function") bridge.host.focus();
      } catch (e) {}
    });

    select.addEventListener("focus", function () {
      var w = bridge.host.querySelector(".vscomp-ele-wrapper");
      if (w) w.focus();
    });

    // Observe dynamic option additions/removals, disabled state, and validation classes
    if (typeof MutationObserver !== "undefined") {
      var obs = new MutationObserver(function () {
        bridge.scheduleSync();
      });
      obs.observe(select, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["disabled", "selected", "label", "class"],
      });
      bridge.observer = obs;
    }

    select.__vsBridge = bridge;
    applySelectedSwatch(bridge);
    syncValidationClasses(bridge);
    return bridge;
  }

  function upgradeAll(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var selects = scope.querySelectorAll("select");
    for (var i = 0; i < selects.length; i++) {
      initBridge(selects[i]);
    }
  }

  function closeAll() {
    if (window.VirtualSelect && window.VirtualSelect.openInstances) {
      window.VirtualSelect.openInstances.forEach(function (inst) {
        try {
          if (inst && typeof inst.closeDropbox === "function") inst.closeDropbox();
        } catch (e) {}
      });
    }
  }

  // Hook native HTMLSelectElement.prototype.value and selectedIndex so vanilla JS assignments stay in sync
  function installNativeSelectHooks() {
    if (window.__VS_NATIVE_HOOKED__) return;
    window.__VS_NATIVE_HOOKED__ = true;

    try {
      var valDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
      if (valDesc && valDesc.set && valDesc.get) {
        Object.defineProperty(HTMLSelectElement.prototype, "value", {
          configurable: true,
          enumerable: valDesc.enumerable,
          get: function () {
            return valDesc.get.call(this);
          },
          set: function (v) {
            valDesc.set.call(this, v);
            if (this.__vsBridge && !this.__vsBridge.syncingFromVS) {
              this.__vsBridge.syncValueFromNative();
            }
          },
        });
      }

      var idxDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex");
      if (idxDesc && idxDesc.set && idxDesc.get) {
        Object.defineProperty(HTMLSelectElement.prototype, "selectedIndex", {
          configurable: true,
          enumerable: idxDesc.enumerable,
          get: function () {
            return idxDesc.get.call(this);
          },
          set: function (v) {
            idxDesc.set.call(this, v);
            if (this.__vsBridge && !this.__vsBridge.syncingFromVS) {
              this.__vsBridge.syncValueFromNative();
            }
          },
        });
      }
    } catch (e) {
      // Fallback: jQuery valHooks and change listeners still sync
    }
  }

  // Hook jQuery .val(), $.fn.select2, and $.fn.selectpicker for 100% backward compatibility
  function installJQueryShims() {
    if (!window.jQuery) return;
    var $ = window.jQuery;

    if ($.valHooks && $.valHooks.select && !$.valHooks.select.__vsWrapped) {
      var origSet = $.valHooks.select.set;
      $.valHooks.select.set = function (elem, value) {
        var res = origSet ? origSet.call(this, elem, value) : undefined;
        if (elem && elem.__vsBridge && !elem.__vsBridge.syncingFromVS) {
          elem.__vsBridge.syncValueFromNative();
        }
        return res;
      };
      $.valHooks.select.__vsWrapped = true;
    }

    // Drop-in Select2 compatibility shim backed by VirtualSelect
    $.fn.select2 = function (arg) {
      if (typeof arg === "string") {
        if (arg === "val") {
          return this.val();
        }
        return this.each(function () {
          if (this.tagName !== "SELECT") return;
          var br = this.__vsBridge || initBridge(this);
          if (!br) return;
          if (arg === "open") {
            br.open();
          } else if (arg === "close") {
            br.close();
          } else if (arg === "destroy") {
            // Keep VirtualSelect cleanly synced instead of tearing down UI
            br.syncFromNative();
          }
        });
      }

      var opts = arg && typeof arg === "object" ? arg : {};
      return this.each(function () {
        if (this.tagName !== "SELECT") return;
        var mapped = {};
        if (typeof opts.placeholder === "string") mapped.placeholder = opts.placeholder;
        if (typeof opts.allowClear === "boolean") mapped.allowClear = opts.allowClear;
        if (opts.minimumResultsForSearch === Infinity) mapped.search = false;
        initBridge(this, mapped);
      });
    };

    // Provide dummy defaults API so legacy select2.defaults.set(...) calls never throw
    $.fn.select2.defaults = { set: function () {}, reset: function () {} };

    // Drop-in Bootstrap-Select compatibility shim backed by VirtualSelect
    $.fn.selectpicker = function (arg, val) {
      if (arg === "val") {
        if (arguments.length > 1) {
          this.val(val);
          return this.each(function () {
            if (this.__vsBridge) this.__vsBridge.syncValueFromNative();
          });
        }
        return this.val();
      }
      return this.each(function () {
        if (this.tagName !== "SELECT") return;
        var br = this.__vsBridge || initBridge(this);
        if (!br) return;
        if (arg === "refresh" || arg === "render") {
          br.syncFromNative();
        } else if (arg === "show" || arg === "toggle") {
          br.open();
        } else if (arg === "hide") {
          br.close();
        } else if (arg === "destroy") {
          br.syncFromNative();
        } else {
          br.syncFromNative();
        }
      });
    };
    $.fn.selectpicker.Constructor = { DEFAULTS: {} };
  }

  // Keep Bootstrap 5 Modal FocusTrap from stealing focus away from VirtualSelect search input
  function installModalAndDocumentListeners() {
    document.addEventListener(
      "focusin",
      function (e) {
        if (e.target && e.target.closest && e.target.closest(".vscomp-dropbox-wrapper")) {
          e.stopPropagation();
        }
      },
      true
    );

    // Sync on form reset
    document.addEventListener("reset", function (e) {
      var form = e.target;
      if (!form || !form.querySelectorAll) return;
      setTimeout(function () {
        var sels = form.querySelectorAll("select." + BRIDGED_CLASS);
        for (var i = 0; i < sels.length; i++) {
          if (sels[i].__vsBridge) sels[i].__vsBridge.syncValueFromNative();
        }
      }, 0);
    });

    // Click on <label for="selectId"> opens/focuses the bridged VirtualSelect
    document.addEventListener("click", function (e) {
      var lbl = e.target && e.target.closest ? e.target.closest("label[for]") : null;
      if (!lbl) return;
      var targetId = lbl.getAttribute("for");
      if (!targetId) return;
      var sel = document.getElementById(targetId);
      if (sel && sel.tagName === "SELECT" && sel.__vsBridge && sel.__vsBridge.host) {
        var wrapper = sel.__vsBridge.host.querySelector(".vscomp-ele-wrapper");
        if (wrapper) wrapper.focus();
      }
    });

    // Close open VirtualSelect popovers when any Bootstrap modal hides, and sync on show
    document.addEventListener("hide.bs.modal", function () {
      closeAll();
    });

    document.addEventListener("shown.bs.modal", function (e) {
      var modal = e.target;
      if (!modal || !modal.querySelectorAll) return;
      upgradeAll(modal);
      var sels = modal.querySelectorAll("select." + BRIDGED_CLASS);
      for (var i = 0; i < sels.length; i++) {
        if (sels[i].__vsBridge) sels[i].__vsBridge.syncFromNative();
      }
    });

    // Auto-upgrade dynamically injected <select> elements & clean up removed ones
    if (typeof MutationObserver !== "undefined" && document.body) {
      var bodyObserver = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var m = mutations[i];
          if (m.addedNodes && m.addedNodes.length) {
            for (var a = 0; a < m.addedNodes.length; a++) {
              var node = m.addedNodes[a];
              if (node.nodeType !== 1) continue;
              if (
                node.classList &&
                (node.classList.contains("vscomp-dropbox-wrapper") ||
                  node.classList.contains(HOST_CLASS) ||
                  node.classList.contains("flatpickr-calendar"))
              ) {
                continue;
              }
              if (node.tagName === "SELECT") {
                initBridge(node);
              } else if (node.querySelectorAll) {
                var nested = node.querySelectorAll("select");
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
              if (rem.tagName === "SELECT" && rem.__vsBridge) {
                rem.__vsBridge.destroy();
              } else if (rem.querySelectorAll) {
                var remSels = rem.querySelectorAll("select." + BRIDGED_CLASS);
                for (var k = 0; k < remSels.length; k++) {
                  if (remSels[k].__vsBridge) remSels[k].__vsBridge.destroy();
                }
              }
            }
          }
        }
      });
      bodyObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  installNativeSelectHooks();
  installJQueryShims();

  function boot() {
    installJQueryShims();
    upgradeAll(document);
    installModalAndDocumentListeners();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  window.VirtualSelectBridge = {
    upgrade: initBridge,
    upgradeAll: upgradeAll,
    refresh: function (el) {
      if (!el) return;
      var target = typeof el === "string" ? document.querySelector(el) : el;
      if (target && target.__vsBridge) target.__vsBridge.syncFromNative();
      else if (target) initBridge(target);
    },
    destroy: function (el) {
      var target = typeof el === "string" ? document.querySelector(el) : el;
      if (target && target.__vsBridge) target.__vsBridge.destroy();
    },
    closeAll: closeAll,
  };
})(window, document);
