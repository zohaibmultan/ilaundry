(function () {
  "use strict";

  if ($("#is_pos2").val() !== "1") return;

  const bootstrapData = window.POS2_BOOTSTRAP || {};
  const isEditOrderMode = Boolean(bootstrapData.isEdit && bootstrapData.orderId);
  const isCustomerLogin = Boolean(bootstrapData.isCustomerLogin);
  const editOrderId = isEditOrderMode ? Number(bootstrapData.orderId) : null;
  let jobTypeTree = Array.isArray(bootstrapData.jobTypeTree) ? bootstrapData.jobTypeTree : [];
  let activeJobType = bootstrapData.activeJobType || null;
  let activeBreadcrumb = Array.isArray(bootstrapData.activeJobTypeBreadcrumb)
    ? bootstrapData.activeJobTypeBreadcrumb
    : [];

  // Two-section modal state (always starts unselected when opened)
  let activeParentJtId = null;
  let pendingSelectedJtId = null;
  let pendingSwitchClearCart = false;
  let isAddingItem = false;
  let posBeepAudioCtx = null;

  /**
   * Tracks when Customer Selection (#pos_customer_select_modal) or Add Customer (#addcustomer)
   * was launched from inside the Select Service modal so we cleanly return to Select Service
   * afterward with the user's selected customer and highlighted service preserved.
   */
  let reopenJobTypeModalAfterCustomer = false;
  let reopenJobTypeAllowDismiss = false;

  function getSelectedCustomerIdVal() {
    if (isEditOrderMode || isCustomerLogin) {
      const val = String($("#customer_id").val() || $("#single-select").val() || "0").trim();
      return Number(val) > 0 ? val : "0";
    }
    const val = String($("#single-select").val() || "0").trim();
    return Number(val) > 0 ? val : "0";
  }

  function hasSelectedCustomer() {
    if (isEditOrderMode || isCustomerLogin) return true;
    return Number(getSelectedCustomerIdVal()) > 0;
  }

  function hasSelectedJobType() {
    return Boolean(activeJobType && Number(activeJobType.id) > 0);
  }

  function isOrderSetupComplete() {
    if (isEditOrderMode) return true;
    return hasSelectedJobType() && hasSelectedCustomer();
  }

  function clearPos2ModalValidationError() {
    const $err = $("#pos2ModalValidationError");
    if ($err.length) {
      $err.removeClass("d-flex").addClass("d-none");
    }
    $("#pos2ModalValidationErrorText").text("");
    $("#pos2_modal_customer_trigger_box").removeClass("border border-danger rounded");
    $("#pos2ParentSection").removeClass("border border-danger rounded p-2");
  }

  function showPos2ModalValidationError(message, options) {
    const opts = options || {};
    clearPos2ModalValidationError();
    const $err = $("#pos2ModalValidationError");
    if ($err.length) {
      $("#pos2ModalValidationErrorText").text(message || "Please complete all required selections.");
      $err.removeClass("d-none").addClass("d-flex");
    }
    if (opts.highlightCustomer) {
      $("#pos2_modal_customer_trigger_box").addClass("border border-danger rounded");
    }
    if (opts.highlightService) {
      $("#pos2ParentSection").addClass("border border-danger rounded p-2");
    }
    const modalBody = document.querySelector("#pos2JobTypeModal .modal-body");
    if (modalBody) {
      modalBody.scrollTop = 0;
    }
    if (typeof toastr !== "undefined") {
      toastr.error(message || "Please complete all required selections.");
    }
  }

  function ensureBeepAudioContext() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!posBeepAudioCtx) {
        posBeepAudioCtx = new AudioCtx();
      }
      if (posBeepAudioCtx.state === "suspended") {
        posBeepAudioCtx.resume().catch(function () {});
      }
      return posBeepAudioCtx;
    } catch (_) {
      return null;
    }
  }

  function playPosCartBeep() {
    try {
      const ctx = ensureBeepAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(1046.5, now); // Crisp, pleasant POS beep (C6)
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.14, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.09);
    } catch (_) {
      // Silently ignore if browser audio is blocked or unavailable
    }
  }
  window.playPosCartBeep = playPosCartBeep;

  const baseUrl = window.location.origin;

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatCurrency(amount) {
    const num = Number(amount || 0);
    const fixed = Number.isFinite(num) ? num.toFixed(2) : "0.00";
    const sym = $('input[name="sym"]').val() || "$";
    const pls = $('input[name="pls"]').val();
    return String(pls) === "1" ? `${fixed} ${sym}` : `${sym}${fixed}`;
  }

  function getActiveCartRowCount() {
    const $rows = $("#POS_service_added_list tr");
    if ($rows.length === 0) return 0;
    if ($("#POS_service_added_list").text().includes("Your cart is empty")) return 0;
    return $rows.length;
  }

  function findJobTypeNodeById(nodes, targetId) {
    const idNum = Number(targetId);
    for (const node of nodes || []) {
      if (Number(node.id) === idNum) return node;
      if (node.children && node.children.length > 0) {
        const found = findJobTypeNodeById(node.children, idNum);
        if (found) return found;
      }
    }
    return null;
  }

  function findRootParentForNode(targetId) {
    const idNum = Number(targetId);
    for (const root of jobTypeTree || []) {
      if (Number(root.id) === idNum) return root;
      if (findJobTypeNodeById(root.children, idNum)) return root;
    }
    return null;
  }

  function collectSubTypes(parentNode) {
    const list = [];
    function walk(nodes, trail) {
      for (const n of nodes || []) {
        list.push({
          node: n,
          subTrail: trail,
        });
        if (n.children && n.children.length > 0) {
          walk(n.children, trail ? `${trail} › ${n.name}` : n.name);
        }
      }
    }
    walk(parentNode && parentNode.children ? parentNode.children : [], "");
    return list;
  }

  function hasPricedDescendant(node) {
    for (const child of (node && node.children) || []) {
      if (Number(child.pricedCount) > 0 || hasPricedDescendant(child)) return true;
    }
    return false;
  }

  function resolveJobTypeFallbackIcon(name, isSubType) {
    const lower = String(name || "").toLowerCase();
    if (lower.includes("tailor") || lower.includes("hem") || lower.includes("sleeve") || lower.includes("sew") || lower.includes("mend") || lower.includes("patch") || lower.includes("lining") || lower.includes("zipper") || lower.includes("button") || lower.includes("hook")) {
      return "fa-cut";
    }
    if (lower.includes("shoe") || lower.includes("sneaker") || lower.includes("ugg") || lower.includes("boot")) {
      return "fa-shoe-prints";
    }
    if (lower.includes("handbag") || lower.includes("bag") || lower.includes("leather") || lower.includes("suede")) {
      return "fa-briefcase";
    }
    if (lower.includes("green") || lower.includes("eco") || lower.includes("organic")) {
      return "fa-leaf";
    }
    if (lower.includes("wet") || lower.includes("steam") || lower.includes("wash") || lower.includes("laundry")) {
      return "fa-tint";
    }
    if (lower.includes("comforter") || lower.includes("bed") || lower.includes("blanket")) {
      return "fa-bed";
    }
    if (lower.includes("dry") || lower.includes("press") || lower.includes("shirt") || lower.includes("garment") || lower.includes("salon")) {
      return "fa-tshirt";
    }
    if (lower.includes("iclean") || lower.includes("cleanique") || lower.includes("express")) {
      return "fa-star";
    }
    return isSubType ? "fa-tag" : "fa-layer-group";
  }

  function formatBreadcrumbText(crumbs, fallbackName) {
    if (Array.isArray(crumbs) && crumbs.length > 0) {
      return crumbs.map((c) => c.name).join(" › ");
    }
    return fallbackName || "";
  }

  function updateSelectedPreviewInModal() {
    const $confirmBtn = $("#btnPos2ConfirmJobType");
    const $preview = $("#pos2ModalSelectedPreview");
    const $icon = $("#pos2ModalSelectedIcon");

    const node = pendingSelectedJtId ? findJobTypeNodeById(jobTypeTree, pendingSelectedJtId) : null;
    if (node) {
      const label = formatBreadcrumbText(node.breadcrumb, node.name);
      $preview.text(`${label} (${Number(node.pricedCount) || 0} ${Number(node.pricedCount) === 1 ? "item" : "items"})`);
      $icon.removeClass("d-none");
      $confirmBtn.prop("disabled", false);
    } else if (activeParentJtId) {
      const parentNode = findJobTypeNodeById(jobTypeTree, activeParentJtId);
      const pName = parentNode ? parentNode.name : "this Job Type";
      $preview.text(`Select a Sub Type under ${pName}`);
      $icon.addClass("d-none");
      $confirmBtn.prop("disabled", true);
    } else {
      $preview.text("Select a Job Type or Sub Type");
      $icon.addClass("d-none");
      $confirmBtn.prop("disabled", true);
    }
  }

  function updateSliderArrowStates() {
    const track = document.getElementById("pos2ParentSliderTrack");
    const $prev = $("#btnPos2SliderPrev");
    const $next = $("#btnPos2SliderNext");
    if (!track) return;

    const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
    const hasOverflow = maxScroll > 4;
    $prev.prop("disabled", !hasOverflow || track.scrollLeft <= 2);
    $next.prop("disabled", !hasOverflow || track.scrollLeft >= maxScroll - 2);
  }

  function buildTileInnerHtml(node, isSubType, extraMetaBadgeHtml) {
    const hasPrices = Number(node.pricedCount) > 0;
    const fallbackIcon = resolveJobTypeFallbackIcon(node.name, isSubType);
    const mediaHtml = node.image_url
      ? `<div class="pos2-jt-tile-media">` +
          `<img src="${escapeHtml(node.image_url)}" loading="lazy" decoding="async" alt="${escapeHtml(node.name)}" class="pos2-jt-tile-img" onerror="this.classList.add('d-none'); this.nextElementSibling.classList.remove('d-none');">` +
          `<span class="pos2-jt-tile-icon d-none"><i class="fas ${fallbackIcon}"></i></span>` +
        `</div>`
      : `<div class="pos2-jt-tile-media"><span class="pos2-jt-tile-icon"><i class="fas ${fallbackIcon}"></i></span></div>`;

    const countBadge = hasPrices
      ? `<span class="badge bg-success-subtle text-success rounded-pill pos2-jt-tile-badge">${node.pricedCount} ${node.pricedCount === 1 ? "item" : "items"}</span>`
      : `<span class="badge bg-secondary-subtle text-muted rounded-pill pos2-jt-tile-badge">No items</span>`;

    return (
      `<span class="pos2-jt-tile-check" aria-hidden="true"><i class="fas fa-check-circle"></i></span>` +
      mediaHtml +
      `<div class="pos2-jt-tile-title" title="${escapeHtml(node.name)}">${escapeHtml(node.name)}</div>` +
      `<div class="d-flex align-items-center justify-content-center flex-wrap gap-1 mt-auto">` +
      `</div>`
    );
  }

  function updateJobTypeConfirmButton() {
    const $confirmBtn = $("#btnPos2ConfirmJobType");
    if (!$confirmBtn.length) return;
    $confirmBtn.prop("disabled", isSelectingService);
  }

  function renderParentJobTypesSection() {
    const $track = $("#pos2ParentSliderTrack");
    const storeVal = $("#pos_store_id").val() || $("#pos_staff_store_id").val() || "0";

    if (!storeVal || storeVal === "0") {
      $track.html(
        '<div class="text-center py-4 text-muted w-100" style="grid-column: 1 / -1;">' +
          '<i class="fa fa-store fa-2x opacity-50 mb-2 d-block"></i>' +
          '<div class="fw-semibold small">Please select a store above to view its Services.</div>' +
        "</div>"
      );
      updateJobTypeConfirmButton();
      return;
    }

    if (!jobTypeTree || jobTypeTree.length === 0) {
      $track.html(
        '<div class="text-center py-4 text-muted w-100" style="grid-column: 1 / -1;">' +
          '<i class="fa fa-sitemap fa-2x opacity-50 mb-2 d-block"></i>' +
          '<div class="fw-semibold small mb-2">No Active Services Found</div>' +
          '<a href="/job-types" class="btn btn-xs btn-primary"><i class="fa fa-cog me-1"></i>Manage Services</a>' +
        "</div>"
      );
      updateJobTypeConfirmButton();
      return;
    }

    const selectedId = pendingSelectedJtId ? Number(pendingSelectedJtId) : 0;
    const htmlParts = [];
    for (const root of jobTypeTree) {
      const hasDirectPrices = Number(root.pricedCount) > 0;
      const isTileSelected = selectedId > 0 && Number(root.id) === selectedId;

      const classes = [
        "pos2-jt-tile",
        "pos2-jt-parent-tile",
        isTileSelected ? "is-selected" : "",
      ]
        .filter(Boolean)
        .join(" ");

      htmlParts.push(
        `<button type="button" class="${classes}" role="option" ` +
          `aria-selected="${isTileSelected ? "true" : "false"}" ` +
          `data-jt-id="${root.id}" ` +
          `data-has-prices="${hasDirectPrices ? "1" : "0"}">` +
          buildTileInnerHtml(root, false, "") +
        `</button>`
      );
    }

    $track.html(htmlParts.join(""));
    updateJobTypeConfirmButton();
  }

  function renderJobTypeModalUI() {
    renderParentJobTypesSection();
  }

  function syncPos2ModalCustomerInput() {
    const $input = $("#pos2_modal_customer_display_input");
    const $clearBtn = $("#btnPos2ModalClearCustomer");
    if (!$input.length) return;
    if (isEditOrderMode) {
      $clearBtn.addClass("d-none");
      return;
    }

    const $select = $("#single-select");
    const isStoreUnselected =
      $("#pos_store_id").length > 0 &&
      (!$("#pos_store_id").val() || $("#pos_store_id").val() === "0") &&
      (!$("#pos_staff_store_id").val() || $("#pos_staff_store_id").val() === "0");

    if ($select.prop("disabled") || isStoreUnselected) {
      $input.val("").attr("placeholder", "Select Store First");
      $clearBtn.addClass("d-none");
      return;
    }

    $input.attr("placeholder", "Click to select customer...");
    const custId = String($select.val() || "0").trim();
    if (custId && custId !== "0") {
      const list = Array.isArray(window.POS_CUSTOMER_LIST) ? window.POS_CUSTOMER_LIST : [];
      const found = list.find(function (c) {
        return String(c.id) === custId;
      });
      let displayText = "";
      if (found) {
        const f = String(found.first_name || "").trim();
        const l = String(found.last_name || "").trim();
        const cName = l && f ? `${l}, ${f}` : String(found.name || "").trim();
        const cPhone = String(found.number || "").trim();
        displayText = cPhone ? `${cName} (${cPhone})` : cName;
      }
      if (!displayText) {
        displayText = String($("#pos_customer_display_input").val() || "").trim();
      }
      $input.val(displayText);
      $clearBtn.removeClass("d-none");
      return;
    }
    $input.val("");
    $clearBtn.addClass("d-none");
  }

  function hidePos2ModalOrderResults() {
    const $menu = $("#pos2ModalOrderResultsMenu");
    if ($menu.length) {
      $menu.removeClass("show").empty();
    }
  }

  function openJobTypeModal(allowDismiss, opts) {
    const options = opts || {};
    const canDismiss = Boolean(allowDismiss && isOrderSetupComplete());
    $("#btnPos2JobTypeModalClose").toggleClass("d-none", !canDismiss);

    const modalEl = document.getElementById("pos2JobTypeModal");
    if (!modalEl) return;

    clearPos2ModalValidationError();

    if (options.preservePendingSelection && pendingSelectedJtId && findJobTypeNodeById(jobTypeTree, pendingSelectedJtId)) {
      activeParentJtId = pendingSelectedJtId;
    } else if (activeJobType && activeJobType.id && findJobTypeNodeById(jobTypeTree, activeJobType.id)) {
      pendingSelectedJtId = Number(activeJobType.id);
      activeParentJtId = pendingSelectedJtId;
    } else {
      activeParentJtId = null;
      pendingSelectedJtId = null;
    }

    renderJobTypeModalUI();
    syncPos2ModalCustomerInput();
    hidePos2ModalOrderResults();

    const modalInstance = bootstrap.Modal.getOrCreateInstance(modalEl, {
      backdrop: "static",
      keyboard: false,
    });
    modalInstance.show();
  }

  function updateActiveJobTypeUI(jt, breadcrumb) {
    activeJobType = jt || null;
    activeBreadcrumb = Array.isArray(breadcrumb) ? breadcrumb : [];

    $("#pos2_active_job_type_id").val(activeJobType ? activeJobType.id : "");

    const $barName = $("#pos2_active_job_type_breadcrumb");
    const $barCount = $("#pos2_active_job_type_count");
    const $barBtnLabel = $("#pos2_change_job_type_label");
    const $cartChipText = $("#pos2_cart_job_type_text");
    const $cartCount = $("#pos2_cart_service_count");

    if (activeJobType) {
      const crumbText = formatBreadcrumbText(activeBreadcrumb, activeJobType.name);
      $barName.text(crumbText);
      const cnt = Number(activeJobType.pricedCount) || 0;
      const cntLabel = `${cnt} ${cnt === 1 ? "item" : "items"}`;
      $barCount.text(cntLabel).removeClass("d-none");
      $barBtnLabel.text("Change Service");
      if ($cartChipText.length) {
        $cartChipText.text(crumbText);
      }
      if ($cartCount.length) {
        $cartCount.text(cntLabel).removeClass("d-none");
      }
    } else {
      $barName.text("No Service Selected");
      $barCount.addClass("d-none");
      $barBtnLabel.text("Select Service");
      if ($cartChipText.length) {
        $cartChipText.text("No Service Selected");
      }
      if ($cartCount.length) {
        $cartCount.addClass("d-none");
      }
    }
  }

  function renderSubTypeFilterPills(subTypeFilters, hasSubTypeItems, totalCount) {
    const $bar = $("#pos2_subtype_filter_bar");
    if (!$bar.length) {
      window.selectedPos2JobTypeFilter = "all";
      return;
    }

    const list = Array.isArray(subTypeFilters) ? subTypeFilters : [];
    if (!hasSubTypeItems || list.length === 0) {
      window.selectedPos2JobTypeFilter = "all";
      $bar.html("").addClass("d-none");
      return;
    }

    const defaultFilterId = String(list[0].id);
    window.selectedPos2JobTypeFilter = defaultFilterId;

    const parts = [];
    list.forEach(function (flt, idx) {
      const isFirst = idx === 0;
      const cls = isFirst ? "btn-primary fw-semibold active" : "btn-outline-secondary";
      parts.push(
        `<button type="button" class="btn btn-xs ${cls} rounded-pill pos2-subtype-filter-pill" data-jt-filter="${Number(flt.id)}">${escapeHtml(flt.name)} (${Number(flt.count) || 0})</button>`
      );
    });
    parts.push(
      `<button type="button" class="btn btn-xs btn-outline-secondary rounded-pill pos2-subtype-filter-pill" data-jt-filter="all">All (${Number(totalCount) || 0})</button>`
    );
    $bar.html(parts.join("")).removeClass("d-none");
  }

  function renderPricedServicesGrid(services, posImageSize, subTypeFilters, hasSubTypeItems) {
    const $grid = $("#pos_service");
    const activeSize = posImageSize || $("#pos_image_size").val() || "medium";
    $("#pos_image_size").val(activeSize);
    $grid
      .removeClass("pos-img-size-small pos-img-size-medium pos-img-size-large")
      .addClass("pos-img-size-" + activeSize)
      .html("");

    renderSubTypeFilterPills(subTypeFilters, hasSubTypeItems, Array.isArray(services) ? services.length : 0);

    if (!Array.isArray(services) || services.length === 0) {
      const jtName = activeJobType && activeJobType.name ? escapeHtml(activeJobType.name) : "this service";
      const jtId = activeJobType && activeJobType.id ? Number(activeJobType.id) : 0;
      const configPriceBtn = jtId > 0
        ? `<a href="/job-types/${jtId}/prices" class="btn btn-sm btn-primary rounded-pill px-3"><i class="fa fa-dollar-sign me-1"></i>Configure Item Prices</a>`
        : "";
      $grid.html(
        '<div class="p-4 text-center w-100 text-muted" style="grid-column: 1 / -1;">' +
          '<i class="fa fa-box-open fa-2x opacity-50 mb-2 d-block"></i>' +
          `<div class="fw-semibold mb-1">No priced service items available for ${jtName}</div>` +
          '<small class="d-block text-muted mb-3">Set item prices for this service or choose another service to continue.</small>' +
          '<div class="d-flex align-items-center justify-content-center flex-wrap gap-2">' +
            configPriceBtn +
            '<button type="button" class="btn btn-sm btn-outline-secondary rounded-pill px-3" id="btn_pos2_empty_change_jt"><i class="fa fa-exchange-alt me-1"></i>Change Service</button>' +
          '</div>' +
        "</div>"
      );
      return;
    }

    const fragment = [];
    const fallbackJtId = activeJobType && activeJobType.id ? Number(activeJobType.id) : 0;
    for (const svc of services) {
      const priceNum = Number(svc.job_item_price || 0);
      const priceLabel = formatCurrency(priceNum);
      const itemJtId = Number(svc.item_job_type_id || fallbackJtId);
      const itemJtName = String(svc.item_job_type_name || "").trim();
      const isSubTypeItem = Boolean(svc.is_sub_type);
      const pcsBadge =
        svc.no_of_items && parseInt(svc.no_of_items, 10) > 1
          ? `<span class="position-absolute top-0 end-0 badge bg-primary text-white m-1 rounded-pill shadow-sm" style="z-index: 2; font-size: 0.7rem;">${parseInt(svc.no_of_items, 10)} Pcs</span>`
          : "";
      const subTypeTagHtml =
        isSubTypeItem && itemJtName
          ? `<span class="badge bg-info-subtle text-info rounded-pill pos2-subtype-tag text-truncate" title="${escapeHtml(itemJtName)}">${escapeHtml(itemJtName)}</span>`
          : "";
      const imgUrl =
        svc.pos_image_url || `/uploads/${encodeURIComponent(activeSize)}/${encodeURIComponent(svc.image || "")}`;

      fragment.push(
        `<a href="javascript:void(0)" class="pos-service-item pos2-direct-service text-decoration-none" ` +
          `data-name="${escapeHtml((svc.name || "").toLowerCase())}" ` +
          `data-id="${svc.id}" ` +
          `data-job-type-id="${itemJtId}" ` +
          `data-job-type-name="${escapeHtml(itemJtName.toLowerCase())}" ` +
          `data-is-subtype="${isSubTypeItem ? "1" : "0"}" ` +
          `data-job-price="${priceNum.toFixed(2)}">` +
          `<div class="card h-100 mb-0 shadow-sm border rounded-3 text-center overflow-hidden pos-service-card position-relative">` +
          pcsBadge +
          `<span class="pos2-card-price-badge">${escapeHtml(priceLabel)}</span>` +
          `<div class="ratio ratio-1x1 bg-light position-relative">` +
          `<img src="${escapeHtml(imgUrl)}" loading="lazy" decoding="async" class="card-img-top w-100 h-100 pos-service-img" onerror="this.style.display='none'; this.nextElementSibling.classList.remove('d-none'); this.nextElementSibling.classList.add('d-flex');" alt="${escapeHtml(svc.name)}">` +
          `<div class="pos-service-fallback-icon position-absolute top-0 start-0 w-100 h-100 align-items-center justify-content-center text-primary fs-3 d-none"><i class="fa fa-tshirt"></i></div>` +
          `</div>` +
          `<div class="card-body d-flex flex-column align-items-center justify-content-center gap-1">` +
          `<h6 class="card-title m-0 fw-bold fs-7 pos-service-name" title="${escapeHtml(svc.name)}">${escapeHtml(svc.name)}</h6>` +
          subTypeTagHtml +
          `</div>` +
          `</div>` +
        `</a>`
      );
    }

    $grid.html(fragment.join(""));
    $("#service_pos_search").val("");
    $("#pos_search_clear").hide();
    if (typeof window.filterPosServices === "function") {
      window.filterPosServices();
    }
    if (typeof window.refreshPosMobileCartSearchDropdown === "function") {
      window.refreshPosMobileCartSearchDropdown();
    }
  }

  function syncCartDisplay(cart, cartservice, loginas) {
    if (!cart) return;

    $("#POS_gross_total").html((Number(cart.gross_total) || 0).toFixed(2));
    $("#POS_sub_total").html((Number(cart.sub_total) || 0).toFixed(2));
    $("#POS_addon_total").html((Number(cart.addon_price) || 0).toFixed(2));
    $("#POS_coupon_total").html((Number(cart.coupon_discount) || 0).toFixed(2));
    $("#POS_tax_total").html((Number(cart.tax_amount) || 0).toFixed(2));
    if ($("#POS_balance").length) {
      const bal = cart.balance !== undefined ? cart.balance : cart.balance_amount;
      $("#POS_balance").html((Number(bal) || 0).toFixed(2));
    }

    const list = Array.isArray(cartservice) ? cartservice : [];
    const $tbody = $("#POS_service_added_list");
    $tbody.html("");

    if (list.length > 0) {
      $("#pos_cart_main_table").removeClass("d-none");
      $("#pos_empty_cart_indicator").addClass("d-none");
      $.each(list, function (index, value) {
        if (typeof window.renderPosCartRowHTML === "function") {
          $tbody.append(window.renderPosCartRowHTML(value, isEditOrderMode, editOrderId, loginas));
        }
      });
      if (loginas == 0 || $("#can_override_pos_price_discount").val() === "0") {
        $("input[name=service_type_price]").prop("readonly", true);
      }
    } else {
      $("#pos_cart_main_table").addClass("d-none");
      $("#pos_empty_cart_indicator").removeClass("d-none");
    }

    $("#posMobileCartBadge").text(list.length);

    if (typeof window.poscurrency === "function") {
      window.poscurrency();
    }
  }

  let isSelectingService = false;

  function confirmSelectedJobType(clearCartFlag, $clickedTile) {
    if (!pendingSelectedJtId || isSelectingService) return;
    isSelectingService = true;

    const $allTiles = $("#pos2ParentSliderTrack .pos2-jt-parent-tile");
    const $confirmBtn = $("#btnPos2ConfirmJobType");
    $allTiles.addClass("is-loading");
    if ($clickedTile && $clickedTile.length) {
      $clickedTile.addClass("is-selected");
    }
    if ($confirmBtn.length) {
      $confirmBtn.prop("disabled", true).html('<i class="fa fa-spinner fa-spin me-1"></i><span>Loading...</span>');
    }

    const selectPayload = {
      job_type_id: pendingSelectedJtId,
      clear_cart: isEditOrderMode ? false : Boolean(clearCartFlag),
    };
    if (isEditOrderMode && editOrderId) {
      selectPayload.order_id = editOrderId;
    }

    $.ajax({
      type: "POST",
      url: baseUrl + "/pos-2/select-job-type",
      contentType: "application/json",
      data: JSON.stringify(selectPayload),
      dataType: "json",
      success: function (res) {
        if (res && res.success) {
          updateActiveJobTypeUI(res.activeJobType, res.breadcrumb);
          renderPricedServicesGrid(res.service_list, res.pos_image_size, res.subTypeFilters, res.hasSubTypeItems);
          if (res.cartCleared && res.cart) {
            syncCartDisplay(res.cart, res.cartservice || [], res.loginas);
            if (typeof window.syncPosAddonsUI === "function") {
              window.syncPosAddonsUI("0", 0, []);
            }
          }
          pendingSwitchClearCart = false;
          clearPos2ModalValidationError();
          const modalEl = document.getElementById("pos2JobTypeModal");
          if (modalEl) {
            const inst = bootstrap.Modal.getInstance(modalEl);
            if (inst) {
              inst.hide();
            } else {
              $(modalEl).modal("hide");
            }
          }
        } else {
          if (typeof toastr !== "undefined") {
            toastr.error((res && res.message) || "Failed to load Service items.");
          }
        }
      },
      error: function (xhr) {
        const resp = xhr && xhr.responseJSON ? xhr.responseJSON : {};
        if (xhr && xhr.status === 409 && resp.requiresClear) {
          const pickerEl = document.getElementById("pos2JobTypeModal");
          if (pickerEl) {
            const inst = bootstrap.Modal.getInstance(pickerEl);
            if (inst) inst.hide();
          }
          $("#pos2SwitchCurrentJtName").text(
            formatBreadcrumbText(activeBreadcrumb, activeJobType ? activeJobType.name : "current Service")
          );
          const confirmEl = document.getElementById("pos2SwitchJobTypeConfirmModal");
          if (confirmEl) {
            bootstrap.Modal.getOrCreateInstance(confirmEl).show();
          }
          return;
        }
        if (typeof toastr !== "undefined") {
          toastr.error(resp.message || "Error selecting Service.");
        }
      },
      complete: function () {
        isSelectingService = false;
        $allTiles.removeClass("is-loading");
        if ($confirmBtn.length) {
          $confirmBtn.html('<i class="fa fa-check-circle me-1"></i><span>Confirm</span>');
        }
        updateJobTypeConfirmButton();
      },
    });
  }

  function loadStoreContextForPos2(storeId) {
    if (!storeId || storeId === "0") return;

    clearPos2ModalValidationError();
    activeParentJtId = null;
    pendingSelectedJtId = null;
    updateJobTypeConfirmButton();

    $("#pos2ParentSliderTrack").html(
      '<div class="text-center py-4 text-muted w-100">' +
        '<div class="spinner-border spinner-border-sm text-primary me-2" role="status"></div>' +
        "<span>Loading store job types...</span>" +
      "</div>"
    );

    $.ajax({
      type: "GET",
      url: baseUrl + "/admin/clearcart",
      dataType: "json",
      complete: function () {
        $.ajax({
          type: "GET",
          url: baseUrl + "/admin/customerlist/" + encodeURIComponent(storeId),
          dataType: "json",
          success: function (res) {
            window.POS_CUSTOMER_LIST = res.customerList || [];
            $("#single-select").prop("disabled", false);
            if (!res.customerList || res.customerList.length < 1) {
              $("#single-select").html(
                '<option value="0" selected disabled>No Customers Registered in Selected Store</option>'
              );
            } else {
              $("#single-select").html(
                '<option value="0" selected disabled>Select Customer *</option>'
              );
            }
            $.each(res.customerList || [], function (index, value) {
              const extra = value.number || value.store_name || "";
              const extraText = extra ? " (" + extra + ")" : "";
              $("#single-select").append(
                '<option value="' +
                  value.id +
                  '" data-customer-type="' +
                  (value.customer_type || "Counter • Counter") +
                  '" data-address="' +
                  (value.address || "") +
                  '" data-city="' +
                  (value.city || "") +
                  '" data-state="' +
                  (value.state || "") +
                  '" data-zipcode="' +
                  (value.zipcode || "") +
                  '">' +
                  escapeHtml(value.name + extraText) +
                  "</option>"
              );
            });
            $("#single-select").val("0");
            if (typeof window.syncPosCustomerDisplay === "function") {
              window.syncPosCustomerDisplay("0");
            }
            syncPos2ModalCustomerInput();
            $("#btnPos2JobTypeModalClose").addClass("d-none");
            $("#coupon_storlist_update").val(storeId);
            $.ajax({
              type: "GET",
              url: baseUrl + "/admin/newcustomerid/0",
              dataType: "json",
            });
          },
        });

        $.ajax({
          type: "GET",
          url: baseUrl + "/admin/addonlist/" + encodeURIComponent(storeId),
          dataType: "json",
          success: function (res) {
            if (res && res.cart) {
              syncCartDisplay(res.cart, [], 1);
              $("#POS_tax_percent").html("TAX (" + (res.cart.tax || 0) + " %):");
            }
            if (res && res.override_rate_percent !== undefined) {
              $("#pos_override_rate_percent").val(res.override_rate_percent);
            }
            if (res && res.show_pos_addon_total !== undefined && typeof window.applyPosAddonTotalVisibility === "function") {
              window.applyPosAddonTotalVisibility(res.show_pos_addon_total);
            }
            if (Array.isArray(res && res.addon_list)) {
              const $addonsBox = $("#POS_addons");
              if (res.addon_list.length < 1) {
                $addonsBox.html(
                  '<div class="p-3 text-center w-100"><h5 class="text-danger">No Addons Available</h5></div>'
                );
              } else {
                const sym = $('input[name="sym"]').val() || "$";
                let addonHtml = "";
                res.addon_list.forEach(function (ad) {
                  const p = (Number(ad.price) || 0).toFixed(2);
                  addonHtml +=
                    '<div class="col-md-6">' +
                    `<div class="card h-100 border p-2 mb-0 d-flex flex-row align-items-center justify-content-between rounded-3 addon-clickable pos-addon-modal-card" data-id="${ad.id}">` +
                    `<label class="d-flex align-items-center gap-2 mb-0 flex-grow-1 cursor-pointer" for="update_customer_read_${ad.id}" role="button">` +
                    `<input class="form-check-input m-0 pos-addon-checkbox" type="checkbox" name="addon" id="update_customer_read_${ad.id}" value="${ad.id}" data-addon-name="${escapeHtml(ad.addon)}" data-default-price="${p}">` +
                    '<div>' +
                    `<h6 class="mb-0 fw-semibold text-dark">${escapeHtml(ad.addon)}</h6>` +
                    `<small class="text-muted">Default: ${escapeHtml(sym)}${p} / pc</small>` +
                    '</div>' +
                    '</label>' +
                    '<div class="d-flex align-items-center ms-2 flex-shrink-0">' +
                    '<div class="pos-stepper pos-stepper-addon">' +
                    '<button type="button" class="pos-stepper-btn pos-stepper-btn-minus" tabindex="-1" aria-label="Decrease addon amount"></button>' +
                    `<input type="number" class="pos-stepper-input pos-modal-addon-price" name="addon_price_${ad.id}" id="pos_addon_price_${ad.id}" data-addon-id="${ad.id}" data-default-price="${p}" value="${p}" min="0" step="0.25" title="Unit Addon Amount">` +
                    '<button type="button" class="pos-stepper-btn pos-stepper-btn-plus" tabindex="-1" aria-label="Increase addon amount"></button>' +
                    '</div>' +
                    '</div>' +
                    '</div>' +
                    '</div>';
                });
                $addonsBox.html(addonHtml);
              }
            }
          },
        });

        $.ajax({
          type: "GET",
          url: baseUrl + "/pos-2/job-types/" + encodeURIComponent(storeId),
          dataType: "json",
          success: function (res) {
            jobTypeTree = res && Array.isArray(res.jobTypeTree) ? res.jobTypeTree : [];
            updateActiveJobTypeUI(null, []);
            renderSubTypeFilterPills([], false, 0);
            $("#pos_service").html(
              '<div class="p-4 text-center w-100 text-muted">' +
                '<i class="fa fa-sitemap fa-2x opacity-50 mb-2 d-block"></i>' +
                '<div class="fw-semibold">Select a Job Type to load priced services.</div>' +
              "</div>"
            );
            activeParentJtId = null;
            pendingSelectedJtId = null;
            renderJobTypeModalUI();
            const modalEl = document.getElementById("pos2JobTypeModal");
            if (modalEl && !modalEl.classList.contains("show")) {
              openJobTypeModal(false);
            }
          },
          error: function () {
            $("#pos2ParentSliderTrack").html(
              '<div class="text-center py-4 text-danger w-100">Failed to load job types for this store.</div>'
            );
          },
        });
      },
    });
  }

  // =========================================================================
  // Event Bindings
  // =========================================================================

  function validateAndConfirmJobTypeModal($clickedTile) {
    const isStoreUnselected =
      $("#pos_store_id").length > 0 &&
      (!$("#pos_store_id").val() || $("#pos_store_id").val() === "0") &&
      (!$("#pos_staff_store_id").val() || $("#pos_staff_store_id").val() === "0");

    if (isStoreUnselected) {
      showPos2ModalValidationError("Please select a store first.");
      return;
    }

    const hasService = Boolean(
      pendingSelectedJtId && findJobTypeNodeById(jobTypeTree, pendingSelectedJtId)
    );
    const hasCustomer = hasSelectedCustomer();

    if (!isEditOrderMode && !isCustomerLogin && !hasCustomer && !hasService) {
      showPos2ModalValidationError("Please select both a customer and a service to continue.", {
        highlightCustomer: true,
        highlightService: true,
      });
      return;
    }

    if (!isEditOrderMode && !isCustomerLogin && !hasCustomer) {
      showPos2ModalValidationError("Please select a customer before confirming.", {
        highlightCustomer: true,
      });
      return;
    }

    if (!hasService) {
      showPos2ModalValidationError("Please select a service before confirming.", {
        highlightService: true,
      });
      return;
    }

    clearPos2ModalValidationError();
    const $targetTile =
      $clickedTile && $clickedTile.length
        ? $clickedTile
        : $('#pos2ParentSliderTrack .pos2-jt-parent-tile[data-jt-id="' + pendingSelectedJtId + '"]');
    confirmSelectedJobType(pendingSwitchClearCart, $targetTile);
  }

  // Single-Click Parent Service Card -> highlight selection
  $(document).on("click", ".pos2-jt-parent-tile:not(.is-disabled)", function () {
    const $tile = $(this);
    const parentId = Number($tile.attr("data-jt-id"));
    if (!parentId) return;
    activeParentJtId = parentId;
    pendingSelectedJtId = parentId;
    $("#pos2ParentSliderTrack .pos2-jt-parent-tile")
      .removeClass("is-selected")
      .attr("aria-selected", "false");
    $tile.addClass("is-selected").attr("aria-selected", "true");
    $("#pos2ParentSection").removeClass("border border-danger rounded p-2");
    if (hasSelectedCustomer()) {
      clearPos2ModalValidationError();
    }
    updateJobTypeConfirmButton();
  });

  // Double-Click Parent Service Card -> quick-confirm (validates customer + service)
  $(document).on("dblclick", ".pos2-jt-parent-tile:not(.is-disabled)", function () {
    const $tile = $(this);
    const parentId = Number($tile.attr("data-jt-id"));
    if (!parentId) return;
    activeParentJtId = parentId;
    pendingSelectedJtId = parentId;
    $("#pos2ParentSliderTrack .pos2-jt-parent-tile")
      .removeClass("is-selected")
      .attr("aria-selected", "false");
    $tile.addClass("is-selected").attr("aria-selected", "true");
    updateJobTypeConfirmButton();
    validateAndConfirmJobTypeModal($tile);
  });

  // Confirm Button Click -> requires both Customer and Service, otherwise shows error
  $(document).on("click", "#btnPos2ConfirmJobType", function (e) {
    e.preventDefault();
    validateAndConfirmJobTypeModal(null);
  });

  // Change / Select Service Button on POS-2 Screen
  $(document).on("click", "#btn_pos2_change_job_type, #pos2_cart_job_type_pill, #btn_pos2_empty_change_jt", function () {
    const hasItems = getActiveCartRowCount() > 0;
    if (!isEditOrderMode && hasItems && activeJobType) {
      $("#pos2SwitchCurrentJtName").text(formatBreadcrumbText(activeBreadcrumb, activeJobType.name));
      const confirmEl = document.getElementById("pos2SwitchJobTypeConfirmModal");
      if (confirmEl) {
        bootstrap.Modal.getOrCreateInstance(confirmEl).show();
      }
    } else {
      pendingSwitchClearCart = false;
      openJobTypeModal(Boolean(activeJobType));
    }
  });

  // Confirm Clearing Cart Before Switching Job Type
  $(document).on("click", "#btnPos2ConfirmClearAndSwitch", function () {
    const confirmEl = document.getElementById("pos2SwitchJobTypeConfirmModal");
    if (confirmEl) {
      const inst = bootstrap.Modal.getInstance(confirmEl);
      if (inst) inst.hide();
    }
    pendingSwitchClearCart = true;
    setTimeout(function () {
      openJobTypeModal(true);
    }, 220);
  });

  // Store Selector Sync (Master Admin): inside modal <-> topbar
  $(document).on("change", "#pos2ModalStoreSelect", function () {
    const val = $(this).val();
    if (!val || val === "0") return;
    const $topSelect = $("#pos_store_id");
    if ($topSelect.length && String($topSelect.val()) !== String(val)) {
      $topSelect.val(val);
      if ($topSelect.hasClass("default-select") && typeof $topSelect.selectpicker === "function") {
        $topSelect.selectpicker("refresh");
      }
    }
    const $mobStore = $("#pos_mobile_store_select");
    if ($mobStore.length && String($mobStore.val()) !== String(val)) {
      $mobStore.val(val);
    }
    const selOptText = $(this).find("option:selected").text().trim();
    if (selOptText) {
      $("#posMobileHeaderStoreName").text(selOptText).removeClass("d-none");
    }
    loadStoreContextForPos2(val);
  });

  $("body").on("change", "#pos_store_id", function () {
    const val = $(this).val();
    if (!val || val === "0") return;
    const $modalSelect = $("#pos2ModalStoreSelect");
    if ($modalSelect.length && String($modalSelect.val()) !== String(val)) {
      $modalSelect.val(val);
    }
    const $mobStore = $("#pos_mobile_store_select");
    if ($mobStore.length && String($mobStore.val()) !== String(val)) {
      $mobStore.val(val);
    }
    const selOptText = $(this).find("option:selected").text().trim();
    if (selOptText) {
      $("#posMobileHeaderStoreName").text(selOptText).removeClass("d-none");
    }
    loadStoreContextForPos2(val);
    hidePos2ModalOrderResults();
    setTimeout(syncPos2ModalCustomerInput, 350);
  });

  // Open Customer Search / Add Customer Modal directly from POS-2 Select Service Modal
  function launchCustomerModalFromJobType(targetModal) {
    const $select = $("#single-select");
    const isStoreUnselected =
      $("#pos_store_id").length > 0 &&
      (!$("#pos_store_id").val() || $("#pos_store_id").val() === "0") &&
      (!$("#pos_staff_store_id").val() || $("#pos_staff_store_id").val() === "0");

    if ($select.prop("disabled") || isStoreUnselected) {
      if (typeof toastr !== "undefined") {
        toastr.warning("Please select a store first.");
      }
      return;
    }

    hidePos2ModalOrderResults();
    clearPos2ModalValidationError();
    const jtModalEl = document.getElementById("pos2JobTypeModal");
    reopenJobTypeModalAfterCustomer = true;
    reopenJobTypeAllowDismiss = Boolean(isOrderSetupComplete());

    const launchTarget = function () {
      if (targetModal === "add") {
        const addEl = document.getElementById("addcustomer");
        if (addEl && typeof bootstrap !== "undefined" && bootstrap.Modal) {
          bootstrap.Modal.getOrCreateInstance(addEl).show();
        } else {
          $("#addcustomer").modal("show");
        }
        return;
      }
      if (typeof window.openPosCustomerSelectModal === "function") {
        window.openPosCustomerSelectModal();
      } else {
        $("#pos_customer_select_modal").modal("show");
      }
    };

    if (jtModalEl && $(jtModalEl).hasClass("show")) {
      $(jtModalEl).one("hidden.bs.modal", function () {
        launchTarget();
      });
      const inst = typeof bootstrap !== "undefined" && bootstrap.Modal ? bootstrap.Modal.getInstance(jtModalEl) : null;
      if (inst) {
        inst.hide();
      } else {
        $(jtModalEl).modal("hide");
      }
    } else {
      launchTarget();
    }
  }

  $(document).on("click", "#pos2_modal_customer_trigger_box, #pos2_modal_customer_display_input", function (e) {
    if (isEditOrderMode) return;
    if ($(e.target).closest("#btnPos2ModalClearCustomer").length) return;
    e.preventDefault();
    launchCustomerModalFromJobType("select");
  });

  $(document).on("keydown", "#pos2_modal_customer_trigger_box, #pos2_modal_customer_display_input", function (e) {
    if (isEditOrderMode) return;
    if ($(e.target).closest("#btnPos2ModalClearCustomer").length) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      launchCustomerModalFromJobType("select");
    }
  });

  $(document).on("click", "#btnPos2ModalClearCustomer", function (e) {
    e.preventDefault();
    e.stopPropagation();
    if (isEditOrderMode) return;

    const $select = $("#single-select");
    if ($select.length) {
      $select.val("0");
      if ($select[0] && String($select.val() || "0") !== "0") {
        $select[0].selectedIndex = 0;
      }
      $select.trigger("change");
    }

    if (typeof window.syncPosCustomerDisplayInput === "function") {
      window.syncPosCustomerDisplayInput("0");
    } else {
      $("#pos_customer_display_input").val("");
    }
    syncPos2ModalCustomerInput();
    // Customer is now unselected -> user cannot dismiss Select Service straight into POS
    $("#btnPos2JobTypeModalClose").addClass("d-none");

    // Persist customer_id = 0 in active tbl_cart so reload does not restore previous customer
    $.ajax({
      type: "GET",
      url: baseUrl + "/admin/newcustomerid/0",
      dataType: "json",
      success: function (res) {
        if (res && res.stats && typeof window.updatePosCustomerIntelligence === "function") {
          window.updatePosCustomerIntelligence(res.stats);
        }
        if (res && res.customer_type && typeof window.applyCustomerTypeToPos === "function") {
          window.applyCustomerTypeToPos(res.customer_type);
        }
      },
    });

    if (typeof toastr !== "undefined") {
      toastr.info("Customer selection cleared.");
    }
  });

  $(document).on("click", "#btnPos2ModalAddCustomer", function (e) {
    e.preventDefault();
    e.stopPropagation();
    launchCustomerModalFromJobType("add");
  });

  $("#pos_customer_select_modal").on("hidden.bs.modal", function () {
    syncPos2ModalCustomerInput();

    // If user clicked "+ New Customer" inside the Customer Selection modal, keep flag
    // so #addcustomer reopens Select Service modal once finished.
    if (window.__posCustomerSwitchingToAdd) {
      return;
    }

    if (reopenJobTypeModalAfterCustomer) {
      const allowDismiss = reopenJobTypeAllowDismiss || isOrderSetupComplete();
      reopenJobTypeModalAfterCustomer = false;
      openJobTypeModal(allowDismiss, { preservePendingSelection: true });
    }
  });

  $("#addcustomer").on("shown.bs.modal", function () {
    window.__posCustomerSwitchingToAdd = false;
  });

  $("#addcustomer").on("hidden.bs.modal", function () {
    window.__posCustomerSwitchingToAdd = false;
    syncPos2ModalCustomerInput();

    if ($("#pos_customer_select_modal").hasClass("show")) return;

    if (reopenJobTypeModalAfterCustomer) {
      const allowDismiss = reopenJobTypeAllowDismiss || isOrderSetupComplete();
      reopenJobTypeModalAfterCustomer = false;
      openJobTypeModal(allowDismiss, { preservePendingSelection: true });
    }
  });

  $(document).on("change", "#single-select", function () {
    syncPos2ModalCustomerInput();
    if (hasSelectedCustomer()) {
      $("#pos2_modal_customer_trigger_box").removeClass("border border-danger rounded");
    }
  });

  // Order Quick Search (POS-2 Cart Header + Select Service Modal Multi-Match Dropdown)
  let isSearchingOrderNo = false;
  let lastOrderSearchSource = "header";
  let reopenJobTypeModalAfterOrderNotFound = false;
  let reopenJobTypeAllowDismissAfterNotFound = false;
  let focusModalOrderSearchAfterReopen = false;
  let modalOrderSearchTimer = null;
  let modalOrderSearchReqSeq = 0;

  function getOrderStatusPillCls(statusName) {
    const s = String(statusName || "").toLowerCase();
    if (s.includes("deliver") && !s.includes("ready")) return "bg-success-subtle text-success";
    if (s.includes("ready")) return "bg-info-subtle text-info";
    if (s.includes("process") || s.includes("accept")) return "bg-primary-subtle text-primary";
    if (s.includes("cancel") || s.includes("return")) return "bg-danger-subtle text-danger";
    if (s.includes("draft")) return "bg-secondary-subtle text-secondary";
    return "bg-warning-subtle text-warning";
  }

  function renderPos2ModalOrderResults(orders, queryText) {
    const $menu = $("#pos2ModalOrderResultsMenu");
    if (!$menu.length) return;

    if (!Array.isArray(orders) || orders.length === 0) {
      hidePos2ModalOrderResults();
      return;
    }

    const headerHtml =
      '<div class="d-flex align-items-center justify-content-between px-2 py-1 border-bottom mb-1 small">' +
      '<span class="fw-semibold text-primary">' +
      orders.length +
      (orders.length === 1 ? " Matching Order" : " Matching Orders") +
      "</span>" +
      '<span class="text-muted fs-10">Click an order to open in WebPOS</span>' +
      "</div>";

    const itemsHtml = orders
      .map(function (ord) {
        const orderLabel = escapeHtml(ord.order_id || "#" + ord.id);
        const custName = escapeHtml(ord.customer_name || "Customer");
        const custPhone = ord.customer_phone ? escapeHtml(ord.customer_phone) : "";
        const orderDate = ord.order_date ? escapeHtml(ord.order_date) : "";
        const statusName = escapeHtml(ord.status_name || "Pending");
        const statusCls = getOrderStatusPillCls(ord.status_name);
        const totalText = escapeHtml(formatCurrency(ord.gross_total || 0));
        const href = escapeHtml(baseUrl + (ord.editUrl || "/admin/edit/" + ord.id));

        return (
          '<a href="' +
          href +
          '" class="dropdown-item rounded py-2 px-2 d-flex align-items-center justify-content-between gap-2 text-wrap">' +
          '<div class="min-w-0">' +
          '<div class="d-flex align-items-center gap-2 flex-wrap">' +
          '<span class="fw-bold text-primary">' +
          orderLabel +
          "</span>" +
          '<span class="badge ' +
          statusCls +
          ' border fs-10 fw-semibold">' +
          statusName +
          "</span>" +
          (orderDate ? '<small class="text-muted fs-10">' + orderDate + "</small>" : "") +
          "</div>" +
          '<div class="small fw-semibold text-truncate">' +
          custName +
          (custPhone ? ' <span class="text-muted fw-normal">(' + custPhone + ")</span>" : "") +
          "</div>" +
          "</div>" +
          '<div class="text-end flex-shrink-0">' +
          '<div class="fw-bold small">' +
          totalText +
          "</div>" +
          '<small class="text-primary fs-10"><i class="fa fa-external-link-alt me-1"></i>Open</small>' +
          "</div>" +
          "</a>"
        );
      })
      .join("");

    $menu.html(headerHtml + itemsHtml).addClass("show");
  }

  function showOrderNotFoundModal(searchedNo, source) {
    lastOrderSearchSource = source || "header";
    const isFromModal = lastOrderSearchSource === "modal";
    const $headerInput = $("#pos_order_id");
    const origOrderId = $headerInput.attr("data-original-order-id") || "";
    $("#pos2OrderNotFoundNumber").text(searchedNo || "");
    $("#pos2OrderNotFoundOriginal").text(origOrderId || "—");
    $("#btnPos2RestoreOrderNo").toggleClass("d-none", isFromModal);
    hidePos2ModalOrderResults();

    const openNotFound = function () {
      const modalEl = document.getElementById("pos2OrderNotFoundModal");
      if (modalEl && typeof bootstrap !== "undefined" && bootstrap.Modal) {
        bootstrap.Modal.getOrCreateInstance(modalEl).show();
      } else if (modalEl) {
        $("#pos2OrderNotFoundModal").modal("show");
      }
    };

    const jtModalEl = document.getElementById("pos2JobTypeModal");
    if (isFromModal && jtModalEl && $(jtModalEl).hasClass("show")) {
      reopenJobTypeModalAfterOrderNotFound = true;
      reopenJobTypeAllowDismissAfterNotFound = Boolean(activeJobType && activeJobType.id);
      $(jtModalEl).one("hidden.bs.modal", function () {
        openNotFound();
      });
      const jtInst = typeof bootstrap !== "undefined" && bootstrap.Modal ? bootstrap.Modal.getInstance(jtModalEl) : null;
      if (jtInst) {
        jtInst.hide();
      } else {
        $(jtModalEl).modal("hide");
      }
      return;
    }

    reopenJobTypeModalAfterOrderNotFound = false;
    openNotFound();
  }

  function searchAndOpenPosOrder(options) {
    const opts = options || {};
    const source = opts.source === "modal" ? "modal" : "header";
    const isLive = Boolean(opts.live);

    if (!isLive && isSearchingOrderNo) return;

    const $input = source === "modal" ? $("#pos2ModalOrderSearchInput") : $("#pos_order_id");
    const $btn = source === "modal" ? $("#btnPos2ModalOrderSearch") : $("#btn_pos_search_order");
    const rawVal = String($input.val() || "").trim();
    const cleanVal = rawVal.replace(/^#+/, "").trim();

    if (!cleanVal) {
      if (source === "modal") hidePos2ModalOrderResults();
      if (!isLive) {
        if (typeof toastr !== "undefined") {
          toastr.warning(
            source === "modal"
              ? "Please enter an order number, customer name, or phone number."
              : "Please enter an order number to search."
          );
        }
        $input.trigger("focus");
      }
      return;
    }

    const modalStoreVal = $("#pos2ModalStoreSelect").length ? String($("#pos2ModalStoreSelect").val() || "") : "";
    const activeStoreId =
      source === "modal" && modalStoreVal && modalStoreVal !== "0"
        ? modalStoreVal
        : $("#pos_store_id").val() || $("#pos_staff_store_id").val() || "";

    const reqSeq = ++modalOrderSearchReqSeq;
    const origBtnHtml = $btn.html();
    if (!isLive) {
      isSearchingOrderNo = true;
      $btn.prop("disabled", true).html('<i class="fa fa-spinner fa-spin fs-11"></i>');
    }

    const queryData = {
      order_no: cleanVal,
      q: cleanVal,
      store_id: activeStoreId,
    };
    if (source === "modal") {
      queryData.mode = "multi";
    }

    $.ajax({
      type: "GET",
      url: baseUrl + "/pos-2/find-order",
      data: queryData,
      dataType: "json",
      success: function (res) {
        if (source === "modal" && isLive && reqSeq !== modalOrderSearchReqSeq) return;

        const orders = res && Array.isArray(res.orders) ? res.orders : res && res.order ? [res.order] : [];
        if (res && res.found && orders.length > 0) {
          if (source === "modal" && (orders.length > 1 || isLive)) {
            renderPos2ModalOrderResults(orders, cleanVal);
            return;
          }
          const targetOrd = orders[0];
          const targetUrl = (targetOrd && targetOrd.editUrl) || res.editUrl;
          if (targetUrl) {
            if (typeof toastr !== "undefined") {
              toastr.success("Order #" + (targetOrd?.order_id || cleanVal) + " found. Opening in WebPOS...");
            }
            window.location.href = baseUrl + targetUrl;
            return;
          }
        }

        if (isLive) {
          hidePos2ModalOrderResults();
          return;
        }
        showOrderNotFoundModal(cleanVal, source);
      },
      error: function (xhr) {
        if (isLive) {
          hidePos2ModalOrderResults();
          return;
        }
        if (xhr && xhr.responseJSON && xhr.responseJSON.found === false) {
          showOrderNotFoundModal(cleanVal, source);
        } else if (xhr && xhr.status === 404) {
          if (typeof toastr !== "undefined") {
            toastr.error("Order search route is not loaded on the running server. Please restart the Node server and try again.");
          }
        } else {
          const msg = (xhr && xhr.responseJSON && xhr.responseJSON.message) || "Unable to search order right now.";
          if (typeof toastr !== "undefined") toastr.error(msg);
        }
      },
      complete: function () {
        if (!isLive) {
          isSearchingOrderNo = false;
          $btn.prop("disabled", false).html(origBtnHtml);
        }
      },
    });
  }

  $(document).on("focus", "#pos_order_id", function () {
    if (!$(this).prop("readonly")) {
      this.select();
    }
  });

  $(document).on("click", "#btn_pos_search_order", function (e) {
    e.preventDefault();
    searchAndOpenPosOrder({ source: "header" });
  });

  $(document).on("keydown", "#pos_order_id", function (e) {
    if (e.key === "Enter" && !$(this).prop("readonly")) {
      e.preventDefault();
      searchAndOpenPosOrder({ source: "header" });
    }
  });

  $(document).on("click", "#btnPos2ModalOrderSearch", function (e) {
    e.preventDefault();
    if (modalOrderSearchTimer) clearTimeout(modalOrderSearchTimer);
    searchAndOpenPosOrder({ source: "modal", live: false });
  });

  $(document).on("keydown", "#pos2ModalOrderSearchInput", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (modalOrderSearchTimer) clearTimeout(modalOrderSearchTimer);
      searchAndOpenPosOrder({ source: "modal", live: false });
    } else if (e.key === "Escape") {
      hidePos2ModalOrderResults();
    }
  });

  $(document).on("input", "#pos2ModalOrderSearchInput", function () {
    if (modalOrderSearchTimer) clearTimeout(modalOrderSearchTimer);
    const val = String($(this).val() || "").trim();
    if (val.length < 2) {
      hidePos2ModalOrderResults();
      return;
    }
    modalOrderSearchTimer = setTimeout(function () {
      searchAndOpenPosOrder({ source: "modal", live: true });
    }, 320);
  });

  $(document).on("click", function (e) {
    if (!$(e.target).closest("#pos2ModalOrderSearchWrap").length) {
      hidePos2ModalOrderResults();
    }
  });

  $(document).on("click", "#btnPos2RestoreOrderNo", function () {
    const $input = $("#pos_order_id");
    const origOrderId = $input.attr("data-original-order-id");
    if (origOrderId !== undefined) {
      $input.val(origOrderId);
    }
  });

  $(document).on("click", "#btnPos2RetryOrderSearch", function () {
    if (lastOrderSearchSource === "modal") {
      focusModalOrderSearchAfterReopen = true;
      return;
    }
    setTimeout(function () {
      const $input = $("#pos_order_id");
      $input.trigger("focus");
      if ($input[0] && typeof $input[0].select === "function") {
        $input[0].select();
      }
    }, 180);
  });

  $("#pos2OrderNotFoundModal").on("hidden.bs.modal", function () {
    if (reopenJobTypeModalAfterOrderNotFound) {
      const allowDismiss = reopenJobTypeAllowDismissAfterNotFound;
      const shouldFocus = focusModalOrderSearchAfterReopen;
      reopenJobTypeModalAfterOrderNotFound = false;
      focusModalOrderSearchAfterReopen = false;

      const jtModalEl = document.getElementById("pos2JobTypeModal");
      if (shouldFocus && jtModalEl) {
        $(jtModalEl).one("shown.bs.modal", function () {
          const $modalInput = $("#pos2ModalOrderSearchInput");
          $modalInput.trigger("focus");
          if ($modalInput[0] && typeof $modalInput[0].select === "function") {
            $modalInput[0].select();
          }
        });
      }
      openJobTypeModal(allowDismiss, { preservePendingSelection: true });
      return;
    }

    // Restore original order number if left empty so active cart never submits blank order_id
    const $input = $("#pos_order_id");
    const origOrderId = $input.attr("data-original-order-id");
    if (origOrderId && !String($input.val() || "").trim()) {
      $input.val(origOrderId);
    }
  });

  // Sub-Type Quick Filter Pill Click
  $(document).on("click", ".pos2-subtype-filter-pill", function (e) {
    e.preventDefault();
    const filterVal = String($(this).attr("data-jt-filter") || "all");
    window.selectedPos2JobTypeFilter = filterVal;

    $(".pos2-subtype-filter-pill")
      .removeClass("btn-primary active fw-semibold")
      .addClass("btn-outline-secondary");
    $(this)
      .removeClass("btn-outline-secondary")
      .addClass("btn-primary active fw-semibold");

    if (typeof window.filterPosServices === "function") {
      window.filterPosServices();
    }
  });

  // Direct Single-Click Add to Cart (bypasses Service Type popup completely)
  $(document).on("click", "#pos_service .pos2-direct-service, #pos_service .pos-service-item", function (e) {
    e.preventDefault();
    e.stopPropagation();

    const $card = $(this).closest(".pos-service-item");
    const serviceId = Number($card.attr("data-id"));
    if (!serviceId) return;

    const cardJtId = Number($card.attr("data-job-type-id")) || 0;
    const currentJtId = cardJtId > 0
      ? cardJtId
      : Number($("#pos2_active_job_type_id").val() || (activeJobType && activeJobType.id) || 0);
    if (!currentJtId) {
      openJobTypeModal(false);
      return;
    }

    if (!isEditOrderMode && !hasSelectedCustomer()) {
      if (typeof toastr !== "undefined") {
        toastr.error("Please select both a customer and a service before starting an order.");
      }
      openJobTypeModal(false);
      return;
    }

    if (isAddingItem) return;
    isAddingItem = true;
    ensureBeepAudioContext();
    $card.addClass("pos2-service-adding");

    const addPayload = {
      service_id: serviceId,
      job_type_id: currentJtId,
    };
    if (isEditOrderMode && editOrderId) {
      addPayload.order_id = editOrderId;
    } else if (!isCustomerLogin) {
      addPayload.customer_id = Number(getSelectedCustomerIdVal()) || 0;
    }

    $.ajax({
      type: "POST",
      url: baseUrl + "/pos-2/direct-add",
      contentType: "application/json",
      data: JSON.stringify(addPayload),
      dataType: "json",
      success: function (res) {
        if (res && res.success) {
          syncCartDisplay(res.cart, res.cartservice, res.loginas);
          playPosCartBeep();
        } else {
          if (typeof toastr !== "undefined") {
            toastr.error((res && res.message) || "Could not add item to cart.");
          }
        }
      },
      error: function (xhr) {
        const resp = xhr && xhr.responseJSON ? xhr.responseJSON : {};
        const msg = resp.message || "Error adding service item.";
        if (typeof toastr !== "undefined") {
          toastr.error(msg);
        }
        if (resp.requiresJobType || resp.requiresCustomer) {
          openJobTypeModal(false);
        }
      },
      complete: function () {
        isAddingItem = false;
        setTimeout(function () {
          $card.removeClass("pos2-service-adding");
        }, 180);
      },
    });
  });

  // Sync initial active sub-type filter pill & enforce Job Type + Customer setup on fresh POS-2 load
  $(document).ready(function () {
    const $activePill = $("#pos2_subtype_filter_bar .pos2-subtype-filter-pill.active").first();
    if ($activePill.length) {
      window.selectedPos2JobTypeFilter = String($activePill.attr("data-jt-filter") || "all");
      if (typeof window.filterPosServices === "function") {
        window.filterPosServices();
      }
    }
    if (bootstrapData.shouldOpenJobTypeModal) {
      openJobTypeModal(Boolean(isOrderSetupComplete()));
    }
  });
})();
