const ActivityValidation = (() => {
  const MAX_CLIENT_NAME_LENGTH = 100;
  const MAX_TYPE_LENGTH = 100;
  const MAX_TASK_LENGTH = 500;

  const MIN_HOURS = 0;
  const MAX_HOURS = 24;

  function clientActivityForm(formData) {
    Validation.requireObject(formData, "Form data");

    const client = Validation.requiredString(formData.client, "Client", {
      maxLength: MAX_CLIENT_NAME_LENGTH,
    });

    const hour = Validation.number(formData.hour, "Hours", {
      min: MIN_HOURS,
      max: MAX_HOURS,
    });

    const type = Validation.requiredString(formData.type, "Type", {
      maxLength: MAX_TYPE_LENGTH,
    });

    const task = Validation.requiredString(formData.task, "Task", {
      maxLength: MAX_TASK_LENGTH,
    });

    if (task.toLowerCase() === "loading...") {
      throw new Error("Please enter a valid task.");
    }

    return {
      client,
      hour,
      type,
      task,
    };
  }

  function todayHoursRecord(record, index = 0) {
    Validation.requireObject(record, `Record ${index + 1}`);

    const row = Validation.integer(record.row, `Record ${index + 1} row`, {
      min: Validation.START_ROW,
    });

    const recordAction = Validation.action(
      record.action,
      `Record ${index + 1} action`,
    );

    const sourceSheet = Validation.optionalString(
      record.sourceSheet,
      `Record ${index + 1} source sheet`,
      {
        maxLength: 100,
      },
    );

    let sourceRow = null;

    if (
      record.sourceRow !== null &&
      record.sourceRow !== undefined &&
      String(record.sourceRow).trim() !== ""
    ) {
      sourceRow = Validation.integer(
        record.sourceRow,
        `Record ${index + 1} source row`,
        {
          min: Validation.START_ROW,
        },
      );
    }

    const snapshotFields = [
      "originalType",
      "originalTask",
      "originalHours",
      "originalDate",
    ];

    snapshotFields.forEach((field) => {
      if (!Object.prototype.hasOwnProperty.call(record, field)) {
        throw new Error(
          `Record ${index + 1} is missing its original record snapshot.`,
        );
      }
    });

    const originalType = Validation.optionalString(
      record.originalType,
      `Record ${index + 1} original type`,
      { maxLength: MAX_TYPE_LENGTH },
    );

    const originalTask = Validation.optionalString(
      record.originalTask,
      `Record ${index + 1} original task`,
      { maxLength: MAX_TASK_LENGTH },
    );

    const originalHours = Validation.number(
      record.originalHours,
      `Record ${index + 1} original hours`,
      {
        min: MIN_HOURS,
        max: MAX_HOURS,
      },
    );

    const originalDate = Validation.requiredString(
      record.originalDate,
      `Record ${index + 1} original date`,
      { maxLength: 20 },
    );

    if (recordAction === "delete") {
      return {
        row,
        action: "delete",
        sourceSheet,
        sourceRow,
        originalType,
        originalTask,
        originalHours,
        originalDate,
      };
    }

    const type = Validation.requiredString(
      record.type,
      `Record ${index + 1} type`,
      {
        maxLength: MAX_TYPE_LENGTH,
      },
    );

    const task = Validation.requiredString(
      record.task,
      `Record ${index + 1} task`,
      {
        maxLength: MAX_TASK_LENGTH,
      },
    );

    if (task.toLowerCase() === "loading...") {
      throw new Error(`Invalid task for record ${index + 1}.`);
    }

    const hours = Validation.number(record.hours, `Record ${index + 1} hours`, {
      min: MIN_HOURS,
      max: MAX_HOURS,
    });

    return {
      row,
      action: "update",
      type,
      task,
      hours,
      sourceSheet,
      sourceRow,
      originalType,
      originalTask,
      originalHours,
      originalDate,
    };
  }

  function todayHoursRecords(records) {
    if (!Array.isArray(records)) {
      throw new Error("Records must be an array.");
    }

    if (!records.length) {
      return [];
    }

    const normalized = [];
    const rows = new Set();

    records.forEach((record, index) => {
      const normalizedRecord = todayHoursRecord(record, index);

      if (rows.has(normalizedRecord.row)) {
        throw new Error(`Duplicate row submitted: ${normalizedRecord.row}`);
      }

      rows.add(normalizedRecord.row);
      normalized.push(normalizedRecord);
    });

    return normalized;
  }

  return {
    MAX_CLIENT_NAME_LENGTH,
    clientActivityForm,
    todayHoursRecord,
    todayHoursRecords,
  };
})();

const GCB_HOURS_REQUEST_LEDGER_CONFIG = {
  sheetName: "__GCB_HOURS_REQUEST_LEDGER",
  headers: [
    "Entry ID",
    "Batch ID",
    "Client",
    "Task",
    "Type",
    "Date",
    "Target Tab ID",
    "Target Row",
    "Applied At",
    "Payload Fingerprint",
  ],
};

const GCB_TODAY_HOURS_OPERATION_LEDGER = {
  sheetName: "__GCB_TODAY_HOURS_OPS",
  headers: [
    "Request ID",
    "Payload Fingerprint",
    "Client",
    "Result JSON",
    "Applied At",
    "Sync Status",
    "Sync Updated At",
  ],
};

const GCB_TODAY_HOURS_SYNC_LEASE = {
  PROPERTY_PREFIX: "GCB_TODAY_HOURS_SYNC_LEASE_",
  DURATION_MS: 10 * 60 * 1000,
  LOCK_TIMEOUT_MS: 10000,
};

function withHoursSaveLock_(callback) {
  const lock = LockService.getScriptLock();

  if (!lock.tryLock(10000)) {
    throw new Error(
      "Another hours update is in progress. Please try again in a few seconds.",
    );
  }

  try {
    return callback();
  } finally {
    lock.releaseLock();
  }
}

function validateManualHoursFormData(formData) {
  return ActivityValidation.clientActivityForm(formData);
}

function getHoursIdempotencyLedger_(spreadsheet) {
  if (!spreadsheet) {
    throw new Error("Unable to access the hours ledger spreadsheet.");
  }

  const config = GCB_HOURS_REQUEST_LEDGER_CONFIG;
  const legacyHeaders = config.headers.slice(0, 9);

  let ledger = spreadsheet.getSheetByName(config.sheetName);

  if (!ledger) {
    ledger = spreadsheet.insertSheet(config.sheetName);
  }

  const lastRow = ledger.getLastRow();

  if (lastRow === 0) {
    ledger.getRange(1, 1, 1, config.headers.length).setValues([config.headers]);
  } else {
    const actualLegacyHeaders = ledger
      .getRange(1, 1, 1, legacyHeaders.length)
      .getDisplayValues()[0];

    const legacySchemaMatches = legacyHeaders.every(
      (header, index) => actualLegacyHeaders[index] === header,
    );

    if (!legacySchemaMatches) {
      throw new Error(
        `Invalid schema in "${config.sheetName}". ` +
          "The existing ledger was not modified.",
      );
    }

    const fingerprintHeader = ledger.getRange(1, 10).getDisplayValue();

    if (!fingerprintHeader) {
      // Migrate the existing nine-column ledger without changing its rows.
      ledger.getRange(1, 10).setValue("Payload Fingerprint");
    } else {
      const actualHeaders = ledger
        .getRange(1, 1, 1, config.headers.length)
        .getDisplayValues()[0];

      const schemaMatches = config.headers.every(
        (header, index) => actualHeaders[index] === header,
      );

      if (!schemaMatches) {
        throw new Error(
          `Invalid schema in "${config.sheetName}". ` +
            "The existing ledger was not modified.",
        );
      }
    }
  }

  ledger.setFrozenRows(1);

  if (!ledger.isSheetHidden()) {
    const hasOtherVisibleSheet = spreadsheet
      .getSheets()
      .some(
        (sheet) =>
          sheet.getSheetId() !== ledger.getSheetId() && !sheet.isSheetHidden(),
      );

    if (hasOtherVisibleSheet) {
      try {
        ledger.hideSheet();
      } catch (error) {
        console.warn("[HoursLedger] Unable to hide ledger sheet:", error);
      }
    }
  }

  return ledger;
}

function fingerprintHoursRequest_(sheet, data, clientName) {
  const payload = {
    spreadsheetId: sheet.getParent().getId(),
    targetSheetId: sheet.getSheetId(),
    client: normalizeText(String(clientName || "").trim()),
    task: normalizeText(String(data.task || "").trim()),
    type: normalizeText(String(data.type || "").trim()),
    date: data.date ? normalizeHoursRecordDate_(data.date) : null,
    hours: Number(data.hour ?? data.hours),
  };

  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    JSON.stringify(payload),
    Utilities.Charset.UTF_8,
  );

  return Utilities.base64Encode(digest);
}

function getGcbHoursRequestLedgerSheet_(spreadsheet) {
  if (!spreadsheet || typeof spreadsheet.getId !== "function") {
    throw new Error("The destination operational spreadsheet is required.");
  }

  return getHoursIdempotencyLedger_(spreadsheet);
}

/**
 * Selects the ledger belonging to the spreadsheet that owns the target
 * sheet. This works for both manager operational and external spreadsheets.
 */
function getHoursIdempotencyLedgerForSheet_(targetSheet) {
  if (!targetSheet || typeof targetSheet.getParent !== "function") {
    throw new Error("A valid target sheet is required for the hours ledger.");
  }

  const destinationSS = targetSheet.getParent();

  return getHoursIdempotencyLedger_(destinationSS);
}

function findAppliedHoursEntry_(ledger, entryId) {
  const lastRow = ledger.getLastRow();

  if (lastRow < 2) {
    return null;
  }

  return ledger
    .getRange(2, 1, lastRow - 1, 1)
    .createTextFinder(String(entryId))
    .matchCase(true)
    .matchEntireCell(true)
    .findNext();
}

function makeCellValue_(value) {
  if (typeof value === "number") {
    return { userEnteredValue: { numberValue: value } };
  }

  return {
    userEnteredValue: {
      stringValue: String(value ?? ""),
    },
  };
}

function getFirstEmptyRowExcluding_(sheet, col, startRow, reservedRows) {
  const lastRow = sheet.getLastRow();

  if (lastRow < startRow) {
    let row = startRow;
    while (reservedRows.has(row)) row++;
    return row;
  }

  const values = sheet
    .getRange(startRow, col, lastRow - startRow + 1, 1)
    .getValues();

  for (let i = 0; i < values.length; i++) {
    const row = startRow + i;

    if (!values[i][0] && !reservedRows.has(row)) {
      return row;
    }
  }

  let row = lastRow + 1;
  while (reservedRows.has(row)) row++;

  return row;
}

function normalizeHoursRecordDate_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "M/d/yyyy");
  }

  if (typeof value === "string" && value.trim()) {
    const text = value.trim();
    const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);

    if (match) {
      return `${Number(match[1])}/${Number(match[2])}/${match[3]}`;
    }
  }

  return "";
}

function toSheetsDateSerial_(date) {
  const dateOnly = new Date(date);
  dateOnly.setHours(0, 0, 0, 0);

  const utcDate = Date.UTC(
    dateOnly.getFullYear(),
    dateOnly.getMonth(),
    dateOnly.getDate(),
  );

  // Google Sheets date serial epoch: December 30, 1899.
  return utcDate / 86400000 + 25569;
}

