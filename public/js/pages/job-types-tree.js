(function (window, $) {
  "use strict";

  $(function () {
    var $treeRoot = $("#jobTypeTreeRoot");
    var canEdit = $treeRoot.attr("data-can-edit") === "1";
    var baseUrl = ($treeRoot.attr("data-base-url") || "/job-types").replace(/\/+$/, "");

    // =========================================================================
    // 1. Expand / Collapse Individual Tree Branches & Expand/Collapse All
    // =========================================================================
    $(document).on("click", ".jt-tree-toggle", function () {
      var $btn = $(this);
      var $item = $btn.closest(".jt-tree-item");
      var $childrenList = $item.children(".jt-tree-children");
      var isExpanded = $btn.attr("aria-expanded") === "true";

      if (isExpanded) {
        $btn.attr("aria-expanded", "false");
        $childrenList.addClass("d-none");
      } else {
        $btn.attr("aria-expanded", "true");
        $childrenList.removeClass("d-none");
      }
    });

    $("#btnExpandAllTree").on("click", function () {
      $("#jobTypeTreeRoot .jt-tree-children").removeClass("d-none");
      $("#jobTypeTreeRoot .jt-tree-toggle").attr("aria-expanded", "true");
    });

    $("#btnCollapseAllTree").on("click", function () {
      $("#jobTypeTreeRoot .jt-tree-children").addClass("d-none");
      $("#jobTypeTreeRoot .jt-tree-toggle").attr("aria-expanded", "false");
    });

    // =========================================================================
    // 2. Live Search & Status Filtering (preserves ancestor path + drag guard)
    // =========================================================================
    function isFilterActive() {
      var query = ($("#jobTypeSearch").val() || "").trim();
      var statusFilter = $("#jobTypeStatusFilter").val() || "all";
      return Boolean(query.length > 0 || statusFilter !== "all");
    }

    function syncDragHandleAvailability() {
      if (!canEdit) return;
      var filtered = isFilterActive();
      $("#jtFilterDragHint").toggleClass("d-none", !filtered);
      $("#jobTypeTreeRoot .jt-drag-handle")
        .toggleClass("jt-drag-disabled", filtered)
        .attr(
          "title",
          filtered
            ? "Clear search and status filters to reorder"
            : "Drag to reorder"
        );
    }

    function applyTreeFilter() {
      var query = ($("#jobTypeSearch").val() || "").trim().toLowerCase();
      var statusFilter = $("#jobTypeStatusFilter").val() || "all";
      var $rootList = $("#jobTypeTreeRoot > .jt-tree-list");
      syncDragHandleAvailability();
      if (!$rootList.length) return;

      var visibleRootCount = 0;

      function filterNode($li) {
        var name = String($li.attr("data-name") || "");
        var desc = String($li.attr("data-desc") || "");
        var status = String($li.attr("data-status") || "active");

        var matchesText = !query || name.includes(query) || desc.includes(query);
        var matchesStatus = statusFilter === "all" || status === statusFilter;
        var selfMatches = matchesText && matchesStatus;

        var anyChildVisible = false;
        var $childrenUl = $li.children(".jt-tree-children");
        if ($childrenUl.length) {
          $childrenUl.children(".jt-tree-item").each(function () {
            if (filterNode($(this))) {
              anyChildVisible = true;
            }
          });
        }

        var shouldShow = selfMatches || anyChildVisible;
        $li.toggleClass("d-none", !shouldShow);

        var $row = $li.children(".jt-tree-row");
        $row.toggleClass(
          "jt-match-highlight",
          Boolean((query || statusFilter !== "all") && selfMatches)
        );

        if (anyChildVisible && (query || statusFilter !== "all")) {
          $childrenUl.removeClass("d-none");
          $row.find(".jt-tree-toggle").attr("aria-expanded", "true");
        }

        return shouldShow;
      }

      $rootList.children(".jt-tree-item").each(function () {
        if (filterNode($(this))) visibleRootCount++;
      });

      $("#jtEmptyFilterState").toggleClass("d-none", visibleRootCount > 0);
    }

    var filterTimer = null;
    $("#jobTypeSearch").on("input", function () {
      clearTimeout(filterTimer);
      filterTimer = setTimeout(applyTreeFilter, 180);
    });
    $("#jobTypeStatusFilter").on("change", applyTreeFilter);

    $("#btnResetDefaultJtFilters").on("click", function () {
      $("#jobTypeSearch").val("");
      $("#jobTypeStatusFilter").val("all").trigger("change");
      applyTreeFilter();
    });

    // Store Filter Navigation (Master multi-store)
    $("#jobTypeStoreFilter").on("change", function () {
      var storeVal = $(this).val() || "all";
      if (storeVal === "all") {
        window.location.href = "/job-types";
      } else {
        window.location.href = "/job-types?store_id=" + encodeURIComponent(storeVal);
      }
    });

    // =========================================================================
    // 3. Inline Active / Inactive Status Switch (AJAX)
    // =========================================================================
    $(document).on("change", ".jt-status-toggle", function () {
      var checkbox = this;
      var $cb = $(checkbox);
      var id = $cb.attr("data-id");
      var nextStatus = checkbox.checked ? "active" : "inactive";
      var $item = $cb.closest(".jt-tree-item");
      var $badge = $cb.closest(".jt-tree-row").find(".jt-status-badge");

      $cb.prop("disabled", true);

      fetch(baseUrl + "/status/" + encodeURIComponent(id), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ status: nextStatus }),
      })
        .then(function (res) {
          return res.json();
        })
        .then(function (data) {
          $cb.prop("disabled", false);
          if (data && data.success) {
            var isAct = data.status === "active";
            $item.attr("data-status", data.status);
            $badge
              .text(isAct ? "Active" : "Inactive")
              .toggleClass("status-completed", isAct)
              .toggleClass("status-cancelled", !isAct);

            var activeTotal = $(
              '#jobTypeTreeRoot .jt-tree-item[data-status="active"]'
            ).length;
            var inactiveTotal = $(
              '#jobTypeTreeRoot .jt-tree-item[data-status="inactive"]'
            ).length;
            $("#jtStatActive").text(activeTotal);
            $("#jtStatInactive").text(inactiveTotal);

            if (typeof toastr !== "undefined") {
              toastr.success(
                "Job Type status updated to " + (isAct ? "Active" : "Inactive")
              );
            }
            applyTreeFilter();
          } else {
            checkbox.checked = !checkbox.checked;
            if (typeof toastr !== "undefined") {
              toastr.error((data && data.message) || "Failed to update status");
            }
          }
        })
        .catch(function () {
          $cb.prop("disabled", false);
          checkbox.checked = !checkbox.checked;
          if (typeof toastr !== "undefined") {
            toastr.error("Network error while updating status");
          }
        });
    });

    // =========================================================================
    // 4. Dual-Binding Delete Confirmation Modal + Form Guard (Rule I)
    // =========================================================================
    function populateDeleteModal(triggerEl) {
      var $btn = $(triggerEl).closest(
        '.btn-jt-delete, [data-bs-toggle="modal"], button'
      );
      var id = $btn.attr("data-id");
      var name = $btn.attr("data-name") || "#" + id;
      var descendants = parseInt($btn.attr("data-descendants"), 10) || 0;

      if (!id) return;

      $("#deleteJobTypeForm").attr(
        "action",
        baseUrl + "/delete/" + encodeURIComponent(id)
      );
      $("#deleteJobTypeModalName").text(name);

      if (descendants > 0) {
        var plural = descendants === 1 ? "sub-type" : "sub-types";
        $("#deleteJobTypeCascadeText").text(
          "Warning: This will also permanently delete " +
            descendants +
            " nested " +
            plural +
            ' under "' +
            name +
            '".'
        );
        $("#deleteJobTypeCascadeAlert").removeClass("d-none");
      } else {
        $("#deleteJobTypeCascadeAlert").addClass("d-none");
      }
    }

    $(document).on("click", ".btn-jt-delete", function () {
      populateDeleteModal(this);
    });

    $("#deleteJobTypeModal").on("show.bs.modal", function (e) {
      if (e.relatedTarget) {
        populateDeleteModal(e.relatedTarget);
      }
    });

    $("#deleteJobTypeForm").on("submit", function (e) {
      var action = $(this).attr("action");
      if (
        !action ||
        action === "" ||
        action.endsWith("/") ||
        action.includes("undefined")
      ) {
        e.preventDefault();
        alert(
          "Invalid delete destination: please close and re-open the confirmation dialog."
        );
        return false;
      }
    });

    // =========================================================================
    // 5. Drag-and-Drop Sibling Reordering & Move Position Modal
    // =========================================================================
    if (!canEdit || !$treeRoot.length) {
      return;
    }

    var treeRootEl = $treeRoot[0];
    var isSavingOrder = false;
    var draggedLi = null;
    var dragParentUl = null;
    var dragStoreId = "";
    var dragParentId = "";
    var currentDropTarget = null;
    var currentDropPosition = null; // "before" | "after"

    function getSameGroupSiblings(parentUl, storeId, parentId) {
      var result = [];
      if (!parentUl) return result;
      var children = parentUl.children;
      for (var i = 0; i < children.length; i++) {
        var el = children[i];
        if (
          el.classList.contains("jt-tree-item") &&
          String(el.getAttribute("data-store-id") || "") === String(storeId || "") &&
          String(el.getAttribute("data-parent-id") || "") === String(parentId || "")
        ) {
          result.push(el);
        }
      }
      return result;
    }

    function updateSequenceBadges(siblingElements, serverUpdates) {
      var seqById = null;
      if (Array.isArray(serverUpdates) && serverUpdates.length > 0) {
        seqById = Object.create(null);
        for (var j = 0; j < serverUpdates.length; j++) {
          seqById[String(serverUpdates[j].id)] = Number(serverUpdates[j].sequence_no);
        }
      }

      for (var i = 0; i < siblingElements.length; i++) {
        var li = siblingElements[i];
        var idStr = String(li.getAttribute("data-id") || "");
        var seq = seqById && seqById[idStr] ? seqById[idStr] : i + 1;
        li.setAttribute("data-seq", String(seq));
        var row = li.querySelector(":scope > .jt-tree-row");
        if (row) {
          var badge = row.querySelector(".jt-seq-badge");
          if (badge) {
            badge.textContent = String(seq);
            badge.setAttribute("data-seq", String(seq));
          }
        }
      }
    }

    /**
     * Reorders a contiguous group of sibling <li> elements inside `parentUl`
     * without disturbing other stores' items in Master "All Stores" view.
     */
    function applySiblingDomOrder(parentUl, orderedElements, anchorAfterGroup) {
      for (var i = 0; i < orderedElements.length; i++) {
        parentUl.insertBefore(orderedElements[i], anchorAfterGroup || null);
      }
    }

    function clearDropIndicators() {
      if (currentDropTarget) {
        currentDropTarget.classList.remove("jt-drop-before", "jt-drop-after");
        currentDropTarget = null;
      }
      currentDropPosition = null;
    }

    function resetDragState() {
      clearDropIndicators();
      if (draggedLi) {
        draggedLi.classList.remove("jt-dragging");
        draggedLi.removeAttribute("draggable");
      }
      draggedLi = null;
      dragParentUl = null;
      dragStoreId = "";
      dragParentId = "";
    }

    // Activate draggable ONLY when user initiates grab on the drag handle
    treeRootEl.addEventListener("mousedown", function (e) {
      var handle = e.target.closest(".jt-drag-handle");
      if (!handle) return;
      if (isSavingOrder || isFilterActive()) {
        if (isFilterActive() && typeof toastr !== "undefined") {
          toastr.info("Clear search and status filters to reorder.");
        }
        return;
      }
      var li = handle.closest(".jt-tree-item");
      if (li) {
        li.setAttribute("draggable", "true");
      }
    });

    document.addEventListener("mouseup", function () {
      if (!draggedLi) {
        var armed = treeRootEl.querySelectorAll('.jt-tree-item[draggable="true"]');
        for (var i = 0; i < armed.length; i++) {
          armed[i].removeAttribute("draggable");
        }
      }
    });

    treeRootEl.addEventListener("dragstart", function (e) {
      var li = e.target.closest(".jt-tree-item");
      if (
        !li ||
        li.getAttribute("draggable") !== "true" ||
        isSavingOrder ||
        isFilterActive()
      ) {
        e.preventDefault();
        return;
      }

      draggedLi = li;
      dragParentUl = li.parentElement;
      dragStoreId = String(li.getAttribute("data-store-id") || "");
      dragParentId = String(li.getAttribute("data-parent-id") || "");

      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        try {
          e.dataTransfer.setData("text/plain", String(li.getAttribute("data-id") || ""));
        } catch (_) {}
      }

      window.requestAnimationFrame(function () {
        if (draggedLi) draggedLi.classList.add("jt-dragging");
      });
    });

    treeRootEl.addEventListener("dragover", function (e) {
      if (!draggedLi || !dragParentUl || isSavingOrder) return;

      var targetLi = e.target.closest(".jt-tree-item");
      if (
        !targetLi ||
        targetLi === draggedLi ||
        targetLi.parentElement !== dragParentUl ||
        draggedLi.contains(targetLi) ||
        String(targetLi.getAttribute("data-store-id") || "") !== dragStoreId ||
        String(targetLi.getAttribute("data-parent-id") || "") !== dragParentId
      ) {
        clearDropIndicators();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
        return;
      }

      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";

      var targetRow = targetLi.querySelector(":scope > .jt-tree-row") || targetLi;
      var rect = targetRow.getBoundingClientRect();
      var position = e.clientY < rect.top + rect.height / 2 ? "before" : "after";

      if (currentDropTarget !== targetLi || currentDropPosition !== position) {
        clearDropIndicators();
        currentDropTarget = targetLi;
        currentDropPosition = position;
        targetLi.classList.add(
          position === "before" ? "jt-drop-before" : "jt-drop-after"
        );
      }
    });

    treeRootEl.addEventListener("dragleave", function (e) {
      if (!draggedLi) return;
      if (!treeRootEl.contains(e.relatedTarget)) {
        clearDropIndicators();
      }
    });

    treeRootEl.addEventListener("drop", function (e) {
      if (!draggedLi || !dragParentUl || !currentDropTarget || !currentDropPosition) {
        resetDragState();
        return;
      }

      e.preventDefault();

      var movingLi = draggedLi;
      var parentUl = dragParentUl;
      var storeId = dragStoreId;
      var parentId = dragParentId;
      var targetLi = currentDropTarget;
      var dropPos = currentDropPosition;

      resetDragState();

      if (
        targetLi === movingLi ||
        targetLi.parentElement !== parentUl ||
        String(targetLi.getAttribute("data-store-id") || "") !== storeId ||
        String(targetLi.getAttribute("data-parent-id") || "") !== parentId
      ) {
        return;
      }

      var prevSiblings = getSameGroupSiblings(parentUl, storeId, parentId);
      var anchorAfterGroup =
        prevSiblings.length > 0
          ? prevSiblings[prevSiblings.length - 1].nextElementSibling
          : null;
      var prevIds = prevSiblings.map(function (el) {
        return Number(el.getAttribute("data-id"));
      });

      // Perform optimistic DOM move
      if (dropPos === "before") {
        parentUl.insertBefore(movingLi, targetLi);
      } else {
        parentUl.insertBefore(movingLi, targetLi.nextElementSibling);
      }

      var nextSiblings = getSameGroupSiblings(parentUl, storeId, parentId);
      var nextIds = nextSiblings.map(function (el) {
        return Number(el.getAttribute("data-id"));
      });

      // No effective change — skip network call
      if (prevIds.join(",") === nextIds.join(",")) {
        return;
      }

      updateSequenceBadges(nextSiblings);
      isSavingOrder = true;
      parentUl.classList.add("jt-reordering");

      fetch(baseUrl + "/reorder", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          action: "drag_reorder",
          store_id: Number(storeId),
          parent_id: parentId ? Number(parentId) : null,
          ordered_ids: nextIds,
        }),
      })
        .then(function (res) {
          return res.json().then(function (body) {
            return { ok: res.ok, body: body };
          });
        })
        .then(function (result) {
          if (result.ok && result.body && result.body.success) {
            var currentSiblings = getSameGroupSiblings(parentUl, storeId, parentId);
            updateSequenceBadges(currentSiblings, result.body.updates);
            if (typeof toastr !== "undefined") {
              toastr.success(
                result.body.message || "Sequence reordered successfully"
              );
            }
          } else {
            // Rollback DOM order and badges
            applySiblingDomOrder(parentUl, prevSiblings, anchorAfterGroup);
            updateSequenceBadges(prevSiblings);
            if (typeof toastr !== "undefined") {
              toastr.error(
                (result.body && result.body.message) ||
                  "Failed to save new sequence order"
              );
            }
          }
        })
        .catch(function () {
          applySiblingDomOrder(parentUl, prevSiblings, anchorAfterGroup);
          updateSequenceBadges(prevSiblings);
          if (typeof toastr !== "undefined") {
            toastr.error("Network error while saving sequence order");
          }
        })
        .finally(function () {
          isSavingOrder = false;
          parentUl.classList.remove("jt-reordering");
        });
    });

    treeRootEl.addEventListener("dragend", function () {
      resetDragState();
    });

    // =========================================================================
    // 6. Clickable Sequence Badge -> Move Position Modal (Top / Bottom / Exact #)
    // =========================================================================
    var activeMoveCtx = null;

    $(document).on("click", ".btn-jt-move-seq", function (e) {
      e.preventDefault();
      e.stopPropagation();

      if (isSavingOrder) return;

      var $btn = $(this);
      var $li = $btn.closest(".jt-tree-item");
      var liEl = $li[0];
      if (!liEl) return;

      var parentUl = liEl.parentElement;
      var storeId = String(liEl.getAttribute("data-store-id") || "");
      var parentId = String(liEl.getAttribute("data-parent-id") || "");
      var siblings = getSameGroupSiblings(parentUl, storeId, parentId);
      var currentSeq = parseInt($li.attr("data-seq"), 10) || 1;
      var name = $btn.attr("data-name") || $li.attr("data-label") || "#" + $btn.attr("data-id");

      activeMoveCtx = {
        id: Number($btn.attr("data-id")),
        name: name,
        seq: currentSeq,
        total: siblings.length,
        parentUl: parentUl,
        storeId: storeId,
        parentId: parentId,
      };

      $("#jtMoveItemName").text(name);
      $("#jtMoveCurrentPos").text(String(currentSeq));
      $("#jtMoveSiblingTotal").text(String(siblings.length));
      $("#jtMoveTargetPosInput")
        .val("")
        .attr("max", String(Math.max(1, siblings.length)))
        .attr("placeholder", "1 - " + Math.max(1, siblings.length));

      var modalEl = document.getElementById("jtMovePositionModal");
      if (modalEl && typeof bootstrap !== "undefined") {
        var modal = bootstrap.Modal.getInstance(modalEl) || new bootstrap.Modal(modalEl);
        modal.show();
      }
    });

    function submitMovePosition(targetPos) {
      if (!activeMoveCtx || !activeMoveCtx.id || isSavingOrder) return;

      var ctx = activeMoveCtx;
      var $controls = $("#jtMovePositionModal button, #jtMovePositionModal input");
      isSavingOrder = true;
      $controls.prop("disabled", true);

      fetch(baseUrl + "/reorder", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          action: "move_to_position",
          id: ctx.id,
          target_position: targetPos,
        }),
      })
        .then(function (res) {
          return res.json().then(function (body) {
            return { ok: res.ok, body: body };
          });
        })
        .then(function (result) {
          if (result.ok && result.body && result.body.success) {
            var modalEl = document.getElementById("jtMovePositionModal");
            var modalInstance = modalEl ? bootstrap.Modal.getInstance(modalEl) : null;
            if (modalInstance) modalInstance.hide();

            // Reorder the exact sibling group in DOM according to server updates
            var siblings = getSameGroupSiblings(ctx.parentUl, ctx.storeId, ctx.parentId);
            var anchorAfterGroup =
              siblings.length > 0
                ? siblings[siblings.length - 1].nextElementSibling
                : null;
            var byId = Object.create(null);
            for (var i = 0; i < siblings.length; i++) {
              byId[String(siblings[i].getAttribute("data-id"))] = siblings[i];
            }

            var orderedEls = [];
            var updates = Array.isArray(result.body.updates) ? result.body.updates : [];
            for (var j = 0; j < updates.length; j++) {
              var el = byId[String(updates[j].id)];
              if (el) orderedEls.push(el);
            }
            if (orderedEls.length > 0) {
              applySiblingDomOrder(ctx.parentUl, orderedEls, anchorAfterGroup);
              updateSequenceBadges(orderedEls, updates);
            }

            if (typeof toastr !== "undefined") {
              toastr.success(result.body.message || "Position updated successfully");
            }
          } else {
            if (typeof toastr !== "undefined") {
              toastr.error(
                (result.body && result.body.message) || "Failed to move position"
              );
            }
          }
        })
        .catch(function () {
          if (typeof toastr !== "undefined") {
            toastr.error("Network error while moving position");
          }
        })
        .finally(function () {
          isSavingOrder = false;
          $controls.prop("disabled", false);
        });
    }

    $(document).on("click", ".btn-jt-quick-move", function () {
      var pos = $(this).attr("data-pos");
      if (pos) submitMovePosition(pos);
    });

    $("#btnJtApplyMovePos").on("click", function () {
      var raw = ($("#jtMoveTargetPosInput").val() || "").trim();
      var parsed = parseInt(raw, 10);
      if (!Number.isInteger(parsed) || parsed < 1) {
        if (typeof toastr !== "undefined") {
          toastr.warning("Please enter a valid positive position number.");
        } else {
          alert("Please enter a valid positive position number.");
        }
        return;
      }
      submitMovePosition(parsed);
    });

    $("#jtMoveTargetPosInput").on("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        $("#btnJtApplyMovePos").trigger("click");
      }
    });
  });
})(window, jQuery);
