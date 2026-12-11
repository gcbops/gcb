import { GcbAuthModule } from "../auth/auth";
import { DataTableModule } from "../components/data-table";
import { TableModule } from "../tables/tables";
import { AppUtils } from "../utils/utils";
import { ReportService } from "./service";

const ReportHistory = (() => {
  const TABLE_TITLE = "Report History";

  const INITIAL_STATE = {
    icon: "pe-7s-folder",
    title: "Report History",
    message: "Your generated reports will appear here once loaded.",
  };

  async function loadReportHistory({
    cacheKey,
    serverFunction,
    tableId,
    mobileContainerId = null,
    callback = null,
    refresh = false,
  }) {
    const $table = $(tableId);

    if (!$table.length) {
      return;
    }

    const hasCachedData = Boolean(AppUtils.cacheGet(cacheKey));

    if (!hasCachedData) {
      DataTableModule.showInitialState(tableId, INITIAL_STATE);
    }

    if (!hasCachedData || refresh) {
      DataTableModule.showLoaderDelayed(tableId, {
        delay: 3000,
        message: "Loading report history...",
        mobileContainerId,
      });
    }

    try {
      const [sessionId, signature] = await GcbAuthModule.getAuthArgs();

      // Clean up previous instances before reinitializing.
      TableModule.destroyMobileStackControls(tableId);
      DataTableModule.destroy(tableId);

      if (mobileContainerId) {
        $(mobileContainerId).empty();
      }

      DataTableModule.init({
        title: TABLE_TITLE,
        tableId,

        options: {
          serverSide: false,
          processing: false,

          paging: true,
          pageLength: 10,
          lengthChange: false,
          scrollY: "420px",

          order: [[0, "desc"]],

          ajax: (request, dtCallback) => {
            AppUtils.cachedGScriptCall(
              cacheKey,
              serverFunction,
              [sessionId, signature],
              (data) => {
                const reportLogs = Array.isArray(data?.reportLogs)
                  ? data.reportLogs
                  : [];

                DataTableModule.clearLoaderDelay(tableId, mobileContainerId);

                // Pass the report objects to DataTables.
                dtCallback({
                  data: reportLogs,
                });

                // Update the page summary/latest report.
                if (typeof callback === "function") {
                  callback(reportLogs, data);
                }
              },
              false,
              refresh,
            );
          },

          columns: [
            {
              data: null,
              className: "text-center",
              orderable: false,
              searchable: false,
              render: (_data, _type, _row, meta) => {
                return `<b>${meta.row + 1}</b>`;
              },
            },
            {
              data: "date",
              defaultContent: "",
            },
            {
              data: null,
              className: "text-center",
              render: (_data, type, row) => {
                return type === "display"
                  ? createReportBadge(row)
                  : (row?.name ?? "");
              },
            },
            {
              data: null,
              className: "action-btn-group",
              orderable: false,
              searchable: false,
              render: (_data, type, row) => {
                return type === "display" ? createReportActions(row) : "";
              },
            },
          ],

          layout: {
            topStart: null,
            topEnd: null,
            bottomStart: ["info"],
            bottomEnd: ["search", "paging"],
          },

          initialState: INITIAL_STATE,

          emptyState: {
            icon: "pe-7s-folder",
            title: "No reports generated yet",
            message:
              "Your generated reports will appear here once they become available.",
          },
        },
      });

      if (mobileContainerId && $(mobileContainerId).length) {
        TableModule.initMobileStackControls({
          tableId,
          containerId: mobileContainerId,
          searchable: false,
          sortable: true,
          pagination: true,
          pageSizes: [5, 10, 20],

          sortColumns: [
            { column: 1, label: "Date" },
            { column: 2, label: "Report" },
          ],

          defaultSortColumn: 1,
          defaultSortDirection: "desc",

          onRender: (rows) => {
            renderReportHistoryMobile(rows, mobileContainerId);
          },
        });
      }
    } catch (error) {
      console.error(`[ReportHistory] Failed to load ${serverFunction}:`, error);

      DataTableModule.clearLoaderDelay(tableId, mobileContainerId);

      DataTableModule.showError(
        tableId,
        error?.message || "Unable to load report history.",
      );
    }
  }

  function createReportBadge(log) {
    const reportName = AppUtils.escapeHtml(log?.name ?? "");
    const reportType = log?.type ?? "";

    const isBillingReport = reportType === "Billing";

    const fileIcon = isBillingReport ? "fa-file-csv" : "fa-file-pdf";

    return `
      <span class="badge bg-light text-gc">
        <i class="fa-solid ${fileIcon} fs-5 me-1"></i>
        ${reportName}
      </span>
    `;
  }

  function createReportActions(log) {
    const reportLink = ReportService.getSafeReportUrl(log?.link ?? "");
    const reportId = AppUtils.escapeHtml(log?.id ?? "");
    const reportType = AppUtils.escapeHtml(log?.type ?? "");

    const isBillingReport = log?.type === "Billing";
    const viewTitle = isBillingReport ? "Open CSV" : "View Report";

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
            class="dropdown-item btn-report-action btn-view-report"
            data-url="${AppUtils.escapeHtml(reportLink)}"
            title="${AppUtils.escapeHtml(viewTitle)}"
          >
            <i class="pe-7s-display2 me-2 text-info"></i>
            ${AppUtils.escapeHtml(viewTitle)}
          </button>

          <button
            type="button"
            tabindex="0"
            role="menuitem"
            class="dropdown-item btn-report-action btn-email-report"
            data-id="${reportId}"
            data-type="${reportType}"
            title="Send Email"
          >
            <i class="pe-7s-mail me-2 text-success"></i>
            Send Email
          </button>

          <button
            type="button"
            tabindex="0"
            role="menuitem"
            class="dropdown-item btn-report-action btn-discord-report"
            data-id="${reportId}"
            data-type="${reportType}"
            title="Send to Discord"
          >
            <i class="pe-7s-joy me-2 text-alternate"></i>
            Send to Discord
          </button>
        </div>
      </div>
    `;
  }

  function renderReportHistoryMobile(rows = [], containerId) {
    const $container = $(containerId);

    if (!$container.length) {
      return;
    }

    $container.empty();

    rows.forEach((log) => {
      if (!log) {
        return;
      }

      const $card = $(`
      <div class="table-details-mobile-stack-card">
        <div class="table-details-mobile-stack-heading">
          <div class="table-details-mobile-stack-identity table-details-centered"></div>
        </div>

        <div class="table-details-mobile-stack-footer"></div>
      </div>
    `);

      const $identity = $card.find(".table-details-mobile-stack-identity");

      $identity.append(
        createReportBadge(log),
        $("<div>")
          .addClass("text-muted small mt-1")
          .text(log?.date ?? ""),
      );

      $card
        .find(".table-details-mobile-stack-footer")
        .append(createReportActions(log));

      $container.append($card);
    });
  }

  function loadCustomMonthlyReportsPageData(callback = null, refresh = false) {
    loadReportHistory({
      cacheKey: "monthlyReportsPageData",
      serverFunction: "getMonthlyReportHistory",
      tableId: "#monthly-report-history",
      mobileContainerId: "#monthly-report-history-mobile",
      callback,
      refresh,
    });
  }

  function loadCustomYearlyReportsPageData(callback = null, refresh = false) {
    loadReportHistory({
      cacheKey: "yearlyReportsPageData",
      serverFunction: "getYearlyReportHistory",
      tableId: "#annual-report-history",
      mobileContainerId: "#annual-report-history-mobile",
      callback,
      refresh,
    });
  }

  return {
    loadCustomMonthlyReportsPageData,
    loadCustomYearlyReportsPageData,
  };
})();

export { ReportHistory };