function recordClientHoursToSheetIdempotent_(
  sheet,
  data,
  entryId,
  batchId,
  clientName,
  reservedRows = new Set(),
) {
  if (!sheet || !sheet.getParent()) {
    throw new Error("A valid destination sheet is required.");
  }

  if (!(reservedRows instanceof Set)) {
    throw new Error("reservedRows must be a Set.");
  }

  const spreadsheet = sheet.getParent();
  const ledger = getHoursIdempotencyLedger_(spreadsheet);

  const type = String(data.type || "").trim();
  const task = String(data.task || "").trim();
  const hours = Number(data.hours ?? data.hour);

  if (!type || !task || !Number.isFinite(hours) || hours < 0 || hours > 24) {
    throw new Error("Invalid hours record.");
  }

  if (!String(entryId || "").trim()) {
    throw new Error("A valid entry ID is required.");
  }

  const normalizedData = {
    ...data,
    type,
    task,
    hours,
  };

  const payloadFingerprint = fingerprintHoursRequest_(
    sheet,
    normalizedData,
    clientName,
  );

  /*
   * Check the ledger before modifying the destination.
   * The finder returns a Range or null.
   */
  const existingEntry = findAppliedHoursEntry_(ledger, entryId);

  if (existingEntry) {
    const existingRow = existingEntry.getRow();

    const ledgerValues = ledger
      .getRange(existingRow, 1, 1, 10)
      .getDisplayValues()[0];

    const storedFingerprint = ledgerValues[9];

    if (!storedFingerprint) {
      throw new Error(
        `HOURS_CONFLICT: Entry "${entryId}" already exists in the ` +
          "legacy ledger, but its original payload cannot be verified. " +
          "No additional hours were recorded.",
      );
    }

    if (storedFingerprint !== payloadFingerprint) {
      throw new Error(
        `HOURS_CONFLICT: Entry "${entryId}" was already used with ` +
          "a different payload. No additional hours were recorded.",
      );
    }

    return {
      success: true,
      action: "already-applied",
      duplicatePrevented: true,
      row: Number(ledgerValues[7]) || null,
    };
  }

  const startRow = 3;
  const today = formatDateSafe(new Date(), "M/d/yyyy");
  const lastRow = sheet.getLastRow();
  const rowCount = Math.max(1, lastRow - startRow + 1);

  const values = sheet.getRange(startRow, 5, rowCount, 4).getValues();

  let targetRow = null;
  let currentHours = 0;

  for (let i = 0; i < values.length; i++) {
    const [existingType, existingTask, existingHours, entryDate] = values[i];

    const candidateRow = startRow + i;

    const sameType = normalizeText(existingType) === normalizeText(type);

    const sameTask = normalizeText(existingTask) === normalizeText(task);

    const sameDate = normalizeHoursRecordDate_(entryDate) === today;

    if (sameType && sameTask && sameDate) {
      targetRow = candidateRow;
      currentHours = Number(existingHours) || 0;
      break;
    }
  }

  let action;
  let requests;

  if (targetRow !== null) {
    const newHours = currentHours + hours;

    action = "updated";

    requests = [
      {
        updateCells: {
          range: {
            sheetId: sheet.getSheetId(),
            startRowIndex: targetRow - 1,
            endRowIndex: targetRow,
            startColumnIndex: 6,
            endColumnIndex: 7,
          },
          rows: [
            {
              values: [makeCellValue_(newHours)],
            },
          ],
          fields: "userEnteredValue",
        },
      },
    ];
  } else {
    targetRow = getFirstEmptyRowExcluding_(sheet, 5, startRow, reservedRows);

    action = "created";

    requests = [
      {
        updateCells: {
          range: {
            sheetId: sheet.getSheetId(),
            startRowIndex: targetRow - 1,
            endRowIndex: targetRow,
            startColumnIndex: 4,
            endColumnIndex: 8,
          },
          rows: [
            {
              values: [
                makeCellValue_(type),
                makeCellValue_(task),
                makeCellValue_(hours),
                {
                  userEnteredValue: {
                    numberValue: toSheetsDateSerial_(new Date()),
                  },
                  userEnteredFormat: {
                    numberFormat: {
                      type: "DATE",
                      pattern: "M/d/yyyy",
                    },
                  },
                },
              ],
            },
          ],
          fields: "userEnteredValue,userEnteredFormat.numberFormat",
        },
      },
    ];
  }

  /*
   * Append the target mutation and ledger entry in one batch.
   * The fingerprint is column J.
   */
  const ledgerRow = ledger.getLastRow() + 1;

  const ledgerValues = [
    entryId,
    batchId,
    clientName,
    task,
    type,
    today,
    sheet.getSheetId(),
    targetRow,
    new Date().toISOString(),
    payloadFingerprint,
  ];

  requests.push({
    updateCells: {
      range: {
        sheetId: ledger.getSheetId(),
        startRowIndex: ledgerRow - 1,
        endRowIndex: ledgerRow,
        startColumnIndex: 0,
        endColumnIndex: ledgerValues.length,
      },
      rows: [
        {
          values: ledgerValues.map(makeCellValue_),
        },
      ],
      fields: "userEnteredValue",
    },
  });

  Sheets.Spreadsheets.batchUpdate({ requests }, spreadsheet.getId());

  return {
    success: true,
    action,
    duplicatePrevented: false,
    row: targetRow,
  };
}

function recordManualClientHoursFromForm(sessionId, signature, formData) {
  const session = requireRole(sessionId, signature, "manager");
  const workspace = getManagerWorkspaceForSession_(session);

  return withHoursSaveLock_(() =>
    recordManualClientHoursFromForm_(formData, workspace),
  );
}

function recordManualClientHoursFromForm_(formData, workspace) {
  if (!workspace || !workspace.spreadsheet || !workspace.managerId) {
    throw new Error("A valid manager workspace is required.");
  }

  const data = ActivityValidation.clientActivityForm(formData);

  const requestId = String(formData.requestId || "").trim();

  if (!requestId) {
    throw new Error("A valid request ID is required to record hours safely.");
  }

  const managerSS = workspace.spreadsheet;

  const clientSheet = managerSS
    .getSheets()
    .find(
      (sheet) => normalizeText(sheet.getName()) === normalizeText(data.client),
    );

  if (!clientSheet) {
    throw new Error(
      `Sheet "${data.client}" not found in manager "${workspace.managerId}"'s spreadsheet.`,
    );
  }

  return recordClientHoursToSheetIdempotent_(
    clientSheet,
    {
      type: data.type,
      task: data.task,
      hours: data.hour,
    },
    `${requestId}:1`,
    requestId,
    data.client,
  );
}

function validateHoursBatchFormData_(formData) {
  Validation.requireObject(formData, "Batch form data");

  const client = Validation.requiredString(formData.client, "Client", {
    maxLength: 100,
  });

  const requestId = Validation.requiredString(
    formData.requestId,
    "Request ID",
    { maxLength: 200 },
  );

  if (!Array.isArray(formData.records) || formData.records.length === 0) {
    throw new Error("At least one hours entry is required.");
  }

  const records = formData.records.map((record, index) => {
    try {
      const validated = ActivityValidation.clientActivityForm({
        client,
        type: record?.type,
        task: record?.task,
        hour: record?.hour,
      });

      return {
        type: validated.type,
        task: validated.task,
        hour: validated.hour,
      };
    } catch (error) {
      throw new Error(
        `Invalid hours entry ${index + 1}: ${error.message || String(error)}`,
      );
    }
  });

  return { client, requestId, records };
}

function recordManualClientHoursBatchFromForm(sessionId, signature, formData) {
  const session = requireRole(sessionId, signature, "manager");
  const workspace = getManagerWorkspaceForSession_(session);

  return withHoursSaveLock_(() =>
    recordManualClientHoursBatchFromForm_(formData, workspace),
  );
}

function recordManualClientHoursBatchFromForm_(formData, workspace) {
  if (!workspace || !workspace.spreadsheet || !workspace.managerId) {
    throw new Error("A valid manager workspace is required.");
  }

  const batch = validateHoursBatchFormData_(formData);
  const managerSS = workspace.spreadsheet;

  const clientSheet = managerSS
    .getSheets()
    .find(
      (sheet) => normalizeText(sheet.getName()) === normalizeText(batch.client),
    );

  if (!clientSheet) {
    throw new Error(
      `Sheet "${batch.client}" not found in manager "${workspace.managerId}"'s spreadsheet.`,
    );
  }

  const results = [];
  const reservedRows = new Set();

  batch.records.forEach((record, index) => {
    const entryId = `${batch.requestId}:${index + 1}`;

    const result = recordClientHoursToSheetIdempotent_(
      clientSheet,
      {
        type: record.type,
        task: record.task,
        hours: record.hour,
      },
      entryId,
      batch.requestId,
      batch.client,
      reservedRows,
    );

    if (result.action === "created") {
      reservedRows.add(result.row);
    }

    results.push(result);
  });

  return {
    success: true,
    managerId: workspace.managerId,
    client: batch.client,
    requestId: batch.requestId,
    entries: results.length,
    duplicatePrevented: results.filter((result) => result.duplicatePrevented)
      .length,
    results,
  };
}

function recordExternalClientHoursBatchFromForm(
  sessionId,
  signature,
  formData,
) {
  const session = requireRole(sessionId, signature, "manager");
  const workspace = getManagerWorkspaceForSession_(session);

  return withHoursSaveLock_(() =>
    recordExternalClientHoursBatchFromForm_(formData, workspace),
  );
}

