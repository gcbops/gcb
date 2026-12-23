const ORGANIZATION_BILLING_CSV_LOG_SHEET = "Organization_Billing_CSV_Log";

const ORGANIZATION_BILLING_CSV_HEADERS = [
  "Created At",
  "Export Type",
  "Start Date",
  "End Date",
  "Report URL",
  "Operation Key",
  "Operation Status",
  "Drive File ID",
  "Record Count",
  "Progress Stage",
  "Updated At",
];

function syncBillingRecords(sessionId, signature, requestId = "") {
  const { workspace, spreadsheet: ss } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.manage",
  );

  const startedAt = Date.now();
  const managerId = workspace.managerId || "";

  let recordsProcessed = 0;
  let clientsProcessed = 0;
  let clientsSkipped = 0;
  let operationLogged = false;

  try {
    if (!ss) {
      throw new Error(
        "The authenticated manager's operational spreadsheet could not be resolved.",
      );
    }

    const billingSheetName = "Billing Records";
    const clientNamesSheet = ss.getSheetByName("Client Names");

    if (!clientNamesSheet) {
      throw new Error(
        'Sheet "Client Names" was not found in the manager workspace.',
      );
    }

    let billingSheet = ss.getSheetByName(billingSheetName);

    if (!billingSheet) {
      billingSheet = ss.insertSheet(billingSheetName);
    }

    const headers = [
      [
        "Client",
        "Type",
        "Project",
        "Hours",
        "Date",
        "Payment Status",
        "Source Sheet",
        "Source Row",
      ],
    ];

    // Ensure the header exists.
    billingSheet.getRange(1, 1, 1, headers[0].length).setValues(headers);

    // Get canonical client sheet names from this manager's workspace.
    const clientLastRow = clientNamesSheet.getLastRow();

    if (clientLastRow < 2) {
      const rowsToClear = billingSheet.getMaxRows() - 1;

      if (rowsToClear > 0) {
        billingSheet.getRange(2, 1, rowsToClear, 8).clearContent();
      }

      const completedAt = Date.now();

      recordGcbOperationLog_({
        timestamp: new Date(completedAt),
        startedAt,
        completedAt,
        requestId,
        managerId,
        category: "BILLING",
        operation: "SYNC_BILLING_RECORDS",
        status: "SUCCESS",
        trigger: "MANUAL",
        durationMs: Math.max(0, completedAt - startedAt),
        processed: 0,
        succeeded: 0,
        failed: 0,
        target: "Billing Records",
        message:
          "Billing Records synchronized. No client records were available.",
      });

      operationLogged = true;

      return {
        success: true,
        records: 0,
        clients: 0,
        skipped: 0,
      };
    }

    const clientNames = clientNamesSheet
      .getRange(2, 1, clientLastRow - 1, 1)
      .getValues()
      .flat()
      .map((name) => String(name).trim())
      .filter(Boolean);

    // Build a sheet lookup once for this manager's spreadsheet.
    const sheetMap = new Map();

    ss.getSheets().forEach((sheet) => {
      sheetMap.set(sheet.getName(), sheet);
    });

    const records = [];

    clientNames.forEach((clientName) => {
      if (clientName === "BLANK") {
        clientsSkipped++;
        return;
      }

      const sheet = sheetMap.get(clientName);

      if (!sheet) {
        clientsSkipped++;
        return;
      }

      const lastRow = sheet.getLastRow();

      // Client records begin at row 3.
      if (lastRow < 3) {
        clientsProcessed++;
        return;
      }

      // Read E:I in one operation.
      const values = sheet.getRange(3, 5, lastRow - 2, 5).getValues();

      values.forEach((row, index) => {
        const type = row[0];
        const project = row[1];
        const hours = row[2];
        const date = row[3];
        const paymentStatus = row[4];

        // Ignore completely empty records.
        if (
          type === "" &&
          project === "" &&
          hours === "" &&
          date === "" &&
          paymentStatus === ""
        ) {
          return;
        }

        // Hours are required for a billing record.
        if (hours === "" || hours === null) {
          return;
        }

        const numericHours = Number(hours);

        if (!Number.isFinite(numericHours)) {
          return;
        }

        records.push([
          clientName,
          String(type || ""),
          String(project || ""),
          numericHours,
          date instanceof Date ? date : date || "",
          String(paymentStatus || ""),
          clientName,
          index + 3,
        ]);
      });

      clientsProcessed++;
    });

    // Replace the previous synchronized dataset.
    const maxRows = billingSheet.getMaxRows();

    if (maxRows > 1) {
      billingSheet.getRange(2, 1, maxRows - 1, 8).clearContent();
    }

    recordsProcessed = records.length;

    // Write the entire dataset in one operation.
    if (records.length > 0) {
      billingSheet.getRange(2, 1, records.length, 8).setValues(records);

      billingSheet
        .getRange(2, 5, records.length, 1)
        .setNumberFormat("m/d/yyyy");

      billingSheet.getRange(2, 4, records.length, 1).setNumberFormat("0.##");
    }

    // Basic formatting.
    billingSheet.getRange(1, 1, 1, 8).setFontWeight("bold");
    billingSheet.setFrozenRows(1);

    const completedAt = Date.now();
    const status = clientsSkipped > 0 ? "PARTIAL" : "SUCCESS";

    recordGcbOperationLog_({
      timestamp: new Date(completedAt),
      startedAt,
      completedAt,
      requestId,
      managerId,
      category: "BILLING",
      operation: "SYNC_BILLING_RECORDS",
      status,
      trigger: "MANUAL",
      durationMs: Math.max(0, completedAt - startedAt),
      processed: clientsProcessed + clientsSkipped,
      succeeded: clientsProcessed,
      failed: clientsSkipped,
      target: "Billing Records",
      message:
        `Billing Records sync completed. ` +
        `Records: ${recordsProcessed}; ` +
        `clients processed: ${clientsProcessed}; ` +
        `clients skipped: ${clientsSkipped}.`,
    });

    operationLogged = true;

    logResponse(
      `Billing Records synced for manager ${workspace.managerId || "unknown"}. ` +
        `Records: ${records.length}, ` +
        `clients processed: ${clientsProcessed}, ` +
        `clients skipped: ${clientsSkipped}`,
    );

    return {
      success: true,
      records: records.length,
      clients: clientsProcessed,
      skipped: clientsSkipped,
    };
  } catch (err) {
    logResponse(`syncBillingRecords failed: ${err.message}`);

    if (!operationLogged) {
      const completedAt = Date.now();

      recordGcbOperationLog_({
        timestamp: new Date(completedAt),
        startedAt,
        completedAt,
        requestId,
        managerId,
        category: "BILLING",
        operation: "SYNC_BILLING_RECORDS",
        status: "FAILED",
        trigger: "MANUAL",
        durationMs: Math.max(0, completedAt - startedAt),
        processed: recordsProcessed,
        succeeded: 0,
        failed: 1,
        target: "Billing Records",
        message: "Billing Records synchronization failed.",
        error: String(err?.message || err),
      });
    }

    throw new Error(`Failed to sync Billing Records: ${err.message}`);
  }
}

function getBillingAnalytics(sessionId, signature) {
  const { spreadsheet: ss } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.view",
  );

  try {
    const sheet = ss.getSheetByName("Billing Analytics");

    if (!sheet) {
      throw new Error('Sheet "Billing Analytics" was not found.');
    }

    const lastRow = sheet.getLastRow();

    if (lastRow < 2) {
      return [];
    }

    const values = sheet.getRange(2, 1, lastRow - 1, 9).getValues();

    return values
      .filter((row) => row[0] !== "")
      .map((row) => [
        row[0] instanceof Date
          ? Utilities.formatDate(
              row[0],
              ss.getSpreadsheetTimeZone(),
              "MMM yyyy",
            )
          : String(row[0]),

        Number(row[1]) || 0,
        Number(row[2]) || 0,
        Number(row[3]) || 0,
        Number(row[4]) || 0,
        Number(row[5]) || 0,
        Number(row[6]) || 0,
        Number(row[7]) || 0,
        Number(row[8]) || 0,
      ]);
  } catch (err) {
    console.error("getBillingAnalytics:", err);

    throw new Error(`getBillingAnalytics failed: ${err.message}`);
  }
}

