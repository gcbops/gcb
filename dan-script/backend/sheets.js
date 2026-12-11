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
) {
  requireRole(sessionId, signature, "admin");

  const validatedTarget = String(target || "").trim();
  const validatedScope = String(scope || "").trim();
  const validatedSheetName = String(sheetName || "").trim();

  const validScopes = {
    main: ["all", "individual"],
    "external-main": ["all", "project", "individual"],
  };

  if (!Object.prototype.hasOwnProperty.call(validScopes, validatedTarget)) {
    throw new Error("Invalid formula injection target.");
  }

  if (!validScopes[validatedTarget].includes(validatedScope)) {
    throw new Error("Invalid deployment scope for the selected target.");
  }

  if (validatedScope === "individual" && !validatedSheetName) {
    throw new Error("Please enter a sheet tab name.");
  }

  // ---------------------------------------------------------
  // MAIN SHEET
  // ---------------------------------------------------------

  if (validatedTarget === "main") {
    if (validatedScope === "all") {
      return applyFormulaToMainSheets(sessionId, signature, cellRef, formula);
    }

    if (validatedScope === "individual") {
      return applyFormulaToMainSheetTab_(
        sessionId,
        signature,
        validatedSheetName,
        cellRef,
        formula,
      );
    }
  }

  // ---------------------------------------------------------
  // EXTERNAL CLIENT SHEET
  // ---------------------------------------------------------

  if (validatedTarget === "external-main") {
    // All internal client/project tabs.
    if (validatedScope === "all") {
      return applyFormulaToExternalProjectSheets(
        sessionId,
        signature,
        cellRef,
        formula,
      );
    }

    // External spreadsheet's Projects tab.
    if (validatedScope === "project") {
      return applyFormulaToExternalProjects(
        sessionId,
        signature,
        cellRef,
        formula,
      );
    }

    // Any exact existing tab in each external spreadsheet.
    if (validatedScope === "individual") {
      return applyFormulaToExternalProjectTab_(
        sessionId,
        signature,
        validatedSheetName,
        cellRef,
        formula,
      );
    }
  }

  throw new Error("Unable to process formula injection request.");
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
 * Creates a persistent formula clone deployment record.
 */
function createFormulaCloneDeploymentState_(operationId, data) {
  const properties = PropertiesService.getScriptProperties();

  const folderId = String(
    properties.getProperty("FORMULA_CLONE_BACKUP_FOLDER_ID") || "",
  ).trim();

  if (!folderId) {
    throw new Error("FORMULA_CLONE_BACKUP_FOLDER_ID is not configured.");
  }

  const folder = DriveApp.getFolderById(folderId);

  const existing = findFormulaCloneDeploymentState_(operationId);

  if (existing) {
    throw new Error(
      "A deployment with this operation ID already exists.",
    );
  }

  const state = {
    operationId,
    status: "initialized",
    phase: "backups",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...data,
  };

  const file = folder.createFile(
    `Formula Clone Deployment - ${operationId}.json`,
    JSON.stringify(state, null, 2),
    MimeType.PLAIN_TEXT,
  );

  return {
    fileId: file.getId(),
    state,
  };
}

/**
 * Finds a deployment state file by operation ID.
 */
function findFormulaCloneDeploymentState_(operationId) {
  const properties = PropertiesService.getScriptProperties();

  const folderId = String(
    properties.getProperty("FORMULA_CLONE_BACKUP_FOLDER_ID") || "",
  ).trim();

  if (!folderId) {
    throw new Error("FORMULA_CLONE_BACKUP_FOLDER_ID is not configured.");
  }

  const folder = DriveApp.getFolderById(folderId);

  const fileName =
    `Formula Clone Deployment - ${operationId}.json`;

  const files = folder.getFilesByName(fileName);

  if (!files.hasNext()) {
    return null;
  }

  const file = files.next();

  return {
    fileId: file.getId(),
    file,
    state: JSON.parse(file.getBlob().getDataAsString()),
  };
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
 * Saves deployment state.
 */
function saveFormulaCloneDeploymentState_(fileId, state) {
  const file = DriveApp.getFileById(fileId);

  state.updatedAt = new Date().toISOString();

  file.setContent(JSON.stringify(state, null, 2));

  return state;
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
) {
  requireRole(sessionId, signature, "admin");

  const validatedOperationId = String(operationId || "").trim();
  const validatedTarget = String(target || "").trim();
  const validatedSheetName = String(sheetName || "").trim();
  const validatedMode = String(cloneMode || "").trim();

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

  const existing = findFormulaCloneDeploymentState_(
    validatedOperationId,
  );

  if (existing) {
    const state = existing.state;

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
      totalDestinations: state.destinations.length,
    };
  }

  // Validate the source before resolving destinations.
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

  const stateData = {
    target: validatedTarget,
    sheetName: validatedSheetName,
    cloneMode: validatedMode,
    sourceRows: sourceSheet.getMaxRows(),
    sourceColumns: sourceSheet.getMaxColumns(),
    destinations,
    skipped,
    updated: 0,
    failed: 0,
    backupCompleted: 0,
    deploymentCompleted: 0,
    results: [],
  };

  const created = createFormulaCloneDeploymentState_(
    validatedOperationId,
    stateData,
  );

  return {
    success: true,
    operationId: validatedOperationId,
    status: created.state.status,
    phase: created.state.phase,
    totalDestinations: destinations.length,
    skippedCount: skipped.length,
  };
}


/**
 * Returns the dated folder used for formula clone backups.
 */
function getFormulaCloneDateFolder_() {
  const properties = PropertiesService.getScriptProperties();

  const folderId = String(
    properties.getProperty("FORMULA_CLONE_BACKUP_FOLDER_ID") || "",
  ).trim();

  if (!folderId) {
    throw new Error("FORMULA_CLONE_BACKUP_FOLDER_ID is not configured.");
  }

  const backupFolder = DriveApp.getFolderById(folderId);

  const date = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone(),
    "yyyy-MM-dd",
  );

  const folders = backupFolder.getFoldersByName(date);

  return folders.hasNext()
    ? folders.next()
    : backupFolder.createFolder(date);
}