function recordExternalClientHoursBatchFromForm_(formData, workspace) {
  if (!workspace?.spreadsheet || !workspace.managerId) {
    throw new Error("A valid manager workspace is required.");
  }

  const batch = validateHoursBatchFormData_(formData);
  const managerSS = workspace.spreadsheet;

  // Resolve this manager's External Sheets registry.
  const registrySheet = managerSS.getSheetByName(
    EXTERNAL_SHEETS_CONFIG.registrySheet,
  );

  if (!registrySheet || registrySheet.getLastRow() < 2) {
    throw new Error(
      `External Sheets registry not found for manager "${workspace.managerId}".`,
    );
  }

  const registryValues = registrySheet
    .getRange(2, 1, registrySheet.getLastRow() - 1, 5)
    .getValues();

  const normalizedClient = normalizeText(batch.client);

  const externalRow = registryValues.find(
    (row) =>
      normalizeText(String(row[1] || "")) === normalizedClient &&
      String(row[0] || "").trim() !== "",
  );

  if (!externalRow) {
    throw new Error(
      `External client "${batch.client}" was not found in manager "${workspace.managerId}"'s registry.`,
    );
  }

  const spreadsheetId = String(externalRow[0] || "").trim();

  let externalSS;

  try {
    externalSS = openSpreadsheetById(spreadsheetId);
  } catch (error) {
    throw new Error(
      `Unable to access the external spreadsheet for "${batch.client}".`,
      { cause: error },
    );
  }

  // Resolve valid project sheets.
  const projectSheets = getExternalProjectSheets_(externalSS);

  if (!Array.isArray(projectSheets)) {
    throw new Error("Unable to resolve the external project's sheets.");
  }

  const validProjectSheets = new Map();

  projectSheets.forEach((sheet) => {
    const normalizedName = normalizeText(sheet.getName());

    if (!normalizedName) return;

    if (validProjectSheets.has(normalizedName)) {
      throw new Error(
        `Duplicate project sheet name detected after normalization: "${sheet.getName()}".`,
      );
    }

    validProjectSheets.set(normalizedName, sheet);
  });

  // Validate every destination before writing any records.
  const resolvedRecords = batch.records.map((record, index) => {
    const requestedTask = String(record.task || "").trim();

    const projectSheet = validProjectSheets.get(normalizeText(requestedTask));

    if (!projectSheet) {
      throw new Error(
        `Project sheet "${requestedTask}" was not found for client "${batch.client}".`,
      );
    }

    return {
      ...record,
      task: projectSheet.getName(),
      projectSheet,
      entryId: `${batch.requestId}:${index + 1}`,
    };
  });

  // Record validated entries with idempotency protection.
  const results = [];
  const reservedRowsBySheet = new Map();

  resolvedRecords.forEach((record) => {
    const sheetId = record.projectSheet.getSheetId();

    if (!reservedRowsBySheet.has(sheetId)) {
      reservedRowsBySheet.set(sheetId, new Set());
    }

    const reservedRows = reservedRowsBySheet.get(sheetId);

    const result = recordClientHoursToSheetIdempotent_(
      record.projectSheet,
      {
        type: record.type,
        task: record.task,
        hours: record.hour,
      },
      record.entryId,
      batch.requestId,
      batch.client,
      reservedRows,
    );

    if (result.action === "created") {
      reservedRows.add(result.row);
    }

    results.push(result);
  });

  // Rebuild the external Projects summary.
  SpreadsheetApp.flush();

  const aggregation = combineExternalSheetData_(spreadsheetId);

  if (!aggregation || aggregation.success !== true) {
    throw new Error(
      `Hours were recorded, but the Projects summary could not be confirmed for "${batch.client}".`,
    );
  }

  // Refresh the internal snapshot without revalidating or replacing E1.
  const internalClient = refreshExistingExternalClientSnapshot_(
    batch.client,
    spreadsheetId,
    managerSS,
  );

  return {
    success: true,
    managerId: workspace.managerId,
    client: batch.client,
    requestId: batch.requestId,
    entries: results.length,
    duplicatePrevented: results.filter((result) => result.duplicatePrevented)
      .length,
    results,
    aggregation,
    internalClient,
  };
}

function getTodayClientHours(sessionId, signature, clientName) {
  const session = requireCapability(sessionId, signature, "hours.view");
  const workspace = getManagerWorkspaceForSession_(session);
  const managerSS = workspace.spreadsheet;

  if (typeof clientName !== "string" || !clientName.trim()) {
    return { error: "INVALID_CLIENT" };
  }

  let normalizedClient = normalizeText(clientName.trim());

  try {
    if (!normalizedClient || !String(normalizedClient).trim()) {
      return {
        success: false,
        message: "Client is required.",
        records: [],
      };
    }

    normalizedClient = String(normalizedClient).trim();

    const startRow = 3;
    const today = formatDateSafe(new Date(), "M/d/yyyy");

    const registrySheet = managerSS.getSheetByName(
      EXTERNAL_SHEETS_CONFIG.registrySheet,
    );

    let externalSpreadsheetId = null;

    if (registrySheet && registrySheet.getLastRow() >= 2) {
      const registryValues = registrySheet
        .getRange(2, 1, registrySheet.getLastRow() - 1, 5)
        .getValues();

      const externalRow = registryValues.find(
        (row) =>
          normalizeText(String(row[1] || "")) === normalizedClient &&
          String(row[0] || "").trim() !== "",
      );

      if (externalRow) {
        externalSpreadsheetId = String(externalRow[0] || "").trim();
      }
    }

    if (!externalSpreadsheetId) {
      const clientSheet = managerSS
        .getSheets()
        .find(
          (sheet) =>
            normalizeText(sheet.getName()) === normalizeText(clientName),
        );

      if (!clientSheet) {
        return {
          success: false,
          message: `Sheet "${clientName}" not found.`,
          records: [],
        };
      }

      const lastRow = clientSheet.getLastRow();

      if (lastRow < startRow) {
        return { success: true, records: [] };
      }

      const data = clientSheet
        .getRange(startRow, 5, lastRow - startRow + 1, 4)
        .getValues();

      const records = [];

      data.forEach((row, index) => {
        const [type, task, hours, date] = row;

        if (formatDateSafe(date, "M/d/yyyy") !== today) return;

        if (
          !type &&
          !task &&
          (hours === "" || hours === null || hours === undefined)
        ) {
          return;
        }

        records.push({
          row: startRow + index,
          sourceSheet: "",
          sourceRow: null,
          type: type || "",
          task: task || "",
          hours: Number(hours) || 0,
          date: formatDateSafe(date, "M/d/yyyy"),
        });
      });

      return { success: true, records };
    }

    let externalSS;

    try {
      externalSS = openSpreadsheetById(externalSpreadsheetId);
    } catch (error) {
      console.error(
        `[Today Hours] Cannot open external spreadsheet for manager ${workspace.managerId}, client ${clientName}.`,
        error,
      );

      throw new Error(
        `Unable to access the external spreadsheet for "${clientName}".`,
      );
    }

    const records = [];

    getExternalProjectSheets_(externalSS).forEach((projectSheet) => {
      const lastRow = projectSheet.getLastRow();
      if (lastRow < startRow) return;

      const data = projectSheet
        .getRange(startRow, 5, lastRow - startRow + 1, 4)
        .getValues();

      data.forEach((row, index) => {
        const [type, task, hours, date] = row;

        if (formatDateSafe(date, "M/d/yyyy") !== today) return;

        if (
          !type &&
          !task &&
          (hours === "" || hours === null || hours === undefined)
        ) {
          return;
        }

        const sourceRow = startRow + index;

        records.push({
          row: sourceRow,
          sourceSheet: projectSheet.getName(),
          sourceRow,
          type: type || "",
          task: task || "",
          hours: Number(hours) || 0,
          date: formatDateSafe(date, "M/d/yyyy"),
        });
      });
    });

    records.sort((a, b) => {
      const sheetOrder = a.sourceSheet.localeCompare(b.sourceSheet);

      return sheetOrder || Number(a.sourceRow) - Number(b.sourceRow);
    });

    return { success: true, records };
  } catch (error) {
    throw new Error(error?.message || String(error));
  }
}

function saveEditedTodayClientHours(sessionId, signature, formData) {
  const session = requireRole(sessionId, signature, "manager");
  const workspace = getManagerWorkspaceForSession_(session);

  // Source mutations and ledger commit remain protected by ScriptLock.
  const outcome = withHoursSaveLock_(() =>
    saveEditedTodayClientHours_(formData, workspace),
  );

  if (!outcome || !outcome.result) {
    throw new Error("The hours save operation returned an invalid result.");
  }

  // Run external synchronization AFTER the global lock has been released.
  if (outcome.syncJob) {
    runExternalTodayHoursSyncJob_(outcome.syncJob);
  }

  // Preserve the existing frontend response shape.
  return outcome.result;
}