function getBillingPaidHours(sessionId, signature, request = {}) {
  const { spreadsheet: ss } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.view",
  );

  try {
    const sheet = ss.getSheetByName("Billing Records");

    const start = Math.max(0, Number(request.start) || 0);
    const length = Math.max(1, Number(request.length) || 10);

    const selectedYear =
      request.year && request.year !== "all" ? Number(request.year) : null;

    const selectedMonth =
      request.month && request.month !== "all" ? Number(request.month) : null;

    const search = String(request.search || "")
      .trim()
      .toLowerCase();

    const emptyResponse = {
      records: [],
      recordsTotal: 0,
      recordsFiltered: 0,
      summary: {
        paidHours: 0,
        paidRate: 0,
        paidRecords: 0,
        clientsPaid: 0,
        projectsPaid: 0,
      },
    };

    if (!sheet || sheet.getLastRow() < 2) {
      return emptyResponse;
    }

    /*
     * Billing Records:
     *
     * A Client
     * B Type
     * C Project
     * D Hours
     * E Date
     * F Payment Status
     * G Source Sheet
     * H Source Row
     */
    const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 8).getValues();

    let totalHours = 0;
    let paidHours = 0;
    let paidRecords = 0;

    const clientsPaid = new Set();
    const projectsPaid = new Set();

    const paidRecordsData = [];
    const availableYears = new Set();

    values.forEach((row) => {
      const client = String(row[0] || "").trim();

      if (!client) {
        return;
      }

      const type = String(row[1] || "").trim();
      const project = String(row[2] || "").trim();
      const hours = Number(row[3]) || 0;
      const dateValue = row[4];
      const paymentStatus = String(row[5] || "").trim();

      let date = null;

      if (dateValue instanceof Date && !isNaN(dateValue.getTime())) {
        date = dateValue;
      } else if (dateValue) {
        const parsed = new Date(dateValue);

        if (!isNaN(parsed.getTime())) {
          date = parsed;
        }
      }

      if (!date) {
        return;
      }

      availableYears.add(date.getFullYear());

      if (selectedYear !== null && date.getFullYear() !== selectedYear) {
        return;
      }

      if (selectedMonth !== null && date.getMonth() !== selectedMonth) {
        return;
      }

      /*
       * Total hours includes paid and unpaid records
       * for the selected date range.
       */
      totalHours += hours;

      const normalizedStatus = paymentStatus.toUpperCase();

      const isPaid = /(^|[^A-Z])PAID([^A-Z]|$)/.test(normalizedStatus);

      if (!isPaid) {
        return;
      }

      paidHours += hours;
      paidRecords++;

      clientsPaid.add(client);

      if (project) {
        projectsPaid.add(project);
      }

      const formattedDate = Utilities.formatDate(
        date,
        ss.getSpreadsheetTimeZone(),
        "yyyy-MM-dd",
      );

      paidRecordsData.push({
        record: [
          client,
          type,
          project,
          hours,
          formattedDate,
          paymentStatus,
          String(row[6] || ""),
          Number(row[7]) || 0,
        ],
        date: date.getTime(),
      });
    });

    /*
     * Search applies to paid records after date filtering.
     */
    const filteredRecords = search
      ? paidRecordsData.filter(({ record }) =>
          record.slice(0, 6).some((value) =>
            String(value ?? "")
              .toLowerCase()
              .includes(search),
          ),
        )
      : paidRecordsData;

    /*
     * Newest records first.
     */
    filteredRecords.sort((a, b) => b.date - a.date);

    const pagedRecords = filteredRecords
      .slice(start, start + length)
      .map(({ record }) => record);

    return {
      records: pagedRecords,

      recordsTotal: paidRecordsData.length,
      recordsFiltered: filteredRecords.length,

      availableYears: [...availableYears].sort((a, b) => b - a),

      summary: {
        paidHours,
        paidRate: totalHours > 0 ? paidHours / totalHours : 0,
        paidRecords,
        clientsPaid: clientsPaid.size,
        projectsPaid: projectsPaid.size,
      },
    };
  } catch (err) {
    console.error("getBillingPaidHours:", err);

    throw new Error(`getBillingPaidHours failed: ${err.message}`);
  }
}

function getBillingOwedHours(sessionId, signature, request = {}) {
  const { spreadsheet: ss } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.view",
  );

  try {
    const sheet = ss.getSheetByName("Billing Records");

    const emptyResponse = {
      records: [],
      recordsTotal: 0,
      recordsFiltered: 0,
      availableYears: [],
      summary: {
        owedHours: 0,
        owedRate: 0,
        owedRecords: 0,
        clientsOwed: 0,
        projectsOwed: 0,
      },
    };

    if (!sheet || sheet.getLastRow() < 2) {
      return emptyResponse;
    }

    const start = Math.max(0, Number(request.start) || 0);
    const length = Math.max(1, Math.min(100, Number(request.length) || 10));

    const selectedYear =
      request.year && request.year !== "all" ? Number(request.year) : null;

    const selectedMonth =
      request.month && request.month !== "all" ? Number(request.month) : null;

    const search = String(request.search || "")
      .trim()
      .toLowerCase();

    const orderColumn = Math.max(
      0,
      Math.min(5, Number(request.orderColumn ?? 4)),
    );

    const orderDirection =
      String(request.orderDirection || "desc").toLowerCase() === "asc" ? 1 : -1;

    /*
     * Billing Records:
     *
     * A Client
     * B Type
     * C Project
     * D Hours
     * E Date
     * F Payment Status
     * G Source Sheet
     * H Source Row
     */
    const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 8).getValues();

    const allOwedRecords = [];
    const availableYears = new Set();

    let totalHours = 0;

    values.forEach((row) => {
      const client = String(row[0] || "").trim();

      if (!client) {
        return;
      }

      const type = String(row[1] || "").trim();
      const project = String(row[2] || "").trim();
      const hours = Number(row[3]) || 0;
      const date = row[4];
      const paymentStatus = String(row[5] || "").trim();

      totalHours += hours;

      const normalizedStatus = paymentStatus.toUpperCase();

      const isUnpaid = /(^|[^A-Z])UNPAID([^A-Z]|$)/.test(normalizedStatus);

      const isInvoiced = /(^|[^A-Z])INVOICED([^A-Z]|$)/.test(normalizedStatus);

      if (!isUnpaid && !isInvoiced) {
        return;
      }

      const recordDate =
        date instanceof Date && !Number.isNaN(date.getTime()) ? date : null;

      if (recordDate) {
        availableYears.add(recordDate.getFullYear());
      }

      const dateString = recordDate
        ? Utilities.formatDate(
            recordDate,
            ss.getSpreadsheetTimeZone(),
            "yyyy-MM-dd",
          )
        : "";

      allOwedRecords.push({
        values: [
          client,
          type,
          project,
          hours,
          dateString,
          paymentStatus,
          String(row[6] || ""),
          Number(row[7]) || 0,
        ],
        date: recordDate,
      });
    });

    // Apply year/month filters.
    const dateFilteredRecords = allOwedRecords.filter((record) => {
      const date = record.date;

      if (!date) {
        return false;
      }

      if (selectedYear !== null && date.getFullYear() !== selectedYear) {
        return false;
      }

      if (selectedMonth !== null && date.getMonth() !== selectedMonth) {
        return false;
      }

      return true;
    });

    // Calculate summary using year/month filters, excluding text search.
    let owedHours = 0;

    const clientsOwed = new Set();
    const projectsOwed = new Set();

    dateFilteredRecords.forEach((record) => {
      const row = record.values;

      owedHours += Number(row[3]) || 0;

      if (row[0]) {
        clientsOwed.add(row[0]);
      }

      if (row[2]) {
        projectsOwed.add(row[2]);
      }
    });

    const dateFilteredInvoicedRecords = invoicedRecordsData.filter((record) => {
      const [year, month] = record[4].split("-").map(Number);

      if (selectedYear !== null && year !== selectedYear) {
        return false;
      }

      if (selectedMonth !== null && month - 1 !== selectedMonth) {
        return false;
      }

      return true;
    });

    const summaryClients = new Set();
    const summaryProjects = new Set();

    let filteredInvoicedHours = 0;

    dateFilteredInvoicedRecords.forEach((record) => {
      filteredInvoicedHours += Number(record[3]) || 0;

      if (record[0]) {
        summaryClients.add(record[0]);
      }

      if (record[2]) {
        summaryProjects.add(record[2]);
      }
    });

    const dateFilteredUntrackedRecords = untrackedRecordsData.filter(
      (record) => {
        const [year, month] = record[4].split("-").map(Number);

        if (selectedYear !== null && year !== selectedYear) {
          return false;
        }

        if (selectedMonth !== null && month - 1 !== selectedMonth) {
          return false;
        }

        return true;
      },
    );

    const summary = {
      invoicedHours: filteredInvoicedHours,
      invoicedRecords: dateFilteredInvoicedRecords.length,
      clientsInvoiced: summaryClients.size,
      projectsInvoiced: summaryProjects.size,
      untrackedHours: dateFilteredUntrackedRecords.reduce(
        (total, record) => total + (Number(record[3]) || 0),
        0,
      ),
      untrackedRecords: dateFilteredUntrackedRecords.length,
    };

    // Apply DataTables global search.
    const searchedRecords = search
      ? dateFilteredRecords.filter((record) =>
          record.values.slice(0, 6).some((value) =>
            String(value ?? "")
              .toLowerCase()
              .includes(search),
          ),
        )
      : dateFilteredRecords;

    // Sort the filtered records.
    searchedRecords.sort((a, b) => {
      const valueA =
        orderColumn === 3
          ? Number(a.values[orderColumn]) || 0
          : orderColumn === 4
            ? a.date?.getTime() || 0
            : String(a.values[orderColumn] ?? "").toLowerCase();

      const valueB =
        orderColumn === 3
          ? Number(b.values[orderColumn]) || 0
          : orderColumn === 4
            ? b.date?.getTime() || 0
            : String(b.values[orderColumn] ?? "").toLowerCase();

      if (valueA < valueB) return -1 * orderDirection;
      if (valueA > valueB) return 1 * orderDirection;

      return 0;
    });

    const records = searchedRecords
      .slice(start, start + length)
      .map((record) => record.values);

    return {
      records,
      recordsTotal: allOwedRecords.length,
      recordsFiltered: searchedRecords.length,
      availableYears: [...availableYears].sort((a, b) => b - a),
      summary,
    };
  } catch (err) {
    console.error("getBillingOwedHours:", err);

    throw new Error(`getBillingOwedHours failed: ${err.message}`);
  }
}

