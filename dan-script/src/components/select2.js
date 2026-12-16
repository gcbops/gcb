const Select2Module = (() => {
  const SELECT2_SELECTOR = "select.js-select2, select.js-select2-dynamic";

  const DRAWER_SELECTOR = ".drawer";

  function isAvailable() {
    return Boolean(window.jQuery && $.fn && $.fn.select2);
  }

  function isInsideDrawer($select) {
    return $select.closest(DRAWER_SELECTOR).length > 0;
  }

  function createPrioritizedMatcher() {
    return function (params, data) {
      const term = (params.term || "").trim().toLowerCase();

      if (!term) {
        return data;
      }

      const text = (data.text || "").trim().toLowerCase();

      if (!text) {
        return null;
      }

      const escapedTerm = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

      const startsWith = text.startsWith(term);

      const wordStartMatch = new RegExp(`\\b${escapedTerm}`).test(text);

      const contains = text.includes(term);

      if (!startsWith && !wordStartMatch && !contains) {
        return null;
      }

      return {
        ...data,
        _matchPriority: startsWith ? 0 : wordStartMatch ? 1 : 2,
      };
    };
  }

  function sortResults(results) {
    return [...results].sort((a, b) => {
      const priorityA = a._matchPriority ?? 3;
      const priorityB = b._matchPriority ?? 3;

      if (priorityA !== priorityB) {
        return priorityA - priorityB;
      }

      return 0;
    });
  }

  function getSelect2VariantClasses($el) {
    const variantClasses = [];

    if ($el.hasClass("select2-xs")) {
      variantClasses.push("select2-xs");
    }

    if ($el.hasClass("select2-sm")) {
      variantClasses.push("select2-sm");
    }

    if ($el.hasClass("select2-md")) {
      variantClasses.push("select2-md");
    }

    if ($el.hasClass("select2-lg")) {
      variantClasses.push("select2-lg");
    }

    if ($el.hasClass("select2-muted")) {
      variantClasses.push("select2-muted");
    }

    if ($el.hasClass("select2-faded")) {
      variantClasses.push("select2-faded");
    }

    if ($el.hasClass("select2-dim")) {
      variantClasses.push("select2-dim");
    }

    if ($el.hasClass("select2-w-auto")) {
      variantClasses.push("select2-w-auto");
    }

    if ($el.hasClass("select2-w-100")) {
      variantClasses.push("select2-w-100");
    }

    if ($el.hasClass("select2-nowrap")) {
      variantClasses.push("select2-nowrap");
    }

    if ($el.hasClass("select2-compact-multiple")) {
      variantClasses.push("select2-compact-multiple");
    }

    return variantClasses.join(" ");
  }

  function initCompactMultiple($el, $container) {
    if (!$el.hasClass("select2-compact-multiple")) {
      return;
    }

    const $selection = $container.find(".select2-selection--multiple");

    if (!$selection.length) {
      return;
    }

    $container.addClass("select2-compact-multiple");

    // Remove any indicator left by the previous implementation.
    $selection.find(".select2-compact-more").remove();

    // Create a separate summary element outside Select2's rendered list.
    let $summary = $selection.find(".select2-compact-summary");

    if (!$summary.length) {
      $summary = $('<span class="select2-compact-summary"></span>');
      $selection.append($summary);
    }

    // Make the Select2 selection keyboard-focusable.
    $selection.attr("tabindex", "0");

    $container
      .off("keydown.select2CompactType")
      .on(
        "keydown.select2CompactType",
        ".select2-selection--multiple",
        function (e) {
          // Ignore special keys and modifier shortcuts.
          if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) {
            return;
          }

          // Don't interfere if the dropdown is already open.
          if ($container.hasClass("select2-container--open")) {
            return;
          }

          e.preventDefault();

          const firstCharacter = e.key;

          // Open Select2 and send the typed character to its search field.
          $el.select2("open");

          setTimeout(function () {
            const $search = $(
              ".select2-container--open .select2-search__field",
            ).last();

            if (!$search.length) {
              return;
            }

            $search.val(firstCharacter).trigger("input").trigger("keyup");
            $search.trigger("focus");
          }, 0);
        },
      );

    function updateSummary() {
      const selectedCount = $el.find("option:selected").filter(function () {
        return this.value !== "";
      }).length;

      const remaining = Math.max(0, selectedCount - 1);

      $summary
        .text(remaining > 0 ? `+${remaining} more` : "")
        .attr("title", remaining > 0 ? `${selectedCount} items selected` : "")
        .toggle(remaining > 0);

      $selection.toggleClass("has-compact-summary", remaining > 0);
    }

    $el
      .off(".select2CompactMultiple")
      .on(
        [
          "change.select2CompactMultiple",
          "select2:select.select2CompactMultiple",
          "select2:unselect.select2CompactMultiple",
          "select2:clear.select2CompactMultiple",
        ].join(" "),
        updateSummary,
      );

    updateSummary();
  }

  function init(parent, options = {}) {
    if (!isAvailable()) {
      console.warn("[Select2Module] jQuery Select2 is not available.");

      return;
    }

    const $parent = parent ? $(parent) : $(document.body);

    if (!$parent.length) {
      return;
    }

    const $selects = $parent.is("select") ? $parent : $parent.find("select");

    $selects.each(function () {
      const $el = $(this);

      if (!$el.hasClass("js-select2") && !$el.hasClass("js-select2-dynamic")) {
        return;
      }

      if ($el.hasClass("select2-hidden-accessible")) {
        $el.select2("destroy");
      }

      const isMultiple = $el.is("[multiple]");

      const $placeholderOption = $el.find("option").first();

      const emptyOptionText =
        $placeholderOption.val() === "" ? $placeholderOption.text().trim() : "";

      const variantClasses = getSelect2VariantClasses($el);
      const isSmall = $el.hasClass("select2-sm");

      const forceFullWidth = $el.hasClass("select2-w-100");
      const forceAutoWidth = $el.hasClass("select2-w-auto");

      const isExtraSmall = $el.hasClass("select2-xs");

      const disableSearch = $el.hasClass("select2-no-search")
        ? true
        : $el.hasClass("select2-search")
          ? false
          : isExtraSmall || isSmall;

      const selectOptions = {
        placeholder:
          $el.data("placeholder") ||
          $el.attr("placeholder") ||
          emptyOptionText ||
          (isMultiple ? "Select options" : "Select an option"),

        allowClear: false,
        closeOnSelect: !isMultiple,

        minimumResultsForSearch: disableSearch ? Infinity : 0,

        matcher: createPrioritizedMatcher(),
        sorter: sortResults,

        dropdownAutoWidth: forceAutoWidth || (isSmall && !forceFullWidth),

        width: forceFullWidth
          ? "100%"
          : forceAutoWidth || isSmall
            ? "auto"
            : "100%",

        selectionCssClass: variantClasses,
        dropdownCssClass: variantClasses,

        templateSelection: function (option) {
          // Handle Select2 placeholder.
          if (!option.element) {
            return option.text || "";
          }

          const $option = $(option.element);
          const groupLabel = $option.closest("optgroup").attr("label") || "";
          const optionText = ($option.text() || "").trim();

          if (!groupLabel || !optionText) {
            return optionText;
          }

          return `${groupLabel}: ${optionText}`;
        },

        ...options,
      };

      if ($el.hasClass("js-select2-dynamic")) {
        selectOptions.tags = true;
      }

      if ($parent.is(".modal")) {
        selectOptions.dropdownParent = $parent;
      }

      $el.select2(selectOptions);

      const $container = $el.next(".select2-container");

      initCompactMultiple($el, $container);

      if ($el.hasClass("select2-nowrap")) {
        $container.addClass("select2-nowrap");
      }

      if (forceAutoWidth) {
        $container.addClass("select2-w-auto");
      }

      if (forceFullWidth) {
        $container.addClass("select2-w-100");
      }
    });
  }

  function destroy(parent) {
    if (!isAvailable()) {
      return;
    }

    const $parent = parent ? $(parent) : $(document.body);

    if (!$parent.length) {
      return;
    }

    $parent.find(SELECT2_SELECTOR).each(function () {
      const $select = $(this);

      /*
       * Preserve Select2 fields inside drawers.
       */
      if (isInsideDrawer($select)) {
        return;
      }

      if ($select.hasClass("select2-hidden-accessible")) {
        $select.select2("destroy");
      }
    });
  }

  function destroyAll() {
    if (!isAvailable()) {
      return;
    }

    $(SELECT2_SELECTOR).each(function () {
      const $select = $(this);

      /*
       * Preserve Select2 fields inside drawers.
       */
      if (isInsideDrawer($select)) {
        return;
      }

      if ($select.hasClass("select2-hidden-accessible")) {
        $select.select2("destroy");
      }
    });
  }

  return {
    init,
    destroy,
    destroyAll,
  };
})();

export { Select2Module };
