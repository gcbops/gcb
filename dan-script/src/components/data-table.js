import { AuthorizationUIModule } from "../auth/authorization-ui.js";
import { manageUsersPage } from "../pages/manage-users-page.js";
import { AppUtils } from "../utils/utils.js";
import { ActivityToday } from "../tables/activity-today.js";
import { Select2Module } from "./select2.js";

const DataTableModule = (() => {
  const instances = {};
  const loaderDelayTimers = new Map();

  function init(config = {}) {
    const {
      title = "",
      tableId = "",
      debug = false,
      options = {},
      callback = null,
    } = config;

    const log = (...args) => debug && console.log(...args);
    const error = (...args) => debug && console.error(...args);

    const cleanTitle = String(title || "")
      .toLowerCase()
      .trim();

    log("DataTableModule.init()", {
      title,
      tableId,
      cleanTitle,
    });

    const $table = $(tableId);

    if (!$table.length) {
      error("Table not found:", tableId);
      return null;
    }

    clearEmpty(tableId);

    /*
     * Stop previous Activity Today refresh.
     */
    if (cleanTitle === "activity today") {
      ActivityToday.stopRefresh();
    }

    /*
     * Destroy existing DataTable.
     */
    destroy(tableId);

    /*
     * Detect total columns from thead.
     */
    const totalColumns = $table.find("thead tr:first th").length;
    let initialDataLoaded =
      !options.initialState || Array.isArray(options.data);

    /*
     * Build default DataTable options.
     */
    const tableOptions = {
      responsive: true,

      language: {
        processing: "",
        loadingRecords: "",
        emptyTable: "",
        zeroRecords: "",
      },

      layout: {
        topStart: ["pageLength"],
        topEnd: ["search"],
        bottomStart: ["info"],
        bottomEnd: ["paging"],
      },

      paging: true,
      pageLength: 10,

      lengthMenu: [10, 25, 50, 100],

      // Add data-row (optional) and data-col to cells
      createdRow(row, data, dataIndex) {
        $(row).attr("data-row", dataIndex);
      },

      createdCell(td, cellData, rowData, rowIndex, colIndex) {
        $(td).attr("data-col", colIndex);
      },

      drawCallback() {
        const api = this.api();
        const pageInfo = api.page.info();

        const hasMultiplePages = pageInfo.pages > 1;

        $(api.table().container())
          .find(".dt-paging")
          .toggleClass("d-none", !hasMultiplePages);

        AuthorizationUIModule.applyActionPermissions();

        /*
         * Initial state while the first request is pending.
         */
        if (options.initialState && !initialDataLoaded) {
          const $tbody = $(api.table().body());

          if (!$tbody.find(".dt-initial-state").length) {
            showInitialState(tableId, options.initialState);
          }

          return;
        }

        /*
         * Optional reusable empty state.
         */
        if (options.emptyState) {
          const isEmpty = pageInfo.recordsDisplay === 0;
          const $tbody = $(api.table().body());

          if (isEmpty) {
            if (!$tbody.find(".dt-empty-state").length) {
              showEmpty(tableId, {
                ...options.emptyState,
                destroyDatatable: false,
              });
            }
          } else {
            clearEmpty(tableId);
          }
        }
      },

      initComplete() {
        log("DataTable initComplete:", tableId);

        const api = this.api();

        const $container = $(api.table().container());

        const controls = [
          {
            selector: ".dt-search",
            enabled: tableOptions.searching !== false,
            readyClass: "dt-search-ready",
          },
          {
            selector: ".dt-info",
            enabled: tableOptions.info !== false,
            readyClass: "dt-info-ready",
          },
          {
            selector: ".dt-length",
            enabled: tableOptions.lengthChange !== false,
            readyClass: "dt-length-ready",
          },
          {
            selector: ".dt-paging",
            enabled: tableOptions.paging !== false,
            readyClass: "dt-paging-ready",
          },
        ];

        controls.forEach(({ selector, enabled, readyClass }) => {
          const $control = $container.find(selector);

          if (enabled && $control.length) {
            $control.addClass(readyClass);
          }
        });

        /*
         * Initialize DataTables length selector with Select2.
         */
        if (tableOptions.lengthChange !== false) {
          const $lengthControl = $container.find(".dt-length").first();
          const $lengthSelect = $lengthControl.find("select").first();

          if ($lengthSelect.length) {
            $lengthControl.addClass("dt-length-select2");

            $lengthSelect
              .removeClass("form-select form-select-sm")
              .addClass("custom-select js-select2 select2-xs");

            if (typeof Select2Module !== "undefined") {
              Select2Module.init($lengthSelect);
            }
          }
        }

        // If the table itself has .table-hovered, also add it to tbody
        if ($table.hasClass("table-hovered")) {
          $table.find("tbody").addClass("table-hovered");
        }

        // Apply min-height for "client activity"
        if (cleanTitle === "activity today") {
          const $wrapper = $table
            .closest(".dataTable-wrapper, .dataTables_wrapper, div")
            .first();

          if ($wrapper.length) {
            $wrapper.css("min-height", "200px");
          } else {
            $table.css("min-height", "200px");
            $table.find("tbody").css("min-height", "200px");
          }
        }

        applyColumnHeaderAlignments($table, options.columnAlignments);

        if (typeof callback === "function") {
          callback(api);
        }
      },
    };

    applyDataTableOptions(tableOptions, options);

    // Support pageSizes as a shorthand for DataTables lengthMenu.
    // Resolve page sizes.
    if (Array.isArray(options.pageSizes)) {
      tableOptions.lengthMenu = options.pageSizes;
    } else if (options.pageLength) {
      tableOptions.lengthMenu = [
        ...new Set([options.pageLength, 10, 25, 50, 100]),
      ];
    }

    /*
     * Reusable batch caching for server-side tables.
     */
    const usesBatchCache =
      options.batchCache?.enabled && typeof tableOptions.ajax === "function";

    if (usesBatchCache) {
      const cachedAjax = createBatchCachedAjax(
        tableOptions.ajax,
        options.batchCache,
        log,
        $table[0],
      );

      tableOptions.ajax = (request, done, settings, context, fail) => {
        const handleInitialState = () => {
          if (!initialDataLoaded) {
            initialDataLoaded = true;
            clearEmpty(tableId);
          }
        };

        return cachedAjax(
          request,
          (...args) => {
            handleInitialState();
            done(...args);
          },
          settings,
          context,
          (...args) => {
            handleInitialState();
            fail?.(...args);
          },
        );
      };
    }

    if (!usesBatchCache && typeof tableOptions.ajax === "function") {
      const originalAjax = tableOptions.ajax;

      tableOptions.ajax = (request, done, settings, context, fail) => {
        const handleInitialState = () => {
          if (!initialDataLoaded) {
            initialDataLoaded = true;
            clearEmpty(tableId);
          }
        };

        return originalAjax(
          request,
          (...args) => {
            handleInitialState();
            done(...args);
          },
          settings,
          context,
          (...args) => {
            fail?.(...args);
          },
        );
      };
    }

    /*
     * Priority columns for responsive behavior.
     */
    const priorityMap = {
      "activity today": [0, -1],
      clients: [0, 1],
      "reports overview": [2, -1],
      "report history": [2, -1],
      activity: [0, 1, 2],
      "project directory": [1, 3],
      "paid hours": [0, 3],
      "owed hours": [0, 3],
      "invoiced hours": [0, 3],
      "hours without status": [0, 3],
      "yearly performance": [0, 1, 5],
      "billing records export": [4, 5, -1],
      "backup history": [0, -1],
      "manage users": [0, 5],
    };

    const priorityColumns = priorityMap[cleanTitle] || [];

    // Start with an empty columnDefs array
    tableOptions.columnDefs = tableOptions.columnDefs || [];

    // 1) Responsive priorities (if any)
    if (priorityColumns.length) {
      tableOptions.columnDefs.push(
        ...withResponsivePriorities(totalColumns, priorityColumns),
      );
    }

    applyColumnAlignments(tableOptions, options.columnAlignments);

    if (cleanTitle === "activity today") {
      log("Initializing Activity Today");

      // Client column (index 0)
      tableOptions.columnDefs.push({
        targets: 0,
        orderable: true,
        render: ActivityToday.renderActivityClientCell,
      });

      // Status column (index 2)
      tableOptions.columnDefs.push({
        targets: 2,
        className: "text-center",
        render: ActivityToday.renderActivityStatusCell,
      });

      // Asana column (index 3)
      tableOptions.columnDefs.push({
        targets: 3,
        className: "text-center",
        orderable: false,
        searchable: false,
        render: ActivityToday.renderAsanaCell,
      });

      // Charged Hour column (index 6)
      tableOptions.columnDefs.push({
        targets: 6,
        className: "text-center",
        render: ActivityToday.renderActivityChargedHourCell,
      });

      // Report Status column (index 7)
      tableOptions.columnDefs.push({
        targets: 7,
        className: "text-center",
        render: ActivityToday.renderActivityReportStatusCell,
      });

      // Action column (index 8)
      tableOptions.columnDefs.push({
        targets: -1,
        className: "action-btn-group",
        orderable: false,
        searchable: false,

        render: (_data, _type, row) =>
          ActivityToday.buildActionButtons(row).html(),
      });
    }

    /*
     * Create DataTable.
     */
    const instance = $table.DataTable(tableOptions);

    instances[tableId] = instance;

    /*
     * Render initial state while the first AJAX request is pending.
     */
    if (options.initialState && !initialDataLoaded) {
      showInitialState(tableId, options.initialState);
    }

    if (usesBatchCache) {
      const wrapper = instance.table().container();

      $(wrapper).addClass("dt-batch-initial-loading");

      log("[BatchCache][Initial] CLASS ADDED:", {
        tableId,
        wrapperClass: wrapper.className,
        hasClass: $(wrapper).hasClass("dt-batch-initial-loading"),
      });
    }

    log("DataTable instance stored:", tableId);

    /*
     * Activity Today setup.
     */
    if (cleanTitle === "project directory") {
      ActivityToday.setupTaskForm();
    }

    if (cleanTitle === "activity today") {
      ActivityToday.setupFilters(instance);
      ActivityToday.setupTaskForm();
      ActivityToday.setupSheetViewButton();
      ActivityToday.startRefresh(tableId);
    }

    log("DataTable initialized:", tableId);

    return instance;
  }

  function destroy(tableId) {
    if (!tableId) {
      return;
    }

    const normalizedId = normalizeTableId(tableId);

    hideLoader(normalizedId);

    const instance = instances[normalizedId];
    const $table = $(normalizedId);

    /*
     * Stop page-specific refresh logic.
     */
    if (normalizedId === "#activity-today") {
      ActivityToday.stopRefresh();
    }

    if (normalizedId === "#manage-users-table") {
      manageUsersPage.stopRefresh();
    }

    /*
     * Remove our reference immediately.
     *
     * This prevents destroyAll() or another lifecycle
     * call from attempting to destroy the same instance
     * again.
     */
    delete instances[normalizedId];

    /*
     * Table no longer exists in the current DOM.
     */
    if (!$table.length) {
      return;
    }

    /*
     * Table exists but DataTables no longer recognizes it.
     */
    if (!$.fn.DataTable.isDataTable($table[0])) {
      return;
    }

    /*
     * If we have a tracked instance, use it.
     * Otherwise get the instance directly from DataTables.
     */
    const dataTable = instance || $table.DataTable();

    /*
     * Make sure the DataTables wrapper and table
     * are still attached to the document.
     *
     * During SPA navigation, the page content can
     * already have been replaced before destroy()
     * executes.
     */
    const tableElement = $table[0];

    if (!tableElement.isConnected || !document.contains(tableElement)) {
      return;
    }

    try {
      dataTable.destroy();
    } catch (err) {
      /*
       * DataTables can throw NotFoundError when its
       * internal DOM references are stale.
       *
       * The table is already being removed by SPA
       * navigation, so there is nothing useful left
       * for us to restore.
       */
      console.warn("DataTable cleanup skipped:", normalizedId, err);
    }
  }
  
  function createBatchCachedAjax(
    ajaxFn,
    config = {},
    log = () => {},
    tableElement = null,
  ) {
    const {
      getKey,
      expiry,
      backgroundRefresh = true,

      isValidResponse = (response) =>
        response &&
        typeof response === "object" &&
        Array.isArray(response.data),

      isCurrent = () => true,
      shouldBypassCache = () => false,

      onCachedData,
      onFreshData,
      onError,
      errorResponse,
      onCacheMiss,

      onBackgroundRefreshStart,
      onBackgroundRefreshComplete,
    } = config;

    const refreshing = new Set();

    let initialLoadPending = true;

    function getTableWrapper() {
      if (!tableElement) {
        console.error("[BatchCache][Initial] Table element not provided.");
        return null;
      }

      const wrapper = $(tableElement).closest(
        ".dt-container, .dataTables_wrapper",
      )[0];

      log("[BatchCache][Initial] Wrapper lookup:", {
        tableId: tableElement.id,
        wrapperFound: !!wrapper,
        wrapperClass: wrapper?.className || null,
      });

      return wrapper;
    }

    function finishInitialLoad(reason = "unknown") {
      log("[BatchCache][Initial] FINISH requested:", {
        pending: initialLoadPending,
        reason,
      });

      if (!initialLoadPending) {
        return;
      }

      const wrapper = getTableWrapper();

      if (!wrapper) {
        console.error("[BatchCache][Initial] Wrapper not found.");
        return;
      }

      $(wrapper).removeClass(
        "dt-batch-initial-loading dt-batch-filter-loading",
      );

      initialLoadPending = false;

      log("[BatchCache][Initial] FINISHED:", {
        tableId: tableElement?.id,
        wrapperClass: wrapper.className,
        hasClass: $(wrapper).hasClass("dt-batch-initial-loading"),
      });
    }

    function safelyCall(fn, ...args) {
      if (typeof fn !== "function") {
        return;
      }

      try {
        return fn(...args);
      } catch (error) {
        log("[BatchCache] Hook failed:", error);
      }
    }

    function createResponse(response, request) {
      return {
        ...response,
        draw: request.draw,
      };
    }

    function runFetch({
      request,
      settings,
      context,
      key,
      callback,
      isBackground = false,
      refreshToken = null,
    }) {
      let settled = false;

      const releaseRefresh = () => {
        if (isBackground && key) {
          refreshing.delete(key);
        }
      };

      const done = (response) => {
        if (settled) {
          return;
        }

        if (!isCurrent(context, request)) {
          if (isBackground) {
            console.warn("[BatchCache] Background response ignored (stale):", {
              key,
              draw: request.draw,
            });
          } else {
            finishInitialLoad("stale-response");
          }

          settled = true;
          releaseRefresh();
          return;
        }

        if (!isValidResponse(response)) {
          fail(new Error("Invalid server response."));
          return;
        }

        settled = true;
        releaseRefresh();

        if (isBackground) {
          log("[BatchCache] Background refresh succeeded:", {
            key,
            draw: request.draw,
            records: response.data.length,
          });
        }

        if (!isBackground) {
          finishInitialLoad("fresh-response");
        }

        // Cache the fresh response.
        if (key) {
          try {
            AppUtils.cacheSet(key, response, expiry);
          } catch (error) {
            log("[BatchCache] Cache write failed:", error);
          }
        }

        safelyCall(onFreshData, response, context, request, isBackground);

        if (typeof callback === "function") {
          callback(createResponse(response, request));
        }

        if (isBackground) {
          safelyCall(
            onBackgroundRefreshComplete,
            refreshToken,
            response,
            context,
            request,
          );
        }
      };

      const fail = (error) => {
        if (settled) {
          return;
        }

        settled = true;
        releaseRefresh();

        if (isBackground) {
          console.error("[BatchCache] Background refresh failed:", {
            key,
            draw: request.draw,
            error: error?.message || error,
          });
        }

        if (!isCurrent(context, request)) {
          return;
        }

        if (!isBackground) {
          finishInitialLoad("fetch-error");
        }

        safelyCall(onError, error, context, request, isBackground);

        if (!isBackground && typeof callback === "function") {
          const fallback =
            typeof errorResponse === "function"
              ? errorResponse(request, error, context)
              : {
                  draw: request.draw,
                  recordsTotal: 0,
                  recordsFiltered: 0,
                  data: [],
                };

          callback(fallback);
        }

        if (isBackground) {
          safelyCall(
            onBackgroundRefreshComplete,
            refreshToken,
            null,
            context,
            request,
          );
        }
      };

      try {
        ajaxFn(request, done, settings, context, fail);
      } catch (error) {
        fail(error);
      }
    }

    return function (request, callback, settings) {
      let context = null;

      log("[BatchCache][Initial] AJAX INVOKED:", {
        draw: request.draw,
        pending: initialLoadPending,
        settingsWrapper: !!settings?.nTableWrapper,
        table: settings?.nTable?.id || null,
      });

      log("[BatchCache] Request:", {
        draw: request.draw,
        start: request.start,
        length: request.length,
        search: request.search?.value || "",
      });

      Promise.resolve()
        .then(() => getKey(request, settings))
        .then((result) => {
          if (!result) {
            console.warn(
              "[BatchCache] Request skipped: getKey returned no result.",
            );

            finishInitialLoad("stale-response-2");
            return;
          }

          const cacheInfo =
            typeof result === "string"
              ? { key: result, context: null }
              : result;

          const key = cacheInfo.key;
          context = cacheInfo.context ?? null;

          log("[BatchCache] Cache key:", key);

          if (!isCurrent(context, request)) {
            console.warn(
              "[BatchCache] Request ignored (stale before cache lookup):",
              {
                key,
                draw: request.draw,
              },
            );

            finishInitialLoad("empty-cache-key");
            return;
          }

          if (typeof key !== "string" || !key.trim()) {
            log("[BatchCache] No valid cache key. Fetching directly.");

            runFetch({
              request,
              settings,
              context,
              callback,
            });

            return;
          }

          let cached = null;

          if (!shouldBypassCache(context, request)) {
            try {
              cached = AppUtils.cacheGet(key, expiry);
            } catch (error) {
              log("[BatchCache] Cache read failed:", error);
            }
          }

          const cacheHit = isValidResponse(cached);

          if (!cacheHit) {
            log("[BatchCache] Cache miss. Fetching fresh data:", key);

            safelyCall(onCacheMiss, context, request);

            runFetch({
              request,
              settings,
              context,
              key,
              callback,
            });

            return;
          }

          // 1. Render cached response immediately.
          log("[BatchCache] Serving cached data:", {
            key,
            draw: request.draw,
            records: cached.data.length,
          });

          finishInitialLoad("cache-hit");

          safelyCall(onCachedData, cached, context, request);

          callback(createResponse(cached, request));

          // 2. Refresh in the background.
          if (!backgroundRefresh) {
            log("[BatchCache] Background refresh disabled:", key);
            return;
          }

          if (refreshing.has(key)) {
            log("[BatchCache] Background refresh already running:", key);
            return;
          }

          refreshing.add(key);

          log("[BatchCache] Background refresh started:", {
            key,
            draw: request.draw,
            start: request.start,
            search: request.search?.value || "",
          });

          const refreshToken = safelyCall(
            onBackgroundRefreshStart,
            context,
            request,
          );

          runFetch({
            request,
            settings,
            context,
            key,
            callback,
            isBackground: true,
            refreshToken,
          });
        })
        .catch((error) => {
          console.error("[BatchCache] Request failed:", error);

          if (!isCurrent(context, request)) {
            return;
          }

          finishInitialLoad("ajax-catch");

          safelyCall(onError, error, context, request, false);

          if (typeof callback === "function") {
            const fallback =
              typeof errorResponse === "function"
                ? errorResponse(request, error, context)
                : {
                    draw: request.draw,
                    recordsTotal: 0,
                    recordsFiltered: 0,
                    data: [],
                  };

            callback(fallback);
          }
        });
    };
  }

  function createServerSideAjax(config = {}) {
    const { fetchData, getParams = () => ({}), onError = null } = config;

    if (typeof fetchData !== "function") {
      throw new Error(
        "DataTableModule.createServerSideAjax requires fetchData.",
      );
    }

    return (request, callback, settings, context, fail) => {
      const emptyResponse = {
        draw: request.draw,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      };

      const handleError = (error) => {
        console.error("[DataTable] Server-side request failed:", error);

        if (typeof fail === "function") {
          fail(error);
          return;
        }

        if (typeof onError === "function") {
          onError(error, request);
        }

        callback(emptyResponse);
      };

      try {
        const params = getParams(request);

        fetchData(
          request,
          params,
          (response) => {
            if (
              !response ||
              !Array.isArray(response.data) ||
              !Number.isFinite(Number(response.recordsTotal)) ||
              !Number.isFinite(Number(response.recordsFiltered))
            ) {
              handleError(new Error("Invalid DataTables server response."));
              return;
            }

            callback({
              ...response,
              draw: request.draw,
            });
          },
          handleError,
        );
      } catch (error) {
        handleError(error);
      }
    };
  }

  function applyDataTableOptions(tableOptions, options = {}) {
    /*
     * Layout customization
     */
    if (options.layout) {
      tableOptions.layout = {
        ...tableOptions.layout,
        ...options.layout,
      };
    }

    /*
     * Feature visibility
     */
    if (options.hideSearch) {
      tableOptions.layout.topEnd = null;
    }

    if (options.hideLengthMenu) {
      tableOptions.layout.topStart = removeLayoutFeature(
        tableOptions.layout.topStart,
        "pageLength",
      );

      tableOptions.lengthChange = false;
    }

    if (options.hideInfo) {
      tableOptions.layout.bottomStart = null;
    }

    if (options.hidePagination) {
      tableOptions.layout.bottomEnd = null;
      tableOptions.paging = false;
    }

    if (options.hideAllControls) {
      tableOptions.layout = {
        topStart: null,
        topEnd: null,
        bottomStart: null,
        bottomEnd: null,
      };

      tableOptions.paging = false;
      tableOptions.lengthChange = false;
      tableOptions.info = false;
    }

    /*
     * Behavior overrides
     */
    if (typeof options.responsive === "boolean") {
      tableOptions.responsive = options.responsive;
    }

    if (typeof options.paging === "boolean") {
      tableOptions.paging = options.paging;

      if (!options.paging) {
        tableOptions.layout.bottomEnd = removeLayoutFeature(
          tableOptions.layout.bottomEnd,
          "paging",
        );
      }
    }

    if (typeof options.info === "boolean") {
      tableOptions.info = options.info;

      if (!options.info) {
        tableOptions.layout.bottomStart = null;
      }
    }

    if (typeof options.lengthChange === "boolean") {
      tableOptions.lengthChange = options.lengthChange;

      if (!options.lengthChange) {
        tableOptions.layout.topStart = removeLayoutFeature(
          tableOptions.layout.topStart,
          "pageLength",
        );
      }
    }

    if (options.pageLength) {
      tableOptions.pageLength = options.pageLength;
    }

    if (options.lengthMenu) {
      tableOptions.lengthMenu = options.lengthMenu;
    }

    if (options.scrollY) {
      tableOptions.scrollY = options.scrollY;

      tableOptions.scrollCollapse = options.scrollCollapse !== false;
    }

    if (typeof options.scrollCollapse === "boolean") {
      tableOptions.scrollCollapse = options.scrollCollapse;
    }

    if (options.order) {
      tableOptions.order = options.order;
    }

    // =====================================================
    // SERVER-SIDE PROCESSING
    // =====================================================

    if (options.serverSide !== undefined) {
      tableOptions.serverSide = options.serverSide;
    }

    if (options.processing !== undefined) {
      tableOptions.processing = options.processing;
    }

    if (options.ajax !== undefined) {
      tableOptions.ajax = options.ajax;
    }

    if (options.columns !== undefined) {
      tableOptions.columns = options.columns;
    }

    if (options.searching !== undefined) {
      tableOptions.searching = options.searching;
    }

    if (options.searchDelay !== undefined) {
      tableOptions.searchDelay = options.searchDelay;
    }

    if (options.orderMulti !== undefined) {
      tableOptions.orderMulti = options.orderMulti;
    }

    if (options.deferRender !== undefined) {
      tableOptions.deferRender = options.deferRender;
    }
  }

  function withResponsivePriorities(
    totalColumns,
    priorityCols,
    priorityValue = 1,
    defaultPriority = 3,
  ) {
    const normalized = priorityCols.map((i) =>
      i === -1 ? totalColumns - 1 : i,
    );
    const prioritySet = new Set(normalized);
    const columnDefs = [];

    for (let i = 0; i < totalColumns; i++) {
      const isPriority = prioritySet.has(i);

      columnDefs.push({
        targets: i,
        responsivePriority: isPriority ? priorityValue : defaultPriority,
        ...(isPriority ? {} : { className: "dt-center" }),
      });
    }

    return columnDefs;
  }

  function destroyAll() {
    Object.keys(instances).forEach((tableId) => {
      destroy(tableId);
    });

    ActivityToday.stopRefresh();
    manageUsersPage.stopRefresh();
  }

  function applyColumnAlignments(tableOptions, alignments = {}) {
    const mergedAlignments = {
      first: "left",
      ...alignments,
    };

    const alignmentClasses = {
      left: "dt-align-left",
      center: "dt-align-center",
      right: "dt-align-right",
    };

    Object.entries(mergedAlignments).forEach(([target, alignment]) => {
      const className = alignmentClasses[alignment];

      if (!className) {
        return;
      }

      tableOptions.columnDefs.push({
        targets: normalizeColumnTarget(target),
        className,
      });
    });
  }

  function normalizeColumnTarget(target) {
    if (target === "first") {
      return 0;
    }

    if (target === "last") {
      return -1;
    }

    if (target === "_all") {
      return "_all";
    }

    if (Array.isArray(target)) {
      return target.map((item) => normalizeColumnTarget(item));
    }

    const numeric = Number(target);

    return Number.isNaN(numeric) ? target : numeric;
  }

  function applyColumnHeaderAlignments($table, alignments = {}) {
    const mergedAlignments = {
      first: "left",
      ...alignments,
    };

    const $headers = $table.find("thead th");

    Object.entries(mergedAlignments).forEach(([target, alignment]) => {
      const normalizedTarget = normalizeColumnTarget(target);

      const $header = resolveColumnTargets($headers, normalizedTarget);

      if (!$header.length) {
        return;
      }

      $header.removeClass("text-start text-center text-end");

      if (alignment === "left") {
        $header.addClass("text-start");
      }

      if (alignment === "center") {
        $header.addClass("text-center");
      }

      if (alignment === "right") {
        $header.addClass("text-end");
      }
    });
  }

  function removeLayoutFeature(layoutValue, featureName) {
    if (!layoutValue) {
      return null;
    }

    if (Array.isArray(layoutValue)) {
      const filtered = layoutValue.filter((feature) => {
        const name =
          typeof feature === "string" ? feature : Object.keys(feature)[0];

        return name !== featureName;
      });

      return filtered.length ? filtered : null;
    }

    if (
      typeof layoutValue === "object" &&
      Object.keys(layoutValue)[0] === featureName
    ) {
      return null;
    }

    return layoutValue;
  }

  function resolveColumnTargets($headers, target) {
    if (target === "_all") {
      return $headers;
    }

    if (target === -1) {
      return $headers.last();
    }

    if (typeof target === "number") {
      return $headers.eq(target);
    }

    if (Array.isArray(target)) {
      const $matched = $();

      target.forEach((item) => {
        const $item = resolveColumnTargets($headers, item);

        if ($item.length) {
          $matched.push($item[0]);
        }
      });

      return $matched;
    }

    return $();
  }

  function getColumnCount(tableId) {
    const $table = $(tableId);

    if (!$table.length) {
      return 1;
    }

    return $table.find("thead th").length || 1;
  }

  function getInstance(tableId) {
    return instances[tableId] || null;
  }

  function normalizeTableId(tableId) {
    if (!tableId) {
      return tableId;
    }

    const value = String(tableId).trim();

    return value.startsWith("#") ? value : `#${value}`;
  }

  function showLoader(
    tableId,
    message = "Loading table...",
    scrollToTop = false,
  ) {
    const normalizedId = normalizeTableId(tableId);
    const $table = $(normalizedId);

    if (!$table.length) {return;}

    const $wrapper = $(`${normalizedId}_wrapper`);

    // Prefer DataTables scroll body when initialized.
    const $scrollBody = $wrapper
      .find(".dt-scroll-body, .dataTables_scrollBody")
      .first();

    // Initial loading fallback.
    const $container = $scrollBody.length
      ? $scrollBody
      : $table.parent(".table-responsive").length
        ? $table.parent(".table-responsive")
        : $table.parent();

    if (!$container.length) {return;}

    if (scrollToTop && $scrollBody.length) {
      $scrollBody.scrollTop(0);
    }

    // Hide DataTables processing indicator while our custom loader is active.
    $wrapper.addClass("dt-batch-filter-loading");

    // Prevent duplicate overlays.
    const $existingOverlay = $container.children(".dt-loading-overlay");

    if ($existingOverlay.length) {
      $existingOverlay.find(".dt-loading-text").text(message);
      return;
    }

    if ($container.css("position") === "static") {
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

  function hideLoader(tableId) {
    const normalizedId = normalizeTableId(tableId);
    const $table = $(normalizedId);

    if (!$table.length) {return;}

    const $wrapper = $(`${normalizedId}_wrapper`);

    const $containers = $table
      .parent()
      .add($table.closest(".table-responsive"))
      .add($wrapper)
      .add($wrapper.find(".dt-scroll-body, .dataTables_scrollBody"));

    $wrapper.removeClass("dt-batch-filter-loading");

    $containers.each(function () {
      $(this)
        .removeClass("dt-table-scroll-locked")
        .children(".dt-loading-overlay")
        .remove();
    });
  }

  function showError(tableId, options = {}) {
    const $table = $(tableId);

    if (!$table.length) {return;}

    destroy(tableId);

    const settings =
      typeof options === "string" ? { message: options } : options || {};

    const {
      icon = "pe-7s-attention",
      title = "Unable to load data",
      message = "Something went wrong while retrieving the records. Please try again.",
      footer = "If the problem persists, please contact support.",
    } = settings;

    const colCount = getColumnCount(tableId);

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

    $table.removeClass("dt-empty-state-table").addClass("dt-error-state-table");
  }

  function showEmpty(tableId, options = {}) {
    const $table = $(tableId);

    if (!$table.length) {return;}

    const settings =
      typeof options === "string" ? { title: options } : options || {};

    const {
      icon = "pe-7s-server",
      title = "No records found",
      message = "There are currently no records available to display. Records will appear here once data becomes available.",
      footer = "Your table is ready for new records.",
      destroyDatatable = true,
    } = settings;

    // Destroy DataTable only when explicitly enabled.
    if (destroyDatatable) {
      destroy(tableId);
    }
    
    const colCount = getColumnCount(tableId);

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

    $table.removeClass("dt-error-state-table").addClass("dt-empty-state-table");
  }

  function showInitialState(tableId, options = {}) {
    const $table = $(tableId);

    if (!$table.length) {return;}

    const {
      icon = "pe-7s-server",
      title = "Getting started",
      message = "Data will appear here once it becomes available.",
      footer = "",
    } = options;

    const colCount = getColumnCount(tableId);

    $table.find("tbody").html(`
    <tr class="dt-message-row dt-initial-state-row">
      <td colspan="${colCount}">
        <div
          class="dt-empty-state dt-initial-state"
        >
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
      .removeClass("dt-empty-state-table dt-error-state-table")
      .addClass("dt-initial-state-table");
  }
  
  function showLoaderDelayed(
    tableId,
    { delay = 3000, message = "Loading...", mobileContainerId = null } = {},
  ) {
    // Clear any previous timer for this table.
    clearLoaderDelay(tableId);

    const timer = setTimeout(
      () => {
        loaderDelayTimers.delete(tableId);

        showLoader(tableId, message);

        if (mobileContainerId) {
          AppUtils.showDataMobileLoader(message, mobileContainerId);
        }
      },
      Math.max(0, Number(delay) || 0),
    );

    loaderDelayTimers.set(tableId, timer);
  }

  function clearLoaderDelay(tableId, mobileContainerId = null) {
    const timer = loaderDelayTimers.get(tableId);

    if (timer) {
      clearTimeout(timer);
      loaderDelayTimers.delete(tableId);
    }

    hideLoader(tableId);

    if (mobileContainerId) {
      AppUtils.hideDataMobileLoader(mobileContainerId);
    }
  }

  function clearEmpty(tableId) {
    const $table = $(tableId);

    if (!$table.length) {return;}

    $table.find("tbody .dt-message-row").remove();

    $table.removeClass(
      "dt-empty-state-table dt-error-state-table dt-initial-state-table",
    );
  }

  function createCacheIdentity(prefix, identity, query) {
    const hash = (value) => {
      const string = typeof value === "string"
        ? value
        : JSON.stringify(value ?? "");

      let result = 2166136261;

      for (let i = 0; i < string.length; i++) {
        result ^= string.charCodeAt(i);
        result = Math.imul(result, 16777619);
      }

      return (result >>> 0).toString(36);
    };

    return [
      prefix,
      hash(identity),
      hash(query),
    ].join("_");
  }

  function normalizeRequest(dtRequest = {}) {
    return {
      draw: Number(dtRequest.draw) || 0,
      start: Number(dtRequest.start) || 0,
      length: Number(dtRequest.length) || 10,
      search: String(dtRequest.search?.value || "").trim(),
      orderColumn: Number(dtRequest.order?.[0]?.column ?? 0),
      orderDirection: dtRequest.order?.[0]?.dir === "desc" ? "desc" : "asc",
    };
  }

  return {
    init,
    getInstance,
    normalizeTableId,
    destroy,
    destroyAll,
    hideLoader,

    showLoader,
    getColumnCount,
    showError,
    showEmpty,
    showInitialState,
    showLoaderDelayed,
    clearLoaderDelay,

    createCacheIdentity,
    createServerSideAjax,
    normalizeRequest,
  };
})();

export { DataTableModule };
