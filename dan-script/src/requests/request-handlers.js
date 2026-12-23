import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { HourSummary } from "../hours/hour-summary.js";
import { RequestManager } from "./request-manager.js";
import { AppUtils } from "../utils/utils.js";
import { ReportGenerator } from "../reports/generator.js";
import { ActivityToday } from "../tables/activity-today.js";
import { settingsConfigurationPage } from "../pages/config-page.js";
import { ProjectDirectory } from "../projects/project-directory.js";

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

function syncClientProjectsInBackground(cacheKey) {
  (async () => {
    try {
      const [sessionId, signature] = await getAuthArgs();

      await callGScriptAsync("syncClientProjects", [sessionId, signature]);

      AppUtils.cacheClear(cacheKey);
    } catch (error) {
      if (!handleInvalidSessionError(error)) {
        console.warn(
          "[RequestHandlers] Failed to sync client projects:",
          error,
        );
      }
    }
  })();
}

function confirmNewProjects(newProjects) {
  if (!newProjects.length) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    const modalSelector = "#app-modal";
    const ns = ".newProjectConfirm";

    let settled = false;

    const finish = (result) => {
      if (settled) {
        return;
      }

      settled = true;

      // Resolve immediately instead of waiting for the modal transition.
      resolve(result);

      AppUtils.closeModal(modalSelector);
    };

    AppUtils.openModal(modalSelector, {
      size: "md",
      placement: "center",

      header: "<strong>New Project Detected</strong>",

      body: `
        <p>These projects are not currently listed:</p>

        <ul class="list-group mb-3 text-start">
          ${newProjects
            .map(
              (project) => `
                <li class="list-group-item">
                  ${AppUtils.escapeHtml(project)}
                </li>
              `,
            )
            .join("")}
        </ul>

        <p class="mb-0">
          Continue saving the hours and syncing the project list?
        </p>
      `,

      footer: `
        <button
          type="button"
          class="btn btn-secondary btn-cancel-project"
        >
          No / Cancel
        </button>

        <button
          type="button"
          class="btn btn-primary btn-confirm-project"
        >
          Yes, Continue
        </button>
      `,

      onOpen($modal) {
        $modal
          .off(ns)
          .on(`click${ns}`, ".btn-cancel-project", () => {
            finish(false);
          })
          .on(`click${ns}`, ".btn-confirm-project", () => {
            finish(true);
          });
      },

      onClose($modal) {
        $modal.off(ns);

        // X button, backdrop, or other dismissal.
        finish(false);
      },
    });
  });
}

function invalidateClientHoursCaches(clientName, clearTaskOptions = true) {
  AppUtils.cacheClear(`todayManualHours_${clientName}`);
  AppUtils.cacheClear(`getClientHourLogData_${clientName}`);
  AppUtils.cacheClear(`getClientHours_${clientName}`);

  if (clearTaskOptions) {
    AppUtils.cacheClear(`gcb_getTaskOptions_${clientName}`);
  }
}

function refreshConfirmedHours() {
  try {
    HourSummary.loadTodayChargedHours();
  } catch (error) {
    console.warn(
      "[RequestHandlers] Unable to refresh today's charged hours:",
      error,
    );
  }
}

function notifyHoursRecorded(formData) {
  document.dispatchEvent(
    new CustomEvent("gcb:hours-recorded", {
      detail: formData,
    }),
  );
}

// edit-today-hours — Hours
RequestManager.registerHandler(
  "edit-today-hours",
  async (formData, { requestId, updateProgress }) => {
    if (!requestId) {
      throw new Error(
        "Missing request ID. Cannot safely retry today's changes.",
      );
    }

    const [sessionId, signature] = await getAuthArgs();

    updateProgress("Saving today's changes");

    try {
      const response = await callGScriptAsync("saveEditedTodayClientHours", [
        sessionId,
        signature,
        {
          ...formData,
          requestId,
        },
      ]);

      if (!response?.success) {
        throw new Error(response?.message || "Unable to update today's hours.");
      }

      const clientName = formData.client;

      invalidateClientHoursCaches(clientName);
      refreshConfirmedHours();

      notifyHoursRecorded({
        ...formData,
        action: "edit",
      });

      ActivityToday.refreshAfterSave();

      AppUtils.showDashboardToast(
        response.message || "Today's hours updated successfully!",
        "success",
      );

      return {
        client: clientName,
        requestId,
        updatedRecords: Array.isArray(formData.records)
          ? formData.records.length
          : 0,
        duplicatePrevented: response.duplicatePrevented === true,
      };
    } catch (error) {
      const message = String(
        error?.message || "Unable to update today's hours.",
      );

      if (
        /HOURS_CONFLICT:|has changed since it was loaded|no longer a record|no longer exists|no longer valid/i.test(
          message,
        )
      ) {
        AppUtils.showDashboardToast(
          message.replace(/^.*?HOURS_CONFLICT:\s*/i, ""),
          "error",
        );
      }

      throw error;
    }
  },
);