function getBillingInvoiceddHours(
  sessionId,
  signature,
  recordType,
  request = {},
) {
  const { spreadsheet: ss } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.view",
  );

  try {
    const emptyResponse = {
      records: [],
      recordsTotal: 0,
      recordsFiltered: 0,
      availableYears: [],
      summary: {
        invoicedHours: 0,
        invoicedRecords: 0,
        clientsInvoiced: 0,
        projectsInvoiced: 0,
        untrackedHours: 0,
        untrackedRecords: 0,
      },
    };

    const validTypes = ["invoiced", "untracked"];

    if (!validTypes.includes(recordType)) {
      throw new Error("Invalid invoice record type.");
    }

    const sheet = ss.getSheetByName("Billing Records");

    if (!sheet || sheet.getLastRow() < 2) {
      return emptyResponse;
    }

    const start = Math.max(0, Number(request.start) || 0);
    const length = Math.max(1, Math.min(100, Number(request.length) || 10));

    const selectedYear =
      request.year && request.year !== "all" ? Number(request.year) : null;

    const selectedMonth =
      request.month && request.month !== "all" ? Number(request.month) : null;

    const search = String(request.search || "")
      .trim()
      .toLowerCase();

    const orderColumn = Math.max(
      0,
      Math.min(
        recordType === "invoiced" ? 5 : 4,
        Number(request.orderColumn ?? 4),
      ),
    );

    const orderDirection =
      String(request.orderDirection || "desc").toLowerCase() === "asc" ? 1 : -1;

    const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 8).getValues();

    const timeZone = ss.getSpreadsheetTimeZone();

    const availableYears = new Set();

    const invoicedRecordsData = [];
    const untrackedRecordsData = [];

    const clientsInvoiced = new Set();
    const projectsInvoiced = new Set();

    let invoicedHours = 0;
    let invoicedRecords = 0;
    let untrackedHours = 0;
    let untrackedRecords = 0;

    values.forEach((row, index) => {
      const client = String(row[0] || "").trim();

      if (!client) {
        return;
      }

      const type = String(row[1] || "").trim();
      const project = String(row[2] || "").trim();
      const hours = Number(row[3]) || 0;
      const date = row[4];
      const paymentStatus = String(row[5] || "").trim();

      const normalizedStatus = paymentStatus.toUpperCase();

      const status = normalizedStatus.includes("DISPUTED")
        ? "DISPUTED"
        : normalizedStatus.includes("OUTSTANDING")
          ? "OUTSTANDING"
          : normalizedStatus.includes("UNPAID")
            ? "UNPAID"
            : normalizedStatus.includes("INVOICED")
              ? "INVOICED"
              : normalizedStatus.includes("PAID")
                ? "PAID"
                : "";

      const recordDate =
        date instanceof Date && !Number.isNaN(date.getTime()) ? date : null;

      if (!recordDate) {
        return;
      }

      const year = recordDate.getFullYear();
      const month = recordDate.getMonth();

      availableYears.add(year);

      const dateString = Utilities.formatDate(
        recordDate,
        timeZone,
        "yyyy-MM-dd",
      );

      const record = [
        client,
        type,
        project,
        hours,
        dateString,
        status,
        String(row[6] || ""),
        Number(row[7]) || 0,
      ];

      if (status === "INVOICED") {
        invoicedHours += hours;
        invoicedRecords++;

        clientsInvoiced.add(client);

        if (project) {
          projectsInvoiced.add(project);
        }

        invoicedRecordsData.push(record);

        return;
      }

      if (!status) {
        untrackedHours += hours;
        untrackedRecords++;

        untrackedRecordsData.push(record);
      }
    });

    const allRecords =
      recordType === "invoiced" ? invoicedRecordsData : untrackedRecordsData;

    const dateFilteredRecords = allRecords.filter((record) => {
      const [year, month] = record[4].split("-").map(Number);

      if (selectedYear !== null && year !== selectedYear) {
        return false;
      }

      if (selectedMonth !== null && month - 1 !== selectedMonth) {
        return false;
      }

      return true;
    });

    const summary = {
      invoicedHours,
      invoicedRecords,
      clientsInvoiced: clientsInvoiced.size,
      projectsInvoiced: projectsInvoiced.size,
      untrackedHours,
      untrackedRecords,
    };

    const searchedRecords = search
      ? dateFilteredRecords.filter((record) =>
          record.slice(0, recordType === "invoiced" ? 6 : 5).some((value) =>
            String(value ?? "")
              .toLowerCase()
              .includes(search),
          ),
        )
      : dateFilteredRecords;

    searchedRecords.sort((a, b) => {
      const first = a[orderColumn] ?? "";
      const second = b[orderColumn] ?? "";

      let comparison = 0;

      if (orderColumn === 3) {
        comparison = (Number(first) || 0) - (Number(second) || 0);
      } else {
        comparison = String(first).localeCompare(String(second), undefined, {
          numeric: true,
          sensitivity: "base",
        });
      }

      return comparison * orderDirection;
    });

    return {
      records: searchedRecords
        .slice(start, start + length)
        .map((record) => record.slice(0, recordType === "invoiced" ? 6 : 5)),

      recordsTotal: allRecords.length,
      recordsFiltered: searchedRecords.length,

      availableYears: [...availableYears].sort((a, b) => b - a),

      summary,
    };
  } catch (err) {
    console.error("getBillingInvoiceddHours:", err);

    throw new Error(`getBillingInvoiceddHours failed: ${err.message}`);
  }
}

function getManagerBillingReportsFolder_(workspace) {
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

    // Verify that the folder can be accessed.
    folder.getName();
  } catch (error) {
    throw new Error(
      `Unable to access the reports folder for manager "${workspace?.managerId || "unknown"}": ` +
        `${error?.message || error}`,
    );
  }

  return folder;
}

function sendBillingRecordsCSVEmail(
  sessionId,
  signature,
  fileId,
  requestId = "",
) {
  const startedAt = Date.now();

  const { workspace } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.export",
  );

  const { file } = getVerifiedBillingCSVExport_(workspace, fileId);

  const propertyKey = getManagerIntegrationPropertyKey_(
    workspace.managerId,
    "NOTIFICATION_EMAIL",
  );

  const emailTo = String(
    PropertiesService.getScriptProperties().getProperty(propertyKey) || "",
  ).trim();

  if (!emailTo) {
    throw new Error(
      `No notification email is configured for manager "${workspace.managerId}".`,
    );
  }

  const sentAt = new Date();
  const formatted = formatDateSafe(sentAt, "MMMM dd, yyyy HH:mm:ss");
  const subject = `Billing Records Export - ${file.getName()}`;
  const reportLink = file.getUrl();

  try {
    MailApp.sendEmail({
      to: emailTo,
      subject,
      htmlBody: `
        <p>Your <b>Billing Records</b> export is ready.</p>
        <p>
          <a href="${reportLink}">View Billing Records CSV</a>
        </p>
        <p>Generated on ${formatted}</p>
      `,
    });

    logBillingCSVDelivery_("EMAIL", "SUCCESS", file, null, {
      startedAt,
      requestId,
      managerId: workspace.managerId,
    });
  } catch (error) {
    logBillingCSVDelivery_("EMAIL", "FAILED", file, error, {
      startedAt,
      requestId,
      managerId: workspace.managerId,
    });

    throw error;
  }

  return {
    success: true,
    channel: "email",
    recipient: emailTo,
    subject,
    reportName: file.getName(),
    reportLink,
    sentAt: sentAt.toISOString(),
    message: "Billing Records CSV email sent successfully.",
  };
}

function sendBillingRecordsCSVDiscord(
  sessionId,
  signature,
  fileId,
  requestId = "",
) {
  const startedAt = Date.now();

  const { workspace } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.export",
  );

  const { file } = getVerifiedBillingCSVExport_(workspace, fileId);

  const webhookUrl = String(workspace.discordWebhookUrl || "").trim();

  if (!webhookUrl) {
    throw new Error(
      `No Discord webhook is configured for manager "${workspace.managerId}".`,
    );
  }

  const now = new Date();
  const formatted = formatDateSafe(now, "MMMM dd, yyyy HH:mm:ss");

  const embed = {
    title: `Billing Records Export - ${formatted}`,
    description: `**Billing Records CSV:**\n${file.getUrl()}`,
    color: 0x3498db,
    timestamp: now.toISOString(),
  };

  try {
    const sent = sendDiscordMessage(webhookUrl, embed);

    if (!sent) {
      throw new Error("Failed to send Billing Records CSV to Discord.");
    }

    logBillingCSVDelivery_("DISCORD", "SUCCESS", file, null, {
      startedAt,
      requestId,
      managerId: workspace.managerId,
    });
  } catch (error) {
    logBillingCSVDelivery_("DISCORD", "FAILED", file, error, {
      startedAt,
      requestId,
      managerId: workspace.managerId,
    });

    throw error;
  }

  return { success: true };
}

function checkExistingBillingCSVExport(
  sessionId,
  signature,
  startDate,
  endDate,
) {
  const { workspace } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.export",
  );

  if (!startDate || !endDate || startDate > endDate) {
    throw new Error("A valid billing CSV date range is required.");
  }

  const expectedName = `Billing Records_${startDate}_to_${endDate}.csv`;

  const folder = getManagerBillingReportsFolder_(workspace);
  const files = folder.getFiles();

  while (files.hasNext()) {
    const file = files.next();

    if (file.isTrashed()) continue;

    const fileName = file.getName().trim();

    if (fileName === expectedName || fileName === `${expectedName}.csv`) {
      return {
        exists: true,
        report: {
          name: fileName,
          link: file.getUrl(),
          fileId: file.getId(),
          startDate,
          endDate,
        },
      };
    }
  }

  return { exists: false };
}

function getBillingRecordsForExport(sessionId, signature, startDate, endDate) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.export",
  );

  return getBillingRecordsForExportInternal(spreadsheet, startDate, endDate);
}

function getBillingRecordsForExportInternal(spreadsheet, startDate, endDate) {
  const sheet = spreadsheet.getSheetByName("Billing Records");

  if (!sheet) {
    throw new Error('Sheet "Billing Records" was not found.');
  }

  const values = sheet.getDataRange().getValues();

  if (values.length <= 1) {
    return [];
  }

  const timeZone = spreadsheet.getSpreadsheetTimeZone();

  return values
    .slice(1)
    .filter((row) => {
      const date = row[4];

      if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
        return false;
      }

      const recordDate = Utilities.formatDate(date, timeZone, "yyyy-MM-dd");

      if (startDate && recordDate < startDate) return false;
      if (endDate && recordDate > endDate) return false;

      return true;
    })
    .map((row) => ({
      client: row[0] ?? "",
      type: row[1] ?? "",
      project: row[2] ?? "",
      hours: row[3] ?? 0,
      date: Utilities.formatDate(row[4], timeZone, "yyyy-MM-dd"),
      paymentStatus: row[5] ?? "",
      sourceSheet: row[6] ?? "",
      sourceRow: row[7] ?? "",
    }));
}