function saveEditedTodayClientHours_(formData, workspace) {
  Validation.requireObject(formData, "Form data");

  const requestId = Validation.requiredString(
    formData.requestId,
    "Request ID",
    { maxLength: 200 },
  );

  const clientName = Validation.requiredString(formData.client, "Client", {
    maxLength: ActivityValidation.MAX_CLIENT_NAME_LENGTH,
  });

  const records = ActivityValidation.todayHoursRecords(formData.records);

  if (!records.length) {
    return {
      result: {
        success: true,
        message: "No changes to save.",
        requestId,
        duplicatePrevented: false,
      },
      syncJob: null,
    };
  }

  validateTodayHoursOperationRecords_(records);

  const fingerprint = fingerprintTodayHoursOperation_(clientName, records);

  /*
   * Resolve whether the client is internal or external.
   */
  if (!workspace || !workspace.spreadsheet || !workspace.managerId) {
    throw new Error("A valid manager workspace is required.");
  }

  const managerSS = workspace.spreadsheet;

  const registrySheet = managerSS.getSheetByName(
    EXTERNAL_SHEETS_CONFIG.registrySheet,
  );

  let externalSpreadsheetId = null;

  if (registrySheet && registrySheet.getLastRow() >= 2) {
    const registryValues = registrySheet
      .getRange(2, 1, registrySheet.getLastRow() - 1, 5)
      .getValues();

    const normalizedClient = normalizeText(clientName);

    const externalRow = registryValues.find(
      (row) =>
        normalizeText(String(row[1] || "")) === normalizedClient &&
        String(row[0] || "").trim() !== "",
    );

    if (externalRow) {
      externalSpreadsheetId = String(externalRow[0]).trim();
    }
  }

  const isExternal = Boolean(externalSpreadsheetId);
  let destinationSS;
  let clientSheet = null;

  if (isExternal) {
    try {
      destinationSS = openSpreadsheetById(externalSpreadsheetId);
    } catch (error) {
      throw new Error(
        `Unable to access the external spreadsheet for "${clientName}".`,
      );
    }
  } else {
    clientSheet = managerSS
      .getSheets()
      .find(
        (sheet) => normalizeText(sheet.getName()) === normalizeText(clientName),
      );

    if (!clientSheet) {
      throw new Error(
        `Sheet "${clientName}" not found in manager "${workspace.managerId}"'s spreadsheet.`,
      );
    }

    destinationSS = clientSheet.getParent();
  }

  /*
   * The ledger is in the same spreadsheet as the source records.
   * An existing operation is checked BEFORE snapshot validation.
   */
  const ledgerSheet = getTodayHoursOperationLedger_(destinationSS);

  const previousOperation = findTodayHoursOperation_(ledgerSheet, requestId);

  if (previousOperation) {
    if (previousOperation.fingerprint !== fingerprint) {
      throw new Error(
        "HOURS_CONFLICT: This request ID was already used for a different operation. Reload today's hours before trying again.",
      );
    }

    const previousResult = previousOperation.result;

    if (!previousResult || previousResult.success !== true) {
      throw new Error(
        "The saved result for this request could not be verified. No changes were reapplied.",
      );
    }

    /*
     * Source changes already committed.
     * Retry synchronization without repeating source mutations.
     */
    if (isExternal) {
      updateTodayHoursSyncStatus_(
        ledgerSheet,
        previousOperation.rowNumber,
        "PENDING",
      );

      return {
        result: {
          ...previousResult,
          duplicatePrevented: true,
        },
        syncJob: createExternalTodayHoursSyncJob_({
          managerSpreadsheet: managerSS,
          externalSpreadsheet: destinationSS,
          clientName,
          requestId,
        }),
      };
    }

    return {
      result: {
        ...previousResult,
        requestId,
        duplicatePrevented: true,
      },
      syncJob: null,
    };
  }

  const validExternalProjectSheetIds = isExternal
    ? new Set(
        getExternalProjectSheets_(destinationSS).map((sheet) =>
          sheet.getSheetId(),
        ),
      )
    : null;

  const startRow = 3;
  const today = formatDateSafe(new Date(), "M/d/yyyy");
  const timeZone = destinationSS.getSpreadsheetTimeZone();

  /*
   * Resolve records and construct all source mutation requests
   * without writing to any source tab.
   */
  const sheetGroups = new Map();

  if (!isExternal) {
    const lastRow = clientSheet.getLastRow();

    if (lastRow < startRow) {
      throw new Error("No records found.");
    }

    const requestedRows = new Set();

    records.forEach((record) => {
      const rowNumber = Number(record.row);

      if (!Number.isInteger(rowNumber)) {
        throw new Error("Invalid row number.");
      }

      if (rowNumber < startRow || rowNumber > lastRow) {
        throw new Error(
          `HOURS_CONFLICT: Row ${rowNumber} is no longer valid. Reload today's hours and try again.`,
        );
      }

      if (requestedRows.has(rowNumber)) {
        throw new Error(`Duplicate row submitted: ${rowNumber}`);
      }

      requestedRows.add(rowNumber);
    });

    sheetGroups.set(clientSheet.getSheetId(), {
      sheet: clientSheet,
      entries: records.map((record) => ({
        record,
        rowNumber: Number(record.row),
      })),
    });
  } else {
    const requestedSources = new Set();

    records.forEach((record) => {
      const sourceSheetName = String(record.sourceSheet || "").trim();

      const sourceRow = Number(record.sourceRow);

      if (!sourceSheetName) {
        throw new Error(
          `Missing source sheet for external record ${record.row}.`,
        );
      }

      if (!Number.isInteger(sourceRow) || sourceRow < startRow) {
        throw new Error(
          `Invalid source row for external record ${record.row}.`,
        );
      }

      const sourceKey = `${sourceSheetName}::${sourceRow}`;

      if (requestedSources.has(sourceKey)) {
        throw new Error(
          `Duplicate external record submitted: ${sourceSheetName} row ${sourceRow}.`,
        );
      }

      requestedSources.add(sourceKey);

      const projectSheet = destinationSS.getSheetByName(sourceSheetName);

      if (!projectSheet) {
        throw new Error(
          `HOURS_CONFLICT: Project sheet "${sourceSheetName}" no longer exists. Reload today's hours and try again.`,
        );
      }

      if (!validExternalProjectSheetIds.has(projectSheet.getSheetId())) {
        throw new Error(
          `HOURS_CONFLICT: Project sheet "${sourceSheetName}" is not a valid external project sheet. Reload today's hours and try again.`,
        );
      }

      if (sourceRow > projectSheet.getLastRow()) {
        throw new Error(
          `HOURS_CONFLICT: External row ${sourceRow} no longer exists in "${sourceSheetName}". Reload today's hours and try again.`,
        );
      }

      const sheetId = projectSheet.getSheetId();

      if (!sheetGroups.has(sheetId)) {
        sheetGroups.set(sheetId, {
          sheet: projectSheet,
          entries: [],
        });
      }

      sheetGroups.get(sheetId).entries.push({
        record,
        rowNumber: sourceRow,
      });
    });
  }

  /*
   * Build changes for every affected tab.
   * This performs reads and validation only; it does not write.
   */
  const mutationRequests = [];

  sheetGroups.forEach(({ sheet, entries }) => {
    mutationRequests.push(
      ...planTodayHoursSheetMutation_(
        sheet,
        entries,
        today,
        startRow,
        timeZone,
      ),
    );
  });

  const result = {
    success: true,
    message: isExternal
      ? "Today's external client records have been updated."
      : "Today's records have been updated.",
    client: clientName,
    requestId,
    duplicatePrevented: false,
  };

  /*
   * Append the operation ledger entry in the SAME batch as
   * the source edits/deletions/compaction.
   */
  const ledgerRowIndex = ledgerSheet.getLastRow();
  const operationTimestamp = new Date().toISOString();

  const initialSyncStatus = isExternal ? "PENDING" : "COMPLETED";

  mutationRequests.push({
    updateCells: {
      range: {
        sheetId: ledgerSheet.getSheetId(),
        startRowIndex: ledgerRowIndex,
        startColumnIndex: 0,
      },
      rows: [
        {
          values: [
            { userEnteredValue: { stringValue: requestId } },
            { userEnteredValue: { stringValue: fingerprint } },
            { userEnteredValue: { stringValue: clientName } },
            {
              userEnteredValue: {
                stringValue: JSON.stringify(result),
              },
            },
            {
              userEnteredValue: {
                stringValue: operationTimestamp,
              },
            },
            {
              userEnteredValue: {
                stringValue: initialSyncStatus,
              },
            },
            {
              userEnteredValue: {
                stringValue: operationTimestamp,
              },
            },
          ],
        },
      ],
      fields: "userEnteredValue",
    },
  });

  /*
   * Atomic per destination spreadsheet:
   * either all source mutations + ledger entry commit, or none do.
   */
  Sheets.Spreadsheets.batchUpdate(
    { requests: mutationRequests },
    destinationSS.getId(),
  );

  /*
   * Source changes and PENDING status are already committed.
   * Synchronize the external summary and internal snapshot.
   */
  if (isExternal) {
    return {
      result,
      syncJob: createExternalTodayHoursSyncJob_({
        managerSpreadsheet: managerSS,
        externalSpreadsheet: destinationSS,
        clientName,
        requestId,
      }),
    };
  }

  return {
    result,
    syncJob: null,
  };
}

function acquireExternalTodayHoursSyncLease_(spreadsheetId, requestId) {
  const id = String(spreadsheetId || "").trim();

  if (!id) {
    throw new Error("External spreadsheet ID is required for synchronization.");
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(GCB_TODAY_HOURS_SYNC_LEASE.LOCK_TIMEOUT_MS)) {
    throw new Error(
      "Unable to acquire synchronization coordination lock. Please retry.",
    );
  }

  try {
    const properties = PropertiesService.getScriptProperties();

    const propertyKey = GCB_TODAY_HOURS_SYNC_LEASE.PROPERTY_PREFIX + id;

    const now = Date.now();
    const existingRaw = properties.getProperty(propertyKey);

    if (existingRaw) {
      let existing;

      try {
        existing = JSON.parse(existingRaw);
      } catch (error) {
        // Malformed lease can be safely replaced while holding the lock.
        existing = null;
      }

      if (existing && Number(existing.expiresAt) > now && existing.token) {
        return {
          acquired: false,
          expiresAt: Number(existing.expiresAt),
        };
      }
    }

    const lease = {
      token: Utilities.getUuid(),
      requestId: String(requestId || ""),
      spreadsheetId: id,
      acquiredAt: now,
      expiresAt: now + GCB_TODAY_HOURS_SYNC_LEASE.DURATION_MS,
    };

    properties.setProperty(propertyKey, JSON.stringify(lease));

    return {
      acquired: true,
      token: lease.token,
      propertyKey,
      expiresAt: lease.expiresAt,
    };
  } finally {
    lock.releaseLock();
  }
}

