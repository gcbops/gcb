import { DataTableModule } from "../components/data-table.js";
import { Select2Module } from "../components/select2.js";
import { AppUtils } from "../utils/utils.js";

const TableModule = (() => {

  const mobileStackControllers = new Map();

  /* ============================================================
   * TABLE HELPERS
   * ========================================================== */

  function getTableColumnCount($table) {
    const count = $table.find("thead tr:first th").length;

    return count || 1;
  }

  /* ============================================================
   * HIGHLIGHT LATEST ROW
   * ========================================================== */

  function highlightLatestRow(elId, badgeColumn = 0) {
    const $tbody = $(`#${elId}`).find("tbody");

    if (!$tbody.length) {
      return;
    }

    const $row = $tbody.find("tr:first");

    if (!$row.length) {
      return;
    }

    setTimeout(() => {
      $row.find(".badge-new-report").remove();

      $row.find("td").eq(badgeColumn).append(`
            <span
              class="badge badge-pill badge-success badge-new-report ms-2"
            >
              NEW
            </span>
          `);

      $row.hide().fadeIn(500).addClass("table-row-highlighted");
    }, 10000);

    setTimeout(() => {
      $row.removeClass("table-row-highlighted");
    }, 20000);
  }

  // =====================================================
  // NORMAL HTML TABLE HELPERS
  // =====================================================

  function getRegularTableColumnCount(tableId) {
    const $table = $(tableId);

    if (!$table.length) {return 1;}

    // Prefer the final header row to account for grouped headers.
    const $headerRow = $table.find("thead tr").last();

    if ($headerRow.length) {
      return $headerRow
        .children("th, td")
        .toArray()
        .reduce((total, cell) => {
          return total + (parseInt($(cell).attr("colspan"), 10) || 1);
        }, 0);
    }

    const $firstRow = $table.find("tbody tr").first();

    if ($firstRow.length) {
      return $firstRow.children("th, td").length || 1;
    }

    return 1;
  }

  function initMobileStackControls(options = {}) {
    const {
      tableId,
      containerId,
      searchable = true,
      sortable = true,
      pagination = true,
      bottomControls = true,
      pageSizes = [10, 20, 50],
      sortColumns = [],
      defaultSortColumn = null,
      defaultSortDirection = "asc",
      onRender,
      initialState = {
        icon: "pe-7s-hourglass",
        title: "Loading records",
        message: "Please wait while the records are being retrieved.",
        footer: "",
      },

      emptyState = {
        icon: "pe-7s-server",
        title: "No records found",
        message: "There are currently no records available to display.",
        footer: "Records will appear here once data becomes available.",
      },
    } = options;

    if (!tableId || !containerId || typeof onRender !== "function") {
      console.warn("[MobileStack] Missing required configuration.");
      return null;
    }

    const normalizedTableId = DataTableModule.normalizeTableId(tableId);
    const controllerKey = normalizedTableId;
    let isProcessing = false;
    let initialDataLoaded = false;

    // Clean up an existing controller before creating another.
    destroyMobileStackControls(normalizedTableId);

    const api = DataTableModule.getInstance(normalizedTableId);
    const $table = $(normalizedTableId);
    const $container = $(containerId);

    if (!api || !$table.length || !$container.length) {
      console.warn("[MobileStack] Initialization requirements:", {
        tableId: normalizedTableId,
        containerId,
        hasApi: !!api,
        hasTable: !!$table.length,
        hasMobileContainer: !!$container.length,
        storedInstances: DataTableModule.getInstance(normalizedTableId),
      });

      return null;
    }

    const escapeHtml = (value) =>
      $("<div>")
        .text(String(value ?? ""))
        .html();

    function renderMobileStackState(state = {}, type = "empty") {
      const {
        icon = "pe-7s-server",
        title = "No records found",
        message = "",
        footer = "",
      } = state || {};

      const safeIcon = escapeHtml(icon);
      const safeTitle = escapeHtml(title);
      const safeMessage = escapeHtml(message);
      const safeFooter = escapeHtml(footer);

      $container.html(`
    <div class="dt-empty-state ${type === "initial" ? "dt-initial-state" : "dt-mobile-empty-state"}">
      ${
        safeIcon
          ? `
            <div class="dt-empty-icon">
              <i class="${safeIcon}"></i>
            </div>
          `
          : ""
      }

      ${safeTitle ? `<div class="dt-empty-title">${safeTitle}</div>` : ""}

      ${safeMessage ? `<div class="dt-empty-message">${safeMessage}</div>` : ""}

      ${
        safeFooter
          ? `
            <div class="dt-empty-footer">
              <i class="pe-7s-info"></i>
              <span>${safeFooter}</span>
            </div>
          `
          : ""
      }
    </div>
  `);
    }

    const currentPageLength = api.page.len();

    const safeSizes = [
      ...new Set(
        [currentPageLength, ...pageSizes.map(Number)].filter(
          (size) => Number.isFinite(size) && size > 0,
        ),
      ),
    ];

    const controlsId = `${normalizedTableId.replace(/^#/, "")}-mobile-controls`;

    const sortOptions = sortColumns
      .map((item) => {
        if (!Number.isInteger(Number(item.column))) {
          return "";
        }

        return `
          <option value="${Number(item.column)}">
            ${escapeHtml(item.label || `Column ${Number(item.column) + 1}`)}
          </option>
        `;
      })
      .join("");

    const controlsHtml = `
      <div
        id="${controlsId}"
        class="mobile-stack-controls d-lg-none"
      >
        ${
          searchable
            ? `
              <div class="mobile-stack-search">
                <i class="pe-7s-search"></i>
                <input
                  type="search"
                  class="form-control mobile-stack-search-input"
                  placeholder="Search ..."
                  aria-label="Search"
                >
              </div>
            `
            : ""
        }

        ${
          sortable && sortColumns.length
            ? `
              <div class="mobile-stack-sort">
                <select
                  class="custom-select js-select2 select2-sm select2-w-100 mobile-stack-sort-column"
                  aria-label="Sort by"
                >
                  ${sortOptions}
                </select>

                <button
                  type="button"
                  class="btn btn-light mobile-stack-sort-direction"
                  aria-label="Toggle sort direction"
                  title="Toggle sort direction"
                >
                  <i class="pe-7s-angle-down"></i>
                </button>
              </div>
            `
            : ""
        }

        ${
          pagination
            ? `
              <div class="mobile-stack-pagination">
                <select
                  class="custom-select js-select2 select2-sm select2-w-100 mobile-stack-page-size"
                  aria-label="Records per page"
                >
                  ${safeSizes
                    .map(
                      (size) =>
                        `<option value="${size}">${size} per page</option>`,
                    )
                    .join("")}
                </select>

                <div class="mobile-stack-page-navigation">
                  <span class="mobile-stack-page-info"></span>

                  <button
                    type="button"
                    class="btn btn-light mobile-stack-prev"
                    aria-label="Previous page"
                  >
                    <i class="pe-7s-angle-left"></i>
                  </button>

                  <button
                    type="button"
                    class="btn btn-light mobile-stack-next"
                    aria-label="Next page"
                  >
                    <i class="pe-7s-angle-right"></i>
                  </button>
                </div>
              </div>
            `
            : ""
        }
      </div>
    `;

    // Top controls.
    $container.before(controlsHtml);

    // Optional bottom controls.
    if (bottomControls) {
      const bottomControlsHtml = controlsHtml
        .replace(`id="${controlsId}"`, `id="${controlsId}-bottom"`)
        .replace(
          "mobile-stack-controls d-lg-none",
          "mobile-stack-controls mobile-stack-controls-bottom d-lg-none d-none",
        );

      $container.after(bottomControlsHtml);
    }

    // Both control sets share the same event handlers and state.
    const $controls = $(`#${controlsId}, #${controlsId}-bottom`);

    let searchTimer = null;
    let sortDirection = defaultSortDirection === "desc" ? "desc" : "asc";

    const currentOrder = api.order()?.[0];

    const initialSortColumn =
      defaultSortColumn ?? currentOrder?.[0] ?? sortColumns[0]?.column ?? 0;

    if (searchable) {
      $controls.find(".mobile-stack-search-input").val(api.search());
    }

    if (sortable && sortColumns.length) {
      $controls
        .find(".mobile-stack-sort-column")
        .val(String(initialSortColumn));

      if (currentOrder) {
        sortDirection = currentOrder[1] === "desc" ? "desc" : "asc";
      }
    }

    if (pagination) {
      const currentLength = api.page.len();

      if (safeSizes.includes(currentLength)) {
        $controls.find(".mobile-stack-page-size").val(String(currentLength));
      } else if (safeSizes.length) {
        $controls.find(".mobile-stack-page-size").val(String(safeSizes[0]));
        api.page.len(safeSizes[0]);
      }
    }

    /*
     * Initialize mobile stack Select2 controls.
     */
    if (typeof Select2Module !== "undefined") {
      Select2Module.init($controls);
    }

    function updateSortDirectionButton() {
      const $button = $controls.find(".mobile-stack-sort-direction");

      $button.html(
        sortDirection === "asc"
          ? '<i class="pe-7s-angle-up"></i>'
          : '<i class="pe-7s-angle-down"></i>',
      );

      $button.attr(
        "aria-label",
        sortDirection === "asc" ? "Sort ascending" : "Sort descending",
      );
    }

    function updatePagination() {
      if (!pagination) {
        return;
      }

      const info = api.page.info();

      const start = info.recordsDisplay ? info.start + 1 : 0;
      const end = Math.min(info.start + info.length, info.recordsDisplay);

      $controls
        .find(".mobile-stack-page-info")
        .text(`${start}–${end} of ${info.recordsDisplay}`);

      $controls.find(".mobile-stack-prev").prop("disabled", info.page <= 0);

      $controls
        .find(".mobile-stack-next")
        .prop("disabled", info.page >= info.pages - 1 || info.pages === 0);
    }

    function renderCurrentPage() {
      const rows = api.rows({ page: "current" }).data().toArray();
      const pageInfo = api.page.info();

      const settings = api.settings()[0];

      const isServerSide = Boolean(settings?.oFeatures?.bServerSide);
      const hasAjaxResponse = Array.isArray(api.ajax?.json?.()?.data);

      const hasConfiguredAjax = Boolean(
        settings?.oInit?.ajax || settings?.sAjaxSource,
      );

      const isDomDataTable = !isServerSide && !hasConfiguredAjax;

      if (hasAjaxResponse || isDomDataTable) {
        initialDataLoaded = true;
      }

      // console.log("[MobileStack] Render state:", {
      //   tableId: normalizedTableId,
      //   isServerSide,
      //   hasAjaxResponse,
      //   initialDataLoaded,
      //   totalRows: api.rows().count(),
      //   currentPageRows: rows.length,
      //   recordsDisplay: pageInfo.recordsDisplay,
      // });

      /*
       * Initial state: the first server response is still pending.
       */
      if (!initialDataLoaded) {
        renderMobileStackState(initialState, "initial");
        return;
      }

      /*
       * Empty state: the request completed, but no records match.
       */
      if (pageInfo.recordsDisplay === 0) {
        renderMobileStackState(emptyState, "empty");
        updatePagination();
        return;
      }

      /*
       * Normal mobile cards.
       */
      onRender(rows);

      if (searchable) {
        const currentSearch = api.search();
        const $search = $controls.find(".mobile-stack-search-input");

        if ($search.val() !== currentSearch) {
          $search.val(currentSearch);
        }
      }

      if (sortable && sortColumns.length) {
        const order = api.order()?.[0];

        if (order) {
          sortDirection = order[1] === "desc" ? "desc" : "asc";

          $controls
            .find(".mobile-stack-sort-column")
            .val(String(order[0]))
            .trigger("change.select2");

          updateSortDirectionButton();
        }
      }

      updatePagination();

      if (bottomControls) {
        $controls
          .filter(".mobile-stack-controls-bottom")
          .toggleClass("d-none", pageInfo.recordsDisplay <= 5);
      }
    }

    // Search uses the existing DataTables server-side request pipeline.
    $controls.on(
      "input.mobileStack",
      ".mobile-stack-search-input",
      function () {
        const value = this.value;

        clearTimeout(searchTimer);

        searchTimer = setTimeout(() => {
          if (!mobileStackControllers.has(controllerKey)) {
            return;
          }

          if (api.search() !== value) {
            api.search(value).draw();
          }
        }, 350);
      },
    );

    // Sort using the selected DataTables column.
    $controls.on(
      "change.mobileStack",
      ".mobile-stack-sort-column",
      function () {
        const column = Number(this.value);

        if (!Number.isInteger(column)) {
          return;
        }

        api.order([[column, sortDirection]]).draw();
      },
    );

    // Toggle ascending / descending.
    $controls.on(
      "click.mobileStack",
      ".mobile-stack-sort-direction",
      function () {
        sortDirection = sortDirection === "asc" ? "desc" : "asc";

        updateSortDirectionButton();

        const column = Number(
          $controls.find(".mobile-stack-sort-column").val(),
        );

        if (Number.isInteger(column)) {
          api.order([[column, sortDirection]]).draw();
        }
      },
    );

    // Change page size.
    $controls.on("change.mobileStack", ".mobile-stack-page-size", function () {
      const size = Number(this.value);

      if (Number.isFinite(size) && size > 0) {
        api.page.len(size).draw();
      }
    });

    // Previous / next page.
    $controls.on("click.mobileStack", ".mobile-stack-prev", function () {
      if (!$(this).prop("disabled")) {
        api.page("previous").draw("page");
      }
    });

    $controls.on("click.mobileStack", ".mobile-stack-next", function () {
      if (!$(this).prop("disabled")) {
        api.page("next").draw("page");
      }
    });

    // Synchronize mobile cards after every DataTables draw.
    const drawHandler = () => {
      renderCurrentPage();

      // The new cards are ready; remove the loading overlay.
      hideMobileStackLoader(containerId);
    };

    const processingHandler = (_event, _settings, processing) => {
      isProcessing = Boolean(processing);

      if (isProcessing) {
        showMobileStackLoader(containerId, "Updating results...");
      } else {
        hideMobileStackLoader(containerId);
      }
    };

    api.on("draw.dt.mobileStack", drawHandler);
    api.on("processing.dt.mobileStack", processingHandler);

    const controller = {
      api,
      $controls,
      drawHandler,
      destroy() {
        clearTimeout(searchTimer);

        api.off("draw.dt.mobileStack", drawHandler);
        api.off("processing.dt.mobileStack", processingHandler);

        hideMobileStackLoader(containerId);

        $controls.off(".mobileStack");

        /*
         * Destroy Select2 before removing controls.
         */
        if (typeof Select2Module !== "undefined") {
          Select2Module.destroy($controls);
        }

        $controls.remove();

        mobileStackControllers.delete(controllerKey);
      },
    };

    mobileStackControllers.set(controllerKey, controller);

    updateSortDirectionButton();

    // Render cards, initial state, or empty state immediately.
    renderCurrentPage();

    return controller;
  }

  function destroyMobileStackControls(tableId) {
    if (!tableId) {
      return;
    }

    const normalizedId = DataTableModule.normalizeTableId(tableId);
    const controller = mobileStackControllers.get(normalizedId);

    if (controller) {
      controller.destroy();
    }
  }

  function showMobileStackLoader(containerId, message = "Updating results...") {
    const $container = $(containerId);

    // Blur only the stacked content.
    $container.addClass("mobile-stack-content-loading");

    AppUtils.showScreenLoader({
      id: "mobile-stack",
      message,
      vertical: "bottom",
      horizontal: "center",
      overlay: false,
      breakpoint: "mobile",
      offset: 20,
    });
  }

  function hideMobileStackLoader(containerId) {
    $(containerId).removeClass("mobile-stack-content-loading");

    AppUtils.hideScreenLoader("mobile-stack");
  }

  function showMobileStackInitialState(containerId, options = {}) {
    const $container = $(containerId);

    if (!$container.length) {
      return;
    }

    const {
      icon = "pe-7s-hourglass",
      title = "Loading records",
      message = "Please wait while the records are being retrieved.",
      footer = "",
    } = options;

    const escapeHtml = (value) =>
      $("<div>")
        .text(String(value ?? ""))
        .html();

    $container.html(`
    <div class="dt-empty-state dt-initial-state">
      ${
        icon
          ? `
            <div class="dt-empty-icon">
              <i class="${escapeHtml(icon)}"></i>
            </div>
          `
          : ""
      }

      ${title ? `<div class="dt-empty-title">${escapeHtml(title)}</div>` : ""}

      ${
        message
          ? `<div class="dt-empty-message">${escapeHtml(message)}</div>`
          : ""
      }

      ${
        footer
          ? `
            <div class="dt-empty-footer">
              <i class="pe-7s-info"></i>
              <span>${escapeHtml(footer)}</span>
            </div>
          `
          : ""
      }
    </div>
  `);
  }

  function showRegularTableLoader(
    tableId,
    message = "Loading table...",
    scrollToTop = false,
  ) {
    const $table = $(tableId);

    if (!$table.length) {return;}

    // Use the responsive wrapper when available.
    const $container = $table.closest(".table-responsive").length
      ? $table.closest(".table-responsive")
      : $table.parent();

    if (!$container.length) {return;}

    if (scrollToTop) {
      $container.scrollTop(0);
    }

    const $wrapper = $table.closest(".dt-container, .dataTables_wrapper");

    // Hide DataTables processing indicator while our custom loader is active.
    $wrapper.addClass("dt-batch-filter-loading");

    // Prevent duplicate overlays.
    const $existingOverlay = $container.children(".dt-loading-overlay");

    if ($existingOverlay.length) {
      $existingOverlay.find(".dt-loading-text").text(message);
      return;
    }

    if ($container.css("position") === "static") {
      $container.data("regular-table-original-position", "static");
      $container.css("position", "relative");
    }

    $container.addClass("dt-table-scroll-locked");

    $container.append(`
    <div class="dt-loading-overlay">
      <div class="dt-loading-content">
        <div class="bar-loader">
          <span></span>
          <span></span>
          <span></span>
        </div>

        <div class="dt-loading-text">
          ${AppUtils.escapeHtml(message)}
        </div>
      </div>
    </div>
  `);
  }

  function hideRegularTableLoader(tableId) {
    const $table = $(tableId);

    if (!$table.length) {return;}

    const $container = $table.closest(".table-responsive").length
      ? $table.closest(".table-responsive")
      : $table.parent();

    $container
      .removeClass("dt-table-scroll-locked")
      .children(".dt-loading-overlay")
      .remove();

    const $wrapper = $(tableId).closest(".dt-container, .dataTables_wrapper");

    $wrapper.removeClass("dt-batch-filter-loading");

    // Restore the original positioning if this helper changed it.
    if ($container.data("regular-table-original-position") === "static") {
      $container.css("position", "");
      $container.removeData("regular-table-original-position");
    }
  }

  function showRegularTableError(tableId, options = {}) {
    const $table = $(tableId);

    if (!$table.length) {return;}

    const settings =
      typeof options === "string" ? { message: options } : options || {};

    const {
      icon = "pe-7s-attention",
      title = "Unable to load data",
      message = "Something went wrong while retrieving the records. Please try again.",
      footer = "If the problem persists, please contact support.",
    } = settings;

    const colCount = getRegularTableColumnCount(tableId);

    $table.find("tbody").html(`
    <tr class="dt-message-row dt-error-state-row">
      <td colspan="${colCount}">
        <div class="dt-empty-state dt-error-state">
          ${
            icon
              ? `<div class="dt-empty-icon">
                  <i class="${AppUtils.escapeHtml(icon)}"></i>
                </div>`
              : ""
          }

          ${
            title
              ? `<div class="dt-empty-title">
                  ${AppUtils.escapeHtml(title)}
                </div>`
              : ""
          }

          ${
            message
              ? `<div class="dt-empty-message">
                  ${AppUtils.escapeHtml(message)}
                </div>`
              : ""
          }

          ${
            footer
              ? `<div class="dt-empty-footer">
                  <i class="pe-7s-info"></i>
                  <span>${AppUtils.escapeHtml(footer)}</span>
                </div>`
              : ""
          }
        </div>
      </td>
    </tr>
  `);

    $table
      .removeClass("dt-empty-state-table dt-initial-state-table")
      .addClass("dt-error-state-table");
  }

  function showRegularTableEmpty(tableId, options = {}) {
    const $table = $(tableId);

    if (!$table.length) {return;}

    const settings =
      typeof options === "string" ? { title: options } : options || {};

    const {
      icon = "pe-7s-server",
      title = "No records found",
      message = "There are currently no records available to display. Records will appear here once data becomes available.",
      footer = "Your table is ready for new records.",
    } = settings;

    const colCount = getRegularTableColumnCount(tableId);

    $table.find("tbody").html(`
    <tr class="dt-message-row">
      <td colspan="${colCount}">
        <div class="dt-empty-state">
          ${
            icon
              ? `<div class="dt-empty-icon">
                  <i class="${AppUtils.escapeHtml(icon)}"></i>
                </div>`
              : ""
          }

          ${
            title
              ? `<div class="dt-empty-title">
                  ${AppUtils.escapeHtml(title)}
                </div>`
              : ""
          }

          ${
            message
              ? `<div class="dt-empty-message">
                  ${AppUtils.escapeHtml(message)}
                </div>`
              : ""
          }

          ${
            footer
              ? `<div class="dt-empty-footer">
                  <i class="pe-7s-info"></i>
                  <span>${AppUtils.escapeHtml(footer)}</span>
                </div>`
              : ""
          }
        </div>
      </td>
    </tr>
  `);

    $table
      .removeClass("dt-error-state-table dt-initial-state-table")
      .addClass("dt-empty-state-table");
  }

  function clearRegularTableState(tableId) {
    const $table = $(tableId);

    if (!$table.length) {
      return;
    }

    $table.find("tbody .dt-message-row").remove();

    $table.removeClass(
      "dt-empty-state-table dt-error-state-table dt-initial-state-table",
    );
  }

  return {
    getTableColumnCount,
    highlightLatestRow,

    initMobileStackControls,
    destroyMobileStackControls,

    showMobileStackLoader,
    hideMobileStackLoader,
    showMobileStackInitialState,

    showRegularTableLoader,
    hideRegularTableLoader,
    showRegularTableError,
    showRegularTableEmpty,
    clearRegularTableState,
  };
})();

export { TableModule };