/**
 * Processes one batch of formula clone backup or deployment work.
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

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(10000)) {
    throw new Error(
      "Another formula clone operation is running. Please try again.",
    );
  }

  try {
    const record = getFormulaCloneDeploymentState_(
      validatedOperationId,
    );

    const state = record.state;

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

    if (
      state.status === "backup_failed" ||
      state.status === "failed"
    ) {
      throw new Error(
        "This deployment cannot continue because a previous backup operation failed. " +
        "Review its backup status before starting a new deployment.",
      );
    }

    const dateFolder = getFormulaCloneDateFolder_();

    let processed = 0;

    // -------------------------------------------------------
    // PHASE 1: BACKUPS
    // -------------------------------------------------------

    if (state.phase === "backups") {
      state.status = "running";

      for (const destination of state.destinations) {
        if (processed >= size) break;
        if (destination.backupCompleted) continue;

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

          const backup = createFormulaCloneDriveBackup_(sheet, dateFolder);

          destination.backup = backup;

          saveFormulaCloneDeploymentState_(record.fileId, state);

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
            dateFolder,
            `Formula Clone - ${safeManagerId} - ${Date.now()}.txt`,
            auditContent,
          );

          destination.backup = backup;
          destination.txtBackup = txtBackup;
          destination.backupCompleted = true;
          destination.status = "Ready to Deploy";

          state.backupCompleted++;
        } catch (error) {
          destination.status = "Backup Failed";
          destination.error = String(
            error?.message || error,
          ).slice(0, 500);

          state.status = "backup_failed";

          saveFormulaCloneDeploymentState_(
            record.fileId,
            state,
          );

          throw new Error(
            `Backup failed for "${destination.spreadsheetName}". ` +
            `No destinations have been modified. ${destination.error}`,
          );
        }

        processed++;

        // Persist after every destination so completed backups
        // are not repeated if this execution times out.
        saveFormulaCloneDeploymentState_(
          record.fileId,
          state,
        );
      }

      const allBackupsComplete = state.destinations.every(
        (item) => item.backupCompleted,
      );

      if (allBackupsComplete) {
        state.phase = "deployment";
        state.status = "running";
      }

      saveFormulaCloneDeploymentState_(
        record.fileId,
        state,
      );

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
      // Defensive safeguard: never deploy unless every backup exists.
      const allBackupsComplete = state.destinations.every(
        (item) => item.backupCompleted && item.backup && item.txtBackup,
      );

      if (!allBackupsComplete) {
        throw new Error(
          "Deployment blocked because one or more destination backups are missing.",
        );
      }

      const { sheet: sourceSheet } = getFormulaCloneSource_(
        state.target,
        state.sheetName,
        sessionId,
        signature,
      );

      for (const destination of state.destinations) {
        if (processed >= size) break;
        if (destination.deploymentCompleted) continue;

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
          }

          destination.deploymentCompleted = true;
          destination.status = "Updated";
          destination.details = details;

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

        saveFormulaCloneDeploymentState_(record.fileId, state);
      }

      const allDeploymentsComplete = state.destinations.every(
        (item) => item.deploymentCompleted,
      );

      if (allDeploymentsComplete) {
        state.phase = "completed";
        state.status = "completed";

        logResponse(
          `Formula clone completed. Target: ${state.target}, ` +
          `Tab: ${state.sheetName}, Mode: ${state.cloneMode}, ` +
          `Updated: ${state.updated}, Failed: ${state.failed}.`,
        );
      }

      saveFormulaCloneDeploymentState_(
        record.fileId,
        state,
      );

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
    lock.releaseLock();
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
    destinations: eligible.map((item) => ({
      managerId: item.managerId,
      spreadsheetName: item.spreadsheetName,
      spreadsheetId: item.spreadsheetId,
      sheetName: item.sheetName,
      status: "Ready",
    })),
    skipped,
    backupFileName:
      `Formula-Clone-Backup-${safeSheetName}-${date}.txt`,
  };
}

/**
 * Creates a recoverable full-spreadsheet Drive backup.
 * The backup is created before any destination is modified.
 */