function releaseExternalTodayHoursSyncLease_(lease) {
  if (!lease || !lease.acquired || !lease.token || !lease.propertyKey) {
    return false;
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(GCB_TODAY_HOURS_SYNC_LEASE.LOCK_TIMEOUT_MS)) {
    console.warn(
      "[TodayHoursSync] Could not acquire lock to release synchronization lease.",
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

    // Never release a lease owned by another execution.
    if (current.token !== lease.token) {
      return false;
    }

    properties.deleteProperty(lease.propertyKey);

    return true;
  } finally {
    lock.releaseLock();
  }
}

function requireExternalClientSnapshotSync_(
  clientName,
  externalSpreadsheetId,
  managerSS,
) {
  const result = refreshExistingExternalClientSnapshot_(
    clientName,
    externalSpreadsheetId,
    managerSS,
  );

  if (!result || result.synced !== true) {
    if (result?.reason === "conflicting_internal_link") {
      throw new Error(
        `Hours were saved, but the internal client snapshot for "${clientName}" has a conflicting external spreadsheet link and requires manual reconciliation.`,
      );
    }

    throw new Error(
      `Hours were saved, but the internal client snapshot for "${clientName}" could not be refreshed.`,
    );
  }

  return result;
}

function createExternalTodayHoursSyncJob_({
  managerSpreadsheet,
  externalSpreadsheet,
  clientName,
  requestId,
}) {
  return {
    managerSpreadsheet,
    externalSpreadsheet,
    clientName: String(clientName || "").trim(),
    requestId: String(requestId || "").trim(),
  };
}

function runExternalTodayHoursSyncJob_(job) {
  if (
    !job ||
    !job.managerSpreadsheet ||
    !job.externalSpreadsheet ||
    !job.clientName ||
    !job.requestId
  ) {
    throw new Error("Invalid external Today Hours synchronization job.");
  }

  const managerSpreadsheet = job.managerSpreadsheet;
  const externalSpreadsheet = job.externalSpreadsheet;
  const clientName = job.clientName;
  const requestId = job.requestId;

  const externalSpreadsheetId = externalSpreadsheet.getId();

  // Acquire the per-spreadsheet lease.
  const lease = acquireExternalTodayHoursSyncLease_(
    externalSpreadsheetId,
    requestId,
  );

  // Leave the operation PENDING if another sync currently owns the lease.
  // A later retry can safely attempt synchronization again.
  if (!lease.acquired) {
    throw new Error(
      "Another synchronization is already running for this external client. " +
        "Your hours changes were saved, but synchronization is still pending. Please retry shortly.",
    );
  }

  try {
    // Expensive work runs WITHOUT holding the project-wide ScriptLock.
    SpreadsheetApp.flush();

    const aggregationResult = combineExternalSheetData_(externalSpreadsheetId);

    if (!aggregationResult || aggregationResult.success !== true) {
      throw new Error(
        aggregationResult?.message ||
          "Failed to aggregate external project hours.",
      );
    }

    const snapshotResult = requireExternalClientSnapshotSync_(
      clientName,
      externalSpreadsheetId,
      managerSpreadsheet,
    );

    if (!snapshotResult || snapshotResult.synced !== true) {
      throw new Error(
        snapshotResult?.message ||
          "External client snapshot synchronization failed.",
      );
    }

    // Only the short ledger update uses the global lock.
    withHoursSaveLock_(() => {
      const ledgerSheet = getTodayHoursOperationLedger_(externalSpreadsheet);

      const operation = findTodayHoursOperation_(ledgerSheet, requestId);

      if (!operation) {
        throw new Error(
          "The Today Hours operation could not be found in its ledger.",
        );
      }

      updateTodayHoursSyncStatus_(
        ledgerSheet,
        operation.rowNumber,
        "COMPLETED",
      );
    });

    return {
      success: true,
      requestId,
      syncStatus: "COMPLETED",
    };
  } catch (error) {
    // Record failure without hiding the original synchronization error.
    try {
      withHoursSaveLock_(() => {
        const ledgerSheet = getTodayHoursOperationLedger_(externalSpreadsheet);

        const operation = findTodayHoursOperation_(ledgerSheet, requestId);

        if (operation) {
          updateTodayHoursSyncStatus_(
            ledgerSheet,
            operation.rowNumber,
            "FAILED",
          );
        }
      });
    } catch (statusError) {
      console.error(
        "[TodayHoursSync] Failed to update operation status:",
        statusError,
      );
    }

    throw error;
  } finally {
    releaseExternalTodayHoursSyncLease_(lease);
  }
}

function getTodayHoursOperationLedger_(spreadsheet) {
  if (!spreadsheet) {
    throw new Error(
      "Unable to access the today's-hours operation ledger spreadsheet.",
    );
  }

  const config = GCB_TODAY_HOURS_OPERATION_LEDGER;
  const legacyHeaderCount = 5;
  const totalHeaderCount = config.headers.length;

  let sheet = spreadsheet.getSheetByName(config.sheetName);

  if (!sheet) {
    sheet = spreadsheet.insertSheet(config.sheetName);
  }

  if (sheet.getLastRow() === 0) {
    if (sheet.getMaxColumns() < totalHeaderCount) {
      sheet.insertColumnsAfter(
        sheet.getMaxColumns(),
        totalHeaderCount - sheet.getMaxColumns(),
      );
    }

    sheet.getRange(1, 1, 1, totalHeaderCount).setValues([config.headers]);
  } else {
    const existingHeaders = sheet
      .getRange(1, 1, 1, legacyHeaderCount)
      .getValues()[0];

    const legacyHeadersMatch = config.headers
      .slice(0, legacyHeaderCount)
      .every((header, index) => existingHeaders[index] === header);

    if (!legacyHeadersMatch) {
      throw new Error(
        "The today's-hours operation ledger has unexpected headers. " +
          "No changes were applied.",
      );
    }

    // Ensure columns F and G exist before inspecting them.
    if (sheet.getMaxColumns() < totalHeaderCount) {
      sheet.insertColumnsAfter(
        sheet.getMaxColumns(),
        totalHeaderCount - sheet.getMaxColumns(),
      );
    }

    const syncHeaders = sheet
      .getRange(1, legacyHeaderCount + 1, 1, 2)
      .getValues()[0];

    const expectedSyncHeaders = config.headers.slice(legacyHeaderCount);

    const syncHeadersMatch = expectedSyncHeaders.every(
      (header, index) => syncHeaders[index] === header,
    );

    if (!syncHeadersMatch) {
      const syncHeadersBlank = syncHeaders.every(
        (value) => value === "" || value === null,
      );

      if (!syncHeadersBlank) {
        throw new Error(
          "The today's-hours operation ledger has unexpected synchronization headers. " +
            "No changes were applied.",
        );
      }

      // Never overwrite existing data in the new columns.
      const lastRow = sheet.getLastRow();

      if (lastRow >= 2) {
        const existingSyncData = sheet
          .getRange(2, legacyHeaderCount + 1, lastRow - 1, 2)
          .getValues();

        const hasExistingData = existingSyncData.some((row) =>
          row.some((value) => value !== "" && value !== null),
        );

        if (hasExistingData) {
          throw new Error(
            "The today's-hours operation ledger contains data in the new synchronization columns without matching headers. " +
              "No changes were applied.",
          );
        }
      }

      sheet
        .getRange(1, legacyHeaderCount + 1, 1, 2)
        .setValues([expectedSyncHeaders]);
    }
  }

  sheet.setFrozenRows(1);

  if (!sheet.isSheetHidden()) {
    const hasOtherVisibleSheet = spreadsheet
      .getSheets()
      .some(
        (item) =>
          item.getSheetId() !== sheet.getSheetId() && !item.isSheetHidden(),
      );

    if (hasOtherVisibleSheet) {
      sheet.hideSheet();
    } else {
      console.warn(
        "[TodayHoursLedger] Ledger remains visible because it is the only visible sheet.",
      );
    }
  }

  return sheet;
}

function findTodayHoursOperation_(ledgerSheet, requestId) {
  const lastRow = ledgerSheet.getLastRow();

  if (lastRow < 2) {
    return null;
  }

  const values = ledgerSheet.getRange(2, 1, lastRow - 1, 7).getValues();

  for (let index = 0; index < values.length; index++) {
    const row = values[index];

    if (String(row[0] || "") !== requestId) {
      continue;
    }

    let result;

    try {
      result = JSON.parse(String(row[3] || ""));
    } catch (error) {
      throw new Error(
        "The saved result for this request ID is unreadable. No changes were reapplied.",
      );
    }

    return {
      rowNumber: index + 2,
      fingerprint: String(row[1] || ""),
      result,
      syncStatus: String(row[5] || "")
        .trim()
        .toUpperCase(),
      syncUpdatedAt: row[6] || null,
    };
  }

  return null;
}

function updateTodayHoursSyncStatus_(ledgerSheet, rowNumber, status) {
  const allowedStatuses = ["PENDING", "COMPLETED", "FAILED"];

  if (!allowedStatuses.includes(status)) {
    throw new Error("Invalid today-hours synchronization status.");
  }

  if (
    !Number.isInteger(rowNumber) ||
    rowNumber < 2 ||
    rowNumber > ledgerSheet.getLastRow()
  ) {
    throw new Error("Invalid today-hours operation ledger row.");
  }

  ledgerSheet
    .getRange(rowNumber, 6, 1, 2)
    .setValues([[status, new Date().toISOString()]]);
}

function fingerprintTodayHoursOperation_(clientName, records) {
  /*
   * Explicit property order produces a stable canonical payload.
   * Do not include transient UI state or updatedAt timestamps.
   */
  const canonicalPayload = {
    client: String(clientName),
    records: records.map((record) => ({
      row: Number(record.row),
      action: String(record.action || ""),
      sourceSheet: String(record.sourceSheet || ""),
      sourceRow:
        record.sourceRow === undefined ||
        record.sourceRow === null ||
        record.sourceRow === ""
          ? null
          : Number(record.sourceRow),
      originalType: String(record.originalType ?? ""),
      originalTask: String(record.originalTask ?? ""),
      originalHours: Number(record.originalHours),
      originalDate: String(record.originalDate ?? ""),
      type:
        record.type === undefined || record.type === null
          ? null
          : String(record.type),
      task:
        record.task === undefined || record.task === null
          ? null
          : String(record.task),
      hours:
        record.hours === undefined || record.hours === null
          ? null
          : Number(record.hours),
    })),
  };

  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    JSON.stringify(canonicalPayload),
    Utilities.Charset.UTF_8,
  );

  return Utilities.base64Encode(digest);
}

function validateTodayHoursOperationRecords_(records) {
  const seen = new Set();

  records.forEach((record) => {
    if (record.action !== "update" && record.action !== "delete") {
      throw new Error(`Invalid action for row ${record.row}.`);
    }

    if (record.action === "update") {
      const type = String(record.type || "").trim();
      const task = String(record.task || "").trim();
      const rawHours = record.hours;
      const hours = Number(rawHours);

      if (!type) {
        throw new Error(`Type is required for row ${record.row}.`);
      }

      if (!task) {
        throw new Error(`Task is required for row ${record.row}.`);
      }

      if (task.toLowerCase() === "loading...") {
        throw new Error(`Invalid task for row ${record.row}.`);
      }

      if (
        rawHours === null ||
        rawHours === undefined ||
        rawHours === "" ||
        !Number.isFinite(hours) ||
        hours < 0
      ) {
        throw new Error(`Invalid hours for row ${record.row}.`);
      }
    }

    /*
     * Validate snapshots before fingerprinting can conceal
     * malformed input behind JSON's treatment of NaN.
     */
    const rawOriginalHours = record.originalHours;
    const originalHours = Number(rawOriginalHours);
    const originalDate = String(record.originalDate ?? "").trim();

    if (
      rawOriginalHours === null ||
      rawOriginalHours === undefined ||
      rawOriginalHours === "" ||
      !Number.isFinite(originalHours) ||
      originalHours < 0 ||
      !originalDate
    ) {
      throw new Error(
        `Original record snapshot is invalid for row ${record.row}.`,
      );
    }

    const sourceSheet = String(record.sourceSheet || "").trim();
    const sourceRow = Number(record.sourceRow);

    const locationKey = sourceSheet
      ? `${sourceSheet}::${sourceRow}`
      : `internal::${Number(record.row)}`;

    if (seen.has(locationKey)) {
      throw new Error(`Duplicate record submitted: ${locationKey}.`);
    }

    seen.add(locationKey);
  });
}

function planTodayHoursSheetMutation_(
  sheet,
  entries,
  today,
  startRow,
  timeZone,
) {
  const lastRow = sheet.getLastRow();

  if (lastRow < startRow) {
    throw new Error(
      "HOURS_CONFLICT: The requested records no longer exist. Reload today's hours and try again.",
    );
  }

  const rowCount = lastRow - startRow + 1;
  const data = sheet.getRange(startRow, 5, rowCount, 4).getValues();

  const workingData = data.map((row) => row.slice());

  /*
   * Validate every snapshot against the original data before
   * planning any mutations.
   */
  entries.forEach(({ record, rowNumber }) => {
    if (
      !Number.isInteger(rowNumber) ||
      rowNumber < startRow ||
      rowNumber > lastRow
    ) {
      throw new Error(
        `HOURS_CONFLICT: Row ${rowNumber} is no longer valid. Reload today's hours and try again.`,
      );
    }

    const index = rowNumber - startRow;
    const actualRow = data[index];

    if (!actualRow) {
      throw new Error(
        `HOURS_CONFLICT: Row ${rowNumber} could not be found. Reload today's hours and try again.`,
      );
    }

    const actual = {
      type: actualRow[0] || "",
      task: actualRow[1] || "",
      hours: actualRow[2],
      date: actualRow[3],
      dateFormatted: formatDateSafe(actualRow[3], "M/d/yyyy"),
    };

    if (actual.dateFormatted !== today) {
      throw new Error(
        `HOURS_CONFLICT: Row ${rowNumber} is no longer a record from today. Reload today's hours and try again.`,
      );
    }

    assertTodayHoursRecordUnchanged_(record, actual, `Row ${rowNumber}`);
  });

  const deleteRows = new Set(
    entries
      .filter(({ record }) => record.action === "delete")
      .map(({ rowNumber }) => rowNumber),
  );

  /*
   * Apply updates to the in-memory copy. Nothing is written yet.
   */
  entries.forEach(({ record, rowNumber }) => {
    if (record.action !== "update") {
      return;
    }

    const index = rowNumber - startRow;

    workingData[index] = [
      String(record.type).trim(),
      String(record.task).trim(),
      Number(record.hours),
      workingData[index][3],
    ];
  });

  const requests = [];

  if (deleteRows.size > 0) {
    /*
     * Preserve the existing compaction behavior:
     * only today's occupied row positions are compacted.
     */
    const todayIndexes = [];

    data.forEach((row, index) => {
      if (formatDateSafe(row[3], "M/d/yyyy") === today) {
        todayIndexes.push(index);
      }
    });

    const todayRowNumbers = new Set(
      todayIndexes.map((index) => startRow + index),
    );

    deleteRows.forEach((rowNumber) => {
      if (!todayRowNumbers.has(rowNumber)) {
        throw new Error(
          `HOURS_CONFLICT: Row ${rowNumber} is no longer valid for deletion. Reload today's hours and try again.`,
        );
      }
    });

    const remainingRows = todayIndexes
      .filter((index) => !deleteRows.has(startRow + index))
      .map((index) => workingData[index].slice());

    /*
     * Write the remaining records to the original today's-row
     * positions, then clear the unused positions.
     */
    todayIndexes.forEach((targetIndex, index) => {
      const values = remainingRows[index] || ["", "", "", ""];

      requests.push(
        makeTodayHoursUpdateCellsRequest_(
          sheet.getSheetId(),
          startRow + targetIndex,
          5,
          values,
          timeZone,
        ),
      );
    });

    return requests;
  }

  /*
   * No deletion on this tab: update only the requested E:G cells.
   * The date in column H remains untouched.
   */
  entries.forEach(({ record, rowNumber }) => {
    if (record.action !== "update") {
      return;
    }

    const index = rowNumber - startRow;

    requests.push(
      makeTodayHoursUpdateCellsRequest_(
        sheet.getSheetId(),
        rowNumber,
        5,
        [
          String(record.type).trim(),
          String(record.task).trim(),
          Number(record.hours),
        ],
        timeZone,
      ),
    );
  });

  return requests;
}