// record-hours — Hours
RequestManager.registerHandler(
  "record-hours",
  async (formData, { requestId, updateProgress }) => {
    const clientName = String(formData.client || "").trim();

    // Support older persisted requests that used a single-entry payload.
    const records = Array.isArray(formData.records)
      ? formData.records
      : [
          {
            type: formData.type,
            task: formData.task,
            hour: formData.hour,
          },
        ];

    if (!requestId) {
      throw new Error("Missing request ID. Cannot safely submit hours.");
    }

    const batchPayload = {
      client: clientName,
      requestId,
      records,
    };

    const cacheKey = `gcb_getTaskOptions_${clientName}`;
    const cachedTasks = AppUtils.cacheGet(cacheKey) || [];

    const normalizeProjectName = (value) =>
      String(value || "")
        .split(" - ")[0]
        .trim()
        .toLowerCase();

    const [sessionId, signature] = await getAuthArgs();

    const existingTasks = new Set(
      (Array.isArray(cachedTasks) ? cachedTasks : [])
        .map(normalizeProjectName)
        .filter(Boolean),
    );

    const requestedTasks = [
      ...new Set(
        records
          .map((record) => String(record.task || "").trim())
          .filter(Boolean),
      ),
    ];

    // Verify with the server only when the cache misses a requested task.
    const missingFromCache = requestedTasks.filter(
      (task) => !existingTasks.has(normalizeProjectName(task)),
    );

    if (missingFromCache.length > 0) {
      try {
        updateProgress("Verifying existing projects");

        const projects = await callGScriptAsync("getTaskOptions", [
          sessionId,
          signature,
          clientName,
        ]);

        const serverTasks = Array.isArray(projects)
          ? projects
              .map((project) =>
                normalizeProjectName(
                  typeof project === "string" ? project : project?.[0],
                ),
              )
              .filter(Boolean)
          : [];

        serverTasks.forEach((task) => existingTasks.add(task));

        const mergedTasks = [
          ...new Set([
            ...(Array.isArray(cachedTasks) ? cachedTasks : []),
            ...serverTasks,
          ]),
        ];

        AppUtils.cacheSet(cacheKey, mergedTasks);
      } catch (error) {
        throw new Error(
          "Unable to verify existing projects. No hours were saved. Please try again.",
          { cause: error },
        );
      }
    }

    const newProjects = requestedTasks.filter(
      (task) => !existingTasks.has(normalizeProjectName(task)),
    );

    const needsProjectSync = newProjects.length > 0;

    if (needsProjectSync) {
      updateProgress("Waiting for project confirmation");

      const confirmed = await confirmNewProjects(newProjects);

      if (!confirmed) {
        return {
          client: clientName,
          requestId,
          cancelled: true,
          entries: 0,
          hours: 0,
          results: [],
        };
      }
    }

    updateProgress("Checking client type");

    const isExternal = await callGScriptAsync("isExternalClient", [
      sessionId,
      signature,
      clientName,
    ]);

    updateProgress(
      `Saving ${records.length} hour entr${records.length === 1 ? "y" : "ies"}`,
    );

    const gscriptFunc = isExternal
      ? "recordExternalClientHoursBatchFromForm"
      : "recordManualClientHoursBatchFromForm";

    const response = await callGScriptAsync(gscriptFunc, [
      sessionId,
      signature,
      batchPayload,
    ]);

    if (!response?.success) {
      throw new Error(response?.message || "Unable to record the hours.");
    }

    invalidateClientHoursCaches(clientName, false);
    refreshConfirmedHours();

    if (needsProjectSync) {
      updateProgress("Hours saved; updating projects in background");
      syncClientProjectsInBackground(cacheKey);
    }

    notifyHoursRecorded({
      client: clientName,
      records,
      action: "record",
    });

    const totalHours = records.reduce(
      (sum, record) => sum + Number(record.hour || 0),
      0,
    );

    ActivityToday.refreshAfterSave();

    AppUtils.showDashboardToast(
      `${records.length} hour entr${records.length === 1 ? "y" : "ies"} successfully recorded!`,
      "success",
    );

    if(needsProjectSync) {
      if ($("#project-directory-feedback").length) {
        AppUtils.showFeedback("New Project successfully added.", {
          target: "#project-directory-feedback",
          type: "success",
        });

        ProjectDirectory.loadProjectDirectory();
      }
    }

    return {
      client: clientName,
      requestId,
      entries: records.length,
      hours: totalHours,
      results: response.results || [],
    };
  },
);