function createFormulaCloneDriveBackup_(destinationSheet, backupFolder) {
  const sourceSS = destinationSheet.getParent();
  const sourceFile = DriveApp.getFileById(sourceSS.getId());

  const managerId = String(
    getManagerIdFromSpreadsheet_(sourceSS.getId()) || "Unknown",
  );

  const timestamp = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone(),
    "yyyyMMdd-HHmmss",
  );

  const backupName = [
    sourceSS.getName(),
    managerId,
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
 * The destination sheet itself is never deleted.
 */
function applyFormulaCloneFull_(
  sourceSheet,
  destinationSheet,
  destinationSpreadsheet,
) {
  const temporarySheet = sourceSheet.copyTo(
    destinationSpreadsheet,
  );

  try {
    temporarySheet.setName(`__GCB_CLONE_${Utilities.getUuid().slice(0, 12)}`);

    const rows = temporarySheet.getMaxRows();
    const columns = temporarySheet.getMaxColumns();

    ensureFormulaCloneGrid_(destinationSheet, rows, columns);

    // Remove existing merges before replacing the tab contents.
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

    // Reapply the original template formulas exactly.
    // This avoids retaining references to the temporary copied tab.
    applyFormulaCloneFormulas_(sourceSheet, destinationSheet);

    const dimensionDetails = copyFormulaCloneDimensions_(
      temporarySheet,
      destinationSheet,
      destinationSpreadsheet.getId(),
      rows,
      columns,
    );

    // Copy selected sheet-level layout settings.
    destinationSheet.setFrozenRows(temporarySheet.getFrozenRows());

    destinationSheet.setFrozenColumns(temporarySheet.getFrozenColumns());

    destinationSheet.setHiddenGridlines(temporarySheet.hasHiddenGridlines());

    destinationSheet.setRightToLeft(temporarySheet.isRightToLeft());

    // Rebuild conditional formatting rules for the destination tab.
    const conditionalRules = temporarySheet
      .getConditionalFormatRules()
      .map((rule) => {
        const destinationRanges = rule
          .getRanges()
          .map((range) => destinationSheet.getRange(range.getA1Notation()));

        return rule.copy().setRanges(destinationRanges).build();
      });

    destinationSheet.setConditionalFormatRules(conditionalRules);

    return {
      rows,
      columns,
      ...dimensionDetails,
    };
  } finally {
    // Always remove the temporary source copy.
    destinationSpreadsheet.deleteSheet(temporarySheet);
  }
}

/**
 * Main deployment endpoint.
 */
function executeFormulaClone(
  sessionId,
  signature,
  target,
  sheetName,
  cloneMode,
  backupConfirmed,
) {
  requireRole(sessionId, signature, "admin");

  if (backupConfirmed !== true) {
    throw new Error(
      "Please review and confirm the Drive backup before proceeding.",
    );
  }

  const validatedTarget = String(target || "").trim();
  const validatedSheetName = String(sheetName || "").trim();
  const validatedMode = String(cloneMode || "").trim();

  if (!["main", "external-main"].includes(validatedTarget)) {
    throw new Error("Invalid formula clone target.");
  }

  if (!validatedSheetName || validatedSheetName.length > 100) {
    throw new Error("Invalid source sheet tab.");
  }

  if (!["full", "formulas", "formatting"].includes(validatedMode)) {
    throw new Error("Invalid formula clone mode.");
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(10000)) {
    throw new Error(
      "Another deployment is currently running. Please try again shortly.",
    );
  }

  try {
    const properties = PropertiesService.getScriptProperties();

    const folderId = String(
      properties.getProperty("FORMULA_CLONE_BACKUP_FOLDER_ID") || "",
    ).trim();

    if (!folderId) {
      throw new Error("FORMULA_CLONE_BACKUP_FOLDER_ID is not configured.");
    }

    const backupFolder = DriveApp.getFolderById(folderId);

    const date = Utilities.formatDate(
      new Date(),
      Session.getScriptTimeZone(),
      "yyyy-MM-dd",
    );

    const dateFolderIterator = backupFolder.getFoldersByName(date);

    const dateFolder = dateFolderIterator.hasNext()
      ? dateFolderIterator.next()
      : backupFolder.createFolder(date);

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

    const spreadsheetBackups = [];

    // 1. Back up every eligible destination tab first.
    for (const item of eligible) {
      const backup = createFormulaCloneDriveBackup_(item.sheet, dateFolder);

      spreadsheetBackups.push({
        spreadsheetName: item.spreadsheetName,
        sheetName: item.sheetName,
        ...backup,
      });
    }

    // 2. Create the TXT audit backup in the same date folder.
    // Use your existing helper to collect formulas and static displayed values.
    const txtContent = buildFormulaCloneBackupTxt_(
      eligible,
      validatedTarget,
      validatedSheetName,
    );

    const txtBackup = createFormulaCloneTxtBackup_(
      dateFolder,
      `Formula Clone - ${target} - ${sheetName} - ${Date.now()}.txt`,
      txtContent,
    );

    // 3. Only after all backups succeed, proceed with the clone operations.

    // -------------------------------------------------------
    // APPLY CLONE
    // Every eligible destination now has a Drive backup.
    // -------------------------------------------------------

    let updated = 0;
    let failed = 0;

    const results = [];

    eligible.forEach((destination) => {
      try {
        const destinationSheet = destination.sheet;
        
        if (!destinationSheet) {
          throw new Error(
            `Destination tab "${validatedSheetName}" was not found.`,
          );
        }
        
        const ss = destinationSheet.getParent();

        let details = {};

        if (validatedMode === "full") {
          details = applyFormulaCloneFull_(sourceSheet, destinationSheet, ss);
        } else if (validatedMode === "formulas") {
          details = applyFormulaCloneFormulas_(sourceSheet, destinationSheet);
        } else if (validatedMode === "formatting") {
          details = applyFormulaCloneFormatting_(
            sourceSheet,
            destinationSheet,
            ss,
          );
        }

        updated++;

        results.push({
          managerId: destination.managerId,
          spreadsheetId: destination.spreadsheetId,
          spreadsheetName: destination.spreadsheetName,
          sheetName: destination.sheetName,
          success: true,
          details,
        });
      } catch (error) {
        failed++;

        results.push({
          managerId: destination.managerId,
          spreadsheetId: destination.spreadsheetId,
          spreadsheetName: destination.spreadsheetName,
          sheetName: destination.sheetName,
          success: false,
          error: String(error?.message || error).slice(0, 300),
        });

        console.warn(
          `[Formula Clone] Failed for ${destination.managerId} → ` +
            `${destination.sheetName}:`,
          error,
        );
      }
    });

    logResponse(
      `Formula clone completed. Target: ${validatedTarget}, ` +
        `Tab: ${validatedSheetName}, Mode: ${validatedMode}, ` +
        `Updated: ${updated}, Failed: ${failed}.`,
    );

    return {
      success: failed === 0,
      target: validatedTarget,
      sheetName: validatedSheetName,
      cloneMode: validatedMode,
      updated,
      failed,
      skipped,
      backups: spreadsheetBackups,
      txtBackup,
      results,
    };
  } finally {
    lock.releaseLock();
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

