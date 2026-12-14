/**
 * Green Process WebPOS — Reusable Price Matrix Editor
 * Powers both hierarchical tree price editors (service_prices, addon_prices)
 * and flat table price editors (job_type_prices) with zero duplication.
 */
(function (window, $) {
  'use strict';

  function parseAmount(rawVal) {
    if (rawVal === undefined || rawVal === null) return 0;
    var str = String(rawVal).trim();
    if (!str) return 0;
    var n = Number(str);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.round(n * 100) / 100;
  }

  function initPriceMatrixEditor(cfg) {
    if (!$ || !cfg) return;
    var $form = $(cfg.formSelector);
    var $container = $(cfg.containerSelector);
    if (!$container.length) return;

    var mode = cfg.mode === 'table' ? 'table' : 'tree';
    var itemSelector = cfg.itemSelector || (mode === 'table' ? '.jt-price-row' : '.svc-price-tree-item');
    var dataIdAttr = cfg.dataIdAttr || (mode === 'table' ? 'data-service-id' : 'data-job-type-id');
    var searchAttrs = Array.isArray(cfg.searchAttrs) && cfg.searchAttrs.length
      ? cfg.searchAttrs
      : (mode === 'table' ? ['data-name', 'data-code'] : ['data-name', 'data-desc']);

    var activeFilter = 'all';
    var hasUnsavedChanges = false;
    var isSubmitting = false;

    function updateItemState($input) {
      var $item = $input.closest(itemSelector);
      var $row = mode === 'tree' ? $item.children('.jt-tree-row') : $item;
      var val = parseAmount($input.val());
      var isPriced = val > 0;

      $item.attr('data-priced', isPriced ? '1' : '0');
      $row.toggleClass('jt-price-row-active', isPriced);

      $row.find('.jt-item-status-pill')
        .text(isPriced ? 'Priced' : 'Not Saved (0)')
        .toggleClass('status-active', isPriced)
        .toggleClass('status-cancelled', !isPriced);

      $row.find('.btn-jt-clear-price').toggleClass('d-none', !isPriced);
    }

    function recalculateSummary() {
      var total = 0;
      var priced = 0;
      var dirty = false;

      $container.find('.jt-price-input').each(function () {
        total++;
        var current = parseAmount($(this).val());
        var initial = parseAmount($(this).attr('data-initial'));
        if (current > 0) priced++;
        if (current !== initial) dirty = true;
      });

      hasUnsavedChanges = dirty;
      var unpriced = Math.max(0, total - priced);

      if (cfg.statTotal) $(cfg.statTotal).text(total);
      if (cfg.statPriced) $(cfg.statPriced).text(priced);
      if (cfg.statUnpriced) $(cfg.statUnpriced).text(unpriced);
      if (cfg.filterCountAll) $(cfg.filterCountAll).text(total);
      if (cfg.filterCountPriced) $(cfg.filterCountPriced).text(priced);
      if (cfg.filterCountUnpriced) $(cfg.filterCountUnpriced).text(unpriced);
      if (cfg.footerPriced) $(cfg.footerPriced).text(priced);
      if (cfg.footerUnpriced) $(cfg.footerUnpriced).text(unpriced);
      if (cfg.unsavedBadge) $(cfg.unsavedBadge).toggleClass('d-none', !dirty);
    }

    function setBranchExpanded($item, expanded) {
      var $childrenUl = $item.children('.jt-tree-children');
      var $toggleBtn = $item.children('.jt-tree-row').find('.jt-tree-toggle');
      if (!$childrenUl.length) return;
      $childrenUl.toggleClass('d-none', !expanded);
      $toggleBtn.attr('aria-expanded', expanded ? 'true' : 'false');
      $toggleBtn.find('i')
        .toggleClass('fa-chevron-down', expanded)
        .toggleClass('fa-chevron-right', !expanded);
    }

    function matchesSearch($el, query) {
      if (!query) return true;
      for (var i = 0; i < searchAttrs.length; i++) {
        var text = String($el.attr(searchAttrs[i]) || '').toLowerCase();
        if (text.indexOf(query) !== -1) return true;
      }
      return false;
    }

    function matchesTab(isPriced) {
      return (
        activeFilter === 'all' ||
        (activeFilter === 'priced' && isPriced) ||
        (activeFilter === 'unpriced' && !isPriced)
      );
    }

    function filterTreeNode($item, query) {
      var isPriced = $item.attr('data-priced') === '1';
      var selfMatches = matchesSearch($item, query) && matchesTab(isPriced);
      var anyChildVisible = false;

      $item.children('.jt-tree-children').children(itemSelector).each(function () {
        if (filterTreeNode($(this), query)) {
          anyChildVisible = true;
        }
      });

      var show = selfMatches || anyChildVisible;
      $item.toggleClass('d-none', !show);
      $item.children('.jt-tree-row').toggleClass('jt-match-highlight', Boolean(query) && selfMatches);

      if ((query || activeFilter !== 'all') && anyChildVisible) {
        setBranchExpanded($item, true);
      }
      return show;
    }

    function applyFilters() {
      var query = ($(cfg.searchSelector).val() || '').trim().toLowerCase();
      var visibleCount = 0;

      if (mode === 'tree') {
        $container.children('.jt-tree-list').children(itemSelector).each(function () {
          if (filterTreeNode($(this), query)) visibleCount++;
        });
      } else {
        $container.find('tbody ' + itemSelector).each(function () {
          var $row = $(this);
          var isPriced = $row.attr('data-priced') === '1';
          var show = matchesSearch($row, query) && matchesTab(isPriced);
          $row.toggleClass('d-none', !show);
          if (show) visibleCount++;
        });
      }

      if (cfg.emptyFilterSelector) {
        $(cfg.emptyFilterSelector).toggleClass('d-none', visibleCount > 0);
      }
    }

    // Tree expand/collapse handlers
    if (mode === 'tree') {
      $container.on('click', '.jt-tree-toggle', function () {
        var $btn = $(this);
        var $item = $btn.closest(itemSelector);
        setBranchExpanded($item, $btn.attr('aria-expanded') !== 'true');
      });

      if (cfg.expandAllSelector) {
        $(cfg.expandAllSelector).on('click', function () {
          $container.find(itemSelector).each(function () {
            setBranchExpanded($(this), true);
          });
        });
      }
      if (cfg.collapseAllSelector) {
        $(cfg.collapseAllSelector).on('click', function () {
          $container.find(itemSelector).each(function () {
            setBranchExpanded($(this), false);
          });
        });
      }
    }

    // Price input interactions
    $container.on('focus', '.jt-price-input', function () {
      this.select();
    });

    $container.on('input', '.jt-price-input', function () {
      updateItemState($(this));
      recalculateSummary();
    });

    $container.on('blur', '.jt-price-input', function () {
      var amt = parseAmount($(this).val());
      $(this).val(amt.toFixed(2));
      updateItemState($(this));
      recalculateSummary();
      if (activeFilter !== 'all') applyFilters();
    });

    $container.on('keydown', '.jt-price-input', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var visibleSelector = mode === 'tree'
        ? '.jt-price-input:visible:not(:disabled)'
        : 'tbody ' + itemSelector + ':not(.d-none) .jt-price-input:not(:disabled)';
      var visibleInputs = $container.find(visibleSelector);
      var idx = visibleInputs.index(this);
      if (idx >= 0 && idx + 1 < visibleInputs.length) {
        visibleInputs.eq(idx + 1).focus();
      } else {
        $(this).blur();
      }
    });

    $container.on('click', '.btn-jt-clear-price', function () {
      var $input = $(this).closest('.jt-price-input-group').find('.jt-price-input');
      $input.val('0.00');
      updateItemState($input);
      recalculateSummary();
      if (activeFilter !== 'all') applyFilters();
    });

    // Debounced search
    if (cfg.searchSelector) {
      var debouncedFilter = (window.AppUtils && typeof window.AppUtils.debounce === 'function')
        ? window.AppUtils.debounce(applyFilters, 180)
        : applyFilters;
      $(cfg.searchSelector).on('input', debouncedFilter);
    }

    // Filter tabs
    if (cfg.filterBtnSelector) {
      $(cfg.filterBtnSelector).on('click', function () {
        $(cfg.filterBtnSelector).removeClass('active');
        $(this).addClass('active');
        activeFilter = $(this).attr('data-filter') || 'all';
        applyFilters();
      });
    }

    // Warn on unsaved navigation
    if (cfg.warnOnUnload !== false) {
      window.addEventListener('beforeunload', function (e) {
        if (hasUnsavedChanges && !isSubmitting) {
          e.preventDefault();
          e.returnValue = '';
        }
      });
    }

    // Serialize all price inputs on submit (including collapsed/filtered rows)
    $form.on('submit', function () {
      isSubmitting = true;
      var payload = {};
      $container.find('.jt-price-input').each(function () {
        var key = $(this).attr(dataIdAttr);
        if (!key) return;
        var amt = parseAmount($(this).val());
        payload[key] = amt > 0 ? amt.toFixed(2) : '0';
      });
      if (cfg.payloadSelector) {
        $(cfg.payloadSelector).val(JSON.stringify(payload));
      }
      if (cfg.saveBtnSelector) {
        var $btn = $(cfg.saveBtnSelector);
        $btn.prop('disabled', true);
        $btn.find('span').text('Saving...');
      }
    });
  }

  window.initPriceMatrixEditor = initPriceMatrixEditor;
})(window, window.jQuery);