function getBillingRecordsForExportPage(
  sessionId,
  signature,
  startDate,
  endDate,
  request,
) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.export",
  );

  const sheet = spreadsheet.getSheetByName("Billing Records");

  if (!sheet) {
    throw new Error('Sheet "Billing Records" was not found.');
  }

  const timeZone = spreadsheet.getSpreadsheetTimeZone();

  return processDataTableSheet_(sheet, request, {
    headerRow: 1,

    // Sheet column numbers are 1-based.
    columns: {
      client: 1,
      type: 2,
      project: 3,
      hours: 4,
      date: 5,
      paymentStatus: 6,
      sourceSheet: 7,
      sourceRow: 8,
    },

    /*
     * Read column E first.
     * Only rows matching the selected date range will have A:H read.
     */
    prefilter: {
      field: "date",

      test: (value) => {
        if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
          return false;
        }

        const recordDate = Utilities.formatDate(value, timeZone, "yyyy-MM-dd");

        if (startDate && recordDate < startDate) return false;
        if (endDate && recordDate > endDate) return false;

        return true;
      },
    },

    // Convert dates into the format expected by the existing frontend.
    formatters: {
      date: (value) => {
        if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
          return "";
        }

        return Utilities.formatDate(value, timeZone, "yyyy-MM-dd");
      },
    },

    searchFields: [
      "client",
      "type",
      "project",
      "hours",
      "date",
      "paymentStatus",
    ],

    orderColumns: {
      1: "client",
      2: "type",
      3: "project",
      4: "hours",
      5: "date",
      6: "paymentStatus",
    },

    defaultOrder: {
      field: "date",
      direction: "desc",
    },

    maxPageSize: 100,
  });
}

function getVerifiedBillingCSVExport_(workspace, fileId) {
  if (!workspace?.managerId || !workspace?.spreadsheet) {
    throw new Error("A valid manager workspace is required.");
  }

  const id = Validation.requiredString(fileId, "Billing CSV file ID", {
    maxLength: 200,
  });

  const ss = workspace.spreadsheet;
  const logSheet = ss.getSheetByName("BillingRecordsExport_Log");

  if (!logSheet || logSheet.getLastRow() < 2) {
    throw new Error("No registered Billing CSV exports were found.");
  }

  // The manager's export log stores nine columns.
  const rows = logSheet
    .getRange(2, 1, logSheet.getLastRow() - 1, 9)
    .getValues();

  // Columns: Date, Start Date, End Date, Record Count,
  // File Name, File URL, File ID, Operation Key, Status.
  const loggedExport = rows.find((row) => String(row[6] || "").trim() === id);

  if (!loggedExport) {
    throw new Error(
      "This file is not a registered Billing CSV export for your manager workspace.",
    );
  }

  const expectedName = String(loggedExport[4] || "").trim();
  const expectedUrl = String(loggedExport[5] || "").trim();
  const status = String(loggedExport[8] || "")
    .trim()
    .toUpperCase();

  if (status !== "COMPLETED") {
    throw new Error("The registered CSV export is not completed.");
  }

  if (!expectedName || !expectedUrl) {
    throw new Error("The registered CSV export metadata is incomplete.");
  }

  let file;

  try {
    file = DriveApp.getFileById(id);
  } catch (error) {
    throw new Error("The registered CSV file could not be accessed.");
  }

  if (file.isTrashed()) {
    throw new Error("The registered Billing CSV file is in the trash.");
  }

  if (file.getName() !== expectedName) {
    throw new Error("The CSV file name no longer matches its export record.");
  }

  if (file.getUrl() !== expectedUrl) {
    throw new Error("The CSV file URL no longer matches its export record.");
  }

  if (file.getMimeType() !== MimeType.CSV) {
    throw new Error("The registered file is not a CSV file.");
  }

  const expectedFolderId = getManagerBillingReportsFolder_(workspace).getId();

  const parents = file.getParents();
  let isInReportFolder = false;

  while (parents.hasNext()) {
    if (parents.next().getId() === expectedFolderId) {
      isInReportFolder = true;
      break;
    }
  }

  if (!isInReportFolder) {
    throw new Error(
      "The CSV file is no longer in this manager's configured reports folder.",
    );
  }

  return {
    file,
    startDate: loggedExport[1],
    endDate: loggedExport[2],
    recordCount: loggedExport[3],
  };
}

function getBillingCSVOperationState_(logSheet, operationKey) {
  const operationRow = findBillingCSVOperationRow_(logSheet, operationKey);

  if (!operationRow) {
    return {
      row: 0,
      status: "",
      fileId: "",
    };
  }

  const existing = logSheet.getRange(operationRow, 1, 1, 9).getValues()[0];

  return {
    row: operationRow,
    status: String(existing[8] || "")
      .trim()
      .toUpperCase(),
    fileId: String(existing[6] || "").trim(),
  };
}

function saveBillingRecordsCSV(
  sessionId,
  signature,
  startDate,
  endDate,
  requestId,
) {
  const { workspace, spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.export",
  );

  if (!startDate || !endDate) {
    throw new Error("A start date and end date are required.");
  }

  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T23:59:59`);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new Error("Invalid date range.");
  }

  if (start > end) {
    throw new Error("The start date cannot be later than the end date.");
  }

  const startedAt = Date.now();

  const stableRequestId = requestId
    ? Validation.requiredString(requestId, "Request ID", {
        maxLength: 200,
      })
    : Utilities.getUuid();

  // Keep requests isolated by authenticated session.
  const operationKey = `${sessionId}:${stableRequestId}`;

  const lock = LockService.getScriptLock();

  /**
   * Check an existing operation.
   *
   * This helper must only be called while holding ScriptLock.
   */
  const inspectOperation = () => {
    const logSheet = getBillingRecordsExportLogSheet_(spreadsheet);

    return {
      logSheet,
      ...getBillingCSVOperationState_(logSheet, operationKey),
    };
  };

  /**
   * Preserve the existing completed-export verification behavior.
   * This must run outside ScriptLock because it accesses Google Drive.
   */
  const returnExistingExport = (fileId) => {
    if (!fileId) {
      throw new Error(
        "The previous CSV operation is marked completed, " +
          "but its file ID is missing. Verify the export log before retrying.",
      );
    }

    const verified = getVerifiedBillingCSVExport_(workspace, fileId);

    return {
      success: true,
      url: verified.file.getUrl(),
      fileId: verified.file.getId(),
      name: verified.file.getName(),
      startDate: verified.startDate,
      endDate: verified.endDate,
      recordCount: verified.recordCount,
      reusedExisting: true,
    };
  };

  /**
   * Validate an existing operation.
   *
   * Returns the completed file ID when the operation is already completed.
   * Throws when the operation is processing or has an unknown status.
   */
  const validateExistingOperation = (operation) => {
    if (!operation.row) {
      return null;
    }

    if (operation.status === "COMPLETED") {
      return operation.fileId;
    }

    if (operation.status === "PROCESSING") {
      throw new Error(
        "This CSV request is already processing or its previous outcome " +
          "is uncertain. Check this manager's BillingRecordsExport_Log " +
          "and Google Drive before attempting another export.",
      );
    }

    if (operation.status !== "FAILED") {
      throw new Error(
        `The previous CSV operation has an unknown status ("${operation.status || "blank"}"). ` +
          "Verify the export log before retrying.",
      );
    }

    return null;
  };

  // ============================================================
  // PHASE 1: INITIAL OPERATION CHECK
  // ============================================================

  let existingFileId = null;

  lock.waitLock(30000);

  try {
    const operation = inspectOperation();

    existingFileId = validateExistingOperation(operation);
  } finally {
    lock.releaseLock();
  }

  // Verify completed exports outside the lock.
  if (existingFileId) {
    return returnExistingExport(existingFileId);
  }

  // ============================================================
  // PHASE 2: RATE LIMITING
  // ============================================================

  // These functions acquire their own ScriptLock internally.
  // Never call them while holding the export operation lock.
  enforceUserRateLimit("billing_export", sessionId, 5, 60);
  enforceGlobalRateLimit("billing_export", 10, 60);

  // ============================================================
  // PHASE 3: PREPARE EXPORT OUTSIDE THE LOCK
  // ============================================================

  const records = getBillingRecordsForExportInternal(
    spreadsheet,
    startDate,
    endDate,
  );

  if (!records.length) {
    throw new Error(
      "No Billing Records were found for the selected date range.",
    );
  }

  let folder;

  try {
    folder = getManagerBillingReportsFolder_(workspace);
  } catch (error) {
    console.error(
      "[Billing Export] Manager reports folder access failed:",
      error,
    );

    throw new Error(
      "Google Drive access to this manager's reports folder is required. " +
        `Details: ${error?.message || error}`,
    );
  }

  const headers = [
    "Client",
    "Type",
    "Project",
    "Hours",
    "Date",
    "Payment Status",
  ];

  const rows = records.map((record) => [
    record.client ?? "",
    record.type ?? "",
    record.project ?? "",
    record.hours ?? 0,
    record.date ?? "",
    record.paymentStatus ?? "",
  ]);

  const csvContent = [headers, ...rows]
    .map((row) =>
      row
        .map((value) => {
          const text = String(value ?? "");
          return `"${text.replace(/"/g, '""')}"`;
        })
        .join(","),
    )
    .join("\r\n");

  const fileName = `Billing Records_${startDate}_to_${endDate}.csv`;

  const blob = Utilities.newBlob(csvContent, "text/csv", fileName);

  // ============================================================
  // PHASE 4: ATOMIC PROCESSING RESERVATION
  // ============================================================

  let operationRow = 0;
  let completedFileId = null;

  lock.waitLock(30000);

  try {
    // Recheck because another simultaneous request may have
    // registered or completed this operation after Phase 1.
    const operation = inspectOperation();

    completedFileId = validateExistingOperation(operation);

    if (!completedFileId) {
      operationRow = operation.row || operation.logSheet.getLastRow() + 1;

      const processingRecord = [
        new Date(),
        startDate,
        endDate,
        0,
        "",
        "",
        "",
        operationKey,
        "PROCESSING",
      ];

      operation.logSheet
        .getRange(operationRow, 1, 1, 9)
        .setValues([processingRecord]);

      SpreadsheetApp.flush();
    }
  } finally {
    lock.releaseLock();
  }

  // Another simultaneous request may have completed the export.
  if (completedFileId) {
    return returnExistingExport(completedFileId);
  }

  // ============================================================
  // PHASE 5: DRIVE FILE CREATION OUTSIDE THE LOCK
  // ============================================================

  try {
    const file = folder.createFile(blob);

    // Update the already-reserved operation row.
    // No ScriptLock is required here because the PROCESSING
    // reservation prevents another request with this key
    // from modifying the same operation.
    logBillingRecordsCSV({
      spreadsheet,
      file,
      startDate,
      endDate,
      recordCount: records.length,
      operationKey,
      operationRow,
    });

    logBillingCSVGeneration_("SUCCESS", {
      startedAt,
      startDate,
      endDate,
      recordCount: records.length,
      requestId,
      managerId: workspace.managerId,
    });

    return {
      success: true,
      url: file.getUrl(),
      fileId: file.getId(),
      name: file.getName(),
      startDate,
      endDate,
      recordCount: records.length,
      reusedExisting: false,
    };
  } catch (error) {
    // Keep PROCESSING after the reservation has been created.
    // Drive creation or completion logging may have succeeded
    // even if a later operation throws. Do not mark FAILED or
    // blindly allow another file to be created.
    logBillingCSVGeneration_("FAILED", {
      startedAt,
      startDate,
      endDate,
      recordCount: records.length,
      error,
      requestId,
      managerId: workspace.managerId,
    });

    throw error;
  }
}

