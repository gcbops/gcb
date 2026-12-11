import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { AuthorizationUIModule } from "../auth/authorization-ui";
import { DataTableModule } from "../components/data-table";
import { TableModule } from "../tables/tables";
import { AppUtils } from "../utils/utils";

const billingOverviewPage = (() => {
  let initialized = false;
  let eventsBound = false;

  const TABLE_ID = "#billing-analytics-table";
  const TABLE_TITLE = "Monthly Billing Analytics";

  const MOBILE_CONTAINER_ID = "#billing-analytics-mobile";

  let billingAnalyticsTableInitializing = false;
  let adminBillingAnalyticsTableInitializing = false;

  let forceBillingAnalyticsRefresh = false;
  let forceAdminBillingAnalyticsRefresh = false;

  let billingAnalyticsRequestVersion = 0;
  let adminBillingAnalyticsRequestVersion = 0;

  const BILLING_CACHE_PREFIX = "billingAnalytics";
  const ADMIN_BILLING_CACHE_PREFIX = "adminBillingAnalytics";

  let adminBillingRecordsRequestVersion = 0;

  const ADMIN_BILLING_RECORDS_TABLE_ID = "#admin-billing-records-table";
  const ADMIN_BILLING_RECORDS_MOBILE_ID = "#admin-billing-records-mobile";
  const ADMIN_BILLING_RECORDS_CACHE_PREFIX = "adminBillingRecords";

  let adminBillingRecordsTableInitializing = false;
  let forceAdminBillingRecordsRefresh = false;
  let adminBillingRecordsInitialLoad = true;
  let adminBillingRecordsFilterSubmitting = false;

  function init() {
    if (initialized) {
      return;
    }

    initialized = true;

    bindEvents();

    const isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    if (isAdmin) {
      loadAdminBillingAnalytics();
      loadAdminBillingRecords();
      return;
    }

    loadBillingAnalytics();
  }

  function destroy() {
    if (!initialized) {
      return;
    }

    initialized = false;

    // Invalidate outstanding manager/admin requests.
    billingAnalyticsRequestVersion++;
    billingAnalyticsTableInitializing = false;

    adminBillingAnalyticsTableInitializing = false;
    adminBillingAnalyticsRequestVersion++;
    adminBillingRecordsRequestVersion++;

    adminBillingRecordsRequestVersion++;
    adminBillingRecordsTableInitializing = false;

    TableModule.destroyMobileStackControls(ADMIN_BILLING_RECORDS_TABLE_ID);

    DataTableModule.destroy(ADMIN_BILLING_RECORDS_TABLE_ID);

    TableModule.destroyMobileStackControls(TABLE_ID);
    DataTableModule.destroy(TABLE_ID);

    document.removeEventListener("click", handleClick);

    document.removeEventListener(
      "click",
      handleAdminBillingRecordsFilterSubmit,
    );

    eventsBound = false;
  }

  function bindEvents() {
    if (eventsBound) {
      return;
    }

    eventsBound = true;

    document.addEventListener("click", handleClick);
    document.addEventListener("click", handleAdminBillingRecordsFilterSubmit);
  }

  function handleClick(event) {
    const recordsButton = event.target.closest(
      '[data-action="refresh-admin-billing-records"]',
    );

    if (recordsButton) {
      event.preventDefault();

      AppUtils.confirmAction(
        "refreshAdminBillingRecords",
        "Refresh Organization Billing Records?",
        "This will retrieve the latest billing records from all managers. Proceed?",
        () => {
          refreshAdminBillingRecords(recordsButton);
        },
      );

      return;
    }

    const button = event.target.closest(
      '[data-action="refresh-billing-analytics"]',
    );

    if (!button) {
      return;
    }

    event.preventDefault();

    AppUtils.confirmAction(
      "refreshBillingOverview",
      "Refresh Monthly Billing?",
      "This will pull the latest spreadsheet logging updates and sync the monthly billing records. Proceed?",
      () => {
        refreshBillingAnalytics(button);
      },
    );
  }

  async function loadBillingAnalytics(log = false, refresh = false, loading) {
    const logMessage = (...args) => {
      if (log) {
        console.log("[BillingOverview]", ...args);
      }
    };

    if (billingAnalyticsTableInitializing) {
      logMessage("Manager table initialization already in progress.");
      loading?.restore();
      return;
    }

    const tableId = TABLE_ID;

    billingAnalyticsTableInitializing = true;

    const requestVersion = billingAnalyticsRequestVersion;

    try {
      const [sessionId, signature] = await getAuthArgs();

      if (!initialized || requestVersion !== billingAnalyticsRequestVersion) {
        billingAnalyticsTableInitializing = false;
        loading?.restore();
        return;
      }

      initBillingAnalyticsDataTable(
        sessionId,
        signature,
        log,
        () => {
          billingAnalyticsTableInitializing = false;
          logMessage("Manager billing analytics initialized.");
        },
        loading,
      );
    } catch (error) {
      billingAnalyticsTableInitializing = false;

      DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_CONTAINER_ID);

      if (handleInvalidSessionError(error)) {
        return;
      }

      const message = error?.message || "Unable to load billing analytics.";

      console.error("[BillingOverview] Manager loading failed:", error);

      TableModule.showRegularTableError(tableId, message);
      AppUtils.errorDataMobileLoader(message, MOBILE_CONTAINER_ID);

      loading?.restore();
    }
  }

  function renderBillingOverviewSummary(data) {
    const latest = data[data.length - 1];

    if (!latest) {
      return;
    }

    const setMetric = (name, value) => {
      const element = document.querySelector(`[data-billing-metric="${name}"]`);

      if (element) {
        element.textContent = value;
      }
    };

    setMetric("month-label", latest?.[0] ?? "—");

    setMetric("total-hours", AppUtils.formatHours(latest?.[1] ?? 0));

    setMetric("paid-hours", AppUtils.formatHours(latest?.[2] ?? 0));

    setMetric("unpaid-hours", AppUtils.formatHours(latest?.[3] ?? 0));

    setMetric("invoiced-hours", AppUtils.formatHours(latest?.[4] ?? 0));

    setMetric("outstanding-hours", AppUtils.formatHours(latest?.[5] ?? 0));

    setMetric("collection-rate", AppUtils.formatPercent(latest?.[6] ?? 0));

    setMetric("unpaid-rate", AppUtils.formatPercent(latest?.[7] ?? 0));

    setMetric("invoiced-rate", AppUtils.formatPercent(latest?.[8] ?? 0));
  }

  function refreshBillingAnalytics(button) {
    const isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    const loading = AppUtils.setButtonLoading(button, false, true);

    if (isAdmin) {
      adminBillingAnalyticsRequestVersion++;
      forceAdminBillingAnalyticsRefresh = true;

      AppUtils.cacheClearByPrefix(ADMIN_BILLING_CACHE_PREFIX);

      TableModule.destroyMobileStackControls(TABLE_ID);
      DataTableModule.destroy(TABLE_ID);

      adminBillingAnalyticsTableInitializing = false;

      loadAdminBillingAnalytics(false, false, loading);
      return;
    }

    billingAnalyticsRequestVersion++;
    forceBillingAnalyticsRefresh = true;

    AppUtils.cacheClearByPrefix(BILLING_CACHE_PREFIX);

    TableModule.destroyMobileStackControls(TABLE_ID);
    DataTableModule.destroy(TABLE_ID);

    billingAnalyticsTableInitializing = false;

    loadBillingAnalytics(false, false, loading);
  }

  function initBillingAnalyticsDataTable(
    sessionId,
    signature,
    log = false,
    onInitialized,
    loading,
  ) {
    const requestVersion = billingAnalyticsRequestVersion;

    const cacheIdentity = DataTableModule.createCacheIdentity(
      "billingAnalytics",
      [sessionId, signature],
      [],
    );

    DataTableModule.init({
      title: TABLE_TITLE,
      tableId: TABLE_ID,
      debug: false,

      options: {
        serverSide: false,
        processing: false,
        searching: true,
        searchDelay: 350,
        orderMulti: false,
        deferRender: true,
        scrollCollapse: true,
        order: [[0, "asc"]],

        paging: true,
        pageLength: 10,

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info"],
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
          ...[1, 2, 3, 4, 5].map((index) => ({
            data: index,
            className: "text-center",
            render: (value, type) =>
              type === "display"
                ? AppUtils.formatHours(value ?? 0)
                : Number(value ?? 0),
          })),
          ...[6, 7, 8].map((index) => ({
            data: index,
            className: "text-center",
            render: (value, type) =>
              type === "display"
                ? AppUtils.formatPercent(value ?? 0)
                : Number(value ?? 0),
          })),
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: "getBillingAnalytics",
            args: [context.sessionId, context.signature],
            staleCheck: true,
            onSuccess: (data) => {
              if (!Array.isArray(data)) {
                fail(new Error("Unable to load billing analytics."));
                return;
              }

              done({
                data,
                recordsTotal: data.length,
                recordsFiltered: data.length,
              });
            },
            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: 5 * 60 * 1000,
          backgroundRefresh: true,

          getKey: () => ({
            key: cacheIdentity,
            context: {
              sessionId,
              signature,
              requestVersion,
              cacheIdentity,
            },
          }),

          isCurrent: (context) =>
            initialized &&
            context.requestVersion === billingAnalyticsRequestVersion &&
            context.cacheIdentity === cacheIdentity,

          shouldBypassCache: () => {
            if (!forceBillingAnalyticsRefresh) {
              return false;
            }

            forceBillingAnalyticsRefresh = false;
            return true;
          },

          onCacheMiss: () => {
            if (log) {
              console.log("[BillingOverview] Manager cache miss.");
            }

            DataTableModule.showLoaderDelayed(TABLE_ID, {
              delay: 3000,
              message: "Loading billing analytics...",
              mobileContainerId: MOBILE_CONTAINER_ID,
            });
          },

          onCachedData: (response) => {
            if (log) {
              console.log("[BillingOverview] Manager cached data loaded.");
            }

            handleBillingAnalyticsResponse(response, false, loading);
          },

          onFreshData: (response, context, request, isBackground) => {
            if (log) {
              console.log("[BillingOverview] Manager fresh data loaded.", {
                isBackground,
              });
            }

            handleBillingAnalyticsResponse(response, isBackground, loading);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            console.error(
              "[BillingOverview] Admin batch request failed:",
              error,
            );

            DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_CONTAINER_ID);

            if (!handleInvalidSessionError(error)) {
              const message =
                error?.message || "Unable to load billing analytics.";

              console.error(message, error);
              TableModule.showRegularTableError(TABLE_ID, message);
              AppUtils.errorDataMobileLoader(message, MOBILE_CONTAINER_ID);
            }

            loading?.restore();
          },

          errorResponse: {
            data: [],
            recordsTotal: 0,
            recordsFiltered: 0,
          },
        },

        emptyState: {
          icon: "pe-7s-graph",
          title: "No billing analytics available",
          message:
            "Monthly billing analytics will appear here once data is available.",
        },

        initialState: {
          icon: "pe-7s-graph",
          title: "Billing analytics",
          message:
            "Monthly billing analytics will appear here once data is available.",
        },
      },

      callback: () => {
        onInitialized?.();
      },
    });

    initBillingAnalyticsMobileControls();
  }

  function handleBillingAnalyticsResponse(
    response,
    isBackground = false,
    loading,
  ) {
    const data = response?.data;

    if (!Array.isArray(data)) {
      console.error("[BillingOverview] Invalid billing analytics response.");
      return;
    }

    renderBillingOverviewSummary(data);

    DataTableModule.clearLoaderDelay(
      TABLE_ID,
      MOBILE_CONTAINER_ID,
    );

    if (!isBackground) {
      loading?.restore();
    }
  }

  function initBillingAnalyticsMobileControls() {
    TableModule.initMobileStackControls({
      tableId: TABLE_ID,
      containerId: MOBILE_CONTAINER_ID,

      searchable: true,
      sortable: true,
      pagination: true,

      pageSizes: [5, 10, 25],

      sortColumns: [
        { column: 0, label: "Month" },
        { column: 1, label: "Total Hours" },
        { column: 2, label: "Paid Hours" },
        { column: 3, label: "Unpaid Hours" },
        { column: 4, label: "Invoiced Hours" },
        { column: 5, label: "Outstanding Hours" },
        { column: 6, label: "Collection Rate" },
        { column: 7, label: "Unpaid Rate" },
        { column: 8, label: "Invoiced Rate" },
      ],

      defaultSortColumn: 0,
      defaultSortDirection: "desc",

      onRender: (rows) => {
        renderBillingAnalyticsMobileStack(rows);
      },
    });
  }

  function renderBillingAnalyticsMobileStack(rows = []) {
    const container = document.querySelector(MOBILE_CONTAINER_ID);

    if (!container) {
      return;
    }

    if (!Array.isArray(rows) || !rows.length) {
      container.innerHTML = `
      <div class="text-center text-muted py-4">
        No billing analytics found.
      </div>
    `;
      return;
    }

    container.innerHTML = rows
      .map((row) => {
        const [
          month,
          totalHours,
          paidHours,
          unpaidHours,
          invoicedHours,
          outstandingHours,
          collectionRate,
          unpaidRate,
          invoicedRate,
        ] = row;

        return `
      <div class="table-details-mobile-stack-card">
        <div class="table-details-mobile-stack-heading">
          <div class="table-details-mobile-stack-identity">
            <div class="fw-semibold">
              ${AppUtils.escapeHtml(month ?? "—")}
            </div>
          </div>
        </div>

        <div class="table-details-mobile-stack-metrics">
          <div>
            <span class="text-muted">Total Hours</span>
            <strong>${AppUtils.formatHours(totalHours ?? 0)}</strong>
          </div>

          <div>
            <span class="text-muted">Paid Hours</span>
            <strong>${AppUtils.formatHours(paidHours ?? 0)}</strong>
          </div>

          <div>
            <span class="text-muted">Unpaid Hours</span>
            <strong>${AppUtils.formatHours(unpaidHours ?? 0)}</strong>
          </div>

          <div>
            <span class="text-muted">Invoiced Hours</span>
            <strong>${AppUtils.formatHours(invoicedHours ?? 0)}</strong>
          </div>

          <div>
            <span class="text-muted">Outstanding Hours</span>
            <strong>${AppUtils.formatHours(outstandingHours ?? 0)}</strong>
          </div>

          <div>
            <span class="text-muted">Collection Rate</span>
            <strong>${AppUtils.formatPercent(collectionRate ?? 0)}</strong>
          </div>

          <div>
            <span class="text-muted">Unpaid Rate</span>
            <strong>${AppUtils.formatPercent(unpaidRate ?? 0)}</strong>
          </div>

          <div>
            <span class="text-muted">Invoiced Rate</span>
            <strong>${AppUtils.formatPercent(invoicedRate ?? 0)}</strong>
          </div>
        </div>
      </div>
    `;
      })
      .join("");
  }

  // admin

  async function loadAdminBillingRecords(log = false, loading) {
    const logMessage = (...args) => {
      if (log) {
        console.log("[BillingOverview][AdminRecords]", ...args);
      }
    };

    if (adminBillingRecordsTableInitializing) {
      logMessage(
        "Admin billing records table initialization already in progress.",
      );

      loading?.restore();
      return;
    }

    adminBillingRecordsTableInitializing = true;
    setAdminBillingRecordsFilterBusy(true);

    const requestVersion = ++adminBillingRecordsRequestVersion;

    try {
      const [sessionId, signature] = await getAuthArgs();

      if (
        !initialized ||
        requestVersion !== adminBillingRecordsRequestVersion
      ) {
        adminBillingRecordsTableInitializing = false;
        setAdminBillingRecordsFilterBusy(false);
        loading?.restore();
        return;
      }

      initAdminBillingRecordsDataTable(
        sessionId,
        signature,
        log,
        () => {
          adminBillingRecordsTableInitializing = false;
          logMessage("Admin billing records initialized.");
        },
        loading,
      );
    } catch (error) {
      adminBillingRecordsTableInitializing = false;
      setAdminBillingRecordsFilterBusy(false);

      DataTableModule.clearLoaderDelay(
        ADMIN_BILLING_RECORDS_TABLE_ID,
        ADMIN_BILLING_RECORDS_MOBILE_ID,
      );

      if (handleInvalidSessionError(error)) {
        return;
      }

      const message =
        error?.message || "Unable to load organization billing records.";

      console.error("[BillingOverview][AdminRecords] Loading failed:", error);

      TableModule.showRegularTableError(
        ADMIN_BILLING_RECORDS_TABLE_ID,
        message,
      );

      AppUtils.errorDataMobileLoader(message, ADMIN_BILLING_RECORDS_MOBILE_ID);

      loading?.restore();
    }
  }

  function initAdminBillingRecordsDataTable(
    sessionId,
    signature,
    log = false,
    onInitialized,
    loading,
  ) {
    const requestVersion = adminBillingRecordsRequestVersion;

    DataTableModule.init({
      title: "Organization Billing Records",
      tableId: ADMIN_BILLING_RECORDS_TABLE_ID,
      debug: false,

      options: {
        serverSide: true,
        processing: true,
        searching: true,
        searchDelay: 350,
        paging: true,
        pageLength: 25,
        lengthMenu: [10, 25, 50, 100],
        deferRender: true,
        orderMulti: false,
        scrollCollapse: true,
        order: [[5, "desc"]],

        language: {
          emptyTable: "No billing records found.",
          zeroRecords: "No matching billing records found.",
        },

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
                ? AppUtils.escapeHtml(value ?? "—")
                : (value ?? ""),
          },
          {
            data: 1,
            render: (value, type) =>
              type === "display"
                ? AppUtils.escapeHtml(value ?? "—")
                : (value ?? ""),
          },
          {
            data: 2,
            render: (value, type) =>
              type === "display"
                ? AppUtils.escapeHtml(value ?? "—")
                : (value ?? ""),
          },
          {
            data: 3,
            render: (value, type) =>
              type === "display"
                ? AppUtils.escapeHtml(value ?? "—")
                : (value ?? ""),
          },
          {
            data: 4,
            className: "text-center",
            render: (value, type) =>
              type === "display"
                ? AppUtils.formatHours(value ?? 0)
                : Number(value ?? 0),
          },
          {
            data: 5,
            className: "text-center",
            render: (value, type) =>
              type === "display"
                ? AppUtils.escapeHtml(value ?? "—")
                : (value ?? ""),
          },
          {
            data: 6,
            className: "text-center",
            render: (value, type) =>
              type === "display"
                ? renderAdminBillingStatus(value)
                : (value ?? "NO_STATUS"),
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          const dataRequest = context.request;

          AppUtils.gScriptRun({
            gscriptFunc: "getAdminBillingRecords",
            args: [context.sessionId, context.signature, dataRequest],
            staleCheck: true,

            onSuccess: (result) => {
              if (!result || !Array.isArray(result.data)) {
                fail(new Error("Unable to load organization billing records."));
                return;
              }

              if (Array.isArray(result.errors) && result.errors.length) {
                console.warn(
                  "[BillingOverview][AdminRecords] Some managers could not be loaded:",
                  result.errors,
                );
              }

              done({
                draw: Number(result.draw ?? dataRequest.draw),
                recordsTotal: Number(result.recordsTotal || 0),
                recordsFiltered: Number(result.recordsFiltered || 0),
                data: result.data,

                summary: result.summary || {},
                filterOptions: result.filterOptions || {
                  managers: [],
                  years: [],
                },

                managerCount: Number(result.managerCount || 0),
                successfulManagerCount: Number(
                  result.successfulManagerCount || 0,
                ),
                errors: result.errors || [],
              });
            },

            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: 5 * 60 * 1000,
          backgroundRefresh: true,

          getKey: (dtRequest) => {
            const normalized = DataTableModule.normalizeRequest(dtRequest);

            const filters = {
              manager:
                document.querySelector("#admin-billing-manager-filter")
                  ?.value || "all",

              year:
                document.querySelector("#admin-billing-year-filter")?.value ||
                "all",

              month:
                document.querySelector("#admin-billing-month-filter")?.value ||
                "all",

              status:
                document.querySelector("#admin-billing-status-filter")?.value ||
                "all",
            };

            const request = {
              draw: normalized.draw,
              start: normalized.start,
              length: normalized.length,
              search: normalized.search,
              orderColumn: normalized.orderColumn,
              orderDirection: normalized.orderDirection,
              filters,
            };

            const requestCacheIdentity = DataTableModule.createCacheIdentity(
              ADMIN_BILLING_RECORDS_CACHE_PREFIX,
              [sessionId, signature],
              [
                request.start,
                request.length,
                request.search,
                request.orderColumn,
                request.orderDirection,
                filters.manager,
                filters.year,
                filters.month,
                filters.status,
              ],
            );

            return {
              key: requestCacheIdentity,

              context: {
                sessionId,
                signature,
                request,
                requestVersion,
                cacheIdentity: requestCacheIdentity,
              },
            };
          },

          isCurrent: (context) =>
            initialized &&
            context.requestVersion === adminBillingRecordsRequestVersion,

          shouldBypassCache: () => {
            if (!forceAdminBillingRecordsRefresh) {
              return false;
            }

            forceAdminBillingRecordsRefresh = false;
            return true;
          },

          onCacheMiss: () => {
            if (!adminBillingRecordsInitialLoad) {
              return;
            }

            const table = DataTableModule.getInstance(
              ADMIN_BILLING_RECORDS_TABLE_ID,
            );

            const hasRows = table && table.rows().any();

            if (!hasRows) {
              DataTableModule.showLoaderDelayed(
                ADMIN_BILLING_RECORDS_TABLE_ID,
                {
                  delay: 3000,
                  message: "Loading organization billing records...",
                  mobileContainerId: ADMIN_BILLING_RECORDS_MOBILE_ID,
                },
              );
            }
          },

          onCachedData: (response) => {
            if (log) {
              console.log(
                "[BillingOverview][AdminRecords] Cached data loaded.",
              );
            }

            handleAdminBillingRecordsResponse(response, false, loading);
          },

          onFreshData: (response, context, request, isBackground) => {
            if (log) {
              console.log(
                "[BillingOverview][AdminRecords] Fresh data loaded.",
                {
                  isBackground,
                },
              );
            }

            handleAdminBillingRecordsResponse(response, isBackground, loading);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            console.error(
              "[BillingOverview][AdminRecords] Batch request failed:",
              error,
            );

            setAdminBillingRecordsFilterBusy(false);

            DataTableModule.clearLoaderDelay(
              ADMIN_BILLING_RECORDS_TABLE_ID,
              ADMIN_BILLING_RECORDS_MOBILE_ID,
            );

            TableModule.hideMobileStackLoader(ADMIN_BILLING_RECORDS_MOBILE_ID);

            if (!handleInvalidSessionError(error)) {
              const message =
                error?.message ||
                "Unable to load organization billing records.";

              TableModule.showRegularTableError(
                ADMIN_BILLING_RECORDS_TABLE_ID,
                message,
              );

              AppUtils.errorDataMobileLoader(
                message,
                ADMIN_BILLING_RECORDS_MOBILE_ID,
              );
            }

            loading?.restore();
          },

          errorResponse: {
            data: [],
            recordsTotal: 0,
            recordsFiltered: 0,
          },
        },

        emptyState: {
          icon: "pe-7s-folder",
          title: "No billing records found",
          message: "No records match your selected filters.",
        },

        initialState: {
          icon: "pe-7s-folder",
          title: "Organization billing records",
          message:
            "Billing records from your managers will appear here once available.",
        },
      },

      callback: () => {
        onInitialized?.();
      },
    });

    initAdminBillingRecordsMobileControls();
  }

  function handleAdminBillingRecordsResponse(
    response,
    isBackground = false,
    loading,
  ) {
    const records = response?.data;

    if (!Array.isArray(records)) {
      console.error(
        "[BillingOverview][AdminRecords] Invalid billing records response.",
      );
      return;
    }

    adminBillingRecordsInitialLoad = false;

    setAdminBillingRecordsFilterBusy(false);

    renderAdminBillingRecordsSummary(response.summary || {});

    populateAdminBillingRecordFilters(response.filterOptions || {});

    DataTableModule.clearLoaderDelay(
      ADMIN_BILLING_RECORDS_TABLE_ID,
      ADMIN_BILLING_RECORDS_MOBILE_ID,
    );

    TableModule.hideMobileStackLoader(ADMIN_BILLING_RECORDS_MOBILE_ID);

    const info = document.querySelector("#admin-billing-records-load-info");

    if (info) {
      const successful = Number(response.successfulManagerCount || 0);
      const total = Number(response.managerCount || 0);
      const filteredCount = Number(response.recordsFiltered || 0);
      const totalCount = Number(response.recordsTotal || 0);

      info.textContent =
        `${filteredCount.toLocaleString()} matching records ` +
        `(${totalCount.toLocaleString()} total) from ` +
        `${successful} of ${total} managers`;
    }

    if (Array.isArray(response.errors) && response.errors.length) {
      console.warn(
        "[BillingOverview][AdminRecords] Partial manager errors:",
        response.errors,
      );
    }

    adminBillingRecordsInitialLoad = false;

    if (!isBackground) {
      loading?.restore();
    }
  }

  function initAdminBillingRecordsMobileControls() {
    TableModule.initMobileStackControls({
      tableId: ADMIN_BILLING_RECORDS_TABLE_ID,
      containerId: ADMIN_BILLING_RECORDS_MOBILE_ID,

      searchable: true,
      sortable: true,
      pagination: true,

      pageSizes: [10, 25, 50],

      sortColumns: [
        { column: 0, label: "Manager" },
        { column: 1, label: "Client" },
        { column: 2, label: "Type" },
        { column: 3, label: "Project / Task" },
        { column: 4, label: "Hours" },
        { column: 5, label: "Date" },
        { column: 6, label: "Billing Status" },
      ],

      defaultSortColumn: 5,
      defaultSortDirection: "desc",

      onRender: (rows) => {
        const container = document.querySelector(
          ADMIN_BILLING_RECORDS_MOBILE_ID,
        );

        if (!container) {return;}

        if (!rows.length) {
          container.innerHTML = `
      <div class="admin-client-empty text-center py-4">
        <i class="fa fa-file-invoice mb-2"></i>
        <div class="fw-semibold">No billing records found</div>
        <div class="small text-muted">
          No records match your selected filters.
        </div>
      </div>
    `;
          return;
        }
        
        renderAdminBillingRecordsMobileStack(rows);
      },
    });
  }

  function handleAdminBillingRecordsFilterSubmit(event) {
    const button = event.target.closest?.(
      "#apply-admin-billing-record-filters",
    );

    if (!button) {
      return;
    }

    event.preventDefault();

    if (
      adminBillingRecordsTableInitializing ||
      adminBillingRecordsInitialLoad ||
      adminBillingRecordsFilterSubmitting
    ) {
      return;
    }

    const table = DataTableModule.getInstance(ADMIN_BILLING_RECORDS_TABLE_ID);

    if (!table) {
      console.warn(
        "[BillingOverview][AdminRecords] Cannot apply filters: DataTable is not initialized.",
      );
      return;
    }

    setAdminBillingRecordsFilterBusy(true);

    TableModule.showRegularTableLoader(
      ADMIN_BILLING_RECORDS_TABLE_ID,
      "Applying billing filters...",
    );

    TableModule.showMobileStackLoader(
      ADMIN_BILLING_RECORDS_MOBILE_ID,
      "Applying billing filters...",
    );

    // Return to page 1 because filtered results may have fewer pages.
    table.page("first").draw();
  }

  function setAdminBillingRecordsFilterBusy(busy) {
    adminBillingRecordsFilterSubmitting = busy;

    const button = document.querySelector(
      "#apply-admin-billing-record-filters",
    );

    if (!button) {
      return;
    }

    button.disabled = busy;
    button.setAttribute("aria-busy", String(busy));
  }

  function renderAdminBillingRecordsSummary(summary = {}) {
    const metrics = {
      "total-records": Number(summary.totalRecords || 0).toLocaleString(),
      "total-hours": AppUtils.formatHours(summary.totalHours || 0),
      "paid-hours": AppUtils.formatHours(summary.paidHours || 0),
      "unpaid-hours": AppUtils.formatHours(summary.unpaidHours || 0),
      "invoiced-hours": AppUtils.formatHours(summary.invoicedHours || 0),
      "outstanding-hours": AppUtils.formatHours(summary.outstandingHours || 0),
      "disputed-hours": AppUtils.formatHours(summary.disputedHours || 0),
      "no-status-hours": AppUtils.formatHours(summary.noStatusHours || 0),
    };

    Object.entries(metrics).forEach(([name, value]) => {
      const element = document.querySelector(
        `[data-admin-billing-metric="${name}"]`,
      );

      if (element) {
        element.textContent = value;
      }
    });
  }

  function populateAdminBillingRecordFilters(filterOptions = {}) {
    const managerFilter = document.querySelector(
      "#admin-billing-manager-filter",
    );

    const yearFilter = document.querySelector("#admin-billing-year-filter");

    if (!managerFilter || !yearFilter) {
      return;
    }

    const selectedManager = managerFilter.value || "all";
    const selectedYear = yearFilter.value || "all";

    const managers = Array.isArray(filterOptions.managers)
      ? filterOptions.managers
      : [];

    const years = Array.isArray(filterOptions.years) ? filterOptions.years : [];

    managerFilter.innerHTML = `
    <option value="all">All Managers</option>
    ${managers
      .map(
        (manager) => `
          <option value="${AppUtils.escapeHtml(manager)}">
            ${AppUtils.escapeHtml(manager)}
          </option>
        `,
      )
      .join("")}
  `;

    yearFilter.innerHTML = `
    <option value="all">All Years</option>
    ${years
      .map(
        (year) => `
          <option value="${AppUtils.escapeHtml(year)}">
            ${AppUtils.escapeHtml(year)}
          </option>
        `,
      )
      .join("")}
  `;

    managerFilter.value = managers.includes(selectedManager)
      ? selectedManager
      : "all";

    yearFilter.value = years.includes(selectedYear) ? selectedYear : "all";

    if (window.jQuery) {
      $(managerFilter).trigger("change.select2");
      $(yearFilter).trigger("change.select2");
    }
  }

  function renderAdminBillingRecordsMobileStack(rows = []) {
    const container = document.querySelector(ADMIN_BILLING_RECORDS_MOBILE_ID);

    if (!container) {
      return;
    }

    if (!Array.isArray(rows) || !rows.length) {
      container.innerHTML = `
      <div class="text-center text-muted py-4">
        No billing records found.
      </div>
    `;
      return;
    }

    container.innerHTML = rows
      .map((record) => {
        const [manager, client, type, project, hours, date, status] = record;

        return `
        <div class="table-details-mobile-stack-card">
          <div class="table-details-mobile-stack-heading">
            <div class="table-details-mobile-stack-identity">
              <div class="fw-semibold">
                ${AppUtils.escapeHtml(client || "—")}
              </div>
              <small class="text-muted">
                ${AppUtils.escapeHtml(manager || "—")}
              </small>
            </div>

            <div>
              ${renderAdminBillingStatus(status)}
            </div>
          </div>

          <div class="table-details-mobile-stack-metrics">
            <div>
              <span class="text-muted">Project / Task</span>
              <strong>${AppUtils.escapeHtml(project || "—")}</strong>
            </div>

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
              <strong>${AppUtils.escapeHtml(date || "—")}</strong>
            </div>
          </div>
        </div>
      `;
      })
      .join("");
  }

  function renderAdminBillingStatus(status) {
    const normalized = String(status ?? "")
      .trim()
      .toUpperCase()
      .replace(/[\s-]+/g, "_");

    const statusConfig = {
      PAID: {
        label: "Paid",
        className: "bg-success",
      },

      UNPAID: {
        label: "Unpaid",
        className: "bg-warning text-dark",
      },

      INVOICED: {
        label: "Invoiced",
        className: "bg-info text-dark",
      },

      OUTSTANDING: {
        label: "Outstanding",
        className: "bg-danger",
      },

      DISPUTED: {
        label: "Disputed",
        className: "bg-secondary",
      },

      NO_STATUS: {
        label: "No Status",
        className: "bg-light text-secondary border",
      },
    };

    const config = statusConfig[normalized] || {
      label: normalized ? normalized.replace(/_/g, " ") : "No Status",
      className: "bg-light text-secondary border",
    };

    return `
    <span class="badge ${config.className}">
      ${AppUtils.escapeHtml(config.label)}
    </span>
  `;
  }

  function refreshAdminBillingRecords(button) {
    const loading = AppUtils.setButtonLoading(button, false, true);

    adminBillingRecordsRequestVersion++;
    forceAdminBillingRecordsRefresh = true;
    adminBillingRecordsInitialLoad = true;

    AppUtils.cacheClearByPrefix(ADMIN_BILLING_RECORDS_CACHE_PREFIX);

    TableModule.destroyMobileStackControls(ADMIN_BILLING_RECORDS_TABLE_ID);

    DataTableModule.destroy(ADMIN_BILLING_RECORDS_TABLE_ID);

    adminBillingRecordsTableInitializing = false;

    loadAdminBillingRecords(false, loading);
  }

  async function loadAdminBillingAnalytics(
    log = false,
    refresh = false,
    loading,
  ) {
    const logMessage = (...args) => {
      if (log) {
        console.log("[BillingOverview][Admin]", ...args);
      }
    };

    if (adminBillingAnalyticsTableInitializing) {
      logMessage("Admin table initialization already in progress.");
      loading?.restore();
      return;
    }

    const tableId = TABLE_ID;

    const requestVersion = adminBillingAnalyticsRequestVersion;
    adminBillingAnalyticsTableInitializing = true;

    try {
      const [sessionId, signature] = await getAuthArgs();

      if (
        !initialized ||
        requestVersion !== adminBillingAnalyticsRequestVersion
      ) {
        adminBillingAnalyticsTableInitializing = false;
        loading?.restore();
        return;
      }

      initAdminBillingAnalyticsDataTable(
        sessionId,
        signature,
        log,
        () => {
          adminBillingAnalyticsTableInitializing = false;
          logMessage("Admin billing analytics initialized.");
        },
        loading,
      );
    } catch (error) {
      adminBillingAnalyticsTableInitializing = false;

      DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_CONTAINER_ID);

      if (handleInvalidSessionError(error)) {
        return;
      }

      const message =
        error?.message || "Unable to load organization billing analytics.";

      console.error("[BillingOverview] Admin loading failed:", error);

      TableModule.showRegularTableError(tableId, message);
      AppUtils.errorDataMobileLoader(message, MOBILE_CONTAINER_ID);

      loading?.restore();
    }
  }

  function initAdminBillingAnalyticsDataTable(
    sessionId,
    signature,
    log = false,
    onInitialized,
    loading,
  ) {
    const requestVersion = adminBillingAnalyticsRequestVersion;

    const cacheIdentity = DataTableModule.createCacheIdentity(
      "adminBillingAnalytics",
      [sessionId, signature],
      [],
    );

    DataTableModule.init({
      title: "Organization Billing Analytics",
      tableId: TABLE_ID,
      debug: false,

      options: {
        serverSide: false,
        processing: false,
        searching: true,
        searchDelay: 350,
        orderMulti: false,
        deferRender: true,
        scrollCollapse: true,
        order: [[0, "asc"]],

        paging: true,
        pageLength: 10,

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info"],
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
          ...[1, 2, 3, 4, 5].map((index) => ({
            data: index,
            className: "text-center",
            render: (value, type) =>
              type === "display"
                ? AppUtils.formatHours(value ?? 0)
                : Number(value ?? 0),
          })),
          ...[6, 7, 8].map((index) => ({
            data: index,
            className: "text-center",
            render: (value, type) =>
              type === "display"
                ? AppUtils.formatPercent(value ?? 0)
                : Number(value ?? 0),
          })),
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: "getAdminBillingAnalytics",
            args: [context.sessionId, context.signature],
            staleCheck: true,
            onSuccess: (result) => {
              if (!result || !Array.isArray(result.data)) {
                fail(
                  new Error("Unable to load organization billing analytics."),
                );
                return;
              }

              if (Array.isArray(result.errors) && result.errors.length) {
                console.warn(
                  "[BillingOverview] Some manager billing data could not be loaded:",
                  result.errors,
                );
              }

              done({
                data: result.data,
                recordsTotal: result.data.length,
                recordsFiltered: result.data.length,
              });
            },
            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: 5 * 60 * 1000,
          backgroundRefresh: true,

          getKey: () => ({
            key: cacheIdentity,
            context: {
              sessionId,
              signature,
              requestVersion,
              cacheIdentity,
            },
          }),

          isCurrent: (context) =>
            initialized &&
            context.requestVersion === adminBillingAnalyticsRequestVersion &&
            context.cacheIdentity === cacheIdentity,

          shouldBypassCache: () => {
            if (!forceAdminBillingAnalyticsRefresh) {
              return false;
            }

            forceAdminBillingAnalyticsRefresh = false;
            return true;
          },

          onCacheMiss: () => {
            if (log) {
              console.log("[BillingOverview] Admin cache miss.");
            }

            DataTableModule.showLoaderDelayed(TABLE_ID, {
              delay: 3000,
              message: "Loading organization billing analytics...",
              mobileContainerId: MOBILE_CONTAINER_ID,
            });
          },

          onCachedData: (response) => {
            if (log) {
              console.log("[BillingOverview] Admin cached data loaded.");
            }

            handleBillingAnalyticsResponse(response, false, loading);
          },

          onFreshData: (response, context, request, isBackground) => {
            if (log) {
              console.log("[BillingOverview] Admin fresh data loaded.", {
                isBackground,
              });
            }

            handleBillingAnalyticsResponse(response, isBackground, loading);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            console.error(
              "[BillingOverview] Admin batch request failed:",
              error,
            );

            DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_CONTAINER_ID);

            if (!handleInvalidSessionError(error)) {
              const message =
                error?.message ||
                "Unable to load organization billing analytics.";

              console.error(message, error);
              TableModule.showRegularTableError(TABLE_ID, message);
              AppUtils.errorDataMobileLoader(message, MOBILE_CONTAINER_ID);
            }

            loading?.restore();
          },

          errorResponse: {
            data: [],
            recordsTotal: 0,
            recordsFiltered: 0,
          },
        },

        emptyState: {
          icon: "pe-7s-graph",
          title: "No organization billing analytics available",
          message:
            "Monthly organization billing analytics will appear here once data is available.",
        },

        initialState: {
          icon: "pe-7s-graph",
          title: "Organization billing analytics",
          message:
            "Monthly organization billing analytics will appear here once data is available.",
        },
      },

      callback: () => {
        onInitialized?.();
      },
    });

    initBillingAnalyticsMobileControls();
  }

  return {
    init,
    destroy,
    loadBillingAnalytics,
    loadAdminBillingAnalytics,
    refreshBillingAnalytics,
  };
})();

export { billingOverviewPage };
