import { AppUtils } from "../utils/utils.js";
import { ReportHistory } from "../reports/history.js";
import { ReportActions } from "../reports/actions.js";
import { DataTableModule } from "../components/data-table.js";
import { GcbAuthModule } from "../auth/auth.js";
import { ReportService } from "../reports/service.js";
import { TableModule } from "../tables/tables.js";

const reportsAnnualReportPage = (() => {
  let bound = false;

  const init = () => {
    if (bound) {
      return;
    }

    bound = true;

    bindActions();
    loadData();
  };

  const destroy = () => {
    if (!bound) {
      return;
    }

    bound = false;

    $(document).off(".reportsAnnual");

    DataTableModule.clearLoaderDelay(
      "#annual-report-history",
      "#annual-report-history-mobile",
    );

    TableModule.destroyMobileStackControls("#annual-report-history");

    DataTableModule.destroy("#annual-report-history");

    $("#annual-report-history-mobile").empty();
  };

  const bindActions = () => {
    $(document)
      .off(".reportsAnnual")

      /*
       * Report history actions
       */
      .on("click.reportsAnnual", ".btn-view-report", (e) => {
        const url = $(e.currentTarget).data("url");

        const reportUrl = ReportService.getSafeReportUrl(url);

        if (!reportUrl) {
          AppUtils.showError("Report link is invalid or unavailable.");
          return;
        }

        window.open(reportUrl, "_blank", "noopener,noreferrer");
      })

      .on("click.reportsAnnual", ".btn-email-report", function () {
        const $btn = $(this);

        AppUtils.confirmAction(
          "emailReport",
          "Send Email Report?",
          "Are you sure you want to send this report via email?",
          () => ReportActions.handleEmailReport($btn),
        );
      })

      .on("click.reportsAnnual", ".btn-discord-report", function () {
        const $btn = $(this);

        AppUtils.confirmAction(
          "discordReport",
          "Send Discord Notification?",
          "Are you sure you want to send this report to Discord?",
          () => ReportActions.handleDiscordReport($btn),
        );
      })

      /*
       * Generate report
       */
      .on("click.reportsAnnual", "#btn-generate-yearly-report", function (e) {
        e.preventDefault();

        const $btn = $(this);

        AppUtils.confirmAction(
          "generateYearlyReport",
          "Generate Annual Report?",
          "This will generate a PDF report for the selected year. Proceed?",
          () => ReportActions.handleBtnGenerateYearlyReport($btn),
        );
      })

      /*
       * Latest report actions
       */
      .on("click.reportsAnnual", "#download-latest-pdf", function () {
        const $btn = $(this);

        const loading = AppUtils.setButtonLoading($btn[0], "Opening...");

        ReportActions.downloadLatestPDF(loading, "Yearly");
      })

      .on("click.reportsAnnual", "#email-latest-report", function () {
        const $btn = $(this);

        AppUtils.confirmAction(
          "emailLatestReport",
          "Email Latest Annual Report?",
          "This will send the latest annual report to your registered email.",
          () => {
            ReportActions.handleEmailLatestReport($btn, "Yearly");
          },
        );
      })

      .on("click.reportsAnnual", "#send-discord-notification", function () {
        const $btn = $(this);

        AppUtils.confirmAction(
          "sendDiscordNotification",
          "Send Latest Annual Report to Discord?",
          "This will send the latest annual report to the configured Discord channel.",
          () => {
            ReportActions.handleSendDiscordNotification($btn, "Yearly");
          },
        );
      })

      /*
       * Update displayed period.
       */
      .on("change.reportsAnnual", "#yearly-report-year", updatePeriodLabel);
  };

  const loadData = () => {
    populateYearSelector();
    updatePeriodLabel();

    loadReportsOverview();

    ReportHistory.loadCustomYearlyReportsPageData(handleHistoryLoaded, false);
  };

  const refresh = () => {
    ReportHistory.loadCustomYearlyReportsPageData(handleHistoryLoaded, true);
  };

  const populateYearSelector = () => {
    const currentYear = new Date().getFullYear();

    const $year = $("#yearly-report-year");

    if (!$year.length) {
      return;
    }

    $year.empty();

    for (let year = 2024; year <= currentYear; year++) {
      $year.append(`<option value="${year}">${year}</option>`);
    }

    $year.val(currentYear);

    // Select2Module.init(".generator-filters");
  };

  const loadReportsOverview = async () => {
    try {
      const [sessionId, signature] = await GcbAuthModule.getAuthArgs();

      AppUtils.cachedGScriptCall(
        "reportsOverview",
        "getReportsOverview",
        [sessionId, signature],
        (data) => {
          updateAutomationStatus(data);
        },
        false,
        false,
      );
    } catch (error) {
      console.error("[ReportsAnnual] Failed to load reports overview:", error);

      AppUtils.showError(error?.message || "Unable to load reports overview.");
    }
  };

  const updateAutomationStatus = (data) => {
    const automation = data?.counts?.automation;

    $("#annual-automation-status").text(automation ? "Active" : "Not Active");
  };

  const updatePeriodLabel = () => {
    const year = $("#yearly-report-year").val();

    if (!year) {
      $("#yearly-report-period-label").text("-");
      return;
    }

    $("#yearly-report-period-label").text(`Year ${year}`);
  };

  const handleHistoryLoaded = (logs = []) => {
    const reports = Array.isArray(logs) ? logs : [];

    updateSummary(reports);
    updateLatestReport(reports);
  };

  const updateSummary = (reports) => {
    const count = reports.length;

    $("#annual-reports-count").text(count);

    if (!count) {
      $("#annual-last-report").text("-");
      return;
    }

    const latest = reports[0];

    $("#annual-last-report").text(latest?.name || latest?.date || "-");
  };

  const updateLatestReport = (reports) => {
    if (!Array.isArray(reports) || !reports.length) {
      $("#annual-latest-report-name").text("No report available");

      $("#annual-latest-report-date").text("-");

      return;
    }

    const latest = reports[0];

    $("#annual-latest-report-name").text(latest?.name || "Annual Report");

    $("#annual-latest-report-date").text(latest?.date || "-");
  };

  return {
    init,
    destroy,
    refresh
  };
})();

export { reportsAnnualReportPage };