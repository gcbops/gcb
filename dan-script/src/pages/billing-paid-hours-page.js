import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { DataTableModule } from "../components/data-table.js";
import { TableModule } from "../tables/tables.js";
import { AppUtils } from "../utils/utils.js";

const billingPaidHoursPage = (() => {
  let initialized = false;
  let eventsBound = false;

  const TABLE_ID = "#paid-hours-table";
  const TABLE_TITLE = "Paid Hours";
  const CACHE_KEY = "paidHours";

  let paidHoursRequestVersion = 0;
  let forcePaidHoursRefresh = false;

  const MOBILE_CONTAINER_ID = "#paid-hours-mobile";

  let paidHoursInitialLoad = true;
  let paidHoursLatestDraw = -1;
  let paidHoursLatestCacheIdentity = null;

  function init() {
    if (initialized) {
      return;
    }

    initialized = true;

    bindEvents();
    loadPaidHours();
  }

  function destroy() {
    if (!initialized) {
      return;
    }

    initialized = false;
    paidHoursInitialLoad = true;
    paidHoursRequestVersion++;

    TableModule.destroyMobileStackControls(TABLE_ID);
    DataTableModule.destroy(TABLE_ID);
  }

  function bindEvents() {
    if (eventsBound) {
      return;
    }

    eventsBound = true;

    document.addEventListener("click", handleClick);

    $(document).on(
      "change",
      "#paid-hours-year-filter, #paid-hours-month-filter",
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
      event.target.id === "paid-hours-year-filter" ||
      event.target.id === "paid-hours-month-filter"
    ) {
      applyFilters();
    }
  }

  async function loadPaidHours(forceRefresh = false) {
    if (forceRefresh) {
      forcePaidHoursRefresh = true;
      AppUtils.cacheClear(CACHE_KEY);
    }

    try {
      const [sessionId, signature] = await getAuthArgs();

      initPaidHoursDataTable(sessionId, signature, true);
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      DataTableModule.showError(TABLE_ID, "Unable to load paid hours.");
    }
  }

  function populateYearFilter(years = []) {
    const select = document.querySelector("#paid-hours-year-filter");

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
    if (!$.fn.DataTable.isDataTable(TABLE_ID)) {
      return;
    }

    $(TABLE_ID).DataTable().ajax.reload();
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

  function renderPaidHoursSummary(summary) {
    const metrics = summary || {};

    const setMetric = (name, value) => {
      const element = document.querySelector(`[data-paid-metric="${name}"]`);

      if (element) {
        element.textContent = value;
      }
    };

    setMetric("paid-hours", AppUtils.formatHours(metrics.paidHours ?? 0));

    setMetric("paid-rate", AppUtils.formatPercent(metrics.paidRate ?? 0));

    setMetric(
      "paid-records",
      Number(metrics.paidRecords ?? 0).toLocaleString(),
    );

    setMetric(
      "clients-paid",
      Number(metrics.clientsPaid ?? 0).toLocaleString(),
    );

    setMetric(
      "projects-paid",
      Number(metrics.projectsPaid ?? 0).toLocaleString(),
    );
  }

  function initPaidHoursDataTable(sessionId, signature, log = false) {
    paidHoursRequestVersion++;
    paidHoursInitialLoad = true;
    paidHoursLatestDraw = -1;
    paidHoursLatestCacheIdentity = null;

    TableModule.destroyMobileStackControls(TABLE_ID);
    DataTableModule.destroy(TABLE_ID);

    DataTableModule.init({
      title: TABLE_TITLE,
      tableId: TABLE_ID,
      debug: false,

      options: {
        serverSide: true,
        processing: true,
        searching: true,
        searchDelay: 350,
        orderMulti: false,
        deferRender: true,
        scrollCollapse: true,

        paging: true,
        pageLength: 10,
        lengthMenu: [10, 25, 50, 100],

        order: [[4, "desc"]],

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info", "pageLength"],
          bottomEnd: ["search", "paging"],
        },

        columns: [
          {
            data: 0,
            render: (value, type) =>
              type === "display"
                ? AppUtils.escapeHtml(value ?? "")
                : (value ?? ""),
          },
          {
            data: 1,
            render: (value, type) =>
              type === "display"
                ? AppUtils.escapeHtml(value ?? "")
                : (value ?? ""),
          },
          {
            data: 2,
            render: (value, type) =>
              type === "display"
                ? AppUtils.escapeHtml(value ?? "")
                : (value ?? ""),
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
          {
            data: 5,
            className: "text-center",
            render: (value, type) => {
              const status = String(value ?? "")
                .toUpperCase()
                .replace(/[^A-Z]/g, "");

              return type === "display"
                ? `<span class="badge bg-success">${AppUtils.escapeHtml(status)}</span>`
                : status;
            },
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: "getBillingPaidHours",
            args: [context.sessionId, context.signature, context.request],
            staleCheck: true,

            onSuccess: (result) => {
              if (!result || !Array.isArray(result.records)) {
                fail(new Error("Unable to load paid hours."));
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
            const requestVersion = paidHoursRequestVersion;

            const [sessionId, signature] = await getAuthArgs();

            if (!initialized || requestVersion !== paidHoursRequestVersion) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            const year = $("#paid-hours-year-filter").val() || "";
            const month = $("#paid-hours-month-filter").val() || "";

            const cacheIdentity = DataTableModule.createCacheIdentity(
              CACHE_KEY,
              [sessionId, signature],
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

            if (request.draw >= paidHoursLatestDraw) {
              paidHoursLatestDraw = request.draw;
              paidHoursLatestCacheIdentity = cacheIdentity;
            }

            return {
              key: cacheIdentity,

              context: {
                sessionId,
                signature,
                request: {
                  ...request,
                  year,
                  month,
                  search: request.search?.value || "",
                },
                requestVersion,
                cacheIdentity,
              },
            };
          },

          isCurrent: (context) =>
            !!context &&
            initialized &&
            context.requestVersion === paidHoursRequestVersion &&
            context.request.draw === paidHoursLatestDraw &&
            context.cacheIdentity === paidHoursLatestCacheIdentity,

          shouldBypassCache: () => {
            const shouldBypass = forcePaidHoursRefresh;
            forcePaidHoursRefresh = false;

            return shouldBypass;
          },

          onCacheMiss: (context) => {
            if (!context) {
              return;
            }

            const table = DataTableModule.getInstance(TABLE_ID);
            const hasExistingRows = table && table.rows().any();

            if (!hasExistingRows && paidHoursInitialLoad) {
              DataTableModule.showLoaderDelayed(TABLE_ID, {
                delay: 3000,
                message: "Loading paid hours...",
                mobileContainerId: MOBILE_CONTAINER_ID,
              });
            }
          },

          onCachedData: (response) => {
            applyPaidHoursResponse(response);
          },

          onFreshData: (response) => {
            applyPaidHoursResponse(response);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_CONTAINER_ID);

            paidHoursInitialLoad = false;

            if (!handleInvalidSessionError(error)) {
              const message = error?.message || "Unable to load paid hours.";

              console.error(message, error);
              TableModule.showRegularTableError(TABLE_ID, message);
              AppUtils.errorDataMobileLoader(message, MOBILE_CONTAINER_ID);
            }
          },

          errorResponse: (request) => ({
            draw: request.draw,
            recordsTotal: 0,
            recordsFiltered: 0,
            data: [],
          }),
        },

        emptyState: {
          icon: "pe-7s-check",
          title: "No paid hour records found",
          message: "Paid hour records will appear here once available.",
        },

        initialState: {
          icon: "pe-7s-check",
          title: "Paid Hour Records",
          message: "Your paid hour records will appear here once loaded.",
        },
      },
    });

    initPaidHoursMobileControls();
  }

  function applyPaidHoursResponse(response) {
    if (!response || !Array.isArray(response.data)) {
      return;
    }

    DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_CONTAINER_ID);

    paidHoursInitialLoad = false;

    populateYearFilter(response.availableYears || []);
    renderPaidHoursSummary(response.summary || {});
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

          AppUtils.cacheClear(CACHE_KEY);

          loadPaidHours(true);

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

  function refreshPaidHours() {
    AppUtils.cacheClear(CACHE_KEY);

    loadPaidHours(true);
  }

  function initPaidHoursMobileControls() {
    TableModule.initMobileStackControls({
      tableId: TABLE_ID,
      containerId: MOBILE_CONTAINER_ID,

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

      onRender: (rows) => renderPaidHoursMobileStack(rows),
    });
  }

  function renderPaidHoursMobileStack(rows = []) {
    const $container = $(MOBILE_CONTAINER_ID);

    if (!$container.length) {
      return;
    }

    if (!rows.length) {
      $container.html(`
      <div class="admin-client-empty">
        <i class="fa fa-folder-open"></i>
        <strong>No paid hour records found</strong>
        <span>There are currently no paid hour records to display.</span>
      </div>
    `);

      return;
    }

    const formatHours = (value) => AppUtils.formatHours(Number(value) || 0);

    const cards = rows.map((record, index) => {
      const client = String(record?.[0] ?? "").trim();
      const type = String(record?.[1] ?? "").trim();
      const project = String(record?.[2] ?? "").trim();
      const hours = record?.[3];
      const date = record?.[4];
      const status = String(record?.[5] ?? "")
        .replace(/[^a-zA-Z\s]/g, "")
        .trim()
        .toUpperCase()
        .replace(/\s+/g, " ");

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

          <span class="badge bg-light text-muted">
            #${index + 1}
          </span>
        </div>

        <div class="table-details-mobile-stack-summary">

          <div>
            <span>Hours</span>
            <strong>${formatHours(hours)}</strong>
          </div>

          <div>
            <span>Type</span>
            <strong>${AppUtils.escapeHtml(type || "—")}</strong>
          </div>

          <div>
            <span>Status</span>
            <strong>
              <span class="badge bg-success">
                ${AppUtils.escapeHtml(status || "PAID")}
              </span>
            </strong>
          </div>

        </div>

        <div class="table-details-mobile-stack-footer">

          <div class="d-flex align-items-center justify-content-between">
            <span class="text-muted font-size-xs">Date</span>

            <strong class="font-size-sm">
              ${AppUtils.escapeHtml(formatRecordDate(date))}
            </strong>
          </div>

        </div>

      </div>
    `;
    });

    $container.html(cards.join(""));
  }

  return {
    init,
    destroy,
    loadPaidHours,
    refreshPaidHours,
  };
})();

export { billingPaidHoursPage };
