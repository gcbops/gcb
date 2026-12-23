function cleanupOldReports() {
  const startedAt = Date.now();

  try {
    const result = cleanupOldReportsInternal();
    const completedAt = Date.now();

    const failed =
      result.missing + result.managerErrors + result.organizationErrors;

    recordGcbOperationLog_({
      startedAt,
      completedAt,
      durationMs: Math.max(0, completedAt - startedAt),

      category: "REPORT",
      operation: "CLEANUP_OLD_REPORTS",
      status: failed > 0 ? "PARTIAL" : "SUCCESS",
      trigger: "SCHEDULED_OR_MANUAL",

      processed: result.processed,
      succeeded: result.deleted + result.kept,
      failed: result.missing,

      target: "ALL_MANAGERS",
      message:
        `Deleted ${result.deleted}; kept ${result.kept}; ` +
        `file errors ${result.missing}; ` +
        `manager errors ${result.managerErrors}; ` +
        `organization folder errors ${result.organizationErrors}.`,
    });

    return result;
  } catch (error) {
    const completedAt = Date.now();

    recordGcbOperationLog_({
      startedAt,
      completedAt,
      durationMs: Math.max(0, completedAt - startedAt),

      category: "REPORT",
      operation: "CLEANUP_OLD_REPORTS",
      status: "FAILED",
      trigger: "SCHEDULED_OR_MANUAL",

      target: "ALL_MANAGERS",
      message: "Old report cleanup failed.",
      error: String(error?.message || error),
    });

    throw error;
  }
}

function cleanupOldReportsInternal() {
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - 3);

  const managers = getManagers_();

  let processed = 0;
  let deleted = 0;
  let kept = 0;
  let missing = 0;
  let managerErrors = 0;
  let organizationErrors = 0;

  // Prevent duplicate processing if folders are accidentally shared.
  const processedFileIds = new Set();

  managers.forEach((manager) => {
    const startedAt = Date.now();
    try {
      const workspace = getManagerReportWorkspace_(manager);
      const reportsFolder = getReportFolder(workspace);
      const files = reportsFolder.getFiles();

      while (files.hasNext()) {
        const file = files.next();

        try {
          if (file.isTrashed()) {
            continue;
          }

          const fileId = file.getId();

          if (processedFileIds.has(fileId)) {
            continue;
          }

          processedFileIds.add(fileId);
          processed++;

          // Includes PDFs, CSVs, spreadsheets, and other direct files.
          // The configured manager Reports Folder defines the scope.
          if (file.getDateCreated() < cutoff) {
            file.setTrashed(true);
            deleted++;
          } else {
            kept++;
          }
        } catch (error) {
          const completedAt = Date.now();
          missing++;

          recordGcbOperationLog_({
            startedAt,
            completedAt,
            durationMs: Math.max(0, completedAt - startedAt),

            category: "REPORT",
            operation: "CLEANUP_REPORT_FILE",
            status: "FAILED",
            trigger: "SCHEDULED_OR_MANUAL",

            managerId: manager.managerId,
            processed: 1,
            failed: 1,

            target: manager.managerId,
            message:
              "Unable to process a file in the manager's Reports Folder.",
            error: String(error?.message || error),
          });
        }
      }
    } catch (error) {
      const completedAt = Date.now();
      managerErrors++;

      recordGcbOperationLog_({
        startedAt,
        completedAt,
        durationMs: Math.max(0, completedAt - startedAt),

        category: "REPORT",
        operation: "CLEANUP_MANAGER_REPORTS",
        status: "FAILED",
        trigger: "SCHEDULED_OR_MANUAL",

        managerId: manager.managerId,
        processed: 1,
        failed: 1,

        target: manager.managerId,
        message: "Unable to clean up files for this manager.",
        error: String(error?.message || error),
      });
    }
  });

  // ---------------------------------------------------------
  // ORGANIZATION REPORTS FOLDER
  // ---------------------------------------------------------

  const organizationStartedAt = Date.now();

  try {
    const organizationFolder = getOrganizationReportFolder_();
    const files = organizationFolder.getFiles();

    while (files.hasNext()) {
      const file = files.next();

      const startedAt = Date.now();

      try {
        if (file.isTrashed()) {
          continue;
        }

        const fileId = file.getId();

        if (processedFileIds.has(fileId)) {
          continue;
        }

        processedFileIds.add(fileId);
        processed++;

        if (file.getDateCreated() < cutoff) {
          file.setTrashed(true);
          deleted++;
        } else {
          kept++;
        }
      } catch (error) {
        const completedAt = Date.now();
        missing++;

        recordGcbOperationLog_({
          startedAt,
          completedAt,
          durationMs: Math.max(0, completedAt - startedAt),

          category: "REPORT",
          operation: "CLEANUP_ORGANIZATION_REPORT_FILE",
          status: "FAILED",
          trigger: "SCHEDULED_OR_MANUAL",

          processed: 1,
          failed: 1,

          target: "ORGANIZATION",
          message:
            "Unable to process a file in the organization Reports Folder.",
          error: String(error?.message || error),
        });
      }
    }
  } catch (error) {
    const completedAt = Date.now();
    organizationErrors++;

    recordGcbOperationLog_({
      startedAt: organizationStartedAt,
      completedAt,
      durationMs: Math.max(0, completedAt - organizationStartedAt),

      category: "REPORT",
      operation: "CLEANUP_ORGANIZATION_REPORTS",
      status: "FAILED",
      trigger: "SCHEDULED_OR_MANUAL",

      processed: 1,
      failed: 1,

      target: "ORGANIZATION",
      message: "Unable to clean up the organization Reports Folder.",
      error: String(error?.message || error),
    });
  }

  const result = {
    processed,
    deleted,
    kept,
    missing,
    managerErrors,
    organizationErrors,
  };

  Logger.log(JSON.stringify(result));
  return result;
}

function getReportFolder(workspace) {
  const folderId = String(workspace?.reportsFolderId || "").trim();

  if (!folderId) {
    throw new Error(
      `No Reports Folder ID is configured for manager "${workspace?.managerId || "unknown"}".`,
    );
  }

  let folder;

  try {
    folder = DriveApp.getFolderById(folderId);

    if (folder.isTrashed()) {
      throw new Error("The configured reports folder is in the trash.");
    }

    folder.getName();
  } catch (error) {
    throw new Error(
      `Unable to access the reports folder for manager "${workspace?.managerId || "unknown"}": ` +
        `${error?.message || error}`,
    );
  }

  return folder;
}

function saveReportPDF(
  config,
  workspace,
  {
    requestId = "",
    trigger = "MANUAL_OR_SCHEDULED",
    onOperationLog = null,
  } = {},
) {
  const startedAt = Date.now();
  const managerId = workspace?.managerId || "";

  const reportType = String(config?.reportType || "UNKNOWN")
    .trim()
    .toUpperCase();

  const writeOperationLog = (entry) => {
    try {
      if (typeof onOperationLog === "function") {
        onOperationLog(entry);
      } else {
        recordGcbOperationLog_(entry);
      }
    } catch (logError) {
      console.warn("[Report Operation Log] Failed:", logError);
    }
  };

  try {
    if (!workspace?.managerId || !workspace?.spreadsheet) {
      throw new Error(
        "A valid manager workspace is required to generate a report.",
      );
    }

    const fileUrl = saveReportPDFInternal(config, workspace);
    const completedAt = Date.now();

    writeOperationLog({
      startedAt,
      completedAt,
      durationMs: completedAt - startedAt,
      requestId: String(requestId).trim(),
      managerId,
      category: "REPORT",
      operation: "GENERATE_PDF",
      status: "SUCCESS",
      trigger,
      processed: 1,
      succeeded: 1,
      failed: 0,
      target: reportType,
      message: `${reportType} report PDF generated successfully.`,
    });

    return fileUrl;
  } catch (error) {
    const completedAt = Date.now();

    writeOperationLog({
      startedAt,
      completedAt,
      durationMs: completedAt - startedAt,
      requestId: String(requestId).trim(),
      managerId,
      category: "REPORT",
      operation: "GENERATE_PDF",
      status: "FAILED",
      trigger,
      processed: 1,
      succeeded: 0,
      failed: 1,
      target: reportType,
      message: `${reportType} report PDF generation failed.`,
      error: String(error?.message || error).slice(0, 2000),
    });

    throw error;
  }
}

function saveReportPDFInternal(config, workspace) {
  Validation.requireObject(config, "Report configuration");

  if (!workspace?.managerId || !workspace?.spreadsheet) {
    throw new Error("A valid manager workspace is required.");
  }

  const ss = workspace.spreadsheet;
  const reportType = String(config.reportType || "")
    .trim()
    .toLowerCase();

  Validation.enumValue(reportType, "report type", ["monthly", "yearly"]);

  const logSheetName = Validation.requiredString(
    config.logSheet,
    "Report log sheet",
    { maxLength: 100 },
  );

  const reportLogSheet = ss.getSheetByName(logSheetName);

  if (!reportLogSheet) {
    throw new Error(`Report log sheet "${logSheetName}" not found.`);
  }

  const folder = getReportFolder(workspace);
  const operationKey = String(config.operationKey || "").trim();
  const operationRow = Number(config.operationRow) || 0;

  const setProgress = (stage) => {
    if (operationKey && operationRow >= 2) {
      updateCustomReportProgress_(reportLogSheet, operationRow, stage);
    }
  };

  const startedAt = Date.now();

  let reportNum;
  let reportName;
  let pdfName;

  try {
    setProgress("Starting report generation");

    let reportData;
    let blob;

    // -------------------------------------------------------
    // BUILD REPORT DATA AND GENERATE PDF
    // -------------------------------------------------------

    if (reportType === "monthly") {
      const month = Number(config.month);
      const year = Number(config.year);

      if (!Number.isInteger(month) || month < 1 || month > 12) {
        throw new Error("A valid report month (1–12) is required.");
      }

      if (!Number.isInteger(year) || year < 2000 || year > 9999) {
        throw new Error("A valid report year is required.");
      }

      reportNum = `${year}-${String(month).padStart(2, "0")}`;
      reportName = String(config.reportName || "Monthly Performance Report");
      pdfName = `MonthlyReport_${reportNum}.pdf`;

      logResponse(
        `Generating monthly Slides PDF for manager ${workspace.managerId}, period ${reportNum}.`,
      );

      setProgress("Loading monthly performance data");

      const dataStarted = Date.now();

      const reportData = buildMonthlyReportData_(
        ss,
        month,
        year,
        setProgress,
        config.trigger || "MANUAL",
      );

      logResponse(
        `[MONTHLY_REPORT] Data building completed in ${(
          (Date.now() - dataStarted) /
          1000
        ).toFixed(1)} seconds.`,
      );

      if (!reportData) {
        throw new Error("Monthly report data could not be generated.");
      }

      setProgress("Rendering monthly Slides and generating PDF");

      const renderStarted = Date.now();

      blob = createMonthlyReportPdfBlob_(reportData, setProgress);

      logResponse(
        `[MONTHLY_REPORT] Slides rendering and PDF conversion completed in ${(
          (Date.now() - renderStarted) /
          1000
        ).toFixed(1)} seconds.`,
      );
    } else {
      const year = Number(config.year);

      if (!Number.isInteger(year) || year < 2000 || year > 9999) {
        throw new Error("A valid report year is required.");
      }

      reportNum = String(year);
      reportName = "Annual Performance Report";
      pdfName = `YearlyReport_${year}.pdf`;

      logResponse(
        `Generating yearly Slides PDF for manager ${workspace.managerId}, year ${year}.`,
      );

      setProgress("Loading annual performance data");

      const dataStarted = Date.now();

      reportData = buildYearlyReportData_(ss, year, setProgress);

      logResponse(
        `[YEARLY_REPORT] Data building completed in ${(
          (Date.now() - dataStarted) /
          1000
        ).toFixed(1)} seconds.`,
      );

      if (!reportData) {
        throw new Error("Yearly report data could not be generated.");
      }

      setProgress("Rendering yearly Slides and generating PDF");

      const renderStarted = Date.now();

      blob = createYearlyReportPdfBlob_(reportData, setProgress);

      logResponse(
        `[YEARLY_REPORT] Slides rendering and PDF conversion completed in ${(
          (Date.now() - renderStarted) /
          1000
        ).toFixed(1)} seconds.`,
      );
    }

    if (
      !blob ||
      typeof blob.getBytes !== "function" ||
      blob.getContentType() !== MimeType.PDF ||
      blob.getBytes().length === 0
    ) {
      throw new Error(
        `${reportType} Slides renderer returned an invalid or empty PDF blob.`,
      );
    }

    blob.setName(pdfName);

    // -------------------------------------------------------
    // SHARED FILE SAVING + IDEMPOTENCY
    // -------------------------------------------------------

    let file;
    let fileUrl;

    setProgress("Saving PDF to Drive");

    if (operationKey && operationRow >= 2) {
      const operation = findCustomReportOperation_(
        reportLogSheet,
        operationKey,
      );

      if (!operation || operation.row !== operationRow) {
        throw new Error("The reserved PDF operation could not be verified.");
      }

      if (operation.status !== "PROCESSING") {
        throw new Error(
          `Cannot save PDF because operation status is "${operation.status}".`,
        );
      }

      const operationPdfName = getCustomReportOperationFileName_(
        pdfName,
        operationKey,
      );

      // 1. Reuse an existing verified file when its ID is available.
      file = operation.fileId
        ? getVerifiedCustomReportFileById_(
            workspace,
            operation.fileId,
            operationKey,
          )
        : null;

      // 2. Otherwise search using the deterministic filename.
      if (!file) {
        const candidate = findCustomReportFileByOperationKey_(
          workspace,
          operationKey,
          pdfName,
        );

        if (
          candidate &&
          !candidate.isTrashed() &&
          candidate.getMimeType() === MimeType.PDF &&
          candidate.getName() === operationPdfName
        ) {
          file = candidate;
        }
      }

      // 3. Create the PDF only when no reusable file exists.
      if (!file) {
        file = folder.createFile(blob.copyBlob().setName(operationPdfName));
      }

      // 4. Restore the operation marker.
      markCustomReportFile_(file, operationKey);

      fileUrl = file.getUrl();
    } else {
      // Legacy/non-idempotent report saving.
      file = folder.createFile(blob);
      fileUrl = file.getUrl();

      reportLogSheet.appendRow([new Date(), reportNum, reportName, fileUrl]);
    }

    // -------------------------------------------------------
    // VERIFY SAVED PDF
    // -------------------------------------------------------

    setProgress("Verifying saved PDF");

    if (!file || file.isTrashed()) {
      throw new Error("The saved PDF could not be verified.");
    }

    if (file.getMimeType() !== MimeType.PDF) {
      throw new Error("The saved file is not a valid PDF.");
    }

    if (file.getUrl() !== fileUrl) {
      throw new Error("The saved PDF URL does not match the created file.");
    }

    if (operationKey && operationRow >= 2) {
      const expectedName = getCustomReportOperationFileName_(
        pdfName,
        operationKey,
      );

      if (file.getName() !== expectedName) {
        throw new Error(
          "The saved PDF filename does not match the expected operation file.",
        );
      }
    }

    const parents = file.getParents();
    let belongsToReportFolder = false;

    while (parents.hasNext()) {
      if (parents.next().getId() === folder.getId()) {
        belongsToReportFolder = true;
        break;
      }
    }

    if (!belongsToReportFolder) {
      throw new Error("The saved PDF is not in the manager's Reports Folder.");
    }

    // -------------------------------------------------------
    // FINALIZE CUSTOM REPORT OPERATION
    // -------------------------------------------------------

    if (operationKey && operationRow >= 2) {
      completeCustomReportOperation_(
        reportLogSheet,
        operationKey,
        operationRow,
        reportNum,
        reportName,
        fileUrl,
        file.getId(),
      );

      setProgress("Report completed");
    }

    logResponse(
      `PDF saved successfully for manager ${workspace.managerId}: ${fileUrl}`,
    );

    return fileUrl;
  } catch (error) {
    logResponse(
      `[${reportType.toUpperCase()}_REPORT] Failed for manager ${workspace.managerId}: ${
        error?.message || error
      }`,
    );

    throw error;
  }
}

function completeCustomReportOperation_(
  sheet,
  operationKey,
  operationRow,
  reportNum,
  reportName,
  fileUrl,
  fileId,
) {
  if (!sheet || !operationKey || operationRow < 2 || !fileUrl || !fileId) {
    throw new Error("Invalid custom report completion details.");
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    const current = findCustomReportOperation_(sheet, operationKey);

    if (!current || current.row !== operationRow) {
      throw new Error(
        "The custom report operation could not be verified before completion.",
      );
    }

    if (current.status === "COMPLETED") {
      // Idempotent completion: accept only the same saved PDF.
      if (current.fileId === fileId && current.fileUrl === fileUrl) {
        return {
          success: true,
          alreadyCompleted: true,
        };
      }

      throw new Error(
        "The operation was already completed with a different PDF.",
      );
    }

    if (current.status !== "PROCESSING") {
      throw new Error(
        `Cannot complete report operation with status "${current.status}".`,
      );
    }

    // One atomic row update.
    sheet
      .getRange(operationRow, 1, 1, 7)
      .setValues([
        [
          new Date(),
          reportNum,
          reportName,
          fileUrl,
          operationKey,
          "COMPLETED",
          fileId,
        ],
      ]);

    SpreadsheetApp.flush();

    return {
      success: true,
      alreadyCompleted: false,
    };
  } finally {
    lock.releaseLock();
  }
}

function getVerifiedCustomReportFileById_(workspace, fileId, operationKey) {
  if (!workspace?.managerId || !workspace?.spreadsheet) {
    throw new Error("A valid manager workspace is required.");
  }

  if (!fileId || !operationKey) {
    return null;
  }

  try {
    const file = DriveApp.getFileById(fileId);

    if (file.isTrashed() || file.getMimeType() !== MimeType.PDF) {
      return null;
    }

    const folder = getReportFolder(workspace);
    const parents = file.getParents();

    let belongsToManager = false;

    while (parents.hasNext()) {
      if (parents.next().getId() === folder.getId()) {
        belongsToManager = true;
        break;
      }
    }

    if (!belongsToManager) {
      return null;
    }

    const marker = getCustomReportOperationMarker_(operationKey);
    const markers = String(file.getDescription() || "").split(/\r?\n/);

    if (!markers.includes(marker)) {
      return null;
    }

    return file;
  } catch (error) {
    console.warn(
      "[Report Recovery] Could not verify saved PDF:",
      error?.message || error,
    );

    return null;
  }
}

function getCustomReportOperationMarker_(operationKey) {
  return `GCB_REPORT_OPERATION_KEY=${encodeURIComponent(operationKey)}`;
}

function getCustomReportProgress(sessionId, signature, type, requestId) {
  const normalizedType = String(type || "").toLowerCase();
  const stableRequestId = String(requestId || "").trim();

  if (!["monthly", "yearly"].includes(normalizedType)) {
    throw new Error("Unsupported report type.");
  }

  if (!stableRequestId) {
    throw new Error("Missing report request ID.");
  }

  const { workspace } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "reports.generate",
  );

  const configs = {
    monthly: {
      logSheet: "MonthlyReport_Log",
    },
    yearly: {
      logSheet: "YearlyReport_Log",
    },
  };

  const config = configs[normalizedType];
  const logSheet = workspace.spreadsheet.getSheetByName(config.logSheet);

  if (!logSheet) {
    throw new Error("Report operation log was not found.");
  }

  const operationKey = `${sessionId}:${stableRequestId}`;
  const operation = findCustomReportOperation_(logSheet, operationKey);

  if (!operation) {
    return {
      status: "PROCESSING",
      progressStage: "Preparing report request",
    };
  }

  return {
    status: operation.status,
    progressStage: String(
      logSheet.getRange(operation.row, 8).getDisplayValue() || "",
    ),
  };
}

function findCustomReportFileByOperationKey_(
  workspace,
  operationKey,
  expectedPdfName = "",
) {
  if (!workspace?.managerId || !workspace?.spreadsheet) {
    throw new Error(
      "A valid manager workspace is required for report recovery.",
    );
  }

  if (!operationKey) {
    return null;
  }

  const folder = getReportFolder(workspace);
  const folderId = folder.getId();
  const marker = getCustomReportOperationMarker_(operationKey);

  /**
   * A candidate is valid only when:
   * - It is not trashed.
   * - It is a PDF.
   * - It belongs to this manager's Reports Folder.
   * - Its description contains this operation's marker.
   */
  const isVerifiedCandidate = (file) => {
    if (!file || file.isTrashed()) {
      return false;
    }

    if (file.getMimeType() !== MimeType.PDF) {
      return false;
    }

    const parents = file.getParents();
    let belongsToReportFolder = false;

    while (parents.hasNext()) {
      if (parents.next().getId() === folderId) {
        belongsToReportFolder = true;
        break;
      }
    }

    if (!belongsToReportFolder) {
      return false;
    }

    const markers = String(file.getDescription() || "").split(/\r?\n/);

    return markers.includes(marker);
  };

  // 1. Try the deterministic filename first.
  if (expectedPdfName) {
    const deterministicName = getCustomReportOperationFileName_(
      expectedPdfName,
      operationKey,
    );

    const namedFiles = folder.getFilesByName(deterministicName);

    while (namedFiles.hasNext()) {
      const candidate = namedFiles.next();

      if (isVerifiedCandidate(candidate)) {
        return candidate;
      }
    }
  }

  // 2. Fallback: search this manager's folder for the operation marker.
  const files = folder.getFiles();

  while (files.hasNext()) {
    const candidate = files.next();

    if (isVerifiedCandidate(candidate)) {
      return candidate;
    }
  }

  return null;
}

function findCustomReportOperation_(sheet, operationKey) {
  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return null;
  }

  const spreadsheetId = sheet.getParent().getId();
  const escapedSheetName = sheet.getName().replace(/'/g, "''");
  const range = `'${escapedSheetName}'!A2:G${lastRow}`;

  const response = Sheets.Spreadsheets.Values.get(spreadsheetId, range, {
    valueRenderOption: "UNFORMATTED_VALUE",
  });

  const rows = response.values || [];

  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i] || [];

    if (String(row[4] || "") !== operationKey) {
      continue;
    }

    return {
      row: i + 2,
      operationKey,
      date: row[0] ?? null,
      reportNum: row[1] ?? "",
      reportName: row[2] ?? "",
      fileUrl: row[3] ?? "",
      status: String(row[5] || ""),
      fileId: String(row[6] || ""),
    };
  }

  return null;
}

/**
 * Ensures operation tracking columns exist without changing
 * the existing report-history columns A:D.
 */
function ensureCustomReportOperationColumns_(sheet) {
  sheet
    .getRange(1, 5, 1, 5)
    .setValues([
      [
        "Operation Key",
        "Operation Status",
        "Drive File ID",
        "Progress Stage",
        "Updated At",
      ],
    ]);
}


function updateCustomReportProgress_(sheet, operationRow, stage) {
  if (!sheet || !Number.isInteger(operationRow) || operationRow < 2) {
    throw new Error("Invalid custom report operation.");
  }

  sheet
    .getRange(operationRow, 8, 1, 2)
    .setValues([[String(stage || ""), new Date()]]);

  return true;
}


function getCompletedCustomReportResult_(workspace, operation) {
  if (!workspace?.managerId || !workspace?.spreadsheet) {
    throw new Error("A valid manager workspace is required.");
  }

  if (!operation?.fileId || !operation?.fileUrl) {
    throw new Error(
      "The report operation is marked completed but its saved file details are missing. " +
        "Reconcile the report before retrying.",
    );
  }

  let file;

  try {
    file = DriveApp.getFileById(operation.fileId);
  } catch (_) {
    throw new Error(
      "The previously generated report file is unavailable. " +
        "Reconcile the report before retrying.",
    );
  }

  if (file.isTrashed() || file.getUrl() !== operation.fileUrl) {
    throw new Error(
      "The previously generated report file is unavailable. " +
        "Reconcile the report before retrying.",
    );
  }

  const folderId = getReportFolder(workspace).getId();
  const parents = file.getParents();
  let belongsToManager = false;

  while (parents.hasNext()) {
    if (parents.next().getId() === folderId) {
      belongsToManager = true;
      break;
    }
  }

  if (!belongsToManager) {
    throw new Error(
      "The saved report does not belong to this manager's Reports Folder. " +
        "Reconcile the report before retrying.",
    );
  }

  const marker = getCustomReportOperationMarker_(operation.operationKey);

  const markers = String(file.getDescription() || "").split(/\r?\n/);

  if (!markers.includes(marker)) {
    throw new Error(
      "The saved PDF does not contain the expected operation marker. " +
        "Reconcile the report before retrying.",
    );
  }

  return {
    success: true,
    reusedExisting: true,
    reportName: String(operation.reportName || ""),
    reportNum: operation.reportNum,
    reportUrl: operation.fileUrl,
    reportId: operation.fileId,
  };
}

function getCustomReportOperationFileName_(pdfName, operationKey) {
  if (!operationKey) {
    return pdfName;
  }

  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    operationKey,
  );

  const operationHash = Utilities.base64EncodeWebSafe(digest)
    .replace(/=+$/, "")
    .slice(0, 16);

  return pdfName.replace(/\.pdf$/i, "") + `__GCB_${operationHash}.pdf`;
}

function markCustomReportFile_(file, operationKey) {
  const marker = getCustomReportOperationMarker_(operationKey);
  const description = String(file.getDescription() || "");
  const markers = description.split(/\r?\n/);

  if (!markers.includes(marker)) {
    file.setDescription(description ? `${description}\n${marker}` : marker);
  }

  return file;
}

function recoverCustomReportOperation_(workspace, sheet, operation) {
  if (!workspace?.managerId || !workspace?.spreadsheet) {
    throw new Error(
      "A valid manager workspace is required for report recovery.",
    );
  }

  if (!operation?.row || !operation.operationKey) {
    return null;
  }

  const folder = getReportFolder(workspace);
  const folderId = folder.getId();

  const reportType = /yearly/i.test(sheet.getName()) ? "yearly" : "monthly";

  const expectedPdfName = `${
    reportType === "yearly" ? "YearlyReport" : "MonthlyReport"
  }_${operation.reportNum}.pdf`;

  const deterministicFileName = getCustomReportOperationFileName_(
    expectedPdfName,
    operation.operationKey,
  );

  const isVerifiedFile = (file) => {
    if (!file || file.isTrashed()) {
      return false;
    }

    if (
      file.getMimeType() !== MimeType.PDF ||
      file.getName() !== deterministicFileName
    ) {
      return false;
    }

    const parents = file.getParents();
    let belongsToReportFolder = false;

    while (parents.hasNext()) {
      if (parents.next().getId() === folderId) {
        belongsToReportFolder = true;
        break;
      }
    }

    if (!belongsToReportFolder) {
      return false;
    }

    const markers = String(file.getDescription() || "").split(/\r?\n/);

    // The deterministic filename and verified report-folder
    // membership are sufficient to establish operation ownership.
    return true;
  };;

  let file = null;

  // 1. Verify the saved Drive file ID first.
  if (operation.fileId) {
    try {
      const candidate = DriveApp.getFileById(operation.fileId);

      if (isVerifiedFile(candidate)) {
        file = candidate;
      }
    } catch (_) {
      file = null;
    }
  }

  // 2. Search by deterministic operation filename if necessary.
  if (!file) {
    const candidate = findCustomReportFileByOperationKey_(
      workspace,
      operation.operationKey,
      expectedPdfName,
    );

    if (candidate && isVerifiedFile(candidate)) {
      file = candidate;
    }
  }

  if (!file) {
    return null;
  }

  // Restore the marker outside ScriptLock.
  markCustomReportFile_(file, operation.operationKey);

  return {
    success: true,
    reportName: String(operation.reportName || ""),
    reportNum: operation.reportNum,
    reportUrl: file.getUrl(),
    reportId: file.getId(),
    file,
  };
}

// function commitRecoveredCustomReportOperation_(sheet, operationKey, recovered) {
//   if (!sheet || !operationKey || !recovered?.reportId) {
//     throw new Error("Invalid recovered custom report operation.");
//   }

//   const lock = LockService.getScriptLock();
//   lock.waitLock(30000);

//   try {
//     const current = findCustomReportOperation_(sheet, operationKey);

//     if (!current) {
//       throw new Error(
//         "Report operation could not be found during recovery commit.",
//       );
//     }

//     // Another execution may have completed it while Drive was checked.
//     if (current.status === "COMPLETED") {
//       return {
//         alreadyCompleted: true,
//         operation: current,
//       };
//     }

//     // Never overwrite a newer or unexpected operation state.
//     if (current.status !== "PROCESSING") {
//       return {
//         alreadyCompleted: false,
//         operation: current,
//       };
//     }

//     sheet
//       .getRange(current.row, 1, 1, 7)
//       .setValues([
//         [
//           current.date || new Date(),
//           current.reportNum,
//           current.reportName,
//           recovered.reportUrl,
//           operationKey,
//           "COMPLETED",
//           recovered.reportId,
//         ],
//       ]);

//     SpreadsheetApp.flush();

//     return {
//       alreadyCompleted: false,
//       operation: {
//         ...current,
//         status: "COMPLETED",
//         fileUrl: recovered.reportUrl,
//         fileId: recovered.reportId,
//       },
//     };
//   } finally {
//     lock.releaseLock();
//   }
// }


function commitRecoveredCustomReportOperation_(sheet, operationKey, recovered) {
  if (
    !sheet ||
    !operationKey ||
    !recovered?.reportId ||
    !recovered?.reportUrl
  ) {
    throw new Error("Invalid recovered custom report operation.");
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    const current = findCustomReportOperation_(sheet, operationKey);

    if (!current) {
      throw new Error(
        "Report operation could not be found during recovery commit.",
      );
    }

    // Another execution may have completed it while Drive was checked.
    if (current.status === "COMPLETED") {
      const sameFile =
        String(current.fileId || "") === String(recovered.reportId) &&
        String(current.fileUrl || "") === String(recovered.reportUrl);

      if (!sameFile) {
        throw new Error(
          "The report operation was completed using a different PDF. " +
            "The recovered file cannot replace the existing completed result.",
        );
      }

      return {
        alreadyCompleted: true,
        operation: current,
      };
    }

    // Never overwrite a newer or unexpected operation state.
    if (current.status !== "PROCESSING") {
      return {
        alreadyCompleted: false,
        operation: current,
      };
    }

    sheet
      .getRange(current.row, 1, 1, 7)
      .setValues([
        [
          current.date || new Date(),
          current.reportNum,
          current.reportName,
          recovered.reportUrl,
          operationKey,
          "COMPLETED",
          recovered.reportId,
        ],
      ]);

    SpreadsheetApp.flush();

    return {
      alreadyCompleted: false,
      operation: {
        ...current,
        status: "COMPLETED",
        fileUrl: recovered.reportUrl,
        fileId: recovered.reportId,
      },
    };
  } finally {
    lock.releaseLock();
  }
}