// generate-report — Reports
RequestManager.registerHandler(
  "generate-report",
  async (payload, { requestId, updateProgress }) => {
    const startedAt = Date.now();

    const log = (stage, data = null) => {
      console.log(
        `[Generate Report] ${stage} | ${Date.now() - startedAt}ms`,
        data ?? "",
      );
    };

    if (!requestId) {
      throw new Error("Missing request ID for report generation.");
    }

    log("Handler started", {
      requestId,
      payload,
    });

    try {
      log("Updating initial progress");

      updateProgress("Preparing report request");

      log("Initial progress updated");

      log("Checking ReportGenerator availability", {
        available: typeof ReportGenerator !== "undefined",
        method:
          typeof ReportGenerator?.generateReportRequest,
      });

      log("Calling ReportGenerator.generateReportRequest");

      const result = await ReportGenerator.generateReportRequest(payload, {
        requestId,

        updateProgress: (stage) => {
          log("Progress update", { stage });

          updateProgress(stage);
        },
      });

      log("ReportGenerator returned successfully", result);

      return result;
    } catch (error) {
      console.error("[Generate Report] Failed", {
        requestId,
        elapsedMs: Date.now() - startedAt,
        message: error?.message || String(error),
        stack: error?.stack || "",
      });

      throw error;
    } finally {
      log("Handler finished");
    }
  },
);

// generate-organization-report — Admin Reports
RequestManager.registerHandler(
  "generate-organization-report",
  async (payload, { requestId, updateProgress }) => {
    if (!requestId) {
      throw new Error("Missing request ID for organization report generation.");
    }

    const { type, month, year } = payload || {};

    if (!["monthly", "yearly"].includes(type)) {
      throw new Error("Invalid organization report type.");
    }

    if (!Number.isInteger(Number(year)) || Number(year) < 2024) {
      throw new Error("A valid organization report year is required.");
    }

    if (
      type === "monthly" &&
      (!Number.isInteger(Number(month)) ||
        Number(month) < 1 ||
        Number(month) > 12)
    ) {
      throw new Error("A valid organization report month is required.");
    }

    updateProgress("Authorizing organization report generation");

    const [sessionId, signature] = await getAuthArgs();

    const getProgress = () =>
      callGScriptAsync("getOrganizationReportProgress", [
        sessionId,
        signature,
        requestId,
      ]);

    const reconcile = () =>
      callGScriptAsync("reconcileOrganizationReportOperation", [
        sessionId,
        signature,
        requestId,
      ]);

    const getStatus = (result) =>
      String(result?.status || result?.operationStatus || "").toUpperCase();

    // -------------------------------------------------------
    // 1. GENERATE ORGANIZATION REPORT
    // -------------------------------------------------------

    updateProgress(
      type === "monthly"
        ? `Generating organization monthly report for ${month}/${year}`
        : `Generating organization yearly report for ${year}`,
    );

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    let generationSettled = false;

    // Start generation without blocking progress polling.
    const generationPromise = callGScriptAsync(
      "generateOrganizationReportPDF",
      [
        sessionId,
        signature,
        type,
        type === "monthly" ? Number(month) : null,
        Number(year),
        requestId,
      ],
    ).then(
      (result) => {
        generationSettled = true;
        return { result };
      },
      (error) => {
        generationSettled = true;
        return { error };
      },
    );

    // Poll backend progress while generation is running.
    while (!generationSettled) {
      await sleep(3000);

      if (generationSettled) {
        break;
      }

      try {
        const progress = await getProgress();

        const stage = String(progress?.progress || "").trim();
        const status = getStatus(progress);

        if (stage) {
          updateProgress(stage);
        }

        if (status === "COMPLETED") {
          updateProgress("Organization report generated successfully");
          break;
        }

        if (status === "FAILED" || status === "RETRYABLE") {
          break;
        }
      } catch (error) {
        // A temporary polling failure should not interrupt generation.
        console.warn("[Organization Report] Progress polling failed:", error);
      }
    }

    const generationOutcome = await generationPromise;

    const generationResult = generationOutcome.result || null;
    const generationError = generationOutcome.error || null;

    if(generationError) {
      console.error(
        "[Organization Report] Generation outcome:",
        generationError || generationResult,
      );
    }

    // A confirmed completion response is sufficient.
    if (getStatus(generationResult) === "COMPLETED") {
      updateProgress("Organization report generated successfully");

      return {
        ...generationResult,
        success: true,
        requestId,
        reportType: type,
      };
    }

    // -------------------------------------------------------
    // 2. VERIFY BACKEND OPERATION STATUS
    // -------------------------------------------------------

    updateProgress("Verifying organization report generation");

    let progress;

    try {
      progress = await getProgress();

      // console.log("[Organization Report] Backend progress:", progress);
    } catch (error) {
      const cause = generationError || error;

      const message = generationError
        ? "The report generation response was lost and its backend status could not be verified. Retry this request using the same request ID."
        : error?.message || "Unable to verify organization report generation.";

      const wrappedError = new Error(message);
      wrappedError.cause = cause;
      throw wrappedError;
    }

    let status = getStatus(progress);

    // -------------------------------------------------------
    // 3. ATTEMPT BACKEND RECOVERY IF STILL PROCESSING
    // -------------------------------------------------------

    if (status === "PROCESSING") {
      updateProgress("Checking organization report recovery");

      try {
        await reconcile();
        progress = await getProgress();
        status = getStatus(progress);
      } catch (error) {
        throw new Error(
          "The organization report is still processing or its recovery could not be verified. Retry this request later using the same request ID.",
          { cause: error },
        );
      }
    }

    // -------------------------------------------------------
    // 4. HANDLE FINAL STATUS
    // -------------------------------------------------------

    if (status === "COMPLETED") {
      updateProgress("Organization report generated successfully");

      return {
        ...(generationResult || {}),
        ...progress,
        success: true,
        requestId,
        reportType: type,
      };
    }

    if (status === "RETRYABLE") {
      throw new Error(
        progress?.progress ||
          progress?.message ||
          "Organization report generation can be retried.",
      );
    }

    if (status === "FAILED") {
      throw new Error(
        progress?.progress ||
          progress?.message ||
          "Organization report generation failed.",
      );
    }

    if (status === "PROCESSING") {
      throw new Error(
        "The organization report is still processing. Please retry this request later. The same request ID will be reused.",
      );
    }

    throw new Error(
      generationError?.message ||
        progress?.message ||
        "Organization report generation could not be confirmed.",
      { cause: generationError || undefined },
    );
  },
);

