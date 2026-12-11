import { AppUtils } from "../utils/utils.js";
import { DataTableModule } from "../components/data-table.js";
import { ReportsOverview } from "../reports/overview.js";
import { ReportActions } from "../reports/actions.js";
import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { ReportService } from "../reports/service.js";
import { RequestManager } from "../requests/request-manager.js";
import { TableModule } from "../tables/tables.js";

const reportsDataExportPage = (() => {
  let bound = false;
  let datePicker = null;

  const BILLING_TABLE_ID = "#billing-records-export-table";
  const BILLING_TABLE_TITLE = "Billing Records Export";

  const BILLING_MOBILE_CONTAINER_ID = "#billing-records-export-table-mobile";

  const INITIAL_STATE = {
    icon: "pe-7s-folder",
    title: "Billing Records",
    message: "Billing records for the selected date range will appear here.",
  };

  const EMPTY_STATE = {
    icon: "pe-7s-folder",
    title: "No billing records found",
    message:
      "No billing records are available for the selected date range.",
    footer: "Try selecting a different date range.",
  };

  let billingRecordsRequestVersion = 0;
  let billingRecordsCount = 0;
  let billingRecordsLoaded = false;
  let billingRecordsFilterSubmitting = false;

  let billingDateRange = {
    startDate: null,
    endDate: null,
  };

  const init = () => {
    if (bound) {
      return;
    }

    bound = true;

    initDateRangePicker();
    bindActions();

    loadData();
    loadBillingCSVExportCount();
  };

  const destroy = () => {
    if (!bound) {
      return;
    }

    bound = false;

    // Invalidate pending billing requests.
    billingRecordsRequestVersion++;

    billingRecordsLoaded = false;
    billingRecordsCount = 0;

    billingRecordsFilterSubmitting = false;

    billingDateRange = {
      startDate: null,
      endDate: null,
    };

    if (datePicker) {
      datePicker.destroy();
      datePicker = null;
    }

    DataTableModule.clearLoaderDelay(BILLING_TABLE_ID, BILLING_MOBILE_CONTAINER_ID);

    TableModule.destroyMobileStackControls(BILLING_TABLE_ID);
    DataTableModule.destroy(BILLING_TABLE_ID);

    $(BILLING_MOBILE_CONTAINER_ID).empty();

    ReportsOverview.destroy();

    $(document).off(".reports");
  };

  const bindActions = () => {
    $(document)
      .off(".reports")

      // Report History actions
      .on("click.reports", ".btn-view-report", (e) => {
        const url = $(e.currentTarget).data("url");

        const reportUrl = ReportService.getSafeReportUrl(url);

        if (!reportUrl) {
          AppUtils.showError("Report link is invalid or unavailable.");
          return;
        }

        window.open(reportUrl, "_blank", "noopener,noreferrer");
      })

      .on("click.reports", ".btn-email-report", function () {
        const $btn = $(this);

        AppUtils.confirmAction(
          "emailReport",
          "Send Email Report?",
          "Are you sure you want to dispatch this custom report via email?",
          () => ReportActions.handleEmailReport($btn),
        );
      })

      .on("click.reports", ".btn-discord-report", function () {
        const $btn = $(this);

        AppUtils.confirmAction(
          "discordReport",
          "Send Discord Notification?",
          "This will broadcast an active notification stream to the designated channel. Proceed?",
          () => ReportActions.handleDiscordReport($btn),
        );
      })

      // Billing Records export
      .on(
        "click.reports",
        "#billingRecordsFilterSubmit",
        applyBillingRecordsDateRange,
      )

      .on("click.reports", "#btn-generate-billing-records-csv", () => {
        if (!billingRecordsLoaded) {
          AppUtils.showError(
            "Please wait until the billing records have finished loading.",
          );
          return;
        }

        if (billingRecordsCount === 0) {
          AppUtils.confirmAction(
            "syncBillingRecords",
            "No Billing Records Found",
            "The billing records have not been updated yet for the selected date range. Would you like to update and sync the billing records now?",
            () => {
              syncBillingRecords($("#btn-generate-billing-records-csv"));
            },
          );

          return;
        }

        AppUtils.confirmAction(
          "generateBillingRecordsCsv",
          "Generate Billing Records?",
          "This will generate billing records for the selected date range. Do you want to continue?",
          () => {
            handleGenerateBillingRecordsCSV();
          },
        );
      });
  };

  const loadData = () => {
    ReportsOverview.loadReportsOverview();

    DataTableModule.showInitialState(BILLING_TABLE_ID, INITIAL_STATE);

    TableModule.showMobileStackInitialState(
      BILLING_MOBILE_CONTAINER_ID,
      INITIAL_STATE,
    );
  };

  const initDateRangePicker = () => {
    const $input = $("#billingRecordsDateRange");

    if (!$input.length || typeof window.flatpickr !== "function") {
      console.warn("[ReportsDataExport] Flatpickr is not available.");
      return;
    }

    datePicker = window.flatpickr($input[0], {
      mode: "range",
      showMonths: window.innerWidth <= 767 ? 1 : 2,
      dateFormat: "M d, Y",
      maxDate: "today",
      disableMobile: true,

      onOpen: function (selectedDates, dateStr, instance) {
        instance.set("minDate", null);
      },

      onChange: function (selectedDates, dateStr, instance) {
        if (selectedDates.length === 1) {
          instance.set("minDate", selectedDates[0]);
        }
      },
    });
  };

  const applyBillingRecordsDateRange = () => {
    const dates = datePicker?.selectedDates || [];

    if (!dates.length) {
      AppUtils.showError("Please select a date range.");
      return;
    }

    billingRecordsFilterSubmitting = true;
    
    TableModule.showRegularTableLoader(
      BILLING_TABLE_ID,
      "Applying billing filters...",
    );

    TableModule.showMobileStackLoader(
      BILLING_MOBILE_CONTAINER_ID,
      "Applying billing filters...",
    );

    const startDate = formatDate(dates[0]);

    const endDate = formatDate(dates[1] || dates[0]);

    updateSelectedRange(startDate, endDate);

    loadBillingRecords(startDate, endDate);
  };

  const loadBillingRecords = (startDate, endDate) => {
    billingRecordsRequestVersion++;

    billingDateRange = {
      startDate,
      endDate,
    };

    billingRecordsLoaded = false;
    billingRecordsCount = 0;

    $("#btn-generate-billing-records-csv").prop("disabled", true);

    const table = DataTableModule.getInstance(BILLING_TABLE_ID);

    if (table) {
      table.ajax.reload(null, true);
      return;
    }

    initBillingRecordsTable();
  };

  async function syncBillingRecords(button) {
    const loading = AppUtils.setButtonLoading(button, "Syncing Records");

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

          $("#btn-generate-billing-records-csv").prop("disabled", true);

          $("#billingRecordsFilterSubmit").trigger("click");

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

  const handleBillingRecordsError = (error, currentRequest) => {
    if (!bound || currentRequest !== billingRecordsRequestVersion) {
      return;
    }

    DataTableModule.clearLoaderDelay(BILLING_TABLE_ID, BILLING_MOBILE_CONTAINER_ID);

    billingRecordsFilterSubmitting = false;
    billingRecordsLoaded = false;
    billingRecordsCount = 0;

    $("#btn-generate-billing-records-csv").prop("disabled", true);

    if (handleInvalidSessionError(error)) {
      return;
    }

    const message = error?.message || "Failed to load Billing Records.";

    console.error("[ReportsDataExport] Failed to load billing records:", error);

    TableModule.showRegularTableError(BILLING_TABLE_ID, message);
    AppUtils.errorDataMobileLoader(message, BILLING_MOBILE_CONTAINER_ID);
  };

  const initBillingRecordsTable = () => {
    const instance = DataTableModule.init({
      title: BILLING_TABLE_TITLE,
      tableId: BILLING_TABLE_ID,

      options: {
        serverSide: true,
        processing: true,

        searching: true,
        searchDelay: 400,

        pageLength: 10,
        pageSizes: [10, 25, 50, 100],

        order: [[5, "desc"]],

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info", "pageLength"],
          bottomEnd: ["search", "paging"],
        },

        ajax: DataTableModule.createServerSideAjax({
          getParams: () => ({
            startDate: billingDateRange.startDate,
            endDate: billingDateRange.endDate,
          }),

          fetchData: async (request, params, success, failure) => {
            const requestVersion = billingRecordsRequestVersion;

            const respondEmpty = () => {
              success({
                draw: request.draw,
                recordsTotal: 0,
                recordsFiltered: 0,
                data: [],
              });
            };

            try {
              const [sessionId, signature] = await getAuthArgs();

              // The date range changed, or the page was destroyed.
              if (!bound || requestVersion !== billingRecordsRequestVersion) {
                respondEmpty();
                return;
              }

              AppUtils.gScriptRun({
                gscriptFunc: "getBillingRecordsForExportPage",

                args: [
                  sessionId,
                  signature,
                  params.startDate,
                  params.endDate,
                  request,
                ],

                onSuccess: (response) => {
                  if (
                    !bound ||
                    requestVersion !== billingRecordsRequestVersion
                  ) {
                    respondEmpty();
                    return;
                  }

                  billingRecordsCount = Number(response?.recordsTotal || 0);
                  billingRecordsLoaded = true;

                  $("#btn-generate-billing-records-csv").prop(
                    "disabled",
                    false,
                  );

                  success(response);
                },

                onError: (error) => {
                  if (
                    !bound ||
                    requestVersion !== billingRecordsRequestVersion
                  ) {
                    respondEmpty();
                    return;
                  }

                  failure(error);
                },
              });
            } catch (error) {
              if (!bound || requestVersion !== billingRecordsRequestVersion) {
                respondEmpty();
                return;
              }

              failure(error);
            }
          },

          onError: (error) => {
            handleBillingRecordsError(error, billingRecordsRequestVersion);
          },
        }),

        columns: [
          {
            data: null,
            className: "text-center",
            orderable: false,
            searchable: false,
            render: (_data, _type, _row, meta) => {
              const start = Number(meta.settings?._iDisplayStart) || 0;
              const rowIndex = Number(meta.row) || 0;

              return `<b>${start + rowIndex + 1}</b>`;
            },
          },
          {
            data: "client",
          },
          {
            data: "type",
          },
          {
            data: "project",
          },
          {
            data: "hours",
            render: (data, type) => {
              if (type !== "display") {
                return data;
              }

              return AppUtils.formatHours(Number(data || 0));
            },
          },
          {
            data: "date",
            render: (data, type) => {
              if (type !== "display") {
                return data;
              }

              return formatDisplayDate(data);
            },
          },
          {
            data: "paymentStatus",
            className: "text-center",
            render: (data, type) => {
              const status = normalizeBillingStatus(data);

              if (type !== "display") {
                return status;
              }

              return createBillingStatusBadge(status);
            },
          },
        ],

        batchCache: {
          enabled: true,

          // Cache each page response for 60 seconds.
          expiry: 60 * 1000,

          // Do not fetch again when a cached page is available.
          backgroundRefresh: false,

          getKey: (request) => {
            const requestVersion = billingRecordsRequestVersion;

            const cacheParams = {
              version: requestVersion,

              startDate: billingDateRange.startDate,
              endDate: billingDateRange.endDate,

              start: Number(request.start) || 0,
              length: Number(request.length) || 10,

              search: String(request.search?.value || "")
                .trim()
                .toLowerCase(),

              order: (request.order || []).map((item) => ({
                column: Number(item.column),
                dir: item.dir,
              })),
            };

            return {
              key: `gcb_billing_records_${JSON.stringify(cacheParams)}`,

              context: {
                requestVersion,
              },
            };
          },

          isCurrent: (context) =>
            bound && context?.requestVersion === billingRecordsRequestVersion,

          onCachedData: (response) => {
            updateBillingRecordsState(response);
          },

          onCacheMiss: () => {
            if (billingRecordsFilterSubmitting) {
              return;
            }

            const table = DataTableModule.getInstance(BILLING_TABLE_ID);
            const hasRows = table && table.rows().any();

            if (!hasRows) {
              DataTableModule.showLoaderDelayed(BILLING_TABLE_ID, {
                delay: 3000,
                message: "Loading billing records...",
                mobileContainerId: BILLING_MOBILE_CONTAINER_ID,
              });
            }
          },

          onFreshData: (response) => {
            updateBillingRecordsState(response);
          },

          onError: (error, context) => {
            handleBillingRecordsError(error, context?.requestVersion);
          },
        },

        initialState: INITIAL_STATE,

        emptyState: EMPTY_STATE,

        // Keep any other existing DataTable options here.
      },
    });

    if (!instance) {
      return;
    }

    TableModule.initMobileStackControls({
      tableId: BILLING_TABLE_ID,
      containerId: BILLING_MOBILE_CONTAINER_ID,

      searchable: true,
      sortable: true,
      pagination: true,
      pageSizes: [5, 10, 20],

      sortColumns: [
        { column: 1, label: "Client" },
        { column: 4, label: "Hours" },
        { column: 5, label: "Date" },
        { column: 6, label: "Payment Status" },
      ],

      defaultSortColumn: 5,
      defaultSortDirection: "desc",

      onRender: renderBillingRecordsMobile,

      initialState: INITIAL_STATE,

      emptyState: EMPTY_STATE,
    });
  };

  const updateBillingRecordsState = (response) => {
    if (!bound) {return;}

    billingRecordsCount = Number(response?.recordsTotal || 0);
    billingRecordsLoaded = true;

    billingRecordsFilterSubmitting = false;

    DataTableModule.clearLoaderDelay(BILLING_TABLE_ID, BILLING_MOBILE_CONTAINER_ID);

    TableModule.hideMobileStackLoader(BILLING_MOBILE_CONTAINER_ID);

    $("#btn-generate-billing-records-csv").prop("disabled", false);
  };

  function normalizeBillingStatus(value) {
    const status = String(value || "").toUpperCase();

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

  const handleGenerateBillingRecordsCSV = async () => {
    const dates = datePicker?.selectedDates || [];

    if (!dates.length) {
      AppUtils.showError("Please select a date range.");

      return;
    }

    const startDate = formatDate(dates[0]);

    const endDate = formatDate(dates[1] || dates[0]);

    if (startDate > endDate) {
      AppUtils.showError("The start date cannot be later than the end date.");

      return;
    }
    
    const requestId = RequestManager.enqueue(
      "generate-billing-csv",
      { startDate, endDate },
      `Generate Billing Records CSV — ${startDate} to ${endDate}`,
    );

    if (!requestId) {
      return;
    }

    AppUtils.showDashboardToast(
      "Billing Records CSV added to the request queue.",
    );

    let unsubscribeCompletion = () => {};

    unsubscribeCompletion = RequestManager.subscribe((state) => {
      const finishedRequest = state.history.find(
        (request) => request.id === requestId,
      );

      if (!finishedRequest) {
        return;
      }

      unsubscribeCompletion();

      if (finishedRequest.status !== "completed") {
        return;
      }

      const result = finishedRequest.result;

      loadBillingRecords(startDate, endDate);
      ReportsOverview.loadReportsOverview();
      loadBillingCSVExportCount();

      if (result?.downloaded) {
        AppUtils.showDashboardToast(
          `Existing CSV downloaded (${result.recordCount} records).`,
          "success",
        );
        return;
      }

      AppUtils.showDashboardToast(
        result?.reusedExisting
          ? `Existing CSV reused (${result.recordCount} records).`
          : `CSV generated successfully (${result.recordCount} records).`,
        "success",
      );
    });

  };

  const loadBillingCSVExportCount = async () => {
    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "getBillingRecordsCSVExportCount",
        args: [sessionId, signature],

        onSuccess: (count) => {
          $("#csv-generated-count").text(Number(count || 0));
        },

        onError: (error) => {
          console.warn(
            "[ReportsDataExport] Failed to load CSV export count:",
            error,
          );
        },
      });
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(
        error?.message || "Failed to load CSV export count.",
      );
    }
  };

  const updateSelectedRange = (startDate, endDate) => {
    const start = parseLocalDate(startDate);
    const end = parseLocalDate(endDate);

    const startText = formatDisplayDate(start);
    const endText = formatDisplayDate(end);

    $("#billingRecordsSelectedRange").text(
      startText === endText ? startText : `${startText} – ${endText}`,
    );
  };

  const createBillingStatusBadge = (status) => {
    const badgeClass =
      {
        PAID: "bg-success",
        UNPAID: "bg-danger",
        INVOICED: "bg-warning",
        OUTSTANDING: "bg-alternate",
        DISPUTED: "bg-dark",
      }[status] || "bg-secondary";

    return `
    <span class="badge ${badgeClass}">
      ${AppUtils.escapeHtml(status)}
    </span>
  `;
  };

  const formatDate = (date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  };

  const parseLocalDate = (value) => {
    if (!value) {
      return new Date();
    }

    const [year, month, day] = value.split("-").map(Number);

    return new Date(year, month - 1, day);
  };

  const formatDisplayDate = (value) => {
    if (!value) {
      return "";
    }

    if (value instanceof Date) {
      return value.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
    }

    const dateString = String(value);

    const date = new Date(`${dateString}T00:00:00`);

    if (Number.isNaN(date.getTime())) {
      return dateString;
    }

    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  };

  const renderBillingRecordsMobile = (rows = []) => {
    const $container = $(BILLING_MOBILE_CONTAINER_ID);

    if (!$container.length) {
      return;
    }

    $container.empty();

    rows.forEach((record) => {
      if (!record) {
        return;
      }

      const status = normalizeBillingStatus(record.paymentStatus);

      const $card = $(`
      <div class="table-details-mobile-stack-card">
        <div class="table-details-mobile-stack-heading">
          <div class="table-details-mobile-stack-identity">
            <strong class="text-dark"></strong>
            <span class="text-muted small mt-1"></span>
          </div>
          <div class="table-details-mobile-stack-status"></div>
        </div>

        <div class="table-details-mobile-stack-body"></div>
      </div>
    `);

      const $identity = $card.find(".table-details-mobile-stack-identity");

      $identity.find("strong").text(record.client || "—");
      $identity.find("span").text(formatDisplayDate(record.date) || "—");

      $card
        .find(".table-details-mobile-stack-status")
        .append(createBillingStatusBadge(status));

      const details = [
        ["Type", record.type],
        ["Project", record.project],
        ["Hours", AppUtils.formatHours(Number(record.hours || 0))],
      ];

      const $body = $card.find(".table-details-mobile-stack-body");

      details.forEach(([label, value]) => {
        const $item = $("<div>").addClass(
          "d-flex justify-content-between align-items-start py-2",
        );

        $("<span>")
          .addClass("text-muted small me-3")
          .text(label)
          .appendTo($item);

        $("<span>")
          .addClass("text-dark small text-end")
          .text(value || "—")
          .appendTo($item);

        $body.append($item);
      });

      $container.append($card);
    });
  };

  return {
    init,
    destroy,
  };
})();

export { reportsDataExportPage };

