import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { DataTableModule } from "../components/data-table.js";
import { TableModule } from "../tables/tables.js";
import { AppUtils } from "../utils/utils.js";

const billingInvoiceStatusPage = (() => {
  let initialized = false;
  let eventsBound = false;

  const INVOICED_TABLE_ID = "#invoice-status-table";
  const UNTRACKED_TABLE_ID = "#invoice-untracked-table";

  const INVOICED_TABLE_TITLE = "Invoiced Hours";
  const UNTRACKED_TABLE_TITLE = "Hours Without Status";

  const INVOICED_CACHE_KEY = "invoiceStatusInvoiced";
  const UNTRACKED_CACHE_KEY = "invoiceStatusUntracked";

  const INVOICED_MOBILE_CONTAINER_ID = "#invoice-hours-mobile";

  let requestVersion = 0;

  const tableStates = {
    invoiced: {
      initialLoad: true,
      latestDraw: -1,
      latestCacheIdentity: null,
      forceRefresh: false,
    },

    untracked: {
      initialLoad: true,
      latestDraw: -1,
      latestCacheIdentity: null,
      forceRefresh: false,
    },
  };

  function init() {
    if (initialized) {
      return;
    }

    initialized = true;

    bindEvents();
    loadInvoiceStatus();
  }

  function destroy() {
    if (!initialized) {
      return;
    }

    initialized = false;
    requestVersion++;

    Object.values(tableStates).forEach((state) => {
      state.initialLoad = true;
      state.latestDraw = -1;
      state.latestCacheIdentity = null;
    });

    TableModule.destroyMobileStackControls(INVOICED_TABLE_ID);

    DataTableModule.destroy(INVOICED_TABLE_ID);
    DataTableModule.destroy(UNTRACKED_TABLE_ID);
  }

  function bindEvents() {
    if (eventsBound) {
      return;
    }

    eventsBound = true;

    document.addEventListener("click", handleClick);

    $(document).on(
      "change",
      "#invoice-status-year-filter, #invoice-status-month-filter",
      handleChange,
    );
  }

  function handleClick(event) {
    const button = event.target.closest('[data-action="sync-billing-records"]');

    if (!button) {
      return;
    }

    event.preventDefault();

    AppUtils.confirmAction(
      "syncBillingRecords",
      "Sync Billing Records?",
      "This will scan the client sheets and rebuild the centralized Billing Records sheet. This may take a few moments. Proceed?",
      () => {
        syncBillingRecords(button);
      },
    );
  }

  function handleChange(event) {
    if (
      event.target.id === "invoice-status-year-filter" ||
      event.target.id === "invoice-status-month-filter"
    ) {
      applyFilters();
    }
  }

  async function loadInvoiceStatus(forceRefresh = false) {
    if (forceRefresh) {
      AppUtils.cacheClear(INVOICED_CACHE_KEY);
      AppUtils.cacheClear(UNTRACKED_CACHE_KEY);

      tableStates.invoiced.forceRefresh = true;
      tableStates.untracked.forceRefresh = true;
    }

    requestVersion++;

    try {
      const [sessionId, signature] = await getAuthArgs();

      initInvoiceDataTable("invoiced", sessionId, signature);

      initInvoiceDataTable("untracked", sessionId, signature);
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      console.error("[BillingInvoiceStatus] Failed to initialize:", error);

      DataTableModule.showError(
        INVOICED_TABLE_ID,
        "Unable to load invoice status.",
      );

      DataTableModule.showError(
        UNTRACKED_TABLE_ID,
        "Unable to load hours without status.",
      );
    }
  }

  function populateYearFilter(years = []) {
    const select = document.querySelector("#invoice-status-year-filter");

    if (!select) {
      return;
    }

    const currentValue = select.value || "all";

    const sortedYears = [...new Set(years)]
      .map(Number)
      .filter(Number.isInteger)
      .sort((a, b) => b - a);

    select.innerHTML = `
      <option value="all">All Years</option>

      ${sortedYears
        .map(
          (year) => `
            <option value="${year}">${year}</option>
          `,
        )
        .join("")}
    `;

    select.value =
      currentValue === "all" || sortedYears.includes(Number(currentValue))
        ? currentValue
        : "all";
  }

  function applyFilters() {
    if ($.fn.DataTable.isDataTable(INVOICED_TABLE_ID)) {
      $(INVOICED_TABLE_ID).DataTable().ajax.reload();
    }

    if ($.fn.DataTable.isDataTable(UNTRACKED_TABLE_ID)) {
      $(UNTRACKED_TABLE_ID).DataTable().ajax.reload();
    }
  }

  function parseRecordDate(value) {
    if (!value) {
      return null;
    }

    const parts = String(value).split("-");

    if (parts.length !== 3) {
      return null;
    }

    const year = Number(parts[0]);
    const month = Number(parts[1]);
    const day = Number(parts[2]);

    if (
      !Number.isInteger(year) ||
      !Number.isInteger(month) ||
      !Number.isInteger(day)
    ) {
      return null;
    }

    const date = new Date(year, month - 1, day);

    return Number.isNaN(date.getTime()) ? null : date;
  }

  function formatRecordDate(value) {
    const date = parseRecordDate(value);

    if (!date) {
      return "—";
    }

    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }

  function renderInvoiceSummary(summary = {}) {
    const metrics = summary || {};

    const setMetric = (name, value) => {
      const element = document.querySelector(`[data-invoice-metric="${name}"]`);

      if (element) {
        element.textContent = value;
      }
    };

    setMetric(
      "invoiced-hours",
      AppUtils.formatHours(metrics.invoicedHours ?? 0),
    );

    setMetric(
      "invoiced-records",
      Number(metrics.invoicedRecords ?? 0).toLocaleString(),
    );

    setMetric(
      "clients-invoiced",
      Number(metrics.clientsInvoiced ?? 0).toLocaleString(),
    );

    setMetric(
      "projects-invoiced",
      Number(metrics.projectsInvoiced ?? 0).toLocaleString(),
    );
  }

  function initInvoiceDataTable(recordType, sessionId, signature) {
    const isInvoiced = recordType === "invoiced";

    const tableId = isInvoiced ? INVOICED_TABLE_ID : UNTRACKED_TABLE_ID;

    const tableTitle = isInvoiced
      ? INVOICED_TABLE_TITLE
      : UNTRACKED_TABLE_TITLE;

    const cacheKey = isInvoiced ? INVOICED_CACHE_KEY : UNTRACKED_CACHE_KEY;

    const state = tableStates[recordType];

    const currentVersion = requestVersion;

    state.initialLoad = true;
    state.latestDraw = -1;
    state.latestCacheIdentity = null;

    if (isInvoiced) {
      TableModule.destroyMobileStackControls(tableId);
    }

    DataTableModule.destroy(tableId);

    const columns = [
      {
        data: 0,
        render: (value, type) =>
          type === "display" ? AppUtils.escapeHtml(value ?? "") : (value ?? ""),
      },
      {
        data: 1,
        render: (value, type) =>
          type === "display" ? AppUtils.escapeHtml(value ?? "") : (value ?? ""),
      },
      {
        data: 2,
        render: (value, type) =>
          type === "display" ? AppUtils.escapeHtml(value ?? "") : (value ?? ""),
      },
      {
        data: 3,
        className: "text-center",
        render: (value, type) =>
          type === "display"
            ? AppUtils.formatHours(value ?? 0)
            : Number(value ?? 0),
      },
      {
        data: 4,
        render: (value, type) =>
          type === "display"
            ? AppUtils.escapeHtml(formatRecordDate(value))
            : (value ?? ""),
      },
    ];

    if (isInvoiced) {
      columns.push({
        data: 5,
        className: "text-center",
        render: (value, type) =>
          type === "display"
            ? `<span class="badge bg-warning">INVOICED</span>`
            : (value ?? "INVOICED"),
      });
    }

    DataTableModule.init({
      title: tableTitle,
      tableId,
      debug: false,

      options: {
        serverSide: true,
        processing: true,
        searching: true,
        searchDelay: 350,
        ordering: true,
        orderMulti: false,
        deferRender: true,
        scrollCollapse: true,

        paging: true,

        ...(isInvoiced
          ? {
              pageLength: 25,
              lengthMenu: [10, 25, 50, 100],
            }
          : {
              pageLength: 10,
            }),

        order: [[4, "desc"]],

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info", "pageLength"],
          bottomEnd: ["search", "paging"],
        },

        columns,

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: "getBillingInvoiceddHours",

            args: [
              context.sessionId,
              context.signature,
              recordType,
              context.request,
            ],

            staleCheck: true,

            onSuccess: (result) => {
              if (!result || !Array.isArray(result.records)) {
                fail(new Error("Unable to load invoice records."));
                return;
              }

              done({
                data: result.records,
                recordsTotal: result.recordsTotal ?? 0,
                recordsFiltered: result.recordsFiltered ?? 0,
                summary: result.summary || {},
                availableYears: result.availableYears || [],
              });
            },

            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: 5 * 60 * 1000,
          backgroundRefresh: true,

          getKey: async (dtRequest) => {
            const versionAtRequest = currentVersion;

            const [authSessionId, authSignature] = await getAuthArgs();

            if (!initialized || versionAtRequest !== requestVersion) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            const year = $("#invoice-status-year-filter").val() || "all";

            const month = $("#invoice-status-month-filter").val() || "all";

            const cacheIdentity = DataTableModule.createCacheIdentity(
              cacheKey,
              [authSessionId, authSignature],
              {
                start: request.start,
                length: request.length,
                search: request.search,
                orderColumn: request.orderColumn,
                orderDirection: request.orderDirection,
                year,
                month,
              },
            );

            if (request.draw >= state.latestDraw) {
              state.latestDraw = request.draw;
              state.latestCacheIdentity = cacheIdentity;
            }

            return {
              key: cacheIdentity,

              context: {
                sessionId: authSessionId,
                signature: authSignature,

                request: {
                  ...request,
                  year,
                  month,
                  search: request.search?.value || "",
                },

                requestVersion: versionAtRequest,
                cacheIdentity,
              },
            };
          },

          isCurrent: (context) =>
            !!context &&
            initialized &&
            context.requestVersion === currentVersion &&
            context.requestVersion === requestVersion &&
            context.request.draw === state.latestDraw &&
            context.cacheIdentity === state.latestCacheIdentity,

          shouldBypassCache: () => {
            const shouldBypass = state.forceRefresh;

            state.forceRefresh = false;

            return shouldBypass;
          },

          onCacheMiss: (context) => {
            if (!context) {
              return;
            }

            const table = DataTableModule.getInstance(tableId);
            const hasExistingRows = table && table.rows().any();

            if (!hasExistingRows && state.initialLoad) {
              DataTableModule.showLoaderDelayed(tableId, {
                delay: 3000,
                message: isInvoiced
                  ? "Loading invoiced hours..."
                  : "Loading hours without status...",
                mobileContainerId: isInvoiced
                  ? INVOICED_MOBILE_CONTAINER_ID
                  : null,
              });
            }
          },

          onCachedData: (response) => {
            applyInvoiceResponse(response, recordType);
          },

          onFreshData: (response) => {
            applyInvoiceResponse(response, recordType);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            DataTableModule.clearLoaderDelay(
              tableId,
              isInvoiced ? INVOICED_MOBILE_CONTAINER_ID : null,
            );

            state.initialLoad = false;

            if (!handleInvalidSessionError(error)) {
              const message =
                error?.message || "Unable to load invoice records.";

              console.error(`[BillingInvoiceStatus] ${recordType}:`, error);

              TableModule.showRegularTableError(tableId, message);

              if (isInvoiced) {
                AppUtils.errorDataMobileLoader(
                  message,
                  INVOICED_MOBILE_CONTAINER_ID,
                );
              }
            }
          },

          errorResponse: (request) => ({
            draw: request.draw,
            recordsTotal: 0,
            recordsFiltered: 0,
            data: [],
          }),
        },

        emptyState: isInvoiced
          ? {
              icon: "pe-7s-note2",
              title: "No invoiced hour records found",
              message: "No hour records are currently marked as invoiced.",
            }
          : {
              icon: "pe-7s-attention",
              title: "No hours without status found",
              message: "All available hour records have a billing status.",
            },

        initialState: isInvoiced
          ? {
              icon: "pe-7s-note2",
              title: "Invoiced Hours",
              message:
                "Your invoiced hour records will appear here once loaded.",
            }
          : {
              icon: "pe-7s-attention",
              title: "Hours Without Status",
              message:
                "Records without a billing status will appear here once loaded.",
            },
      },
    });

    if (isInvoiced) {
      initInvoiceMobileControls();
    } else {
      TableModule.initMobileStackControls({
        tableId: "#invoice-untracked-table",
        containerId: "#invoice-untracked-hours-mobile",

        searchable: true,
        sortable: true,
        pagination: true,
        pageSizes: [10, 20, 50],

        sortColumns: [
          { column: 0, label: "Client" },
          { column: 1, label: "Type" },
          { column: 2, label: "Project" },
          { column: 3, label: "Hours" },
          { column: 4, label: "Date" },
        ],

        defaultSortColumn: 4,
        defaultSortDirection: "desc",

        onRender: (rows) => renderInvoiceUntrackedMobileStack(rows),
      });
    }
  }

  function applyInvoiceResponse(response, recordType) {
    if (!response || !Array.isArray(response.data)) {
      return;
    }

    const isInvoiced = recordType === "invoiced";

    const tableId = isInvoiced ? INVOICED_TABLE_ID : UNTRACKED_TABLE_ID;

    const state = tableStates[recordType];

    DataTableModule.clearLoaderDelay(
      tableId,
      isInvoiced ? INVOICED_MOBILE_CONTAINER_ID : null,
    );

    state.initialLoad = false;

    populateYearFilter(response.availableYears || []);

    renderInvoiceSummary(response.summary || {});
  }

  function initInvoiceMobileControls() {
    TableModule.initMobileStackControls({
      tableId: INVOICED_TABLE_ID,
      containerId: INVOICED_MOBILE_CONTAINER_ID,

      searchable: true,
      sortable: true,
      pagination: true,

      pageSizes: [10, 20, 50],

      sortColumns: [
        { column: 0, label: "Client" },
        { column: 1, label: "Type" },
        { column: 2, label: "Project" },
        { column: 3, label: "Hours" },
        { column: 4, label: "Date" },
        { column: 5, label: "Status" },
      ],

      defaultSortColumn: 4,
      defaultSortDirection: "desc",

      onRender: (rows) => renderInvoiceMobileStack(rows),
    });
  }

  function renderInvoiceMobileStack(rows = []) {
    const $container = $(INVOICED_MOBILE_CONTAINER_ID);

    if (!$container.length) {
      return;
    }

    if (!rows.length) {
      $container.html(`
        <div class="admin-client-empty">
          <i class="fa fa-folder-open"></i>
          <strong>No invoiced hour records found</strong>
          <span>No hour records are currently marked as invoiced.</span>
        </div>
      `);

      return;
    }

    const cards = rows.map((record, index) => {
      const client = String(record?.[0] ?? "").trim();
      const type = String(record?.[1] ?? "").trim();
      const project = String(record?.[2] ?? "").trim();
      const hours = Number(record?.[3]) || 0;
      const date = record?.[4];

      return `
        <div class="table-details-mobile-stack-card">

          <div class="table-details-mobile-stack-heading">
            <div class="table-details-mobile-stack-identity">
              <strong>
                ${AppUtils.escapeHtml(client || "Unknown Client")}
              </strong>

              <small>
                ${AppUtils.escapeHtml(project || "No Project")}
              </small>
            </div>

            <span class="badge bg-warning">
              INVOICED
            </span>
          </div>

          <div class="table-details-mobile-stack-summary">

            <div>
              <span>Hours</span>
              <strong>${AppUtils.formatHours(hours)}</strong>
            </div>

            <div>
              <span>Type</span>
              <strong>${AppUtils.escapeHtml(type || "—")}</strong>
            </div>

          </div>

          <div class="table-details-mobile-stack-footer">
            <div>
              <span>Date</span>

              <strong>
                ${AppUtils.escapeHtml(formatRecordDate(date))}
              </strong>
            </div>
          </div>

        </div>
      `;
    });

    $container.html(cards.join(""));
  }

  function renderInvoiceUntrackedMobileStack(rows) {
    const $container = $("#invoice-untracked-hours-mobile");

    if (!$container.length) {return;}

    if (!rows || !rows.length) {
      $container.empty();
      return;
    }

    const html = rows
      .map((row) => {
        const [client, type, project, hours, date] = row;

        return `
        <div class="table-details-mobile-stack-card">
          <div class="table-details-mobile-stack-heading">
            <div class="table-details-mobile-stack-identity">
              <strong class="fw-semibold">
                ${AppUtils.escapeHtml(client || "Unknown Client")}
              </strong>
              <small class="text-muted">
                ${AppUtils.escapeHtml(project || "No Project")}
              </small>
            </div>
          </div>

          <div class="table-details-mobile-stack-metrics">
            <div>
              <span class="text-muted">Type</span>
              <strong>${AppUtils.escapeHtml(type || "—")}</strong>
            </div>

            <div>
              <span class="text-muted">Hours</span>
              <strong>${AppUtils.formatHours(hours ?? 0)}</strong>
            </div>

            <div>
              <span class="text-muted">Date</span>
              <strong>${AppUtils.escapeHtml(formatRecordDate(date) || "—")}</strong>
            </div>
          </div>
        </div>
      `;
      })
      .join("");

    $container.html(html);
  }

  async function syncBillingRecords(button) {
    const $button = $(button);

    const loading = AppUtils.setButtonLoading($button, false, true);

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "syncBillingRecords",
        args: [sessionId, signature],

        onSuccess: (response) => {
          loading.restore();

          if (!response?.success) {
            AppUtils.showError("Unable to sync Billing Records.");
            return;
          }

          AppUtils.cacheClear(INVOICED_CACHE_KEY);
          AppUtils.cacheClear(UNTRACKED_CACHE_KEY);

          loadInvoiceStatus(true);

          AppUtils.showDashboardToast(
            `Billing Records synced: ${response.records} record(s).`,
            "success",
          );
        },

        onError: (error) => {
          loading.restore();

          AppUtils.showError(
            error?.message || "Failed to sync Billing Records.",
          );
        },
      });
    } catch (error) {
      loading.restore();

      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Failed to sync Billing Records.");
    }
  }

  function refreshInvoiceStatus() {
    AppUtils.cacheClear(INVOICED_CACHE_KEY);
    AppUtils.cacheClear(UNTRACKED_CACHE_KEY);

    loadInvoiceStatus(true);
  }

  return {
    init,
    destroy,
    loadInvoiceStatus,
    refreshInvoiceStatus,
  };
})();

export { billingInvoiceStatusPage };