// generate-organization-billing-csv — Admin Reports
RequestManager.registerHandler(
  "generate-organization-billing-csv",
  async (payload, { requestId, updateProgress }) => {
    if (!requestId) {
      throw new Error("Missing request ID for organization CSV generation.");
    }

    const { startDate, endDate } = payload || {};

    const validDate = (value) =>
      /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));

    if (!validDate(startDate) || !validDate(endDate)) {
      throw new Error("A valid organization CSV date range is required.");
    }

    if (startDate > endDate) {
      throw new Error("The start date cannot be later than the end date.");
    }

    updateProgress("Authorizing organization billing CSV export");

    const [sessionId, signature] = await getAuthArgs();

    const getProgress = () =>
      callGScriptAsync("getOrganizationBillingCSVProgress", [
        sessionId,
        signature,
        requestId,
      ]);

    const reconcile = () =>
      callGScriptAsync("reconcileOrganizationBillingCSVOperation", [
        sessionId,
        signature,
        requestId,
      ]);

    const getStatus = (result) =>
      String(result?.status || result?.operationStatus || "").toUpperCase();

    // -------------------------------------------------------
    // 1. CHECK FOR AN EXISTING DATE-RANGE EXPORT
    // -------------------------------------------------------

    updateProgress("Checking for an existing organization CSV export");

    const existing = await callGScriptAsync(
      "checkExistingOrganizationBillingCSVExport",
      [sessionId, signature, startDate, endDate],
    );

    if (existing?.exists) {
      const choice = await ReportGenerator.confirmExistingReport(
        existing.report,
      );

      if (choice?.cancelled) {
        return { cancelled: true };
      }

      if (choice?.downloaded) {
        return {
          success: true,
          downloaded: true,
          reportType: "csv",
          reportName: choice.reportName || existing.report.name,
          reportUrl: existing.report.link,
          fileId: existing.report.fileId,
          startDate,
          endDate,
        };
      }
    }

    // -------------------------------------------------------
    // 2. START GENERATION
    // -------------------------------------------------------

    updateProgress("Generating organization billing CSV");

    const sleep = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms));

    let generationSettled = false;

    const generationPromise = callGScriptAsync(
      "saveOrganizationBillingRecordsCSV",
      [
        sessionId,
        signature,
        startDate,
        endDate,
        requestId,
      ],
    ).then(
      (result) => {
        generationSettled = true;
        return { result };
      },
      (error) => {
        generationSettled = true;
        return { error };
      },
    );

    // -------------------------------------------------------
    // 3. POLL BACKEND PROGRESS
    // -------------------------------------------------------

    while (!generationSettled) {
      await sleep(3000);

      if (generationSettled) {
        break;
      }

      try {
        const progress = await getProgress();
        const stage = String(progress?.progress || "").trim();
        const status = getStatus(progress);

        if (stage) {
          updateProgress(stage);
        }

        if (status === "COMPLETED") {
          updateProgress("Organization billing CSV generated successfully");
          break;
        }

        if (status === "FAILED" || status === "RETRYABLE") {
          break;
        }
      } catch (error) {
        console.warn(
          "[Organization Billing CSV] Progress polling failed:",
          error,
        );
      }
    }

    const outcome = await generationPromise;

    const generationResult = outcome.result || null;
    const generationError = outcome.error || null;

    // -------------------------------------------------------
    // 4. HANDLE CONFIRMED COMPLETION
    // -------------------------------------------------------

    if (getStatus(generationResult) === "COMPLETED") {
      updateProgress("Organization billing CSV generated successfully");

      return {
        ...generationResult,
        success: true,
        requestId,
        reportType: "csv",
      };
    }

    // -------------------------------------------------------
    // 5. VERIFY BACKEND STATUS
    // -------------------------------------------------------

    updateProgress("Verifying organization billing CSV generation");

    let progress;

    try {
      progress = await getProgress();
    } catch (error) {
      const responseLostError = new Error(
        "The organization CSV generation response was lost and its backend status could not be verified. Retry using the same request ID.",
      );

      responseLostError.cause = generationError || error;

      throw responseLostError;
    }

    let status = getStatus(progress);

    // -------------------------------------------------------
    // 6. ATTEMPT RECOVERY
    // -------------------------------------------------------

    if (status === "PROCESSING") {
      updateProgress("Checking organization CSV recovery");

      try {
        await reconcile();

        progress = await getProgress();
        status = getStatus(progress);
      } catch (error) {
        throw new Error(
          "The organization CSV is still processing or its recovery could not be verified. Retry later using the same request ID.",
          { cause: error },
        );
      }
    }

    // -------------------------------------------------------
    // 7. HANDLE FINAL STATUS
    // -------------------------------------------------------

    if (status === "COMPLETED") {
      updateProgress("Organization billing CSV generated successfully");

      return {
        ...(generationResult || {}),
        ...progress,
        success: true,
        requestId,
        reportType: "csv",
        reportUrl: progress.reportUrl || generationResult?.reportUrl,
      };
    }

    if (status === "RETRYABLE") {
      throw new Error(
        progress?.progress ||
          "Organization billing CSV generation can be retried.",
      );
    }

    if (status === "FAILED") {
      throw new Error(
        progress?.progress ||
          "Organization billing CSV generation failed.",
      );
    }

    if (status === "PROCESSING") {
      throw new Error(
        "The organization CSV is still processing. Please retry later using the same request ID.",
      );
    }

    throw new Error(
      generationError?.message ||
        progress?.progress ||
        "Organization billing CSV generation could not be confirmed.",
      { cause: generationError || undefined },
    );
  },
);