function getBillingRecordsExportLogSheet_(spreadsheet) {
  if (!spreadsheet) {
    throw new Error(
      "A manager spreadsheet is required for the billing export log.",
    );
  }

  const sheetName = "BillingRecordsExport_Log";
  let sheet = spreadsheet.getSheetByName(sheetName);

  const headers = [
    "Date",
    "Start Date",
    "End Date",
    "Record Count",
    "File Name",
    "File URL",
    "File ID",
    "Operation Key",
    "Status",
  ];

  if (!sheet) {
    sheet = spreadsheet.insertSheet(sheetName);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);

    return sheet;
  }

  // Preserve the existing seven columns and ensure the idempotency columns exist.
  sheet.getRange(1, 8, 1, 2).setValues([["Operation Key", "Status"]]);

  return sheet;
}

function logBillingRecordsCSV({
  spreadsheet,
  file,
  startDate,
  endDate,
  recordCount,
  operationKey = "",
  operationRow = 0,
}) {
  const sheet = getBillingRecordsExportLogSheet_(spreadsheet);

  const row = [
    new Date(),
    startDate,
    endDate,
    recordCount,
    file.getName(),
    file.getUrl(),
    file.getId(),
    operationKey,
    "COMPLETED",
  ];

  if (operationRow) {
    sheet.getRange(operationRow, 1, 1, row.length).setValues([row]);
  } else {
    // Retained for compatibility with callers that append a new export.
    sheet.appendRow(row);
  }
}

function findBillingCSVOperationRow_(sheet, operationKey) {
  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return 0;
  }

  const keys = sheet
    .getRange(2, 8, lastRow - 1, 1)
    .getDisplayValues()
    .flat();

  const index = keys.findIndex((key) => String(key).trim() === operationKey);

  return index === -1 ? 0 : index + 2;
}

function logBillingCSVDelivery_(
  channel,
  status,
  file,
  error = null,
  options = {},
) {
  try {
    const completedAt = Date.now();
    const startedAt = options.startedAt || completedAt;

    const succeeded = status === "SUCCESS" ? 1 : 0;
    const failed = status === "FAILED" ? 1 : 0;

    let fileName = "Billing CSV";

    try {
      fileName = file?.getName() || fileName;
    } catch (_) {}

    recordGcbOperationLog_({
      timestamp: new Date(completedAt),
      startedAt,
      completedAt,
      requestId: options.requestId || "",
      managerId: options.managerId || "",
      category: channel,
      operation: "SEND_BILLING_CSV",
      status,
      trigger: options.trigger || "REPORT_WORKFLOW",
      durationMs: Math.max(0, completedAt - startedAt),
      processed: 1,
      succeeded,
      failed,
      target: fileName,
      message:
        status === "SUCCESS"
          ? `Billing CSV ${channel.toLowerCase()} delivery succeeded.`
          : `Billing CSV ${channel.toLowerCase()} delivery ${status.toLowerCase()}.`,
      error: error ? String(error.message || error).slice(0, 2000) : "",
    });
  } catch (logError) {
    console.error("[Billing CSV] Operation logging failed:", logError);
  }
}

function logBillingCSVGeneration_(
  status,
  {
    startedAt = Date.now(),
    startDate = "",
    endDate = "",
    recordCount = 0,
    error = null,
    requestId = "",
    managerId = "",
    trigger = "MANUAL",
  } = {},
) {
  try {
    const completedAt = Date.now();

    recordGcbOperationLog_({
      timestamp: new Date(completedAt),
      startedAt,
      completedAt,
      requestId,
      managerId,
      category: "REPORT",
      operation: "GENERATE_BILLING_CSV",
      status,
      trigger,
      durationMs: Math.max(0, completedAt - startedAt),
      processed: recordCount,
      succeeded: status === "SUCCESS" ? 1 : 0,
      failed: status === "FAILED" ? 1 : 0,
      target: "BILLING_RECORDS",
      message:
        status === "SUCCESS"
          ? `Billing Records CSV generated successfully (${startDate} to ${endDate}); ${recordCount} records processed.`
          : `Billing Records CSV generation ${status.toLowerCase()} (${startDate} to ${endDate}).`,
      error: error ? String(error.message || error).slice(0, 2000) : "",
    });
  } catch (logError) {
    console.error(
      "[Billing Export] Operation logging failed:",
      logError?.message || logError,
    );
  }
}

function getBillingRecordsCSVExportCount(sessionId, signature) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "billing.view",
  );

  const sheet = spreadsheet.getSheetByName("BillingRecordsExport_Log");

  if (!sheet) {
    return 0;
  }

  const lastRow = sheet.getLastRow();

  if (lastRow <= 1) {
    return 0;
  }

  return lastRow - 1;
}

// admin

function getAdminBillingAnalytics(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();
  const monthlyTotals = new Map();
  const errors = [];
  let successfulManagerCount = 0;

  managers.forEach((manager) => {
    try {
      if (!manager.spreadsheetId) {
        throw new Error("Operational spreadsheet ID is missing.");
      }

      const ss = SpreadsheetApp.openById(manager.spreadsheetId);
      const sheet = ss.getSheetByName("Billing Analytics");

      if (!sheet) {
        throw new Error('Sheet "Billing Analytics" was not found.');
      }

      const lastRow = sheet.getLastRow();

      if (lastRow < 2) {
        successfulManagerCount++;
        return;
      }

      const values = sheet.getRange(2, 1, lastRow - 1, 9).getValues();
      const timezone = ss.getSpreadsheetTimeZone();

      values.forEach((row) => {
        const monthValue = row[0];

        if (monthValue === "" || monthValue == null) {
          return;
        }

        let monthKey;
        let monthLabel;

        if (monthValue instanceof Date) {
          monthKey = Utilities.formatDate(monthValue, timezone, "yyyy-MM");
          monthLabel = Utilities.formatDate(monthValue, timezone, "MMM yyyy");
        } else {
          const parsedDate = new Date(String(monthValue).trim());

          if (!isNaN(parsedDate.getTime())) {
            monthKey = Utilities.formatDate(parsedDate, timezone, "yyyy-MM");
            monthLabel = Utilities.formatDate(parsedDate, timezone, "MMM yyyy");
          } else {
            monthKey = String(monthValue).trim().toLowerCase();
            monthLabel = String(monthValue).trim();
          }
        }

        if (!monthlyTotals.has(monthKey)) {
          monthlyTotals.set(monthKey, {
            key: monthKey,
            month: monthLabel,
            totalHours: 0,
            paidHours: 0,
            unpaidHours: 0,
            invoicedHours: 0,
            outstandingHours: 0,
          });
        }

        const monthly = monthlyTotals.get(monthKey);

        monthly.totalHours += Number(row[1]) || 0;
        monthly.paidHours += Number(row[2]) || 0;
        monthly.unpaidHours += Number(row[3]) || 0;
        monthly.invoicedHours += Number(row[4]) || 0;
        monthly.outstandingHours += Number(row[5]) || 0;
      });

      successfulManagerCount++;
    } catch (error) {
      console.error(
        `[getAdminBillingAnalytics] ${manager.managerName || manager.managerId}:`,
        error,
      );

      errors.push({
        managerId: manager.managerId,
        managerName: manager.managerName,
        message: error.message,
      });
    }
  });

  const data = Array.from(monthlyTotals.values())
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((month) => {
      const totalHours = month.totalHours;

      return [
        month.month,
        totalHours,
        month.paidHours,
        month.unpaidHours,
        month.invoicedHours,
        month.outstandingHours,

        totalHours ? month.paidHours / totalHours : 0,
        totalHours ? month.unpaidHours / totalHours : 0,
        totalHours ? month.invoicedHours / totalHours : 0,
      ];
    });

  return {
    data,
    errors,
    managerCount: managers.length,
    successfulManagerCount,
    generatedAt: new Date().toISOString(),
  };
}

