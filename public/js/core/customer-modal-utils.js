/* ==========================================================================
   iCleaners Shared Customer Modal Utilities
   Provides reusable remote phone uniqueness validation, AJAX modal form
   submission, password visibility toggling, and shared Add Customer modal
   initialization across /coustomer/list and /pos-2.
   ========================================================================== */
(function (window, document) {
  "use strict";

  function bindGlobalPasswordToggle() {
    if (window.__icCustomerCredPwToggleBound) return;
    if (typeof window.jQuery === "undefined") return;
    window.__icCustomerCredPwToggleBound = true;

    window.jQuery(document).on("click.icCredPwToggle", ".btn-toggle-cred-pw", function () {
      var $ = window.jQuery;
      var targetId = $(this).attr("data-target");
      if (!targetId) return;
      var $input = $("#" + targetId);
      var $icon = $(this).find("i");
      if (!$input.length) return;
      if ($input.attr("type") === "password") {
        $input.attr("type", "text");
        $icon.removeClass("fa-eye").addClass("fa-eye-slash");
      } else {
        $input.attr("type", "password");
        $icon.removeClass("fa-eye-slash").addClass("fa-eye");
      }
    });
  }

  /**
   * Reusable live remote phone uniqueness validator (Add & Edit Customer modals).
   * Race-free and fail-closed: form submission is blocked if validation fails.
   */
  function createRemotePhoneValidator(opts) {
    var $ = window.jQuery;
    var $input = $(opts.inputSelector);
    var $status = $(opts.statusSelector);
    var $submitBtn = $(opts.submitBtnSelector);
    var $formError = $(opts.errorAlertSelector);

    var debounceTimer = null;
    var activeController = null;
    var pendingPromise = null;
    var pendingKey = "";
    var reqSeq = 0;
    var state = {
      status: "idle", // idle | checking | valid | duplicate | error
      checkedValue: "",
      checkedExcludeId: "",
      message: ""
    };

    function setNativeValidity(msg) {
      var el = $input.get(0);
      if (el && typeof el.setCustomValidity === "function") {
        el.setCustomValidity(msg || "");
      }
    }

    function renderStatus(kind, message) {
      $status.removeClass("d-none text-muted text-success text-danger fw-semibold").empty();
      $input.removeClass("is-valid is-invalid");

      if (kind === "idle") {
        setNativeValidity("");
        $status.addClass("d-none");
        $submitBtn.prop("disabled", false);
        return;
      }
      if (kind === "checking") {
        setNativeValidity("");
        $status
          .addClass("text-muted")
          .append($('<i class="fa fa-spinner fa-spin me-1"></i>'))
          .append(document.createTextNode(message || "Checking phone number..."));
        $submitBtn.prop("disabled", true);
        return;
      }
      if (kind === "valid") {
        setNativeValidity("");
        $input.addClass("is-valid");
        $status
          .addClass("text-success")
          .append($('<i class="fa fa-check-circle me-1"></i>'))
          .append(document.createTextNode(message || "Phone number is available."));
        $submitBtn.prop("disabled", false);
        return;
      }
      if (kind === "duplicate" || kind === "error") {
        var errText =
          message ||
          (kind === "duplicate"
            ? "Phone number already exists."
            : "Unable to validate phone number. Please try again.");
        setNativeValidity(errText);
        $input.addClass("is-invalid");
        $status
          .addClass("text-danger fw-semibold")
          .append($('<i class="fa fa-exclamation-circle me-1"></i>'))
          .append(document.createTextNode(errText));
        $submitBtn.prop("disabled", true);
      }
    }

    function cancelPending() {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (activeController) {
        try {
          activeController.abort();
        } catch (_) {}
        activeController = null;
      }
      pendingPromise = null;
      pendingKey = "";
    }

    function reset() {
      cancelPending();
      reqSeq += 1;
      state = { status: "idle", checkedValue: "", checkedExcludeId: "", message: "" };
      renderStatus("idle");
    }

    function setInvalid(message) {
      cancelPending();
      reqSeq += 1;
      var val = String($input.val() || "").trim();
      var excludeId = opts.getExcludeId ? String(opts.getExcludeId() || "") : "";
      state = {
        status: "duplicate",
        checkedValue: val,
        checkedExcludeId: excludeId,
        message: message || "Phone number already exists."
      };
      renderStatus("duplicate", state.message);
    }

    function performCheck(force) {
      var val = String($input.val() || "").trim();
      var digits = val.replace(/\D/g, "");
      var excludeId = opts.getExcludeId ? String(opts.getExcludeId() || "") : "";
      var originalPhone = opts.getOriginalPhone ? String(opts.getOriginalPhone() || "").trim() : "";

      if (!val) {
        reset();
        return Promise.resolve(false);
      }

      if (!digits) {
        setInvalid("Please enter a valid phone number.");
        return Promise.resolve(false);
      }

      if (!force && excludeId && originalPhone && val === originalPhone) {
        reset();
        return Promise.resolve(true);
      }

      var key = val + "|" + excludeId;

      if (
        !force &&
        state.checkedValue === val &&
        state.checkedExcludeId === excludeId &&
        (state.status === "valid" || state.status === "duplicate")
      ) {
        if (state.status === "duplicate") {
          renderStatus("duplicate", state.message);
          return Promise.resolve(false);
        }
        return Promise.resolve(true);
      }

      if (!force && pendingPromise && pendingKey === key) {
        return pendingPromise;
      }

      cancelPending();
      var mySeq = ++reqSeq;
      state = { status: "checking", checkedValue: val, checkedExcludeId: excludeId, message: "" };
      renderStatus("checking", "Checking phone number...");

      var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      activeController = controller;
      pendingKey = key;

      var runPromise = (async function () {
        try {
          var qs = new URLSearchParams({ number: val });
          if (excludeId) qs.set("exclude_id", excludeId);

          var res = await fetch("/coustomer/check-phone?" + qs.toString(), {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: {
              Accept: "application/json",
              "X-Requested-With": "XMLHttpRequest"
            },
            signal: controller ? controller.signal : undefined
          });

          if (mySeq !== reqSeq) {
            return pendingPromise ? await pendingPromise : false;
          }
          activeController = null;
          pendingPromise = null;
          pendingKey = "";

          var data = null;
          try {
            data = await res.json();
          } catch (_) {
            data = null;
          }

          if (!res.ok || !data || data.success === false) {
            var errMsg =
              data && data.message
                ? data.message
                : "Unable to validate phone number. Please try again.";
            state = { status: "error", checkedValue: val, checkedExcludeId: excludeId, message: errMsg };
            renderStatus("error", errMsg);
            return false;
          }

          if (data.empty) {
            setInvalid("Phone number is required.");
            return false;
          }

          if (data.duplicate || data.available === false) {
            var msg = data.message || "Phone number already exists.";
            state = { status: "duplicate", checkedValue: val, checkedExcludeId: excludeId, message: msg };
            renderStatus("duplicate", msg);
            return false;
          }

          var okMsg = data.message || "Phone number is available.";
          state = { status: "valid", checkedValue: val, checkedExcludeId: excludeId, message: okMsg };
          renderStatus("valid", okMsg);
          return true;
        } catch (err) {
          if (err && err.name === "AbortError") {
            return pendingPromise ? await pendingPromise : false;
          }
          if (mySeq === reqSeq) {
            activeController = null;
            pendingPromise = null;
            pendingKey = "";
            var netErr = "Unable to validate phone number. Please try again.";
            state = { status: "error", checkedValue: val, checkedExcludeId: excludeId, message: netErr };
            renderStatus("error", netErr);
          }
          return false;
        }
      })();

      pendingPromise = runPromise;
      return runPromise;
    }

    function scheduleCheck(immediate) {
      if ($formError && $formError.length) {
        $formError.addClass("d-none").text("");
      }
      var val = String($input.val() || "").trim();
      var excludeId = opts.getExcludeId ? String(opts.getExcludeId() || "") : "";
      var originalPhone = opts.getOriginalPhone ? String(opts.getOriginalPhone() || "").trim() : "";

      if (!val || (excludeId && originalPhone && val === originalPhone)) {
        reset();
        return;
      }

      if (immediate) {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        performCheck(false);
        return;
      }

      cancelPending();
      setNativeValidity("");
      $input.removeClass("is-valid is-invalid");
      $status.addClass("d-none").empty();
      $submitBtn.prop("disabled", false);
      state.status = "idle";
      state.checkedValue = "";

      debounceTimer = setTimeout(function () {
        debounceTimer = null;
        performCheck(false);
      }, 250);
    }

    $input.on("input", function () {
      scheduleCheck(false);
    });

    $input.on("paste", function () {
      setTimeout(function () {
        scheduleCheck(true);
      }, 20);
    });

    $input.on("change blur", function () {
      var val = String($input.val() || "").trim();
      if (!val) {
        reset();
        return;
      }
      scheduleCheck(true);
    });

    return {
      reset: reset,
      setInvalid: setInvalid,
      scheduleCheck: scheduleCheck,
      isBlocked: function () {
        return state.status === "duplicate" || state.status === "error" || state.status === "checking";
      },
      verifyNow: function () {
        return performCheck(false);
      }
    };
  }

  /**
   * Binds race-free AJAX submit handling to an Add/Edit Customer modal form.
   */
  function bindAjaxCustomerModalForm(opts) {
    var $ = window.jQuery;
    var $form = $(opts.formSelector);
    var $submitBtn = $(opts.submitBtnSelector);
    var $errorAlert = $(opts.errorAlertSelector);
    var $phoneInput = $(opts.phoneInputSelector);
    var validator = opts.validator;

    $form.on("submit", async function (e) {
      e.preventDefault();
      $errorAlert.addClass("d-none").text("");

      var formEl = this;
      var action = $form.attr("action");
      if (!action || action === "" || action.endsWith("/") || action.includes("undefined")) {
        $errorAlert.text("Invalid destination: please re-open the dialog and try again.").removeClass("d-none");
        return false;
      }

      // 0. If a required store selector is present (including Virtual Select bridged selects), validate explicitly
      var $storeSelect = $form.find('select[name="storeid"][required]');
      if ($storeSelect.length) {
        var storeVal = String($storeSelect.val() || "").trim();
        if (!storeVal || storeVal === "0") {
          $storeSelect.addClass("is-invalid");
          if (window.VirtualSelectBridge && typeof window.VirtualSelectBridge.refresh === "function") {
            window.VirtualSelectBridge.refresh($storeSelect[0]);
          }
          $errorAlert.text("Please select a store for this customer.").removeClass("d-none");
          var bodyElStore = formEl.querySelector(".modal-body");
          if (bodyElStore) bodyElStore.scrollTop = 0;
          return false;
        }
        $storeSelect.removeClass("is-invalid");
      }

      // 1. Validate phone remotely FIRST and block submission immediately if failed
      var phoneVal = String($phoneInput.val() || "").trim();
      if (!phoneVal) {
        validator.setInvalid("Phone number is required.");
        $phoneInput.trigger("focus");
        return false;
      }

      var phoneOk = await validator.verifyNow();
      if (!phoneOk) {
        $phoneInput.trigger("focus");
        return false;
      }

      // 2. Check remaining HTML5 required fields
      if (typeof formEl.checkValidity === "function" && !formEl.checkValidity()) {
        formEl.reportValidity();
        return false;
      }

      var origBtnHtml = $submitBtn.html();
      $submitBtn.prop("disabled", true).html('<i class="fa fa-spinner fa-spin me-2"></i>Saving...');

      try {
        var response = await fetch(action, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "X-Requested-With": "XMLHttpRequest",
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"
          },
          body: $form.serialize()
        });

        var data = null;
        try {
          data = await response.json();
        } catch (_) {
          data = null;
        }

        if (response.ok && data && data.success) {
          if (typeof window.toastr !== "undefined") {
            window.toastr.success(data.message || opts.defaultSuccessMessage || "Customer saved successfully.");
          }

          if (typeof opts.onSuccess === "function") {
            opts.onSuccess(data, formEl);
          }

          var modalEl = document.getElementById(opts.modalId);
          if (modalEl && typeof window.bootstrap !== "undefined" && window.bootstrap.Modal) {
            window.bootstrap.Modal.getOrCreateInstance(modalEl).hide();
          } else {
            $("#" + opts.modalId).modal("hide");
          }

          if (typeof opts.onSuccess !== "function") {
            if (window.customerTable && typeof window.customerTable.ajax === "object") {
              window.customerTable.ajax.reload(null, false);
            } else {
              window.location.reload();
            }
          }
          return;
        }

        var errMsg =
          data && data.message
            ? data.message
            : "Unable to save customer. Please check your inputs and try again.";

        if (data && data.field === "number") {
          validator.setInvalid(errMsg);
          $phoneInput.trigger("focus");
        } else {
          $errorAlert.text(errMsg).removeClass("d-none");
          var modalBody = formEl.querySelector(".modal-body");
          if (modalBody) modalBody.scrollTop = 0;
        }
      } catch (err) {
        $errorAlert.text("Network error while saving customer. Please try again.").removeClass("d-none");
      } finally {
        $submitBtn.html(origBtnHtml);
        $submitBtn.prop("disabled", validator.isBlocked());
      }
    });
  }

  /**
   * Initializes the shared Add Customer modal partial (views/templet/add_customer_modal.ejs).
   * Handles phone->username/password sync, live duplicate check, Virtual Select & Flatpickr
   * reset synchronization, optional prefill on open, and AJAX submission.
   */
  function initSharedAddCustomerModal(opts) {
    var $ = window.jQuery;
    if (!$) return null;

    bindGlobalPasswordToggle();

    opts = opts || {};
    var modalId = opts.modalId || "addcoustomer";
    var formId = opts.formId || "add_coustomer_form";
    var storeSelectId = opts.storeSelectId || "add_cust_storeid";
    var $modal = $("#" + modalId);
    var $form = $("#" + formId);
    if (!$modal.length || !$form.length) return null;

    var $phoneInput = $form.find("#add_cust_number");
    var $usernameInput = $form.find("#add_cust_username");
    var $passwordInput = $form.find("#add_cust_password");
    var $errorAlert = $form.find("#add_cust_form_error");
    var $storeSelect = storeSelectId ? $("#" + storeSelectId) : $form.find('select[name="storeid"]');
    var $hiddenStore = $form.find("#add_cust_storeid_hidden");

    var pendingPrefill = null;

    var addPhoneValidator = createRemotePhoneValidator({
      inputSelector: "#" + formId + " #add_cust_number",
      statusSelector: "#" + formId + " #add_cust_phone_status",
      submitBtnSelector: "#" + formId + " #btn_add_customer_submit",
      errorAlertSelector: "#" + formId + " #add_cust_form_error"
    });

    function syncCredentials() {
      var digitsOnly = String($phoneInput.val() || "").replace(/\D/g, "");
      $usernameInput.val(digitsOnly);
      $passwordInput.val(digitsOnly);
    }

    $phoneInput.on("input change", syncCredentials);

    if ($storeSelect.length) {
      $storeSelect.on("change", function () {
        $storeSelect.removeClass("is-invalid");
      });
    }

    function refreshVirtualSelects() {
      if (!window.VirtualSelectBridge || typeof window.VirtualSelectBridge.refresh !== "function") return;
      $form.find("select").each(function () {
        window.VirtualSelectBridge.refresh(this);
      });
    }

    $modal.on("show.bs.modal", function () {
      var formEl = $form.get(0);
      if (formEl && typeof formEl.reset === "function") {
        formEl.reset();
      }
      $usernameInput.val("");
      $passwordInput.val("").attr("type", "password");
      $modal.find(".btn-toggle-cred-pw i").removeClass("fa-eye-slash").addClass("fa-eye");
      $errorAlert.addClass("d-none").text("");
      $storeSelect.removeClass("is-invalid");
      addPhoneValidator.reset();

      if (typeof opts.getDefaultStoreId === "function") {
        var resolvedStore = String(opts.getDefaultStoreId() || "").trim();
        if (resolvedStore && resolvedStore !== "0") {
          if ($storeSelect.length && $storeSelect.find('option[value="' + resolvedStore + '"]').length) {
            $storeSelect.val(resolvedStore);
          }
          if ($hiddenStore.length) {
            $hiddenStore.val(resolvedStore);
          }
        }
      }

      if (pendingPrefill && typeof pendingPrefill === "object") {
        var pf = pendingPrefill;
        pendingPrefill = null;
        if (pf.last_name) $form.find("#add_cust_last_name").val(pf.last_name);
        if (pf.first_name) $form.find("#add_cust_first_name").val(pf.first_name);
        if (pf.email) $form.find("#add_cust_email").val(pf.email);
        if (pf.number) {
          $phoneInput.val(pf.number);
          syncCredentials();
          addPhoneValidator.scheduleCheck(true);
        }
      }

      refreshVirtualSelects();
    });

    bindAjaxCustomerModalForm({
      formSelector: "#" + formId,
      submitBtnSelector: "#" + formId + " #btn_add_customer_submit",
      errorAlertSelector: "#" + formId + " #add_cust_form_error",
      phoneInputSelector: "#" + formId + " #add_cust_number",
      modalId: modalId,
      validator: addPhoneValidator,
      defaultSuccessMessage: opts.defaultSuccessMessage || "Customer created successfully.",
      onSuccess: opts.onSuccess
    });

    function showModal(prefill) {
      pendingPrefill = prefill && typeof prefill === "object" ? prefill : null;
      var modalEl = document.getElementById(modalId);
      if (modalEl && typeof window.bootstrap !== "undefined" && window.bootstrap.Modal) {
        window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
      } else {
        $modal.modal("show");
      }
    }

    return {
      validator: addPhoneValidator,
      syncCredentials: syncCredentials,
      queuePrefill: function (prefill) {
        pendingPrefill = prefill && typeof prefill === "object" ? prefill : null;
      },
      open: showModal
    };
  }

  bindGlobalPasswordToggle();

  window.CustomerModalUtils = {
    createRemotePhoneValidator: createRemotePhoneValidator,
    bindAjaxCustomerModalForm: bindAjaxCustomerModalForm,
    initSharedAddCustomerModal: initSharedAddCustomerModal
  };
  window.createRemotePhoneValidator = createRemotePhoneValidator;
  window.bindAjaxCustomerModalForm = bindAjaxCustomerModalForm;
  window.initSharedAddCustomerModal = initSharedAddCustomerModal;
})(window, document);