// generate-billing-csv — Reports
RequestManager.registerHandler(
  "generate-billing-csv",
  async (payload, { requestId, updateProgress }) => {
    if (!requestId) {
      throw new Error("Missing request ID for CSV generation.");
    }

    const { startDate, endDate } = payload || {};

    if (
      typeof startDate !== "string" ||
      typeof endDate !== "string" ||
      !startDate ||
      !endDate ||
      startDate > endDate
    ) {
      throw new Error("A valid CSV date range is required.");
    }

    updateProgress("Authorizing billing CSV export");

    const [sessionId, signature] = await getAuthArgs();

    updateProgress("Checking for an existing CSV export");

    const existing = await callGScriptAsync("checkExistingBillingCSVExport", [
      sessionId,
      signature,
      startDate,
      endDate,
    ]);

    if (existing?.exists) {
      const choice = await ReportGenerator.confirmExistingReport(
        existing.report,
      );

      if (choice?.cancelled) {
        return { cancelled: true };
      }

      if (choice?.downloaded) {
        return {
          success: true,
          downloaded: true,
          reportType: "csv",
          reportName: choice.reportName,
          reportUrl: existing.report.link,
          fileId: existing.report.fileId,
          recordCount: existing.report.recordCount,
          startDate,
          endDate,
        };
      }

      // Generate New: continue with the same requestId.
    }

    updateProgress("Generating Billing Records CSV");

    const result = await callGScriptAsync("saveBillingRecordsCSV", [
      sessionId,
      signature,
      startDate,
      endDate,
      requestId,
    ]);

    if (!result?.success || !result?.url) {
      throw new Error("The Billing Records CSV could not be generated.");
    }

    updateProgress("Billing Records CSV generated successfully");

    return {
      ...result,
      reportUrl: result.url,
      reportType: "csv",
    };
  },
);

// send-report-email — Reports
RequestManager.registerHandler(
  "send-report-email",
  async (payload, { requestId, updateProgress }) => {
    if (!requestId) {
      throw new Error("Missing request ID for email delivery.");
    }

    const isLatestReport = payload?.isLatestReport === true;
    const reportId = String(payload?.reportId || "").trim();

    if (isLatestReport) {
      if (!payload?.report || typeof payload.report !== "object") {
        throw new Error("The latest report details are missing.");
      }
    } else if (!reportId) {
      throw new Error("The report ID is missing.");
    }

    const serverFunction = isLatestReport
      ? "emailLatestReport"
      : payload.isDataExport
        ? "sendBillingRecordsCSVEmail"
        : "sendRequestedEmailReport";

    updateProgress("Authorizing email delivery");

    const [sessionId, signature] = await getAuthArgs();

    updateProgress("Sending report by email");

    const args = isLatestReport
      ? [sessionId, signature, payload.report]
      : payload.isDataExport
        ? [sessionId, signature, reportId, requestId]
        : [sessionId, signature, reportId];

    const result = await callGScriptAsync(serverFunction, args);

    if (result?.success === false) {
      throw new Error(result.message || "Report email delivery failed.");
    }

    return {
      ...(result && typeof result === "object" ? result : {}),
      reportId: String(
        result?.reportId ||
          (isLatestReport
            ? payload.report?.id || payload.report?.reportId || ""
            : reportId),
      ),
      reportType: result?.reportType || payload.reportType || "",
      channel: "email",
      isLatestReport,
    };
  },
);

