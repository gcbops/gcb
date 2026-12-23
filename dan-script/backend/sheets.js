function openSpreadsheetById(spreadsheetId) {
  if (!spreadsheetId) {
    throw new Error("Spreadsheet ID is required.");
  }

  return SpreadsheetApp.openById(spreadsheetId);
}

function getMainSpreadsheet() {
  const ssId =
    PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID");

  if (ssId) {
    return openSpreadsheetById(ssId);
  }

  return SpreadsheetApp.getActiveSpreadsheet();
}

function getSheet(name) {
  return getMainSpreadsheet().getSheetByName(name);
}

function getSheetSafe(name) {
  return getSheet(name) || null;
}

function sheetExists(sessionId, signature, name) {
  const session = requireCapability(sessionId, signature, "clients.view");

  if (!name || !String(name).trim()) {
    return false;
  }

  try {
    const workspace = getManagerWorkspaceForSession_(session);
    const managerSS = workspace.spreadsheet;
    const normalizedName = normalizeText(String(name).trim());

    return managerSS
      .getSheets()
      .some((sheet) => normalizeText(sheet.getName()) === normalizedName);
  } catch (err) {
    logResponse(`sheetExists error: ${err?.message || String(err)}`);
    return false;
  }
}

function getFirstEmptyRow(sheet, col = 1, startRow = 1) {
  const lastRow = sheet.getLastRow();

  if (lastRow < startRow) {
    return startRow;
  }

  const values = sheet
    .getRange(startRow, col, lastRow - startRow + 1, 1)
    .getValues();

  const index = values.findIndex(([value]) => value === "" || value == null);

  return index >= 0 ? index + startRow : lastRow + 1;
}

function reorderActiveClientSheets() {
  const managers = getManagers_();
  const results = [];

  const processedSpreadsheetIds = new Set();

  managers.forEach((manager) => {
    const spreadsheetId = String(manager?.spreadsheetId || "").trim();

    if (!manager?.managerId || !spreadsheetId) {
      results.push({
        managerId: manager?.managerId || null,
        success: false,
        error: "Manager ID or operational spreadsheet ID is missing.",
      });
      return;
    }

    if (processedSpreadsheetIds.has(spreadsheetId)) {
      results.push({
        managerId: manager.managerId,
        success: false,
        error: "Operational spreadsheet ID is assigned more than once.",
      });
      return;
    }

    processedSpreadsheetIds.add(spreadsheetId);

    try {
      const ss = openSpreadsheetById(spreadsheetId);
      const clientNamesSheet = ss.getSheetByName("Client Names");

      if (!clientNamesSheet) {
        throw new Error('Sheet "Client Names" was not found.');
      }

      const lastRow = clientNamesSheet.getLastRow();

      if (lastRow < 2) {
        results.push({
          managerId: manager.managerId,
          success: true,
          reorderedCount: 0,
          message: "No client names found.",
        });
        return;
      }

      const readNames = (column) => [
        ...new Set(
          clientNamesSheet
            .getRange(2, column, lastRow - 1, 1)
            .getDisplayValues()
            .flat()
            .map((name) => name.trim())
            .filter(Boolean),
        ),
      ];

      const clientNames = readNames(1);
      const activeClientNames = readNames(9);
      const clientSheetNames = new Set(clientNames);

      const sheets = ss.getSheets();
      const sheetsByName = new Map(
        sheets.map((sheet) => [sheet.getName(), sheet]),
      );

      // Preserve the relative order of non-client/system sheets.
      const systemSheets = sheets.filter(
        (sheet) => !clientSheetNames.has(sheet.getName()),
      );

      let targetIndex = systemSheets.length + 1;
      let reorderedCount = 0;
      let missingSheetCount = 0;

      activeClientNames.forEach((clientName) => {
        const sheet = sheetsByName.get(clientName);

        if (!sheet) {
          missingSheetCount++;

          console.warn(
            `[Client Sheets][${manager.managerId}] Sheet not found: ${clientName}`,
          );

          return;
        }

        ss.setActiveSheet(sheet);
        ss.moveActiveSheet(targetIndex++);
        reorderedCount++;
      });

      results.push({
        managerId: manager.managerId,
        success: missingSheetCount === 0,
        reorderedCount,
        missingSheetCount,
      });
    } catch (error) {
      results.push({
        managerId: manager.managerId,
        success: false,
        error: String(error?.message || error).slice(0, 300),
      });
    }
  });

  return {
    success: results.every((result) => result.success),
    results,
  };
}

function getExternalSheetTemplate_() {
  const templateId = String(
    PropertiesService.getScriptProperties().getProperty(
      "EXTERNAL_SHEET_TEMPLATE_ID",
    ) || "",
  ).trim();

  if (!templateId) {
    throw new Error("EXTERNAL_SHEET_TEMPLATE_ID is not configured.");
  }

  return {
    spreadsheetId: templateId,
    spreadsheet: openSpreadsheetById(templateId),
  };
}

function applyFormulaToMainSheets(sessionId, signature, cellRef, formula) {
  requireRole(sessionId, signature, "admin");

  const validatedCellRef = Validation.cellReference(cellRef, "Cell reference");
  const validatedFormula = Validation.formula(formula, "Formula");

  try {
    let updated = 0;
    let failed = 0;
    const results = [];

    /**
     * Apply the formula to actual client sheets and BLANK.
     */
    function applyToSpreadsheet(ss, managerId = null, spreadsheetId = "") {
      const clientNames = new Set(getClientSheetsListFromSpreadsheet_(ss));

      let spreadsheetUpdated = 0;
      let spreadsheetFailed = 0;

      ss.getSheets().forEach((sheet) => {
        const name = sheet.getName();

        if (!clientNames.has(name) && name !== "BLANK") {
          return;
        }

        try {
          sheet.getRange(validatedCellRef).setFormula(validatedFormula);

          updated++;
          spreadsheetUpdated++;
        } catch (error) {
          failed++;
          spreadsheetFailed++;

          console.warn(
            `[Main Sheets] Unable to update ${managerId || "Template"} → ` +
              `${name}!${validatedCellRef}:`,
            error,
          );
        }
      });

      results.push({
        target: managerId ? "manager" : "template",
        managerId,
        spreadsheetId,
        success: spreadsheetFailed === 0,
        updated: spreadsheetUpdated,
        failed: spreadsheetFailed,
      });

      return {
        updated: spreadsheetUpdated,
        failed: spreadsheetFailed,
      };
    }

    // ---------------------------------------------------------
    // 1. Update manager operational spreadsheets
    // ---------------------------------------------------------

    const managers = getManagers_();

    managers.forEach((manager) => {
      const managerId = manager?.managerId || null;
      const spreadsheetId = String(manager?.spreadsheetId || "").trim();

      if (!spreadsheetId) {
        failed++;

        results.push({
          target: "manager",
          managerId,
          success: false,
          updated: 0,
          failed: 1,
          error: "Manager operational spreadsheet ID is missing.",
        });

        return;
      }

      try {
        const ss = openSpreadsheetById(spreadsheetId);

        applyToSpreadsheet(ss, managerId, spreadsheetId);

        const result = results[results.length - 1];

        logResponse(
          `Main formula update: manager ${managerId}, ` +
            `cell ${validatedCellRef}, updated ${result.updated}, ` +
            `failed ${result.failed}.`,
        );
      } catch (error) {
        failed++;

        results.push({
          target: "manager",
          managerId,
          spreadsheetId,
          success: false,
          updated: 0,
          failed: 1,
          error: String(error?.message || error).slice(0, 300),
        });

        console.warn(
          `[Main Sheets] Unable to process manager ${managerId}:`,
          error,
        );
      }
    });

    // ---------------------------------------------------------
    // 2. Update the main sheet template
    // ---------------------------------------------------------

    const templateId = String(
      PropertiesService.getScriptProperties().getProperty(
        "MAIN_SHEET_TEMPLATE_ID",
      ) || "",
    ).trim();

    if (!templateId) {
      failed++;

      results.push({
        target: "template",
        success: false,
        updated: 0,
        failed: 1,
        error: "MAIN_SHEET_TEMPLATE_ID is not configured.",
      });
    } else {
      try {
        const templateSS = openSpreadsheetById(templateId);

        const templateResult = applyToSpreadsheet(templateSS, null, templateId);

        logResponse(
          `Main template formula update: cell ${validatedCellRef}, ` +
            `updated ${templateResult.updated}, ` +
            `failed ${templateResult.failed}.`,
        );
      } catch (error) {
        failed++;

        results.push({
          target: "template",
          spreadsheetId: templateId,
          success: false,
          updated: 0,
          failed: 1,
          error: String(error?.message || error).slice(0, 300),
        });

        console.warn(
          "[Main Sheets] Unable to process main sheet template:",
          error,
        );
      }
    }

    return {
      success: failed === 0,
      cellRef: validatedCellRef,
      updated,
      failed,
      results,
    };
  } catch (error) {
    logResponse(`applyFormulaToMainSheets failed: ${error?.message || error}`);

    throw new Error(
      `Failed to apply formula to main sheets: ${error?.message || error}`,
    );
  }
}

function applyFormulaToExternalProjects(
  sessionId,
  signature,
  cellRef,
  formula,
) {
  requireRole(sessionId, signature, "admin");
  requireCapability(sessionId, signature, "clients.manage");

  const validatedCellRef = Validation.cellReference(cellRef, "Cell reference");
  const validatedFormula = Validation.formula(formula, "Formula");

  try {
    const { targets, errors } = getAllManagerExternalSpreadsheetTargets_();

    let updated = 0;
    let failed = errors.length;

    const results = errors.map((item) => ({
      spreadsheetId: null,
      managerId: item.managerId,
      success: false,
      error: item.error,
    }));

    targets.forEach((target) => {
      try {
        const externalSS = openSpreadsheetById(target.spreadsheetId);
        const projectsSheet = externalSS.getSheetByName("Projects");

        if (!projectsSheet) {
          throw new Error(
            `Sheet "Projects" was not found in "${externalSS.getName()}".`,
          );
        }

        projectsSheet.getRange(validatedCellRef).setFormula(validatedFormula);

        updated++;

        results.push({
          spreadsheetId: target.spreadsheetId,
          managerId: target.managerId,
          source: target.source,
          success: true,
        });

        logResponse(
          `Formula applied to ${externalSS.getName()} → ` +
            `Projects!${validatedCellRef}`,
        );
      } catch (error) {
        failed++;

        results.push({
          spreadsheetId: target.spreadsheetId,
          managerId: target.managerId,
          source: target.source,
          success: false,
          error: String(error?.message || error).slice(0, 300),
        });

        console.warn(
          `[External Projects] Unable to update spreadsheet ` +
            `${target.spreadsheetId}:`,
          error,
        );
      }
    });

    // ---------------------------------------------------------
    // UPDATE SHARED EXTERNAL SHEET TEMPLATE → PROJECTS
    // ---------------------------------------------------------

    try {
      const { spreadsheetId, spreadsheet: templateSS } =
        getExternalSheetTemplate_();

      const projectsSheet = templateSS.getSheetByName("Projects");

      if (!projectsSheet) {
        throw new Error(
          `Sheet "Projects" was not found in the external template.`,
        );
      }

      projectsSheet.getRange(validatedCellRef).setFormula(validatedFormula);

      updated++;

      results.push({
        target: "template",
        spreadsheetId,
        source: "external-template",
        sheetName: "Projects",
        success: true,
        updated: 1,
        failed: 0,
      });

      logResponse(
        `Formula applied to External Sheet Template → ` +
          `Projects!${validatedCellRef}`,
      );
    } catch (error) {
      failed++;

      results.push({
        target: "template",
        source: "external-template",
        success: false,
        updated: 0,
        failed: 1,
        error: String(error?.message || error).slice(0, 300),
      });

      console.warn(
        "[External Projects] Unable to update external template:",
        error,
      );
    }

    return {
      success: failed === 0,
      cellRef: validatedCellRef,
      updated,
      failed,
      results,
    };
  } catch (error) {
    logResponse(
      `applyFormulaToExternalProjects failed: ${error?.message || error}`,
    );

    throw new Error(
      `Failed to update external Projects sheets: ${error?.message || error}`,
    );
  }
}