function reconcileFailedCustomReportOperation_(
  workspace,
  sheet,
  operation,
  originalError,
) {
  if (!workspace?.managerId || !workspace?.spreadsheet) {
    throw new Error("A valid manager workspace is required.");
  }

  if (!sheet || !operation?.row || !operation.operationKey) {
    throw new Error("Invalid report operation for reconciliation.");
  }

  const operationKey = operation.operationKey;

  // -------------------------------------------------------
  // 1. CHECK DRIVE OUTSIDE SCRIPTLOCK
  // -------------------------------------------------------

  const recovered = recoverCustomReportOperation_(workspace, sheet, operation);

  if (recovered) {
    const commit = commitRecoveredCustomReportOperation_(
      sheet,
      operationKey,
      recovered,
    );

    if (commit.alreadyCompleted) {
      return getCompletedCustomReportResult_(workspace, commit.operation);
    }

    if (commit.operation.status === "COMPLETED") {
      return {
        success: true,
        reusedExisting: true,
        reportName: recovered.reportName,
        reportNum: recovered.reportNum,
        reportUrl: recovered.reportUrl,
        reportId: recovered.reportId,
      };
    }
  }

  // -------------------------------------------------------
  // 2. RECHECK AND UPDATE STATE UNDER SCRIPTLOCK
  // -------------------------------------------------------

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);

  let currentOperation;
  let markedRetryable = false;

  try {
    currentOperation = findCustomReportOperation_(sheet, operationKey);

    if (!currentOperation) {
      throw new Error(
        "Report operation could not be found during reconciliation.",
      );
    }

    // Another execution may have completed the operation.
    if (currentOperation.status === "COMPLETED") {
      // Result verification must happen after releasing the lock.
    } else if (currentOperation.status === "PROCESSING") {
      sheet.getRange(currentOperation.row, 6).setValue("RETRYABLE");
      markedRetryable = true;
    }
  } finally {
    lock.releaseLock();
  }

  // -------------------------------------------------------
  // 3. HANDLE THE RESULT OUTSIDE SCRIPTLOCK
  // -------------------------------------------------------

  if (currentOperation.status === "COMPLETED") {
    return getCompletedCustomReportResult_(workspace, currentOperation);
  }

  if (!markedRetryable) {
    return {
      success: false,
      status: currentOperation.status,
      operationKey,
    };
  }

  try {
    updateCustomReportProgress_(
      sheet,
      currentOperation.row,
      "Previous generation failed — safe to retry",
    );
  } catch (progressError) {
    console.warn(
      "[Custom Report] Failed to update retry progress:",
      progressError,
    );
  }

  return {
    success: false,
    status: "RETRYABLE",
    operationKey,
    message:
      "The previous report generation failed without producing a recoverable PDF. The same request can be retried.",
  };
}

function reconcileTimedOutCustomReportPDF(
  sessionId,
  signature,
  type,
  requestId,
) {
  const { workspace, spreadsheet: ss } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "reports.generate",
  );

  const reportType = Validation.enumValue(type, "Report type", [
    "monthly",
    "yearly",
  ]);

  const stableRequestId = Validation.requiredString(requestId, "Request ID", {
    maxLength: 200,
  });

  const operationKey = `${sessionId}:${stableRequestId}`;

  const logSheetName =
    reportType === "yearly" ? "YearlyReport_Log" : "MonthlyReport_Log";

  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {
    const logSheet = ss.getSheetByName(logSheetName);

    if (!logSheet) {
      throw new Error(`Report log sheet "${logSheetName}" not found.`);
    }

    ensureCustomReportOperationColumns_(logSheet);

    const operation = findCustomReportOperation_(logSheet, operationKey);

    if (!operation) {
      throw new Error("The timed-out report operation could not be found.");
    }

    // Already completed: verify and return the existing PDF.
    if (operation.status === "COMPLETED") {
      return {
        ...getCompletedCustomReportResult_(workspace, operation),
        type: reportType,
      };
    }

    // Only a PROCESSING operation needs reconciliation.
    if (operation.status === "PROCESSING") {
      const recovered = recoverCustomReportOperation_(
        workspace,
        logSheet,
        operation,
      );

      if (recovered) {
        return {
          ...recovered,
          type: reportType,
        };
      }

      // This endpoint is called only after a confirmed Apps Script
      // maximum-execution-time termination.
      //
      // The original execution has ended. No verified PDF exists.
      logSheet.getRange(operation.row, 6).setValue("RETRYABLE");

      updateCustomReportProgress_(
        logSheet,
        operation.row,
        "Previous execution timed out — safe to retry",
      );

      SpreadsheetApp.flush();

      return {
        success: false,
        status: "RETRYABLE",
        operationKey,
        message:
          "The previous execution timed out without saving a verifiable PDF. The same request can now be retried.",
      };
    }

    if (operation.status === "RETRYABLE") {
      return {
        success: false,
        status: "RETRYABLE",
        operationKey,
        message: "This report operation is ready to retry.",
      };
    }

    return {
      success: false,
      status: operation.status || "UNKNOWN",
      operationKey,
      message:
        "This report operation is not eligible for automatic timeout recovery.",
    };
  } finally {
    lock.releaseLock();
  }
}

function saveMonthlyReportPDF() {
  const period = getPreviousCompletedMonth_();

  return saveScheduledReportsForManagers_({
    reportType: "Monthly",
    logSheet: "MonthlyReport_Log",
    month: period.month,
    year: period.year,
  });
}

function saveYearlyReportPDF() {
  return saveScheduledReportsForManagers_({
    reportType: "Yearly",
    logSheet: "YearlyReport_Log",
    year: new Date().getFullYear(),
  });
}

function saveCustomReportPDF(sessionId, signature, type, options = {}) {
  const { workspace } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "reports.generate",
  );

  const reportType = Validation.enumValue(type, "Report type", [
    "monthly",
    "yearly",
  ]);

  enforceUserRateLimit("report_generation", sessionId, 3, 60);
  enforceGlobalRateLimit("report_generation", 5, 60);

  SpreadsheetApp.flush();
  Utilities.sleep(5000);
  SpreadsheetApp.flush();

  const configs = {
    monthly: {
      reportType: "monthly",
      logSheet: "MonthlyReport_Log",
    },
    yearly: {
      reportType: "yearly",
      logSheet: "YearlyReport_Log",
    },
  };

  const config = configs[reportType];

  return saveReportPDF(config, workspace, {
    requestId: options.requestId || "",
    trigger: options.trigger || "MANUAL_OR_SCHEDULED",
  });
}

function updateCustomReportPDF(sessionId, signature, type, month, year) {
  const { spreadsheet: ss } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "reports.generate",
  );

  const reportType = Validation.enumValue(type, "report type", [
    "monthly",
    "yearly",
  ]);

  const reportYear = Validation.number(year, "Report year", {
    min: 2024,
    max: new Date().getFullYear(),
  });

  const settings = ss.getSheetByName("Settings");

  if (!settings) {
    throw new Error('Sheet "Settings" not found.');
  }

  if (reportType === "monthly") {
    const reportMonth = Validation.requiredString(month, "Report month", {
      maxLength: 20,
    });

    const validation = validateCustomMonthlyReport(
      sessionId,
      signature,
      reportMonth,
      reportYear,
      ss,
    );

    if (!validation.valid) {
      throw new Error(validation.message);
    }

    settings.getRange("A3").setValue(reportMonth);
    settings.getRange("A5").setValue(reportYear);
  } else {
    const validation = validateCustomYearlyReport(
      sessionId,
      signature,
      reportYear,
      ss,
    );

    if (!validation.valid) {
      throw new Error(validation.message);
    }

    settings.getRange("A11").setValue(reportYear);
  }

  SpreadsheetApp.flush();

  return true;
}

function saveScheduledReportsForManagers_(config) {
  const startedAt = Date.now();
  const managers = getManagers_();
  const results = [];

  managers.forEach((manager) => {
    try {
      const workspace = getManagerReportWorkspace_(manager);

      const reportUrl = saveReportPDF(
        {
          ...config,
          trigger: "SCHEDULED",
        },
        workspace,
        {
          trigger: "SCHEDULED",
        },
      );

      results.push({
        managerId: manager.managerId,
        success: true,
        reportUrl,
      });
    } catch (error) {
      results.push({
        managerId: manager.managerId,
        success: false,
        error: String(error?.message || error),
      });
    }
  });

  const completedAt = Date.now();

  const succeeded = results.filter((result) => result.success).length;
  const failed = results.length - succeeded;

  recordGcbOperationLog_({
    startedAt,
    completedAt,
    durationMs: Math.max(0, completedAt - startedAt),

    category: "REPORT",
    operation: `RUN_SCHEDULED_${String(config.reportType).toUpperCase()}_REPORTS`,
    status: failed === 0 ? "SUCCESS" : succeeded > 0 ? "PARTIAL" : "FAILED",
    trigger: "SCHEDULED",

    processed: results.length,
    succeeded,
    failed,

    target: "ALL_MANAGERS",
    message:
      `${config.reportType} scheduled reports: ` +
      `${succeeded} succeeded; ${failed} failed.`,
  });

  return {
    success: failed === 0,
    processed: results.length,
    succeeded,
    failed,
    results,
  };
}

function isReportReady(type = "monthly", spreadsheet) {
  if (!spreadsheet) {
    throw new Error("A manager spreadsheet is required.");
  }

  const settings = spreadsheet.getSheetByName("Settings");

  if (!settings) {
    throw new Error('Sheet "Settings" not found.');
  }

  const configs = {
    monthly: {
      generatorSheet: "Month Log Generator",
      pdfSheet: "Monthly Report PDF Generator",
      expectedTitle: () =>
        `${settings.getRange("A3").getDisplayValue().trim()} ${settings.getRange("A5").getDisplayValue().trim()}`,
    },

    yearly: {
      generatorSheet: "Year Log Generator",
      pdfSheet: "Yearly Report PDF Generator",
      expectedTitle: () => settings.getRange("A11").getDisplayValue().trim(),
    },
  };

  const config = configs[type];

  if (!config) {
    throw new Error(`Unknown report type: ${type}`);
  }

  const generator = spreadsheet.getSheetByName(config.generatorSheet);
  const pdf = spreadsheet.getSheetByName(config.pdfSheet);

  if (!generator || !pdf) {
    throw new Error(`Required sheets for "${type}" report not found.`);
  }

  const expectedTitle = config.expectedTitle();

  if (!expectedTitle) {
    return false;
  }

  const actualTitle = pdf.getRange("B1").getDisplayValue().trim();

  if (!actualTitle.includes(expectedTitle)) {
    return false;
  }

  const generatorClients = generator
    .getRange("J3:J")
    .getDisplayValues()
    .flat()
    .map((value) => String(value).trim())
    .filter(Boolean);

  const pdfClients = pdf
    .getRange("C5:C")
    .getDisplayValues()
    .flat()
    .map((value) => String(value).trim())
    .filter(Boolean);

  if (generatorClients.length !== pdfClients.length) {
    return false;
  }

  return generatorClients.every(
    (client, index) => client === pdfClients[index],
  );
}

function saveReportPDF_Fallback1(config, pdfName, workspace) {
  const ss = workspace?.spreadsheet;

  if (!workspace?.managerId || !ss) {
    throw new Error("A valid manager workspace is required for PDF export.");
  }

  const sourceSheet = ss.getSheetByName(config.reportSheet);
  const tempName = `TempExport_${Date.now()}`;
  const tempSS = SpreadsheetApp.create(tempName);
  const tempId = tempSS.getId();

  try {
    // 🚀 copy full sheet with styles
    const defaultSheet = tempSS.getSheets()[0];

    const copiedSheet = sourceSheet.copyTo(tempSS);
    copiedSheet.setName("Report");
    copiedSheet.showSheet();
    tempSS.setActiveSheet(copiedSheet);

    SpreadsheetApp.flush();

    tempSS.deleteSheet(defaultSheet);

    // remove any broken references (to avoid #REF in pdf)
    const range = copiedSheet.getDataRange();
    range.setValues(range.getDisplayValues());

    SpreadsheetApp.flush();
    Utilities.sleep(2500);

    // 🧾 export as pdf
    const exportUrl =
      `https://docs.google.com/spreadsheets/d/${tempId}/export` +
      `?exportFormat=pdf&format=pdf&portrait=true&size=A4&sheetnames=false&printtitle=false` +
      `&pagenumbers=false&gridlines=false&fzr=false`;

    const token = ScriptApp.getOAuthToken();
    let blob = null;

    for (let i = 1; i <= 3; i++) {
      const res = UrlFetchApp.fetch(exportUrl, {
        headers: { Authorization: `Bearer ${token}` },
        muteHttpExceptions: true,
      });
      if (res.getResponseCode() === 200) {
        blob = res.getBlob().setName(pdfName);
        logResponse(`✅ Fallback 1 (sheet copy) success on attempt ${i}`);
        break;
      } else {
        logResponse(`Fallback 1 Attempt ${i} failed: ${res.getResponseCode()}`);
        Utilities.sleep(1500);
      }
    }

    if (!blob) throw new Error("Fallback 1 export failed.");

    DriveApp.getFileById(tempId).setTrashed(true);
    return blob;
  } catch (err) {
    logResponse("❌ Fallback 1 error: " + err.message);
    try {
      DriveApp.getFileById(tempId).setTrashed(true);
    } catch (_) {}
    throw err;
  }
}

function saveReportPDF_Fallback2(config, pdfName, workspace) {
  const ss = workspace?.spreadsheet;

  if (!workspace?.managerId || !ss) {
    throw new Error("A valid manager workspace is required for PDF export.");
  }

  const sheet = ss.getSheetByName(config.reportSheet);

  const range = sheet.getDataRange();
  const formulas = range.getFormulas();

  const wasHidden = sheet.isSheetHidden();

  try {
    if (wasHidden) {
      sheet.showSheet();
      SpreadsheetApp.flush();
      Utilities.sleep(1000);
    }

    range.setValues(range.getDisplayValues());
    SpreadsheetApp.flush();

    const gid = sheet.getSheetId();

    const exportUrl =
      `https://docs.google.com/spreadsheets/d/${ss.getId()}/export` +
      `?exportFormat=pdf&format=pdf&gid=${gid}` +
      `&portrait=true&size=A4&sheetnames=false&printtitle=false` +
      `&pagenumbers=false&gridlines=false&fzr=false`;

    const token = ScriptApp.getOAuthToken();

    // refresh...
    // export...
    // return blob...
  } finally {
    range.setFormulas(formulas);

    SpreadsheetApp.flush();

    if (wasHidden) {
      sheet.hideSheet();
    }
  }
}

function generateCustomReportPDF(
  sessionId,
  signature,
  type,
  month,
  year,
  requestId,
) {
  const { workspace, spreadsheet: ss } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "reports.generate",
  );

  const reportType = Validation.enumValue(type, "Report type", [
    "monthly",
    "yearly",
  ]);

  const stableRequestId = Validation.requiredString(requestId, "Request ID", {
    maxLength: 200,
  });

  const operationKey = `${sessionId}:${stableRequestId}`;

  const configs = {
    monthly: {
      reportType: "monthly",
      logSheet: "MonthlyReport_Log",
    },
    yearly: {
      reportType: "yearly",
      logSheet: "YearlyReport_Log",
    },
  };

  const config = {
    ...configs[reportType],
    trigger: "MANUAL",
  };

  const reportYear = Validation.number(year, "Report year", {
    min: 2024,
    max: new Date().getFullYear(),
  });

  if (reportType === "yearly") {
    config.year = reportYear;
  }

  let deferredOperationLog = null;
  let operationRow = null;
  let monthlyPeriod = null;
  let reportNum;
  let reportName;

  try {
    const lock = LockService.getScriptLock();

    // -------------------------------------------------------
    // 1. INITIAL IDEMPOTENCY CHECK
    // -------------------------------------------------------

    let logSheet;
    let existingOperation;

    lock.waitLock(30000);

    try {
      logSheet = ss.getSheetByName(config.logSheet);

      if (!logSheet) {
        throw new Error(`Report log sheet "${config.logSheet}" not found.`);
      }

      ensureCustomReportOperationColumns_(logSheet);

      existingOperation = findCustomReportOperation_(logSheet, operationKey);
    } finally {
      lock.releaseLock();
    }

    // -------------------------------------------------------
    // 2. HANDLE EXISTING COMPLETED OPERATION
    // -------------------------------------------------------

    if (existingOperation?.status === "COMPLETED") {
      return {
        ...getCompletedCustomReportResult_(workspace, existingOperation),
        type: reportType,
      };
    }

    // -------------------------------------------------------
    // 3. RECOVER EXISTING PROCESSING OPERATION
    // -------------------------------------------------------

    if (existingOperation?.status === "PROCESSING") {
      console.log("[Custom Report Recovery] Existing operation:", {
        row: existingOperation.row,
        operationKey: existingOperation.operationKey,
        status: existingOperation.status,
        reportNum: existingOperation.reportNum,
        reportName: existingOperation.reportName,
        fileId: existingOperation.fileId,
      });

      const recovered = recoverCustomReportOperation_(
        workspace,
        logSheet,
        existingOperation,
      );

      if (recovered) {
        const commit = commitRecoveredCustomReportOperation_(
          logSheet,
          operationKey,
          recovered,
        );

        if (commit.alreadyCompleted) {
          return {
            ...getCompletedCustomReportResult_(workspace, commit.operation),
            type: reportType,
          };
        }

        if (commit.operation.status === "COMPLETED") {
          return {
            success: true,
            reusedExisting: true,
            type: reportType,
            reportName: recovered.reportName,
            reportNum: recovered.reportNum,
            reportUrl: recovered.reportUrl,
            reportId: recovered.reportId,
            year: reportYear,
            ...(reportType === "monthly"
              ? {
                  month: String(recovered.reportName || "").replace(
                    / \d{4} Performance$/,
                    "",
                  ),
                }
              : {}),
          };
        }
      }

      const latestOperation = (() => {
        lock.waitLock(30000);

        try {
          return findCustomReportOperation_(logSheet, operationKey);
        } finally {
          lock.releaseLock();
        }
      })();

      if (latestOperation?.status === "COMPLETED") {
        return {
          ...getCompletedCustomReportResult_(workspace, latestOperation),
          type: reportType,
        };
      }

      if (latestOperation?.status !== "PROCESSING") {
        throw new Error(
          `The report operation changed to "${latestOperation?.status || "UNKNOWN"}" ` +
            "during recovery. Please check its current status before retrying.",
        );
      }

      throw new Error(
        "This report request is still marked PROCESSING, but no matching saved PDF could be verified. " +
          "The operation requires reconciliation before it can be retried safely.",
      );
    }

    if (existingOperation && existingOperation.status !== "RETRYABLE") {
      throw new Error(
        `This report request has status "${existingOperation.status || "UNKNOWN"}". ` +
          "Reconcile the operation before retrying.",
      );
    }

    if (existingOperation?.status === "RETRYABLE") {
      console.info(
        `[Custom Report] Retrying abandoned operation: ${operationKey}`,
      );
    }

    // -------------------------------------------------------
    // 4. RATE LIMITS — OUTSIDE SCRIPTLOCK
    // -------------------------------------------------------

    if (!existingOperation) {
      enforceUserRateLimit("report_generation", sessionId, 3, 60);
      enforceGlobalRateLimit("report_generation", 5, 60);
    }

    // -------------------------------------------------------
    // 5. VALIDATE REPORT TYPE — OUTSIDE SCRIPTLOCK
    // -------------------------------------------------------

    if (reportType === "monthly") {
      monthlyPeriod = getMonthlyReportPeriod_(month, reportYear);

      const validation = validateCustomMonthlyReport(
        sessionId,
        signature,
        month,
        reportYear,
        ss,
      );

      if (!validation.valid) {
        throw new Error(validation.message);
      }

      reportNum = monthlyPeriod.monthKey;
      reportName = `${monthlyPeriod.monthName} ${monthlyPeriod.year} Performance`;
    } else {
      const validation = validateCustomYearlyReport(
        sessionId,
        signature,
        reportYear,
        ss,
      );

      if (!validation.valid) {
        throw new Error(validation.message);
      }

      reportNum = reportYear;
      reportName = `${reportYear} Performance`;
    }

    // -------------------------------------------------------
    // 6. RESERVE OPERATION — SHORT SCRIPTLOCK
    // -------------------------------------------------------

    let completedDuringReservation = null;

    lock.waitLock(30000);

    try {
      // Recheck because another execution may have started
      // or completed this request during validation.
      const currentOperation = findCustomReportOperation_(
        logSheet,
        operationKey,
      );

      if (currentOperation?.status === "COMPLETED") {
        completedDuringReservation = currentOperation;
      } else if (currentOperation?.status === "PROCESSING") {
        throw new Error(
          "Another execution is already processing this report request. " +
            "Please wait for it to finish before retrying.",
        );
      } else if (currentOperation && currentOperation.status !== "RETRYABLE") {
        throw new Error(
          `This report request has status "${currentOperation.status || "UNKNOWN"}". ` +
            "Reconcile the operation before retrying.",
        );
      } else {
        operationRow = currentOperation?.row || logSheet.getLastRow() + 1;

        logSheet
          .getRange(operationRow, 1, 1, 7)
          .setValues([
            [
              currentOperation?.date || new Date(),
              reportNum,
              reportName,
              "",
              operationKey,
              "PROCESSING",
              "",
            ],
          ]);

        SpreadsheetApp.flush();
      }
    } finally {
      lock.releaseLock();
    }

    if (completedDuringReservation) {
      return {
        ...getCompletedCustomReportResult_(
          workspace,
          completedDuringReservation,
        ),
        type: reportType,
      };
    }

    // -------------------------------------------------------
    // 7. GENERATE AND SAVE PDF — NO SCRIPTLOCK
    // -------------------------------------------------------

    let fileUrl;

    try {
      fileUrl = saveReportPDF(
        {
          ...config,
          ...(monthlyPeriod
            ? {
                month: monthlyPeriod.month,
                monthName: monthlyPeriod.monthName,
                year: monthlyPeriod.year,
                reportNum,
                reportName,
              }
            : {}),
          operationKey,
          operationRow,
        },
        workspace,
        {
          requestId: stableRequestId,
          trigger: "MANUAL",
          onOperationLog: (entry) => {
            deferredOperationLog = entry;
          },
        },
      );
    } catch (error) {
      try {
        const failedOperation = findCustomReportOperation_(
          logSheet,
          operationKey,
        );

        if (failedOperation?.status === "PROCESSING") {
          const reconciliation = reconcileFailedCustomReportOperation_(
            workspace,
            logSheet,
            failedOperation,
            error,
          );

          if (reconciliation?.success) {
            return {
              ...reconciliation,
              type: reportType,
            };
          }
        }
      } catch (reconciliationError) {
        console.error(
          "[Custom Report] Reconciliation failed:",
          reconciliationError,
        );
      }

      throw error;
    }

    // -------------------------------------------------------
    // 8. VERIFY COMPLETED OPERATION
    // -------------------------------------------------------

    let operation;

    try {
      operation = findCustomReportOperation_(logSheet, operationKey);

      if (
        !operation ||
        operation.status !== "COMPLETED" ||
        !operation.fileId ||
        operation.fileUrl !== fileUrl
      ) {
        throw new Error(
          "The PDF save returned, but the operation log was not completed correctly. " +
            "Reconcile the operation before retrying.",
        );
      }
    } catch (error) {
      try {
        const failedOperation = findCustomReportOperation_(
          logSheet,
          operationKey,
        );

        if (failedOperation?.status === "PROCESSING") {
          const reconciliation = reconcileFailedCustomReportOperation_(
            workspace,
            logSheet,
            failedOperation,
            error,
          );

          if (reconciliation?.success) {
            return {
              ...reconciliation,
              type: reportType,
            };
          }
        }
      } catch (reconciliationError) {
        console.error(
          "[Custom Report] Final verification reconciliation failed:",
          reconciliationError,
        );
      }

      throw error;
    }

    // -------------------------------------------------------
    // 9. RETURN RESULT
    // -------------------------------------------------------

    return {
      success: true,
      reusedExisting: false,
      type: reportType,
      reportName: String(operation.reportName || ""),
      reportNum: reportType === "monthly" ? monthlyPeriod.monthKey : reportYear,
      reportUrl: String(operation.fileUrl || ""),
      reportId: String(operation.fileId || ""),
      year: reportYear,
      ...(reportType === "monthly" ? { month: monthlyPeriod.monthName } : {}),
    };
  } finally {
    // The central operation log must never run while holding
    // the report-generation ScriptLock.
    if (deferredOperationLog) {
      recordGcbOperationLog_(deferredOperationLog);
    }
  }
}

function sendReport(config, workspace, options = {}) {
  if (!workspace?.managerId || !workspace?.spreadsheet) {
    throw new Error("A valid manager workspace is required.");
  }

  const startedAt = Date.now();
  const requestId = String(options.requestId || "").trim();
  const trigger = options.trigger || "REPORT_WORKFLOW";
  const managerId = workspace?.managerId || "";

  const webhookUrl = String(workspace.discordWebhookUrl || "").trim();

  const emailTo = Boolean(String(workspace.email || "").trim());

  const reportLink = String(options.reportUrl || "").trim();

  if (!reportLink) {
    throw new Error(
      `No generated ${config.reportType} report URL was supplied for manager "${workspace.managerId}".`,
    );
  }

  const now = new Date();
  const formatted = formatDateSafe(now, "MMMM dd, yyyy HH:mm:ss");

  const embed = {
    title: `${config.reportType} Report - ${formatted}`,
    description: `**${config.reportType} Report:**\n${reportLink}`,
    color: config.color,
    timestamp: now.toISOString(),
  };

  const result = {
    managerId: workspace.managerId,
    discord: "SKIPPED",
    email: "SKIPPED",
  };

  // Discord notification.
  if (webhookUrl) {
    try {
      sendDiscordMessage(webhookUrl, embed);
      result.discord = "SUCCESS";

      const completedAt = Date.now();

      recordGcbOperationLog_({
        startedAt,
        completedAt,
        requestId,
        managerId,

        category: "DISCORD",
        operation: "SEND_REPORT_NOTIFICATION",
        status: "SUCCESS",
        trigger,

        durationMs: Math.max(0, completedAt - startedAt),
        processed: 1,
        succeeded: 1,

        target: managerId,
        message: `${config.reportType} report notification accepted by Discord.`,
      });
    } catch (error) {
      result.discord = "FAILED";

      const completedAt = Date.now();

      recordGcbOperationLog_({
        startedAt,
        completedAt,
        requestId,
        managerId,

        category: "DISCORD",
        operation: "SEND_REPORT_NOTIFICATION",
        status: "FAILED",
        trigger,

        durationMs: Math.max(0, completedAt - startedAt),
        processed: 1,
        failed: 1,

        target: managerId,
        message: `${config.reportType} report notification failed on Discord.`,
      });
    }
  }

  // Email notification.
  if (emailTo) {
    try {
      MailApp.sendEmail({
        to: emailTo,
        subject: `${config.reportType} Report - ${formatted}`,
        htmlBody: `
          <p>Hello,</p>
          <p>Your latest <b>${config.reportType}</b> report is ready.</p>
          <p><a href="${reportLink}">View ${config.reportType} Report</a></p>
          <p>Generated on ${formatted}</p>
        `,
      });

      result.email = "SUCCESS";

      const completedAt = Date.now();

      recordGcbOperationLog_({
        startedAt,
        completedAt,
        requestId,
        managerId,

        category: "EMAIL",
        operation: "SEND_REPORT_NOTIFICATION",
        status: "SUCCESS",
        trigger,

        durationMs: Math.max(0, completedAt - startedAt),
        processed: 1,
        succeeded: 1,

        target: managerId,
        message: `${config.reportType} report email accepted by MailApp.`,
      });
    } catch (error) {
      result.email = "FAILED";

      const completedAt = Date.now();

      recordGcbOperationLog_({
        startedAt,
        completedAt,
        requestId,
        managerId,

        category: "EMAIL",
        operation: "SEND_REPORT_NOTIFICATION",
        status: "FAILED",
        trigger,

        durationMs: Math.max(0, completedAt - startedAt),
        processed: 1,
        failed: 1,

        target: managerId,
        message: `${config.reportType} report email failed.`,
      });
    }
  }

  return result;
}

function getPreviousCompletedMonth_() {
  const timezone = Session.getScriptTimeZone();
  const now = new Date();

  const currentYear = Number(Utilities.formatDate(now, timezone, "yyyy"));

  const currentMonth = Number(Utilities.formatDate(now, timezone, "M"));

  // UTC avoids depending on the runtime's local timezone
  // when calculating the previous calendar month.
  const previousMonthDate = new Date(
    Date.UTC(currentYear, currentMonth - 2, 1),
  );

  return {
    month: previousMonthDate.getUTCMonth() + 1,
    year: previousMonthDate.getUTCFullYear(),
  };
}

function getMonthlyReportPeriod_(month, year) {
  const reportYear = Number(year);
  const currentYear = Number(
    Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy"),
  );

  if (
    !Number.isInteger(reportYear) ||
    reportYear < 2024 ||
    reportYear > currentYear
  ) {
    throw new Error("Invalid monthly report year.");
  }

  let monthDate = null;

  if (month instanceof Date && !isNaN(month.getTime())) {
    monthDate = new Date(month.getFullYear(), month.getMonth(), 1);
  } else {
    const monthText = String(month ?? "").trim();

    if (/^\d{1,2}$/.test(monthText)) {
      const monthNumber = Number(monthText);

      if (monthNumber >= 1 && monthNumber <= 12) {
        monthDate = new Date(reportYear, monthNumber - 1, 1);
      }
    } else if (monthText) {
      // Reuse the existing yearly month parser.
      monthDate = getYearlyReportMonthDate_(`${monthText} ${reportYear}`);
    }
  }

  if (!monthDate || monthDate.getFullYear() !== reportYear) {
    throw new Error("Invalid monthly report month.");
  }

  const monthNumber = monthDate.getMonth() + 1;
  const monthName = Utilities.formatDate(
    monthDate,
    Session.getScriptTimeZone(),
    "MMMM",
  );

  return {
    month: monthNumber,
    monthName,
    year: reportYear,
    monthKey: `${reportYear}-${String(monthNumber).padStart(2, "0")}`,
    startDate: new Date(reportYear, monthNumber - 1, 1),
    endDate: new Date(reportYear, monthNumber, 1),
  };
}

function getReportById(sessionId, signature, reportId) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "reports.view",
  );

  return getReportByIdInternal(spreadsheet, reportId);
}