// send-report-discord — Reports
RequestManager.registerHandler(
  "send-report-discord",
  async (payload, { requestId, updateProgress }) => {
    if (!requestId) {
      throw new Error("Missing request ID for Discord delivery.");
    }

    const isLatestReport = payload?.isLatestReport === true;
    const reportId = String(payload?.reportId || "").trim();

    if (isLatestReport) {
      if (!payload?.report || typeof payload.report !== "object") {
        throw new Error("The latest report details are missing.");
      }
    } else if (!reportId) {
      throw new Error("The report ID is missing.");
    }

    const serverFunction = isLatestReport
      ? "sendLatestReportToDiscord"
      : payload.isDataExport
        ? "sendBillingRecordsCSVDiscord"
        : "sendRequestedDiscordReport";

    updateProgress("Authorizing Discord delivery");

    const [sessionId, signature] = await getAuthArgs();

    updateProgress("Sending report to Discord");

    const args = isLatestReport
      ? [sessionId, signature, payload.report]
      : payload.isDataExport
        ? [sessionId, signature, reportId, requestId]
        : [sessionId, signature, reportId];

    const result = await callGScriptAsync(serverFunction, args);

    if (result?.success === false) {
      throw new Error(result.message || "Report Discord delivery failed.");
    }

    return {
      ...(result && typeof result === "object" ? result : {}),
      reportId: String(
        result?.reportId ||
          (isLatestReport
            ? payload.report?.id || payload.report?.reportId || ""
            : reportId),
      ),
      reportType: result?.reportType || payload.reportType || "",
      channel: "discord",
      isLatestReport,
    };
  },
);

// create-client-sheet — Others
RequestManager.registerHandler(
  "create-client-sheet",
  async (payload, { requestId, updateProgress }) => {
    if (!requestId) {
      throw new Error("Missing request ID for client creation.");
    }

    const clientName = String(payload?.name || "").trim();

    if (!clientName) {
      throw new Error("A client name is required.");
    }

    updateProgress("Authorizing client creation");

    const [sessionId, signature] = await getAuthArgs();

    updateProgress("Creating client sheet");

    await callGScriptAsync("createClientSheet", [
      sessionId,
      signature,
      { name: clientName },
      requestId,
    ]);

    updateProgress("Client sheet created successfully");

    return { success: true, clientName };
  },
);

// create-external-sheet — Others
RequestManager.registerHandler(
  "create-external-sheet",
  async (payload, { requestId, updateProgress }) => {
    if (!requestId) {
      throw new Error("Missing request ID for external sheet creation.");
    }

    const clientName = String(payload?.clientName || "").trim();
    const projects = String(payload?.projects || "").trim();

    if (!clientName) {
      throw new Error("A client name is required.");
    }

    if (!projects) {
      throw new Error("At least one project is required.");
    }

    updateProgress("Authorizing external sheet creation");

    const [sessionId, signature] = await getAuthArgs();

    updateProgress("Creating external spreadsheet");

    const result = await callGScriptAsync("createExternalSheet", [
      sessionId,
      signature,
      {
        clientName,
        projects,
      },
      requestId,
    ]);

    updateProgress("External sheet created successfully");

    return result;
  },
);

// update-client-record-status
RequestManager.registerHandler(
  "update-client-record-status",
  async (payload, { requestId, updateProgress }) => {
    const clientName = String(payload?.clientName || "").trim();
    const operations = payload?.operations;

    if (!clientName) {
      throw new Error("A client name is required.");
    }

    if (!Array.isArray(operations) || !operations.length) {
      throw new Error("At least one status update is required.");
    }

    updateProgress("Authorizing client status updates");

    const [sessionId, signature] = await getAuthArgs();

    updateProgress(`Processing ${operations.length} status updates`);

    const response = await callGScriptAsync(
      "updateClientRecordStatuses",
      [
        sessionId,
        signature,
        {
          clientName,
          spreadsheetId: payload.spreadsheetId,
          sheetId: payload.sheetId,
          operations,
          requestId,
        },
      ],
    );

    const results = response?.results || [];
    const failed = results.filter((item) => !item.success);

    if (!response?.success || failed.length) {
      const error = new Error(
        `${failed.length} of ${operations.length} status update(s) failed. ` +
          "Review the operation results before retrying.",
      );

      error.results = results;
      throw error;
    }

    updateProgress("Client statuses updated successfully");

    document.dispatchEvent(
      new CustomEvent("gcb:client-record-status-updated", {
        detail: { clientName, results },
      }),
    );

    return {
      success: true,
      clientName,
      results,
    };
  },
);