function applyFormulaToExternalProjectSheets(
  sessionId,
  signature,
  cellRef,
  formula,
) {
  requireRole(sessionId, signature, "admin");
  requireCapability(sessionId, signature, "clients.manage");

  const validatedCellRef = Validation.cellReference(cellRef, "Cell reference");
  const validatedFormula = Validation.formula(formula, "Formula");

  try {
    const { targets, errors } = getAllManagerExternalSpreadsheetTargets_();

    let updated = 0;
    let failed = errors.length;

    const results = errors.map((item) => ({
      spreadsheetId: null,
      managerId: item.managerId,
      success: false,
      error: item.error,
    }));

    targets.forEach((target) => {
      let externalSS;
      let projectSheets;

      try {
        externalSS = openSpreadsheetById(target.spreadsheetId);
        projectSheets = getExternalProjectSheets_(externalSS);
      } catch (error) {
        failed++;

        results.push({
          spreadsheetId: target.spreadsheetId,
          managerId: target.managerId,
          source: target.source,
          success: false,
          updated: 0,
          failed: 1,
          error: String(error?.message || error).slice(0, 300),
        });

        console.warn(
          `[External Project Sheets] Unable to access spreadsheet ` +
            `${target.spreadsheetId}:`,
          error,
        );

        return;
      }

      let spreadsheetUpdated = 0;
      let spreadsheetFailed = 0;

      projectSheets.forEach((sheet) => {
        try {
          sheet.getRange(validatedCellRef).setFormula(validatedFormula);

          updated++;
          spreadsheetUpdated++;

          logResponse(
            `Formula applied to ${externalSS.getName()} → ` +
              `${sheet.getName()}!${validatedCellRef}`,
          );
        } catch (error) {
          failed++;
          spreadsheetFailed++;

          console.warn(
            `[External Project Sheets] Unable to update ` +
              `${externalSS.getName()} → ${sheet.getName()}:`,
            error,
          );
        }
      });

      results.push({
        spreadsheetId: target.spreadsheetId,
        managerId: target.managerId,
        source: target.source,
        success: spreadsheetFailed === 0,
        updated: spreadsheetUpdated,
        failed: spreadsheetFailed,
      });
    });

    // ---------------------------------------------------------
    // UPDATE SHARED EXTERNAL SHEET TEMPLATE → INTERNAL TABS
    // ---------------------------------------------------------

    try {
      const { spreadsheetId, spreadsheet: templateSS } =
        getExternalSheetTemplate_();

      const projectSheets = getExternalProjectSheets_(templateSS);

      if (!projectSheets.length) {
        throw new Error(
          "No eligible internal project tabs were found in the external template.",
        );
      }

      let templateUpdated = 0;
      let templateFailed = 0;

      projectSheets.forEach((sheet) => {
        try {
          sheet.getRange(validatedCellRef).setFormula(validatedFormula);

          updated++;
          templateUpdated++;

          logResponse(
            `Formula applied to External Sheet Template → ` +
              `${sheet.getName()}!${validatedCellRef}`,
          );
        } catch (error) {
          failed++;
          templateFailed++;

          console.warn(
            `[External Template] Unable to update ${sheet.getName()}:`,
            error,
          );
        }
      });

      results.push({
        target: "template",
        spreadsheetId,
        source: "external-template",
        success: templateFailed === 0,
        updated: templateUpdated,
        failed: templateFailed,
      });
    } catch (error) {
      failed++;

      results.push({
        target: "template",
        source: "external-template",
        success: false,
        updated: 0,
        failed: 1,
        error: String(error?.message || error).slice(0, 300),
      });

      console.warn(
        "[External Project Sheets] Unable to update external template:",
        error,
      );
    }

    return {
      success: failed === 0,
      cellRef: validatedCellRef,
      updated,
      failed,
      results,
    };
  } catch (error) {
    logResponse(
      `applyFormulaToExternalProjectSheets failed: ` +
        `${error?.message || error}`,
    );

    throw new Error(
      `Failed to update external project sheets: ` +
        `${error?.message || error}`,
    );
  }
}

function applyFormulaInjection(
  sessionId,
  signature,
  target,
  scope,
  sheetName,
  cellRef,
  formula,
  requestId = "",
) {
  requireRole(sessionId, signature, "admin");

  const startedAt = new Date();
  const validatedTarget = String(target || "").trim();
  const validatedScope = String(scope || "").trim();
  const validatedSheetName = String(sheetName || "").trim();
  const validatedRequestId = String(requestId || "").trim();

  const validScopes = {
    main: ["all", "individual"],
    "external-main": ["all", "project", "individual"],
  };

  const logOperation = (status, result = {}, error = "") => {
    const results = Array.isArray(result.results) ? result.results : [];

    const failedCount = Math.max(
      Number(result.failed) || 0,
      results.reduce(
        (total, item) =>
          total +
          (item.success === false ? Math.max(1, Number(item.failed) || 0) : 0),
        0,
      ),
    );

    const updatedCount = Math.max(0, Number(result.updated) || 0);

    const finalStatus =
      status === "FAILED"
        ? "FAILED"
        : failedCount > 0
          ? updatedCount > 0
            ? "PARTIAL"
            : "FAILED"
          : "SUCCESS";

    const targetDescription = [
      validatedTarget,
      validatedScope,
      validatedSheetName || "All eligible sheets",
      result.cellRef || String(cellRef || ""),
    ].join(" | ");

    try {
      recordGcbOperationLog_({
        startedAt,
        completedAt: new Date(),
        durationMs: Date.now() - startedAt.getTime(),

        requestId: validatedRequestId,

        category: "TEMPLATE",
        operation: "APPLY_FORMULA",
        status: finalStatus,
        trigger: "REQUEST_MANAGER",

        processed: updatedCount + failedCount,
        succeeded: updatedCount,
        failed: failedCount,

        target: targetDescription,

        message:
          `Formula injection ${finalStatus.toLowerCase()}. ` +
          `Updated: ${updatedCount}, Failed: ${failedCount}.`,

        error:
          error ||
          (failedCount > 0
            ? results
                .filter((item) => item.success === false)
                .map(
                  (item) =>
                    `${item.managerId || item.target || "Unknown"}: ${item.error || "Update failed"}`,
                )
                .join(" | ")
                .slice(0, 2000)
            : ""),
      });
    } catch (loggingError) {
      console.error(
        "[FormulaInjection] Operation logging failed:",
        loggingError,
      );
    }
  };

  try {
    if (!Object.prototype.hasOwnProperty.call(validScopes, validatedTarget)) {
      throw new Error("Invalid formula injection target.");
    }

    if (!validScopes[validatedTarget].includes(validatedScope)) {
      throw new Error("Invalid deployment scope for the selected target.");
    }

    if (validatedScope === "individual" && !validatedSheetName) {
      throw new Error("Please enter a sheet tab name.");
    }

    let result;

    if (validatedTarget === "main") {
      if (validatedScope === "all") {
        result = applyFormulaToMainSheets(
          sessionId,
          signature,
          cellRef,
          formula,
        );
      } else {
        result = applyFormulaToMainSheetTab_(
          sessionId,
          signature,
          validatedSheetName,
          cellRef,
          formula,
        );
      }
    } else if (validatedTarget === "external-main") {
      if (validatedScope === "all") {
        result = applyFormulaToExternalProjectSheets(
          sessionId,
          signature,
          cellRef,
          formula,
        );
      } else if (validatedScope === "project") {
        result = applyFormulaToExternalProjects(
          sessionId,
          signature,
          cellRef,
          formula,
        );
      } else {
        result = applyFormulaToExternalProjectTab_(
          sessionId,
          signature,
          validatedSheetName,
          cellRef,
          formula,
        );
      }
    } else {
      throw new Error("Unable to process formula injection request.");
    }

    if (!result || typeof result !== "object") {
      throw new Error("Formula injection returned an invalid result.");
    }

    logOperation("COMPLETED", result);

    return result;
  } catch (error) {
    logOperation("FAILED", {}, String(error?.message || error).slice(0, 2000));

    throw error;
  }
}

function applyFormulaToMainSheetTab_(
  sessionId,
  signature,
  sheetName,
  cellRef,
  formula,
) {
  requireRole(sessionId, signature, "admin");

  const validatedCellRef = Validation.cellReference(cellRef, "Cell reference");
  const validatedFormula = Validation.formula(formula, "Formula");
  const validatedSheetName = String(sheetName || "").trim();

  if (!validatedSheetName) {
    throw new Error("Please enter a sheet tab name.");
  }

  let updated = 0;
  let failed = 0;
  const results = [];

  function applyToSpreadsheet(ss, managerId, spreadsheetId) {
    try {
      // Individual deployment: allow ANY existing sheet tab.
      const sheet = ss.getSheetByName(validatedSheetName);

      if (!sheet) {
        throw new Error(
          `Sheet tab "${validatedSheetName}" was not found in this spreadsheet.`,
        );
      }

      sheet.getRange(validatedCellRef).setFormula(validatedFormula);

      updated++;

      results.push({
        target: managerId ? "manager" : "template",
        managerId,
        spreadsheetId,
        sheetName: validatedSheetName,
        success: true,
        updated: 1,
        failed: 0,
      });
    } catch (error) {
      failed++;

      results.push({
        target: managerId ? "manager" : "template",
        managerId,
        spreadsheetId,
        sheetName: validatedSheetName,
        success: false,
        updated: 0,
        failed: 1,
        error: String(error?.message || error).slice(0, 300),
      });
    }
  }

  getManagers_().forEach((manager) => {
    const managerId = manager?.managerId || null;
    const spreadsheetId = String(manager?.spreadsheetId || "").trim();

    if (!spreadsheetId) {
      failed++;

      results.push({
        target: "manager",
        managerId,
        success: false,
        updated: 0,
        failed: 1,
        error: "Manager operational spreadsheet ID is missing.",
      });

      return;
    }

    try {
      applyToSpreadsheet(
        openSpreadsheetById(spreadsheetId),
        managerId,
        spreadsheetId,
      );
    } catch (error) {
      failed++;

      results.push({
        target: "manager",
        managerId,
        spreadsheetId,
        success: false,
        updated: 0,
        failed: 1,
        error: String(error?.message || error).slice(0, 300),
      });
    }
  });

  const templateId = String(
    PropertiesService.getScriptProperties().getProperty(
      "MAIN_SHEET_TEMPLATE_ID",
    ) || "",
  ).trim();

  if (!templateId) {
    failed++;

    results.push({
      target: "template",
      success: false,
      updated: 0,
      failed: 1,
      error: "MAIN_SHEET_TEMPLATE_ID is not configured.",
    });
  } else {
    try {
      applyToSpreadsheet(openSpreadsheetById(templateId), null, templateId);
    } catch (error) {
      failed++;

      results.push({
        target: "template",
        spreadsheetId: templateId,
        success: false,
        updated: 0,
        failed: 1,
        error: String(error?.message || error).slice(0, 300),
      });
    }
  }

  return {
    success: failed === 0,
    target: "main",
    scope: "individual",
    sheetName: validatedSheetName,
    cellRef: validatedCellRef,
    updated,
    failed,
    results,
  };
}

function applyFormulaToExternalProjectTab_(
  sessionId,
  signature,
  sheetName,
  cellRef,
  formula,
) {
  requireRole(sessionId, signature, "admin");
  requireCapability(sessionId, signature, "clients.manage");

  const validatedSheetName = String(sheetName || "").trim();
  const validatedCellRef = Validation.cellReference(cellRef, "Cell reference");
  const validatedFormula = Validation.formula(formula, "Formula");

  const { targets, errors } = getAllManagerExternalSpreadsheetTargets_();

  let updated = 0;
  let failed = errors.length;

  const results = errors.map((item) => ({
    managerId: item.managerId,
    success: false,
    updated: 0,
    failed: 1,
    error: item.error,
  }));

  targets.forEach((target) => {
    try {
      const ss = openSpreadsheetById(target.spreadsheetId);
      const sheet = ss.getSheetByName(validatedSheetName);

      if (!sheet) {
        throw new Error(`Sheet tab "${validatedSheetName}" was not found.`);
      }

      sheet.getRange(validatedCellRef).setFormula(validatedFormula);
      updated++;

      results.push({
        managerId: target.managerId,
        spreadsheetId: target.spreadsheetId,
        source: target.source,
        sheetName: validatedSheetName,
        success: true,
        updated: 1,
        failed: 0,
      });
    } catch (error) {
      failed++;

      results.push({
        managerId: target.managerId,
        spreadsheetId: target.spreadsheetId,
        source: target.source,
        sheetName: validatedSheetName,
        success: false,
        updated: 0,
        failed: 1,
        error: String(error?.message || error).slice(0, 300),
      });
    }
  });

  // ---------------------------------------------------------
  // UPDATE SHARED EXTERNAL SHEET TEMPLATE → SPECIFIC TAB
  // ---------------------------------------------------------

  try {
    const { spreadsheetId, spreadsheet: templateSS } =
      getExternalSheetTemplate_();

    const sheet = templateSS.getSheetByName(validatedSheetName);

    if (!sheet) {
      throw new Error(
        `Sheet tab "${validatedSheetName}" was not found in the external template.`,
      );
    }

    sheet.getRange(validatedCellRef).setFormula(validatedFormula);

    updated++;

    results.push({
      target: "template",
      spreadsheetId,
      source: "external-template",
      sheetName: validatedSheetName,
      success: true,
      updated: 1,
      failed: 0,
    });

    logResponse(
      `Formula applied to External Sheet Template → ` +
        `${validatedSheetName}!${validatedCellRef}`,
    );
  } catch (error) {
    failed++;

    results.push({
      target: "template",
      source: "external-template",
      success: false,
      updated: 0,
      failed: 1,
      error: String(error?.message || error).slice(0, 300),
    });

    console.warn(
      "[External Project Tab] Unable to update external template:",
      error,
    );
  }

  return {
    success: failed === 0,
    target: "external-main",
    scope: "individual",
    sheetName: validatedSheetName,
    cellRef: validatedCellRef,
    updated,
    failed,
    results,
  };
}

