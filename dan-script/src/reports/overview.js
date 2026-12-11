import { AppUtils } from "../utils/utils";
import { DataTableModule } from "../components/data-table";
import { GcbAuthModule } from "../auth/auth";
import { ReportService } from "./service";
import { TableModule } from "../tables/tables";

const ReportsOverview = (() => {
  const TABLE_ID = "#reports-export-table";
  const TABLE_TITLE = "Reports Overview";

  const MOBILE_CONTAINER_ID = "#reports-export-table-mobile";

  const INITIAL_STATE = {
    icon: "pe-7s-folder",
    title: "Recent Generated Reports",
    message: "Your generated reports will appear here once available.",
  };

  const EMPTY_STATE = {
    icon: "pe-7s-folder",
    title: "No reports generated yet",
    message: "Your generated reports will appear here once available.",
  };

  let requestVersion = 0;
  let initialized = false;

  function loadReportsOverview() {
    if (initialized) {
      const table = DataTableModule.getInstance(TABLE_ID);

      if (table) {
        table.ajax.reload();
        return;
      }
    }

    initialized = true;
    initReportsTable();
  }

  function initReportsTable() {
    DataTableModule.init({
      title: TABLE_TITLE,
      tableId: TABLE_ID,
      debug: false,

      options: {
        processing: true,
        ordering: false,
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
            data: null,
            className: "text-center",
            render: (data, type, row, meta) =>
              type === "display" ? `<b>${meta.row + 1}</b>` : meta.row + 1,
          },
          {
            data: "date",
            render: (value, type) =>
              type === "display" ? AppUtils.escapeHtml(value || "—") : value,
          },
          {
            data: "name",
            className: "text-center",
            render: (value, type, row) =>
              type === "display" ? renderReportNameCell(value, row) : value,
          },
          {
            data: "type",
            className: "text-center",
            render: (value, type) =>
              type === "display" ? renderReportTypeBadge(value) : value,
          },
          {
            data: null,
            className: "action-btn-group",
            orderable: false,
            searchable: false,
            render: (data, type, row) =>
              type === "display" ? renderReportActions(row) : "",
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          const currentRequest = ++requestVersion;

          DataTableModule.showLoaderDelayed(TABLE_ID, {
            delay: 3000,
            message: "Loading reports...",
            mobileContainerId: MOBILE_CONTAINER_ID,
          });

          const isCurrentRequest = () =>
            initialized && currentRequest === requestVersion;

          GcbAuthModule.getAuthArgs()
            .then(([sessionId, signature]) => {
              if (!isCurrentRequest()) {
                return;
              }

              AppUtils.cachedGScriptCall(
                "reportsOverview",
                "getReportsOverview",
                [sessionId, signature],
                (data) => {
                  if (!isCurrentRequest()) {
                    return;
                  }

                  DataTableModule.clearLoaderDelay(
                    TABLE_ID,
                    MOBILE_CONTAINER_ID,
                  );

                  if (!data || typeof data !== "object") {
                    handleReportsError("Unable to load reports overview.");

                    done({ data: [] });
                    return;
                  }

                  renderReportStatus(data);
                  renderReportCounts(data.counts || {});

                  done({
                    data: Array.isArray(data.logs) ? data.logs : [],
                  });
                },
                false,
                true,
                AppUtils.CACHE_EXPIRY.DAY,
                null,
                (error) => {
                  if (!isCurrentRequest()) {
                    return;
                  }

                  DataTableModule.clearLoaderDelay(
                    TABLE_ID,
                    MOBILE_CONTAINER_ID,
                  );

                  console.error(
                    "[ReportsOverview] Failed to load reports overview:",
                    error,
                  );

                  handleReportsError(
                    error?.message || "Unable to load reports overview.",
                  );

                  done({ data: [] });
                },
              );
            })
            .catch((error) => {
              if (!isCurrentRequest()) {
                return;
              }

              DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_CONTAINER_ID);

              console.error(
                "[ReportsOverview] Failed to load reports overview:",
                error,
              );

              handleReportsError(
                error?.message || "Unable to load reports overview.",
              );

              done({ data: [] });
            });
        },

        initialState: INITIAL_STATE,
        emptyState: EMPTY_STATE,
      },
    });

    TableModule.initMobileStackControls({
      tableId: TABLE_ID,
      containerId: MOBILE_CONTAINER_ID,

      searchable: false,
      sortable: true,
      pagination: true,

      pageSizes: [5, 10, 20],

      sortColumns: [
        { column: 1, label: "Date" },
        { column: 2, label: "Report" },
        { column: 3, label: "Type" },
      ],

      defaultSortColumn: 1,
      defaultSortDirection: "desc",

      onRender: renderReportLogsMobile,

      initialState: INITIAL_STATE,

      emptyState: EMPTY_STATE,
    });
  }

  function handleReportsError(message) {
    TableModule.showRegularTableError(TABLE_ID, message);

    AppUtils.errorDataMobileLoader(message, MOBILE_CONTAINER_ID);
  }

  function renderReportNameCell(name, log) {
    const reportName = name || "Untitled Report";

    const isBillingReport = String(log?.type || "").toUpperCase() === "BILLING";

    const fileIcon = isBillingReport ? "fa-file-csv" : "fa-file-pdf";

    return `
    <span class="badge bg-light text-gc">
      <i class="fa-solid ${fileIcon} fs-5 me-1"></i>
      ${AppUtils.escapeHtml(reportName)}
    </span>
  `;
  }

  function renderReportTypeBadge(reportType) {
    const type = String(reportType || "").toUpperCase();

    const badgeClass =
      {
        MONTHLY: "bg-grow-early",
        YEARLY: "bg-alternate",
        DATAEXPORT: "bg-night-sky",
        BILLING: "bg-night-sky",
      }[type] || "bg-secondary";

    return `
    <span class="badge text-white ${badgeClass}">
      ${AppUtils.escapeHtml(reportType || "Other")}
    </span>
  `;
  }

  function renderReportActions(log) {
    const reportId = AppUtils.escapeHtml(log?.id ?? "");
    const safeReportUrl = AppUtils.escapeHtml(
      ReportService.getSafeReportUrl(log?.link || ""),
    );

    const isBillingReport = String(log?.type || "").toUpperCase() === "BILLING";

    const viewTitle = isBillingReport ? "Open CSV" : "View Report";

    return `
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
        class="dropdown-item btn-report-action btn-view-report"
        data-url="${safeReportUrl}"
      >
        <i class="pe-7s-display2 me-2 text-info"></i>
        ${viewTitle}
      </button>

      <button
        type="button"
        tabindex="0"
        role="menuitem"
        data-required-role="manager"
        class="dropdown-item btn-report-action btn-email-report"
        data-id="${reportId}"
      >
        <i class="pe-7s-mail me-2 text-success"></i>
        Send Email
      </button>

      <button
        type="button"
        tabindex="0"
        role="menuitem"
        data-required-role="manager"
        class="dropdown-item btn-report-action btn-discord-report"
        data-id="${reportId}"
      >
        <i class="pe-7s-joy me-2 text-alternate"></i>
        Send to Discord
      </button>
    </div>
  `;
  }

  function renderReportStatus(data) {
    $("#last-monthly-report").text(getLatestReportDate(data.logs, "Monthly"));

    $("#last-yearly-report").text(getLatestReportDate(data.logs, "Yearly"));

    $("#next-scheduled-report").text(data.nextScheduled || "-");

    updateConnectionStatus("#drive-storage-status", data.driveStorage);

    updateConnectionStatus("#discord-status", data.discord);

    updateConnectionStatus("#email-status", data.email);
  }

  function renderReportCounts(counts) {
    $("#monthly-reports-count").text(counts.monthly ?? 0);

    $("#yearly-reports-count").text(counts.yearly ?? 0);

    $("#pdf-generated-count").text(counts.pdfGenerated ?? 0);

    updateConnectionStatus(
      "#automation-status",
      counts.automation,
      "Active",
      "Warning",
    );
  }

  function renderReportLogsMobile(rows = []) {
    const $container = $(MOBILE_CONTAINER_ID);

    if (!$container.length) {
      return;
    }

    if (!rows.length) {
      $container.html(`
      <div class="admin-client-empty">
        <i class="fa fa-folder-open"></i>
        <strong>No reports generated yet</strong>
        <span>Your generated reports will appear here once available.</span>
      </div>
    `);

      return;
    }

    const cards = rows.map((log) => {
      const reportDate = String(log?.date ?? "");
      const reportName = String(log?.name ?? "Untitled Report");
      const reportId = String(log?.id ?? "");
      const reportLink = String(log?.link ?? "");
      const reportType = String(log?.type ?? "");

      const normalizedType = reportType.toUpperCase();

      const badgeClass =
        {
          MONTHLY: "bg-grow-early",
          YEARLY: "bg-alternate",
          DATAEXPORT: "bg-night-sky",
          BILLING: "bg-night-sky",
        }[normalizedType] || "bg-secondary";

      const isBillingReport = normalizedType === "BILLING";

      const fileIcon = isBillingReport ? "fa-file-csv" : "fa-file-pdf";

      const viewTitle = isBillingReport ? "Open CSV" : "View Report";

      const safeReportUrl = ReportService.getSafeReportUrl(reportLink);

      return `
      <div class="table-details-mobile-stack-card">

        <div class="table-details-mobile-stack-heading">

          <div class="table-details-mobile-stack-identity">
            <strong>
              ${AppUtils.escapeHtml(reportName)}
            </strong>

            <small>
              ${AppUtils.escapeHtml(reportDate || "—")}
            </small>
          </div>

          <span class="badge text-white ${badgeClass}">
            ${AppUtils.escapeHtml(reportType || "Other")}
          </span>

        </div>

        <div class="table-details-mobile-stack-details">

          <div class="d-flex align-items-center justify-content-between">
            <span class="text-muted font-size-xs">Format</span>

            <strong class="font-size-sm">
              <i class="fa-solid ${fileIcon} me-1"></i>
              ${isBillingReport ? "CSV" : "PDF"}
            </strong>
          </div>

        </div>

        <div class="table-details-mobile-stack-actions">

          <button
            type="button"
            class="btn btn-sm btn-light btn-view-report"
            data-url="${AppUtils.escapeHtml(safeReportUrl)}"
          >
            <i class="pe-7s-display2 me-1"></i>
            ${AppUtils.escapeHtml(viewTitle)}
          </button>

          <button
            type="button"
            class="btn btn-sm btn-light btn-email-report"
            data-required-role="manager"
            data-id="${AppUtils.escapeHtml(reportId)}"
          >
            <i class="pe-7s-mail me-1"></i>
            Email
          </button>

          <button
            type="button"
            class="btn btn-sm btn-light btn-discord-report"
            data-required-role="manager"
            data-id="${AppUtils.escapeHtml(reportId)}"
          >
            <i class="pe-7s-joy me-1"></i>
            Discord
          </button>

        </div>

      </div>
    `;
    });

    $container.html(cards.join(""));
  }

  function getLatestReportDate(logs = [], type) {
    const report = logs.find((log) => log.type === type);

    return report ? report.date : "-";
  }

  function updateConnectionStatus(
    selector,
    connected,
    successText = "Connected",
    failureText = "Not Connected",
  ) {
    $(selector)
      .text(connected ? successText : failureText)
      .toggleClass("text-success", connected)
      .toggleClass("text-danger", !connected);
  }

  function destroy() {
    initialized = false;
    requestVersion++;

    DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_CONTAINER_ID);

    TableModule.destroyMobileStackControls(TABLE_ID);
    DataTableModule.destroy(TABLE_ID);

    $(MOBILE_CONTAINER_ID).empty();
  }

  return {
    loadReportsOverview,
    destroy,
  };
})();

export { ReportsOverview };