function makeTodayHoursUpdateCellsRequest_(
  sheetId,
  rowNumber,
  columnNumber,
  values,
  timeZone,
) {
  return {
    updateCells: {
      range: {
        sheetId: sheetId,
        startRowIndex: rowNumber - 1,
        startColumnIndex: columnNumber - 1,
        endRowIndex: rowNumber,
        endColumnIndex: columnNumber - 1 + values.length,
      },
      rows: [
        {
          values: values.map((value) =>
            makeTodayHoursCellData_(value, timeZone),
          ),
        },
      ],
      fields: "userEnteredValue",
    },
  };
}

function makeTodayHoursCellData_(value, timeZone) {
  if (value === "" || value === null || value === undefined) {
    /*
     * With fields=userEnteredValue, an empty cell object clears
     * the existing value while preserving formatting.
     */
    return {};
  }

  if (value instanceof Date) {
    const dateText = Utilities.formatDate(value, timeZone, "yyyy-MM-dd");

    const [year, month, day] = dateText.split("-").map(Number);

    const serial = Date.UTC(year, month - 1, day) / 86400000 + 25569;

    return {
      userEnteredValue: {
        numberValue: serial,
      },
    };
  }

  if (typeof value === "number") {
    return {
      userEnteredValue: {
        numberValue: value,
      },
    };
  }

  if (typeof value === "boolean") {
    return {
      userEnteredValue: {
        boolValue: value,
      },
    };
  }

  return {
    userEnteredValue: {
      stringValue: String(value),
    },
  };
}

function assertTodayHoursRecordUnchanged_(record, actual, label) {
  const originalType = String(record.originalType ?? "");
  const originalTask = String(record.originalTask ?? "");
  const rawOriginalHours = record.originalHours;
  const originalHours = Number(rawOriginalHours);
  const originalDate = String(record.originalDate ?? "").trim();

  if (
    rawOriginalHours === null ||
    rawOriginalHours === undefined ||
    rawOriginalHours === "" ||
    !Number.isFinite(originalHours) ||
    originalHours < 0 ||
    !originalDate
  ) {
    throw new Error(`Invalid original record snapshot for ${label}.`);
  }

  const actualType = String(actual.type ?? "");
  const actualTask = String(actual.task ?? "");
  const actualHours = Number(actual.hours);
  const actualDate = String(actual.dateFormatted ?? "").trim();

  const unchanged =
    actualType === originalType &&
    actualTask === originalTask &&
    Number.isFinite(actualHours) &&
    actualHours === originalHours &&
    actualDate === originalDate;

  if (!unchanged) {
    throw new Error(
      `HOURS_CONFLICT: ${label} has changed since it was loaded. Reload today's hours and try again.`,
    );
  }
}

function deleteTodayRowsAndCompact(sheet, deleteRows, today, startRow) {
  const lastRow = sheet.getLastRow();

  if (lastRow < startRow) {
    return;
  }

  /*
   * Read E:H.
   */
  const rowCount = lastRow - startRow + 1;

  const data = sheet.getRange(startRow, 5, rowCount, 4).getValues();

  /*
   * Convert into objects containing
   * the original sheet row.
   */
  const rows = data.map((row, index) => ({
    rowNumber: startRow + index,
    values: row,
    dateFormatted: formatDateSafe(row[3], "M/d/yyyy"),
  }));

  const deleteSet = new Set(deleteRows);

  /*
   * Only today's records can be deleted.
   */
  const todayRows = rows.filter(
    (row) => row.dateFormatted === today && deleteSet.has(row.rowNumber),
  );

  /*
   * Safety check.
   */
  if (todayRows.length !== deleteRows.length) {
    throw new Error("One or more records are no longer valid for deletion.");
  }

  /*
   * Find all today's records.
   */
  const todayRecords = rows.filter((row) => row.dateFormatted === today);

  /*
   * Keep records that aren't being deleted.
   */
  const remainingRecords = todayRecords.filter(
    (row) => !deleteSet.has(row.rowNumber),
  );

  /*
   * Nothing left.
   */
  if (!remainingRecords.length) {
    todayRecords.forEach((row) => {
      sheet.getRange(row.rowNumber, 5, 1, 4).clearContent();
    });

    return;
  }

  /*
   * Write remaining records into the
   * original positions from the top.
   *
   * Example:
   *
   * Row 10 DELETE
   *
   * Row 11 -> Row 10
   * Row 12 -> Row 11
   *
   * etc.
   */
  const targetRows = todayRecords.map((row) => row.rowNumber);

  remainingRecords.forEach((record, index) => {
    const targetRow = targetRows[index];

    sheet.getRange(targetRow, 5, 1, 4).setValues([record.values]);
  });

  /*
   * Clear the rows that are now unused.
   *
   * Example:
   *
   * 3 records
   * delete 1
   *
   * 2 remain
   * last row gets cleared.
   */
  const rowsToClear = targetRows.slice(remainingRecords.length);

  rowsToClear.forEach((rowNumber) => {
    sheet.getRange(rowNumber, 5, 1, 4).clearContent();
  });
}

function getHoursSummary(sessionId, signature) {
  const session = requireCapability(sessionId, signature, "hours.view");
  const workspace = getManagerWorkspaceForSession_(session);
  const managerSS = workspace.spreadsheet;

  const sheet = managerSS.getSheetByName("Other Analytics");

  if (!sheet) {
    return {};
  }

  const values = sheet.getRange("A2:I2").getValues()[0];

  return {
    totalHours: values[1] ?? 0,
    totalPaid: values[2] ?? 0,
    owedHours: values[3] ?? 0,
    netHours: values[4] ?? 0,

    lifetimePercent: values[5] ?? 0,
    collectionRate: values[6] ?? 0,
    debtExposureRate: values[7] ?? 0,
    netHoursYield: values[8] ?? 0,
  };
}

function getClientHoursForOverview(sessionId, signature, clientName) {
  const session = requireCapability(sessionId, signature, "hours.view");

  if (!isNonEmptyString(clientName)) {
    return { error: "INVALID_CLIENT" };
  }

  const workspace = getManagerWorkspaceForSession_(session);
  const normalizedClient = normalizeText(clientName.trim());

  const sheet = workspace.spreadsheet
    .getSheets()
    .find((item) => normalizeText(item.getName()) === normalizedClient);

  if (!sheet) {
    return { error: "NOT_FOUND" };
  }

  return {
    totalHrs: sheet.getRange("B8").getValue(),
    weekHrs: sheet.getRange("N18").getValue(),
    monthHrs: sheet.getRange("N19").getValue(),
    yearHrs: sheet.getRange("N20").getValue(),
  };
}

function getYearHoursSummary(sessionId, signature, year) {
  const session = requireCapability(sessionId, signature, "hours.view");
  const workspace = getManagerWorkspaceForSession_(session);
  const managerSS = workspace.spreadsheet;

  const sheet = managerSS.getSheetByName("Other Analytics");

  if (!sheet) {
    return null;
  }

  /*
   * A:M
   *
   * A = Net Yr
   * B = Hours
   * C = Net Paid
   * D = Net Owed
   * E = Net Hrs
   * F = % of Lifetime Vol
   * G = Collection Rate
   * H = Debt Exposure Rate
   * I = Net Hours Yield
   * J = Hours vs Last Year
   * K = Collection Rate vs Last Year
   * L = Debt Exposure Rate vs Last Year
   * M = Net Hours Yield vs Last Year
   */
  const lastRow = sheet.getLastRow();

  if (lastRow < 5) {
    return null;
  }

  const data = sheet.getRange(5, 1, lastRow - 4, 13).getValues();

  const row = data.find((item) => Number(item[0]) === Number(year));

  if (!row) {
    return null;
  }

  return {
    year: row[0],

    // Current year metrics
    hours: row[1],
    paid: row[2],
    owed: row[3],
    netHours: row[4],

    lifetime: row[5],
    collection: row[6],
    debt: row[7],
    yield: row[8],

    // Year-over-year metrics
    hoursYoY: row[9],
    collectionYoY: row[10],
    debtYoY: row[11],
    yieldYoY: row[12],
  };
}

function addCurrMthTotalHrly(sessionId, signature, value) {
  const session = requireCapability(sessionId, signature, "hours.edit");
  const workspace = getManagerWorkspaceForSession_(session);

  const numVal = Validation.number(value, "Current month total", {
    min: Number.EPSILON,
  });

  const sheet = workspace.spreadsheet.getSheetByName("Hourly History");

  if (!sheet) {
    throw new Error('Sheet "Hourly History" not found.');
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < 4) {
    throw new Error("Not enough data in Hourly History.");
  }

  const colE = sheet.getRange("E4:E" + lastRow).getValues();
  const colF = sheet.getRange("F4:F" + lastRow).getValues();

  const targetRow = colE.findIndex((e, i) => e[0] && !colF[i][0]);

  if (targetRow === -1) {
    throw new Error("No empty F cell found to update.");
  }

  const rowNum = targetRow + 4;

  sheet.getRange(`F${rowNum}`).setValue(numVal);

  const monthYear = sheet.getRange(`E${rowNum}`).getValue();

  return {
    message: `Added value to ${monthYear}`,
    row: rowNum,
    monthYear,
  };
}

function getDailyOverviewSummary(sessionId, signature) {
  const session = requireCapability(sessionId, signature, "hours.view");
  const workspace = getManagerWorkspaceForSession_(session);
  const managerSS = workspace.spreadsheet;

  const metricsSheet = managerSS.getSheetByName("Daily Activities Metrics");

  if (!metricsSheet) {
    return null;
  }

  const values = metricsSheet.getRange("R2:R29").getValues();

  const currentMonth = new Date().getMonth() + 1;

  const monthlyValues = metricsSheet
    .getRange("O2:Q")
    .getValues()
    .filter((row) => row[0] !== "");

  const currentMonthRow = monthlyValues.find(
    (row) => Number(row[0]) === currentMonth,
  );

  const currentMonthAverage = currentMonthRow?.[2] ?? null;

  return {
    overall: values[0][0],
    overallTotalHours: values[3][0],

    currentMonth: values[6][0],
    currentMonthAverage,

    activeClientsToday: values[12][0],
    activeClientsYesterday: values[15][0],

    todayHours: values[18][0],
    yesterdayHours: values[21][0],

    hoursVsYesterday: values[24][0],
    monthVsPreviousMonth: values[27][0],
  };
}

function getTodayChargedHours(sessionId, signature) {
  const session = requireCapability(sessionId, signature, "hours.view");
  const workspace = getManagerWorkspaceForSession_(session);
  const managerSS = workspace.spreadsheet;

  const sheet = managerSS.getSheetByName("Daily Activities Metrics");

  if (!sheet) return null;

  const values = sheet.getRange("R35:R41").getValues();

  return {
    todayHours: Number(values[0][0]) || 0,
    yesterdayHours: Number(values[3][0]) || 0,
    change:
      values[6][0] === "" || values[6][0] === null
        ? null
        : Number(values[6][0]),
  };
}