/* =========================================================
   FORMULA CLONE
   ========================================================= */

function getFormulaCloneSource_(target, sheetName, sessionId, signature) {
  let spreadsheet;

  if (target === "main") {
    const templateId = String(
      PropertiesService.getScriptProperties().getProperty(
        "MAIN_SHEET_TEMPLATE_ID",
      ) || "",
    ).trim();

    if (!templateId) {
      throw new Error("MAIN_SHEET_TEMPLATE_ID is not configured.");
    }

    spreadsheet = openSpreadsheetById(templateId);
  } else if (target === "external-main") {
    requireCapability(sessionId, signature, "clients.manage");
    spreadsheet = getExternalSheetTemplate_().spreadsheet;
  } else {
    throw new Error("Invalid formula clone target.");
  }

  const sheet = spreadsheet.getSheetByName(sheetName);

  if (!sheet) {
    throw new Error(
      `Source tab "${sheetName}" was not found in the selected template.`,
    );
  }

  return { spreadsheet, sheet };
}

function getFormulaCloneDestinationTargets_(target) {
  let result;

  if (target === "main") {
    const managers = getManagers_();

    Logger.log(
      "[Formula Clone] Main manager count: %s",
      Array.isArray(managers) ? managers.length : "NOT AN ARRAY",
    );

    if (!Array.isArray(managers)) {
      throw new Error("getManagers_() did not return an array.");
    }

    result = {
      targets: managers.map((manager) => ({
        managerId: manager?.managerId || "",
        spreadsheetId: String(manager?.spreadsheetId || "").trim(),
        source: "manager-main",
      })),
      errors: [],
    };
  } else if (target === "external-main") {
    result = getAllManagerExternalSpreadsheetTargets_();
  } else {
    throw new Error("Invalid formula clone target.");
  }

  Logger.log(
    "[Formula Clone] Target: %s | Targets: %s | Errors: %s",
    target,
    result?.targets?.length ?? "INVALID",
    result?.errors?.length ?? "INVALID",
  );

  (result?.targets || []).forEach((item, index) => {
    Logger.log(
      "[Formula Clone] Destination %s | Manager: %s | Spreadsheet ID present: %s | Source: %s",
      index + 1,
      item.managerId || "Unknown",
      Boolean(item.spreadsheetId),
      item.source || "",
    );
  });

  return result;
}

function inspectFormulaCloneDestinations_(
  target,
  sheetName,
  sessionId,
  signature,
) {
  const { targets = [], errors = [] } =
    getFormulaCloneDestinationTargets_(target);

  if (!Array.isArray(targets) || !targets.length) {
    throw new Error(
      `No destination spreadsheets were resolved for target "${target}". ` +
        "Check manager spreadsheet discovery.",
    );
  }

  const eligible = [];
  const skipped = errors.map((item) => ({
    managerId: item.managerId || "",
    spreadsheetId: "",
    success: false,
    reason: item.error || "Unable to resolve destination spreadsheet.",
  }));

  targets.forEach((targetInfo) => {
    const spreadsheetId = String(
      targetInfo?.spreadsheetId || "",
    ).trim();

    if (!spreadsheetId) {
      skipped.push({
        managerId: targetInfo?.managerId || "",
        spreadsheetId: "",
        success: false,
        reason: "Destination spreadsheet ID is missing.",
      });
      return;
    }

    try {
      const ss = openSpreadsheetById(spreadsheetId);
      const sheet = ss.getSheetByName(sheetName);

      if (!sheet) {
        skipped.push({
          managerId: targetInfo.managerId || "",
          spreadsheetId,
          spreadsheetName: ss.getName(),
          success: false,
          reason: `Destination tab "${sheetName}" does not exist.`,
        });
        return;
      }

      eligible.push({
        managerId: targetInfo.managerId || "",
        spreadsheetId,
        spreadsheetName: ss.getName(),
        sheetName,
        sheet,
        source: targetInfo.source || "",
      });
    } catch (error) {
      skipped.push({
        managerId: targetInfo.managerId || "",
        spreadsheetId,
        success: false,
        reason: String(error?.message || error).slice(0, 300),
      });
    }
  });

  return { eligible, skipped };
}

/**
 * Generates a TXT snapshot of the current destination tabs.
 * Includes formulas and displayed static values.
 */
function buildFormulaCloneBackupTxt_(destinations, target, sheetName) {
  const lines = [
    "GCB Formula Clone - Destination Backup",
    `Target: ${target}`,
    `Source Tab: ${sheetName}`,
    `Exported: ${Utilities.formatDate(
      new Date(),
      Session.getScriptTimeZone(),
      "yyyy-MM-dd HH:mm:ss",
    )}`,
    "",
  ];

  destinations.forEach((destination) => {
    const sheet = destination.sheet;
    const lastRow = sheet.getLastRow();
    const lastColumn = sheet.getLastColumn();

    lines.push("==================================================");
    lines.push(`Manager: ${destination.managerId || "Unknown"}`);
    lines.push(`Spreadsheet: ${destination.spreadsheetName}`);
    lines.push(`Spreadsheet ID: ${destination.spreadsheetId}`);
    lines.push(`Sheet Tab: ${destination.sheetName}`);
    lines.push("==================================================");

    if (!lastRow || !lastColumn) {
      lines.push("[No populated cells]");
      lines.push("");
      return;
    }

    const range = sheet.getRange(1, 1, lastRow, lastColumn);
    const formulas = range.getFormulas();
    const values = range.getDisplayValues();

    for (let row = 0; row < lastRow; row++) {
      for (let column = 0; column < lastColumn; column++) {
        const formula = formulas[row][column];
        const value = values[row][column];

        const cell = `${columnToLetter_(column + 1)}${row + 1}`;

        if (formula) {
          lines.push(`${cell}: ${formula}`);
        } else if (value !== "") {
          const safeValue = value
            .replace(/\r?\n/g, "\\n")
            .replace(/\r/g, "\\r");

          lines.push(`${cell} = **${safeValue}**`);
        }
      }
    }

    lines.push("");
  });

  return lines.join("\n");
}

/**
 * Creates a persistent Formula Clone deployment record
 * inside its dedicated operation folder.
 */
function createFormulaCloneDeploymentState_(
  operationId,
  data,
  operationFolder,
) {
  const id = String(operationId || "").trim();

  if (!id) {
    throw new Error("Formula Clone operation ID is required.");
  }

  if (!operationFolder || !operationFolder.getId()) {
    throw new Error(
      "A valid Formula Clone operation folder is required.",
    );
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(10000)) {
    throw new Error(
      "Unable to create the Formula Clone deployment record. Please retry.",
    );
  }

  let file = null;
  let registryKey = "";
  let registryWritten = false;

  try {
    const properties = PropertiesService.getScriptProperties();

    const existing = findFormulaCloneDeploymentState_(id);

    if (existing) {
      throw new Error(
        "A deployment with this operation ID already exists.",
      );
    }

    const now = new Date().toISOString();

    const state = {
      ...data,
      operationId: id,
      status: "initialized",
      phase: "backups",
      revision: 1,
      createdAt: now,
      updatedAt: now,
    };

    file = operationFolder.createFile(
      `Formula Clone Deployment - ${id}.json`,
      JSON.stringify(state, null, 2),
      MimeType.PLAIN_TEXT,
    );

    registryKey = getFormulaCloneRegistryKey_(id);

    const registry = {
      operationId: id,
      fileId: file.getId(),
      folderId: operationFolder.getId(),
      status: "initialized",
      createdAt: now,
    };

    properties.setProperty(
      registryKey,
      JSON.stringify(registry),
    );

    registryWritten = true;

    return {
      fileId: file.getId(),
      folderId: operationFolder.getId(),
      state,
    };

  } catch (error) {
    if (file && !registryWritten) {
      try {
        const registered = registryKey
          ? PropertiesService.getScriptProperties()
              .getProperty(registryKey)
          : null;

        // Do not trash a file if its registry was actually committed.
        if (!registered) {
          file.setTrashed(true);
        }
      } catch (cleanupError) {
        console.error(
          "[FormulaClone] Could not clean up deployment state file:",
          cleanupError,
        );
      }
    }

    throw error;

  } finally {
    lock.releaseLock();
  }
}

/**
 * Finds a deployment state file by operation ID.
 *
 * Supports:
 * 1. New registry-based operation folders.
 * 2. Existing legacy JSON files in the backup root.
 */
function findFormulaCloneDeploymentState_(operationId) {
  const id = String(operationId || "").trim();

  if (!id) {
    throw new Error("Formula Clone operation ID is required.");
  }

  const properties = PropertiesService.getScriptProperties();
  const registryKey = getFormulaCloneRegistryKey_(id);
  const registryRaw = properties.getProperty(registryKey);

  // NEW: Resolve deployment through its registry entry.
  if (registryRaw) {
    let registry;

    try {
      registry = JSON.parse(registryRaw);
    } catch (error) {
      throw new Error(
        `Formula Clone registry is invalid for operation ${id}.`,
      );
    }

    if (!registry.fileId) {
      throw new Error(
        `Formula Clone registry has no state file ID for operation ${id}.`,
      );
    }

    let file;

    try {
      file = DriveApp.getFileById(registry.fileId);
    } catch (error) {
      throw new Error(
        `Formula Clone state file is missing for operation ${id}.`,
      );
    }

    const state = JSON.parse(file.getBlob().getDataAsString());

    if (String(state.operationId || "") !== id) {
      throw new Error(
        `Formula Clone state file does not match operation ${id}.`,
      );
    }

    return {
      fileId: file.getId(),
      file,
      folderId: registry.folderId || "",
      state,
      legacy: false,
    };
  }

  // LEGACY: Existing deployments stored JSON files in the root folder.
  const rootFolder = getFormulaCloneBackupRoot_();

  const fileName = `Formula Clone Deployment - ${id}.json`;
  const files = rootFolder.getFilesByName(fileName);

  if (!files.hasNext()) {
    return null;
  }

  const file = files.next();

  // Never silently choose between duplicate legacy records.
  if (files.hasNext()) {
    throw new Error(
      `Multiple legacy Formula Clone deployment records were found for operation ${id}. Manual review is required.`,
    );
  }

  const state = JSON.parse(file.getBlob().getDataAsString());

  if (String(state.operationId || "") !== id) {
    throw new Error(
      `Legacy Formula Clone state does not match operation ${id}.`,
    );
  }

  return {
    fileId: file.getId(),
    file,
    folderId: "",
    state,
    legacy: true,
  };
}

const FORMULA_CLONE_INITIALIZATION = {
  PROPERTY_PREFIX: "FORMULA_CLONE_INIT_RESERVATION_",
  DURATION_MS: 10 * 60 * 1000,
  LOCK_TIMEOUT_MS: 10000,
};

/**
 * Reserves an operation ID for initialization.
 *
 * Only one execution can initialize a given operation ID.
 * Existing deployments are returned instead of being recreated.
 */
