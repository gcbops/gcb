import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { DataTableModule } from "../components/data-table.js";
import { TableModule } from "../tables/tables.js";
import { AppUtils } from "../utils/utils.js";

const billingOwedHoursPage = (() => {
  let initialized = false;
  let eventsBound = false;

  const TABLE_ID = "#owed-hours-table";
  const TABLE_TITLE = "Owed Hours";
  const CACHE_KEY = "owedHours";
  const MOBILE_CONTAINER_ID = "#owed-hours-mobile";

  let owedHoursRequestVersion = 0;
  let forceOwedHoursRefresh = false;

  let owedHoursInitialLoad = true;
  let owedHoursLatestDraw = -1;
  let owedHoursLatestCacheIdentity = null;

  function init() {
    if (initialized) {
      return;
    }

    initialized = true;

    bindEvents();
    loadOwedHours();
  }

  function destroy() {
    if (!initialized) {
      return;
    }

    initialized = false;
    owedHoursInitialLoad = true;
    owedHoursRequestVersion++;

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
      "#owed-hours-year-filter, #owed-hours-month-filter",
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
      event.target.id === "owed-hours-year-filter" ||
      event.target.id === "owed-hours-month-filter"
    ) {
      applyFilters();
    }
  }

  async function loadOwedHours(forceRefresh = false) {
    if (forceRefresh) {
      forceOwedHoursRefresh = true;
      AppUtils.cacheClear(CACHE_KEY);
    }

    try {
      const [sessionId, signature] = await getAuthArgs();

      initOwedHoursDataTable(sessionId, signature);
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      DataTableModule.showError(TABLE_ID, "Unable to load owed hours.");
    }
  }

  function populateYearFilter(years = []) {
    const select = document.querySelector("#owed-hours-year-filter");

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

  function renderOwedHoursSummary(summary) {
    const metrics = summary || {};

    const setMetric = (name, value) => {
      const element = document.querySelector(`[data-owed-metric="${name}"]`);

      if (element) {
        element.textContent = value;
      }
    };

    setMetric("owed-hours", AppUtils.formatHours(metrics.owedHours ?? 0));

    setMetric("owed-rate", AppUtils.formatPercent(metrics.owedRate ?? 0));

    setMetric(
      "owed-records",
      Number(metrics.owedRecords ?? 0).toLocaleString(),
    );

    setMetric(
      "clients-owed",
      Number(metrics.clientsOwed ?? 0).toLocaleString(),
    );

    setMetric(
      "projects-owed",
      Number(metrics.projectsOwed ?? 0).toLocaleString(),
    );
  }

  function normalizeBillingStatus(value) {
    const status = String(value || "")
      .toUpperCase()
      .replace(/[^A-Z\s]/g, "")
      .trim()
      .replace(/\s+/g, " ");

    if (status.includes("DISPUTED")) {
      return "DISPUTED";
    }

    if (status.includes("OUTSTANDING")) {
      return "OUTSTANDING";
    }

    if (status.includes("UNPAID")) {
      return "UNPAID";
    }

    if (status.includes("INVOICED")) {
      return "INVOICED";
    }

    if (status.includes("PAID")) {
      return "PAID";
    }

    return status;
  }

  function getStatusBadgeClass(status) {
    return (
      {
        PAID: "bg-success",
        UNPAID: "bg-danger",
        INVOICED: "bg-warning",
        OUTSTANDING: "bg-alternate",
        DISPUTED: "bg-dark",
      }[status] || "bg-secondary"
    );
  }

  function initOwedHoursDataTable(sessionId, signature) {
    owedHoursRequestVersion++;

    owedHoursInitialLoad = true;
    owedHoursLatestDraw = -1;
    owedHoursLatestCacheIdentity = null;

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
        ordering: true,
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
              const status = normalizeBillingStatus(value);

              return type === "display"
                ? `<span class="badge ${getStatusBadgeClass(status)}">${AppUtils.escapeHtml(status)}</span>`
                : status;
            },
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: "getBillingOwedHours",
            args: [context.sessionId, context.signature, context.request],
            staleCheck: true,

            onSuccess: (result) => {
              if (!result || !Array.isArray(result.records)) {
                fail(new Error("Unable to load owed hours."));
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
            const requestVersion = owedHoursRequestVersion;

            const [sessionId, signature] = await getAuthArgs();

            if (!initialized || requestVersion !== owedHoursRequestVersion) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            const year = $("#owed-hours-year-filter").val() || "all";
            const month = $("#owed-hours-month-filter").val() || "all";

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

            if (request.draw >= owedHoursLatestDraw) {
              owedHoursLatestDraw = request.draw;
              owedHoursLatestCacheIdentity = cacheIdentity;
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
            context.requestVersion === owedHoursRequestVersion &&
            context.request.draw === owedHoursLatestDraw &&
            context.cacheIdentity === owedHoursLatestCacheIdentity,

          shouldBypassCache: () => {
            const shouldBypass = forceOwedHoursRefresh;
            forceOwedHoursRefresh = false;

            return shouldBypass;
          },

          onCacheMiss: (context) => {
            if (!context) {
              return;
            }

            const table = DataTableModule.getInstance(TABLE_ID);
            const hasExistingRows = table && table.rows().any();

            if (!hasExistingRows && owedHoursInitialLoad) {
              DataTableModule.showLoaderDelayed(TABLE_ID, {
                delay: 3000,
                message: "Loading owed hours...",
                mobileContainerId: MOBILE_CONTAINER_ID,
              });
            }
          },

          onCachedData: (response) => {
            applyOwedHoursResponse(response);
          },

          onFreshData: (response) => {
            applyOwedHoursResponse(response);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_CONTAINER_ID);

            owedHoursInitialLoad = false;

            if (!handleInvalidSessionError(error)) {
              const message = error?.message || "Unable to load owed hours.";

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
          icon: "pe-7s-attention",
          title: "No outstanding hour records found",
          message: "There are currently no unpaid or invoiced hour records.",
        },

        initialState: {
          icon: "pe-7s-attention",
          title: "Owed Hour Records",
          message:
            "Your outstanding hour records will appear here once loaded.",
        },
      },
    });

    initOwedHoursMobileControls();
  }

  function applyOwedHoursResponse(response) {
    if (!response || !Array.isArray(response.data)) {
      return;
    }

    DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_CONTAINER_ID);

    owedHoursInitialLoad = false;

    populateYearFilter(response.availableYears || []);
    renderOwedHoursSummary(response.summary || {});
  }

  function initOwedHoursMobileControls() {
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

      onRender: (rows) => renderOwedHoursMobileStack(rows),
    });
  }

  function renderOwedHoursMobileStack(rows = []) {
    const $container = $(MOBILE_CONTAINER_ID);

    if (!$container.length) {
      return;
    }

    if (!rows.length) {
      $container.html(`
        <div class="admin-client-empty">
          <i class="fa fa-folder-open"></i>
          <strong>No outstanding hour records found</strong>
          <span>There are currently no unpaid or invoiced hour records.</span>
        </div>
      `);

      return;
    }

    const cards = rows.map((record, index) => {
      const client = String(record?.[0] ?? "").trim();
      const type = String(record?.[1] ?? "").trim();
      const project = String(record?.[2] ?? "").trim();
      const hours = record?.[3];
      const date = record?.[4];
      const status = normalizeBillingStatus(record?.[5]);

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
              <strong>${AppUtils.formatHours(Number(hours) || 0)}</strong>
            </div>

            <div>
              <span>Type</span>
              <strong>${AppUtils.escapeHtml(type || "—")}</strong>
            </div>

            <div>
              <span>Status</span>
              <strong>
                <span class="badge ${getStatusBadgeClass(status)}">
                  ${AppUtils.escapeHtml(status || "—")}
                </span>
              </strong>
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

          loadOwedHours(true);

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

  function refreshOwedHours() {
    AppUtils.cacheClear(CACHE_KEY);

    loadOwedHours(true);
  }

  return {
    init,
    destroy,
    loadOwedHours,
    refreshOwedHours,
  };
})();

export { billingOwedHoursPage };

