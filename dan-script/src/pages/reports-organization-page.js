import { AppUtils } from "../utils/utils.js";
import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { TableModule } from "../tables/tables.js";
import { RequestManager } from "../requests/request-manager.js";
import { DataTableModule } from "../components/data-table.js";
import { ReportService } from "../reports/service.js";

const reportsOrganizationPage = (() => {
  const ROOT = "#admin-organization-reports-page";

  const MONTH_SELECT = "#organizationMonthlyReportMonth";
  const MONTH_YEAR_SELECT = "#organizationMonthlyReportYear";
  const YEAR_SELECT = "#organizationYearlyReportYear";

  const MONTHLY_BUTTON = "#btn-generate-organization-monthly-report";
  const YEARLY_BUTTON = "#btn-generate-organization-yearly-report";

  const HISTORY_TABLE_ID = "#organization-reports-history-table";
  const HISTORY_MOBILE_ID = "#organization-reports-history-table-mobile";

  const HISTORY_TABLE_TITLE = "Organization Report History";

  const HISTORY_INITIAL_STATE = {
    icon: "pe-7s-folder",
    title: "Recent Organization Reports",
    message: "Your organization reports will appear here once available.",
  };

  const HISTORY_EMPTY_STATE = {
    icon: "pe-7s-folder",
    title: "No organization reports generated yet",
    message: "Generated organization reports will appear here once available.",
  };

  const CSV_DATE_RANGE = "#organizationBillingCSVDateRange";
  const CSV_SELECTED_RANGE = "#organizationBillingCSVSelectedRange";
  const CSV_BUTTON = "#btn-generate-organization-billing-csv";

  let csvDatePicker = null;

  let historyInitialized = false;
  let historyRequestVersion = 0;
  let historyRefreshRequested = false;

  let initialized = false;

  // ---------------------------------------------------------
  // INITIALIZATION
  // ---------------------------------------------------------

  function init() {
    if (initialized) {
      return;
    }

    if (!$(ROOT).length) {
      return;
    }

    initialized = true;

    populatePeriodSelectors();
    initCSVDateRangePicker();
    bindActions();
    loadHistory();

    setGenerationButtonsState();
  }

  function destroy() {
    if (!initialized) {
      return;
    }

    $(document).off(".adminOrganizationReports");

    if (csvDatePicker) {
      csvDatePicker.destroy();
      csvDatePicker = null;
    }

    historyInitialized = false;
    historyRequestVersion++;

    historyRefreshRequested = false;

    DataTableModule.clearLoaderDelay(HISTORY_TABLE_ID, HISTORY_MOBILE_ID);

    TableModule.destroyMobileStackControls(HISTORY_TABLE_ID);
    DataTableModule.destroy(HISTORY_TABLE_ID);

    $(HISTORY_MOBILE_ID).empty();

    initialized = false;
  }

  // ---------------------------------------------------------
  // PERIOD SELECTORS
  // ---------------------------------------------------------

  function populatePeriodSelectors() {
    const now = new Date();

    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;

    const monthNames = [
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ];

    const $month = $(MONTH_SELECT);
    const $monthlyYear = $(MONTH_YEAR_SELECT);
    const $year = $(YEAR_SELECT);

    $month.empty();
    $monthlyYear.empty();
    $year.empty();

    monthNames.forEach((name, index) => {
      const monthNumber = index + 1;

      if (monthNumber > currentMonth && currentYear === now.getFullYear()) {
        return;
      }

      $month.append(
        $("<option>", {
          value: monthNumber,
          text: name,
        }),
      );
    });

    for (let year = currentYear; year >= 2024; year--) {
      $monthlyYear.append(
        $("<option>", {
          value: year,
          text: year,
        }),
      );

      $year.append(
        $("<option>", {
          value: year,
          text: year,
        }),
      );
    }

    $month.val(currentMonth);
    $monthlyYear.val(currentYear);
    $year.val(currentYear);
  }

  function initCSVDateRangePicker() {
    const $input = $(CSV_DATE_RANGE);

    if (!$input.length || typeof window.flatpickr !== "function") {
      return;
    }

    if (csvDatePicker) {
      csvDatePicker.destroy();
      csvDatePicker = null;
    }

    csvDatePicker = window.flatpickr($input[0], {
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

        updateCSVSelectedRange(selectedDates);
        setGenerationButtonsState();
      },
    });

    updateCSVSelectedRange([]);
  }

  function formatCSVDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  }

  function updateCSVSelectedRange(selectedDates = []) {
    const $display = $(CSV_SELECTED_RANGE);

    if (!$display.length) {
      return;
    }

    if (!selectedDates.length) {
      $display.text("No date range selected");
      return;
    }

    const startDate = selectedDates[0];
    const endDate = selectedDates[1] || startDate;

    const formatDisplayDate = (date) =>
      date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      });

    const displayText =
      startDate.getTime() === endDate.getTime()
        ? formatDisplayDate(startDate)
        : `${formatDisplayDate(startDate)} – ${formatDisplayDate(endDate)}`;

    $display.text(displayText);
  }

  function setGenerationButtonsState() {
    const month = Number($(MONTH_SELECT).val());
    const monthlyYear = Number($(MONTH_YEAR_SELECT).val());
    const yearlyYear = Number($(YEAR_SELECT).val());

    const hasMonthlyPeriod = month >= 1 && month <= 12 && monthlyYear >= 2024;

    const hasYearlyPeriod = yearlyYear >= 2024;

    $(MONTHLY_BUTTON).prop("disabled", !hasMonthlyPeriod);
    $(YEARLY_BUTTON).prop("disabled", !hasYearlyPeriod);

    const selectedDates = csvDatePicker?.selectedDates || [];

    const hasValidCSVRange =
      selectedDates.length >= 1 &&
      selectedDates.length <= 2 &&
      selectedDates.every(
        (date) => date instanceof Date && !Number.isNaN(date.getTime()),
      );

    $(CSV_BUTTON).prop("disabled", !hasValidCSVRange);
  }

  // ---------------------------------------------------------
  // EVENT BINDINGS
  // ---------------------------------------------------------

  function bindActions() {
    $(document)
      .off(".adminOrganizationReports")
      .on(
        "change.adminOrganizationReports",
        `${MONTH_SELECT}, ${MONTH_YEAR_SELECT}, ${YEAR_SELECT}`,
        setGenerationButtonsState,
      )
      .on(
        "click.adminOrganizationReports",
        MONTHLY_BUTTON,
        handleMonthlyGeneration,
      )
      .on(
        "click.adminOrganizationReports",
        YEARLY_BUTTON,
        handleYearlyGeneration,
      )
      .on(
        "click.adminOrganizationReports",
        CSV_BUTTON,
        handleOrganizationBillingCSVGeneration,
      )
      // Report History actions
      .on("click.reports", ".btn-action-report", (e) => {
        const url = $(e.currentTarget).data("url");

        const reportUrl = ReportService.getSafeReportUrl(url);

        if (!reportUrl) {
          AppUtils.showError("Report link is invalid or unavailable.");
          return;
        }

        window.open(reportUrl, "_blank", "noopener,noreferrer");
      });
  }

  // ---------------------------------------------------------
  // GENERATION ACTIONS
  // ---------------------------------------------------------

  function formatUpdatedAt(value) {
    if (!value) {
      return "Not available";
    }

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
      return String(value);
    }

    return date.toLocaleString();
  }

  function formatReportPeriod(value, type) {
    if (!value) {
      return "—";
    }

    const normalizedType = String(type || "").toLowerCase();

    if (normalizedType === "csv") {
      const dates = String(value).split(/\s+to\s+/i);

      if (dates.length === 2) {
        const startDate = formatHistoryDate(dates[0]);
        const endDate = formatHistoryDate(dates[1]);

        if (startDate && endDate) {
          return `${startDate} – ${endDate}`;
        }
      }

      return String(value);
    }

    const date = new Date(value);

    if (!Number.isNaN(date.getTime())) {
      if (normalizedType === "monthly") {
        return date.toLocaleDateString("en-US", {
          month: "long",
          year: "numeric",
        });
      }

      return date.getFullYear().toString();
    }

    return String(value);
  }

  function formatHistoryDate(value) {
    const text = String(value || "").trim();

    if (!text) {
      return "";
    }

    let date;

    // Parse yyyy-MM-dd as a local date to avoid timezone shifts.
    const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);

    if (isoMatch) {
      const [, year, month, day] = isoMatch.map(Number);

      date = new Date(year, month - 1, day);

      if (
        date.getFullYear() !== year ||
        date.getMonth() !== month - 1 ||
        date.getDate() !== day
      ) {
        return "";
      }
    } else {
      // Also supports existing values returned as full JavaScript Date strings.
      date = new Date(text);
    }

    if (Number.isNaN(date.getTime())) {
      return "";
    }

    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }

  // ---------------------------------------------------------
  // GENERATION ACTIONS
  // ---------------------------------------------------------

  function handleMonthlyGeneration() {
    const month = Number($(MONTH_SELECT).val());
    const year = Number($(MONTH_YEAR_SELECT).val());

    if (!month || !year) {
      AppUtils.showError("Please select a valid monthly reporting period.");
      return;
    }

    const monthName = $(MONTH_SELECT).find(":selected").text();
    const period = `${monthName} ${year}`;

    AppUtils.confirmAction(
      "generateOrganizationMonthlyReport",
      "Generate Organization Monthly Report?",
      `This will generate the organization-wide monthly PDF report for ${period}, combining data from all enabled managers. Do you want to continue?`,
      () => enqueueOrganizationReport("monthly", month, year, period),
    );
  }

  function handleYearlyGeneration() {
    const year = Number($(YEAR_SELECT).val());

    if (!year || year < 2024) {
      AppUtils.showError("Please select a valid reporting year.");
      return;
    }

    const period = String(year);

    AppUtils.confirmAction(
      "generateOrganizationYearlyReport",
      "Generate Organization Yearly Report?",
      `This will generate the organization-wide yearly PDF report for ${period}, combining data from all enabled managers. Do you want to continue?`,
      () => enqueueOrganizationReport("yearly", null, year, period),
    );
  }

  function enqueueOrganizationReport(type, month, year, period) {
    const title =
      type === "monthly"
        ? `Organization Monthly Report — ${period}`
        : `Organization Yearly Report — ${period}`;

    try {
      const requestId = RequestManager.enqueue(
        "generate-organization-report",
        {
          type,
          month,
          year,
        },
        title,
      );

      if (!requestId) {
        return;
      }

      AppUtils.showDashboardToast(
        "Organization report added to the request queue.",
      );

      let unsubscribeCompletion = () => {};

      unsubscribeCompletion = RequestManager.subscribe((state) => {
        const finishedRequest = state.history.find(
          (request) => request.id === requestId,
        );

        if (!finishedRequest) {
          return;
        }

        if (
          finishedRequest.status !== "completed" &&
          finishedRequest.status !== "failed"
        ) {
          return;
        }

        unsubscribeCompletion();

        if (finishedRequest.status === "failed") {
          const errorMessage =
            finishedRequest.error?.message ||
            finishedRequest.error ||
            finishedRequest.message ||
            "Organization report generation failed. Please check the request details.";

          AppUtils.showError(String(errorMessage));
          return;
        }

        loadHistory(true);

        AppUtils.showDashboardToast(
          `${type === "monthly" ? "Monthly" : "Yearly"} organization report generated successfully.`,
          "success",
        );
      });
    } catch (error) {
      console.error(
        "[AdminOrganizationReports] Unable to enqueue report:",
        error,
      );

      AppUtils.showError(
        error?.message ||
          "Unable to add the organization report request. Please try again.",
      );
    }
  }

  // ---------------------------------------------------------
  // ORGANIZATION REPORT HISTORY
  // ---------------------------------------------------------

  function loadHistory(refresh = false) {
    const $table = $(HISTORY_TABLE_ID);

    if (!$table.length) {
      return;
    }

    if (historyInitialized) {
      const table = DataTableModule.getInstance(HISTORY_TABLE_ID);

      if (table) {
        historyRefreshRequested = refresh;
        table.ajax.reload();
        return;
      }

      historyInitialized = false;
    }

    historyInitialized = true;
    initHistoryTable(refresh);
  }

  function initHistoryTable(refresh = false) {
    DataTableModule.init({
      title: HISTORY_TABLE_TITLE,
      tableId: HISTORY_TABLE_ID,
      debug: false,

      options: {
        processing: true,
        ordering: true,
        orderMulti: false,
        deferRender: true,

        paging: true,
        pageLength: 10,
        lengthChange: false,
        searching: false,

        order: [[0, "desc"]],

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info"],
          bottomEnd: ["paging"],
        },

        columns: [
          {
            data: "createdAt",
            className: "text-nowrap",
            render: (value, type) => {
              if (type !== "display") {
                return value || "";
              }

              return AppUtils.escapeHtml(formatUpdatedAt(value));
            },
          },
          {
            data: "reportType",
            className: "text-center",
            render: (value, type) => {
              if (type !== "display") {
                return value || "";
              }

              return renderHistoryTypeBadge(value);
            },
          },
          {
            data: "reportPeriod",
            render: (value, type, row) => {
              if (type !== "display") {
                return value || "";
              }

              return AppUtils.escapeHtml(
                formatReportPeriod(value, row?.reportType),
              );
            },
          },
          {
            data: null,
            className: "action-btn-group",
            orderable: false,
            searchable: false,
            render: (_data, type, row) => {
              return type === "display" ? renderHistoryAction(row) : "";
            },
          },
        ],

        ajax: (request, done) => {
          const currentRequest = ++historyRequestVersion;
          const shouldRefresh = historyRefreshRequested || refresh;

          historyRefreshRequested = false;

          DataTableModule.showLoaderDelayed(HISTORY_TABLE_ID, {
            delay: 3000,
            message: "Loading organization report history...",
            mobileContainerId: HISTORY_MOBILE_ID,
          });

          const isCurrentRequest = () =>
            historyInitialized && currentRequest === historyRequestVersion;

          getAuthArgs()
            .then(([sessionId, signature]) => {
              if (!isCurrentRequest()) {
                return;
              }

              AppUtils.cachedGScriptCall(
                "adminOrganizationReportHistory",
                "getOrganizationReportHistory",
                [sessionId, signature, 25],
                (data) => {
                  if (!isCurrentRequest()) {
                    return;
                  }

                  DataTableModule.clearLoaderDelay(
                    HISTORY_TABLE_ID,
                    HISTORY_MOBILE_ID,
                  );

                  if (!data || data.success !== true) {
                    handleHistoryError(
                      "Unable to load organization report history.",
                    );

                    done({ data: [] });
                    return;
                  }

                  const completedReports = (
                    Array.isArray(data.reports) ? data.reports : []
                  ).filter((report) => {
                    const isCompleted =
                      String(report?.operationStatus || "")
                        .trim()
                        .toUpperCase() === "COMPLETED";

                    const hasValidUrl = Boolean(
                      getSafeReportUrl(report?.reportUrl),
                    );

                    const hasFileId = /^[a-zA-Z0-9_-]+$/.test(
                      String(report?.fileId || "").trim(),
                    );

                    return isCompleted && hasValidUrl && hasFileId;
                  });

                  done({
                    data: completedReports,
                  });
                },
                false,
                shouldRefresh,
                AppUtils.CACHE_EXPIRY.DAY,
                null,
                (error) => {
                  if (!isCurrentRequest()) {
                    return;
                  }

                  DataTableModule.clearLoaderDelay(
                    HISTORY_TABLE_ID,
                    HISTORY_MOBILE_ID,
                  );

                  console.error(
                    "[OrganizationReports] History loading failed:",
                    error,
                  );

                  handleHistoryError(
                    error?.message ||
                      "Unable to load organization report history.",
                  );

                  done({ data: [] });
                },
              );
            })
            .catch((error) => {
              if (!isCurrentRequest()) {
                return;
              }

              DataTableModule.clearLoaderDelay(
                HISTORY_TABLE_ID,
                HISTORY_MOBILE_ID,
              );

              console.error(
                "[OrganizationReports] Authentication failed:",
                error,
              );

              handleInvalidSessionError(error);

              handleHistoryError(
                error?.message || "Unable to load organization report history.",
              );

              done({ data: [] });
            });
        },

        initialState: HISTORY_INITIAL_STATE,
        emptyState: HISTORY_EMPTY_STATE,
      },
    });

    if ($(HISTORY_MOBILE_ID).length) {
      TableModule.initMobileStackControls({
        tableId: HISTORY_TABLE_ID,
        containerId: HISTORY_MOBILE_ID,

        searchable: false,
        sortable: true,
        pagination: true,

        pageSizes: [5, 10, 20],

        sortColumns: [
          { column: 0, label: "Created" },
          { column: 1, label: "Report Type" },
          { column: 2, label: "Period" },
        ],

        defaultSortColumn: 0,
        defaultSortDirection: "desc",

        onRender: renderHistoryMobile,

        initialState: HISTORY_INITIAL_STATE,
        emptyState: HISTORY_EMPTY_STATE,
      });
    }
  }

  function handleHistoryError(message) {
    TableModule.showRegularTableError(HISTORY_TABLE_ID, message);

    AppUtils.errorDataMobileLoader(message, HISTORY_MOBILE_ID);
  }

  function renderHistoryTypeBadge(type) {
    const normalized = String(type || "").toUpperCase();

    const config = {
      MONTHLY: "bg-grow-early",
      YEARLY: "bg-alternate",
      CSV: "bg-info",
    };

    const badgeClass = config[normalized] || "bg-secondary";

    return `
    <span class="badge text-white ${badgeClass}">
      ${AppUtils.escapeHtml(formatReportType(type))}
    </span>
  `;
  }

  function renderHistoryAction(report) {
    const reportUrl = getSafeReportUrl(report?.reportUrl);
    const fileId = String(report?.fileId || "").trim();

    const isCompleted =
      String(report?.operationStatus || "").toUpperCase() === "COMPLETED";

    const isValidFileId = /^[a-zA-Z0-9_-]+$/.test(fileId);

    if (!isCompleted || !reportUrl || !isValidFileId) {
      return `
      <span class="text-muted small">Not available</span>
    `;
    }

    const normalized = String(report.reportType || "").toLowerCase();

    const downloadUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
    const viewTitle = normalized === "csv" ? "Open CSV" : "View Report";

    return `
      <div class="dropleft btn-group">
        <button
          type="button"
          class="p-0 btn border-0"
          data-bs-toggle="dropdown"
          aria-haspopup="true"
          aria-expanded="false"
          title="Report actions"
        >
          <i class="pe-7s-more"></i>
        </button>

        <div
          tabindex="-1"
          role="menu"
          aria-hidden="true"
          class="dropdown-menu"
        >
          <button
            type="button"
            tabindex="0"
            role="menuitem"
            class="dropdown-item btn-report-action btn-action-report"
            data-url="${AppUtils.escapeHtml(reportUrl)}"
            title="View organization report"
          >
            <i class="pe-7s-look me-2 text-info"></i>
            ${AppUtils.escapeHtml(viewTitle)}
          </button>

          <button
            type="button"
            tabindex="0"
            role="menuitem"
            class="dropdown-item btn-report-action btn-action-report"
            data-url="${AppUtils.escapeHtml(downloadUrl)}"
            title="Download organization report"
          >
            <i class="pe-7s-download me-2 text-primary"></i>
            Download
          </button>
        </div>
      </div>
    `;
    
  }

  function renderHistoryMobile(rows = []) {
    const $container = $(HISTORY_MOBILE_ID);

    if (!$container.length) {
      return;
    }

    $container.empty();

    rows.forEach((report) => {
      if (!report) {
        return;
      }

      const $card = $(`
      <div class="table-details-mobile-stack-card">

        <div class="table-details-mobile-stack-heading">

          <div class="table-details-mobile-stack-identity">

            <strong>
              ${AppUtils.escapeHtml(
                formatReportPeriod(report.reportPeriod, report.reportType),
              )}
            </strong>

            <small>
              ${AppUtils.escapeHtml(formatUpdatedAt(report.createdAt))}
            </small>

          </div>

          ${renderHistoryTypeBadge(report.reportType)}

        </div>

        <div class="table-details-mobile-stack-actions"></div>

      </div>
    `);

      $card
        .find(".table-details-mobile-stack-actions")
        .append(renderHistoryAction(report));

      $container.append($card);
    });
  }

  function handleOrganizationBillingCSVGeneration() {
    const selectedDates = csvDatePicker?.selectedDates || [];

    if (!selectedDates.length || selectedDates.length > 2) {
      AppUtils.showDashboardToast(
        "Please select a valid billing date range.",
        "warning",
      );
      return;
    }

    const startDate = formatCSVDate(selectedDates[0]);
    const endDate = formatCSVDate(selectedDates[1] || selectedDates[0]);

    if (startDate > endDate) {
      AppUtils.showDashboardToast(
        "Please select a valid billing date range.",
        "warning",
      );
      return;
    }

    AppUtils.confirmAction(
      "generateOrganizationBillingCSV",
      "Generate Organization Billing CSV?",
      `This will export organization-wide billing records from ${startDate} to ${endDate}, including all enabled managers. Do you want to continue?`,
      () => enqueueOrganizationBillingCSV(startDate, endDate),
    );
  }

  function enqueueOrganizationBillingCSV(startDate, endDate) {
    const title = `Organization Billing CSV — ${startDate} to ${endDate}`;

    try {
      const requestId = RequestManager.enqueue(
        "generate-organization-billing-csv",
        {
          startDate,
          endDate,
        },
        title,
      );

      if (!requestId) {
        return;
      }

      AppUtils.showDashboardToast(
        "Organization billing CSV added to the request queue.",
      );

      let unsubscribeCompletion = () => {};

      unsubscribeCompletion = RequestManager.subscribe((state) => {
        const finishedRequest = state.history.find(
          (request) => request.id === requestId,
        );

        if (!finishedRequest) {
          return;
        }

        if (
          finishedRequest.status !== "completed" &&
          finishedRequest.status !== "failed"
        ) {
          return;
        }

        unsubscribeCompletion();

        if (finishedRequest.status === "failed") {
          const errorMessage =
            finishedRequest.error?.message ||
            finishedRequest.error ||
            finishedRequest.message ||
            "Organization billing CSV generation failed. Please check the request details.";

          AppUtils.showError(String(errorMessage));
          return;
        }

        loadHistory(true);

        AppUtils.showDashboardToast(
          "Organization billing CSV generated successfully.",
          "success",
        );
      });
    } catch (error) {
      console.error(
        "[AdminOrganizationReports] Unable to enqueue billing CSV:",
        error,
      );

      AppUtils.showError(
        error?.message ||
          "Unable to add the organization billing CSV request. Please try again.",
      );
    }
  }

  function formatReportType(type) {
    const normalized = String(type || "").toLowerCase();

    const labels = {
      monthly: "Monthly Report",
      yearly: "Yearly Report",
      csv: "Billing CSV",
    };

    return labels[normalized] || "Organization Report";
  }

  function getSafeReportUrl(url) {
    const value = String(url || "").trim();

    if (!value || !/^https:\/\/[^\s"'<>]+$/i.test(value)) {
      return "";
    }

    return value;
  }

  return {
    init,
    destroy,
  };
})();

export { reportsOrganizationPage };