function getReportByIdInternal(spreadsheet, reportId) {
  const report = getReportLogs(spreadsheet).find(
    (item) => item.id === reportId,
  );

  if (!report) {
    throw new Error("Report not found.");
  }

  return report;
}

function checkExistingReport(sessionId, signature, type, reportName) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "reports.view",
  );

  const normalizedType = type === "monthly" ? "Monthly" : "Yearly";

  const report = getReportLogs(spreadsheet).find((log) => {
    if (log.type !== normalizedType) {
      return false;
    }

    return normalizeText(log.name) === normalizeText(reportName);
  });

  return {
    exists: !!report,
    report: report || null,
  };
}

function sortReportMonthsJanToDec_(months = []) {
  const monthIndexes = {
    jan: 1,
    feb: 2,
    mar: 3,
    apr: 4,
    may: 5,
    jun: 6,
    jul: 7,
    aug: 8,
    sep: 9,
    oct: 10,
    nov: 11,
    dec: 12,
  };

  return [...months].sort((a, b) => {
    const getMonthNumber = (item) => {
      const numericMonth = Number(item.month);

      if (
        Number.isInteger(numericMonth) &&
        numericMonth >= 1 &&
        numericMonth <= 12
      ) {
        return numericMonth;
      }

      const label = String(item.label || "")
        .trim()
        .slice(0, 3)
        .toLowerCase();

      return monthIndexes[label] || 99;
    };

    return getMonthNumber(a) - getMonthNumber(b);
  });
}

function getReportMonthLabel_(month) {
  const MONTHS = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];

  const monthNumber = Number(month);

  if (!Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > 12) {
    throw new Error(`Invalid report month: ${month}`);
  }

  return MONTHS[monthNumber - 1];
}

function getFirstAvailableReportMonth(spreadsheet) {
  if (!spreadsheet) {
    throw new Error("A manager spreadsheet is required.");
  }

  const sheet = spreadsheet.getSheetByName("Monthly Hours Log");

  if (!sheet) {
    throw new Error('Sheet "Monthly Hours Log" not found.');
  }

  const lastColumn = sheet.getLastColumn();

  if (lastColumn < 13) {
    throw new Error("No available months found in Monthly Hours Log.");
  }

  const headers = sheet
    .getRange(1, 13, 1, lastColumn - 12)
    .getDisplayValues()[0];

  const firstMonthText = headers.find((value) => value);

  if (!firstMonthText) {
    throw new Error("No available months found in Monthly Hours Log.");
  }

  const firstDate = new Date(`1 ${firstMonthText}`);

  if (isNaN(firstDate.getTime())) {
    throw new Error(
      `Invalid first month found in Monthly Hours Log: ${firstMonthText}`,
    );
  }

  firstDate.setDate(1);

  return firstDate;
}

function validateCustomMonthlyReport(
  sessionId,
  signature,
  month,
  year,
  spreadsheet,
) {
  let ss = spreadsheet;

  if (!ss) {
    const result = getManagerWorkspaceForCapability_(
      sessionId,
      signature,
      "reports.generate",
    );

    ss = result.spreadsheet;
  } else {
    requireCapability(sessionId, signature, "reports.generate");
  }

  const firstDate = getFirstAvailableReportMonth(ss);
  const selectedDate = (() => {
    const monthText = String(month ?? "").trim();

    if (/^\d{1,2}$/.test(monthText)) {
      const monthNumber = Number(monthText);

      if (monthNumber < 1 || monthNumber > 12) {
        return null;
      }

      return new Date(Number(year), monthNumber - 1, 1);
    }

    const parsed = getYearlyReportMonthDate_(`${monthText} ${year}`);

    return parsed && parsed.getFullYear() === Number(year) ? parsed : null;
  })();

  if (!selectedDate) {
    return {
      valid: false,
      message: "Invalid month or year.",
    };
  }

  if (isNaN(selectedDate.getTime())) {
    return {
      valid: false,
      message: "Invalid month or year.",
    };
  }

  selectedDate.setDate(1);

  const today = new Date();
  const currentDate = new Date(today.getFullYear(), today.getMonth(), 1);

  if (selectedDate < firstDate) {
    return {
      valid: false,
      message:
        `Reports are only available starting from ` +
        `${formatDateSafe(firstDate, "MMMM yyyy")}.`,
    };
  }

  if (selectedDate > currentDate) {
    return {
      valid: false,
      message: "You cannot generate a report for a future month.",
    };
  }

  return { valid: true };
}

function validateCustomYearlyReport(sessionId, signature, year, spreadsheet) {
  let ss = spreadsheet;

  if (!ss) {
    const result = getManagerWorkspaceForCapability_(
      sessionId,
      signature,
      "reports.generate",
    );

    ss = result.spreadsheet;
  } else {
    requireCapability(sessionId, signature, "reports.generate");
  }

  const firstDate = getFirstAvailableReportMonth(ss);
  const firstYear = firstDate.getFullYear();
  const selectedYear = Number(year);
  const currentYear = new Date().getFullYear();

  if (!Number.isFinite(selectedYear)) {
    return {
      valid: false,
      message: "Invalid year.",
    };
  }

  if (selectedYear < firstYear) {
    return {
      valid: false,
      message: `Reports are only available starting from ${firstYear}.`,
    };
  }

  if (selectedYear > currentYear) {
    return {
      valid: false,
      message: "You cannot generate a report for a future year.",
    };
  }

  return { valid: true };
}

function getReportLogs(spreadsheet) {
  if (!spreadsheet) {
    throw new Error("Manager spreadsheet is required to read report logs.");
  }

  const sources = [
    {
      sheet: "MonthlyReport_Log",
      type: "Monthly",
      format: "report",
    },
    {
      sheet: "YearlyReport_Log",
      type: "Yearly",
      format: "report",
    },
    {
      sheet: "BillingRecordsExport_Log",
      type: "Billing",
      format: "billingExport",
    },
  ];

  const logs = [];

  sources.forEach(({ sheet: sheetName, type, format }) => {
    const sheet = spreadsheet.getSheetByName(sheetName);

    if (!sheet) return;

    const lastRow = sheet.getLastRow();

    if (lastRow <= 1) return;

    if (format === "billingExport") {
      const values = sheet.getRange(2, 1, lastRow - 1, 7).getDisplayValues();

      values.forEach(
        ([
          date,
          startDate,
          endDate,
          recordCount,
          fileName,
          fileUrl,
          fileId,
        ]) => {
          if (!date || !fileUrl || !fileId) return;

          const name = fileName
            ? String(fileName)
                .replace(/\.csv$/i, "")
                .replace(/_/g, " ")
            : startDate && endDate
              ? `Billing Records ${startDate} to ${endDate}`
              : "";

          logs.push({
            date,
            id: fileId,
            name,
            link: fileUrl,
            type,
            recordCount,
          });
        },
      );

      return;
    }

    const values = sheet.getRange(2, 1, lastRow - 1, 4).getDisplayValues();

    values.forEach(([date, id, name, link]) => {
      if (!date || !id || !link) return;

      logs.push({
        date,
        id,
        name,
        link,
        type,
      });
    });
  });

  logs.sort((a, b) => new Date(b.date) - new Date(a.date));

  return logs;
}

function getMonthlyReportHistory(sessionId, signature) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "reports.view",
  );

  return {
    reportLogs: getReportLogs(spreadsheet).filter(
      (report) => report.type === "Monthly",
    ),
  };
}

function getYearlyReportHistory(sessionId, signature) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "reports.view",
  );

  return {
    reportLogs: getReportLogs(spreadsheet).filter(
      (report) => report.type === "Yearly",
    ),
  };
}

function getOrganizationReportHistory(sessionId, signature, limit = 25) {
  requireAdminSession_(sessionId, signature);

  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);

  const toISOString = (value) => {
    return value instanceof Date ? value.toISOString() : value || null;
  };

  // --------------------------------------------------
  // ORGANIZATION PDF REPORT HISTORY
  // --------------------------------------------------

  const pdfSheet = getOrganizationReportLogSheet_();
  const pdfLastRow = pdfSheet.getLastRow();

  let pdfReports = [];

  if (pdfLastRow >= 2) {
    const values = pdfSheet.getRange(2, 1, pdfLastRow - 1, 9).getValues();

    pdfReports = values.map((row, index) => {
      return {
        rowNumber: index + 2,
        source: "PDF",

        createdAt: toISOString(row[0]),

        reportType: String(row[1] || "").trim(),
        reportPeriod: String(row[2] || "").trim(),
        reportUrl: String(row[3] || "").trim(),

        operationStatus: String(row[5] || "").trim(),
        fileId: String(row[6] || "").trim(),

        progressStage: String(row[7] || "").trim(),
        updatedAt: toISOString(row[8]),

        recordCount: null,
      };
    });
  }

  // --------------------------------------------------
  // ORGANIZATION BILLING CSV HISTORY
  // --------------------------------------------------

  const csvSheet = getOrganizationBillingCSVLogSheet_();
  const csvLastRow = csvSheet.getLastRow();

  let csvReports = [];

  if (csvLastRow >= 2) {
    const values = csvSheet.getRange(2, 1, csvLastRow - 1, 11).getValues();

    csvReports = values.map((row, index) => {
      const startDate = formatOrganizationReportDate_(row[2]);
      const endDate = formatOrganizationReportDate_(row[3]);

      return {
        rowNumber: index + 2,
        source: "CSV",

        createdAt: toISOString(row[0]),

        reportType: "CSV",
        reportPeriod: `${startDate} to ${endDate}`,

        reportUrl: String(row[4] || "").trim(),

        operationStatus: String(row[6] || "").trim(),
        fileId: String(row[7] || "").trim(),

        recordCount: Number(row[8]) || 0,

        progressStage: String(row[9] || "").trim(),
        updatedAt: toISOString(row[10]),
      };
    });
  }

  // --------------------------------------------------
  // COMBINE AND SORT
  // --------------------------------------------------

  const reports = [...pdfReports, ...csvReports]
    .filter((report) => {
      return (
        report.operationStatus.toUpperCase() === "COMPLETED" &&
        report.reportType &&
        report.reportPeriod &&
        report.reportUrl &&
        report.fileId
      );
    })
    .sort((a, b) => {
      const dateA = new Date(a.createdAt || 0).getTime();
      const dateB = new Date(b.createdAt || 0).getTime();

      return dateB - dateA;
    });

  return {
    success: true,
    reports: reports.slice(0, safeLimit),
    total: reports.length,
  };
}

function formatOrganizationReportDate_(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return Utilities.formatDate(
      value,
      Session.getScriptTimeZone(),
      "yyyy-MM-dd",
    );
  }

  const text = String(value || "").trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }

  return text;
}

function getReportsOverview(sessionId, signature) {
  const { workspace, spreadsheet: ss } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "reports.view",
  );

  const recentLogs = getReportLogs(ss);

  // Manager-specific analytics sheet.
  const analytics = ss.getSheetByName("Lab 3.0");

  const getAnalyticsValue = (cell, fallback = 0) => {
    if (!analytics) return fallback;

    const value = analytics.getRange(cell).getValue();

    return value === "" || value === null ? fallback : value;
  };

  const monthlyCount = Number(getAnalyticsValue("AX30", 0)) || 0;
  const yearlyCount = Number(getAnalyticsValue("AY30", 0)) || 0;
  const pdfGenerated = Number(getAnalyticsValue("AZ30", 0)) || 0;

  const email = Boolean(String(workspace.email || "").trim());

  const discord = Boolean(workspace.discordWebhookUrl);

  let driveStorage = false;

  try {
    getReportFolder(workspace);
    driveStorage = true;
  } catch (error) {
    Logger.log(
      `Reports Folder unavailable for ${workspace.managerId}: ` +
        String(error?.message || error),
    );
  }

  const automationActive = driveStorage && discord && email;

  const today = new Date();
  const nextMonthly = new Date(today.getFullYear(), today.getMonth(), 15);

  if (today.getDate() >= 15) {
    nextMonthly.setMonth(nextMonthly.getMonth() + 1);
  }

  return {
    logs: recentLogs,

    counts: {
      monthly: monthlyCount,
      yearly: yearlyCount,
      pdfGenerated,
      automation: automationActive,
    },

    discord,
    email,
    driveStorage,

    nextScheduled: Utilities.formatDate(
      nextMonthly,
      Session.getScriptTimeZone(),
      "MMMM dd, yyyy",
    ),
  };
}

/**
 * Returns all source data required to build a yearly PDF report.
 *
 * Does not use:
 * - Settings
 * - Year Log Generator
 * - Data Generator For Chart
 * - Shared selector/formula workflows
 */
function getYearlyReportData(sessionId, signature, year) {
  const workspace = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "reports.generate",
  );

  const reportYear = Number(year);
  const currentYear = new Date().getFullYear();

  if (
    !Number.isInteger(reportYear) ||
    reportYear < 2024 ||
    reportYear > currentYear
  ) {
    throw new Error("Invalid yearly report year.");
  }

  return buildYearlyReportData_(workspace.spreadsheet, reportYear);
}

/**
 * Internal builder. Accepts the manager's spreadsheet directly.
 */
function buildYearlyReportData_(spreadsheet, year, onProgress) {
  if (!spreadsheet) {
    throw new Error("Manager spreadsheet is unavailable.");
  }

  const progress = (stage) => {
    if (typeof onProgress === "function") {
      onProgress(stage);
    }
  };

  progress("Reading annual performance metrics");

  const analyticsSheet = spreadsheet.getSheetByName("Other Analytics");
  const monthlyHoursSheet = spreadsheet.getSheetByName("Monthly Hours Log");
  const billingSheet = spreadsheet.getSheetByName("Billing Analytics");

  if (!analyticsSheet) {
    throw new Error('Sheet "Other Analytics" was not found.');
  }

  if (!monthlyHoursSheet) {
    throw new Error('Sheet "Monthly Hours Log" was not found.');
  }

  if (!billingSheet) {
    throw new Error('Sheet "Billing Analytics" was not found.');
  }

  const annual = getYearlyReportAnnualMetrics_(analyticsSheet, year);

  progress("Reading monthly hours");

  const monthlyHours = getYearlyReportMonthlyHours_(monthlyHoursSheet, year);

  progress("Reading monthly billing");

  const monthlyBilling = getYearlyReportMonthlyBilling_(billingSheet, year);

  const monthly = Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;

    return {
      month,
      label: getReportMonthLabel_(month),
      hours: monthlyHours[month] ?? null,
      paidHours: monthlyBilling[month]?.paidHours ?? null,
      unpaidHours: monthlyBilling[month]?.unpaidHours ?? null,
      invoicedHours: monthlyBilling[month]?.invoicedHours ?? null,
      outstandingHours: monthlyBilling[month]?.outstandingHours ?? null,
      collectionRate: monthlyBilling[month]?.collectionRate ?? null,
      unpaidRate: monthlyBilling[month]?.unpaidRate ?? null,
      invoicedRate: monthlyBilling[month]?.invoicedRate ?? null,
    };
  });

  progress("Calculating top 10 client exposure");

  const clients = getYearlyReportTopClients_(spreadsheet, year, progress);

  progress("Calculating annual targets");

  const target =
    year === new Date().getFullYear()
      ? getYearlyReportTargetMetrics_(analyticsSheet, year)
      : null;

  return {
    year,
    generatedAt: new Date().toISOString(),
    timezone: spreadsheet.getSpreadsheetTimeZone(),
    annual,
    monthly,
    clients,
    target,
  };
}

function buildMonthlyReportData_(
  ss,
  month,
  year,
  onProgress,
  reportTrigger = "MANUAL",
) {
  if (!ss) {
    throw new Error("A valid spreadsheet is required.");
  }

  month = Number(month);
  year = Number(year);

  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error("Invalid monthly report month.");
  }

  if (!Number.isInteger(year) || year < 2000 || year > 9999) {
    throw new Error("Invalid monthly report year.");
  }

  const progress = (stage) => {
    if (typeof onProgress === "function") {
      onProgress(stage);
    }
  };

  const monthKey = `${year}-${String(month).padStart(2, "0")}`;

  const isScheduled =
    String(reportTrigger).trim().toUpperCase() === "SCHEDULED";

  const calculateRate = (value, totalHours) => {
    if (
      value === null ||
      value === undefined ||
      totalHours === null ||
      totalHours === undefined ||
      !Number.isFinite(Number(value)) ||
      !Number.isFinite(Number(totalHours)) ||
      Number(totalHours) <= 0
    ) {
      return null;
    }

    return Number(value) / Number(totalHours);
  };

  // ---------------------------------------------------------
  // BILLING ANALYTICS
  // ---------------------------------------------------------

  progress("Reading monthly billing analytics");

  const billingSheet = ss.getSheetByName("Billing Analytics");

  if (!billingSheet) {
    throw new Error('Sheet "Billing Analytics" was not found.');
  }

  const billingByMonth = getYearlyReportMonthlyBilling_(billingSheet, year);

  const monthlyBilling = billingByMonth[month];

  if (!monthlyBilling) {
    throw new Error(`No Billing Analytics record was found for ${monthKey}.`);
  }

  // ---------------------------------------------------------
  // MONTHLY HOURS LOG
  // ---------------------------------------------------------

  progress("Reading monthly hours history");

  const hoursSheet = ss.getSheetByName("Monthly Hours Log");

  if (!hoursSheet) {
    throw new Error('Sheet "Monthly Hours Log" was not found.');
  }

  const hoursByMonth = {};

  const currentYearHours = getYearlyReportMonthlyHours_(hoursSheet, year);

  Object.entries(currentYearHours).forEach(([currentMonth, hours]) => {
    const key = `${year}-${String(currentMonth).padStart(2, "0")}`;

    hoursByMonth[key] = hours;
  });

  // Scheduled January reports include December from the previous year.
  if (isScheduled && month === 1) {
    const previousYearHours = getYearlyReportMonthlyHours_(
      hoursSheet,
      year - 1,
    );

    Object.entries(previousYearHours).forEach(([previousMonth, hours]) => {
      const key = `${year - 1}-${String(previousMonth).padStart(2, "0")}`;

      hoursByMonth[key] = hours;
    });
  }

  // ---------------------------------------------------------
  // MONTHLY TREND
  // ---------------------------------------------------------

  progress("Preparing monthly trends");

  // Manual: January through selected month.
  // Scheduled: January through previous month.
  // Scheduled January: December of previous year.

  const trendStartMonth = 1;
  const trendEndMonth = 12;

  // Load previous year's billing only for scheduled January.
  const previousYearBilling =
    isScheduled && month === 1
      ? getYearlyReportMonthlyBilling_(billingSheet, year - 1)
      : null;

  const monthlyTrend = [];

  for (
    let currentMonth = trendStartMonth;
    currentMonth <= trendEndMonth;
    currentMonth++
  ) {
    const trendYear = year;

    const billing =
      trendYear === year
        ? billingByMonth[currentMonth] || null
        : previousYearBilling?.[currentMonth] || null;

    const key = `${trendYear}-${String(currentMonth).padStart(2, "0")}`;

    monthlyTrend.push({
      month: currentMonth,
      year: trendYear,

      label: getReportMonthLabel_(currentMonth),

      totalHours: billing.totalHours ?? hoursByMonth[key] ?? null,

      paid: billing?.paidHours ?? null,
      unpaid: billing?.unpaidHours ?? null,
      invoiced: billing?.invoicedHours ?? null,
      outstanding: billing?.outstandingHours ?? null,

      collectionRate: calculateRate(
        billing?.paidHours,
        billing?.totalHours ?? hoursByMonth[key] ?? null,
      ),
    });
  }

  // ---------------------------------------------------------
  // FINAL REPORT DATA
  // ---------------------------------------------------------

  progress("Preparing monthly report data");

  return {
    reportType: "Monthly",

    reportPeriod: {
      month,
      year,
      monthKey,

      monthName: Utilities.formatDate(
        new Date(year, month - 1, 1),
        ss.getSpreadsheetTimeZone(),
        "MMMM",
      ),

      startDate: new Date(year, month - 1, 1),
      endDate: new Date(year, month, 0),
    },

    overview: {
      totalHours: monthlyBilling.totalHours ?? hoursByMonth[monthKey] ?? null,

      paid: monthlyBilling.paidHours ?? null,
      unpaid: monthlyBilling.unpaidHours ?? null,
      invoiced: monthlyBilling.invoicedHours ?? null,
      outstanding: monthlyBilling.outstandingHours ?? null,

      collectionRate: calculateRate(
        monthlyBilling.paidHours,
        monthlyBilling.totalHours ?? hoursByMonth[monthKey] ?? null,
      ),

      unpaidRate: calculateRate(
        monthlyBilling.unpaidHours,
        monthlyBilling.totalHours ?? hoursByMonth[monthKey] ?? null,
      ),

      invoicedRate: calculateRate(
        monthlyBilling.invoicedHours,
        monthlyBilling.totalHours ?? hoursByMonth[monthKey] ?? null,
      ),
    },

    trends: monthlyTrend,

    sources: {
      billingAnalytics: "Billing Analytics",
      monthlyHours: "Monthly Hours Log",
    },
  };
}

/**
 * Builds consolidated monthly report data across all enabled managers.
 *
 * Missing monthly Billing Analytics records contribute zero.
 * Invalid or unreadable source data blocks the entire report.
 */
function buildOrganizationMonthlyReportData_(
  managers,
  month,
  year,
  onProgress,
) {
  month = Number(month);
  year = Number(year);

  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error("Invalid organization report month.");
  }

  if (
    !Number.isInteger(year) ||
    year < 2024 ||
    year > new Date().getFullYear()
  ) {
    throw new Error("Invalid organization report year.");
  }

  if (!Array.isArray(managers) || !managers.length) {
    throw new Error("No enabled managers are available.");
  }

  const progress = (stage) => {
    if (typeof onProgress === "function") {
      onProgress(stage);
    }
  };

  const timezone = Session.getScriptTimeZone();

  const monthKey =
    `${year}-${String(month).padStart(2, "0")}`;

  const managerResults = [];

  const totals = {
    totalHours: 0,
    paid: 0,
    unpaid: 0,
    invoiced: 0,
    outstanding: 0,
  };

  const trendTotals = {};

  for (let currentMonth = 1; currentMonth <= month; currentMonth++) {
    trendTotals[currentMonth] = {
      month: currentMonth,
      year,
      totalHours: 0,
      paid: 0,
      unpaid: 0,
      invoiced: 0,
      outstanding: 0,
    };
  }

  // ---------------------------------------------------------
  // PROCESS EVERY ENABLED MANAGER
  // ---------------------------------------------------------

  managers.forEach((manager, index) => {
    const managerLabel = manager.managerName || manager.managerId;

    progress(`Processing ${managerLabel} (${index + 1}/${managers.length})`);

    const spreadsheet = manager.spreadsheet;

    if (!spreadsheet) {
      throw new Error(
        `${managerLabel}: operational spreadsheet is unavailable.`,
      );
    }

    // Read and validate the manager's monthly billing data.
    const billingByMonth = getOrganizationMonthlyBillingData_(
      spreadsheet,
      year,
      managerLabel,
    );

    // Read and validate the monthly hours source as well.
    // This preserves the required source-data completeness check.
    const monthlyHoursByMonth = getOrganizationMonthlyHoursData_(
      spreadsheet,
      year,
      managerLabel,
    );

    // Missing billing records contribute zero billing metrics.
    // Total hours can still come from Monthly Hours Log.
    const selectedBilling = billingByMonth[month] || null;

    const managerOverview = {
      totalHours:
        selectedBilling?.totalHours ?? monthlyHoursByMonth[month] ?? 0,

      paid: selectedBilling?.paidHours ?? 0,
      unpaid: selectedBilling?.unpaidHours ?? 0,
      invoiced: selectedBilling?.invoicedHours ?? 0,
      outstanding: selectedBilling?.outstandingHours ?? 0,
    };

    Object.keys(totals).forEach((key) => {
      totals[key] += managerOverview[key];
    });

    managerResults.push({
      managerId: manager.managerId,
      managerName: manager.managerName,
      overview: managerOverview,
    });

    // -------------------------------------------------------
    // AGGREGATE MONTHLY TRENDS
    // -------------------------------------------------------

    for (let currentMonth = 1; currentMonth <= month; currentMonth++) {
      const billing = billingByMonth[currentMonth] || null;
      const trend = trendTotals[currentMonth];

      // Preserve hours from Monthly Hours Log even when
      // this manager has no Billing Analytics record.
      trend.totalHours +=
        billing?.totalHours ?? monthlyHoursByMonth[currentMonth] ?? 0;

      // Missing billing records contribute zero billing metrics.
      if (!billing) continue;

      trend.paid += billing.paidHours;
      trend.unpaid += billing.unpaidHours;
      trend.invoiced += billing.invoicedHours;

      trend.outstanding += billing.outstandingHours;
    }
  });

  // ---------------------------------------------------------
  // CALCULATE ORGANIZATION-WIDE PERCENTAGES
  // ---------------------------------------------------------

  const calculateRate = (numerator, denominator) => {
    return denominator > 0
      ? numerator / denominator
      : 0;
  };

  const overview = {
    ...totals,

    collectionRate: calculateRate(
      totals.paid,
      totals.totalHours,
    ),

    unpaidRate: calculateRate(
      totals.unpaid,
      totals.totalHours,
    ),

    invoicedRate: calculateRate(
      totals.invoiced,
      totals.totalHours,
    ),
  };

  // ---------------------------------------------------------
  // PREPARE MONTHLY TRENDS
  // ---------------------------------------------------------

  const trends = Object.values(trendTotals).map((trend) => ({
    ...trend,

    collectionRate: calculateRate(
      trend.paid,
      trend.totalHours,
    ),

    unpaidRate: calculateRate(
      trend.unpaid,
      trend.totalHours,
    ),

    invoicedRate: calculateRate(
      trend.invoiced,
      trend.totalHours,
    ),
  }));

  // ---------------------------------------------------------
  // FINAL ORGANIZATION REPORT DATA
  // ---------------------------------------------------------

  progress("Preparing organization monthly report");

  return {
    reportType: "Monthly",
    reportScope: "Organization",

    generatedAt: new Date().toISOString(),
    timezone,

    reportPeriod: {
      month,
      year,
      monthKey,

      monthName: Utilities.formatDate(
        new Date(year, month - 1, 1),
        timezone,
        "MMMM",
      ),

      startDate: new Date(year, month - 1, 1),
      endDate: new Date(year, month, 0),
    },

    overview,

    trends,

    managerCount: managers.length,

    includedManagers: managerResults.map((manager) => ({
      managerId: manager.managerId,
      managerName: manager.managerName,
    })),

    managerBreakdown: managerResults,

    sources: {
      billingAnalytics: "Billing Analytics",
      monthlyHours: "Monthly Hours Log",
    },
  };
}

/**
 * Reads monthly Billing Analytics for one manager.
 *
 * Validates populated monthly records and rejects malformed data.
 * A missing month is not an error.
 */
function getOrganizationMonthlyBillingData_(
  spreadsheet,
  year,
  managerLabel,
) {
  const sheet = spreadsheet.getSheetByName("Billing Analytics");

  if (!sheet) {
    throw new Error(
      `${managerLabel}: sheet "Billing Analytics" was not found.`,
    );
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return {};
  }

  const values = sheet
    .getRange(2, 1, lastRow - 1, 9)
    .getValues();

  const result = {};

  values.forEach((row, index) => {
    const rawDate = row[0];

    if (
      rawDate === "" ||
      rawDate === null ||
      rawDate === undefined
    ) {
      return;
    }

    const date = getYearlyReportMonthDate_(rawDate);

    if (!date) {
      throw new Error(
        `${managerLabel}: invalid month in Billing Analytics row ${index + 2}.`,
      );
    }

    if (date.getFullYear() !== year) {
      return;
    }

    const month = date.getMonth() + 1;

    if (result[month]) {
      throw new Error(
        `${managerLabel}: duplicate Billing Analytics record for ${year}-${String(month).padStart(2, "0")}.`,
      );
    }

    const metricNames = [
      "Total Hours",
      "Paid Hours",
      "Unpaid Hours",
      "Invoiced Hours",
      "Outstanding Hours",
      "Collection Rate",
      "Unpaid Rate",
      "Invoiced Rate",
    ];

    const metrics = row.slice(1, 9);

    const parsed = metrics.map((value, metricIndex) => {
      if (
        value === "" ||
        value === null ||
        value === undefined
      ) {
        throw new Error(
          `${managerLabel}: missing ${metricNames[metricIndex]} in Billing Analytics row ${index + 2}.`,
        );
      }

      const number = Number(value);

      if (!Number.isFinite(number)) {
        throw new Error(
          `${managerLabel}: invalid ${metricNames[metricIndex]} in Billing Analytics row ${index + 2}.`,
        );
      }

      return number;
    });

    result[month] = {
      totalHours: parsed[0],
      paidHours: parsed[1],
      unpaidHours: parsed[2],
      invoicedHours: parsed[3],
      outstandingHours: parsed[4],
      collectionRate: parsed[5],
      unpaidRate: parsed[6],
      invoicedRate: parsed[7],
    };
  });

  return result;
}

/**
 * Reads and validates the manager's Monthly Hours Log.
 *
 * The organization billing aggregation uses Billing Analytics as its
 * authoritative source, but this required source must still be readable.
 */
function getOrganizationMonthlyHoursData_(
  spreadsheet,
  year,
  managerLabel,
) {
  const sheet = spreadsheet.getSheetByName("Monthly Hours Log");

  if (!sheet) {
    throw new Error(
      `${managerLabel}: sheet "Monthly Hours Log" was not found.`,
    );
  }

  const lastColumn = sheet.getLastColumn();

  if (lastColumn < 13) {
    throw new Error(
      `${managerLabel}: Monthly Hours Log has no monthly columns.`,
    );
  }

  const width = lastColumn - 12;

  const headers = sheet
    .getRange(1, 13, 1, width)
    .getValues()[0];

  const values = sheet
    .getRange(2, 13, 1, width)
    .getValues()[0];

  const result = {};

  headers.forEach((header, index) => {
    if (
      header === "" ||
      header === null ||
      header === undefined
    ) {
      return;
    }

    const date = getYearlyReportMonthDate_(header);

    if (!date) {
      throw new Error(
        `${managerLabel}: invalid month header in Monthly Hours Log column ${index + 13}.`,
      );
    }

    if (date.getFullYear() !== year) {
      return;
    }

    const month = date.getMonth() + 1;

    if (Object.prototype.hasOwnProperty.call(result, month)) {
      throw new Error(
        `${managerLabel}: duplicate month in Monthly Hours Log for ${year}-${String(month).padStart(2, "0")}.`,
      );
    }

    const rawValue = values[index];

    if (
      rawValue === "" ||
      rawValue === null ||
      rawValue === undefined
    ) {
      result[month] = 0;
      return;
    }

    const number = Number(rawValue);

    if (!Number.isFinite(number)) {
      throw new Error(
        `${managerLabel}: invalid monthly hours value for ${year}-${String(month).padStart(2, "0")}.`,
      );
    }

    result[month] = number;
  });

  return result;
}