// update-client-record-status - Admin / Workforce
RequestManager.registerHandler(
  "update-admin-client-record-status",
  async (payload, { requestId, updateProgress }) => {
    const managerId = String(payload?.managerId || "").trim();
    const operations = payload?.operations;

    // Support both the new multi-client payload and legacy single-client requests.
    const clientNames = [
      ...new Set(
        [
          ...(Array.isArray(payload?.clientNames) ? payload.clientNames : []),
          payload?.clientName,
          ...(Array.isArray(operations)
            ? operations.map((operation) => operation?.clientName)
            : []),
        ]
          .map((name) => String(name || "").trim())
          .filter(Boolean),
      ),
    ];

    if (!managerId) {
      throw new Error("A manager must be selected.");
    }

    if (!Array.isArray(operations) || !operations.length) {
      throw new Error("At least one status update is required.");
    }

    // Every operation must identify its target client, unless the
    // legacy top-level clientName can be used as a fallback.
    const unresolvedOperations = operations.filter(
      (operation) =>
        !String(operation?.clientName || payload?.clientName || "").trim(),
    );

    if (unresolvedOperations.length) {
      throw new Error(
        `${unresolvedOperations.length} operation(s) are missing a client name.`,
      );
    }

    updateProgress("Authorizing organization status updates");

    const [sessionId, signature] = await getAuthArgs();

    updateProgress(
      `Updating ${operations.length} record(s) across ${clientNames.length} client(s)`,
    );

    const response = await callGScriptAsync(
      "updateAdminClientRecordStatuses",
      [
        sessionId,
        signature,
        {
          managerId,
          clientNames,
          operations,
          requestId,

          // Retain legacy fields when they exist.
          ...(payload?.clientName
            ? { clientName: payload.clientName }
            : {}),
          ...(payload?.sheetId !== null
            ? { sheetId: payload.sheetId }
            : {}),
        },
      ],
    );

    const results = response?.results || [];
    const failed = results.filter((item) => !item.success);
    const succeeded = results.length - failed.length;

    // Refresh the page if at least one record was successfully updated.
    // This also handles partially successful batches.
    if (succeeded > 0) {
      const updatedClientNames = [
        ...new Set(
          results
            .filter((item) => item.success)
            .map((item) => String(item.clientName || "").trim())
            .filter(Boolean),
        ),
      ];

      document.dispatchEvent(
        new CustomEvent("gcb:admin-client-record-status-updated", {
          detail: {
            managerId,
            clientNames: updatedClientNames.length
              ? updatedClientNames
              : clientNames,
            // Retain singular clientName for existing listeners.
            clientName:
              updatedClientNames.length === 1
                ? updatedClientNames[0]
                : "",
            results,
          },
        }),
      );
    }

    if (!response?.success || failed.length) {
      const error = new Error(
        `${failed.length} of ${operations.length} status update(s) failed. ` +
          "Review the operation results before retrying.",
      );

      error.results = results;
      throw error;
    }

    updateProgress("Organization client statuses updated successfully");

    return {
      success: true,
      managerId,
      clientNames,
      succeeded,
      failed: 0,
      results,
    };
  },
);