function getAdminBillingRecords(sessionId, signature, request = {}) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();

  const records = [];
  const errors = [];

  let successfulManagerCount = 0;

  const emptySummary = {
    totalHours: 0,
    paidHours: 0,
    unpaidHours: 0,
    invoicedHours: 0,
    outstandingHours: 0,
    disputedHours: 0,
    noStatusHours: 0,
    totalRecords: 0,
  };

  const summary = { ...emptySummary };

  const normalizeStatus = (value) => {
    const status = String(value || "")
      .trim()
      .toUpperCase();

    if (/(^|[^A-Z])DISPUTED([^A-Z]|$)/.test(status)) {
      return "DISPUTED";
    }

    if (/(^|[^A-Z])OUTSTANDING([^A-Z]|$)/.test(status)) {
      return "OUTSTANDING";
    }

    if (/(^|[^A-Z])UNPAID([^A-Z]|$)/.test(status)) {
      return "UNPAID";
    }

    if (/(^|[^A-Z])INVOICED([^A-Z]|$)/.test(status)) {
      return "INVOICED";
    }

    if (/(^|[^A-Z])PAID([^A-Z]|$)/.test(status)) {
      return "PAID";
    }

    return "NO_STATUS";
  };

  managers.forEach((manager) => {
    try {
      if (!manager.spreadsheetId) {
        throw new Error("Operational spreadsheet ID is missing.");
      }

      const managerName = String(
        manager.managerName || manager.managerId || "Unknown Manager",
      );

      const managerId = String(manager.managerId || "");

      const ss = SpreadsheetApp.openById(manager.spreadsheetId);

      const sheet = ss.getSheetByName("Billing Records");

      if (!sheet) {
        throw new Error('Sheet "Billing Records" was not found.');
      }

      const lastRow = sheet.getLastRow();

      if (lastRow < 2) {
        successfulManagerCount++;
        return;
      }

      /*
       * Billing Records:
       *
       * A Client
       * B Type
       * C Project
       * D Hours
       * E Date
       * F Payment Status
       * G Source Sheet
       * H Source Row
       */

      const values = sheet.getRange(2, 1, lastRow - 1, 8).getValues();

      const timeZone = ss.getSpreadsheetTimeZone();

      values.forEach((row, index) => {
        const client = String(row[0] || "").trim();

        if (!client) {
          return;
        }

        const type = String(row[1] || "").trim();
        const project = String(row[2] || "").trim();

        const hours = Number(row[3]) || 0;
        const date = row[4];

        const rawStatus = String(row[5] || "").trim();
        const status = normalizeStatus(rawStatus);

        const recordDate =
          date instanceof Date && !Number.isNaN(date.getTime())
            ? Utilities.formatDate(date, timeZone, "yyyy-MM-dd")
            : "";

        /*
         * Aggregate hours by normalized billing status.
         */

        summary.totalHours += hours;
        summary.totalRecords++;

        switch (status) {
          case "PAID":
            summary.paidHours += hours;
            break;

          case "UNPAID":
            summary.unpaidHours += hours;
            break;

          case "INVOICED":
            summary.invoicedHours += hours;
            break;

          case "OUTSTANDING":
            summary.outstandingHours += hours;
            break;

          case "DISPUTED":
            summary.disputedHours += hours;
            break;

          default:
            summary.noStatusHours += hours;
            break;
        }

        /*
         * Record structure:
         *
         * 0 Manager Name
         * 1 Client
         * 2 Type
         * 3 Project
         * 4 Hours
         * 5 Date
         * 6 Billing Status
         * 7 Manager ID
         * 8 Source Sheet
         * 9 Source Row
         * 10 Original Status
         */

        records.push([
          managerName,
          client,
          type,
          project,
          hours,
          recordDate,
          status,
          managerId,
          String(row[6] || ""),
          Number(row[7]) || 0,
          rawStatus,
        ]);
      });

      successfulManagerCount++;
    } catch (err) {
      const error = {
        managerId: String(manager.managerId || ""),
        managerName: String(
          manager.managerName || manager.managerId || "Unknown Manager",
        ),
        message: err.message || "Unable to load manager billing records.",
      };

      console.error(`[getAdminBillingRecords] ${error.managerName}:`, err);

      errors.push(error);
    }
  });

  /*
   * DataTables server-side request.
   */

  const draw = Math.max(0, Number(request.draw) || 0);

  const start = Math.max(0, Number(request.start) || 0);

  // Prevent excessively large page requests.
  const requestedLength = Number(request.length) || 25;
  const length = Math.min(Math.max(requestedLength, 1), 100);

  const search = String(request.search || "")
    .trim()
    .toLowerCase();

  const filters = request.filters || {};

  const managerFilter = String(filters.manager || "all").trim();
  const yearFilter = String(filters.year || "all").trim();
  const monthFilter = String(filters.month ?? "all").trim();
  const statusFilter = String(filters.status || "all")
    .trim()
    .toUpperCase();

  /*
   * Filter options are based on the complete dataset,
   * not only the current page.
   */

  const filterOptions = {
    managers: [
      ...new Set(
        managers
          .map((manager) =>
            String(manager.managerName || manager.managerId || "").trim(),
          )
          .filter(Boolean),
      ),
    ].sort((a, b) => a.localeCompare(b)),

    years: [
      ...new Set(
        records
          .map((record) => {
            const date = String(record[5] || "");
            return date.length >= 4 ? date.substring(0, 4) : "";
          })
          .filter((year) => /^\d{4}$/.test(year)),
      ),
    ].sort((a, b) => Number(b) - Number(a)),
  };

  /*
   * Apply the organization-specific filters.
   */

  let filteredRecords = records.filter((record) => {
    if (
      managerFilter &&
      managerFilter !== "all" &&
      String(record[0] || "") !== managerFilter
    ) {
      return false;
    }

    const recordDate = String(record[5] || "");

    if (yearFilter && yearFilter !== "all") {
      if (!recordDate.startsWith(`${yearFilter}-`)) {
        return false;
      }
    }

    if (monthFilter !== "" && monthFilter !== "all") {
      const monthNumber = Number(monthFilter);

      if (
        !Number.isInteger(monthNumber) ||
        monthNumber < 0 ||
        monthNumber > 11
      ) {
        return false;
      }

      const expectedMonth = String(monthNumber + 1).padStart(2, "0");

      if (
        !recordDate.startsWith(
          `${yearFilter === "all" ? "" : yearFilter + "-"}${expectedMonth}-`,
        )
      ) {
        return false;
      }
    }

    if (
      statusFilter &&
      statusFilter !== "ALL" &&
      String(record[6] || "").toUpperCase() !== statusFilter
    ) {
      return false;
    }

    return true;
  });

  /*
   * DataTables global search across visible record fields.
   */

  if (search) {
    filteredRecords = filteredRecords.filter((record) => {
      return record.slice(0, 7).some((value) =>
        String(value ?? "")
          .toLowerCase()
          .includes(search),
      );
    });
  }

  const recordsTotal = records.length;
  const recordsFiltered = filteredRecords.length;

  /*
   * Apply DataTables ordering.
   *
   * Visible column indexes:
   * 0 Manager
   * 1 Client
   * 2 Type
   * 3 Project / Task
   * 4 Hours
   * 5 Date
   * 6 Billing Status
   */

  const orderColumn = Math.min(
    Math.max(Number(request.orderColumn) || 5, 0),
    6,
  );

  const orderDirection =
    String(request.orderDirection || "desc").toLowerCase() === "asc" ? 1 : -1;

  filteredRecords.sort((a, b) => {
    const valueA = a[orderColumn];
    const valueB = b[orderColumn];

    let comparison = 0;

    if (orderColumn === 4) {
      comparison = (Number(valueA) || 0) - (Number(valueB) || 0);
    } else {
      comparison = String(valueA ?? "").localeCompare(
        String(valueB ?? ""),
        undefined,
        {
          numeric: true,
          sensitivity: "base",
        },
      );
    }

    return comparison * orderDirection;
  });

  /*
   * Return only the requested page and visible columns.
   */

  const data = filteredRecords
    .slice(start, start + length)
    .map((record) => record.slice(0, 7));

  return {
    draw,
    recordsTotal,
    recordsFiltered,
    data,

    summary,
    filterOptions,

    errors,

    managerCount: managers.length,
    successfulManagerCount,

    generatedAt: new Date().toISOString(),
  };
}

function validateOrganizationBillingCSVDate_(value, label) {
  let normalizedDate = "";

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    normalizedDate = Utilities.formatDate(
      value,
      Session.getScriptTimeZone(),
      "yyyy-MM-dd",
    );
  } else {
    normalizedDate = String(value || "").trim();
  }

  const match = normalizedDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);

  if (!match) {
    throw new Error(`${label} must be a valid date in YYYY-MM-DD format.`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`${label} is not a valid calendar date.`);
  }

  return normalizedDate;
}

function getOrganizationBillingCSVLogSheet_() {
  const spreadsheet = getAdminRegistrySpreadsheet_();

  let sheet = spreadsheet.getSheetByName(ORGANIZATION_BILLING_CSV_LOG_SHEET);

  if (!sheet) {
    sheet = spreadsheet.insertSheet(ORGANIZATION_BILLING_CSV_LOG_SHEET);
  }

  if (sheet.getLastRow() === 0) {
    sheet
      .getRange(1, 1, 1, ORGANIZATION_BILLING_CSV_HEADERS.length)
      .setValues([ORGANIZATION_BILLING_CSV_HEADERS]);

    sheet.setFrozenRows(1);
    SpreadsheetApp.flush();

    return sheet;
  }

  const actualHeaders = sheet
    .getRange(1, 1, 1, ORGANIZATION_BILLING_CSV_HEADERS.length)
    .getDisplayValues()[0]
    .map((value) => String(value || "").trim());

  const headersValid = ORGANIZATION_BILLING_CSV_HEADERS.every(
    (header, index) => actualHeaders[index] === header,
  );

  if (!headersValid) {
    throw new Error(
      `The "${ORGANIZATION_BILLING_CSV_LOG_SHEET}" sheet has an invalid header structure.`,
    );
  }

  return sheet;
}