function getMonthlyHoursSummary(sessionId, signature) {
  const session = requireCapability(sessionId, signature, "hours.view");
  const workspace = getManagerWorkspaceForSession_(session);
  const managerSS = workspace.spreadsheet;

  const monthlySheet = managerSS.getSheetByName("Monthly Hours Log");
  const currentSheet = managerSS.getSheetByName("Current Month Log");

  if (!monthlySheet) {
    return {};
  }

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth(); // 0-based

  /*
   * ---------------------------------------------------------
   * Monthly Hours Log
   * Row 1 = month labels
   * Row 2 = total hours
   * Starting at column M
   * ---------------------------------------------------------
   */

  const monthlyLastColumn = monthlySheet.getLastColumn();

  if (monthlyLastColumn < 13) {
    return {};
  }

  const monthHeaders = monthlySheet
    .getRange(1, 13, 1, monthlyLastColumn - 12)
    .getValues()[0];

  const monthTotals = monthlySheet
    .getRange(2, 13, 1, monthlyLastColumn - 12)
    .getValues()[0];

  const monthlyData = [];

  monthHeaders.forEach((header, index) => {
    if (!header) {
      return;
    }

    const date = header instanceof Date ? header : new Date(header);

    if (isNaN(date.getTime())) {
      return;
    }

    monthlyData.push({
      date,
      year: date.getFullYear(),
      month: date.getMonth(),
      label: Utilities.formatDate(
        date,
        Session.getScriptTimeZone(),
        "MMMM yyyy",
      ),
      hours: Number(monthTotals[index]) || 0,
    });
  });

  /*
   * Current month.
   */
  const currentMonthData = monthlyData.find(
    (item) => item.year === currentYear && item.month === currentMonth,
  );

  /*
   * Previous month.
   */
  const previousMonthDate = new Date(currentYear, currentMonth - 1, 1);

  const previousMonthData = monthlyData.find(
    (item) =>
      item.year === previousMonthDate.getFullYear() &&
      item.month === previousMonthDate.getMonth(),
  );

  /*
   * Same month last year.
   */
  const lastYearData = monthlyData.find(
    (item) => item.year === currentYear - 1 && item.month === currentMonth,
  );

  const currentHours = currentMonthData?.hours || 0;
  const previousHours = previousMonthData?.hours || 0;
  const lastYearHours = lastYearData?.hours || 0;

  /*
   * Percentage change helper.
   *
   * Returns null when there is no comparison value,
   * preventing divide-by-zero errors.
   */
  const percentageChange = (current, previous) => {
    if (!previous) {
      return null;
    }

    return ((current - previous) / Math.abs(previous)) * 100;
  };

  /*
   * ---------------------------------------------------------
   * Current Month Log
   *
   * AR:AV = Week 1 -> Week 5
   * Row 2 contains the totals.
   * ---------------------------------------------------------
   */

  let chargedHours = 0;
  let activeWeeks = 0;

  if (currentSheet) {
    const weeklyTotals = currentSheet
      .getRange("AR2:AV2")
      .getValues()[0]
      .map((value) => Number(value) || 0);

    chargedHours = weeklyTotals.reduce((total, value) => total + value, 0);

    activeWeeks = weeklyTotals.filter((value) => value > 0).length;
  }

  const chargedRate =
    currentHours > 0 ? (chargedHours / currentHours) * 100 : null;

  const averageWeekly = activeWeeks > 0 ? chargedHours / activeWeeks : 0;

  return {
    currentMonth: currentMonthData
      ? {
          label: currentMonthData.label,
          hours: currentHours,
        }
      : {
          label: Utilities.formatDate(
            now,
            Session.getScriptTimeZone(),
            "MMMM yyyy",
          ),
          hours: 0,
        },

    previousMonth: previousMonthData
      ? {
          label: previousMonthData.label,
          hours: previousHours,
        }
      : {
          label: "",
          hours: 0,
        },

    lastYear: lastYearData
      ? {
          label: lastYearData.label,
          hours: lastYearHours,
        }
      : {
          label: "",
          hours: 0,
        },

    previousMonthChange: percentageChange(currentHours, previousHours),

    lastYearChange: percentageChange(currentHours, lastYearHours),

    chargedHours,
    chargedRate,
    averageWeekly,
    activeWeeks,
  };
}

function getGrowthComparisonSummary(
  sessionId,
  signature,
  currentYear,
  comparisonYear,
) {
  const session = requireCapability(sessionId, signature, "hours.view");
  const workspace = getManagerWorkspaceForSession_(session);
  const managerSS = workspace.spreadsheet;

  const sheet = managerSS.getSheetByName("Other Analytics");

  if (!sheet) {
    return null;
  }

  currentYear = Number(currentYear);
  comparisonYear = Number(comparisonYear);

  if (!currentYear || !comparisonYear) {
    return null;
  }

  /*
   * Row 4 = headers
   * Row 5+ = yearly data
   */
  const lastRow = sheet.getLastRow();

  if (lastRow < 5) {
    return null;
  }

  const data = sheet.getRange(5, 1, lastRow - 4, 14).getValues();

  const current = data.find((row) => Number(row[0]) === currentYear);

  const previous = data.find((row) => Number(row[0]) === comparisonYear);

  if (!current || !previous) {
    return null;
  }

  return {
    currentYear,
    comparisonYear,

    current: {
      hours: Number(current[1]) || 0,
      paid: Number(current[2]) || 0,
      owed: Number(current[3]) || 0,
      netHours: Number(current[4]) || 0,
      lifetime: Number(current[5]) || 0,
      collection: Number(current[6]) || 0,
      debt: Number(current[7]) || 0,
      yield: Number(current[8]) || 0,
      monthlyAverage: Number(current[13]) || 0,
    },

    previous: {
      hours: Number(previous[1]) || 0,
      paid: Number(previous[2]) || 0,
      owed: Number(previous[3]) || 0,
      netHours: Number(previous[4]) || 0,
      lifetime: Number(previous[5]) || 0,
      collection: Number(previous[6]) || 0,
      debt: Number(previous[7]) || 0,
      yield: Number(previous[8]) || 0,
      monthlyAverage: Number(previous[13]) || 0,
    },
  };
}

// admin

function getAdminHoursSummary(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();

  const overall = {
    totalHours: 0,
    totalPaid: 0,
    owedHours: 0,
    netHours: 0,
    lifetimePercent: null,
    collectionRate: 0,
    debtExposureRate: 0,
    netHoursYield: 0,
  };

  const parseMetric = (value) => {
    const normalized = String(value ?? "")
      .replace(/,/g, "")
      .replace(/[^\d.-]/g, "");

    const number = Number(normalized);

    return Number.isFinite(number) ? number : 0;
  };

  let successfulManagerCount = 0;
  const errors = [];

  managers.forEach((manager) => {
    try {
      const managerSS = openSpreadsheetById(manager.spreadsheetId);
      const sheet = managerSS.getSheetByName("Other Analytics");

      if (!sheet) {
        throw new Error('Missing "Other Analytics" sheet.');
      }

      const values = sheet.getRange("A2:I2").getValues()[0];

      overall.totalHours += parseMetric(values[1]);
      overall.totalPaid += parseMetric(values[2]);
      overall.owedHours += parseMetric(values[3]);
      overall.netHours += parseMetric(values[4]);

      successfulManagerCount++;
    } catch (error) {
      console.error(
        `[Admin Dashboard] Failed to read ${manager.managerId}:`,
        error,
      );

      errors.push(manager.managerId);
    }
  });

  if (overall.totalHours > 0) {
    overall.collectionRate = (overall.totalPaid / overall.totalHours) * 100;

    overall.debtExposureRate = (overall.owedHours / overall.totalHours) * 100;

    overall.netHoursYield = (overall.netHours / overall.totalHours) * 100;

    overall.lifetimePercent = 100;
  }

  console.log(
    `[Admin Dashboard] Hours summary: ${successfulManagerCount}/${managers.length} managers loaded. Failed: ${errors.length}.`,
  );

  if (errors.length) {
    console.error("[Admin Dashboard] Failed manager IDs:", errors);
  }

  return overall;
}

function getAdminTodayChargedHours(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();

  let todayHours = 0;
  let yesterdayHours = 0;
  const errors = [];

  managers.forEach((manager) => {
    try {
      const ss = SpreadsheetApp.openById(manager.spreadsheetId);
      const sheet = ss.getSheetByName("Daily Activities Metrics");

      if (!sheet) {
        errors.push({
          managerId: manager.managerId,
          error: 'Missing "Daily Activities Metrics" sheet',
        });
        return;
      }

      const values = sheet.getRange("R35:R41").getValues();

      todayHours += Number(values[0][0]) || 0;
      yesterdayHours += Number(values[3][0]) || 0;
    } catch (error) {
      errors.push({
        managerId: manager.managerId,
        error: error.message || String(error),
      });
    }
  });

  return {
    todayHours,
    yesterdayHours,
    change: yesterdayHours !== 0 ? todayHours / yesterdayHours - 1 : null,
    managerCount: managers.length,
    successfulManagerCount: managers.length - errors.length,
    errors,
  };
}

function getAdminDailyOverviewSummary(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();

  const currentMonth = new Date().getMonth() + 1;
  const previousMonth = currentMonth === 1 ? 12 : currentMonth - 1;

  const totals = {
    overall: 0,
    overallTotalHours: 0,
    currentMonth: 0,
    currentMonthAverage: 0,
    activeClientsToday: 0,
    activeClientsYesterday: 0,
    todayHours: 0,
    yesterdayHours: 0,
  };

  let hasCurrentMonthAverage = false;
  let previousMonthHours = 0;
  let hasPreviousMonth = false;

  const errors = [];

  managers.forEach((manager) => {
    try {
      const ss = SpreadsheetApp.openById(manager.spreadsheetId);
      const sheet = ss.getSheetByName("Daily Activities Metrics");

      if (!sheet) {
        errors.push({
          managerId: manager.managerId,
          managerName: manager.managerName,
          error: 'Missing "Daily Activities Metrics" sheet',
        });
        return;
      }

      const values = sheet.getRange("R2:R29").getValues();

      totals.overall += Number(values[0][0]) || 0;
      totals.overallTotalHours += Number(values[3][0]) || 0;
      totals.currentMonth += Number(values[6][0]) || 0;

      totals.activeClientsToday += Number(values[12][0]) || 0;
      totals.activeClientsYesterday += Number(values[15][0]) || 0;

      totals.todayHours += Number(values[18][0]) || 0;
      totals.yesterdayHours += Number(values[21][0]) || 0;

      const lastRow = sheet.getLastRow();

      if (lastRow < 2) return;

      const monthlyValues = sheet
        .getRange(2, 15, lastRow - 1, 3)
        .getValues()
        .filter((row) => row[0] !== "");

      const currentMonthRow = monthlyValues.find(
        (row) => Number(row[0]) === currentMonth,
      );

      if (currentMonthRow) {
        totals.currentMonthAverage += Number(currentMonthRow[2]) || 0;
        hasCurrentMonthAverage = true;
      }

      const previousMonthRow = monthlyValues.find(
        (row) => Number(row[0]) === previousMonth,
      );

      if (previousMonthRow) {
        previousMonthHours += Number(previousMonthRow[1]) || 0;
        hasPreviousMonth = true;
      }
    } catch (error) {
      errors.push({
        managerId: manager.managerId,
        managerName: manager.managerName,
        error: error.message || String(error),
      });
    }
  });

  const calculateChange = (current, previous) => {
    return previous !== 0 ? current / previous - 1 : null;
  };

  return {
    ...totals,

    currentMonthAverage: hasCurrentMonthAverage
      ? totals.currentMonthAverage
      : null,

    hoursVsYesterday: calculateChange(totals.todayHours, totals.yesterdayHours),

    monthVsPreviousMonth:
      hasPreviousMonth && previousMonthHours !== 0
        ? calculateChange(totals.currentMonth, previousMonthHours)
        : null,

    managerCount: managers.length,
    successfulManagerCount: managers.length - errors.length,
    errors,
    generatedAt: new Date().toISOString(),
  };
}