function buildOrganizationYearlyReportData_(managers, year, onProgress) {
  const reportYear = Number(year);
  const currentYear = new Date().getFullYear();

  const progress = (stage) => {
    if (typeof onProgress === "function") {
      onProgress(stage);
    }
  };

  if (
    !Number.isInteger(reportYear) ||
    reportYear < 2024 ||
    reportYear > currentYear
  ) {
    throw new Error("Invalid organization annual report year.");
  }

  if (!Array.isArray(managers) || !managers.length) {
    throw new Error("No enabled managers were provided.");
  }

  // Confirm that every manager has all required source sheets.
  validateOrganizationReportSourceSheets_(managers, "yearly");

  const errors = [];
  const managerResults = [];

  const organizationTotals = {
    hours: 0,
    paid: 0,
    owed: 0,
    netHours: 0,
    lifetimeHours: 0,
  };

  const monthlyTotals = Array.from({ length: 12 }, (_, index) => ({
    month: index + 1,
    year: reportYear,
    label: new Date(reportYear, index, 1).toLocaleString("en-US", {
      month: "short",
    }),
    hours: 0,
    billingTotalHours: 0,
    paidHours: 0,
    unpaidHours: 0,
    invoicedHours: 0,
    outstandingHours: 0,
  }));

  const recordedOrganizationMonths = new Set();
  const recordedBillingMonths = new Set();

  const allClients = [];
  const managerTargets = [];

  managers.forEach((manager, index) => {
    const managerLabel = `${manager.managerName} (${manager.managerId})`;

    progress(`Processing ${managerLabel} (${index + 1}/${managers.length})`);

    try {
      const spreadsheet = manager.spreadsheet;

      if (!spreadsheet) {
        throw new Error("Operational spreadsheet is unavailable.");
      }

      const analyticsSheet = spreadsheet.getSheetByName("Other Analytics");
      const monthlyHoursSheet = spreadsheet.getSheetByName("Monthly Hours Log");
      const yearlySummarySheet = spreadsheet.getSheetByName(
        "Log - Yearly Summary",
      );

      if (!analyticsSheet || !monthlyHoursSheet || !yearlySummarySheet) {
        throw new Error("One or more required source sheets are missing.");
      }

      // Annual metrics and lifetime hours.
      const annualData = getOrganizationYearlyAnalyticsData_(
        analyticsSheet,
        reportYear,
        managerLabel,
      );

      organizationTotals.hours += annualData.selectedYear.hours;
      organizationTotals.paid += annualData.selectedYear.paid;
      organizationTotals.owed += annualData.selectedYear.owed;
      organizationTotals.netHours += annualData.selectedYear.netHours;
      organizationTotals.lifetimeHours += annualData.lifetimeHours;

      // Monthly hours and billing.
      const monthlyHours = getOrganizationYearlyMonthlyHours_(
        monthlyHoursSheet,
        reportYear,
        managerLabel,
      );

      const monthlyBilling = getOrganizationMonthlyBillingData_(
        spreadsheet,
        reportYear,
        managerLabel,
      );

      monthlyHours.recordedMonths.forEach((month) => {
        recordedOrganizationMonths.add(month);
      });

      for (let month = 1; month <= 12; month++) {
        const index = month - 1;

        const hours = monthlyHours.byMonth[month] ?? 0;
        const billing = monthlyBilling[month] || null;

        monthlyTotals[index].hours += hours;

        if (billing) {
          recordedBillingMonths.add(month);

          monthlyTotals[index].billingTotalHours += billing.totalHours;
          monthlyTotals[index].paidHours += billing.paidHours;
          monthlyTotals[index].unpaidHours += billing.unpaidHours;
          monthlyTotals[index].invoicedHours += billing.invoicedHours;
          monthlyTotals[index].outstandingHours += billing.outstandingHours;
        }
      }

      // Read every client record, not only this manager's top 10.
      const clients = getOrganizationYearlyClients_(
        yearlySummarySheet,
        reportYear,
        manager,
      );

      allClients.push(...clients);

      // Targets are retained per manager, never added together.
      const target = getYearlyReportTargetMetrics_(analyticsSheet, reportYear);

      if (target) {
        managerTargets.push({
          managerId: manager.managerId,
          managerName: manager.managerName,
          ...target,
        });
      }

      managerResults.push({
        managerId: manager.managerId,
        managerName: manager.managerName,
        annual: annualData.selectedYear,
        lifetimeHours: annualData.lifetimeHours,
        monthlyHours: monthlyHours.byMonth,
      });
    } catch (error) {
      errors.push(`${managerLabel}: ${error.message || String(error)}`);
    }
  });

  // Strict completeness: one manager failure blocks the entire report.
  if (errors.length) {
    throw new Error(
      "Organization annual report could not be completed. " +
        "The following managers could not be processed:\n\n" +
        errors.map((error) => `• ${error}`).join("\n"),
    );
  }

  if (managerResults.length !== managers.length) {
    throw new Error(
      "Organization annual report coverage is incomplete. " +
        "Not every enabled manager was processed.",
    );
  }

  const safeDivide = (numerator, denominator) =>
    denominator ? numerator / denominator : 0;

  // Recalculate organization percentages from consolidated totals.
  const collectionRate = safeDivide(
    organizationTotals.paid,
    organizationTotals.hours,
  );

  const debtExposureRate = safeDivide(
    organizationTotals.owed,
    organizationTotals.hours,
  );

  const netHoursYield = safeDivide(
    organizationTotals.netHours,
    organizationTotals.hours,
  );

  const lifetimeShare = safeDivide(
    organizationTotals.hours,
    organizationTotals.lifetimeHours,
  );

  // Organization-wide year-over-year comparisons.
  const previousYear = reportYear - 1;

  const previousYearTotals = getOrganizationPreviousYearTotals_(
    managers,
    previousYear,
  );

  // Compare only managers with records in BOTH years.
  const comparableManagerIds = new Set(
    previousYearTotals?.includedManagers.map((manager) =>
      String(manager.managerId),
    ) || [],
  );

  const comparableCurrentYearTotals = managerResults
    .filter((manager) => comparableManagerIds.has(String(manager.managerId)))
    .reduce(
      (totals, manager) => ({
        hours: totals.hours + manager.annual.hours,
        paid: totals.paid + manager.annual.paid,
        owed: totals.owed + manager.annual.owed,
        netHours: totals.netHours + manager.annual.netHours,
      }),
      {
        hours: 0,
        paid: 0,
        owed: 0,
        netHours: 0,
      },
    );

  const yearOverYear = {
    // Actual quantity growth
    hours: previousYearTotals
      ? getOrganizationGrowthRate_(
          comparableCurrentYearTotals.hours,
          previousYearTotals.hours,
        )
      : null,

    paid: previousYearTotals
      ? getOrganizationGrowthRate_(
          comparableCurrentYearTotals.paid,
          previousYearTotals.paid,
        )
      : null,

    // Percentage-point differences for rate-based metrics
    owed: previousYearTotals
      ? safeDivide(
          comparableCurrentYearTotals.owed,
          comparableCurrentYearTotals.hours,
        ) - safeDivide(previousYearTotals.owed, previousYearTotals.hours)
      : null,

    netHours: previousYearTotals
      ? safeDivide(
          comparableCurrentYearTotals.netHours,
          comparableCurrentYearTotals.hours,
        ) - safeDivide(previousYearTotals.netHours, previousYearTotals.hours)
      : null,
  };

  const previousYearCoverage = {
    year: previousYear,
    managerCount: previousYearTotals?.managerCount ?? 0,
    includedManagers: previousYearTotals?.includedManagers ?? [],
    missingManagers:
      previousYearTotals?.missingManagers ??
      managers.map(
        (manager) => `${manager.managerName} (${manager.managerId})`,
      ),
    isComplete: previousYearTotals?.isComplete ?? false,
  };

  // Recalculate monthly percentages after consolidation.
  const monthly = monthlyTotals.map((item) => {
    const hasBillingRecord = recordedBillingMonths.has(item.month);
    const hasBillingHours = item.billingTotalHours > 0;

    return {
      ...item,

      // Use Billing Analytics hours for billing percentages.
      // Keep Monthly Hours Log hours for the monthly-hours chart.
      collectionRate:
        hasBillingRecord && hasBillingHours
          ? item.paidHours / item.billingTotalHours
          : null,

      unpaidRate:
        hasBillingRecord && hasBillingHours
          ? item.unpaidHours / item.billingTotalHours
          : null,

      invoicedRate:
        hasBillingRecord && hasBillingHours
          ? item.invoicedHours / item.billingTotalHours
          : null,
    };
  });

  // Global ranking across every manager's client records.
  const topClients = allClients
    .sort((a, b) => {
      if (b.owed !== a.owed) return b.owed - a.owed;
      return b.hours - a.hours;
    })
    .slice(0, 10)
    .map((client, index) => ({
      ...client,
      rank: index + 1,
    }));

  const annual = {
    year: reportYear,
    hours: organizationTotals.hours,
    paid: organizationTotals.paid,
    owed: organizationTotals.owed,
    netHours: organizationTotals.netHours,
    lifetimeShare,
    collectionRate,
    debtExposureRate,
    netHoursYield,
    yearOverYear,
    monthlyAverage: getOrganizationMonthlyAverage_(
      monthly,
      recordedOrganizationMonths,
    ),
  };

  progress("Preparing consolidated yearly report");

  return {
    reportType: "Yearly",
    reportScope: "Organization",
    year: reportYear,
    generatedAt: new Date().toISOString(),
    timezone: Session.getScriptTimeZone(),

    annual,
    monthly,
    clients: topClients,
    previousYearCoverage,

    target: null,
    managerTargets,

    managerCount: managerResults.length,
    includedManagers: managerResults.map((manager) => ({
      managerId: manager.managerId,
      managerName: manager.managerName,
    })),

    managerBreakdown: managerResults,

    sources: {
      annualAnalytics: "Other Analytics",
      monthlyHours: "Monthly Hours Log",
      monthlyBilling: "Billing Analytics",
      clientSummary: "Log - Yearly Summary",
    },
  };
}

function getOrganizationYearlyAnalyticsData_(sheet, year, managerLabel) {
  if (!sheet) {
    throw new Error(`${managerLabel}: Other Analytics sheet is missing.`);
  }

  const headers = sheet.getRange(4, 1, 1, 9).getDisplayValues()[0];
  const expectedHeaders = [
    "Net Yr",
    "Hours",
    "Net Paid",
    "Net Owed",
    "Net Hrs",
    "% of Lifetime Vol",
    "Collection Rate",
    "Debt Exposure Rate",
    "Net Hours Yield",
  ];

  expectedHeaders.forEach((expected, index) => {
    if (String(headers[index] || "").trim() !== expected) {
      throw new Error(
        `${managerLabel}: Other Analytics has an unexpected header in column ${index + 1}. Expected "${expected}".`,
      );
    }
  });

  const lastRow = sheet.getLastRow();
  const rows =
    lastRow >= 5 ? sheet.getRange(5, 1, lastRow - 4, 9).getValues() : [];

  const seenYears = new Set();
  let lifetimeHours = 0;
  let selectedYear = null;

  rows.forEach((row, index) => {
    const rawYear = row[0];

    if (rawYear === "" || rawYear === null) return;

    const recordYear = Number(rawYear);

    if (!Number.isInteger(recordYear) || recordYear < 1900) {
      throw new Error(
        `${managerLabel}: Invalid annual year in Other Analytics row ${index + 5}.`,
      );
    }

    if (seenYears.has(recordYear)) {
      throw new Error(
        `${managerLabel}: Duplicate annual record for ${recordYear} in Other Analytics.`,
      );
    }

    seenYears.add(recordYear);

    const hours = getOrganizationStrictNumber_(
      row[1],
      `${managerLabel}: Hours for ${recordYear}`,
    );

    const paid = getOrganizationStrictNumber_(
      row[2],
      `${managerLabel}: Net Paid for ${recordYear}`,
    );

    const owed = getOrganizationStrictNumber_(
      row[3],
      `${managerLabel}: Net Owed for ${recordYear}`,
    );

    const netHours = getOrganizationStrictNumber_(
      row[4],
      `${managerLabel}: Net Hrs for ${recordYear}`,
    );

    if (hours < 0 || paid < 0 || owed < 0) {
      throw new Error(
        `${managerLabel}: Negative annual hours found for ${recordYear}.`,
      );
    }

    lifetimeHours += hours;

    if (recordYear === Number(year)) {
      selectedYear = {
        year: recordYear,
        hours,
        paid,
        owed,
        netHours,
      };
    }
  });

  return {
    hasSelectedYear: Boolean(selectedYear),
    selectedYear: selectedYear || {
      year: Number(year),
      hours: 0,
      paid: 0,
      owed: 0,
      netHours: 0,
    },
    lifetimeHours,
  };
}

function getOrganizationStrictNumber_(value, label) {
  if (value === "" || value === null || typeof value === "boolean") {
    throw new Error(`${label} is blank or invalid.`);
  }

  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new Error(`${label} is not a valid number.`);
  }

  return number;
}

function getOrganizationYearlyClients_(sheet, year, manager) {
  const managerLabel = `${manager.managerName} (${manager.managerId})`;

  if (!sheet) {
    throw new Error(`${managerLabel}: Log - Yearly Summary is missing.`);
  }

  const lastColumn = sheet.getLastColumn();
  const lastRow = sheet.getLastRow();

  if (lastColumn < 2) {
    throw new Error(
      `${managerLabel}: Log - Yearly Summary has an invalid structure.`,
    );
  }

  const headers = sheet
    .getRange(1, 1, 1, lastColumn)
    .getDisplayValues()[0]
    .map((value) => String(value || "").trim());

  const paidHeader = `Paid ${year}`;
  const owedHeader = `Owed ${year}`;

  const paidIndex = headers.indexOf(paidHeader);
  const owedIndex = headers.indexOf(owedHeader);

  // No data for the selected year: skip this manager's client breakdown.
  if (paidIndex === -1 || owedIndex === -1) {
    console.warn(
      `[ORG YEARLY] Skipping client breakdown for ${managerLabel}: no data for ${year}.`,
    );

    return [];
  }

  if (lastRow < 4) return [];

  const rows = sheet.getRange(4, 1, lastRow - 3, lastColumn).getValues();

  const clients = [];

  rows.forEach((row, index) => {
    const clientName = String(row[0] || "").trim();

    if (!clientName) return;

    const rawPaid = row[paidIndex];
    const rawOwed = row[owedIndex];

    if (
      (rawPaid === "" || rawPaid === null) &&
      (rawOwed === "" || rawOwed === null)
    ) {
      return;
    }

    const paid =
      rawPaid === "" || rawPaid === null
        ? 0
        : getOrganizationStrictNumber_(
            rawPaid,
            `${managerLabel}: Paid ${year} for "${clientName}" at row ${index + 2}`,
          );

    const owed =
      rawOwed === "" || rawOwed === null
        ? 0
        : getOrganizationStrictNumber_(
            rawOwed,
            `${managerLabel}: Owed ${year} for "${clientName}" at row ${index + 2}`,
          );

    clients.push({
      name: clientName,
      managerId: manager.managerId,
      managerName: manager.managerName,
      paid,
      owed,
      netHours: paid - owed,
      hours: paid + owed,
    });
  });

  return clients;
}

function getOrganizationPreviousYearTotals_(managers, year) {
  const totals = {
    hours: 0,
    paid: 0,
    owed: 0,
    netHours: 0,
  };

  const includedManagers = [];
  const missingManagers = [];

  managers.forEach((manager) => {
    const managerLabel = `${manager.managerName} (${manager.managerId})`;

    const sheet = manager.spreadsheet.getSheetByName("Other Analytics");

    if (!sheet) {
      throw new Error(
        `${managerLabel}: Other Analytics sheet is missing while checking previous-year data.`,
      );
    }

    const data = getOrganizationYearlyAnalyticsData_(sheet, year, managerLabel);

    if (!data.hasSelectedYear) {
      missingManagers.push(managerLabel);
      return;
    }

    includedManagers.push({
      managerId: manager.managerId,
      managerName: manager.managerName,
    });

    totals.hours += data.selectedYear.hours;
    totals.paid += data.selectedYear.paid;
    totals.owed += data.selectedYear.owed;
    totals.netHours += data.selectedYear.netHours;
  });

  return includedManagers.length
    ? {
        ...totals,
        managerCount: includedManagers.length,
        includedManagers,
        missingManagers,
        isComplete: missingManagers.length === 0,
      }
    : null;
}

function getOrganizationGrowthRate_(currentValue, previousValue) {
  if (
    !Number.isFinite(currentValue) ||
    !Number.isFinite(previousValue) ||
    previousValue === 0
  ) {
    return null;
  }

  return currentValue / previousValue - 1;
}

function getOrganizationMonthlyAverage_(monthly, recordedMonths) {
  if (!Array.isArray(monthly) || !recordedMonths || !recordedMonths.size) {
    return null;
  }

  let total = 0;
  let count = 0;

  recordedMonths.forEach((month) => {
    const monthNumber = Number(month);

    if (!Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > 12) {
      return;
    }

    const monthData = monthly[monthNumber - 1];
    const hours = Number(monthData?.hours);

    if (!Number.isFinite(hours)) {
      return;
    }

    total += hours;
    count++;
  });

  return count ? total / count : null;
}

function getOrganizationYearlyMonthlyHours_(sheet, year, managerLabel) {
  if (!sheet) {
    throw new Error(`${managerLabel}: Monthly Hours Log is missing.`);
  }

  const lastColumn = sheet.getLastColumn();

  if (lastColumn < 13) {
    throw new Error(
      `${managerLabel}: Monthly Hours Log does not contain the expected month columns beginning at M.`,
    );
  }

  const columnCount = lastColumn - 12;
  const headers = sheet.getRange(1, 13, 1, columnCount).getValues()[0];
  const values = sheet.getRange(2, 13, 1, columnCount).getValues()[0];

  const byMonth = {};
  const recordedMonths = [];
  const seenMonths = new Set();

  headers.forEach((header, index) => {
    if (header === "" || header === null) return;

    const parsedDate = getYearlyReportMonthDate_(header);

    if (!parsedDate || !Number.isFinite(parsedDate.getTime())) {
      throw new Error(
        `${managerLabel}: Invalid month header in Monthly Hours Log column ${index + 13}.`,
      );
    }

    if (parsedDate.getFullYear() !== Number(year)) return;

    const month = parsedDate.getMonth() + 1;

    if (seenMonths.has(month)) {
      throw new Error(
        `${managerLabel}: Duplicate ${year}-${String(month).padStart(2, "0")} entry in Monthly Hours Log.`,
      );
    }

    seenMonths.add(month);

    const rawValue = values[index];

    // A blank month is not included in the monthly average.
    if (rawValue === "" || rawValue === null) {
      byMonth[month] = 0;
      return;
    }

    const hours = getOrganizationStrictNumber_(
      rawValue,
      `${managerLabel}: Monthly Hours Log ${year}-${String(month).padStart(2, "0")}`,
    );

    if (hours < 0) {
      throw new Error(
        `${managerLabel}: Negative monthly hours found for ${year}-${String(month).padStart(2, "0")}.`,
      );
    }

    byMonth[month] = hours;
    recordedMonths.push(month);
  });

  return {
    byMonth,
    recordedMonths,
  };
}

function getYearlyReportAnnualMetrics_(sheet, year) {
  const lastRow = sheet.getLastRow();

  if (lastRow < 5) {
    throw new Error("No annual analytics data is available.");
  }

  const headers = sheet
    .getRange(4, 1, 1, 14)
    .getDisplayValues()[0]
    .map((value) => String(value).trim());

  const values = sheet.getRange(5, 1, lastRow - 4, 14).getValues();

  const matchingRows = values.filter(
    (item) => Number(item[0]) === Number(year),
  );

  if (!matchingRows.length) {
    throw new Error(`No annual analytics record found for ${year}.`);
  }

  if (matchingRows.length > 1) {
    throw new Error(`Other Analytics contains duplicate records for ${year}.`);
  }

  const row = matchingRows[0];

  const requiredHeaders = [
    "Hours",
    "Net Paid",
    "Net Owed",
    "Net Hrs",
    "Collection Rate",
    "Debt Exposure Rate",
    "Net Hours Yield",
  ];

  requiredHeaders.forEach((header) => {
    if (!headers.includes(header)) {
      throw new Error(
        `Other Analytics is missing the required "${header}" column.`,
      );
    }
  });

  const getValue = (header) => {
    const index = headers.indexOf(header);
    return row[index];
  };

  const toNumber = (value, label, required = false) => {
    if (value === "" || value === null || value === undefined) {
      if (required) {
        throw new Error(
          `Other Analytics contains a blank ${label} value for ${year}.`,
        );
      }

      return null;
    }

    const number = getYearlyReportNullableNumber_(value);

    if (number === null) {
      throw new Error(
        `Other Analytics contains an invalid ${label} value for ${year}.`,
      );
    }

    return number;
  };

  return {
    year,

    hours: toNumber(getValue("Hours"), "Hours", true),
    paid: toNumber(getValue("Net Paid"), "Net Paid", true),
    owed: toNumber(getValue("Net Owed"), "Net Owed", true),
    netHours: toNumber(getValue("Net Hrs"), "Net Hrs", true),

    lifetimeShare: toNumber(getValue("% of Lifetime Vol"), "Lifetime Share"),
    collectionRate: toNumber(getValue("Collection Rate"), "Collection Rate"),
    debtExposureRate: toNumber(
      getValue("Debt Exposure Rate"),
      "Debt Exposure Rate",
    ),
    netHoursYield: toNumber(getValue("Net Hours Yield"), "Net Hours Yield"),

    yearOverYear: {
      hours: toNumber(getValue("Hours vs Last Year"), "Hours vs Last Year"),
      paid: toNumber(getValue("Paid vs Last Year"), "Paid vs Last Year"),
      owed: toNumber(getValue("Owed vs Last Year"), "Owed vs Last Year"),
      netHours: toNumber(
        getValue("Net Hours vs Last Year"),
        "Net Hours vs Last Year",
      ),
    },

    monthlyAverage: toNumber(
      getValue("Monthly Average Hours"),
      "Monthly Average Hours",
    ),
  };
}

function getYearlyReportMonthlyHours_(sheet, year) {
  const lastColumn = sheet.getLastColumn();

  if (lastColumn < 13) {
    throw new Error(
      "Monthly Hours Log is missing the expected monthly data columns starting at column M.",
    );
  }

  const width = lastColumn - 12;

  const headers = sheet.getRange(1, 13, 1, width).getValues()[0];
  const totals = sheet.getRange(2, 13, 1, width).getValues()[0];

  const result = {};

  headers.forEach((header, index) => {
    // Ignore genuinely empty header cells.
    if (header === "" || header === null || header === undefined) {
      return;
    }

    const monthDate = getYearlyReportMonthDate_(header);

    if (!monthDate) {
      throw new Error(
        `Monthly Hours Log contains an invalid month header in column ${index + 13}.`,
      );
    }

    if (monthDate.getFullYear() !== Number(year)) {
      return;
    }

    const month = monthDate.getMonth() + 1;

    if (Object.prototype.hasOwnProperty.call(result, month)) {
      throw new Error(
        `Monthly Hours Log contains duplicate records for ${year}-${String(month).padStart(2, "0")}.`,
      );
    }

    const rawHours = totals[index];

    // Preserve blank monthly totals as zero.
    if (rawHours === "" || rawHours === null || rawHours === undefined) {
      result[month] = 0;
      return;
    }

    const hours = getYearlyReportNullableNumber_(rawHours);

    if (hours === null) {
      throw new Error(
        `Monthly Hours Log contains an invalid hours value for ${year}-${String(month).padStart(2, "0")}.`,
      );
    }

    result[month] = hours;
  });

  return result;
}

function getYearlyReportMonthlyBilling_(sheet, year) {
  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return {};
  }

  const values = sheet.getRange(2, 1, lastRow - 1, 9).getValues();

  const result = {};

  values.forEach((row, index) => {
    const rawDate = row[0];

    if (rawDate === "" || rawDate === null || rawDate === undefined) {
      return;
    }

    const monthDate = getYearlyReportMonthDate_(rawDate);

    if (!monthDate) {
      throw new Error(
        `Billing Analytics contains an invalid month at row ${index + 2}.`,
      );
    }

    if (monthDate.getFullYear() !== Number(year)) {
      return;
    }

    const month = monthDate.getMonth() + 1;

    if (result[month]) {
      throw new Error(
        `Billing Analytics contains duplicate records for ${year}-${String(month).padStart(2, "0")}.`,
      );
    }

    const getNumber = (value, columnName) => {
      const number = getYearlyReportNullableNumber_(value);

      if (number === null) {
        throw new Error(
          `Billing Analytics has an invalid ${columnName} value at row ${index + 2}.`,
        );
      }

      return number;
    };

    const getOptionalNumber = (value, columnName) => {
      if (value === "" || value === null || value === undefined) {
        return null;
      }

      const number = getYearlyReportNullableNumber_(value);

      if (number === null) {
        throw new Error(
          `Billing Analytics has an invalid ${columnName} value at row ${index + 2}.`,
        );
      }

      return number;
    };

    result[month] = {
      totalHours: getNumber(row[1], "total hours"),
      paidHours: getNumber(row[2], "paid hours"),
      unpaidHours: getNumber(row[3], "unpaid hours"),
      invoicedHours: getNumber(row[4], "invoiced hours"),
      outstandingHours: getNumber(row[5], "outstanding hours"),

      collectionRate: getOptionalNumber(row[6], "collection rate"),
      unpaidRate: getOptionalNumber(row[7], "unpaid rate"),
      invoicedRate: getOptionalNumber(row[8], "invoiced rate"),
    };
  });

  return result;
}

function getYearlyReportTopClients_(spreadsheet, year, onProgress) {
  const sheet = spreadsheet.getSheetByName("Log - Yearly Summary");

  if (!sheet) {
    throw new Error('Sheet "Log - Yearly Summary" was not found.');
  }

  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();

  if (lastColumn < 2) {
    throw new Error(
      'Sheet "Log - Yearly Summary" is missing the yearly billing columns.',
    );
  }

  if (lastRow < 4) {
    return [];
  }

  const headers = sheet
    .getRange(1, 2, 1, lastColumn - 1)
    .getDisplayValues()[0]
    .map((value) => String(value).trim());

  const paidIndex = headers.indexOf(`Paid ${year}`);
  const owedIndex = headers.indexOf(`Owed ${year}`);

  if (paidIndex === -1 || owedIndex === -1) {
    throw new Error(`Yearly Paid/Owed columns for ${year} were not found.`);
  }

  onProgress?.("Reading yearly client summary");

  const rowCount = lastRow - 3;

  const names = sheet.getRange(4, 1, rowCount, 1).getValues();

  const paidValues = sheet.getRange(4, paidIndex + 2, rowCount, 1).getValues();

  const owedValues = sheet.getRange(4, owedIndex + 2, rowCount, 1).getValues();

  const clients = [];

  for (let i = 0; i < rowCount; i++) {
    const name = String(names[i][0] || "").trim();

    if (!name) continue;

    const paidValue = paidValues[i][0];
    const owedValue = owedValues[i][0];

    // Match the FILTER formula: either Paid or Owed must be nonblank.
    if (
      (paidValue === "" || paidValue === null) &&
      (owedValue === "" || owedValue === null)
    ) {
      continue;
    }

    const paid =
      paidValue === "" || paidValue === null || paidValue === undefined
        ? 0
        : getYearlyReportNullableNumber_(paidValue);

    const owed =
      owedValue === "" || owedValue === null || owedValue === undefined
        ? 0
        : getYearlyReportNullableNumber_(owedValue);

    if (paid === null) {
      throw new Error(
        `Log - Yearly Summary contains an invalid Paid ${year} value at row ${i + 4}.`,
      );
    }

    if (owed === null) {
      throw new Error(
        `Log - Yearly Summary contains an invalid Owed ${year} value at row ${i + 4}.`,
      );
    }

    clients.push({
      name,
      client: name,
      paid,
      owed,
      hours: paid + owed,
      netHours: paid - owed,
    });
  }

  onProgress?.("Ranking yearly client exposure");

  return clients
    .sort((a, b) => {
      if (b.owed !== a.owed) return b.owed - a.owed;
      return b.hours - a.hours;
    })
    .slice(0, 10)
    .map((client, index) => ({
      rank: index + 1,
      ...client,
    }));
}

function getYearlyReportTargetMetrics_(sheet, year) {
  const values = sheet.getRange("P1:Y5").getValues();

  const inputHeaders = values[0].map((value) => String(value).trim());

  const inputData = values[1];

  const calculatedHeaders = values[3].map((value) => String(value).trim());

  const calculatedData = values[4];

  const getInput = (header) => {
    const index = inputHeaders.indexOf(header);

    return index === -1 ? null : inputData[index];
  };

  const getCalculated = (header) => {
    const index = calculatedHeaders.indexOf(header);

    return index === -1 ? null : calculatedData[index];
  };

  const toNumber = (value) => {
    if (value === "" || value === null || value === undefined) {
      return null;
    }

    const number = Number(value);

    return Number.isFinite(number) ? number : null;
  };

  const targetYearIndex = inputHeaders.indexOf("Target Year");

  // Target metrics are optional if the target section is not configured.
  if (targetYearIndex === -1) {
    return null;
  }

  const rawTargetYear = inputData[targetYearIndex];

  // No configured target year means no target metrics.
  if (
    rawTargetYear === "" ||
    rawTargetYear === null ||
    rawTargetYear === undefined
  ) {
    return null;
  }

  const targetYear = toNumber(rawTargetYear);

  if (targetYear === null || !Number.isInteger(targetYear)) {
    throw new Error("Yearly target metrics contain an invalid Target Year.");
  }

  // Do not display target metrics configured for another year.
  if (targetYear !== Number(year)) {
    return null;
  }

  const getRequiredMetric = (value, label) => {
    if (value === "" || value === null || value === undefined) {
      throw new Error(
        `Yearly target metrics contain a blank ${label} value for ${year}.`,
      );
    }

    const number = toNumber(value);

    if (number === null) {
      throw new Error(
        `Yearly target metrics contain an invalid ${label} value for ${year}.`,
      );
    }

    return number;
  };

  return {
    targetYear,

    ytdHours: getRequiredMetric(getInput("YTD Hours"), "YTD Hours"),
    annualTarget: getRequiredMetric(getInput("Annual Target"), "Annual Target"),
    projectedAnnualHours: getRequiredMetric(
      getInput("Projected Annual Hours"),
      "Projected Annual Hours",
    ),

    ytdTarget: getRequiredMetric(getCalculated("YTD Target"), "YTD Target"),
    ytdProgress: getRequiredMetric(
      getCalculated("YTD Progress"),
      "YTD Progress",
    ),
    annualProgress: getRequiredMetric(
      getCalculated("Annual Progress"),
      "Annual Progress",
    ),
    projectedAnnualProgress: getRequiredMetric(
      getCalculated("Projected Annual Progress"),
      "Projected Annual Progress",
    ),
  };
}