function findOrganizationBillingCSVOperation_(sheet, operationKey) {
  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return null;
  }

  const values = sheet
    .getRange(2, 1, lastRow - 1, ORGANIZATION_BILLING_CSV_HEADERS.length)
    .getValues();

  for (let index = values.length - 1; index >= 0; index--) {
    if (String(values[index][5] || "").trim() === operationKey) {
      return {
        row: index + 2,
        createdAt: values[index][0],
        exportType: values[index][1],
        startDate: values[index][2],
        endDate: values[index][3],
        reportUrl: values[index][4],
        operationKey: values[index][5],
        status: String(values[index][6] || "")
          .trim()
          .toUpperCase(),
        fileId: String(values[index][7] || "").trim(),
        recordCount: Number(values[index][8]) || 0,
        progressStage: values[index][9],
        updatedAt: values[index][10],
      };
    }
  }

  return null;
}

function reserveOrganizationBillingCSVOperation_(
  operationKey,
  startDate,
  endDate,
) {
  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {
    const sheet = getOrganizationBillingCSVLogSheet_();

    const existing = findOrganizationBillingCSVOperation_(sheet, operationKey);

    if (existing?.status === "COMPLETED" || existing?.status === "PROCESSING") {
      return {
        reserved: false,
        operation: existing,
      };
    }

    const now = new Date();

    const operationValues = [
      now,
      "CSV",
      startDate,
      endDate,
      "",
      operationKey,
      "PROCESSING",
      "",
      0,
      "Starting organization CSV export",
      now,
    ];

    const operationRow = existing ? existing.row : sheet.getLastRow() + 1;

    // One atomic row update instead of multiple individual writes.
    sheet
      .getRange(operationRow, 1, 1, ORGANIZATION_BILLING_CSV_HEADERS.length)
      .setValues([operationValues]);

    SpreadsheetApp.flush();

    return {
      reserved: true,
    };
  } finally {
    lock.releaseLock();
  }
}

function updateOrganizationBillingCSVProgress_(operationKey, stage) {
  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {
    const sheet = getOrganizationBillingCSVLogSheet_();

    const operation = findOrganizationBillingCSVOperation_(sheet, operationKey);

    if (!operation) {
      throw new Error(
        "The organization billing CSV operation could not be found.",
      );
    }

    // Do not allow delayed progress updates to overwrite a
    // completed, retryable, or otherwise inactive operation.
    if (operation.status !== "PROCESSING") {
      return {
        success: false,
        status: operation.status,
        skipped: true,
      };
    }

    const progressStage = String(
      stage || "Processing organization CSV export",
    ).slice(0, 500);

    sheet
      .getRange(operation.row, 10, 1, 2)
      .setValues([[progressStage, new Date()]]);

    SpreadsheetApp.flush();

    return {
      success: true,
      status: "PROCESSING",
    };
  } finally {
    lock.releaseLock();
  }
}

function completeOrganizationBillingCSVOperation_(
  operationKey,
  file,
  recordCount,
) {
  if (!file || typeof file.getId !== "function") {
    throw new Error("A valid organization CSV file is required.");
  }

  const fileId = file.getId();
  const fileUrl = file.getUrl();
  const fileName = file.getName();

  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {
    const sheet = getOrganizationBillingCSVLogSheet_();

    const operation = findOrganizationBillingCSVOperation_(sheet, operationKey);

    if (!operation) {
      throw new Error(
        "The organization billing CSV operation could not be found.",
      );
    }

    // Make repeated completion calls safe for the same file.
    if (operation.status === "COMPLETED") {
      if (operation.fileId !== fileId) {
        throw new Error(
          "This organization CSV operation has already been completed " +
            "with a different file. The existing result was preserved.",
        );
      }

      return {
        success: true,
        status: "COMPLETED",
        operationStatus: "COMPLETED",
        reportType: "CSV",
        reportName: fileName,
        reportUrl: fileUrl,
        url: fileUrl,
        fileId,
        recordCount: operation.recordCount,
        startDate: operation.startDate,
        endDate: operation.endDate,
      };
    }

    // Recovery is allowed to complete a RETRYABLE operation.
    if (operation.status !== "PROCESSING" && operation.status !== "RETRYABLE") {
      throw new Error(
        `Cannot complete an organization CSV operation with status "${operation.status || "blank"}".`,
      );
    }

    const now = new Date();

    // Update all completion fields together.
    sheet
      .getRange(operation.row, 5, 1, 7)
      .setValues([
        [
          fileUrl,
          operationKey,
          "COMPLETED",
          fileId,
          recordCount,
          "CSV export completed",
          now,
        ],
      ]);

    SpreadsheetApp.flush();

    return {
      success: true,
      status: "COMPLETED",
      operationStatus: "COMPLETED",
      reportType: "CSV",
      reportName: fileName,
      reportUrl: fileUrl,
      url: fileUrl,
      fileId,
      recordCount,
      startDate: operation.startDate,
      endDate: operation.endDate,
    };
  } finally {
    lock.releaseLock();
  }
}