function reserveFormulaCloneInitialization_(operationId) {
  const id = String(operationId || "").trim();

  if (!id) {
    throw new Error("Formula Clone operation ID is required.");
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(FORMULA_CLONE_INITIALIZATION.LOCK_TIMEOUT_MS)) {
    throw new Error(
      "Unable to coordinate Formula Clone initialization. Please retry.",
    );
  }

  try {
    const properties = PropertiesService.getScriptProperties();

    // Check both new registry-based and legacy deployments.
    const existing = findFormulaCloneDeploymentState_(id);

    if (existing) {
      return {
        acquired: false,
        existing,
      };
    }

    const propertyKey = FORMULA_CLONE_INITIALIZATION.PROPERTY_PREFIX + id;

    const now = Date.now();
    const existingRaw = properties.getProperty(propertyKey);

    if (existingRaw) {
      let reservation = null;

      try {
        reservation = JSON.parse(existingRaw);
      } catch (error) {
        reservation = null;
      }

      if (
        reservation &&
        reservation.token &&
        Number(reservation.expiresAt) > now
      ) {
        throw new Error(
          "This Formula Clone operation is already being initialized. " +
            "Please wait and try again.",
        );
      }
    }

    const token = Utilities.getUuid();

    const reservation = {
      operationId: id,
      token,
      acquiredAt: now,
      expiresAt: now + FORMULA_CLONE_INITIALIZATION.DURATION_MS,
    };

    properties.setProperty(propertyKey, JSON.stringify(reservation));

    return {
      acquired: true,
      operationId: id,
      token,
      propertyKey,
      expiresAt: reservation.expiresAt,
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Releases an initialization reservation only if its token matches.
 */
function releaseFormulaCloneInitialization_(reservation) {
  if (
    !reservation ||
    !reservation.acquired ||
    !reservation.token ||
    !reservation.propertyKey
  ) {
    return false;
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(FORMULA_CLONE_INITIALIZATION.LOCK_TIMEOUT_MS)) {
    console.warn(
      "[FormulaClone] Could not acquire lock to release initialization reservation.",
    );

    return false;
  }

  try {
    const properties = PropertiesService.getScriptProperties();

    const currentRaw = properties.getProperty(reservation.propertyKey);

    if (!currentRaw) {
      return false;
    }

    let current;

    try {
      current = JSON.parse(currentRaw);
    } catch (error) {
      return false;
    }

    if (current.token !== reservation.token) {
      return false;
    }

    properties.deleteProperty(reservation.propertyKey);

    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Reads a deployment state.
 */
function getFormulaCloneDeploymentState_(operationId) {
  const record = findFormulaCloneDeploymentState_(operationId);

  if (!record) {
    throw new Error("Formula clone deployment was not found.");
  }

  return record;
}


/**
 * Saves deployment state with revision and optional worker-lease protection.
 *
 * When leaseToken is supplied, the current execution must own the
 * active worker lease for this operation.
 *
 * Existing non-worker callers can continue using the two-argument form.
 */
function saveFormulaCloneDeploymentState_(
  fileId,
  state,
  leaseToken,
) {
  if (!fileId || !state || typeof state !== "object") {
    throw new Error("Invalid Formula Clone deployment state.");
  }

  const operationId = String(state.operationId || "").trim();

  if (leaseToken && !operationId) {
    throw new Error(
      "Operation ID is required when saving with a worker lease.",
    );
  }

  const lock = LockService.getScriptLock();
  const alreadyHeld = lock.hasLock();

  if (!alreadyHeld && !lock.tryLock(10000)) {
    throw new Error(
      "Unable to save Formula Clone deployment state. Please retry.",
    );
  }

  try {
    // Verify worker ownership when this is a batch save.
    if (leaseToken) {
      const properties = PropertiesService.getScriptProperties();
      const propertyKey = getFormulaCloneWorkerLeaseKey_(operationId);
      const leaseRaw = properties.getProperty(propertyKey);

      if (!leaseRaw) {
        throw new Error(
          "FORMULA_CLONE_LEASE_LOST: Worker lease no longer exists.",
        );
      }

      let currentLease;

      try {
        currentLease = JSON.parse(leaseRaw);
      } catch (error) {
        throw new Error(
          "FORMULA_CLONE_LEASE_LOST: Worker lease is invalid.",
        );
      }

      if (
        currentLease.token !== leaseToken ||
        Number(currentLease.expiresAt) <= Date.now()
      ) {
        throw new Error(
          "FORMULA_CLONE_LEASE_LOST: Worker ownership expired or was replaced.",
        );
      }
    }

    const file = DriveApp.getFileById(fileId);

    let currentState;

    try {
      currentState = JSON.parse(
        file.getBlob().getDataAsString(),
      );
    } catch (error) {
      throw new Error(
        "The existing Formula Clone deployment state is invalid.",
      );
    }

    if (
      String(currentState.operationId || "") !== operationId
    ) {
      throw new Error(
        "Formula Clone state file does not match the current operation.",
      );
    }

    const currentRevision = Math.max(
      0,
      Number(currentState.revision) || 0,
    );

    const expectedRevision = Math.max(
      0,
      Number(state.revision) || 0,
    );

    if (currentRevision !== expectedRevision) {
      throw new Error(
        "FORMULA_CLONE_STATE_CONFLICT: " +
          `Expected revision ${expectedRevision}, ` +
          `but the stored deployment is at revision ${currentRevision}. ` +
          "The state was not overwritten.",
      );
    }

    const nextRevision = currentRevision + 1;
    const updatedAt = new Date().toISOString();

    const nextState = {
      ...state,
      revision: nextRevision,
      updatedAt,
    };

    file.setContent(
      JSON.stringify(nextState, null, 2),
    );

    // Update the caller's in-memory state only after a successful write.
    state.revision = nextRevision;
    state.updatedAt = updatedAt;

    return state;

  } finally {
    if (!alreadyHeld && lock.hasLock()) {
      lock.releaseLock();
    }
  }
}


/**
 * Initializes a resumable formula clone deployment.
 *
 * No destination is modified during initialization.
 */
function initializeFormulaCloneDeployment(
  sessionId,
  signature,
  operationId,
  target,
  sheetName,
  cloneMode,
  manualInputStrategy = "PRESERVE",
) {
  requireRole(sessionId, signature, "admin");

  const validatedOperationId = String(operationId || "").trim();
  const validatedTarget = String(target || "").trim();
  const validatedSheetName = String(sheetName || "").trim();
  const validatedMode = String(cloneMode || "").trim();

  const validatedManualInputStrategy =
    manualInputStrategy === "OVERRIDE" ? "OVERRIDE" : "PRESERVE";

  if (
    !validatedOperationId ||
    validatedOperationId.length > 150 ||
    !/^[a-zA-Z0-9_-]+$/.test(validatedOperationId)
  ) {
    throw new Error("Invalid formula clone operation ID.");
  }

  if (!["main", "external-main"].includes(validatedTarget)) {
    throw new Error("Invalid formula clone target.");
  }

  if (!validatedSheetName || validatedSheetName.length > 100) {
    throw new Error("Invalid source sheet tab.");
  }

  if (!["full", "formulas", "formatting"].includes(validatedMode)) {
    throw new Error("Invalid formula clone mode.");
  }

  const initializationReservation =
    reserveFormulaCloneInitialization_(validatedOperationId);

  // Another execution already initialized this operation.
  if (!initializationReservation.acquired) {
    const state = initializationReservation.existing.state;

    if (!state.sourceSnapshot || !state.sourceSnapshot.spreadsheetId) {
      throw new Error(
        "This deployment was initialized without a source snapshot. " +
          "Please use a new operation ID to start a consistent deployment.",
      );
    }

    if (
      state.target !== validatedTarget ||
      state.sheetName !== validatedSheetName ||
      state.cloneMode !== validatedMode
    ) {
      throw new Error(
        "This operation ID is already associated with another deployment.",
      );
    }

    return {
      success: true,
      alreadyInitialized: true,
      operationId: validatedOperationId,
      status: state.status,
      phase: state.phase,
      totalDestinations: (state.destinations || []).length,
    };
  }

  try {
    let operationFolder = null;
    let sourceSnapshot = null;
    let deployment = null;

    try {
      // Validate source before resolving destinations.
      const { sheet: sourceSheet } = getFormulaCloneSource_(
        validatedTarget,
        validatedSheetName,
        sessionId,
        signature,
      );

      const { eligible, skipped } = inspectFormulaCloneDestinations_(
        validatedTarget,
        validatedSheetName,
        sessionId,
        signature,
      );

      if (!eligible.length) {
        throw new Error("No eligible destination tabs were found.");
      }

      const destinations = eligible.map((item) => ({
        managerId: item.managerId || "",
        spreadsheetId: item.spreadsheetId,
        spreadsheetName: item.spreadsheetName,
        sheetName: item.sheetName,
        source: item.source || "",

        backupCompleted: false,
        deploymentCompleted: false,
        status: "Pending Backup",

        backup: null,
        txtBackup: null,
        error: "",
        details: null,
      }));

      // Create the dedicated folder for this operation.
      operationFolder = createFormulaCloneOperationFolder_(
        validatedOperationId,
        destinations.length === 1 ? destinations[0].managerId : "MULTI",
      );

      // Create one full-spreadsheet snapshot for all destinations.
      sourceSnapshot = createFormulaCloneSourceSnapshot_(
        sourceSheet.getParent(),
        validatedSheetName,
        operationFolder,
      );

      const stateData = {
        target: validatedTarget,
        sheetName: validatedSheetName,
        cloneMode: validatedMode,

        sourceSnapshot,

        sourceRows: sourceSnapshot.sourceRows,
        sourceColumns: sourceSnapshot.sourceColumns,

        destinations,
        skipped,

        updated: 0,
        failed: 0,
        backupCompleted: 0,
        deploymentCompleted: 0,
        results: [],

        manualInputStrategy: validatedManualInputStrategy,
      };

      // Create exactly one deployment state record.
      deployment = createFormulaCloneDeploymentState_(
        validatedOperationId,
        stateData,
        operationFolder,
      );

      recordFormulaCloneLifecycleLog_(stateData, {
        operation: "INITIALIZE_FORMULA_CLONE",
        status: "SUCCESS",
        processed: 0,
        succeeded: 0,
        failed: 0,
        message: "Formula Clone deployment initialized.",
      });

      return {
        success: true,
        operationId: validatedOperationId,
        status: deployment.state.status,
        phase: deployment.state.phase,
        totalDestinations: destinations.length,
        skippedCount: skipped.length,
      };
    } catch (error) {
      // Determine whether a deployment record was committed.
      // Never remove resources belonging to an existing deployment.
      let deploymentCommitted = Boolean(deployment);

      if (!deploymentCommitted) {
        try {
          const existing =
            findFormulaCloneDeploymentState_(validatedOperationId);

          deploymentCommitted = Boolean(existing);
        } catch (lookupError) {
          // If state ownership cannot be verified, do not delete
          // potentially committed deployment resources.
          console.error(
            "[FormulaClone] Could not verify deployment state:",
            lookupError,
          );

          deploymentCommitted = true;
        }
      }

      if (!deploymentCommitted) {
        if (sourceSnapshot && sourceSnapshot.spreadsheetId) {
          try {
            DriveApp.getFileById(sourceSnapshot.spreadsheetId).setTrashed(true);
          } catch (cleanupError) {
            console.error(
              "[FormulaClone] Could not clean up source snapshot:",
              cleanupError,
            );
          }
        }

        if (operationFolder) {
          try {
            operationFolder.setTrashed(true);
          } catch (cleanupError) {
            console.error(
              "[FormulaClone] Could not clean up operation folder:",
              cleanupError,
            );
          }
        }
      }

      throw error;
    }
  } finally {
    releaseFormulaCloneInitialization_(initializationReservation);
  }
}

/**
 * Returns the dated folder used for Formula Clone backups.
 */
function getFormulaCloneDateFolder_() {
  const lock = LockService.getScriptLock();

  if (!lock.tryLock(10000)) {
    throw new Error(
      "Unable to access the Formula Clone backup folder. Please retry.",
    );
  }

  try {
    return getFormulaCloneDateFolderUnlocked_();
  } finally {
    lock.releaseLock();
  }
}

const FORMULA_CLONE_REGISTRY_PREFIX = "FORMULA_CLONE_DEPLOYMENT_REGISTRY_";

/**
 * Returns the configured Formula Clone backup root.
 */
function getFormulaCloneBackupRoot_() {
  const folderId = String(
    PropertiesService.getScriptProperties().getProperty(
      "FORMULA_CLONE_BACKUP_FOLDER_ID",
    ) || "",
  ).trim();

  if (!folderId) {
    throw new Error("FORMULA_CLONE_BACKUP_FOLDER_ID is not configured.");
  }

  return DriveApp.getFolderById(folderId);
}

/**
 * Returns the registry property key for an operation.
 */
function getFormulaCloneRegistryKey_(operationId) {
  return FORMULA_CLONE_REGISTRY_PREFIX + String(operationId || "").trim();
}

/**
 * Returns an existing dated folder or creates it.
 * Caller must hold the ScriptLock.
 */
function getFormulaCloneDateFolderUnlocked_() {
  const backupFolder = getFormulaCloneBackupRoot_();

  const date = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone(),
    "yyyy-MM-dd",
  );

  const folders = backupFolder.getFoldersByName(date);

  return folders.hasNext() ? folders.next() : backupFolder.createFolder(date);
}

/**
 * Creates one dedicated folder for a Formula Clone operation.
 *
 * Caller must hold the ScriptLock.
 */
function createFormulaCloneOperationFolderUnlocked_(
  operationId,
  managerId = "MULTI",
) {
  const dateFolder = getFormulaCloneDateFolderUnlocked_();

  const timestamp = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone(),
    "yyyy-MM-dd-HHmmss",
  );

  const safeManagerId = String(managerId || "MULTI")
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .slice(0, 40);

  const shortOperationId =
    String(operationId || "")
      .replace(/[^a-zA-Z0-9]/g, "")
      .slice(0, 8) || "UNKNOWN";

  const folderName = `${timestamp}-${safeManagerId}-${shortOperationId}`;

  return dateFolder.createFolder(folderName);
}

/**
 * Creates a dedicated operation folder.
 */
function createFormulaCloneOperationFolder_(operationId, managerId = "MULTI") {
  const lock = LockService.getScriptLock();

  if (!lock.tryLock(10000)) {
    throw new Error(
      "Unable to prepare the Formula Clone backup folder. Please retry.",
    );
  }

  try {
    return createFormulaCloneOperationFolderUnlocked_(operationId, managerId);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Processes one batch of formula clone backup or deployment work.
 *
 * Each operation has its own worker lease.
 * The project-wide ScriptLock is held only during short coordination
 * and state-persistence operations.
 *
 * Backups must all complete before deployment can begin.
 */
function processFormulaCloneDeploymentBatch(
  sessionId,
  signature,
  operationId,
  batchSize,
) {
  requireRole(sessionId, signature, "admin");

  const validatedOperationId = String(operationId || "").trim();

  if (
    !validatedOperationId ||
    validatedOperationId.length > 150 ||
    !/^[a-zA-Z0-9_-]+$/.test(validatedOperationId)
  ) {
    throw new Error("Invalid formula clone operation ID.");
  }

  const size = Math.max(
    1,
    Math.min(Number(batchSize) || 2, 5),
  );

  // Acquire exclusive processing ownership for this operation.
  const workerLease = acquireFormulaCloneWorkerLease_(
    validatedOperationId,
  );

  try {
    const record = getFormulaCloneDeploymentState_(
      validatedOperationId,
    );

    if (!record || !record.state) {
      throw new Error(
        "Formula Clone deployment state could not be found.",
      );
    }

    const state = record.state;

    state.destinations = state.destinations || [];
    state.results = state.results || [];
    state.skipped = state.skipped || [];

    state.updated = Number(state.updated) || 0;
    state.failed = Number(state.failed) || 0;
    state.backupCompleted = Number(state.backupCompleted) || 0;
    state.deploymentCompleted =
      Number(state.deploymentCompleted) || 0;

    // -------------------------------------------------------
    // COMPLETED DEPLOYMENT
    // -------------------------------------------------------

    if (state.status === "completed") {
      return {
        success: true,
        completed: true,
        operationId: validatedOperationId,
        phase: state.phase,
        updated: state.updated,
        failed: state.failed,
        backupCompleted: state.backupCompleted,
        totalDestinations: state.destinations.length,
        results: state.results,
        skipped: state.skipped,
        destinations: state.destinations,
      };
    }

    // -------------------------------------------------------
    // BLOCK PREVIOUSLY FAILED OPERATIONS
    // -------------------------------------------------------

    if (
      state.status === "backup_failed" ||
      state.status === "failed"
    ) {
      throw new Error(
        "This deployment cannot continue because a previous backup " +
          "operation failed. Review its backup status before starting " +
          "a new deployment.",
      );
    }

    // -------------------------------------------------------
    // RESOLVE BACKUP DESTINATION
    // -------------------------------------------------------

    let backupFolder;

    if (record.folderId) {
      backupFolder = DriveApp.getFolderById(record.folderId);
    } else {
      // Backward compatibility for legacy root-level deployments.
      backupFolder = getFormulaCloneDateFolder_();
    }

    let processed = 0;

    // -------------------------------------------------------
    // PHASE 1: BACKUPS
    // -------------------------------------------------------

    if (state.phase === "backups") {
      state.status = "running";

      saveFormulaCloneDeploymentState_(
        record.fileId,
        state,
        workerLease.token,
      );

      for (const destination of state.destinations) {
        if (processed >= size) break;
        if (destination.backupCompleted) continue;

        // Renew ownership before starting another destination.
        renewFormulaCloneWorkerLease_(workerLease);

        try {
          const spreadsheet = openSpreadsheetById(
            destination.spreadsheetId,
          );

          const sheet = spreadsheet.getSheetByName(
            destination.sheetName,
          );

          if (!sheet) {
            throw new Error(
              `Destination tab "${destination.sheetName}" was not found.`,
            );
          }

          // Create the full destination backup.
          const backup = createFormulaCloneDriveBackup_(
            sheet,
            backupFolder,
            destination.managerId,
          );

          destination.backup = backup;

          // Persist the Drive backup reference immediately.
          saveFormulaCloneDeploymentState_(
            record.fileId,
            state,
            workerLease.token,
          );

          // Create the TXT audit backup.
          const auditContent = buildFormulaCloneBackupTxt_(
            [
              {
                ...destination,
                sheet,
              },
            ],
            state.target,
            state.sheetName,
          );

          const safeManagerId = String(
            destination.managerId || "Unknown",
          ).replace(/[^a-zA-Z0-9_-]/g, "-");

          const txtBackup = createFormulaCloneTxtBackup_(
            backupFolder,
            `Formula Clone - ${safeManagerId} - ${Date.now()}.txt`,
            auditContent,
          );

          destination.txtBackup = txtBackup;
          destination.backupCompleted = true;
          destination.status = "Ready to Deploy";
          destination.error = "";

          state.backupCompleted++;

        } catch (error) {
          destination.status = "Backup Failed";
          destination.error = String(
            error?.message || error,
          ).slice(0, 500);

          state.status = "backup_failed";

          try {
            saveFormulaCloneDeploymentState_(
              record.fileId,
              state,
              workerLease.token,
            );

            recordFormulaCloneLifecycleLog_(state, {
              operation: "BACKUP_FORMULA_CLONE",
              status: "FAILED",
              processed: Math.min(
                state.destinations.length,
                (Number(state.backupCompleted) || 0) + 1,
              ),
              succeeded: Number(state.backupCompleted) || 0,
              failed: 1,
              message: "Formula Clone backup phase failed.",
              error: error.message || String(error),
            });
          } catch (saveError) {
            console.error(
              "[FormulaClone] Could not persist backup failure:",
              saveError,
            );
          }

          throw new Error(
            `Backup failed for "${destination.spreadsheetName}". ` +
              `No destinations have been modified. ${destination.error}`,
          );
        }

        processed++;

        // Persist after each completed destination.
        saveFormulaCloneDeploymentState_(
          record.fileId,
          state,
          workerLease.token,
        );
      }

      const allBackupsComplete = state.destinations.every(
        (item) => item.backupCompleted && item.backup && item.txtBackup,
      );

      if (allBackupsComplete) {
        state.phase = "deployment";
        state.status = "running";
      }

      saveFormulaCloneDeploymentState_(record.fileId, state, workerLease.token);

      // Log only when every destination backup is complete.
      if (allBackupsComplete) {
        recordFormulaCloneLifecycleLog_(state, {
          operation: "BACKUP_FORMULA_CLONE",
          status: "SUCCESS",
          processed: state.destinations.length,
          succeeded: state.backupCompleted,
          failed: 0,
          message: "All destination backups completed successfully.",
        });
      }

      return {
        success: true,
        operationId: validatedOperationId,
        phase: state.phase,
        status: state.status,
        processed,
        backupCompleted: state.backupCompleted,
        totalDestinations: state.destinations.length,
        updated: state.updated,
        failed: state.failed,
      };
    }

    // -------------------------------------------------------
    // PHASE 2: DEPLOYMENT
    // -------------------------------------------------------

    if (state.phase === "deployment") {
      // Defensive safeguard: never deploy without every backup.
      const allBackupsComplete = state.destinations.every(
        (item) =>
          item.backupCompleted &&
          item.backup &&
          item.txtBackup,
      );

      if (!allBackupsComplete) {
        throw new Error(
          "Deployment blocked because one or more destination backups are missing.",
        );
      }

      // Resolve the same source snapshot for every destination.
      const { sheet: sourceSheet } =
        getFormulaCloneSnapshotSource_(state);

      for (const destination of state.destinations) {
        if (processed >= size) break;
        if (destination.deploymentCompleted) continue;

        // Renew ownership before starting another destination.
        renewFormulaCloneWorkerLease_(workerLease);

        try {
          const spreadsheet = openSpreadsheetById(
            destination.spreadsheetId,
          );

          const destinationSheet = spreadsheet.getSheetByName(
            destination.sheetName,
          );

          if (!destinationSheet) {
            throw new Error(
              `Destination tab "${destination.sheetName}" was not found.`,
            );
          }

          let details = {};

          if (state.cloneMode === "full") {
            details = applyFormulaCloneFull_(
              sourceSheet,
              destinationSheet,
              spreadsheet,
              state.manualInputStrategy || "OVERRIDE",
            );

          } else if (state.cloneMode === "formulas") {
            details = applyFormulaCloneFormulas_(
              sourceSheet,
              destinationSheet,
            );

          } else if (state.cloneMode === "formatting") {
            details = applyFormulaCloneFormatting_(
              sourceSheet,
              destinationSheet,
              spreadsheet,
            );

          } else {
            throw new Error(
              `Unsupported formula clone mode: ${state.cloneMode}`,
            );
          }

          destination.deploymentCompleted = true;
          destination.status = "Updated";
          destination.details = details;
          destination.error = "";

          state.updated++;

          state.results.push({
            managerId: destination.managerId,
            spreadsheetId: destination.spreadsheetId,
            spreadsheetName: destination.spreadsheetName,
            sheetName: destination.sheetName,
            success: true,
            details,
          });

        } catch (error) {
          // Do not automatically repeat a destination that may have
          // been partially modified before the error occurred.
          destination.deploymentCompleted = true;
          destination.status = "Failed";

          destination.error = String(
            error?.message || error,
          ).slice(0, 500);

          state.failed++;

          state.results.push({
            managerId: destination.managerId,
            spreadsheetId: destination.spreadsheetId,
            spreadsheetName: destination.spreadsheetName,
            sheetName: destination.sheetName,
            success: false,
            error: destination.error,
          });
        }

        processed++;
        state.deploymentCompleted++;

        // Persist every destination result.
        saveFormulaCloneDeploymentState_(
          record.fileId,
          state,
          workerLease.token,
        );
      }

      const allDeploymentsComplete = state.destinations.every(
        (item) => item.deploymentCompleted,
      );

      if (allDeploymentsComplete) {
        state.phase = "completed";
        state.status = "completed";
      }

      // Save the final phase/status.
      saveFormulaCloneDeploymentState_(record.fileId, state, workerLease.token);

      // Log only after every destination has been processed.
      if (allDeploymentsComplete) {
        const deploymentSucceeded = Number(state.updated) || 0;
        const deploymentFailed = Number(state.failed) || 0;

        const deploymentStatus =
          deploymentFailed === 0
            ? "SUCCESS"
            : deploymentSucceeded > 0
              ? "PARTIAL"
              : "FAILED";

        recordFormulaCloneLifecycleLog_(state, {
          operation: "DEPLOY_FORMULA_CLONE",
          status: deploymentStatus,
          processed: deploymentSucceeded + deploymentFailed,
          succeeded: deploymentSucceeded,
          failed: deploymentFailed,
          message:
            deploymentStatus === "SUCCESS"
              ? "Formula Clone deployment completed successfully."
              : deploymentStatus === "PARTIAL"
                ? "Formula Clone deployment completed with some failures."
                : "Formula Clone deployment failed.",
        });

        try {
          logResponse(
            `Formula clone completed. Target: ${state.target}, ` +
              `Tab: ${state.sheetName}, Mode: ${state.cloneMode}, ` +
              `Updated: ${state.updated}, Failed: ${state.failed}.`,
          );
        } catch (logError) {
          console.warn("[FormulaClone] Completion log failed:", logError);
        }
      }

      return {
        success: state.failed === 0,
        operationId: validatedOperationId,
        phase: state.phase,
        status: state.status,
        completed: allDeploymentsComplete,
        processed,
        updated: state.updated,
        failed: state.failed,
        backupCompleted: state.backupCompleted,
        totalDestinations: state.destinations.length,
      };
    }

    throw new Error(
      `Invalid formula clone deployment phase: ${state.phase}`,
    );

  } finally {
    // Release only this execution's lease.
    releaseFormulaCloneWorkerLease_(workerLease);
  }
}

/**
 * Retrieves formula clone deployment progress and results.
 */
function getFormulaCloneDeploymentStatus(
  sessionId,
  signature,
  operationId,
) {
  requireRole(sessionId, signature, "admin");

  const validatedOperationId = String(operationId || "").trim();

  if (
    !validatedOperationId ||
    validatedOperationId.length > 150 ||
    !/^[a-zA-Z0-9_-]+$/.test(validatedOperationId)
  ) {
    throw new Error("Invalid formula clone operation ID.");
  }

  const record = getFormulaCloneDeploymentState_(
    validatedOperationId,
  );

  const state = record.state;

  return {
    success: true,
    operationId: state.operationId,
    status: state.status,
    phase: state.phase,
    target: state.target,
    sheetName: state.sheetName,
    cloneMode: state.cloneMode,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,

    totalDestinations: state.destinations.length,
    backupCompleted: state.backupCompleted,
    deploymentCompleted: state.deploymentCompleted,
    updated: state.updated,
    failed: state.failed,

    skipped: state.skipped,
    destinations: state.destinations,
    results: state.results,

    sourceSnapshot: state.sourceSnapshot || null,
  };
}

function previewFormulaClone(
  sessionId,
  signature,
  target,
  sheetName,
  cloneMode,
) {
  requireRole(sessionId, signature, "admin");

  const validatedTarget = String(target || "").trim();
  const validatedSheetName = String(sheetName || "").trim();
  const validatedMode = String(cloneMode || "").trim();

  if (!["main", "external-main"].includes(validatedTarget)) {
    throw new Error("Invalid formula clone target.");
  }

  if (!validatedSheetName || validatedSheetName.length > 100) {
    throw new Error("Please select a valid source sheet tab.");
  }

  if (!["full", "formulas", "formatting"].includes(validatedMode)) {
    throw new Error("Invalid formula clone mode.");
  }

  const { sheet: sourceSheet } = getFormulaCloneSource_(
    validatedTarget,
    validatedSheetName,
    sessionId,
    signature,
  );

  const { eligible, skipped } = inspectFormulaCloneDestinations_(
    validatedTarget,
    validatedSheetName,
    sessionId,
    signature,
  );

  if (!eligible.length) {
    throw new Error(
      "No matching destination tabs were found. No changes were made.",
    );
  }

  const destinationPreviews = eligible.map((destination) => {
    const destinationSpreadsheet = SpreadsheetApp.openById(
      destination.spreadsheetId,
    );

    const destinationSheet = destinationSpreadsheet.getSheetByName(
      destination.sheetName,
    );

    if (!destinationSheet) {
      throw new Error(`Destination sheet not found: ${destination.sheetName}`);
    }

    const analysis =
      validatedMode === "full"
        ? analyzeFormulaCloneDestinationInputs_(sourceSheet, destinationSheet)
        : {
            manualInputCount: 0,
            manualInputCells: [],
            hasMoreManualInputs: false,
            formulaConflictCount: 0,
            formulaConflictCells: [],
            hasMoreFormulaConflicts: false,
          };

    return {
      managerId: destination.managerId,
      spreadsheetName: destination.spreadsheetName,
      spreadsheetId: destination.spreadsheetId,
      sheetName: destination.sheetName,
      status: "Ready",

      manualInputCount: analysis.manualInputCount,
      manualInputCells: analysis.manualInputCells,
      hasMoreManualInputs: analysis.hasMoreManualInputs,

      formulaConflictCount: analysis.formulaConflictCount,
      formulaConflictCells: analysis.formulaConflictCells,
      hasMoreFormulaConflicts: analysis.hasMoreFormulaConflicts,
    };
  });

  const manualInputTotal = destinationPreviews.reduce(
    (total, item) => total + item.manualInputCount,
    0,
  );

  const formulaConflictTotal = destinationPreviews.reduce(
    (total, item) => total + item.formulaConflictCount,
    0,
  );

  const date = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone(),
    "yyyy-MM-dd",
  );

  const safeSheetName = validatedSheetName
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, "-");

  return {
    success: true,
    target: validatedTarget,
    sheetName: validatedSheetName,
    cloneMode: validatedMode,
    sourceRows: sourceSheet.getMaxRows(),
    sourceColumns: sourceSheet.getMaxColumns(),
    eligibleCount: eligible.length,
    skippedCount: skipped.length,
    destinations: destinationPreviews,
    manualInputTotal,
    formulaConflictTotal,
    skipped,
    backupFileName: `Formula-Clone-Backup-${safeSheetName}-${date}.txt`,
  };
}

/**
 * Creates a recoverable full-spreadsheet Drive backup.
 * The backup is created before any destination is modified.
 */
function createFormulaCloneDriveBackup_(
  destinationSheet,
  backupFolder,
  managerId = "",
) {
  const sourceSS = destinationSheet.getParent();
  const sourceFile = DriveApp.getFileById(sourceSS.getId());

  const safeManagerId = String(
    managerId || "Unknown",
  ).trim().replace(/[^a-zA-Z0-9_-]/g, "-");

  const timestamp = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone(),
    "yyyyMMdd-HHmmss",
  );

  const backupName = [
    sourceSS.getName(),
    safeManagerId,
    destinationSheet.getName(),
    "Backup",
    timestamp,
  ].join(" - ");

  try {
    const backupFile = sourceFile.makeCopy(
      backupName,
      backupFolder,
    );

    return {
      id: backupFile.getId(),
      name: backupFile.getName(),
      url: backupFile.getUrl(),
    };
  } catch (error) {
    throw new Error(
      `Could not back up "${sourceSS.getName()}": ${error.message}`,
    );
  }
}

/**
 * Copies row heights and column widths from the source sheet.
 *
 * Reads dimensions through SpreadsheetApp and batches destination
 * updates through the Advanced Sheets API.
 *
 * Explicitly applies default dimensions when the source uses them,
 * preventing old custom destination dimensions from remaining.
 */
function copyFormulaCloneDimensions_(
  sourceSheet,
  destinationSheet,
  spreadsheetId,
  rows,
  columns,
) {
  const destinationSheetId = destinationSheet.getSheetId();

  const requests = [];

  function addDimensionRequests(
    dimension,
    count,
    getSourceSize,
    defaultSize,
  ) {
    if (!count) return;

    let start = 0;
    let previousSize = getSourceSize(1);

    for (let index = 2; index <= count + 1; index++) {
      const currentSize =
        index <= count
          ? getSourceSize(index)
          : null;

      if (currentSize !== previousSize) {
        const pixelSize = Number.isFinite(previousSize)
          ? previousSize
          : defaultSize;

        requests.push({
          updateDimensionProperties: {
            range: {
              sheetId: destinationSheetId,
              dimension,
              startIndex: start,
              endIndex: index - 1,
            },
            properties: {
              pixelSize,
            },
            fields: "pixelSize",
          },
        });

        start = index - 1;
        previousSize = currentSize;
      }
    }
  }

  // Source dimensions are read once per row/column.
  // Destination writes are grouped into contiguous ranges.

  addDimensionRequests(
    "COLUMNS",
    columns,
    (column) => sourceSheet.getColumnWidth(column),
    100,
  );

  addDimensionRequests(
    "ROWS",
    rows,
    (row) => sourceSheet.getRowHeight(row),
    21,
  );

  if (requests.length) {
    Sheets.Spreadsheets.batchUpdate(
      { requests },
      spreadsheetId,
    );
  }

  return {
    dimensionRequests: requests.length,
    rows,
    columns,
  };
}

function createFormulaCloneTxtBackup_(backupFolder, fileName, content) {
  const file = backupFolder.createFile(
    fileName,
    content || "No populated cells found in the destination sheets.",
    MimeType.PLAIN_TEXT,
  );

  return {
    id: file.getId(),
    name: file.getName(),
    url: file.getUrl(),
  };
}

function ensureFormulaCloneGrid_(sheet, requiredRows, requiredColumns) {
  const currentRows = sheet.getMaxRows();
  const currentColumns = sheet.getMaxColumns();

  if (currentRows < requiredRows) {
    sheet.insertRowsAfter(
      currentRows,
      requiredRows - currentRows,
    );
  }

  if (currentColumns < requiredColumns) {
    sheet.insertColumnsAfter(
      currentColumns,
      requiredColumns - currentColumns,
    );
  }
}

/**
 * Synchronizes formulas from the source sheet to the destination.
 *
 * - Updates formulas that exist in the source.
 * - Removes obsolete destination formulas.
 * - Preserves static values and formatting.
 * - Uses the Advanced Sheets API for batched writes.
 */
function applyFormulaCloneFormulas_(sourceSheet, destinationSheet) {
  const lastRow = sourceSheet.getLastRow();
  const lastColumn = sourceSheet.getLastColumn();

  if (!lastRow || !lastColumn) {
    return {
      formulasApplied: 0,
      formulasRemoved: 0,
    };
  }

  ensureFormulaCloneGrid_(
    destinationSheet,
    lastRow,
    lastColumn,
  );

  const sourceRange = sourceSheet.getRange(
    1,
    1,
    lastRow,
    lastColumn,
  );

  const destinationRange = destinationSheet.getRange(
    1,
    1,
    lastRow,
    lastColumn,
  );

  const sourceFormulas = sourceRange.getFormulas();
  const destinationFormulas = destinationRange.getFormulas();

  const spreadsheetId = destinationSheet.getParent().getId();
  const sheetId = destinationSheet.getSheetId();

  const requests = [];

  let formulasApplied = 0;
  let formulasRemoved = 0;

  for (let row = 0; row < lastRow; row++) {
    for (let column = 0; column < lastColumn; column++) {
      const sourceFormula = sourceFormulas[row][column];
      const destinationFormula = destinationFormulas[row][column];

      if (sourceFormula) {
        // Apply or update the source formula.
        if (sourceFormula !== destinationFormula) {
          requests.push({
            updateCells: {
              start: {
                sheetId,
                rowIndex: row,
                columnIndex: column,
              },
              rows: [{
                values: [{
                  userEnteredValue: {
                    formulaValue: sourceFormula,
                  },
                }],
              }],
              fields: "userEnteredValue",
            },
          });

          formulasApplied++;
        }

      } else if (destinationFormula) {
        // Remove an obsolete destination formula.
        requests.push({
          updateCells: {
            start: {
              sheetId,
              rowIndex: row,
              columnIndex: column,
            },
            rows: [{
              values: [{
                userEnteredValue: null,
              }],
            }],
            fields: "userEnteredValue",
          },
        });

        formulasRemoved++;
      }
    }
  }

  if (requests.length) {
    Sheets.Spreadsheets.batchUpdate(
      { requests },
      spreadsheetId,
    );
  }

  return {
    formulasApplied,
    formulasRemoved,
  };
}

/**
 * Copies cell formatting, merged cells, conditional formatting,
 * row/column dimensions and frozen panes without replacing cell contents.
 */
function applyFormulaCloneFormatting_(
  sourceSheet,
  destinationSheet,
  destinationSpreadsheet,
) {
  const temporarySheet = sourceSheet.copyTo(destinationSpreadsheet);

  try {
    temporarySheet.setName(
      `__GCB_FORMAT_${Utilities.getUuid().slice(0, 12)}`,
    );

    const rows = temporarySheet.getMaxRows();
    const columns = temporarySheet.getMaxColumns();

    ensureFormulaCloneGrid_(destinationSheet, rows, columns);

    const destinationRange = destinationSheet.getRange(
      1,
      1,
      rows,
      columns,
    );

    // Remove old merges in the destination range.
    destinationRange.breakApart();

    // Copy cell formatting without replacing values or formulas.
    temporarySheet
      .getRange(1, 1, rows, columns)
      .copyFormatToRange(destinationSheet, 1, columns, 1, rows);

    // Recreate merged cells.
    temporarySheet.getMergedRanges().forEach((range) => {
      destinationSheet
        .getRange(range.getA1Notation())
        .merge();
    });

    // Copy conditional formatting rules.
    const conditionalRules = temporarySheet
      .getConditionalFormatRules()
      .map((rule) => {
        const destinationRanges = rule.getRanges().map((range) =>
          destinationSheet.getRange(range.getA1Notation()),
        );

        return rule.copy().setRanges(destinationRanges).build();
      });

    destinationSheet.setConditionalFormatRules(conditionalRules);

    const dimensionDetails = copyFormulaCloneDimensions_(
      temporarySheet,
      destinationSheet,
      destinationSpreadsheet.getId(),
      rows,
      columns,
    );

    destinationSheet.setFrozenRows(temporarySheet.getFrozenRows());
    destinationSheet.setFrozenColumns(temporarySheet.getFrozenColumns());

    return {
      rows,
      columns,
      conditionalRules: conditionalRules.length,
      mergedRanges: temporarySheet.getMergedRanges().length,
      ...dimensionDetails,
    };
  } finally {
    destinationSpreadsheet.deleteSheet(temporarySheet);
  }
}


/**
 * Full copy: clears the existing destination tab and copies
 * the source tab's cell contents and formatting into it.
 *
 * When PRESERVE is selected, potential manual static inputs
 * are restored after the template has been copied.
 *
 * The destination sheet itself is never deleted.
 */
function applyFormulaCloneFull_(
  sourceSheet,
  destinationSheet,
  destinationSpreadsheet,
  manualInputStrategy = "PRESERVE",
) {
  const strategy =
    manualInputStrategy === "OVERRIDE"
      ? "OVERRIDE"
      : "PRESERVE";

  // Capture potential manual inputs BEFORE clearing the destination.
  const inputAnalysis =
    strategy === "PRESERVE"
      ? analyzeFormulaCloneDestinationInputs_(
          sourceSheet,
          destinationSheet,
        )
      : { manualInputs: [], manualInputCount: 0 };

  const temporarySheet = sourceSheet.copyTo(
    destinationSpreadsheet,
  );

  let preservedInputCount = 0;

  try {
    temporarySheet.setName(
      `__GCB_CLONE_${Utilities.getUuid().slice(0, 12)}`,
    );

    const rows = temporarySheet.getMaxRows();
    const columns = temporarySheet.getMaxColumns();

    ensureFormulaCloneGrid_(
      destinationSheet,
      rows,
      columns,
    );

    destinationSheet
      .getRange(
        1,
        1,
        destinationSheet.getMaxRows(),
        destinationSheet.getMaxColumns(),
      )
      .breakApart();

    destinationSheet.clear();
    destinationSheet.clearConditionalFormatRules();

    destinationSheet.getBandings().forEach((banding) => {
      banding.remove();
    });

    const filter = destinationSheet.getFilter();

    if (filter) {
      filter.remove();
    }

    temporarySheet
      .getRange(1, 1, rows, columns)
      .copyTo(destinationSheet.getRange(1, 1));

    // Reapply original template formulas exactly.
    applyFormulaCloneFormulas_(
      sourceSheet,
      destinationSheet,
    );

    const dimensionDetails = copyFormulaCloneDimensions_(
      temporarySheet,
      destinationSheet,
      destinationSpreadsheet.getId(),
      rows,
      columns,
    );

    destinationSheet.setFrozenRows(
      temporarySheet.getFrozenRows(),
    );

    destinationSheet.setFrozenColumns(
      temporarySheet.getFrozenColumns(),
    );

    destinationSheet.setHiddenGridlines(
      temporarySheet.hasHiddenGridlines(),
    );

    destinationSheet.setRightToLeft(
      temporarySheet.isRightToLeft(),
    );

    const conditionalRules = temporarySheet
      .getConditionalFormatRules()
      .map((rule) => {
        const destinationRanges = rule
          .getRanges()
          .map((range) =>
            destinationSheet.getRange(range.getA1Notation()),
          );

        return rule.copy()
          .setRanges(destinationRanges)
          .build();
      });

    destinationSheet.setConditionalFormatRules(
      conditionalRules,
    );

    // Restore only the captured static values.
    // The template's formulas and formatting remain in place.
    if (
      strategy === "PRESERVE" &&
      inputAnalysis.manualInputs.length
    ) {
      preservedInputCount =
        restoreFormulaCloneManualInputs_(
          destinationSpreadsheet,
          destinationSheet,
          inputAnalysis.manualInputs,
        );
    }

    return {
      rows,
      columns,
      ...dimensionDetails,

      manualInputStrategy: strategy,
      preservedInputCount,
    };
  } finally {
    destinationSpreadsheet.deleteSheet(temporarySheet);
  }
}

function getFormulaExportSheetOptions(sessionId, signature, target) {
  requireRole(sessionId, signature, "admin");

  const validatedTarget = String(target || "").trim();

  let spreadsheet;

  if (validatedTarget === "main") {
    const templateId = String(
      PropertiesService.getScriptProperties().getProperty(
        "MAIN_SHEET_TEMPLATE_ID",
      ) || "",
    ).trim();

    if (!templateId) {
      throw new Error("MAIN_SHEET_TEMPLATE_ID is not configured.");
    }

    spreadsheet = openSpreadsheetById(templateId);
  } else if (validatedTarget === "external") {
    requireCapability(sessionId, signature, "clients.manage");

    spreadsheet = getExternalSheetTemplate_().spreadsheet;
  } else {
    throw new Error("Invalid spreadsheet type.");
  }

  return {
    success: true,
    sheets: spreadsheet.getSheets().map((sheet) => sheet.getName()),
  };
}

function exportFormulaList(
  sessionId,
  signature,
  target,
  sheetName,
  exportMode,
) {
  requireRole(sessionId, signature, "admin");

  const validatedTarget = String(target || "").trim();
  const validatedSheetName = String(sheetName || "").trim();
  const validatedExportMode = String(exportMode || "").trim();

  if (!validatedSheetName || validatedSheetName.length > 100) {
    throw new Error("Please select a valid sheet tab.");
  }

  if (
    !["formulas_headers_only", "formulas_all_values"].includes(
      validatedExportMode,
    )
  ) {
    throw new Error("Please select a valid export contents option.");
  }

  let spreadsheet;
  let typeLabel;

  if (validatedTarget === "main") {
    const templateId = String(
      PropertiesService.getScriptProperties().getProperty(
        "MAIN_SHEET_TEMPLATE_ID",
      ) || "",
    ).trim();

    if (!templateId) {
      throw new Error("MAIN_SHEET_TEMPLATE_ID is not configured.");
    }

    spreadsheet = openSpreadsheetById(templateId);
    typeLabel = "Main Sheet";
  } else if (validatedTarget === "external") {
    requireCapability(sessionId, signature, "clients.manage");

    spreadsheet = getExternalSheetTemplate_().spreadsheet;
    typeLabel = "External Client Sheet";
  } else {
    throw new Error("Invalid spreadsheet type.");
  }

  const sheet = spreadsheet.getSheetByName(validatedSheetName);

  if (!sheet) {
    throw new Error(
      `Sheet tab "${validatedSheetName}" was not found in the selected template.`,
    );
  }

  const spreadsheetId = spreadsheet.getId();
  const sheetId = sheet.getSheetId();

  // Read the selected sheet directly through the Sheets API.
  const response = Sheets.Spreadsheets.get(spreadsheetId, {
    ranges: [`'${validatedSheetName.replace(/'/g, "''")}'`],
    includeGridData: true,
    fields:
      "sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)),data(rowData(values(userEnteredValue,effectiveValue,formattedValue))))",
  });

  const sheetData = (response.sheets || []).find(
    (item) => item.properties.sheetId === sheetId,
  );

  if (!sheetData || !sheetData.data || !sheetData.data.length) {
    throw new Error("Unable to read data from the selected sheet.");
  }

  const rowData = sheetData.data[0].rowData || [];
  const includeAllStaticValues = validatedExportMode === "formulas_all_values";

  const lines = [];

  for (let rowIndex = 0; rowIndex < rowData.length; rowIndex++) {
    const cells = rowData[rowIndex].values || [];

    for (let columnIndex = 0; columnIndex < cells.length; columnIndex++) {
      const cellData = cells[columnIndex];
      const userValue = cellData.userEnteredValue || {};
      const formula = userValue.formulaValue || "";
      const displayValue = cellData.formattedValue || "";

      const cellReference = `${columnToLetter_(columnIndex + 1)}${rowIndex + 1}`;

      if (formula) {
        lines.push(`${cellReference}: ${formula}`);
      } else if (
        displayValue !== "" &&
        (includeAllStaticValues || rowIndex === 0)
      ) {
        lines.push(`${cellReference} = **${displayValue}**`);
      }
    }
  }

  if (!lines.length) {
    throw new Error("No values or formulas were found in the selected sheet.");
  }

  const date = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone(),
    "yyyy-MM-dd",
  );

  const safeSheetName = validatedSheetName
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, "-");

  const fileName = `Formula-List-${validatedTarget}-${safeSheetName}-${date}.txt`;

  const content = [
    "Formula List",
    `Spreadsheet: ${typeLabel}`,
    `Sheet Tab: ${validatedSheetName}`,
    `Exported: ${date}`,
    "",
    ...lines,
  ].join("\n");

  return {
    success: true,
    fileName,
    content,
    sheetName: validatedSheetName,
    totalEntries: lines.length,
  };
}