function getYearlyReportMonthDate_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return new Date(value.getFullYear(), value.getMonth(), 1);
  }

  const text = String(value ?? "").trim();

  if (!text) {
    return null;
  }

  // Supports yyyy-MM, yyyy-M, yyyy-MM-dd, and yyyy-M-d.
  const match = text.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/);

  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = match[3] === undefined ? null : Number(match[3]);

    if (month < 1 || month > 12) {
      return null;
    }

    if (day !== null) {
      const daysInMonth = new Date(year, month, 0).getDate();

      if (day < 1 || day > daysInMonth) {
        return null;
      }
    }

    return new Date(year, month - 1, 1);
  }

  // Supports month names, e.g. May 2024 or May-2024.
  const parsed = new Date(text);

  if (!isNaN(parsed.getTime())) {
    return new Date(parsed.getFullYear(), parsed.getMonth(), 1);
  }

  return null;
}

function getYearlyReportNullableNumber_(value) {
  if (value === "" || value === null || value === undefined) {
    return null;
  }

  const number = Number(value);

  return Number.isFinite(number) ? number : null;
}

function createYearlyReportPdfBlob_(reportData, onProgress) {
  if (!reportData || !reportData.annual || !reportData.monthly) {
    throw new Error("Invalid yearly report data.");
  }

  const year = Number(reportData.year);
  const startedAt = Date.now();

  let presentationId = null;

  const logTiming = (stage, stageStartedAt) => {
    console.info(
      `[YEARLY_RENDER] ${stage}: ${(
        (Date.now() - stageStartedAt) /
        1000
      ).toFixed(2)} seconds`,
    );
  };

  try {
    // -------------------------------------------------------
    // 1. CREATE TEMPORARY PRESENTATION
    // -------------------------------------------------------

    let stageStartedAt = Date.now();

    const presentation = Slides.Presentations.create({
      title: `GCB Yearly Report ${year} - Temporary`,
    });

    presentationId = presentation.presentationId;

    if (!presentationId) {
      throw new Error("Failed to create temporary Slides presentation.");
    }

    logTiming("Presentation creation", stageStartedAt);

    // -------------------------------------------------------
    // 2. PREPARE FOUR SLIDES
    // -------------------------------------------------------

    stageStartedAt = Date.now();

    const currentPresentation = Slides.Presentations.get(presentationId);

    const existingSlides = currentPresentation.slides || [];

    if (!existingSlides.length) {
      throw new Error("The temporary presentation has no initial slide.");
    }

    const slide1Id = existingSlides[0].objectId;
    const slide2Id = yearlyNextSlideObjectId_("gcb_slide");
    const slide3Id = yearlyNextSlideObjectId_("gcb_slide");

    const setupRequests = [];

    // Remove any default placeholders from the first slide.
    (existingSlides[0].pageElements || []).forEach((element) => {
      setupRequests.push({
        deleteObject: {
          objectId: element.objectId,
        },
      });
    });

    setupRequests.push(
      {
        createSlide: {
          objectId: slide2Id,
          slideLayoutReference: {
            predefinedLayout: "BLANK",
          },
        },
      },
      {
        createSlide: {
          objectId: slide3Id,
          slideLayoutReference: {
            predefinedLayout: "BLANK",
          },
        },
      },
    );

    Slides.Presentations.batchUpdate(
      {
        requests: setupRequests,
      },
      presentationId,
    );

    logTiming("Slide setup", stageStartedAt);

    // -------------------------------------------------------
    // 3. BUILD LIGHTWEIGHT SLIDE CONTEXTS
    // -------------------------------------------------------

    const slides = [
      yearlyCreateSlideContext_(slide1Id),
      yearlyCreateSlideContext_(slide2Id),
      yearlyCreateSlideContext_(slide3Id),
    ];

    // -------------------------------------------------------
    // 4. BUILD AND SUBMIT PAGE REQUESTS
    // -------------------------------------------------------

    stageStartedAt = Date.now();

    createYearlyReportSlides_(slides, reportData, onProgress, presentationId);

    logTiming("Report slide rendering", stageStartedAt);

    // -------------------------------------------------------
    // 5. EXPORT TO PDF
    // -------------------------------------------------------

    stageStartedAt = Date.now();

    onProgress?.("Converting Slides presentation to PDF");

    const pdfBlob = DriveApp.getFileById(presentationId)
      .getAs(MimeType.PDF)
      .setName(`YearlyReport_${year}_Performance.pdf`);

    if (!pdfBlob || pdfBlob.getBytes().length === 0) {
      throw new Error("PDF conversion returned an empty file.");
    }

    logTiming("PDF conversion", stageStartedAt);

    console.info(
      `[YEARLY_RENDER] PDF size: ${pdfBlob.getBytes().length} bytes`,
    );

    console.info(
      `[YEARLY_RENDER] Total rendering time: ${(
        (Date.now() - startedAt) /
        1000
      ).toFixed(2)} seconds`,
    );

    onProgress?.("PDF conversion completed");

    return pdfBlob;
  } finally {
    // -------------------------------------------------------
    // 6. CLEAN UP TEMPORARY PRESENTATION
    // -------------------------------------------------------

    if (presentationId) {
      const cleanupStartedAt = Date.now();

      try {
        DriveApp.getFileById(presentationId).setTrashed(true);

        logTiming("Temporary presentation cleanup", cleanupStartedAt);
      } catch (cleanupError) {
        console.error(
          `[YEARLY_RENDER] Temporary presentation cleanup failed (${presentationId}):`,
          cleanupError,
        );
      }
    }
  }
}

function createMonthlyReportPdfBlob_(reportData, onProgress) {
  if (!reportData || !reportData.overview || !reportData.trends) {
    throw new Error("Invalid monthly report data.");
  }

  const month = Number(reportData.reportPeriod?.month);
  const year = Number(reportData.reportPeriod?.year);

  if (
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isInteger(year)
  ) {
    throw new Error("Invalid monthly report period.");
  }

  const monthName =
    reportData.reportPeriod.monthName ||
    new Date(year, month - 1, 1).toLocaleString("en-US", {
      month: "long",
    });

  const startedAt = Date.now();
  let presentationId = null;

  const logTiming = (stage, stageStartedAt) => {
    console.info(
      `[MONTHLY_RENDER] ${stage}: ${(
        (Date.now() - stageStartedAt) /
        1000
      ).toFixed(2)} seconds`,
    );
  };

  try {
    // -------------------------------------------------------
    // 1. CREATE TEMPORARY PRESENTATION
    // -------------------------------------------------------

    let stageStartedAt = Date.now();

    const presentation = Slides.Presentations.create({
      title: `GCB Monthly Report ${monthName} ${year} - Temporary`,
    });

    presentationId = presentation.presentationId;

    if (!presentationId) {
      throw new Error("Failed to create temporary Slides presentation.");
    }

    logTiming("Presentation creation", stageStartedAt);

    // -------------------------------------------------------
    // 2. PREPARE REPORT SLIDES
    // -------------------------------------------------------

    stageStartedAt = Date.now();

    const currentPresentation = Slides.Presentations.get(presentationId);
    const existingSlides = currentPresentation.slides || [];

    if (!existingSlides.length) {
      throw new Error("The temporary presentation has no initial slide.");
    }

    const slide1Id = existingSlides[0].objectId;
    const slide2Id = yearlyNextSlideObjectId_("gcb_slide");
    const slide3Id = yearlyNextSlideObjectId_("gcb_slide");

    const setupRequests = [];

    // Remove default placeholders from the first slide.
    (existingSlides[0].pageElements || []).forEach((element) => {
      setupRequests.push({
        deleteObject: {
          objectId: element.objectId,
        },
      });
    });

    setupRequests.push(
      {
        createSlide: {
          objectId: slide2Id,
          slideLayoutReference: {
            predefinedLayout: "BLANK",
          },
        },
      },
      {
        createSlide: {
          objectId: slide3Id,
          slideLayoutReference: {
            predefinedLayout: "BLANK",
          },
        },
      },
    );

    Slides.Presentations.batchUpdate(
      {
        requests: setupRequests,
      },
      presentationId,
    );

    logTiming("Slide setup", stageStartedAt);

    // -------------------------------------------------------
    // 3. BUILD LIGHTWEIGHT SLIDE CONTEXTS
    // -------------------------------------------------------

    const slides = [
      yearlyCreateSlideContext_(slide1Id),
      yearlyCreateSlideContext_(slide2Id),
      yearlyCreateSlideContext_(slide3Id),
    ];

    // -------------------------------------------------------
    // 4. BUILD AND SUBMIT MONTHLY PAGE REQUESTS
    // -------------------------------------------------------

    stageStartedAt = Date.now();

    createMonthlyReportSlides_(slides, reportData, onProgress, presentationId);

    logTiming(`All ${slides.length} slide renderers`, stageStartedAt);

    // -------------------------------------------------------
    // 5. EXPORT TO PDF
    // -------------------------------------------------------

    stageStartedAt = Date.now();

    onProgress?.("Converting Slides presentation to PDF");

    const pdfBlob = DriveApp.getFileById(presentationId)
      .getAs(MimeType.PDF)
      .setName(
        `MonthlyReport_${year}-${String(month).padStart(2, "0")}_Performance.pdf`,
      );

    if (!pdfBlob || pdfBlob.getBytes().length === 0) {
      throw new Error("PDF conversion returned an empty file.");
    }

    logTiming("PDF conversion", stageStartedAt);

    console.info(
      `[MONTHLY_RENDER] PDF size: ${pdfBlob.getBytes().length} bytes`,
    );

    console.info(
      `[MONTHLY_RENDER] Total rendering time: ${(
        (Date.now() - startedAt) /
        1000
      ).toFixed(2)} seconds`,
    );

    onProgress?.("PDF conversion completed");

    return pdfBlob;
  } finally {
    // -------------------------------------------------------
    // 6. CLEAN UP TEMPORARY PRESENTATION
    // -------------------------------------------------------

    if (presentationId) {
      const cleanupStartedAt = Date.now();

      try {
        DriveApp.getFileById(presentationId).setTrashed(true);

        logTiming("Temporary presentation cleanup", cleanupStartedAt);
      } catch (cleanupError) {
        console.error(
          `[MONTHLY_RENDER] Temporary presentation cleanup failed (${presentationId}):`,
          cleanupError,
        );
      }
    }
  }
}

function createOrganizationReportPdfBlob_(reportData, reportType, onProgress) {
  const isMonthly = reportType === "Monthly";
  const isYearly = reportType === "Yearly";

  if (!isMonthly && !isYearly) {
    throw new Error("Invalid organization report type.");
  }

  if (!reportData || reportData.reportScope !== "Organization") {
    throw new Error("Invalid organization report data.");
  }

  if (
    isMonthly &&
    (!reportData.overview || !Array.isArray(reportData.trends))
  ) {
    throw new Error("Invalid organization monthly report data.");
  }

  if (isYearly && (!reportData.annual || !Array.isArray(reportData.monthly))) {
    throw new Error("Invalid organization yearly report data.");
  }

  let periodLabel;
  let fileName;

  if (isMonthly) {
    const month = Number(reportData.reportPeriod?.month);
    const year = Number(reportData.reportPeriod?.year);

    if (
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12 ||
      !Number.isInteger(year)
    ) {
      throw new Error("Invalid organization monthly report period.");
    }

    const monthName =
      reportData.reportPeriod.monthName ||
      new Date(year, month - 1, 1).toLocaleString("en-US", {
        month: "long",
      });

    periodLabel = `${monthName} ${year}`;
    fileName = `Organization_Monthly_Report_${year}-${String(month).padStart(2, "0")}.pdf`;
  } else {
    const year = Number(reportData.year);

    if (!Number.isInteger(year)) {
      throw new Error("Invalid organization yearly report period.");
    }

    periodLabel = String(year);
    fileName = `Organization_Yearly_Report_${year}.pdf`;
  }

  const logPrefix = isMonthly
    ? "ORGANIZATION_MONTHLY_RENDER"
    : "ORGANIZATION_YEARLY_RENDER";

  const startedAt = Date.now();
  let presentationId = null;

  const logTiming = (stage, stageStartedAt) => {
    console.info(
      `[${logPrefix}] ${stage}: ${(
        (Date.now() - stageStartedAt) /
        1000
      ).toFixed(2)} seconds`,
    );
  };

  try {
    // -------------------------------------------------------
    // 1. CREATE TEMPORARY PRESENTATION
    // -------------------------------------------------------

    let stageStartedAt = Date.now();

    const presentation = Slides.Presentations.create({
      title: `GCB Organization ${reportType} Report ${periodLabel} - Temporary`,
    });

    presentationId = presentation.presentationId;

    if (!presentationId) {
      throw new Error("Failed to create temporary Slides presentation.");
    }

    logTiming("Presentation creation", stageStartedAt);

    // -------------------------------------------------------
    // 2. PREPARE THREE SLIDES
    // -------------------------------------------------------

    stageStartedAt = Date.now();

    const currentPresentation = Slides.Presentations.get(presentationId);
    const existingSlides = currentPresentation.slides || [];

    if (!existingSlides.length) {
      throw new Error("The temporary presentation has no initial slide.");
    }

    const slideCount = isMonthly ? 3 : 4;

    const slideIds = [
      existingSlides[0].objectId,
      ...Array.from({ length: slideCount - 1 }, () =>
        yearlyNextSlideObjectId_("gcb_org_slide"),
      ),
    ];

    const setupRequests = [];

    (existingSlides[0].pageElements || []).forEach((element) => {
      setupRequests.push({
        deleteObject: {
          objectId: element.objectId,
        },
      });
    });

    setupRequests.push(
      ...slideIds.slice(1).map((slideId) => ({
        createSlide: {
          objectId: slideId,
          slideLayoutReference: {
            predefinedLayout: "BLANK",
          },
        },
      })),
    );

    Slides.Presentations.batchUpdate(
      { requests: setupRequests },
      presentationId,
    );

    logTiming("Slide setup", stageStartedAt);

    // -------------------------------------------------------
    // 3. BUILD SLIDE CONTEXTS
    // -------------------------------------------------------

    const slides = slideIds.map((slideId) =>
      yearlyCreateSlideContext_(slideId),
    );

    if (slides.length !== slideCount) {
      throw new Error(
        `Expected ${slideCount} organization report slides, but found ${slides.length}.`,
      );
    }

    // -------------------------------------------------------
    // 4. RENDER ORGANIZATION REPORT
    // -------------------------------------------------------

    stageStartedAt = Date.now();

    if (isMonthly) {
      createOrganizationMonthlyReportSlides_(
        slides,
        reportData,
        onProgress,
        presentationId,
      );
    } else {
      createOrganizationYearlyReportSlides_(
        slides,
        reportData,
        onProgress,
        presentationId,
      );
    }

    logTiming("Report slide rendering", stageStartedAt);

    // -------------------------------------------------------
    // 5. EXPORT PDF
    // -------------------------------------------------------

    stageStartedAt = Date.now();

    onProgress?.("Converting organization report to PDF");

    const pdfBlob = DriveApp.getFileById(presentationId)
      .getAs(MimeType.PDF)
      .setName(fileName);

    if (!pdfBlob || pdfBlob.getBytes().length === 0) {
      throw new Error("PDF conversion returned an empty file.");
    }

    logTiming("PDF conversion", stageStartedAt);

    console.info(`[${logPrefix}] PDF size: ${pdfBlob.getBytes().length} bytes`);

    console.info(
      `[${logPrefix}] Total rendering time: ${(
        (Date.now() - startedAt) /
        1000
      ).toFixed(2)} seconds`,
    );

    onProgress?.("Organization PDF conversion completed");

    return pdfBlob;
  } finally {
    // -------------------------------------------------------
    // 6. CLEAN UP TEMPORARY PRESENTATION
    // -------------------------------------------------------

    if (presentationId) {
      const cleanupStartedAt = Date.now();

      try {
        DriveApp.getFileById(presentationId).setTrashed(true);

        logTiming("Temporary presentation cleanup", cleanupStartedAt);
      } catch (cleanupError) {
        console.error(
          `[${logPrefix}] Temporary presentation cleanup failed (${presentationId}):`,
          cleanupError,
        );
      }
    }
  }
}

function createOrganizationMonthlyReportPdfBlob_(reportData, onProgress) {
  return createOrganizationReportPdfBlob_(reportData, "Monthly", onProgress);
}

function createOrganizationYearlyReportPdfBlob_(reportData, onProgress) {
  return createOrganizationReportPdfBlob_(reportData, "Yearly", onProgress);
}

function createOrganizationMonthlyOverviewSlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;
  const o = data.overview;
  const period = data.reportPeriod;

  yearlyAddPageHeader_(
    slide,
    "Organization Monthly Overview",
    `Consolidated billing and hours performance | ${period.monthName} ${period.year}`,
  );

  const cards = [
    ["Total Hours", yearlyFormatNumber_(o.totalHours), s.blue],
    ["Paid Hours", yearlyFormatNumber_(o.paid), s.green],
    ["Unpaid Hours", yearlyFormatNumber_(o.unpaid), s.orange],
    ["Invoiced Hours", yearlyFormatNumber_(o.invoiced), s.navy],
  ];

  cards.forEach((card, index) => {
    yearlyAddKpiCard_(
      slide,
      28 + index * 168,
      112,
      156,
      68,
      card[0],
      card[1],
      card[2],
    );
  });

  // Collection rate
  yearlyAddRect_(slide, 28, 198, 320, 76, s.white, {
    border: s.border,
  });

  yearlyAddText_(slide, "ORGANIZATION COLLECTION RATE", 42, 210, 270, 13, {
    fontSize: 8,
    bold: true,
    color: s.muted,
  });

  yearlyAddText_(
    slide,
    yearlyFormatPercent_(o.collectionRate),
    42,
    230,
    260,
    28,
    { fontSize: 21, bold: true, color: s.green },
  );

  // Debt exposure / unpaid
  yearlyAddRect_(slide, 372, 198, 320, 76, s.white, {
    border: s.border,
  });

  yearlyAddText_(slide, "ORGANIZATION UNPAID RATE", 386, 210, 270, 13, {
    fontSize: 8,
    bold: true,
    color: s.muted,
  });

  yearlyAddText_(slide, yearlyFormatPercent_(o.unpaidRate), 386, 230, 260, 28, {
    fontSize: 21,
    bold: true,
    color: s.orange,
  });

  // Additional billing metrics
  yearlyAddText_(slide, "REPORT COVERAGE", 28, 292, 250, 14, {
    fontSize: 9,
    bold: true,
    color: s.navy,
  });

  const coverage = [
    ["Enabled Managers", String(data.managerCount || 0)],
    ["Included Managers", String(data.includedManagers?.length || 0)],
    ["Outstanding Hours", yearlyFormatNumber_(o.outstanding)],
  ];

  coverage.forEach((item, index) => {
    const x = 28 + index * 224;

    yearlyAddRect_(slide, x, 315, 208, 43, s.white, {
      border: s.border,
    });

    yearlyAddText_(slide, item[0], x + 10, 322, 188, 10, {
      fontSize: 7,
      color: s.muted,
    });

    yearlyAddText_(slide, item[1], x + 10, 336, 188, 16, {
      fontSize: 11,
      bold: true,
      color: s.navy,
    });
  });

  yearlyAddFooter_(slide, 1, period.year);
}

function createOrganizationMonthlyManagersSlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;
  const managers = data.managerBreakdown || [];

  const period = data.reportPeriod;

  yearlyAddPageHeader_(
    slide,
    "Manager Contributions",
    `Monthly hours and billing contributions | ${period.monthName} ${period.year}`,
  );

  const columns = [
    { label: "MANAGER", x: 38, w: 205, align: "left" },
    { label: "HOURS", x: 250, w: 85, align: "right" },
    { label: "PAID", x: 345, w: 85, align: "right" },
    { label: "UNPAID", x: 440, w: 85, align: "right" },
    { label: "INVOICED", x: 535, w: 85, align: "right" },
    { label: "OUTSTANDING", x: 625, w: 65, align: "right" },
  ];

  yearlyAddRect_(slide, 28, 112, 664, 27, s.navy);

  columns.forEach((column) => {
    yearlyAddText_(slide, column.label, column.x, 120, column.w, 11, {
      fontSize: 6,
      bold: true,
      color: s.white,
      align: column.align,
    });
  });

  if (!managers.length) {
    yearlyAddText_(
      slide,
      "No manager contribution records are available.",
      42,
      160,
      620,
      20,
      { fontSize: 10, color: s.muted },
    );
  }

  const availableHeight = 218;
  const rowHeight = managers.length
    ? Math.min(17, availableHeight / managers.length)
    : 17;

  managers.forEach((manager, index) => {
    const y = 139 + index * rowHeight;
    const overview = manager.overview || {};

    if (index % 2 === 0) {
      yearlyAddRect_(slide, 28, y, 664, rowHeight, s.white);
    }

    const values = [
      [
        manager.managerName || manager.managerId || "Unknown manager",
        columns[0],
      ],
      [yearlyFormatNumber_(overview.totalHours), columns[1]],
      [yearlyFormatNumber_(overview.paid), columns[2]],
      [yearlyFormatNumber_(overview.unpaid), columns[3]],
      [yearlyFormatNumber_(overview.invoiced), columns[4]],
      [yearlyFormatNumber_(overview.outstanding), columns[5]],
    ];

    values.forEach(([value, column]) => {
      yearlyAddText_(
        slide,
        value,
        column.x,
        y + Math.max(1, (rowHeight - 10) / 2),
        column.w,
        Math.min(12, rowHeight),
        {
          fontSize: Math.max(4.5, Math.min(7, rowHeight * 0.43)),
          color:
            column.label === "UNPAID" || column.label === "OUTSTANDING"
              ? s.orange
              : s.text,
          bold: column.label === "MANAGER",
          align: column.align,
        },
      );
    });
  });

  yearlyAddText_(
    slide,
    `All ${managers.length} included managers are represented in this breakdown.`,
    32,
    360,
    650,
    12,
    { fontSize: 7, color: s.muted },
  );

  yearlyAddFooter_(slide, 3, period.year);
}

function createOrganizationMonthlyBillingSlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;
  const trends = data.trends || [];
  const overview = data.overview;
  const period = data.reportPeriod;

  yearlyAddPageHeader_(
    slide,
    "Organization Billing Breakdown",
    `Consolidated monthly billing metrics | ${period.monthName} ${period.year}`,
  );

  const metrics = [
    {
      label: "TOTAL HOURS",
      value: overview.totalHours,
      color: s.blue,
    },
    {
      label: "PAID HOURS",
      value: overview.paid,
      color: s.green,
    },
    {
      label: "UNPAID HOURS",
      value: overview.unpaid,
      color: s.orange,
    },
    {
      label: "INVOICED HOURS",
      value: overview.invoiced,
      color: s.navy,
    },
    {
      label: "OUTSTANDING HOURS",
      value: overview.outstanding,
      color: s.red,
    },
  ];

  metrics.forEach((metric, index) => {
    const y = 112 + index * 45;

    yearlyAddText_(slide, metric.label, 36, y + 7, 170, 12, {
      fontSize: 8,
      bold: true,
      color: s.muted,
    });

    yearlyAddRect_(slide, 215, y, 340, 25, s.white, {
      border: s.border,
    });

    const numericValue = Number(metric.value);
    const totalHours = Number(overview.totalHours);

    const ratio =
      Number.isFinite(numericValue) &&
      Number.isFinite(totalHours) &&
      totalHours > 0
        ? Math.min(1, Math.max(0, numericValue / totalHours))
        : 0;

    if (ratio > 0) {
      yearlyAddRect_(slide, 215, y, 340 * ratio, 25, metric.color);
    }

    yearlyAddText_(
      slide,
      yearlyFormatNumber_(metric.value),
      568,
      y + 5,
      120,
      15,
      {
        fontSize: 9,
        bold: true,
        color: s.navy,
        align: "right",
      },
    );
  });

  // Monthly trend summary
  yearlyAddText_(slide, "MONTHLY COLLECTION TREND", 36, 350, 250, 12, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  const latestTrend = trends[trends.length - 1];

  yearlyAddText_(
    slide,
    latestTrend
      ? `${latestTrend.label}: ${yearlyFormatPercent_(latestTrend.collectionRate)} collection rate`
      : "No monthly trend data available.",
    290,
    350,
    398,
    12,
    {
      fontSize: 8,
      color: s.muted,
      align: "right",
    },
  );

  yearlyAddFooter_(slide, 2, period.year);
}

function createOrganizationMonthlyReportSlides_(
  slides,
  reportData,
  onProgress,
  presentationId,
) {
  if (!Array.isArray(slides) || slides.length !== 3) {
    throw new Error(
      "Organization monthly report requires exactly three slides.",
    );
  }

  if (!presentationId) {
    throw new Error("A presentation ID is required for batch rendering.");
  }

  const builders = [
    {
      page: "Organization Monthly Overview",
      build: () =>
        createOrganizationMonthlyOverviewSlide_(slides[0], reportData),
    },
    {
      page: "Organization Monthly Billing Breakdown",
      build: () =>
        createOrganizationMonthlyBillingSlide_(slides[1], reportData),
    },
    {
      page: "Organization Monthly Manager Contributions",
      build: () =>
        createOrganizationMonthlyManagersSlide_(slides[2], reportData),
    },
  ];

  builders.forEach(({ page, build }, index) => {
    try {
      onProgress?.(`Preparing ${page}`);

      build();

      onProgress?.(`Saving ${page}`);

      yearlyFlushSlideRequests_(presentationId, slides[index]);
    } catch (error) {
      throw new Error(`[ORGANIZATION_MONTHLY_PAGE: ${page}] ${error.message}`, {
        cause: error,
      });
    }
  });
}

function createOrganizationYearlyOverviewSlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;
  const a = data.annual || {};
  const yoy = a.yearOverYear || {};

  yearlyAddPageHeader_(
    slide,
    `${data.year} Organization Performance`,
    "Consolidated annual billing and hours performance across enabled managers",
  );

  const cards = [
    ["Total Hours", yearlyFormatNumber_(a.hours), s.blue],
    ["Net Paid", yearlyFormatNumber_(a.paid), s.green],
    ["Net Owed", yearlyFormatNumber_(a.owed), s.orange],
    ["Net Hours", yearlyFormatNumber_(a.netHours), s.navy],
  ];

  cards.forEach((card, index) => {
    yearlyAddKpiCard_(
      slide,
      28 + index * 168,
      108,
      156,
      68,
      card[0],
      card[1],
      card[2],
    );
  });

  // Consolidated rates
  const rates = [
    ["COLLECTION RATE", a.collectionRate, s.green],
    ["DEBT EXPOSURE", a.debtExposureRate, s.orange],
    ["NET HOURS YIELD", a.netHoursYield, s.blue],
  ];

  rates.forEach((item, index) => {
    const x = 28 + index * 224;

    yearlyAddRect_(slide, x, 190, 208, 66, s.white, {
      border: s.border,
    });

    yearlyAddText_(slide, item[0], x + 12, 201, 184, 12, {
      fontSize: 7,
      bold: true,
      color: s.muted,
    });

    yearlyAddText_(slide, yearlyFormatPercent_(item[1]), x + 12, 220, 184, 25, {
      fontSize: 19,
      bold: true,
      color: item[2],
    });
  });

  // Year-over-year changes
  yearlyAddText_(slide, "YEAR-OVER-YEAR CHANGE", 28, 273, 300, 14, {
    fontSize: 9,
    bold: true,
    color: s.navy,
  });

  const comparisons = [
    ["Hours", yoy.hours],
    ["Paid Hours", yoy.paid],
    ["Debt Exposure Change (pp)", yoy.debtExposureRate ?? yoy.owed],
    ["Net Hours Yield Change (pp)", yoy.netHoursYield ?? yoy.netHours],
  ];

  comparisons.forEach((item, index) => {
    const x = 28 + index * 168;

    yearlyAddRect_(slide, x, 294, 156, 48, s.white, {
      border: s.border,
    });

    yearlyAddText_(slide, item[0], x + 9, 301, 138, 11, {
      fontSize: 7,
      color: s.muted,
    });

    yearlyAddText_(slide, yearlyFormatPercent_(item[1]), x + 9, 316, 138, 18, {
      fontSize: 11,
      bold: true,
      color: s.text,
    });
  });

  const currentManagerCount =
    data.includedManagers?.length || data.managerCount || 0;

  const previousCoverage = data.previousYearCoverage || {};

  const previousManagerCount = previousCoverage.managerCount || 0;

  const coverageText = previousCoverage.isComplete
    ? `Year-over-year comparison: Complete (${previousManagerCount}/${currentManagerCount} managers)`
    : `Year-over-year comparison: Partial historical coverage (${previousManagerCount}/${currentManagerCount} managers)`;

  yearlyAddText_(
    slide,
    `Current-year managers: ${currentManagerCount} | ${coverageText}`,
    28,
    354,
    650,
    12,
    { fontSize: 7, bold: true, color: s.blue },
  );

  yearlyAddFooter_(slide, 1, data.year, 4);
}

function createOrganizationYearlyMonthlySlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;
  const months = data.monthly || [];

  const normalizedMonths = sortReportMonthsJanToDec_(
    months.map((month) => ({
      label: month.label || "",
      hours: month.hours ?? month.totalHours ?? null,
      paid: month.paidHours ?? month.paid ?? null,
      unpaid: month.unpaidHours ?? month.unpaid ?? null,
      invoiced: month.invoicedHours ?? month.invoiced ?? null,
      outstanding: month.outstandingHours ?? month.outstanding ?? null,
      collectionRate: month.collectionRate ?? null,
    })),
  );

  yearlyAddPageHeader_(
    slide,
    "Organization Monthly Performance",
    `Consolidated monthly hours and billing trends | ${data.year}`,
  );

  // -------------------------------------------------------
  // MONTHLY HOURS
  // -------------------------------------------------------

  yearlyAddText_(slide, "MONTHLY HOURS", 28, 112, 250, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  const chartX = 38;
  const chartY = 145;
  const chartW = 300;
  const chartH = 73;
  const barW = 13;
  const gap = 11;
  const monthSlotW = chartW / Math.max(normalizedMonths.length, 1);

  const validHours = normalizedMonths
    .map((month) => Number(month.hours))
    .filter(Number.isFinite);

  const maxHours = Math.max(1, ...validHours);

  yearlyAddLine_(
    slide,
    chartX,
    chartY + chartH,
    chartX + chartW,
    chartY + chartH,
    s.border,
  );

  normalizedMonths.forEach((month, index) => {
    const slotX = chartX + index * monthSlotW;
    const x = slotX + (monthSlotW - barW) / 2;
    const value = Number(month.hours);

    if (
      month.hours !== null &&
      month.hours !== undefined &&
      Number.isFinite(value) &&
      value > 0
    ) {
      const height = Math.max(2, (value / maxHours) * chartH);
      const y = chartY + chartH - height;

      yearlyAddRect_(slide, x, y, barW, height, s.blue);

      yearlyAddText_(
        slide,
        compactYearlyValue_(value),
        x - 7,
        y - 9,
        barW + 14,
        8,
        {
          fontSize: 5,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(
      slide,
      month.label,
      slotX,
      chartY + chartH + 4,
      monthSlotW,
      8,
      {
        fontSize: 5,
        align: "center",
        color: s.muted,
      },
    );
  });

  // -------------------------------------------------------
  // PAID VS UNPAID
  // -------------------------------------------------------

  yearlyAddText_(slide, "PAID VS UNPAID HOURS", 372, 112, 250, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  yearlyAddRect_(slide, 560, 114, 7, 7, s.green);

  yearlyAddText_(slide, "Paid", 570, 112, 35, 11, {
    fontSize: 6,
    color: s.muted,
  });

  yearlyAddRect_(slide, 613, 114, 7, 7, s.orange);

  yearlyAddText_(slide, "Unpaid", 623, 112, 50, 11, {
    fontSize: 6,
    color: s.muted,
  });

  const billingX = 382;
  const billingY = 145;
  const billingW = 300;
  const billingH = 73;

  const billingMonths = normalizedMonths;

  const billingMax = Math.max(
    1,
    ...billingMonths.flatMap((month) => [
      Number(month.paid) || 0,
      Number(month.unpaid) || 0,
    ]),
  );

  const slotW = billingMonths.length
    ? billingW / billingMonths.length
    : billingW;

  yearlyAddLine_(
    slide,
    billingX,
    billingY + billingH,
    billingX + billingW,
    billingY + billingH,
    s.border,
  );

  billingMonths.forEach((month, index) => {
    const paid = Number(month.paid) || 0;
    const unpaid = Number(month.unpaid) || 0;

    const groupW = 14;
    const x = billingX + index * slotW + (slotW - groupW) / 2;

    const paidHeight =
      paid > 0 ? Math.max(2, (paid / billingMax) * billingH) : 0;

    const unpaidHeight =
      unpaid > 0 ? Math.max(2, (unpaid / billingMax) * billingH) : 0;

    if (paidHeight) {
      yearlyAddRect_(
        slide,
        x,
        billingY + billingH - paidHeight,
        6,
        paidHeight,
        s.green,
      );

      yearlyAddText_(
        slide,
        compactYearlyValue_(paid),
        x - 9,
        billingY + billingH - paidHeight - 8,
        slotW,
        7,
        {
          fontSize: 4,
          align: "center",
          color: s.muted,
        },
      );
    }

    if (unpaidHeight) {
      yearlyAddRect_(
        slide,
        x + 8,
        billingY + billingH - unpaidHeight,
        6,
        unpaidHeight,
        s.orange,
      );

      yearlyAddText_(
        slide,
        compactYearlyValue_(unpaid),
        x + 8 - 9,
        billingY + billingH - unpaidHeight - 8,
        slotW,
        7,
        {
          fontSize: 4,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(
      slide,
      month.label,
      billingX + index * slotW,
      billingY + billingH + 4,
      slotW,
      8,
      {
        fontSize: 5,
        align: "center",
        color: s.muted,
      },
    );
  });

  // -------------------------------------------------------
  // INVOICED HOURS
  // -------------------------------------------------------

  yearlyAddText_(slide, "INVOICED HOURS", 28, 253, 250, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  const invoicedValues = normalizedMonths
    .map((month) => month.invoiced)
    .filter((value) => value !== null && value !== undefined)
    .map(Number)
    .filter(Number.isFinite);

  const maxInvoiced = Math.max(1, ...invoicedValues);

  const invoicedSlotW = chartW / Math.max(normalizedMonths.length, 1);

  normalizedMonths.forEach((month, index) => {
    const slotX = chartX + index * invoicedSlotW;
    const x = slotX + (invoicedSlotW - barW) / 2;
    const value = Number(month.invoiced);

    if (
      month.invoiced !== null &&
      month.invoiced !== undefined &&
      Number.isFinite(value) &&
      value > 0
    ) {
      const height = Math.max(2, (value / maxInvoiced) * 65);
      const y = 340 - height;

      yearlyAddRect_(slide, x, y, barW, height, s.blue);

      yearlyAddText_(
        slide,
        compactYearlyValue_(value),
        x - 7,
        y - 9,
        barW + 14,
        8,
        {
          fontSize: 5,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(slide, month.label, slotX, 344, invoicedSlotW, 8, {
      fontSize: 5,
      align: "center",
      color: s.muted,
    });
  });

  // -------------------------------------------------------
  // COLLECTION RATE
  // -------------------------------------------------------

  yearlyAddText_(slide, "MONTHLY COLLECTION RATE", 372, 253, 280, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  const collectionSlotW = chartW / Math.max(normalizedMonths.length, 1);

  normalizedMonths.forEach((month, index) => {
    const slotX = 382 + index * collectionSlotW;
    const x = slotX + (collectionSlotW - barW) / 2;
    const value = Number(month.collectionRate);

    if (
      month.collectionRate !== null &&
      month.collectionRate !== undefined &&
      Number.isFinite(value) &&
      value > 0
    ) {
      const percentage = Math.abs(value) <= 1 ? value * 100 : value;

      const height = (Math.min(100, Math.max(0, percentage)) / 100) * 65;

      if (height > 0) {
        yearlyAddRect_(slide, x, 340 - height, barW, height, s.green);
      }

      yearlyAddText_(
        slide,
        `${percentage.toFixed(0)}%`,
        x - 7,
        340 - height - 9,
        barW + 14,
        8,
        {
          fontSize: 5,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(slide, month.label, slotX, 344, collectionSlotW, 8, {
      fontSize: 5,
      align: "center",
      color: s.muted,
    });
  });

  yearlyAddFooter_(slide, 2, data.year, 4);
}

function createOrganizationYearlyBreakdownSlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;
  const managers = data.managerBreakdown || [];
  const clients = (data.clients || []).slice(0, 10);

  yearlyAddPageHeader_(
    slide,
    "Manager & Client Breakdown",
    `Organization-wide manager contributions and top clients | ${data.year}`,
  );

  // -------------------------------------------------------
  // MANAGER CONTRIBUTIONS
  // -------------------------------------------------------

  yearlyAddText_(slide, "MANAGER CONTRIBUTIONS", 32, 108, 300, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  const managerColumns = [
    { label: "MANAGER", x: 36, w: 220, align: "left" },
    { label: "HOURS", x: 270, w: 90, align: "right" },
    { label: "PAID", x: 375, w: 90, align: "right" },
    { label: "OWED", x: 480, w: 90, align: "right" },
    { label: "NET", x: 585, w: 95, align: "right" },
  ];

  yearlyAddRect_(slide, 28, 128, 664, 20, s.navy);

  managerColumns.forEach((column) => {
    yearlyAddText_(slide, column.label, column.x, 133, column.w, 10, {
      fontSize: 6,
      bold: true,
      color: s.white,
      align: column.align,
    });
  });

  const managerLimit = Math.min(managers.length, 5);

  if (!managerLimit) {
    yearlyAddText_(
      slide,
      "No manager breakdown is available.",
      38,
      156,
      620,
      12,
      { fontSize: 8, color: s.muted },
    );
  }

  managers.slice(0, managerLimit).forEach((manager, index) => {
    const y = 148 + index * 19;
    const metrics = manager.annual || manager.overview || manager;

    if (index % 2 === 0) {
      yearlyAddRect_(slide, 28, y, 664, 19, s.white);
    }

    const values = [
      [
        manager.managerName || manager.managerId || "Unknown manager",
        managerColumns[0],
      ],
      [yearlyFormatNumber_(metrics.hours), managerColumns[1]],
      [yearlyFormatNumber_(metrics.paid), managerColumns[2]],
      [yearlyFormatNumber_(metrics.owed), managerColumns[3]],
      [yearlyFormatNumber_(metrics.netHours), managerColumns[4]],
    ];

    values.forEach(([value, column]) => {
      yearlyAddText_(slide, value, column.x, y + 3, column.w, 12, {
        fontSize: 7,
        color: column.label === "OWED" ? s.orange : s.text,
        bold: column.label === "MANAGER",
        align: column.align,
      });
    });
  });

  if (managers.length > managerLimit) {
    yearlyAddText_(
      slide,
      `Showing ${managerLimit} of ${managers.length} managers. All managers are included in the organization totals.`,
      34,
      246,
      650,
      11,
      { fontSize: 6, color: s.muted },
    );
  }

  yearlyAddFooter_(slide, 3, data.year, 4);
}

function createOrganizationYearlyTopClientsSlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;
  const clients = (data.clients || []).slice(0, 10);

  yearlyAddPageHeader_(
    slide,
    "Top 10 Client Accounts",
    `Organization-wide client billing performance ranked by outstanding hours | ${data.year}`,
  );

  // -------------------------------------------------------
  // SECTION INTRODUCTION
  // -------------------------------------------------------

  yearlyAddText_(
    slide,
    "HIGHEST OUTSTANDING CLIENT ACCOUNTS",
    32,
    108,
    450,
    13,
    {
      fontSize: 8,
      bold: true,
      color: s.navy,
    },
  );

  yearlyAddText_(
    slide,
    "The following accounts have the highest outstanding hours across all enabled managers.",
    32,
    124,
    650,
    13,
    {
      fontSize: 7,
      color: s.muted,
    },
  );

  // -------------------------------------------------------
  // CLIENT TABLE
  // -------------------------------------------------------

  const columns = [
    { label: "RANK", x: 34, w: 40, align: "center" },
    { label: "CLIENT ACCOUNT", x: 80, w: 205, align: "left" },
    { label: "MANAGER", x: 295, w: 135, align: "left" },
    { label: "HOURS", x: 440, w: 65, align: "right" },
    { label: "PAID", x: 510, w: 55, align: "right" },
    { label: "OWED", x: 570, w: 55, align: "right" },
    { label: "NET", x: 630, w: 55, align: "right" },
  ];

  yearlyAddRect_(slide, 28, 148, 664, 23, s.navy);

  columns.forEach((column) => {
    yearlyAddText_(slide, column.label, column.x, 154, column.w, 11, {
      fontSize: 6,
      bold: true,
      color: s.white,
      align: column.align,
    });
  });

  if (!clients.length) {
    yearlyAddText_(
      slide,
      "No client billing records were found for this year.",
      38,
      185,
      620,
      14,
      {
        fontSize: 8,
        color: s.muted,
      },
    );
  }

  clients.forEach((client, index) => {
    const y = 171 + index * 18;

    if (index % 2 === 0) {
      yearlyAddRect_(slide, 28, y, 664, 18, s.white);
    }

    const values = [
      [String(client.rank || index + 1), columns[0]],
      [String(client.client || client.name || "").trim(), columns[1]],
      [String(client.managerName || "").trim(), columns[2]],
      [yearlyFormatNumber_(client.hours), columns[3]],
      [yearlyFormatNumber_(client.paid), columns[4]],
      [yearlyFormatNumber_(client.owed), columns[5]],
      [yearlyFormatNumber_(client.netHours), columns[6]],
    ];

    values.forEach(([value, column]) => {
      yearlyAddText_(slide, value, column.x, y + 3, column.w, 12, {
        fontSize: 6.5,
        color: column.label === "OWED" ? s.orange : s.text,
        bold: column.label === "CLIENT ACCOUNT",
        align: column.align,
      });
    });
  });

  // -------------------------------------------------------
  // FOOTNOTE
  // -------------------------------------------------------

  yearlyAddText_(
    slide,
    "Accounts are ranked by owed hours in descending order. Only the top 10 accounts are displayed.",
    32,
    354,
    650,
    10,
    {
      fontSize: 6,
      color: s.muted,
    },
  );

  yearlyAddFooter_(slide, 4, data.year, 4);
}

function createOrganizationYearlyReportSlides_(
  slides,
  reportData,
  onProgress,
  presentationId,
) {
  if (!Array.isArray(slides) || slides.length !== 4) {
    throw new Error("Organization yearly report requires exactly four slides.");
  }

  if (!presentationId) {
    throw new Error("A presentation ID is required for batch rendering.");
  }

  const builders = [
    {
      page: "Organization Annual Overview",
      build: () =>
        createOrganizationYearlyOverviewSlide_(slides[0], reportData),
    },
    {
      page: "Organization Monthly Performance",
      build: () => createOrganizationYearlyMonthlySlide_(slides[1], reportData),
    },
    {
      page: "Organization Manager Breakdown",
      build: () =>
        createOrganizationYearlyBreakdownSlide_(slides[2], reportData),
    },
    {
      page: "Organization Top 10 Client Accounts",
      build: () =>
        createOrganizationYearlyTopClientsSlide_(slides[3], reportData),
    },
  ];

  builders.forEach(({ page, build }, index) => {
    try {
      onProgress?.(`Preparing ${page}`);

      build();

      onProgress?.(`Saving ${page}`);

      yearlyFlushSlideRequests_(presentationId, slides[index]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      throw new Error(`[ORGANIZATION_YEARLY_PAGE: ${page}] ${message}`, {
        cause: error,
      });
    }
  });
}

// =======================================================
// ORGANIZATION REPORT STORAGE
// =======================================================

const ORGANIZATION_REPORT_LOG_SHEET = "Organization_Report_Log";

const ORGANIZATION_REPORT_LOG_HEADERS = [
  "Created At",
  "Report Type",
  "Report Period",
  "Report URL",
  "Operation Key",
  "Operation Status",
  "Drive File ID",
  "Progress Stage",
  "Updated At",
];

// -------------------------------------------------------
// ORGANIZATION REPORT FOLDER
// -------------------------------------------------------

function getOrganizationReportFolder_() {
  const folderId = String(
    PropertiesService.getScriptProperties().getProperty(
      "ORGANIZATION_REPORT_FOLDER_ID",
    ) || "",
  ).trim();

  if (!folderId) {
    throw new Error(
      "ORGANIZATION_REPORT_FOLDER_ID is not configured in Script Properties.",
    );
  }

  try {
    const folder = DriveApp.getFolderById(folderId);

    if (folder.isTrashed()) {
      throw new Error("The configured folder is in the trash.");
    }

    folder.getName();

    return folder;
  } catch (error) {
    throw new Error(
      "Unable to access the organization reports folder: " +
        `${error?.message || error}`,
    );
  }
}

// -------------------------------------------------------
// CENTRAL ORGANIZATION REPORT LOG
// -------------------------------------------------------

function getOrganizationReportLogSheet_() {
  const registry = getAdminRegistrySpreadsheet_();

  if (!registry) {
    throw new Error(
      "The central GCB Admin & Manager Registry spreadsheet is unavailable.",
    );
  }

  const sheet = registry.getSheetByName(
    ORGANIZATION_REPORT_LOG_SHEET,
  );

  if (!sheet) {
    throw new Error(
      `Required sheet "${ORGANIZATION_REPORT_LOG_SHEET}" was not found.`,
    );
  }

  const actualHeaders = sheet
    .getRange(1, 1, 1, ORGANIZATION_REPORT_LOG_HEADERS.length)
    .getDisplayValues()[0]
    .map((value) => String(value).trim());

  const invalidHeaders = ORGANIZATION_REPORT_LOG_HEADERS.filter(
    (header, index) => actualHeaders[index] !== header,
  );

  if (invalidHeaders.length) {
    throw new Error(
      `The "${ORGANIZATION_REPORT_LOG_SHEET}" headers are invalid. ` +
        `Please verify row 1. Expected: ${ORGANIZATION_REPORT_LOG_HEADERS.join(", ")}.`,
    );
  }

  return sheet;
}

// -------------------------------------------------------
// FIND OPERATION
// -------------------------------------------------------

function findOrganizationReportOperation_(sheet, operationKey) {
  if (!sheet || !operationKey) {
    throw new Error("A report log sheet and operation key are required.");
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return null;
  }

  const values = sheet
    .getRange(2, 1, lastRow - 1, ORGANIZATION_REPORT_LOG_HEADERS.length)
    .getValues();

  for (let i = values.length - 1; i >= 0; i--) {
    const row = values[i];

    if (String(row[4] || "").trim() !== operationKey) {
      continue;
    }

    return {
      row: i + 2,
      createdAt: row[0],
      reportType: String(row[1] || ""),
      reportPeriod: String(row[2] || ""),
      reportUrl: String(row[3] || ""),
      operationKey: String(row[4] || ""),
      status: String(row[5] || "").trim().toUpperCase(),
      fileId: String(row[6] || "").trim(),
      progressStage: String(row[7] || ""),
      updatedAt: row[8],
    };
  }

  return null;
}

// -------------------------------------------------------
// RESERVE OPERATION
// -------------------------------------------------------

function reserveOrganizationReportOperation_(
  operationKey,
  reportType,
  reportPeriod,
) {
  if (!operationKey) {
    throw new Error("A stable organization report operation key is required.");
  }

  const normalizedType = String(reportType || "").trim().toUpperCase();

  if (!["MONTHLY", "YEARLY"].includes(normalizedType)) {
    throw new Error("Unsupported organization report type.");
  }

  const normalizedPeriod = String(reportPeriod || "").trim();

  if (!normalizedPeriod) {
    throw new Error("An organization report period is required.");
  }

  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {
    const sheet = getOrganizationReportLogSheet_();

    const existing = findOrganizationReportOperation_(
      sheet,
      operationKey,
    );

    if (existing) {
      if (existing.reportType !== normalizedType) {
        throw new Error(
          "The request ID is already associated with a different report type.",
        );
      }

      if (existing.reportPeriod !== normalizedPeriod) {
        throw new Error(
          "The request ID is already associated with a different report period.",
        );
      }

      if (existing.status === "COMPLETED") {
        return {
          reserved: false,
          existing,
        };
      }

      if (existing.status === "PROCESSING") {
        return {
          reserved: false,
          existing,
        };
      }

      if (existing.status !== "RETRYABLE") {
        throw new Error(
          `This organization report operation has status "${existing.status || "UNKNOWN"}". ` +
            "Reconcile it before retrying.",
        );
      }

      // Reuse the existing row for an explicitly retryable operation.
      sheet.getRange(existing.row, 1, 1, 9).setValues([
        [
          existing.createdAt || new Date(),
          normalizedType,
          normalizedPeriod,
          "",
          operationKey,
          "PROCESSING",
          "",
          "Retry reserved — preparing report",
          new Date(),
        ],
      ]);

      SpreadsheetApp.flush();

      return {
        reserved: true,
        row: existing.row,
        operationKey,
        reportType: normalizedType,
        reportPeriod: normalizedPeriod,
      };
    }

    const operationRow = sheet.getLastRow() + 1;

    sheet.getRange(operationRow, 1, 1, 9).setValues([
      [
        new Date(),
        normalizedType,
        normalizedPeriod,
        "",
        operationKey,
        "PROCESSING",
        "",
        "Preparing report request",
        new Date(),
      ],
    ]);

    SpreadsheetApp.flush();

    return {
      reserved: true,
      row: operationRow,
      operationKey,
      reportType: normalizedType,
      reportPeriod: normalizedPeriod,
    };
  } finally {
    lock.releaseLock();
  }
}

// -------------------------------------------------------
// UPDATE PROGRESS
// -------------------------------------------------------

function updateOrganizationReportProgress_(operationKey, stage) {
  if (!operationKey) {
    throw new Error("An organization report operation key is required.");
  }

  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {
    const sheet = getOrganizationReportLogSheet_();

    const operation = findOrganizationReportOperation_(sheet, operationKey);

    if (!operation) {
      throw new Error("The organization report operation could not be found.");
    }

    if (operation.status !== "PROCESSING") {
      throw new Error(
        `Cannot update progress for an operation with status "${operation.status}".`,
      );
    }

    sheet
      .getRange(operation.row, 8, 1, 2)
      .setValues([[String(stage || ""), new Date()]]);

    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}


// -------------------------------------------------------
// OPERATION FILE MARKER
// -------------------------------------------------------

function getOrganizationReportOperationMarker_(operationKey) {
  return (
    "GCB_ORGANIZATION_REPORT_OPERATION_KEY=" +
    encodeURIComponent(operationKey)
  );
}


function markOrganizationReportFile_(file, operationKey) {
  if (!file || !operationKey) {
    throw new Error(
      "A saved PDF and operation key are required to mark the file.",
    );
  }

  const marker = getOrganizationReportOperationMarker_(operationKey);

  const description = String(file.getDescription() || "");
  const markers = description.split(/\r?\n/);

  if (!markers.includes(marker)) {
    file.setDescription(
      description ? `${description}\n${marker}` : marker,
    );
  }

  return file;
}

// -------------------------------------------------------
// VERIFY SAVED ORGANIZATION PDF
// -------------------------------------------------------

function getVerifiedOrganizationReportFile_(
  fileId,
  operationKey,
) {
  if (!fileId || !operationKey) {
    return null;
  }

  try {
    const file = DriveApp.getFileById(fileId);

    if (file.isTrashed() || file.getMimeType() !== MimeType.PDF) {
      return null;
    }

    const folder = getOrganizationReportFolder_();
    const parents = file.getParents();

    let belongsToOrganizationFolder = false;

    while (parents.hasNext()) {
      if (parents.next().getId() === folder.getId()) {
        belongsToOrganizationFolder = true;
        break;
      }
    }

    if (!belongsToOrganizationFolder) {
      return null;
    }

    const markers = String(file.getDescription() || "").split(/\r?\n/);

    if (
      !markers.includes(
        getOrganizationReportOperationMarker_(operationKey),
      )
    ) {
      return null;
    }

    return file;
  } catch (error) {
    console.warn(
      "[Organization Report] PDF verification failed:",
      error?.message || error,
    );

    return null;
  }
}

// -------------------------------------------------------
// DETERMINISTIC OPERATION FILENAME
// -------------------------------------------------------

function getOrganizationReportOperationFileName_(
  pdfName,
  operationKey,
) {
  if (!operationKey) {
    return pdfName;
  }

  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    operationKey,
  );

  const operationHash = Utilities.base64EncodeWebSafe(digest)
    .replace(/=+$/, "")
    .slice(0, 16);

  return String(pdfName).replace(/\.pdf$/i, "") +
    `__GCB_${operationHash}.pdf`;
}

// =======================================================
// ORGANIZATION REPORT PDF COMPLETION + RECOVERY
// =======================================================


// -------------------------------------------------------
// FIND PDF BY OPERATION KEY
// -------------------------------------------------------

function findOrganizationReportFileByOperationKey_(operationKey) {
  if (!operationKey) {
    return null;
  }

  const folder = getOrganizationReportFolder_();
  const marker = getOrganizationReportOperationMarker_(operationKey);
  const files = folder.getFiles();

  while (files.hasNext()) {
    const file = files.next();

    if (file.isTrashed() || file.getMimeType() !== MimeType.PDF) {
      continue;
    }

    const markers = String(file.getDescription() || "").split(/\r?\n/);

    if (markers.includes(marker)) {
      return file;
    }
  }

  return null;
}

// -------------------------------------------------------
// COMPLETE OPERATION
// -------------------------------------------------------

function completeOrganizationReportOperation_(
  operationKey,
  file,
) {
  if (!operationKey || !file) {
    throw new Error(
      "An operation key and verified organization report PDF are required.",
    );
  }

  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {
    const sheet = getOrganizationReportLogSheet_();

    const operation = findOrganizationReportOperation_(
      sheet,
      operationKey,
    );

    if (!operation) {
      throw new Error(
        "The organization report operation could not be found.",
      );
    }

    // Verify the file again immediately before completion.
    const verifiedFile = getVerifiedOrganizationReportFile_(
      file.getId(),
      operationKey,
    );

    if (!verifiedFile) {
      throw new Error(
        "The organization report PDF failed final verification.",
      );
    }

    if (
      !["PROCESSING", "RETRYABLE", "FAILED", "COMPLETED"].includes(
        operation.status,
      )
    ) {
      throw new Error(
        `Cannot complete an organization report with status "${operation.status}".`,
      );
    }

    const fileUrl = verifiedFile.getUrl();

    sheet.getRange(operation.row, 1, 1, 9).setValues([
      [
        operation.createdAt || new Date(),
        operation.reportType,
        operation.reportPeriod,
        fileUrl,
        operationKey,
        "COMPLETED",
        verifiedFile.getId(),
        "Organization report completed",
        new Date(),
      ],
    ]);

    SpreadsheetApp.flush();

    return {
      success: true,
      reusedExisting: operation.status === "COMPLETED",
      reportType: operation.reportType.toLowerCase(),
      reportPeriod: operation.reportPeriod,
      reportUrl: fileUrl,
      reportId: verifiedFile.getId(),
    };
  } finally {
    lock.releaseLock();
  }
}

// -------------------------------------------------------
// RECOVER SAVED PDF
// -------------------------------------------------------

function recoverOrganizationReportOperation_(operationKey) {
  if (!operationKey) {
    throw new Error("An organization report operation key is required.");
  }

  const sheet = getOrganizationReportLogSheet_();

  const operation = findOrganizationReportOperation_(
    sheet,
    operationKey,
  );

  if (!operation) {
    throw new Error(
      "The organization report operation could not be found.",
    );
  }

  if (operation.status === "COMPLETED") {
    const existingFile = getVerifiedOrganizationReportFile_(
      operation.fileId,
      operationKey,
    );

    if (!existingFile || existingFile.getUrl() !== operation.reportUrl) {
      throw new Error(
        "The operation is marked completed, but its saved PDF could not be verified. " +
          "Manual reconciliation is required.",
      );
    }

    return {
      success: true,
      reusedExisting: true,
      reportType: operation.reportType.toLowerCase(),
      reportPeriod: operation.reportPeriod,
      reportUrl: operation.reportUrl,
      reportId: operation.fileId,
    };
  }

  if (!["PROCESSING", "FAILED", "RETRYABLE"].includes(operation.status)) {
    throw new Error(
      `Cannot recover an organization report with status "${operation.status}".`,
    );
  }

  const file = findOrganizationReportFileByOperationKey_(operationKey);

  if (!file) {
    return null;
  }

  const verifiedFile = getVerifiedOrganizationReportFile_(
    file.getId(),
    operationKey,
  );

  if (!verifiedFile) {
    throw new Error(
      "A possible organization report file was found, but it could not be verified.",
    );
  }

  return completeOrganizationReportOperation_(
    operationKey,
    verifiedFile,
  );
}

// -------------------------------------------------------
// SAVE GENERATED PDF
// -------------------------------------------------------

function saveOrganizationReportPDF_({
  blob,
  pdfName,
  operationKey,
}) {
  if (
    !blob ||
    typeof blob.getBytes !== "function" ||
    blob.getContentType() !== MimeType.PDF ||
    blob.getBytes().length === 0
  ) {
    throw new Error(
      "The organization report renderer returned an invalid or empty PDF blob.",
    );
  }

  if (!operationKey) {
    throw new Error("An organization report operation key is required.");
  }

  const normalizedPdfName = String(pdfName || "").trim();

  if (!normalizedPdfName || !/\.pdf$/i.test(normalizedPdfName)) {
    throw new Error("A valid organization PDF filename is required.");
  }

  const sheet = getOrganizationReportLogSheet_();

  const operation = findOrganizationReportOperation_(
    sheet,
    operationKey,
  );

  if (!operation || operation.status !== "PROCESSING") {
    throw new Error(
      "The organization report operation is not reserved for processing.",
    );
  }

  const folder = getOrganizationReportFolder_();

  try {
    updateOrganizationReportProgress_(
      operationKey,
      "Checking for an existing saved PDF",
    );

    // Prevent duplicate creation if a previous attempt saved the file
    // but did not finish updating the operation log.
    const existingFile = findOrganizationReportFileByOperationKey_(
      operationKey,
    );

    if (existingFile) {
      return completeOrganizationReportOperation_(
        operationKey,
        existingFile,
      );
    }

    updateOrganizationReportProgress_(
      operationKey,
      "Saving organization PDF to Drive",
    );

    const operationPdfName = getOrganizationReportOperationFileName_(
      normalizedPdfName,
      operationKey,
    );

    const file = folder.createFile(
      blob.copyBlob().setName(operationPdfName),
    );

    markOrganizationReportFile_(file, operationKey);

    updateOrganizationReportProgress_(
      operationKey,
      "Verifying saved organization PDF",
    );

    const verifiedFile = getVerifiedOrganizationReportFile_(
      file.getId(),
      operationKey,
    );

    if (!verifiedFile) {
      throw new Error(
        "The organization PDF was saved, but its folder or operation marker could not be verified.",
      );
    }

    return completeOrganizationReportOperation_(
      operationKey,
      verifiedFile,
    );
  } catch (error) {
    // A failure may have occurred after Drive saved the PDF.
    // Attempt recovery before recording a failure.
    try {
      const recovered = recoverOrganizationReportOperation_(
        operationKey,
      );

      if (recovered?.success) {
        return recovered;
      }
    } catch (recoveryError) {
      console.error(
        "[Organization Report] Save recovery failed:",
        recoveryError?.message || recoveryError,
      );
    }

    // Preserve the operation for explicit reconciliation.
    try {
      const currentSheet = getOrganizationReportLogSheet_();

      const currentOperation = findOrganizationReportOperation_(
        currentSheet,
        operationKey,
      );

      if (currentOperation?.status === "PROCESSING") {
        currentSheet
          .getRange(currentOperation.row, 8, 1, 2)
          .setValues([
            [
              `Save failed: ${String(error?.message || error).slice(0, 500)}`,
              new Date(),
            ],
          ]);

        SpreadsheetApp.flush();
      }
    } catch (logError) {
      console.error(
        "[Organization Report] Could not update failure progress:",
        logError?.message || logError,
      );
    }

    throw error;
  }
}

function generateOrganizationReportPDF(
  sessionId,
  signature,
  type,
  month,
  year,
  requestId,
) {
  const startedAt = new Date();

  let operationKey = null;
  let operationReserved = false;

  try {
    // 1. Admin authorization
    requireAdminSession_(sessionId, signature);

    // 2. Validate report type and request ID
    const reportTypeInput = String(type || "")
      .trim()
      .toLowerCase();

    if (!["monthly", "yearly"].includes(reportTypeInput)) {
      throw new Error("Invalid organization report type.");
    }

    const reportType = reportTypeInput === "monthly" ? "Monthly" : "Yearly";

    requestId = String(requestId || "").trim();

    if (!requestId || requestId.length > 200) {
      throw new Error("A valid report request ID is required.");
    }

    // 3. Validate report period
    let reportPeriod;
    let reportYear;
    let reportMonth = null;
    let reportMonthName = null;

    if (reportType === "Monthly") {
      const period = getMonthlyReportPeriod_(month, year);

      reportYear = Number(period.year);
      reportMonth = period.month;
      reportMonthName = period.monthName;
      reportPeriod = period.monthKey;
    } else {
      reportYear = Number(year);

      const currentYear = new Date().getFullYear();

      if (
        !Number.isInteger(reportYear) ||
        reportYear < 2024 ||
        reportYear > currentYear
      ) {
        throw new Error("Invalid organization report year.");
      }

      reportPeriod = String(reportYear);

      // The annual aggregation builder must exist before reserving.
      if (typeof buildOrganizationYearlyReportData_ !== "function") {
        throw new Error(
          "The organization yearly report data builder has not been added yet.",
        );
      }
    }

    // 4. Validate organization report destination
    getOrganizationReportFolder_();

    // Keep the same request ID scoped to the admin session.
    operationKey = `${String(sessionId)}:${requestId}`;

    // 5. Reserve the operation before doing expensive work
    const reservation = reserveOrganizationReportOperation_(
      operationKey,
      reportType,
      reportPeriod,
    );

    if (!reservation.reserved) {
      // Recover a completed or previously interrupted operation if possible.
      const recovered = recoverOrganizationReportOperation_(operationKey);

      if (recovered) {
        return recovered;
      }

      throw new Error(
        "This organization report request is already being processed. " +
          "Please wait for the existing operation to finish.",
      );
    }

    operationReserved = true;

    const reportProgress = (stage) => {
      updateOrganizationReportProgress_(
        operationKey,
        String(stage || "Processing organization report"),
      );
    };

    // 6. Load every enabled manager
    reportProgress("Loading enabled managers");

    const managers = getOrganizationReportManagers_();

    if (!managers.length) {
      throw new Error(
        "No enabled managers were found. The organization report cannot be generated.",
      );
    }

    // 7. Strictly validate all manager source spreadsheets
    reportProgress("Validating manager source spreadsheets");

    validateOrganizationReportSourceSheets_(managers, reportType);

    // 8. Build consolidated organization data
    reportProgress("Aggregating organization report data");

    let reportData;

    if (reportType === "Monthly") {
      reportData = buildOrganizationMonthlyReportData_(
        managers,
        reportMonth,
        reportYear,
        reportProgress,
      );
    } else {
      reportData = buildOrganizationYearlyReportData_(
        managers,
        reportYear,
        reportProgress,
      );
    }

    // ---------------------------------------------------------
    // FINAL ORGANIZATION COVERAGE VALIDATION
    // ---------------------------------------------------------

    const expectedManagerIds = managers.map((manager) =>
      String(manager.managerId || "").trim(),
    );

    if (expectedManagerIds.some((id) => !id)) {
      throw new Error(
        "Organization report coverage validation failed. " +
          "An enabled manager has a missing manager ID.",
      );
    }

    const includedManagers = Array.isArray(reportData?.includedManagers)
      ? reportData.includedManagers
      : [];

    const includedManagerIds = includedManagers.map((manager) =>
      String(manager?.managerId || "").trim(),
    );

    const includedManagerIdSet = new Set(includedManagerIds);

    const coverageValid =
      reportData &&
      reportData.reportScope === "Organization" &&
      reportData.managerCount === managers.length &&
      includedManagers.length === managers.length &&
      includedManagerIdSet.size === managers.length &&
      expectedManagerIds.every((managerId) =>
        includedManagerIdSet.has(managerId),
      );

    if (!coverageValid) {
      console.error("[Organization Report] Coverage validation failed:", {
        reportScope: reportData?.reportScope ?? null,
        expectedManagers: managers.length,
        managerCount: reportData?.managerCount ?? null,
        includedManagers: includedManagers.length,
        expectedManagerIds,
        includedManagerIds,
      });

      throw new Error(
        "Organization report coverage validation failed. " +
          "The report will not be generated.",
      );
    }

    // 9. Render the organization PDF
    reportProgress("Rendering organization PDF");

    const pdfName =
      reportType === "Monthly"
        ? `OrganizationMonthlyReport_${reportPeriod}.pdf`
        : `OrganizationYearlyReport_${reportYear}.pdf`;

    const pdfBlob =
      reportType === "Monthly"
        ? createOrganizationMonthlyReportPdfBlob_(reportData, reportProgress)
        : createOrganizationYearlyReportPdfBlob_(reportData, reportProgress);

    // 10. Save, verify, and complete the operation
    reportProgress("Saving and verifying organization PDF");

    const result = saveOrganizationReportPDF_({
      blob: pdfBlob,
      pdfName,
      operationKey,
    });

    return {
      ...result,
      success: true,
      reportType,
      reportPeriod,
      reportName:
        reportType === "Monthly"
          ? `${reportMonthName} ${reportYear} Organization Report`
          : `${reportYear} Organization Report`,
      managerCount: managers.length,
      includedManagers: reportData.includedManagers,
    };
  } catch (error) {
    // Try recovery before marking a synchronous failure as retryable.
    if (operationReserved && operationKey) {
      try {
        const recovered = recoverOrganizationReportOperation_(operationKey);

        if (recovered) {
          return recovered;
        }
      } catch (recoveryError) {
        console.error("Organization report recovery failed:", recoveryError);
      }

      // The current execution has ended without a recoverable PDF.
      // Allow a later request with the same request ID to retry.
      try {
        const lock = LockService.getScriptLock();

        lock.waitLock(30000);

        try {
          const sheet = getOrganizationReportLogSheet_();
          const operation = findOrganizationReportOperation_(
            sheet,
            operationKey,
          );

          if (operation && operation.status === "PROCESSING") {
            sheet.getRange(operation.row, 6).setValue("RETRYABLE");
            sheet
              .getRange(operation.row, 8)
              .setValue(
                `Generation failed: ${String(error.message || error).slice(0, 500)}`,
              );
            sheet.getRange(operation.row, 9).setValue(new Date());

            SpreadsheetApp.flush();
          }
        } finally {
          lock.releaseLock();
        }
      } catch (statusError) {
        console.error(
          "Could not update organization report operation status:",
          statusError,
        );
      }
    }

    console.error("Organization report generation failed:", error);

    const wrappedError = new Error(
      `Organization ${String(type || "").trim()} report failed: ${
        error?.message || error
      }`,
    );

    wrappedError.cause = error;

    throw wrappedError;
  }
}

function getOrganizationYearlyAnalyticsData_(sheet, year, managerLabel) {
  const headers = sheet.getRange(4, 1, 1, 14).getValues()[0];

  const requiredHeaders = [
    "Net Yr",
    "Hours",
    "Net Paid",
    "Net Owed",
    "Net Hrs",
  ];

  requiredHeaders.forEach((header, index) => {
    if (
      String(headers[index] || "")
        .trim()
        .toLowerCase() !== header.toLowerCase()
    ) {
      throw new Error(
        `${managerLabel}: Other Analytics has an invalid annual header at column ${index + 1}.`,
      );
    }
  });

  const lastRow = sheet.getLastRow();
  const yearMap = new Map();

  let lifetimeHours = 0;

  if (lastRow >= 5) {
    const rows = sheet.getRange(5, 1, lastRow - 4, 14).getValues();

    rows.forEach((row, index) => {
      const rawYear = row[0];

      if (rawYear === "" || rawYear === null) return;

      const rowYear = Number(rawYear);

      if (!Number.isInteger(rowYear)) {
        throw new Error(
          `${managerLabel}: Other Analytics contains an invalid year on row ${index + 5}.`,
        );
      }

      if (yearMap.has(rowYear)) {
        throw new Error(
          `${managerLabel}: Other Analytics contains duplicate data for ${rowYear}.`,
        );
      }

      const hours = getOrganizationStrictNumber_(
        row[1],
        `${managerLabel} ${rowYear} annual hours`,
      );

      const paid = getOrganizationStrictNumber_(
        row[2],
        `${managerLabel} ${rowYear} paid hours`,
      );

      const owed = getOrganizationStrictNumber_(
        row[3],
        `${managerLabel} ${rowYear} owed hours`,
      );

      const netHours = getOrganizationStrictNumber_(
        row[4],
        `${managerLabel} ${rowYear} net hours`,
      );

      lifetimeHours += hours;

      yearMap.set(rowYear, {
        year: rowYear,
        hours,
        paid,
        owed,
        netHours,
      });
    });
  }

  return {
    hasSelectedYear: yearMap.has(year),
    selectedYear: yearMap.get(year) || {
      year,
      hours: 0,
      paid: 0,
      owed: 0,
      netHours: 0,
    },
    lifetimeHours,
    yearMap,
  };
}

function getOrganizationStrictNumber_(value, label) {
  if (value === "" || value === null || typeof value === "undefined") {
    return 0;
  }

  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new Error(`${label} contains an invalid numeric value.`);
  }

  return number;
}

function getOrganizationGrowthRate_(currentValue, previousValue) {
  if (
    !Number.isFinite(currentValue) ||
    !Number.isFinite(previousValue) ||
    previousValue <= 0
  ) {
    return null;
  }

  return ((currentValue - previousValue) / previousValue) * 100;
}

function reconcileOrganizationReportOperation(sessionId, signature, requestId) {
  requireAdminSession_(sessionId, signature);

  requestId = String(requestId || "").trim();

  if (!requestId || requestId.length > 200) {
    throw new Error("A valid report request ID is required.");
  }

  const operationKey = `${String(sessionId)}:${requestId}`;

  // 1. Attempt file recovery before changing operation status.
  const recovered = recoverOrganizationReportOperation_(operationKey);

  if (recovered) {
    return {
      success: true,
      status: "COMPLETED",
      recovered: true,
      result: recovered,
    };
  }

  // 2. Inspect and update stale operations under a short lock.
  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {
    const sheet = getOrganizationReportLogSheet_();

    const operation = findOrganizationReportOperation_(sheet, operationKey);

    if (!operation) {
      throw new Error("Organization report operation was not found.");
    }

    const rowValues = sheet.getRange(operation.row, 1, 1, 9).getValues()[0];

    const status = String(rowValues[5] || "")
      .trim()
      .toUpperCase();

    if (status === "COMPLETED") {
      return {
        success: true,
        status: "COMPLETED",
        recovered: false,
        message: "The organization report is already completed.",
      };
    }

    if (status === "RETRYABLE") {
      return {
        success: true,
        status: "RETRYABLE",
        recovered: false,
        message: "The previous operation can be retried.",
      };
    }

    if (status !== "PROCESSING") {
      return {
        success: true,
        status,
        recovered: false,
        message: `The operation is currently ${status || "unknown"}.`,
      };
    }

    // Prefer the last progress update; fall back to creation time.
    const lastUpdated =
      rowValues[8] instanceof Date
        ? rowValues[8]
        : rowValues[0] instanceof Date
          ? rowValues[0]
          : null;

    if (!lastUpdated || isNaN(lastUpdated.getTime())) {
      return {
        success: true,
        status: "PROCESSING",
        recovered: false,
        message:
          "The operation timestamp could not be verified. No status change was made.",
      };
    }

    const STALE_AFTER_MS = 35 * 60 * 1000;
    const elapsedMs = Date.now() - lastUpdated.getTime();

    if (elapsedMs < STALE_AFTER_MS) {
      return {
        success: true,
        status: "PROCESSING",
        recovered: false,
        message:
          "The operation has not exceeded the timeout recovery threshold.",
      };
    }

    // 3. Mark stale operation as retryable.
    sheet.getRange(operation.row, 6).setValue("RETRYABLE");

    sheet
      .getRange(operation.row, 8)
      .setValue(
        "Execution timed out or stopped unexpectedly. " +
          "No recoverable PDF was found. This operation can be retried.",
      );

    sheet.getRange(operation.row, 9).setValue(new Date());

    SpreadsheetApp.flush();

    return {
      success: true,
      status: "RETRYABLE",
      recovered: false,
      message:
        "The previous execution appears to have stopped. The operation can now be retried.",
    };
  } finally {
    lock.releaseLock();
  }
}

function getOrganizationReportProgress(sessionId, signature, requestId) {
  requireAdminSession_(sessionId, signature);

  requestId = String(requestId || "").trim();

  if (!requestId || requestId.length > 200) {
    throw new Error("A valid report request ID is required.");
  }

  const operationKey = `${String(sessionId)}:${requestId}`;

  // Attempt recovery first, in case the PDF was saved but
  // the operation was not marked completed.
  let recovered = null;
  let recoveryError = null;

  try {
    recovered = recoverOrganizationReportOperation_(operationKey);
  } catch (error) {
    recoveryError = error?.message || String(error);

    console.error(
      "[Organization Report] Progress recovery failed:",
      recoveryError,
    );
  }

  const sheet = getOrganizationReportLogSheet_();

  const operation = findOrganizationReportOperation_(sheet, operationKey);

  if (!operation) {
    return {
      success: false,
      found: false,
      status: "NOT_FOUND",
      message: "Organization report operation was not found.",
    };
  }

  const row = sheet.getRange(operation.row, 1, 1, 9).getValues()[0];

  const status = String(row[5] || "UNKNOWN")
    .trim()
    .toUpperCase();

  return {
    success: true,
    found: true,

    status,

    reportType: row[1] || "",
    reportPeriod: row[2] || "",

    reportUrl: row[3] || "",
    operationKey: row[4] || "",

    fileId: row[6] || "",
    progress: row[7] || "",

    createdAt: row[0] instanceof Date ? row[0].toISOString() : row[0] || null,

    updatedAt: row[8] instanceof Date ? row[8].toISOString() : row[8] || null,

    recovered: Boolean(recovered),
    recoveryError,

    result: recovered || null,
  };
}

const YEARLY_SLIDE_STYLE = {
  width: 720,
  height: 405,

  navy: "#172B4D",
  blue: "#2878D0",
  lightBlue: "#EAF2FC",
  green: "#21865B",
  lightGreen: "#E8F5EE",
  red: "#C74747",
  lightRed: "#FCEEEE",
  orange: "#D88926",
  lightOrange: "#FFF4E5",

  background: "#F5F7FA",
  white: "#FFFFFF",
  text: "#253247",
  muted: "#748094",
  border: "#E1E6ED",
};

function yearlyFormatNumber_(value, decimals = 1) {
  if (value === null || value === undefined || value === "") {
    return "—";
  }

  const number = Number(value);

  if (!Number.isFinite(number)) return "—";

  return number.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
}

function yearlyFormatPercent_(value) {
  if (value === null || value === undefined || value === "") {
    return "—";
  }

  const number = Number(value);

  if (!Number.isFinite(number)) return "—";

  // Supports both decimal rates (0.52) and percentage values (52).
  const percentage = Math.abs(number) <= 1 ? number * 100 : number;

  return `${percentage.toFixed(2)}%`;
}

function yearlyAddPageHeader_(slide, title, subtitle) {
  const s = YEARLY_SLIDE_STYLE;

  yearlyAddRect_(slide, 0, 0, s.width, s.height, s.background);

  yearlyAddText_(slide, "GCB | BILLING & HOURS", 28, 16, 300, 15, {
    fontSize: 8,
    bold: true,
    color: s.blue,
  });

  yearlyAddText_(slide, title, 28, 38, 620, 30, {
    fontSize: 21,
    bold: true,
    color: s.navy,
  });

  yearlyAddText_(slide, subtitle, 28, 70, 650, 18, {
    fontSize: 9,
    color: s.muted,
  });

  yearlyAddLine_(slide, 28, 94, 692, 94, s.border, 1);
}

function yearlyAddFooter_(slide, pageNumber, year, totalPages = 3) {
  const s = YEARLY_SLIDE_STYLE;

  yearlyAddLine_(slide, 28, 382, 692, 382, s.border, 1);

  yearlyAddText_(
    slide,
    `GCB Annual Performance Report | ${year}`,
    28,
    386,
    450,
    12,
    { fontSize: 7, color: s.muted },
  );

  yearlyAddText_(slide, `${pageNumber} / ${totalPages}`, 650, 386, 42, 12, {
    fontSize: 7,
    color: s.muted,
    align: "right",
  });
}

function yearlyAddKpiCard_(slide, x, y, w, h, label, value, accent) {
  const s = YEARLY_SLIDE_STYLE;

  yearlyAddRect_(slide, x, y, w, h, s.white, {
    border: s.border,
  });

  yearlyAddRect_(slide, x, y, 4, h, accent);

  yearlyAddText_(slide, label.toUpperCase(), x + 13, y + 10, w - 22, 13, {
    fontSize: 7,
    bold: true,
    color: s.muted,
  });

  yearlyAddText_(slide, value, x + 13, y + 28, w - 22, 25, {
    fontSize: 18,
    bold: true,
    color: s.navy,
  });
}

function compactYearlyValue_(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) return "—";

  if (Math.abs(number) >= 1000) {
    return `${(number / 1000).toFixed(1)}k`;
  }

  return Number.isInteger(number) ? String(number) : number.toFixed(1);
}

function createYearlyOverviewSlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;
  const a = data.annual;
  const yoy = a.yearOverYear || {};

  yearlyAddPageHeader_(
    slide,
    `${data.year} Annual Performance Overview`,
    "Annual billing and hours performance summary",
  );

  const cards = [
    ["Total Hours", yearlyFormatNumber_(a.hours), s.blue],
    ["Net Paid", yearlyFormatNumber_(a.paid), s.green],
    ["Net Owed", yearlyFormatNumber_(a.owed), s.orange],
    ["Net Hours", yearlyFormatNumber_(a.netHours), s.navy],
  ];

  cards.forEach((card, index) => {
    yearlyAddKpiCard_(
      slide,
      28 + index * 168,
      108,
      156,
      68,
      card[0],
      card[1],
      card[2],
    );
  });

  // Collection and debt exposure.
  yearlyAddRect_(slide, 28, 190, 320, 72, s.white, {
    border: s.border,
  });

  yearlyAddText_(slide, "COLLECTION RATE", 42, 201, 140, 13, {
    fontSize: 8,
    bold: true,
    color: s.muted,
  });

  yearlyAddText_(
    slide,
    yearlyFormatPercent_(a.collectionRate),
    42,
    220,
    130,
    27,
    { fontSize: 20, bold: true, color: s.green },
  );

  yearlyAddRect_(slide, 372, 190, 320, 72, s.white, {
    border: s.border,
  });

  yearlyAddText_(slide, "DEBT EXPOSURE", 386, 201, 140, 13, {
    fontSize: 8,
    bold: true,
    color: s.muted,
  });

  yearlyAddText_(
    slide,
    yearlyFormatPercent_(a.debtExposureRate),
    386,
    220,
    130,
    27,
    { fontSize: 20, bold: true, color: s.orange },
  );

  // Year-over-year comparisons.
  yearlyAddText_(slide, "YEAR-OVER-YEAR CHANGE", 28, 278, 250, 15, {
    fontSize: 9,
    bold: true,
    color: s.navy,
  });

  const comparisons = [
    ["Hours", yoy.hours],
    ["Paid Hours", yoy.paid],
    ["Owed Hours", yoy.owed],
    ["Net Hours", yoy.netHours],
  ];

  comparisons.forEach((item, index) => {
    const x = 28 + index * 168;
    const value = yearlyFormatPercent_(item[1]);

    yearlyAddRect_(slide, x, 299, 156, 49, s.white, {
      border: s.border,
    });

    yearlyAddText_(slide, item[0], x + 10, 306, 136, 12, {
      fontSize: 8,
      color: s.muted,
    });

    yearlyAddText_(slide, value, x + 10, 322, 136, 18, {
      fontSize: 12,
      bold: true,
      color: s.text,
    });
  });

  // Current-year targets only.
  if (data.target) {
    const t = data.target;

    yearlyAddText_(
      slide,
      `Annual Target: ${yearlyFormatNumber_(t.annualTarget)} hrs`,
      28,
      354,
      300,
      13,
      { fontSize: 8, bold: true, color: s.blue },
    );

    yearlyAddText_(
      slide,
      `YTD Progress: ${yearlyFormatPercent_(t.ytdProgress)}  |  Annual Progress: ${yearlyFormatPercent_(t.annualProgress)}`,
      330,
      354,
      360,
      13,
      { fontSize: 8, color: s.muted },
    );
  }

  yearlyAddFooter_(slide, 1, data.year);
}

function createYearlyMonthlySlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;

  yearlyAddPageHeader_(
    slide,
    "Monthly Performance Trends",
    `Monthly hours and billing performance for ${data.year}`,
  );

  const months = sortReportMonthsJanToDec_(data.monthly || []);

  // ---------------------------------------------------------
  // TWO-COLUMN MONTHLY CHARTS
  // ---------------------------------------------------------

  const chartTop = 112;
  const leftX = 28;
  const rightX = 372;

  // CHART 1: MONTHLY HOURS

  yearlyAddText_(slide, "MONTHLY HOURS", leftX, chartTop, 250, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  const hoursChartX = leftX + 8;
  const hoursChartY = chartTop + 23;
  const hoursChartW = 300;
  const hoursChartH = 57;
  const hoursSlotWidth = hoursChartW / Math.max(months.length, 1);
  const hoursBarWidth = 13;
  const hoursGap = 11;

  const validHours = months
    .map((month) => Number(month.hours))
    .filter(
      (value, index) =>
        months[index].hours !== null &&
        months[index].hours !== undefined &&
        months[index].hours !== "" &&
        Number.isFinite(value),
    );

  const maxHours = Math.max(1, ...validHours);

  yearlyAddLine_(
    slide,
    hoursChartX,
    hoursChartY + hoursChartH,
    hoursChartX + hoursChartW,
    hoursChartY + hoursChartH,
    s.border,
  );

  months.forEach((month, index) => {
    const slotX = hoursChartX + index * hoursSlotWidth;
    const x = slotX + (hoursSlotWidth - hoursBarWidth) / 2;
    const value = Number(month.hours);

    if (
      month.hours !== null &&
      month.hours !== undefined &&
      month.hours !== "" &&
      Number.isFinite(value)
    ) {
      const barHeight = Math.max(2, (value / maxHours) * hoursChartH);

      yearlyAddRect_(
        slide,
        x,
        hoursChartY + hoursChartH - barHeight,
        hoursBarWidth,
        barHeight,
        s.blue,
      );

      yearlyAddText_(
        slide,
        yearlyFormatNumber_(value),
        x - 7,
        hoursChartY + hoursChartH - barHeight - 9,
        hoursBarWidth + 14,
        8,
        {
          fontSize: 4.8,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(
      slide,
      month.label || "",
      slotX,
      hoursChartY + hoursChartH + 3,
      hoursSlotWidth,
      8,
      {
        fontSize: 5,
        align: "center",
        color: s.muted,
      },
    );
  });

  // CHART 2: PAID VS UNPAID HOURS

  yearlyAddText_(slide, "PAID VS UNPAID HOURS", rightX, chartTop, 200, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  yearlyAddRect_(slide, rightX + 177, chartTop + 2, 7, 7, s.green);

  yearlyAddText_(slide, "Paid", rightX + 187, chartTop, 35, 11, {
    fontSize: 6,
    color: s.muted,
  });

  yearlyAddRect_(slide, rightX + 232, chartTop + 2, 7, 7, s.orange);

  yearlyAddText_(slide, "Unpaid", rightX + 242, chartTop, 45, 11, {
    fontSize: 6,
    color: s.muted,
  });

  const billingChartX = rightX + 7;
  const billingChartY = chartTop + 23;
  const billingChartW = 300;
  const billingChartH = 57;
  const billingBarWidth = 6;
  const billingBarGap = 2;

  const billingMonths = months;

  const billingValues = billingMonths.flatMap((month) => [
    month.paidHours == null || month.paidHours === ""
      ? null
      : Number(month.paidHours),
    month.unpaidHours == null || month.unpaidHours === ""
      ? null
      : Number(month.unpaidHours),
  ]);

  const validBillingValues = billingValues.filter(
    (value) => value !== null && Number.isFinite(value),
  );

  const maxBillingHours = Math.max(1, ...validBillingValues);

  const billingSlotWidth =
    billingMonths.length > 0
      ? billingChartW / billingMonths.length
      : billingChartW;

  yearlyAddLine_(
    slide,
    billingChartX,
    billingChartY + billingChartH,
    billingChartX + billingChartW,
    billingChartY + billingChartH,
    s.border,
  );

  billingMonths.forEach((month, index) => {
    const slotX = billingChartX + index * billingSlotWidth;
    const groupWidth = billingBarWidth * 2 + billingBarGap;
    const x = slotX + (billingSlotWidth - groupWidth) / 2;

    const paid =
      month.paidHours == null || month.paidHours === ""
        ? null
        : Number(month.paidHours);

    const unpaid =
      month.unpaidHours == null || month.unpaidHours === ""
        ? null
        : Number(month.unpaidHours);

    const paidHeight =
      paid !== null && Number.isFinite(paid) && paid > 0
        ? Math.max(2, (paid / maxBillingHours) * billingChartH)
        : 0;

    const unpaidHeight =
      unpaid !== null && Number.isFinite(unpaid) && unpaid > 0
        ? Math.max(2, (unpaid / maxBillingHours) * billingChartH)
        : 0;

    if (paidHeight) {
      const paidY = billingChartY + billingChartH - paidHeight;

      yearlyAddRect_(slide, x, paidY, billingBarWidth, paidHeight, s.green);

      // Paid value label
      yearlyAddText_(
        slide,
        compactYearlyValue_(paid),
        x - 9,
        paidY - 8,
        billingSlotWidth,
        7,
        {
          fontSize: 4,
          align: "center",
          color: s.muted,
        },
      );
    }

    if (unpaidHeight) {
      const unpaidX = x + billingBarWidth + billingBarGap;
      const unpaidY = billingChartY + billingChartH - unpaidHeight;

      yearlyAddRect_(
        slide,
        unpaidX,
        unpaidY,
        billingBarWidth,
        unpaidHeight,
        s.orange,
      );

      // Unpaid value label
      yearlyAddText_(
        slide,
        compactYearlyValue_(unpaid),
        unpaidX - 9,
        unpaidY - 8,
        billingSlotWidth,
        7,
        {
          fontSize: 4,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(
      slide,
      month.label || "",
      slotX,
      billingChartY + billingChartH + 3,
      billingSlotWidth,
      8,
      {
        fontSize: 5,
        align: "center",
        color: s.muted,
      },
    );
  });

  // ---------------------------------------------------------
  // TWO-COLUMN BILLING CHARTS
  // ---------------------------------------------------------

  const billingSectionY = 250;
  const billingSectionChartY = billingSectionY + 25;
  const billingSectionChartH = 75;

  // CHART 3: INVOICED HOURS

  yearlyAddText_(slide, "INVOICED HOURS", leftX, billingSectionY, 250, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  const invoicedValues = months.map((month) =>
    month.invoicedHours == null || month.invoicedHours === ""
      ? null
      : Number(month.invoicedHours),
  );

  const validInvoiced = invoicedValues.filter(
    (value) => value !== null && Number.isFinite(value),
  );

  const maxInvoiced = Math.max(1, ...validInvoiced);

  const billingChartBarWidth = 13;
  const billingChartGap = 11;
  const invoicedChartX = leftX + 8;
  const invoicedChartW = 300;
  const invoicedSlotWidth = invoicedChartW / Math.max(months.length, 1);

  yearlyAddLine_(
    slide,
    invoicedChartX,
    billingSectionChartY + billingSectionChartH,
    invoicedChartX + invoicedChartW,
    billingSectionChartY + billingSectionChartH,
    s.border,
  );

  months.forEach((month, index) => {
    const value = invoicedValues[index];
    const slotX = invoicedChartX + index * invoicedSlotWidth;
    const x = slotX + (invoicedSlotWidth - billingChartBarWidth) / 2;

    if (value !== null && Number.isFinite(value) && value > 0) {
      const barHeight = Math.max(
        2,
        (value / maxInvoiced) * billingSectionChartH,
      );

      const barY = billingSectionChartY + billingSectionChartH - barHeight;

      yearlyAddRect_(slide, x, barY, billingChartBarWidth, barHeight, s.blue);

      yearlyAddText_(
        slide,
        yearlyFormatNumber_(value),
        x - 7,
        barY - 9,
        billingChartBarWidth + 14,
        8,
        {
          fontSize: 4.8,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(
      slide,
      month.label || "",
      slotX,
      billingSectionChartY + billingSectionChartH + 3,
      invoicedSlotWidth,
      8,
      {
        fontSize: 5,
        align: "center",
        color: s.muted,
      },
    );
  });

  // CHART 4: COLLECTION RATE

  yearlyAddText_(slide, "COLLECTION RATE", rightX, billingSectionY, 250, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  const collectionValues = months.map((month) => {
    const rawValue = month.collectionRate;

    if (rawValue == null || rawValue === "") return null;

    const number = Number(rawValue);

    if (!Number.isFinite(number)) return null;

    return Math.abs(number) <= 1 ? number * 100 : number;
  });

  const collectionChartX = rightX + 8;
  const collectionChartW = 300;
  const maxCollection = 100;
  const collectionSlotWidth = collectionChartW / Math.max(months.length, 1);

  yearlyAddLine_(
    slide,
    collectionChartX,
    billingSectionChartY + billingSectionChartH,
    collectionChartX + collectionChartW,
    billingSectionChartY + billingSectionChartH,
    s.border,
  );

  months.forEach((month, index) => {
    const value = collectionValues[index];

    const slotX = collectionChartX + index * collectionSlotWidth;
    const x = slotX + (collectionSlotWidth - billingChartBarWidth) / 2;

    if (value !== null && Number.isFinite(value) && value > 0) {
      const barHeight = Math.max(
        2,
        (Math.min(value, maxCollection) / maxCollection) * billingSectionChartH,
      );

      const barY = billingSectionChartY + billingSectionChartH - barHeight;

      yearlyAddRect_(slide, x, barY, billingChartBarWidth, barHeight, s.green);

      yearlyAddText_(
        slide,
        `${value.toFixed(0)}%`,
        x - 7,
        barY - 9,
        billingChartBarWidth + 14,
        8,
        {
          fontSize: 4.8,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(
      slide,
      month.label || "",
      slotX,
      billingSectionChartY + billingSectionChartH + 3,
      collectionSlotWidth,
      8,
      {
        fontSize: 5,
        align: "center",
        color: s.muted,
      },
    );
  });

  yearlyAddFooter_(slide, 2, data.year);
}

function createYearlyClientsSlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;

  yearlyAddPageHeader_(
    slide,
    "Client Billing & Exposure",
    `Top 10 clients ranked in ${data.year}`,
  );

  const clients = (data.clients || []).slice(0, 10);

  const columns = [
    { label: "RANK", x: 36, w: 45 },
    { label: "CLIENT", x: 88, w: 250 },
    { label: "HOURS", x: 350, w: 75 },
    { label: "PAID", x: 435, w: 75 },
    { label: "OWED", x: 520, w: 75 },
    { label: "NET", x: 605, w: 75 },
  ];

  yearlyAddRect_(slide, 28, 112, 664, 29, s.navy);

  columns.forEach((column) => {
    yearlyAddText_(slide, column.label, column.x, 120, column.w, 12, {
      fontSize: 7,
      bold: true,
      color: s.white,
      align: column.label === "CLIENT" ? "left" : "right",
    });
  });

  if (!clients.length) {
    yearlyAddText_(
      slide,
      "No client billing records were found for this year.",
      45,
      165,
      600,
      20,
      { fontSize: 10, color: s.muted },
    );
  }

  const rowHeight = 19;

  clients.forEach((client, index) => {
    const y = 141 + index * rowHeight;

    if (index % 2 === 0) {
      yearlyAddRect_(slide, 28, y, 664, rowHeight, s.white);
    }

    const values = [
      [String(client.rank || index + 1), columns[0]],
      [String(client.client || "").trim(), columns[1]],
      [yearlyFormatNumber_(client.hours), columns[2]],
      [yearlyFormatNumber_(client.paid), columns[3]],
      [yearlyFormatNumber_(client.owed), columns[4]],
      [yearlyFormatNumber_(client.netHours), columns[5]],
    ];

    values.forEach(([value, column]) => {
      yearlyAddText_(slide, value, column.x, y + 3, column.w, 13, {
        fontSize: 8,
        color: column.label === "OWED" ? s.orange : s.text,
        bold: column.label === "CLIENT",
        align: column.label === "CLIENT" ? "left" : "right",
      });
    });
  });

  yearlyAddText_(
    slide,
    "This table shows the top 10 clients by owed hours, not the complete client list.",
    32,
    350,
    650,
    10,
    { fontSize: 7, color: s.muted },
  );

  yearlyAddFooter_(slide, 3, data.year);
}

function createYearlyReportSlides_(
  slides,
  reportData,
  onProgress,
  presentationId,
) {
  if (!Array.isArray(slides) || slides.length !== 3) {
    throw new Error("Yearly report requires exactly three slides.");
  }

  if (!presentationId) {
    throw new Error("A presentation ID is required for batch rendering.");
  }

  const builders = [
    {
      page: "Annual Performance Overview",
      build: () => createYearlyOverviewSlide_(slides[0], reportData),
    },
    {
      page: "Monthly Performance Trends",
      build: () => createYearlyMonthlySlide_(slides[1], reportData),
    },
    {
      page: "Client Billing & Exposure",
      build: () => createYearlyClientsSlide_(slides[2], reportData),
    },
  ];

  builders.forEach(({ page, build }, index) => {
    try {
      onProgress?.(`Preparing ${page}`);

      // Build the page locally. No Slides API calls happen here.
      build();

      onProgress?.(`Saving ${page}`);

      // Submit the page's queued requests.
      yearlyFlushSlideRequests_(presentationId, slides[index]);
    } catch (error) {
      throw new Error(`[YEARLY_REPORT_PAGE: ${page}] ${error.message}`, {
        cause: error,
      });
    }
  });
}

/**
 * =========================================================
 * YEARLY REPORT — GOOGLE SLIDES API RENDERER
 * =========================================================
 *
 * Each page is represented by a lightweight rendering context.
 * Drawing helpers queue API requests instead of calling SlidesApp.
 */

const YEARLY_SLIDES_BATCH_SIZE = 450;

function yearlyCreateSlideContext_(pageObjectId) {
  return {
    pageObjectId,
    groups: [],
    requestCount: 0,
  };
}

function yearlyNextSlideObjectId_(prefix = "gcb") {
  const id = `${prefix}_${Utilities.getUuid().replace(/-/g, "")}`;

  // Slides API object IDs must be 5–50 characters.
  return id.slice(0, 50);
}

function yearlyHexToRgb_(value) {
  if (typeof value !== "string") {
    throw new Error(`Invalid slide color: ${value}`);
  }

  let hex = value.trim().replace(/^#/, "");

  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    hex = hex
      .split("")
      .map((char) => char + char)
      .join("");
  }

  if (!/^[0-9a-fA-F]{6}$/.test(hex)) {
    throw new Error(`Unsupported slide color: ${value}`);
  }

  return {
    red: parseInt(hex.slice(0, 2), 16) / 255,
    green: parseInt(hex.slice(2, 4), 16) / 255,
    blue: parseInt(hex.slice(4, 6), 16) / 255,
  };
}

function yearlyPt_(magnitude) {
  return {
    magnitude: Number(magnitude),
    unit: "PT",
  };
}

function yearlyAddSlideRequestGroup_(slide, requests) {
  if (!slide || !Array.isArray(slide.groups)) {
    throw new Error("Invalid yearly slide rendering context.");
  }

  if (!Array.isArray(requests) || !requests.length) {
    return;
  }

  slide.groups.push(requests);
  slide.requestCount += requests.length;
}

/**
 * Creates one text box and applies its formatting.
 * All operations are queued for batchUpdate.
 */
function yearlyAddText_(slide, text, x, y, w, h, options = {}) {
  const content = String(text ?? "");
  const objectId = yearlyNextSlideObjectId_("gcb_text");

  const requests = [
    {
      createShape: {
        objectId,
        shapeType: "TEXT_BOX",
        elementProperties: {
          pageObjectId: slide.pageObjectId,
          size: {
            width: yearlyPt_(w),
            height: yearlyPt_(h),
          },
          transform: {
            scaleX: 1,
            scaleY: 1,
            translateX: Number(x),
            translateY: Number(y),
            unit: "PT",
          },
        },
      },
    },
  ];

  if (content) {
    requests.push({
      insertText: {
        objectId,
        insertionIndex: 0,
        text: content,
      },
    });

    requests.push({
      updateTextStyle: {
        objectId,
        textRange: {
          type: "ALL",
        },
        style: {
          fontFamily: "Arial",
          fontSize: yearlyPt_(options.fontSize || 10),
          foregroundColor: {
            opaqueColor: {
              rgbColor: yearlyHexToRgb_(
                options.color || YEARLY_SLIDE_STYLE.text,
              ),
            },
          },
          bold: Boolean(options.bold),
        },
        fields: "fontFamily,fontSize,foregroundColor,bold",
      },
    });

    requests.push({
      updateParagraphStyle: {
        objectId,
        textRange: {
          type: "ALL",
        },
        style: {
          alignment:
            options.align === "center"
              ? "CENTER"
              : options.align === "right"
                ? "END"
                : "START",
        },
        fields: "alignment",
      },
    });

    requests.push({
      updateShapeProperties: {
        objectId,
        shapeProperties: {
          contentAlignment: options.valign === "middle" ? "MIDDLE" : "TOP",
        },
        fields: "contentAlignment",
      },
    });
  }

  yearlyAddSlideRequestGroup_(slide, requests);

  return objectId;
}

/**
 * Creates a rectangle with fill and optional border.
 */
function yearlyAddRect_(slide, x, y, w, h, fill, options = {}) {
  const objectId = yearlyNextSlideObjectId_("gcb_rect");
  const fillRgb = yearlyHexToRgb_(fill);

  const shapeProperties = {
    shapeBackgroundFill: {
      solidFill: {
        color: {
          rgbColor: fillRgb,
        },
      },
    },
  };

  let fields = "shapeBackgroundFill.solidFill.color";

  if (options.border) {
    shapeProperties.outline = {
      outlineFill: {
        solidFill: {
          color: {
            rgbColor: yearlyHexToRgb_(options.border),
          },
        },
      },
      weight: {
        magnitude: options.borderWidth || 1,
        unit: "PT",
      },
    };

    fields += ",outline.outlineFill.solidFill.color,outline.weight";
  } else {
    shapeProperties.outline = {
      propertyState: "NOT_RENDERED",
    };

    fields += ",outline.propertyState";
  }

  yearlyAddSlideRequestGroup_(slide, [
    {
      createShape: {
        objectId,
        shapeType: "RECTANGLE",
        elementProperties: {
          pageObjectId: slide.pageObjectId,
          size: {
            width: yearlyPt_(w),
            height: yearlyPt_(h),
          },
          transform: {
            scaleX: 1,
            scaleY: 1,
            translateX: Number(x),
            translateY: Number(y),
            unit: "PT",
          },
        },
      },
    },
    {
      updateShapeProperties: {
        objectId,
        shapeProperties,
        fields,
      },
    },
  ]);

  return objectId;
}

/**
 * Creates and styles a straight line.
 */
function yearlyAddLine_(slide, x1, y1, x2, y2, color, weight = 1) {
  const objectId = yearlyNextSlideObjectId_("gcb_line");

  yearlyAddSlideRequestGroup_(slide, [
    {
      createLine: {
        objectId,
        lineCategory: "STRAIGHT",
        elementProperties: {
          pageObjectId: slide.pageObjectId,
          size: {
            width: yearlyPt_(Math.abs(x2 - x1)),
            height: yearlyPt_(Math.abs(y2 - y1)),
          },
          transform: {
            scaleX: x2 >= x1 ? 1 : -1,
            scaleY: y2 >= y1 ? 1 : -1,
            translateX: Number(x1),
            translateY: Number(y1),
            unit: "PT",
          },
        },
      },
    },
    {
      updateLineProperties: {
        objectId,
        lineProperties: {
          lineFill: {
            solidFill: {
              color: {
                rgbColor: yearlyHexToRgb_(color),
              },
            },
          },
          weight: yearlyPt_(weight),
        },
        fields: "lineFill.solidFill.color,weight",
      },
    },
  ]);

  return objectId;
}

/**
 * Sends queued requests in chunks.
 * Each element's dependent requests remain in the same chunk.
 */
function yearlyFlushSlideRequests_(presentationId, slide) {
  let batch = [];
  let batchNumber = 0;

  const flush = () => {
    if (!batch.length) return;

    batchNumber++;

    Slides.Presentations.batchUpdate(
      {
        requests: batch,
      },
      presentationId,
    );

    batch = [];
  };

  slide.groups.forEach((group) => {
    if (
      batch.length &&
      batch.length + group.length > YEARLY_SLIDES_BATCH_SIZE
    ) {
      flush();
    }

    batch.push(...group);
  });

  flush();

  console.info(
    `[YEARLY_RENDER] Slide ${slide.pageObjectId}: ` +
      `${slide.requestCount} requests across ${batchNumber} batches`,
  );

  slide.groups = [];
}

// =========================================================
// MONTHLY SLIDE BUILDERS
// =========================================================

function monthlyAddPageHeader_(slide, title, subtitle) {
  const s = YEARLY_SLIDE_STYLE;

  yearlyAddRect_(slide, 0, 0, s.width, s.height, s.background);

  yearlyAddText_(slide, "GCB | BILLING & HOURS", 28, 16, 300, 15, {
    fontSize: 8,
    bold: true,
    color: s.blue,
  });

  yearlyAddText_(slide, title, 28, 38, 620, 30, {
    fontSize: 21,
    bold: true,
    color: s.navy,
  });

  yearlyAddText_(slide, subtitle, 28, 70, 650, 18, {
    fontSize: 9,
    color: s.muted,
  });

  yearlyAddLine_(slide, 28, 94, 692, 94, s.border, 1);
}

function monthlyAddFooter_(slide, pageNumber, period) {
  const s = YEARLY_SLIDE_STYLE;

  yearlyAddLine_(slide, 28, 382, 692, 382, s.border, 1);

  yearlyAddText_(
    slide,
    `GCB Monthly Performance Report | ${period}`,
    28,
    386,
    450,
    12,
    { fontSize: 7, color: s.muted },
  );

  yearlyAddText_(slide, `${pageNumber} / 3`, 650, 386, 42, 12, {
    fontSize: 7,
    color: s.muted,
    align: "right",
  });
}

function monthlyFormatValue_(value) {
  return yearlyFormatNumber_(value);
}

function monthlyFormatRate_(value) {
  return yearlyFormatPercent_(value);
}

function monthlyAddMetricRow_(slide, label, value, y, accent) {
  const s = YEARLY_SLIDE_STYLE;

  yearlyAddRect_(slide, 28, y, 664, 36, s.white, {
    border: s.border,
  });

  yearlyAddRect_(slide, 28, y, 4, 36, accent);

  yearlyAddText_(slide, label, 44, y + 10, 330, 15, {
    fontSize: 9,
    color: s.text,
  });

  yearlyAddText_(slide, value, 500, y + 8, 175, 18, {
    fontSize: 11,
    bold: true,
    color: s.navy,
    align: "right",
  });
}

function createMonthlyOverviewSlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;
  const overview = data.overview;
  const period = data.reportPeriod;

  const periodLabel = `${period.monthName} ${period.year}`;

  monthlyAddPageHeader_(
    slide,
    "Monthly Performance Overview",
    `Billing and hours performance summary | ${periodLabel}`,
  );

  const cards = [
    ["Total Hours", monthlyFormatValue_(overview.totalHours), s.blue],
    ["Paid", monthlyFormatValue_(overview.paid), s.green],
    ["Unpaid", monthlyFormatValue_(overview.unpaid), s.orange],
    ["Outstanding", monthlyFormatValue_(overview.outstanding), s.red],
  ];

  cards.forEach((card, index) => {
    yearlyAddKpiCard_(
      slide,
      28 + index * 168,
      112,
      156,
      68,
      card[0],
      card[1],
      card[2],
    );
  });

  // Collection rate
  yearlyAddRect_(slide, 28, 198, 320, 76, s.white, {
    border: s.border,
  });

  yearlyAddText_(slide, "COLLECTION RATE", 44, 210, 180, 13, {
    fontSize: 8,
    bold: true,
    color: s.muted,
  });

  yearlyAddText_(
    slide,
    monthlyFormatRate_(overview.collectionRate),
    44,
    231,
    200,
    27,
    {
      fontSize: 21,
      bold: true,
      color: s.green,
    },
  );

  // Unpaid rate
  yearlyAddRect_(slide, 372, 198, 320, 76, s.white, {
    border: s.border,
  });

  yearlyAddText_(slide, "UNPAID RATE", 388, 210, 180, 13, {
    fontSize: 8,
    bold: true,
    color: s.muted,
  });

  yearlyAddText_(
    slide,
    monthlyFormatRate_(overview.unpaidRate),
    388,
    231,
    200,
    27,
    {
      fontSize: 21,
      bold: true,
      color: s.orange,
    },
  );

  // Additional billing indicators
  yearlyAddText_(slide, "BILLING BREAKDOWN", 28, 292, 250, 15, {
    fontSize: 9,
    bold: true,
    color: s.navy,
  });

  const breakdown = [
    ["Invoiced Hours", monthlyFormatValue_(overview.invoiced), s.blue],
    ["Invoiced Rate", monthlyFormatRate_(overview.invoicedRate), s.navy],
    ["Unpaid Hours", monthlyFormatValue_(overview.unpaid), s.orange],
    ["Outstanding Hours", monthlyFormatValue_(overview.outstanding), s.red],
  ];

  breakdown.forEach((item, index) => {
    const x = 28 + index * 168;

    yearlyAddRect_(slide, x, 316, 156, 48, s.white, {
      border: s.border,
    });

    yearlyAddText_(slide, item[0], x + 9, 322, 138, 11, {
      fontSize: 7,
      color: s.muted,
    });

    yearlyAddText_(slide, item[1], x + 9, 338, 138, 17, {
      fontSize: 11,
      bold: true,
      color: item[2],
    });
  });

  monthlyAddFooter_(slide, 1, periodLabel);
}

function createMonthlyTrendsSlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;
  const months = sortReportMonthsJanToDec_(data.trends || []);
  const period = data.reportPeriod;

  const periodLabel = `${period.monthName} ${period.year}`;

  monthlyAddPageHeader_(
    slide,
    "Monthly Performance Trends",
    `Hours and billing trends from January through ${periodLabel}`,
  );

  const chartTop = 112;
  const chartHeight = 65;
  const chartWidth = 300;
  const leftX = 28;
  const rightX = 372;

  // ---------------------------------------------------------
  // CHART 1: TOTAL HOURS
  // ---------------------------------------------------------

  yearlyAddText_(slide, "TOTAL HOURS", leftX, chartTop, 250, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  const hoursValues = months.map((month) =>
    month.totalHours == null ? null : Number(month.totalHours),
  );

  const validHours = hoursValues.filter(
    (value) => value !== null && Number.isFinite(value),
  );

  const maxHours = Math.max(1, ...validHours);
  const barWidth = Math.min(18, chartWidth / Math.max(months.length * 1.5, 1));
  const slotWidth = chartWidth / Math.max(months.length, 1);

  const hoursY = chartTop + 27;

  yearlyAddLine_(
    slide,
    leftX + 8,
    hoursY + chartHeight,
    leftX + 8 + chartWidth,
    hoursY + chartHeight,
    s.border,
  );

  months.forEach((month, index) => {
    const value = hoursValues[index];
    const x = leftX + 8 + index * slotWidth + (slotWidth - barWidth) / 2;

    if (value !== null && Number.isFinite(value) && value > 0) {
      const height = Math.max(2, (value / maxHours) * chartHeight);
      const y = hoursY + chartHeight - height;

      yearlyAddRect_(slide, x, y, barWidth, height, s.blue);

      yearlyAddText_(
        slide,
        compactYearlyValue_(value),
        x - 7,
        y - 9,
        barWidth + 14,
        8,
        {
          fontSize: 5,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(
      slide,
      month.label || "",
      leftX + 8 + index * slotWidth,
      hoursY + chartHeight + 4,
      slotWidth,
      8,
      {
        fontSize: 6,
        align: "center",
        color: s.muted,
      },
    );
  });

  // ---------------------------------------------------------
  // CHART 2: PAID VS UNPAID
  // ---------------------------------------------------------

  yearlyAddText_(slide, "PAID VS UNPAID", rightX, chartTop, 200, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  yearlyAddRect_(slide, rightX + 177, chartTop + 2, 7, 7, s.green);

  yearlyAddText_(slide, "Paid", rightX + 187, chartTop, 35, 11, {
    fontSize: 6,
    color: s.muted,
  });

  yearlyAddRect_(slide, rightX + 232, chartTop + 2, 7, 7, s.orange);

  yearlyAddText_(slide, "Unpaid", rightX + 242, chartTop, 45, 11, {
    fontSize: 6,
    color: s.muted,
  });

  const billingValues = months.flatMap((month) => [
    month.paid == null || month.paid === "" ? null : Number(month.paid),
    month.unpaid == null || month.unpaid === "" ? null : Number(month.unpaid),
  ]);

  const validBillingValues = billingValues.filter(
    (value) => value !== null && Number.isFinite(value),
  );

  const maxBilling = Math.max(1, ...validBillingValues);

  const billingY = chartTop + 27;
  const groupBarWidth = Math.min(7, barWidth / 2);
  const groupGap = 2;

  yearlyAddLine_(
    slide,
    rightX + 8,
    billingY + chartHeight,
    rightX + 8 + chartWidth,
    billingY + chartHeight,
    s.border,
  );

  months.forEach((month, index) => {
    const slotX = rightX + 8 + index * slotWidth;
    const groupWidth = groupBarWidth * 2 + groupGap;
    const x = slotX + (slotWidth - groupWidth) / 2;

    const paid =
      month.paid == null || month.paid === "" ? null : Number(month.paid);

    const unpaid =
      month.unpaid == null || month.unpaid === "" ? null : Number(month.unpaid);

    if (paid !== null && Number.isFinite(paid) && paid > 0) {
      const height = Math.max(2, (paid / maxBilling) * chartHeight);

      yearlyAddRect_(
        slide,
        x,
        billingY + chartHeight - height,
        groupBarWidth,
        height,
        s.green,
      );

      const valueLabelWidth = 28;

      yearlyAddText_(
        slide,
        compactYearlyValue_(paid),
        x + groupBarWidth / 2 - valueLabelWidth / 2,
        billingY + chartHeight - height - 8,
        valueLabelWidth,
        7,
        {
          fontSize: 3.5,
          align: "center",
          color: s.muted,
        },
      );
    }

    if (unpaid !== null && Number.isFinite(unpaid) && unpaid > 0) {
      const height = Math.max(2, (unpaid / maxBilling) * chartHeight);

      yearlyAddRect_(
        slide,
        x + groupBarWidth + groupGap,
        billingY + chartHeight - height,
        groupBarWidth,
        height,
        s.orange,
      );

      const valueLabelWidth = 28;
      const unpaidX = x + groupBarWidth + groupGap;

      yearlyAddText_(
        slide,
        compactYearlyValue_(unpaid),
        unpaidX + groupBarWidth / 2 - valueLabelWidth / 2,
        billingY + chartHeight - height - 8,
        valueLabelWidth,
        7,
        {
          fontSize: 3.5,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(
      slide,
      month.label || "",
      slotX,
      billingY + chartHeight + 4,
      slotWidth,
      8,
      {
        fontSize: 6,
        align: "center",
        color: s.muted,
      },
    );
  });

  // ---------------------------------------------------------
  // CHART 3: INVOICED HOURS
  // ---------------------------------------------------------

  const lowerY = 255;
  const lowerChartY = lowerY + 27;
  const lowerChartHeight = 65;

  yearlyAddText_(slide, "INVOICED HOURS", leftX, lowerY, 250, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  const invoicedValues = months.map((month) =>
    month.invoiced == null || month.invoiced === ""
      ? null
      : Number(month.invoiced),
  );

  const validInvoicedValues = invoicedValues.filter(
    (value) => value !== null && Number.isFinite(value),
  );

  const maxInvoiced = Math.max(1, ...validInvoicedValues);

  yearlyAddLine_(
    slide,
    leftX + 8,
    lowerChartY + lowerChartHeight,
    leftX + 8 + chartWidth,
    lowerChartY + lowerChartHeight,
    s.border,
  );

  months.forEach((month, index) => {
    const value = invoicedValues[index];
    const x = leftX + 8 + index * slotWidth + (slotWidth - barWidth) / 2;

    if (value !== null && Number.isFinite(value) && value > 0) {
      const height = Math.max(2, (value / maxInvoiced) * lowerChartHeight);

      const y = lowerChartY + lowerChartHeight - height;

      yearlyAddRect_(slide, x, y, barWidth, height, s.blue);

      yearlyAddText_(
        slide,
        compactYearlyValue_(value),
        x - 7,
        y - 9,
        barWidth + 14,
        8,
        {
          fontSize: 5,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(
      slide,
      month.label || "",
      leftX + 8 + index * slotWidth,
      lowerChartY + lowerChartHeight + 4,
      slotWidth,
      8,
      {
        fontSize: 6,
        align: "center",
        color: s.muted,
      },
    );
  });

  // ---------------------------------------------------------
  // CHART 4: COLLECTION RATE
  // ---------------------------------------------------------

  yearlyAddText_(slide, "COLLECTION RATE", rightX, lowerY, 250, 13, {
    fontSize: 8,
    bold: true,
    color: s.navy,
  });

  yearlyAddLine_(
    slide,
    rightX + 8,
    lowerChartY + lowerChartHeight,
    rightX + 8 + chartWidth,
    lowerChartY + lowerChartHeight,
    s.border,
  );

  months.forEach((month, index) => {
    const rawValue = month.collectionRate;
    const value =
      rawValue == null || rawValue === ""
        ? null
        : Math.abs(Number(rawValue)) <= 1
          ? Number(rawValue) * 100
          : Number(rawValue);

    const x = rightX + 8 + index * slotWidth + (slotWidth - barWidth) / 2;

    if (value !== null && Number.isFinite(value) && value > 0) {
      const height = (Math.min(value, 100) / 100) * lowerChartHeight;
      const y = lowerChartY + lowerChartHeight - height;

      yearlyAddRect_(slide, x, y, barWidth, height, s.green);

      yearlyAddText_(
        slide,
        `${value.toFixed(0)}%`,
        x - 5,
        y - 9,
        barWidth + 10,
        8,
        {
          fontSize: 5,
          align: "center",
          color: s.muted,
        },
      );
    }

    yearlyAddText_(
      slide,
      month.label || "",
      rightX + 8 + index * slotWidth,
      lowerChartY + lowerChartHeight + 4,
      slotWidth,
      8,
      {
        fontSize: 6,
        align: "center",
        color: s.muted,
      },
    );
  });

  monthlyAddFooter_(slide, 2, periodLabel);
}

function createMonthlyBillingSlide_(slide, data) {
  const s = YEARLY_SLIDE_STYLE;
  const overview = data.overview;
  const period = data.reportPeriod;

  const periodLabel = `${period.monthName} ${period.year}`;

  monthlyAddPageHeader_(
    slide,
    "Monthly Billing Breakdown",
    `Billing status and collection indicators | ${periodLabel}`,
  );

  const rows = [
    ["Total Hours", overview.totalHours, s.blue],
    ["Paid", overview.paid, s.green],
    ["Unpaid", overview.unpaid, s.orange],
    ["Invoiced", overview.invoiced, s.blue],
    ["Outstanding", overview.outstanding, s.red],
  ];

  yearlyAddRect_(slide, 28, 112, 664, 29, s.navy);

  yearlyAddText_(slide, "BILLING CATEGORY", 44, 120, 330, 12, {
    fontSize: 7,
    bold: true,
    color: s.white,
  });

  yearlyAddText_(slide, "HOURS", 500, 120, 160, 12, {
    fontSize: 7,
    bold: true,
    color: s.white,
    align: "right",
  });

  rows.forEach((item, index) => {
    const y = 141 + index * 34;

    yearlyAddRect_(
      slide,
      28,
      y,
      664,
      34,
      index % 2 === 0 ? s.white : s.background,
      { border: s.border },
    );

    yearlyAddRect_(slide, 28, y, 4, 34, item[2]);

    yearlyAddText_(slide, item[0], 44, y + 10, 330, 14, {
      fontSize: 9,
      color: s.text,
      bold: true,
    });

    yearlyAddText_(slide, monthlyFormatValue_(item[1]), 500, y + 9, 160, 15, {
      fontSize: 10,
      bold: true,
      color: s.navy,
      align: "right",
    });
  });

  // ---------------------------------------------------------
  // RATE SUMMARY
  // ---------------------------------------------------------

  yearlyAddText_(slide, "BILLING RATES", 28, 332, 200, 14, {
    fontSize: 9,
    bold: true,
    color: s.navy,
  });

  const rates = [
    ["Collection", overview.collectionRate, s.green],
    ["Unpaid", overview.unpaidRate, s.orange],
    ["Invoiced", overview.invoicedRate, s.blue],
  ];

  rates.forEach((item, index) => {
    const x = 28 + index * 224;

    yearlyAddRect_(slide, x, 350, 208, 27, s.white, {
      border: s.border,
    });

    yearlyAddText_(slide, item[0], x + 10, 357, 80, 12, {
      fontSize: 7,
      color: s.muted,
    });

    yearlyAddText_(slide, monthlyFormatRate_(item[1]), x + 95, 355, 100, 15, {
      fontSize: 10,
      bold: true,
      color: item[2],
      align: "right",
    });
  });

  monthlyAddFooter_(slide, 3, periodLabel);
}

function createMonthlyReportSlides_(
  slides,
  reportData,
  onProgress,
  presentationId,
) {
  if (!Array.isArray(slides) || slides.length !== 3) {
    throw new Error("Monthly report requires exactly three slides.");
  }

  if (!presentationId) {
    throw new Error("A presentation ID is required for batch rendering.");
  }

  const builders = [
    {
      page: "Monthly Performance Overview",
      build: () => createMonthlyOverviewSlide_(slides[0], reportData),
    },
    {
      page: "Monthly Performance Trends",
      build: () => createMonthlyTrendsSlide_(slides[1], reportData),
    },
    {
      page: "Monthly Billing Breakdown",
      build: () => createMonthlyBillingSlide_(slides[2], reportData),
    },
  ];

  builders.forEach(({ page, build }, index) => {
    try {
      onProgress?.(`Preparing ${page}`);

      build();

      onProgress?.(`Saving ${page}`);

      yearlyFlushSlideRequests_(presentationId, slides[index]);
    } catch (error) {
      throw new Error(`[MONTHLY_REPORT_PAGE: ${page}] ${error.message}`, {
        cause: error,
      });
    }
  });
}

// admin

/**
 * Validates the required source sheets for organization-wide reports.
 *
 * Every enabled manager must have all required sheets.
 * Missing sheets or failed sheet access block report generation.
 */
function validateOrganizationReportSourceSheets_(managers, reportType) {
  const requiredSheetsByType = {
    monthly: [
      "Billing Analytics",
      "Monthly Hours Log",
    ],
    yearly: [
      "Other Analytics",
      "Monthly Hours Log",
      "Billing Analytics",
      "Log - Yearly Summary",
    ],
  };

  const normalizedType = String(reportType || "")
    .trim()
    .toLowerCase();

  const requiredSheets = requiredSheetsByType[normalizedType];

  if (!requiredSheets) {
    throw new Error(
      `Unsupported organization report type: ${reportType}.`,
    );
  }

  if (!Array.isArray(managers) || !managers.length) {
    throw new Error(
      "Cannot validate organization report sources because no managers were provided.",
    );
  }

  const errors = [];

  managers.forEach((manager) => {
    const spreadsheet = manager.spreadsheet;
    const managerLabel =
      manager.managerName || manager.managerId || "Unknown manager";

    if (!spreadsheet) {
      errors.push(
        `${managerLabel}: operational spreadsheet is unavailable.`,
      );
      return;
    }

    requiredSheets.forEach((sheetName) => {
      try {
        const sheet = spreadsheet.getSheetByName(sheetName);

        if (!sheet) {
          errors.push(
            `${managerLabel}: required sheet "${sheetName}" is missing.`,
          );
          return;
        }

        // Verify that the sheet can actually be accessed.
        sheet.getRange(1, 1).getValue();

      } catch (error) {
        errors.push(
          `${managerLabel}: unable to read "${sheetName}". ${error.message || error}`,
        );
      }
    });
  });

  if (errors.length) {
    throw new Error(
      `Organization ${normalizedType} report generation blocked. Source validation failed:\n\n` +
        errors.map((error) => `• ${error}`).join("\n"),
    );
  }

  return {
    reportType: normalizedType,
    managerCount: managers.length,
    validatedSheets: requiredSheets,
  };
}