function markOrganizationBillingCSVRetryable_(operationKey, error) {
  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {
    const sheet = getOrganizationBillingCSVLogSheet_();

    const operation = findOrganizationBillingCSVOperation_(sheet, operationKey);

    if (!operation || operation.status === "COMPLETED") {
      return;
    }

    // Do not let an old failure handler overwrite an unrelated
    // operation state.
    if (operation.status !== "PROCESSING" && operation.status !== "RETRYABLE") {
      return;
    }

    const message = `Export failed: ${String(error?.message || error).slice(0, 450)}`;

    sheet
      .getRange(operation.row, 7, 1, 5)
      .setValues([
        [
          "RETRYABLE",
          operation.fileId || "",
          operation.recordCount || 0,
          message,
          new Date(),
        ],
      ]);

    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function getVerifiedOrganizationBillingCSVExport_(fileId) {
  const requestedFileId = String(fileId || "").trim();

  if (!requestedFileId) {
    throw new Error("A valid organization CSV file ID is required.");
  }

  const sheet = getOrganizationBillingCSVLogSheet_();
  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    throw new Error("The organization CSV export was not found.");
  }

  const values = sheet
    .getRange(2, 1, lastRow - 1, ORGANIZATION_BILLING_CSV_HEADERS.length)
    .getValues();

  const matchingRow = values.find((row) => {
    return (
      String(row[7] || "").trim() === requestedFileId &&
      String(row[6] || "")
        .trim()
        .toUpperCase() === "COMPLETED"
    );
  });

  if (!matchingRow) {
    throw new Error(
      "The organization CSV export is not a verified completed export.",
    );
  }

  const file = DriveApp.getFileById(requestedFileId);

  if (file.isTrashed()) {
    throw new Error("The organization CSV file is no longer available.");
  }

  if (file.getMimeType() !== MimeType.CSV) {
    throw new Error("The requested file is not a CSV export.");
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
    throw new Error(
      "The organization CSV file does not belong to the organization reports folder.",
    );
  }

  return {
    file,
    startDate: String(matchingRow[2] || ""),
    endDate: String(matchingRow[3] || ""),
    recordCount: Number(matchingRow[8]) || 0,
  };
}

function checkExistingOrganizationBillingCSVExport(
  sessionId,
  signature,
  startDate,
  endDate,
) {
  requireAdminSession_(sessionId, signature);

  const safeStartDate = validateOrganizationBillingCSVDate_(
    startDate,
    "Start date",
  );

  const safeEndDate = validateOrganizationBillingCSVDate_(endDate, "End date");

  if (safeStartDate > safeEndDate) {
    throw new Error("The start date cannot be later than the end date.");
  }

  const expectedName = `Organization_Billing_Records_${safeStartDate}_to_${safeEndDate}.csv`;

  const folder = getOrganizationReportFolder_();
  const files = folder.getFilesByName(expectedName);

  while (files.hasNext()) {
    const file = files.next();

    if (file.isTrashed() || file.getMimeType() !== MimeType.CSV) {
      continue;
    }

    return {
      exists: true,
      report: {
        name: file.getName(),
        link: file.getUrl(),
        fileId: file.getId(),
        startDate: safeStartDate,
        endDate: safeEndDate,
      },
    };
  }

  return {
    exists: false,
  };
}

function saveOrganizationBillingRecordsCSV(
  sessionId,
  signature,
  startDate,
  endDate,
  requestId,
) {
  let operationKey = null;
  let operationReserved = false;

  try {
    // -------------------------------------------------------
    // 1. ADMIN AUTHORIZATION AND INPUT VALIDATION
    // -------------------------------------------------------

    requireAdminSession_(sessionId, signature);

    const safeStartDate = validateOrganizationBillingCSVDate_(
      startDate,
      "Start date",
    );

    const safeEndDate = validateOrganizationBillingCSVDate_(
      endDate,
      "End date",
    );

    if (safeStartDate > safeEndDate) {
      throw new Error("The start date cannot be later than the end date.");
    }

    const stableRequestId = String(requestId || "").trim();

    if (!stableRequestId || stableRequestId.length > 200) {
      throw new Error("A valid organization CSV request ID is required.");
    }

    operationKey = `${String(sessionId)}:${stableRequestId}`;

    // -------------------------------------------------------
    // 2. VALIDATE DESTINATION AND RESERVE OPERATION
    // -------------------------------------------------------

    const folder = getOrganizationReportFolder_();

    const reservation = reserveOrganizationBillingCSVOperation_(
      operationKey,
      safeStartDate,
      safeEndDate,
    );

    if (!reservation.reserved) {
      const existing = reservation.operation;

      if (existing?.status === "COMPLETED") {
        const verified = getVerifiedOrganizationBillingCSVExport_(
          existing.fileId,
        );

        return {
          success: true,
          status: "COMPLETED",
          operationStatus: "COMPLETED",
          reportType: "CSV",
          reportName: verified.file.getName(),
          reportUrl: verified.file.getUrl(),
          url: verified.file.getUrl(),
          fileId: verified.file.getId(),
          recordCount: verified.recordCount,
          startDate: verified.startDate,
          endDate: verified.endDate,
          requestId: stableRequestId,
          reused: true,
        };
      }

      throw new Error(
        "This organization CSV request is already being processed. Please wait before retrying.",
      );
    }

    operationReserved = true;

    const reportProgress = (stage) => {
      updateOrganizationBillingCSVProgress_(operationKey, stage);
    };

    // -------------------------------------------------------
    // 3. LOAD ALL ENABLED MANAGERS
    // -------------------------------------------------------

    reportProgress("Loading all enabled managers");

    const managers = getOrganizationReportManagers_();

    if (!managers.length) {
      throw new Error(
        "No enabled managers were found. The organization CSV cannot be generated.",
      );
    }

    // -------------------------------------------------------
    // 4. READ BILLING RECORDS FROM EVERY MANAGER
    // -------------------------------------------------------

    const allRecords = [];
    const includedManagerIds = new Set();

    managers.forEach((manager, index) => {
      reportProgress(
        `Reading billing records for ${manager.managerName} (${index + 1}/${managers.length})`,
      );

      if (!manager.spreadsheet) {
        throw new Error(
          `The operational spreadsheet for ${manager.managerName} is unavailable.`,
        );
      }

      // The shared export helper throws if Billing Records is missing.
      // Any manager failure blocks the complete organization export.
      const records = getBillingRecordsForExportInternal(
        manager.spreadsheet,
        safeStartDate,
        safeEndDate,
      );

      if (!Array.isArray(records)) {
        throw new Error(
          `Billing records could not be read for ${manager.managerName}.`,
        );
      }

      includedManagerIds.add(String(manager.managerId));

      records.forEach((record) => {
        allRecords.push({
          manager: manager.managerName,
          client: record.client ?? "",
          type: record.type ?? "",
          project: record.project ?? "",
          hours: record.hours ?? 0,
          date: record.date ?? "",
          paymentStatus: record.paymentStatus ?? "",
        });
      });
    });

    // -------------------------------------------------------
    // 5. VERIFY MANAGER COVERAGE
    // -------------------------------------------------------

    const expectedManagerIds = managers.map((manager) =>
      String(manager.managerId || "").trim(),
    );

    const coverageValid =
      includedManagerIds.size === managers.length &&
      expectedManagerIds.every((managerId) =>
        includedManagerIds.has(managerId),
      );

    if (!coverageValid) {
      throw new Error(
        "Organization CSV coverage validation failed. Not every enabled manager was processed.",
      );
    }

    if (!allRecords.length) {
      throw new Error(
        "No billing records were found for the selected date range across all enabled managers.",
      );
    }

    // -------------------------------------------------------
    // 6. BUILD CSV CONTENT
    // -------------------------------------------------------

    reportProgress("Preparing consolidated billing CSV");

    const headers = [
      "Manager",
      "Client",
      "Type",
      "Project",
      "Hours",
      "Date",
      "Billing Status",
    ];

    const escapeCsvValue = (value) => {
      let text = String(value ?? "");

      // Prevent spreadsheet formula execution in text fields.
      if (/^[\s]*[=+\-@]/.test(text)) {
        text = `'${text}`;
      }

      return `"${text.replace(/"/g, '""')}"`;
    };

    const csvRows = [headers.map(escapeCsvValue).join(",")];

    allRecords.forEach((record) => {
      csvRows.push(
        [
          escapeCsvValue(record.manager),
          escapeCsvValue(record.client),
          escapeCsvValue(record.type),
          escapeCsvValue(record.project),
          escapeCsvValue(record.hours, false),
          escapeCsvValue(record.date, false),
          escapeCsvValue(record.paymentStatus),
        ].join(","),
      );
    });

    const csvContent = "\uFEFF" + csvRows.join("\r\n");

    // -------------------------------------------------------
    // 7. CREATE AND VERIFY DRIVE FILE
    // -------------------------------------------------------

    reportProgress("Saving organization billing CSV");

    const fileName = `Organization_Billing_Records_${safeStartDate}_to_${safeEndDate}.csv`;

    const blob = Utilities.newBlob(csvContent, MimeType.CSV, fileName);

    const file = folder.createFile(blob);

    file.setDescription(
      `Organization billing CSV export\n` +
        `Operation Key: ${operationKey}\n` +
        `Date Range: ${safeStartDate} to ${safeEndDate}\n` +
        `Managers: ${managers.length}\n` +
        `Records: ${allRecords.length}`,
    );

    if (
      file.isTrashed() ||
      file.getMimeType() !== MimeType.CSV ||
      file.getSize() <= 0
    ) {
      throw new Error(
        "The organization billing CSV file could not be verified after creation.",
      );
    }

    // -------------------------------------------------------
    // 8. COMPLETE OPERATION LOG
    // -------------------------------------------------------

    reportProgress("Verifying and completing organization CSV export");

    const result = completeOrganizationBillingCSVOperation_(
      operationKey,
      file,
      allRecords.length,
    );

    return {
      ...result,
      requestId: stableRequestId,
      startDate: safeStartDate,
      endDate: safeEndDate,
      managerCount: managers.length,
      includedManagers: managers.map((manager) => ({
        managerId: manager.managerId,
        managerName: manager.managerName,
      })),
    };
  } catch (error) {
    if (operationReserved && operationKey) {
      try {
        const recovered = recoverOrganizationBillingCSVOperation_(operationKey);

        if (recovered) {
          return recovered;
        }

        markOrganizationBillingCSVRetryable_(operationKey, error);
      } catch (recoveryError) {
        console.error(
          "[Organization Billing CSV] Recovery failed:",
          recoveryError,
        );
      }
    }

    console.error("[Organization Billing CSV] Generation failed:", error);

    const wrappedError = new Error(
      `Organization billing CSV export failed: ${error?.message || error}`,
    );

    wrappedError.cause = error;

    throw wrappedError;
  }
}

const escapeCsvValue = (value, protectFormula = true) => {
  let text = String(value ?? "");

  if (protectFormula && /^[\s]*[=+\-@]/.test(text)) {
    text = `'${text}`;
  }

  return `"${text.replace(/"/g, '""')}"`;
};

function recoverOrganizationBillingCSVOperation_(operationKey) {
  const sheet = getOrganizationBillingCSVLogSheet_();

  const operation = findOrganizationBillingCSVOperation_(sheet, operationKey);

  if (!operation) {
    return null;
  }

  if (operation.status === "COMPLETED") {
    const verified = getVerifiedOrganizationBillingCSVExport_(operation.fileId);

    return {
      success: true,
      status: "COMPLETED",
      operationStatus: "COMPLETED",
      reportType: "CSV",
      reportName: verified.file.getName(),
      reportUrl: verified.file.getUrl(),
      url: verified.file.getUrl(),
      fileId: verified.file.getId(),
      recordCount: verified.recordCount,
      startDate: verified.startDate,
      endDate: verified.endDate,
      recovered: true,
    };
  }

  const folder = getOrganizationReportFolder_();
  const files = folder.getFiles();

  while (files.hasNext()) {
    const file = files.next();

    if (
      file.isTrashed() ||
      file.getMimeType() !== MimeType.CSV ||
      file.getSize() <= 0
    ) {
      continue;
    }

    const description = String(file.getDescription() || "");

    if (!description.includes(`Operation Key: ${operationKey}`)) {
      continue;
    }

    const recordCountMatch = description.match(/Records:\s*(\d+)/i);

    if (!recordCountMatch) {
      throw new Error(
        "The recovered organization CSV file has no valid record-count metadata.",
      );
    }

    const recordCount = Number(recordCountMatch[1]);

    const verified = completeOrganizationBillingCSVOperation_(
      operationKey,
      file,
      recordCount,
    );

    return {
      ...verified,
      recovered: true,
    };
  }

  return null;
}

function getOrganizationBillingCSVProgress(sessionId, signature, requestId) {
  requireAdminSession_(sessionId, signature);

  const safeRequestId = String(requestId || "").trim();

  if (!safeRequestId || safeRequestId.length > 200) {
    throw new Error("A valid organization CSV request ID is required.");
  }

  const operationKey = `${String(sessionId)}:${safeRequestId}`;

  const sheet = getOrganizationBillingCSVLogSheet_();

  const operation = findOrganizationBillingCSVOperation_(sheet, operationKey);

  if (!operation) {
    return {
      success: false,
      status: "NOT_FOUND",
      operationStatus: "NOT_FOUND",
      progress: "Organization CSV operation not found.",
    };
  }

  return {
    success: true,
    status: operation.status,
    operationStatus: operation.status,
    progress: operation.progressStage || "Processing organization CSV export",
    reportUrl: operation.reportUrl || "",
    fileId: operation.fileId || "",
    recordCount: operation.recordCount || 0,
    startDate: operation.startDate,
    endDate: operation.endDate,
  };
}

function reconcileOrganizationBillingCSVOperation(
  sessionId,
  signature,
  requestId,
) {
  requireAdminSession_(sessionId, signature);

  const safeRequestId = String(requestId || "").trim();

  if (!safeRequestId || safeRequestId.length > 200) {
    throw new Error("A valid organization CSV request ID is required.");
  }

  const operationKey = `${String(sessionId)}:${safeRequestId}`;

  const recovered = recoverOrganizationBillingCSVOperation_(operationKey);

  if (recovered) {
    return recovered;
  }

  const sheet = getOrganizationBillingCSVLogSheet_();

  const operation = findOrganizationBillingCSVOperation_(sheet, operationKey);

  if (!operation) {
    return {
      success: false,
      status: "NOT_FOUND",
      operationStatus: "NOT_FOUND",
      progress: "Organization CSV operation not found.",
    };
  }

  return {
    success: true,
    status: operation.status,
    operationStatus: operation.status,
    progress:
      operation.progressStage || "Organization CSV operation is being checked.",
  };
}