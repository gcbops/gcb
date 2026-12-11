import { AppUtils } from "../utils/utils.js";
import { ReportHistory } from "./history";
import { TableModule } from "../tables/tables";
import { reportsMonthlyReportPage } from "../pages/reports-monthly-report-page";
import { reportsAnnualReportPage } from "../pages/reports-annual-report-page";
import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";

const ReportGenerator = (() => {

  const REPORT_MAX_ATTEMPTS = 30;
  const REPORT_CHECK_INTERVAL = 5000;
  const REPORT_PROGRESS_POLL_INTERVAL = 1500;

  const CONFIG = {
    yearly: {
      fields: ["#yearly-report-year"],
      reportName: ({ year }) => `${year} Performance`,
      updateArgs: ({ year }) => [null, year],
      historyTableId: "yearly-report-history",
      successMessage: "Annual report generated successfully!",
      reloadHistory: (callback) =>
        ReportHistory.loadCustomYearlyReportsPageData(callback, true),
    },

    monthly: {
      fields: ["#monthly-report-month", "#monthly-report-year"],
      reportName: ({ month, year }) => `${month} ${year}`,
      updateArgs: ({ month, year }) => [month, year],
      historyTableId: "monthly-report-history",
      successMessage: "Monthly report generated successfully!",
      reloadHistory: (callback) =>
        ReportHistory.loadCustomMonthlyReportsPageData(callback, true),
    },
  };

  function setGenerateState(type, disabled, loading) {
    CONFIG[type].fields.forEach((selector) => {
      $(selector).prop("disabled", disabled);
    });

    if (loading) {
      loading.restore();
    }
  }

  function handleGenerateError(type, err, message = "Something went wrong!", loading) {
    setGenerateState(type, false, loading);

    if (err) {
      console.error(err);
      AppUtils.showError(err);
    }

    AppUtils.showError(message);
  }

  async function prepareReportGeneration(type, btn, params, loading) {
    const cfg = CONFIG[type];
    const reportName = cfg.reportName(params);

    try {
      const [sessionId, signature] = await getAuthArgs();

      const existing = await checkExistingReportWithCache(
        type,
        reportName,
        sessionId,
        signature,
      );

      if (!existing?.exists) {
        loading.setText("Generating Report");
        requestReportGeneration(cfg, type, btn, params, loading);
        return;
      }

      const choice = await confirmExistingReport(existing.report);

      if (choice?.cancelled || choice?.downloaded) {
        setGenerateState(type, false, loading);
        return;
      }

      if (choice?.regenerate) {
        loading.setText("Generating Report");
        requestReportGeneration(cfg, type, btn, params, loading);
      }
    } catch (error) {
      setGenerateState(type, false, loading);

      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Unable to generate report.");
    }
  }

  async function requestReportGeneration(cfg, type, btn, params, loading) {
    try {
      const [sessionId, signature] = await getAuthArgs();
      AppUtils.gScriptRun({
        gscriptFunc: "updateCustomReportPDF",
        args: [sessionId, signature, type, ...cfg.updateArgs(params)],

        onError: (err) =>
          handleGenerateError(
            type,
            err,
            err?.message || "Unable to request report.",
            loading,
          ),

        onSuccess: () => checkReportReady(cfg, type, btn, "", loading),
      });
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      handleGenerateError(
        type,
        error,
        error?.message || "Unable to request report.",
        loading,
      );
    }
  }

  function checkReportReady(cfg, type, btn, attempts = 0, loading) {
    if (attempts >= REPORT_MAX_ATTEMPTS) {
      setGenerateState(type, false, loading);

      AppUtils.showError("Timed out waiting for report.");
      return;
    }

    AppUtils.gScriptRun({
      gscriptFunc: "isReportReady",
      args: [type],

      onError: (err) =>
        handleGenerateError(
          type,
          err,
          err?.message || "Report not ready.",
          loading,
        ),

      onSuccess: (ready) => {
        if (!ready) {
          setTimeout(() => {
            checkReportReady(cfg, type, btn, attempts + 1, loading);
          }, REPORT_CHECK_INTERVAL);

          return;
        }

        saveReport(type, btn, cfg, loading);
      },
    });
  }

  async function saveReport(type, btn, cfg, loading) {
    try {
      const [sessionId, signature] = await getAuthArgs();
      AppUtils.gScriptRun({
        gscriptFunc: "saveCustomReportPDF",
        args: [sessionId, signature, type],

        onError: (err) => {
          handleGenerateError(
            type,
            err,
            err?.message || "Unable to save the report.",
            loading,
          );
        },

        onSuccess: () => {
          loading.setSuccess("Generated successfully");

          setGenerateState(type, false);

          if (type === "monthly") {
            reportsMonthlyReportPage.refresh();
          }

          if (type === "yearly") {
            reportsAnnualReportPage.refresh();
          }

          cfg.reloadHistory(() => {
            TableModule.highlightLatestRow(cfg.historyTableId, 0);
          });

          AppUtils.showDashboardToast(cfg.successMessage, "success");
        },
      });
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      handleGenerateError(
        type,
        error,
        error?.message || "Unable to save the report.",
        loading,
      );
    }
  }

  function generateMonthlyReport(month, year, btn, loading) {
    prepareReportGeneration("monthly", btn, { month, year }, loading);
  }

  function generateYearlyReport(year, btn, loading) {
    prepareReportGeneration("yearly", btn, { year }, loading);
  }

  function callGScriptAsync(gscriptFunc, args) {
    return new Promise((resolve, reject) => {
      AppUtils.gScriptRun({
        gscriptFunc,
        args,
        staleCheck: false,
        onSuccess: resolve,
        onError: reject,
      });
    });
  }

  function getSafeReportUrl(value) {
    try {
      const url = new URL(String(value || "").trim());

      if (
        url.protocol !== "https:" ||
        !["drive.google.com", "docs.google.com"].includes(
          url.hostname.toLowerCase(),
        ) ||
        url.username ||
        url.password
      ) {
        return "";
      }

      return url.href;
    } catch {
      return "";
    }
  }

  function confirmExistingReport(report) {
    return new Promise((resolve) => {
      const ns = ".queuedReportExists";
      let settled = false;

      const finish = async (result) => {
        if (settled) {
          return;
        }

        settled = true;

        await AppUtils.closeModal("#app-modal");

        resolve(result);
      };

      AppUtils.openModal("#app-modal", {
        placement: "center",

        closable: false,

        header: "<div></div>",

        body: `
          <h5 class="modal-title">
            <strong>Report Already Exists</strong>
          </h5>
          <p>
            A report for
            <strong>${AppUtils.escapeHtml(report?.name || "this period")}</strong>
            already exists.
          </p>
        `,

        footer: `
          <button type="button" class="btn btn-secondary btn-cancel">
            Cancel
          </button>
          <button type="button" class="btn btn-info btn-download">
            Download
          </button>
          <button type="button" class="btn btn-danger btn-generate">
            Generate New
          </button>
        `,

        onOpen($modal) {
          $modal
            .off(ns)
            .on(`click${ns}`, ".btn-cancel", () => {
              finish({ cancelled: true });
            })
            .on(`click${ns}`, ".btn-download", () => {
              const reportUrl = getSafeReportUrl(report?.link);

              if (!reportUrl) {
                AppUtils.showError("The existing report link is invalid.");
                return;
              }

              try {
                const url = new URL(reportUrl);

                const fileId =
                  url.pathname.match(
                    /\/(?:file|document|spreadsheets|presentation)\/d\/([^/]+)/,
                  )?.[1] || url.searchParams.get("id");

                if (!fileId) {
                  AppUtils.showError(
                    "Unable to determine the report file ID for downloading.",
                  );
                  return;
                }

                const downloadUrl = new URL("https://drive.google.com/uc");
                downloadUrl.searchParams.set("export", "download");
                downloadUrl.searchParams.set("id", fileId);

                window.open(downloadUrl.href, "_blank", "noopener,noreferrer");

                finish({
                  downloaded: true,
                  reportName: report.name,
                });
              } catch (error) {
                console.error(error);
                AppUtils.showError("Unable to download the existing report.");
              }
            })
            .on(`click${ns}`, ".btn-generate", () => {
              finish({ regenerate: true });
            });
        },

        onClose($modal) {
          $modal.off(ns);

          if (!settled) {
            settled = true;
            resolve({ cancelled: true });
          }
        },
      });
    });
  }

  function getCachedExistingReport(type, reportName) {
    const cacheKey =
      type === "monthly" ? "monthlyReportsPageData" : "yearlyReportsPageData";

    const cachedData = AppUtils.cacheGet(cacheKey);

    if (!Array.isArray(cachedData?.reportLogs)) {
      return null;
    }

    const normalizedName = String(reportName).trim().toLowerCase();

    const report = cachedData.reportLogs.find(
      (item) =>
        String(item?.name || "")
          .trim()
          .toLowerCase() === normalizedName,
    );

    // Only use a cached record if it has a usable report link.
    if (!report || !getSafeReportUrl(report.link)) {
      return null;
    }

    return report;
  }

  async function checkExistingReportWithCache(
    type,
    reportName,
    sessionId,
    signature,
  ) {
    try {
      const cachedReport = getCachedExistingReport(type, reportName);

      if (cachedReport) {
        return {
          exists: true,
          report: cachedReport,
          source: "cache",
        };
      }
    } catch (error) {
      console.warn(
        "[Reports] Existing report cache lookup failed. Using server:",
        error,
      );
    }

    // Cache miss: use the existing authoritative server check.
    return callGScriptAsync("checkExistingReport", [
      sessionId,
      signature,
      type,
      reportName,
    ]);
  }
  
  async function generateReportRequest(payload, { requestId, updateProgress }) {
    const type = String(payload?.type || "").toLowerCase();
    const year = Number(payload?.year);
    const month = String(payload?.month || "").trim();

    if (!CONFIG[type]) {
      throw new Error("Unsupported report type.");
    }

    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw new Error("A valid report year is required.");
    }

    if (type === "monthly" && !month) {
      throw new Error("A report month is required.");
    }

    if (!requestId) {
      throw new Error("Missing request ID for report generation.");
    }

    const params = type === "monthly" ? { month, year } : { year };
    const cfg = CONFIG[type];
    const reportName = cfg.reportName(params);

    updateProgress("Checking for an existing report");

    const [sessionId, signature] = await getAuthArgs();

    const existing = await checkExistingReportWithCache(
      type,
      reportName,
      sessionId,
      signature,
    );

    if (existing?.exists) {
      const choice = await confirmExistingReport(existing.report);

      if (choice.cancelled) {
        return { cancelled: true };
      }

      if (choice.downloaded) {
        return {
          downloaded: true,
          reportName: choice.reportName,
        };
      }
    }

    updateProgress("Starting report generation");

    const reportArgs = {
      sessionId,
      signature,
      type,
      month: type === "monthly" ? month : "",
      year,
      requestId,
      updateProgress,
    };

    let savedReport;

    try {
      savedReport = await generateReportWithProgress(reportArgs);
    } catch (error) {
      if (!isReportExecutionTimeout(error)) {
        console.error("[Reports] Generation failed:", {
          type,
          month,
          year,
          requestId,
          error: error?.message || error,
        });

        throw error;
      }

      console.warn("[Reports] Generation timed out. Attempting recovery.", {
        type,
        month,
        year,
        requestId,
        error,
      });

      savedReport = await recoverTimedOutReport(reportArgs);
    }

    // // TEMPORARY: Normalize JSON-string responses from Apps Script.
    // if (typeof savedReport === "string") {
    //   try {
    //     savedReport = JSON.parse(savedReport);
    //   } catch (error) {
    //     console.warning("[Reports] Invalid JSON server response:", savedReport);
    //     console.error(
    //       "[Reports] The server returned an invalid report response.",
    //       error,
    //     );
    //   }
    // }

    if (!savedReport?.success || !savedReport?.reportUrl) {
      throw new Error(
        `${type} report was not saved successfully. ` +
          `Server status: ${savedReport?.status || "UNKNOWN"}.`,
      );
    }

    if (!savedReport?.success || !savedReport.reportUrl) {
      throw new Error("The report was not saved successfully.");
    }

    const reportUrl = getSafeReportUrl(savedReport.reportUrl);

    if (!reportUrl) {
      throw new Error("The generated report returned an invalid URL.");
    }

    if (type === "monthly") {
      reportsMonthlyReportPage.refresh();
    } else {
      reportsAnnualReportPage.refresh();
    }

    cfg.reloadHistory(() => {
      TableModule.highlightLatestRow(cfg.historyTableId, 0);
    });

    AppUtils.showDashboardToast(cfg.successMessage, "success");

    return {
      type,
      reportName,
      year,
      ...(type === "monthly" ? { month } : {}),
      reportUrl,
      ...(savedReport.reportId ? { reportId: savedReport.reportId } : {}),
      ...(savedReport.reusedExisting ? { reusedExisting: true } : {}),
    };
  }

  function isReportExecutionTimeout(error) {
    const message = [
      error?.message,
      error?.details,
      error?.error,
      error?.cause?.message,
      error?.cause,
      error,
    ]
      .filter(Boolean)
      .map((value) => (typeof value === "string" ? value : String(value)))
      .join(" ")
      .toLowerCase();

    return (
      message.includes("maximum execution time") ||
      message.includes("maximum execution") ||
      message.includes("maximum na oras ng execution") ||
      message.includes("lumagpas sa maximum") ||
      message.includes("execution time exceeded") ||
      message.includes("exceeded maximum execution time") ||
      message.includes("execution expired")
    );
  }

  function waitForReportProgress(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function generateReportWithProgress({
    sessionId,
    signature,
    type,
    month,
    year,
    requestId,
    updateProgress,
  }) {
    let lastStage = "";

    const generationPromise = callGScriptAsync("generateCustomReportPDF", [
      sessionId,
      signature,
      type,
      month,
      year,
      requestId,
    ]).then(
      (value) => ({ success: true, value }),
      (error) => ({ success: false, error }),
    );

    while (true) {
      // Check generation before waiting for progress.
      const generationResult = await Promise.race([
        generationPromise,
        waitForReportProgress(0).then(() => null),
      ]);

      if (generationResult) {
        if (!generationResult.success) {
          throw generationResult.error;
        }
        return generationResult.value;
      }

      // Poll progress, but never let a slow poll block generation failure.
      const pollResult = await Promise.race([
        callGScriptAsync("getCustomReportProgress", [
          sessionId,
          signature,
          type,
          requestId,
        ]).then(
          (progress) => ({ type: "progress", progress }),
          (error) => ({ type: "poll-error", error }),
        ),
        generationPromise.then((result) => ({
          type: "generation",
          result,
        })),
      ]);

      if (pollResult.type === "generation") {
        if (!pollResult.result.success) {
          throw pollResult.result.error;
        }

        return pollResult.result.value;
      }

      if (pollResult.type === "progress") {
        const stage = String(pollResult.progress?.progressStage || "").trim();

        if (stage && stage !== lastStage) {
          updateProgress(stage);
          lastStage = stage;
        }
      } else {
        console.warn("[Reports] Progress check failed:", pollResult.error);
      }

      const nextResult = await Promise.race([
        generationPromise,
        waitForReportProgress(REPORT_PROGRESS_POLL_INTERVAL).then(() => null),
      ]);

      if (nextResult) {
        if (!nextResult.success) {
          throw nextResult.error;
        }

        return nextResult.value;
      }
    }
  }

  async function recoverTimedOutReport({
    sessionId,
    signature,
    type,
    month,
    year,
    requestId,
    updateProgress,
  }) {
    updateProgress("Checking whether your report was already saved…");

    const reconciliation = await callGScriptAsync(
      "reconcileTimedOutCustomReportPDF",
      [sessionId, signature, type, requestId],
    );

    // The PDF was saved before the original execution ended.
    if (reconciliation?.success && reconciliation?.reportUrl) {
      const reportUrl = getSafeReportUrl(reconciliation.reportUrl);

      if (!reportUrl) {
        throw new Error("The recovered report URL is invalid.");
      }

      updateProgress("Your saved report was recovered successfully.");

      return {
        ...reconciliation,
        reportUrl,
        reusedExisting: true,
      };
    }

    if (reconciliation?.status !== "RETRYABLE") {
      throw new Error(
        reconciliation?.message || "The report could not be safely reconciled.",
      );
    }

    updateProgress("Previous execution ended. Retrying report generation…");

    // Retry using the SAME request ID and existing operation row.
    const retriedReport = await generateReportWithProgress({
      sessionId,
      signature,
      type,
      month,
      year,
      requestId,
      updateProgress,
    });

    if (!retriedReport?.success || !retriedReport.reportUrl) {
      throw new Error("The report retry did not complete successfully.");
    }

    updateProgress("Report generated successfully.");

    return retriedReport;
  }

  return {
    generateMonthlyReport,
    generateYearlyReport,
    setGenerateState,
    generateReportRequest,
  };
})();

export { ReportGenerator };