// formula-clone — Settings
RequestManager.registerHandler(
  "formula-clone",
  async (payload, { requestId, updateProgress }) => {
    if (!requestId) {
      throw new Error("Missing request ID for formula clone.");
    }

    const {
      target,
      sheetName,
      cloneMode,
      manualInputStrategy = "PRESERVE",
    } = payload || {};

    if (!target || !sheetName || !cloneMode) {
      throw new Error("Formula clone configuration is incomplete.");
    }

    const operationId = String(requestId)
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 150);

    const [sessionId, signature] = await getAuthArgs();

    const BATCH_SIZE = 2;
    let batchCount = 0;

    updateProgress("Initializing formula clone deployment");

    // -------------------------------------------------------
    // 1. INITIALIZE
    // -------------------------------------------------------

    const initialization = await callGScriptAsync(
      "initializeFormulaCloneDeployment",
      [
        sessionId,
        signature,
        operationId,
        target,
        sheetName,
        cloneMode,
        manualInputStrategy,
      ],
    );

    if (!initialization || !initialization.success) {
      throw new Error(
        "Could not initialize the formula clone deployment.",
      );
    }

    if (initialization.status === "backup_failed") {
      throw new Error(
        "This deployment has a previous backup failure. " +
        "Review its deployment record before proceeding.",
      );
    }

    // -------------------------------------------------------
    // 2. PROCESS BACKUP + DEPLOYMENT BATCHES
    // -------------------------------------------------------

    while (true) {
      batchCount++;

      if (batchCount > 500) {
        throw new Error(
          "Formula clone exceeded the maximum batch count. " +
            "The saved deployment can be inspected and resumed.",
        );
      }

      const result = await callGScriptAsync(
        "processFormulaCloneDeploymentBatch",
        [sessionId, signature, operationId, BATCH_SIZE],
      );

      if (!result || typeof result !== "object") {
        throw new Error(
          "The formula clone batch returned an invalid response.",
        );
      }

      if (result.phase === "backups") {
        updateProgress(
          `Creating backups: ${result.backupCompleted || 0} / ` +
            `${result.totalDestinations || 0}`,
        );

        continue;
      }

      if (result.phase === "deployment") {
        updateProgress(
          `Deploying formulas: ${result.updated || 0} updated, ` +
            `${result.failed || 0} failed`,
        );

        continue;
      }

      if (result.phase === "completed" && result.completed === true) {
        break;
      }

      if (result.status === "backup_failed") {
        throw new Error(
          "Formula clone backup failed. No deployment was performed. " +
            "Please review the saved backup record.",
        );
      }

      throw new Error(
        `Unexpected formula clone deployment state: ${result.phase || "unknown"}`,
      );
    }

    // -------------------------------------------------------
    // 3. RETRIEVE FINAL RESULTS
    // -------------------------------------------------------

    updateProgress("Retrieving formula clone deployment results");

    const finalResult = await callGScriptAsync(
      "getFormulaCloneDeploymentStatus",
      [
        sessionId,
        signature,
        operationId,
      ],
    );

    if (!finalResult || !finalResult.success) {
      throw new Error(
        "Could not retrieve the final formula clone deployment results.",
      );
    }

    const backups = (finalResult.destinations || [])
      .filter((item) => item.backup)
      .map((item) => ({
        managerId: item.managerId,
        spreadsheetName: item.spreadsheetName,
        sheetName: item.sheetName,
        ...item.backup,
      }));

    const txtBackups = (finalResult.destinations || [])
      .filter((item) => item.txtBackup)
      .map((item) => ({
        managerId: item.managerId,
        spreadsheetName: item.spreadsheetName,
        ...item.txtBackup,
      }));

    updateProgress(
      finalResult.failed > 0
        ? "Formula clone completed with errors"
        : "Formula clone deployment completed",
    );

    return {
      success: finalResult.status === "completed" &&
        finalResult.failed === 0,

      operationId,
      target: finalResult.target,
      sheetName: finalResult.sheetName,
      cloneMode: finalResult.cloneMode,

      updated: finalResult.updated,
      failed: finalResult.failed,

      skipped: finalResult.skipped || [],
      backups,
      txtBackups,

      results: finalResult.results || [],
      destinations: finalResult.destinations || [],

      status: finalResult.status,
      phase: finalResult.phase,
    };
  },
);

// formula-injection — Settings
RequestManager.registerHandler(
  "formula-injection",
  async (payload, { requestId, updateProgress }) => {
    if (!requestId) {
      throw new Error("Missing request ID for formula injection.");
    }

    const { target, scope, sheetName, cellRef, formula } = payload || {};

    if (!target || !scope || !cellRef || !formula) {
      throw new Error("Incomplete formula injection request.");
    }

    const [sessionId, signature] = await getAuthArgs();

    updateProgress("Preparing formula injection");

    const result = await callGScriptAsync("applyFormulaInjection", [
      sessionId,
      signature,
      target,
      scope,
      sheetName || "",
      cellRef,
      formula,
      requestId,
    ]);

    if (!result || typeof result !== "object") {
      throw new Error("Invalid formula injection response.");
    }

    updateProgress(
      result.success
        ? "Formula injection completed"
        : "Formula injection finished with errors",
    );

    return result;
  },
);

// backup — Settings
RequestManager.registerHandler(
  "admin-combined-backup",
  async (payload, { requestId, updateProgress }) => {
    if (!requestId) {
      throw new Error("Missing backup request ID.");
    }

    const [sessionId, signature] = await getAuthArgs();

    updateProgress("Preparing admin combined backup");

    const result = await callGScriptAsync("backupAllSheets", [
      sessionId,
      signature,
      requestId,
    ]);

    if (!result || typeof result !== "object") {
      throw new Error("The backup operation returned an invalid response.");
    }

    updateProgress(
      result.success
        ? result.status === "PARTIAL"
          ? "Admin combined backup partially completed"
          : "Admin combined backup completed"
        : "Admin combined backup failed",
    );

    // Refresh backup history after the operation completes.
    if (result.success) {
      await settingsConfigurationPage.fetchBackupHistory(null, true);
    }

    return result;
  },
);