function getAdminMonthlyHoursSummary(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();

  const previousMonthDate = new Date(currentYear, currentMonth - 1, 1);

  const totals = {
    currentHours: 0,
    previousHours: 0,
    lastYearHours: 0,
    chargedHours: 0,
    weeklyTotals: [0, 0, 0, 0, 0],
  };

  let currentLabel = Utilities.formatDate(
    now,
    Session.getScriptTimeZone(),
    "MMMM yyyy",
  );

  let previousLabel = "";
  let lastYearLabel = "";

  const errors = [];

  managers.forEach((manager) => {
    try {
      const ss = SpreadsheetApp.openById(manager.spreadsheetId);

      const monthlySheet = ss.getSheetByName("Monthly Hours Log");
      const currentSheet = ss.getSheetByName("Current Month Log");

      if (!monthlySheet) {
        errors.push({
          managerId: manager.managerId,
          managerName: manager.managerName,
          error: 'Missing "Monthly Hours Log" sheet',
        });
        return;
      }

      const lastColumn = monthlySheet.getLastColumn();

      if (lastColumn >= 13) {
        const width = lastColumn - 12;

        const headers = monthlySheet.getRange(1, 13, 1, width).getValues()[0];

        const hours = monthlySheet.getRange(2, 13, 1, width).getValues()[0];

        headers.forEach((header, index) => {
          if (!header) return;

          const date = header instanceof Date ? header : new Date(header);

          if (isNaN(date.getTime())) return;

          const year = date.getFullYear();
          const month = date.getMonth();
          const value = Number(hours[index]) || 0;

          if (year === currentYear && month === currentMonth) {
            totals.currentHours += value;

            currentLabel = Utilities.formatDate(
              date,
              Session.getScriptTimeZone(),
              "MMMM yyyy",
            );
          }

          if (
            year === previousMonthDate.getFullYear() &&
            month === previousMonthDate.getMonth()
          ) {
            totals.previousHours += value;

            previousLabel = Utilities.formatDate(
              date,
              Session.getScriptTimeZone(),
              "MMMM yyyy",
            );
          }

          if (year === currentYear - 1 && month === currentMonth) {
            totals.lastYearHours += value;

            lastYearLabel = Utilities.formatDate(
              date,
              Session.getScriptTimeZone(),
              "MMMM yyyy",
            );
          }
        });
      }

      if (currentSheet) {
        const weeklyTotals = currentSheet
          .getRange("AR2:AV2")
          .getValues()[0]
          .map((value) => Number(value) || 0);

        weeklyTotals.forEach((value, index) => {
          totals.weeklyTotals[index] += value;
        });

        totals.chargedHours += weeklyTotals.reduce(
          (sum, value) => sum + value,
          0,
        );
      }
    } catch (error) {
      errors.push({
        managerId: manager.managerId,
        managerName: manager.managerName,
        error: error.message || String(error),
      });
    }
  });

  const percentageChange = (current, previous) => {
    if (!previous) return null;

    return ((current - previous) / Math.abs(previous)) * 100;
  };

  const activeWeeks = totals.weeklyTotals.filter((value) => value > 0).length;

  const chargedRate =
    totals.currentHours > 0
      ? (totals.chargedHours / totals.currentHours) * 100
      : null;

  const averageWeekly = activeWeeks > 0 ? totals.chargedHours / activeWeeks : 0;

  return {
    currentMonth: {
      label: currentLabel,
      hours: totals.currentHours,
    },

    previousMonth: {
      label: previousLabel,
      hours: totals.previousHours,
    },

    lastYear: {
      label: lastYearLabel,
      hours: totals.lastYearHours,
    },

    previousMonthChange: percentageChange(
      totals.currentHours,
      totals.previousHours,
    ),

    lastYearChange: percentageChange(totals.currentHours, totals.lastYearHours),

    chargedHours: totals.chargedHours,
    chargedRate,
    averageWeekly,
    activeWeeks,

    managerCount: managers.length,
    successfulManagerCount: managers.length - errors.length,
    errors,
    generatedAt: new Date().toISOString(),
  };
}

function getAdminYearHoursSummary(sessionId, signature, year) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();
  const targetYear = Number(year);
  const previousYear = targetYear - 1;

  const current = {
    hours: 0,
    paid: 0,
    owed: 0,
    netHours: 0,
  };

  const previous = {
    hours: 0,
    paid: 0,
    owed: 0,
    netHours: 0,
  };

  let lifetimeHours = 0;
  let successfulManagerCount = 0;
  let managersWithCurrentYear = 0;
  const errors = [];

  managers.forEach((manager) => {
    try {
      const ss = SpreadsheetApp.openById(manager.spreadsheetId);
      const sheet = ss.getSheetByName("Other Analytics");

      if (!sheet) {
        errors.push({
          managerId: manager.managerId,
          error: "Other Analytics sheet not found.",
        });
        return;
      }

      const lastRow = sheet.getLastRow();

      if (lastRow < 5) {
        return;
      }

      const data = sheet.getRange(5, 1, lastRow - 4, 13).getValues();

      successfulManagerCount++;

      // Include all available yearly hours in the lifetime denominator.
      data.forEach((row) => {
        lifetimeHours += Number(row[1]) || 0;
      });

      const currentRow = data.find((row) => Number(row[0]) === targetYear);

      const previousRow = data.find((row) => Number(row[0]) === previousYear);

      if (currentRow) {
        managersWithCurrentYear++;

        current.hours += Number(currentRow[1]) || 0;
        current.paid += Number(currentRow[2]) || 0;
        current.owed += Number(currentRow[3]) || 0;
        current.netHours += Number(currentRow[4]) || 0;
      }

      if (previousRow) {
        previous.hours += Number(previousRow[1]) || 0;
        previous.paid += Number(previousRow[2]) || 0;
        previous.owed += Number(previousRow[3]) || 0;
        previous.netHours += Number(previousRow[4]) || 0;
      }
    } catch (error) {
      errors.push({
        managerId: manager.managerId,
        error: error.message,
      });
    }
  });

  if (successfulManagerCount === 0 || managersWithCurrentYear === 0) {
    return null;
  }

  const getCollectionRate = (metrics) => {
    const total = metrics.paid + metrics.owed;
    return total > 0 ? metrics.paid / total : 0;
  };

  const getDebtRate = (metrics) => {
    return metrics.hours > 0 ? metrics.owed / metrics.hours : 0;
  };

  const getYieldRate = (metrics) => {
    return metrics.hours > 0 ? metrics.netHours / metrics.hours : 0;
  };

  const getChange = (currentValue, previousValue) => {
    if (!previousValue) return null;

    return (currentValue - previousValue) / Math.abs(previousValue);
  };

  const currentCollection = getCollectionRate(current);
  const previousCollection = getCollectionRate(previous);

  const currentDebt = getDebtRate(current);
  const previousDebt = getDebtRate(previous);

  const currentYield = getYieldRate(current);
  const previousYield = getYieldRate(previous);

  return {
    year: targetYear,

    // Combined current-year metrics
    hours: current.hours,
    paid: current.paid,
    owed: current.owed,
    netHours: current.netHours,

    lifetime: lifetimeHours > 0 ? current.hours / lifetimeHours : 0,

    collection: currentCollection,
    debt: currentDebt,
    yield: currentYield,

    // Combined year-over-year changes
    hoursYoY: getChange(current.hours, previous.hours),
    collectionYoY: getChange(currentCollection, previousCollection),
    debtYoY: getChange(currentDebt, previousDebt),
    yieldYoY: getChange(currentYield, previousYield),

    managerCount: managers.length,
    successfulManagerCount,
    errors,
    generatedAt: new Date().toISOString(),
  };
}

function getAdminGrowthComparisonSummary(
  sessionId,
  signature,
  currentYear,
  comparisonYear,
) {
  requireAdminSession_(sessionId, signature);

  currentYear = Number(currentYear);
  comparisonYear = Number(comparisonYear);

  if (!currentYear || !comparisonYear) {
    return null;
  }

  const managers = getAdminDashboardManagers_();

  const current = {
    hours: 0,
    paid: 0,
    owed: 0,
    netHours: 0,
    monthlyAverage: 0,
  };

  const previous = {
    hours: 0,
    paid: 0,
    owed: 0,
    netHours: 0,
    monthlyAverage: 0,
  };

  let currentLifetimeHours = 0;
  let previousLifetimeHours = 0;
  let currentFound = false;
  let previousFound = false;
  let successfulManagerCount = 0;

  const errors = [];

  managers.forEach((manager) => {
    try {
      const ss = SpreadsheetApp.openById(manager.spreadsheetId);
      const sheet = ss.getSheetByName("Other Analytics");

      if (!sheet || sheet.getLastRow() < 5) {
        errors.push({
          managerId: manager.managerId,
          error: "Yearly analytics data not found.",
        });
        return;
      }

      const data = sheet.getRange(5, 1, sheet.getLastRow() - 4, 14).getValues();

      successfulManagerCount++;

      // Lifetime hours across all available years.
      const lifetimeHours = data.reduce(
        (total, row) => total + (Number(row[1]) || 0),
        0,
      );

      const currentRow = data.find((row) => Number(row[0]) === currentYear);

      const previousRow = data.find((row) => Number(row[0]) === comparisonYear);

      if (currentRow) {
        currentFound = true;

        current.hours += Number(currentRow[1]) || 0;
        current.paid += Number(currentRow[2]) || 0;
        current.owed += Number(currentRow[3]) || 0;
        current.netHours += Number(currentRow[4]) || 0;
        current.monthlyAverage += Number(currentRow[13]) || 0;

        currentLifetimeHours += lifetimeHours;
      }

      if (previousRow) {
        previousFound = true;

        previous.hours += Number(previousRow[1]) || 0;
        previous.paid += Number(previousRow[2]) || 0;
        previous.owed += Number(previousRow[3]) || 0;
        previous.netHours += Number(previousRow[4]) || 0;
        previous.monthlyAverage += Number(previousRow[13]) || 0;

        previousLifetimeHours += lifetimeHours;
      }
    } catch (error) {
      errors.push({
        managerId: manager.managerId,
        error: error.message,
      });
    }
  });

  if (!currentFound || !previousFound) {
    return null;
  }

  const getCollectionRate = (metrics) => {
    const total = metrics.paid + metrics.owed;

    return total > 0 ? metrics.paid / total : 0;
  };

  const getDebtRate = (metrics) => {
    return metrics.hours > 0 ? metrics.owed / metrics.hours : 0;
  };

  const getYieldRate = (metrics) => {
    return metrics.hours > 0 ? metrics.netHours / metrics.hours : 0;
  };

  return {
    currentYear,
    comparisonYear,

    current: {
      ...current,
      lifetime:
        currentLifetimeHours > 0 ? current.hours / currentLifetimeHours : 0,
      collection: getCollectionRate(current),
      debt: getDebtRate(current),
      yield: getYieldRate(current),
    },

    previous: {
      ...previous,
      lifetime:
        previousLifetimeHours > 0 ? previous.hours / previousLifetimeHours : 0,
      collection: getCollectionRate(previous),
      debt: getDebtRate(previous),
      yield: getYieldRate(previous),
    },

    managerCount: managers.length,
    successfulManagerCount,
    errors,
    generatedAt: new Date().toISOString(),
  };
}