function columnToLetter_(column) {
  let result = "";

  while (column > 0) {
    const remainder = (column - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    column = Math.floor((column - 1) / 26);
  }

  return result;
}

/**
 * Creates a persistent full-spreadsheet source snapshot.
 *
 * All destinations in a deployment must use this same snapshot.
 * The snapshot is stored in the operation-specific folder.
 */
function createFormulaCloneSourceSnapshot_(
  sourceSpreadsheet,
  sheetName,
  operationFolder,
) {
  if (!sourceSpreadsheet || !sourceSpreadsheet.getId()) {
    throw new Error("A valid formula clone source spreadsheet is required.");
  }

  if (!operationFolder || !operationFolder.getId()) {
    throw new Error("A valid formula clone operation folder is required.");
  }

  const sourceSheet = sourceSpreadsheet.getSheetByName(sheetName);

  if (!sourceSheet) {
    throw new Error(
      `Source tab "${sheetName}" was not found in the source spreadsheet.`,
    );
  }

  const timestamp = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone(),
    "yyyyMMdd-HHmmss",
  );

  const safeName = sourceSpreadsheet
    .getName()
    .replace(/[\\/:*?"<>|]/g, "-")
    .slice(0, 100);

  const snapshotName =
    `Formula Clone Source Snapshot - ${safeName} - ${timestamp}`;

  const snapshotFile = DriveApp
    .getFileById(sourceSpreadsheet.getId())
    .makeCopy(snapshotName, operationFolder);

  try {
    const snapshotSpreadsheet = openSpreadsheetById(
      snapshotFile.getId(),
    );

    const snapshotSheet = snapshotSpreadsheet.getSheetByName(sheetName);

    if (!snapshotSheet) {
      throw new Error(
        `The source snapshot does not contain tab "${sheetName}".`,
      );
    }

    return {
      spreadsheetId: snapshotSpreadsheet.getId(),
      spreadsheetName: snapshotSpreadsheet.getName(),
      sheetName,
      createdAt: new Date().toISOString(),
      sourceRows: snapshotSheet.getMaxRows(),
      sourceColumns: snapshotSheet.getMaxColumns(),
      url: snapshotFile.getUrl(),
    };
  } catch (error) {
    try {
      snapshotFile.setTrashed(true);
    } catch (cleanupError) {
      console.error(
        "[FormulaClone] Could not remove invalid source snapshot:",
        cleanupError,
      );
    }

    throw new Error(
      `Could not create a valid formula clone source snapshot: ${
        error?.message || error
      }`,
    );
  }
}

/**
 * Opens and validates the source snapshot saved in a deployment.
 */
function getFormulaCloneSnapshotSource_(state) {
  const snapshot = state?.sourceSnapshot;

  if (
    !snapshot ||
    !snapshot.spreadsheetId ||
    !snapshot.sheetName
  ) {
    throw new Error(
      "This deployment does not have a valid source snapshot. " +
      "Please initialize a new formula clone deployment.",
    );
  }

  const spreadsheet = openSpreadsheetById(
    snapshot.spreadsheetId,
  );

  const sheet = spreadsheet.getSheetByName(snapshot.sheetName);

  if (!sheet) {
    throw new Error(
      `Source snapshot tab "${snapshot.sheetName}" could not be found.`,
    );
  }

  return { spreadsheet, sheet };
}


const FORMULA_CLONE_WORKER_LEASE = {
  PROPERTY_PREFIX: "FORMULA_CLONE_WORKER_LEASE_",
  DURATION_MS: 35 * 60 * 1000,
  LOCK_TIMEOUT_MS: 10000,
};

/**
 * Returns the worker lease property key.
 */
function getFormulaCloneWorkerLeaseKey_(operationId) {
  return (
    FORMULA_CLONE_WORKER_LEASE.PROPERTY_PREFIX +
    String(operationId || "").trim()
  );
}

/**
 * Acquires exclusive processing ownership for one deployment.
 */
function acquireFormulaCloneWorkerLease_(operationId) {
  const id = String(operationId || "").trim();

  if (!id) {
    throw new Error("Formula Clone operation ID is required.");
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(FORMULA_CLONE_WORKER_LEASE.LOCK_TIMEOUT_MS)) {
    throw new Error(
      "Unable to coordinate Formula Clone processing. Please retry.",
    );
  }

  try {
    const properties = PropertiesService.getScriptProperties();
    const propertyKey = getFormulaCloneWorkerLeaseKey_(id);
    const now = Date.now();

    const existingRaw = properties.getProperty(propertyKey);

    if (existingRaw) {
      let existing = null;

      try {
        existing = JSON.parse(existingRaw);
      } catch (error) {
        existing = null;
      }

      if (existing && existing.token && Number(existing.expiresAt) > now) {
        throw new Error(
          "This Formula Clone deployment is already being processed. " +
            "Please wait for the current batch to finish.",
        );
      }
    }

    const lease = {
      operationId: id,
      token: Utilities.getUuid(),
      acquiredAt: now,
      renewedAt: now,
      expiresAt: now + FORMULA_CLONE_WORKER_LEASE.DURATION_MS,
    };

    properties.setProperty(propertyKey, JSON.stringify(lease));

    return {
      acquired: true,
      operationId: id,
      token: lease.token,
      propertyKey,
      expiresAt: lease.expiresAt,
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Renews an existing worker lease.
 *
 * An expired or replaced lease cannot be renewed.
 */
function renewFormulaCloneWorkerLease_(lease) {
  if (!lease || !lease.acquired || !lease.token || !lease.propertyKey) {
    throw new Error("Invalid Formula Clone worker lease.");
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(FORMULA_CLONE_WORKER_LEASE.LOCK_TIMEOUT_MS)) {
    throw new Error(
      "Unable to renew Formula Clone processing ownership. Please retry.",
    );
  }

  try {
    const properties = PropertiesService.getScriptProperties();
    const currentRaw = properties.getProperty(lease.propertyKey);

    if (!currentRaw) {
      throw new Error("Formula Clone worker lease no longer exists.");
    }

    let current;

    try {
      current = JSON.parse(currentRaw);
    } catch (error) {
      throw new Error("Formula Clone worker lease is invalid.");
    }

    if (
      current.token !== lease.token ||
      Number(current.expiresAt) <= Date.now()
    ) {
      throw new Error(
        "Formula Clone worker ownership expired or was replaced. " +
          "Stop processing and retry the batch.",
      );
    }

    const now = Date.now();

    current.renewedAt = now;
    current.expiresAt = now + FORMULA_CLONE_WORKER_LEASE.DURATION_MS;

    properties.setProperty(lease.propertyKey, JSON.stringify(current));

    lease.expiresAt = current.expiresAt;

    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Releases a worker lease only when its token matches.
 */
function releaseFormulaCloneWorkerLease_(lease) {
  if (!lease || !lease.acquired || !lease.token || !lease.propertyKey) {
    return false;
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(FORMULA_CLONE_WORKER_LEASE.LOCK_TIMEOUT_MS)) {
    console.warn(
      "[FormulaClone] Could not acquire lock to release worker lease.",
    );

    return false;
  }

  try {
    const properties = PropertiesService.getScriptProperties();
    const currentRaw = properties.getProperty(lease.propertyKey);

    if (!currentRaw) {
      return false;
    }

    let current;

    try {
      current = JSON.parse(currentRaw);
    } catch (error) {
      return false;
    }

    if (current.token !== lease.token) {
      return false;
    }

    properties.deleteProperty(lease.propertyKey);

    return true;
  } finally {
    lock.releaseLock();
  }
}



/**
 * Records a Formula Clone lifecycle event in GCB_Operation_Logs.
 *
 * Logging is intentionally non-blocking: a logging failure must never
 * interrupt or roll back a Formula Clone operation.
 */
function recordFormulaCloneLifecycleLog_(state, event = {}) {
  try {
    if (!state || !state.operationId) {
      console.warn("[FormulaClone] Cannot log lifecycle event: missing operationId.");
      return false;
    }

    const destinations = Array.isArray(state.destinations)
      ? state.destinations
      : [];

    const managerIds = [
      ...new Set(
        destinations
          .map(destination => String(destination.managerId || "").trim())
          .filter(Boolean)
      ),
    ];

    const managerId =
      managerIds.length === 1
        ? managerIds[0]
        : managerIds.length > 1
          ? "MULTI"
          : String(state.managerId || "");

    const target = [
      state.target,
      state.sheetName,
      state.cloneMode,
    ]
      .filter(Boolean)
      .join(" | ");

    return recordGcbOperationLog_({
      requestId: state.operationId,
      managerId,
      category: "TEMPLATE",
      operation: event.operation || "FORMULA_CLONE",
      status: event.status || "SUCCESS",
      trigger: "REQUEST_MANAGER",
      startedAt: event.startedAt || state.createdAt || new Date().toISOString(),
      completedAt: new Date().toISOString(),
      processed: Number(event.processed) || 0,
      succeeded: Number(event.succeeded) || 0,
      failed: Number(event.failed) || 0,
      target,
      message: event.message || "",
      error: event.error || "",
    });
  } catch (error) {
    console.warn(
      "[FormulaClone] Lifecycle logging failed:",
      error.message || error
    );

    return false;
  }
}



/**
 * Compares source and destination contents to identify:
 * - Potential manual inputs: independently entered static values
 *   that differ from the template.
 * - Formula conflicts: destination formulas different from the
 *   source formulas.
 *
 * Uses Google Sheets API cell metadata to exclude calculated
 * array/spill results from manual-input detection.
 *
 * Supports ARRAYFORMULA, SEQUENCE, BYCOL, BYROW, MAP,
 * LAMBDA, and other formula-generated results without
 * hardcoding individual formula types.
 *
 * Formatting-only differences are ignored.
 */
function analyzeFormulaCloneDestinationInputs_(
  sourceSheet,
  destinationSheet,
) {
  const sourceRows = Math.max(1, sourceSheet.getLastRow());
  const sourceColumns = Math.max(1, sourceSheet.getLastColumn());

  const destinationRows = Math.max(1, destinationSheet.getLastRow());
  const destinationColumns = Math.max(1, destinationSheet.getLastColumn());

  const rows = Math.max(sourceRows, destinationRows);
  const columns = Math.max(sourceColumns, destinationColumns);

  const sourceRange = sourceSheet.getRange(
    1,
    1,
    sourceRows,
    sourceColumns,
  );

  const destinationRange = destinationSheet.getRange(
    1,
    1,
    destinationRows,
    destinationColumns,
  );

  const sourceValues = sourceRange.getValues();
  const sourceFormulas = sourceRange.getFormulas();

  const destinationValues = destinationRange.getValues();
  const destinationFormulas = destinationRange.getFormulas();

  // Retrieve actual cell-entry metadata.
  // Calculated spill results have an effectiveValue but no
  // independently entered userEnteredValue.
  const spreadsheetId = destinationSheet
    .getParent()
    .getId();

  const destinationA1Range =
    `'${destinationSheet.getName().replace(/'/g, "''")}'!A1:` +
    `${toFormulaCloneColumn_(columns)}${rows}`;

  const spreadsheetData = Sheets.Spreadsheets.get(
    spreadsheetId,
    {
      ranges: [destinationA1Range],
      includeGridData: true,
      fields:
        "sheets(data(rowData(values(userEnteredValue,effectiveValue))))",
    },
  );

  const gridData =
    spreadsheetData.sheets?.[0]?.data?.[0];

  const destinationCellData = gridData?.rowData || [];

  const manualInputs = [];
  const formulaConflicts = [];

  let ignoredCalculatedOutputCount = 0;

  const getValue = (values, row, column) =>
    values[row]?.[column] ?? "";

  const getFormula = (formulas, row, column) =>
    formulas[row]?.[column] ?? "";

  const getCellData = (row, column) =>
    destinationCellData[row]?.values?.[column] || {};

  const isBlank = (value) =>
    value === "" || value === null || value === undefined;

  const valuesEqual = (a, b) => {
    if (a instanceof Date && b instanceof Date) {
      return a.getTime() === b.getTime();
    }

    return typeof a === typeof b && a === b;
  };

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const sourceValue = getValue(
        sourceValues,
        row,
        column,
      );

      const sourceFormula = getFormula(
        sourceFormulas,
        row,
        column,
      );

      const destinationValue = getValue(
        destinationValues,
        row,
        column,
      );

      const destinationFormula = getFormula(
        destinationFormulas,
        row,
        column,
      );

      const cellData = getCellData(row, column);

      const enteredValue = cellData.userEnteredValue;
      const effectiveValue = cellData.effectiveValue;

      // Destination formula differs from the template.
      if (destinationFormula) {
        if (destinationFormula !== sourceFormula) {
          formulaConflicts.push({
            cell: `${toFormulaCloneColumn_(column + 1)}${row + 1}`,
            sourceHasFormula: Boolean(sourceFormula),
          });
        }

        continue;
      }

      // No independently entered value:
      // This may be a calculated array/spill result.
      if (!enteredValue) {
        if (effectiveValue && !isBlank(destinationValue)) {
          ignoredCalculatedOutputCount++;
        }

        continue;
      }

      // Ignore empty independently entered values.
      if (isBlank(destinationValue)) {
        continue;
      }

      // Only independently entered static values can be
      // considered potential manual inputs.
      const isDifferent =
        Boolean(sourceFormula) ||
        !valuesEqual(sourceValue, destinationValue);

      if (isDifferent) {
        manualInputs.push({
          cell: `${toFormulaCloneColumn_(column + 1)}${row + 1}`,
          row: row + 1,
          column: column + 1,
          value: destinationValue,
        });
      }
    }
  }

  return {
    manualInputCount: manualInputs.length,
    formulaConflictCount: formulaConflicts.length,

    manualInputs,

    manualInputCells: manualInputs
      .slice(0, 30)
      .map((item) => item.cell),

    formulaConflictCells: formulaConflicts
      .slice(0, 30)
      .map((item) => item.cell),

    hasMoreManualInputs: manualInputs.length > 30,
    hasMoreFormulaConflicts: formulaConflicts.length > 30,

    // Useful for diagnostics; these are excluded from preservation.
    ignoredCalculatedOutputCount,
  };
}

/**
 * Converts a 1-based column number into an A1 column reference.
 */
function toFormulaCloneColumn_(column) {
  let result = "";
  let number = column;

  while (number > 0) {
    const remainder = (number - 1) % 26;

    result =
      String.fromCharCode(65 + remainder) + result;

    number = Math.floor((number - 1) / 26);
  }

  return result;
}


/**
 * Converts a destination value into a Sheets API ExtendedValue.
 * Using userEnteredValue avoids accidentally interpreting a
 * manually entered string beginning with "=" as a formula.
 */
function getFormulaCloneExtendedValue_(value, timeZone) {
  if (value instanceof Date) {
    const formatted = Utilities.formatDate(
      value,
      timeZone,
      "yyyy-MM-dd'T'HH:mm:ss.SSS",
    );

    const [datePart, timePart] = formatted.split("T");
    const [year, month, day] = datePart.split("-").map(Number);
    const [hour, minute, second] = timePart.replace("Z", "").split(":");

    const [seconds, milliseconds = "0"] = second.split(".");

    const localDateAsUtc = Date.UTC(
      year,
      month - 1,
      day,
      Number(hour),
      Number(minute),
      Number(seconds),
      Number(milliseconds),
    );

    return {
      numberValue: localDateAsUtc / 86400000 + 25569,
    };
  }

  if (typeof value === "number") {
    return { numberValue: value };
  }

  if (typeof value === "boolean") {
    return { boolValue: value };
  }

  return { stringValue: String(value) };
}

/**
 * Restores captured manual values without changing formatting.
 *
 * Adjacent cells on the same row are grouped into updateCells
 * requests. Requests are submitted in smaller batches to avoid
 * oversized Sheets API requests.
 */
function restoreFormulaCloneManualInputs_(
  destinationSpreadsheet,
  destinationSheet,
  manualInputs,
) {
  if (!manualInputs || !manualInputs.length) {
    return 0;
  }

  const sorted = [...manualInputs].sort(
    (a, b) => a.row - b.row || a.column - b.column,
  );

  const requests = [];
  let group = [];

  const flushGroup = () => {
    if (!group.length) return;

    requests.push({
      updateCells: {
        start: {
          sheetId: destinationSheet.getSheetId(),
          rowIndex: group[0].row - 1,
          columnIndex: group[0].column - 1,
        },
        rows: [
          {
            values: group.map((item) => ({
              userEnteredValue: getFormulaCloneExtendedValue_(
                item.value,
                destinationSpreadsheet.getSpreadsheetTimeZone(),
              ),
            })),
          },
        ],
        fields: "userEnteredValue",
      },
    });

    group = [];
  };

  sorted.forEach((item) => {
    const previous = group[group.length - 1];

    const isAdjacent =
      previous &&
      previous.row === item.row &&
      previous.column + 1 === item.column;

    if (group.length && !isAdjacent) {
      flushGroup();
    }

    group.push(item);
  });

  flushGroup();

  // Keep individual batchUpdate payloads manageable.
  const BATCH_SIZE = 100;
  const spreadsheetId = destinationSpreadsheet.getId();

  for (
    let index = 0;
    index < requests.length;
    index += BATCH_SIZE
  ) {
    const batch = requests.slice(
      index,
      index + BATCH_SIZE,
    );

    Sheets.Spreadsheets.batchUpdate(
      { requests: batch },
      spreadsheetId,
    );
  }

  return manualInputs.length;
}
