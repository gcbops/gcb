function addUpsellEntry(sessionId, signature, data) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "clients.edit",
  );

  Validation.requireObject(data, "Upsell data");

  const clientName = Validation.requiredString(data.clientName, "Client name", {
    maxLength: 100,
  });

  const screenshot = Validation.optionalString(data.screenshot, "Screenshot", {
    maxLength: 500,
  });

  const upsellHours = Validation.number(data.upsellHours, "Upsell hours", {
    min: Number.EPSILON,
  });

  let totalHours = "";

  if (
    data.totalHours !== "" &&
    data.totalHours !== null &&
    data.totalHours !== undefined
  ) {
    totalHours = Validation.number(data.totalHours, "Orasan hours", {
      min: Number.EPSILON,
    });
  }

  const orasanDate = Validation.optionalString(data.orasanDate, "Orasan date", {
    maxLength: 100,
  });

  const reportedDate = Validation.requiredString(
    data.reportedDate,
    "Reported date",
    { maxLength: 100 },
  );

  const sheet = spreadsheet.getSheetByName("Upsells");

  if (!sheet) {
    throw new Error('Sheet "Upsells" not found.');
  }

  const startRow = 21;
  const values = sheet.getRange(`A${startRow}:A`).getValues().flat();

  const emptyIndex = values.findIndex((value) => !value);

  const nextRow =
    emptyIndex >= 0 ? startRow + emptyIndex : sheet.getLastRow() + 1;

  const rowData = [
    clientName,
    screenshot,
    upsellHours,
    totalHours,
    orasanDate,
    reportedDate,
  ];

  sheet.getRange(nextRow, 1, 1, rowData.length).setValues([rowData]);

  return `Added upsell entry for ${clientName}`;
}

function getUpsellSummary(sessionId, signature) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "clients.view",
  );

  try {
    const sheet = spreadsheet.getSheetByName("Upsells");

    if (!sheet) {
      throw new Error('Sheet "Upsells" not found.');
    }

    const getNumber = (range) => Number(sheet.getRange(range).getValue()) || 0;

    return {
      total: getNumber("A2"),
      today: getNumber("A4"),
      month: getNumber("A6"),
    };
  } catch (err) {
    logResponse(`⚠️ getUpsellSummary error: ${err.message}`);

    return {
      total: 0,
      today: 0,
      month: 0,
    };
  }
}

function getUpsellRecords(sessionId, signature) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "clients.view",
  );

  try {
    const sheet = spreadsheet.getSheetByName("Upsells");

    if (!sheet) {
      throw new Error('Sheet "Upsells" not found.');
    }

    const startRow = 21;
    const lastRow = sheet.getLastRow();

    if (lastRow < startRow) {
      return [];
    }

    const numRows = lastRow - startRow + 1;

    const data = sheet.getRange(startRow, 1, numRows, 6).getValues();

    return data
      .filter((row) => isNonEmptyString(row[0]))
      .map((row) => [
        row[0],
        row[2],
        formatDateSafe(row[4], "MM/dd/yyyy") || row[4],
      ]);
  } catch (err) {
    logResponse(`⚠️ getUpsellRecords error: ${err.message}`);

    return [];
  }
}

function getOpportunitiesCellValue_(row, index) {
  if (Array.isArray(row)) {
    return row[index] ?? "";
  }

  const fields = ["name", "type", "managerName"];

  return row?.[fields[index]] ?? "";
}

function parseOpportunityDate_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return value.getTime();
  }

  const text = String(value ?? "").trim();

  if (!text) return 0;

  // Supports MM/dd/yyyy.
  const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);

  if (match) {
    const [, month, day, year] = match;

    return new Date(Number(year), Number(month) - 1, Number(day)).getTime();
  }

  const timestamp = Date.parse(text);

  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function buildOpportunitiesDataTableResponse_(
  rows,
  request = {},
  options = {},
) {
  const draw = Number(request.draw) || 0;
  const start = Math.max(0, Number(request.start) || 0);

  const requestedLength = Number(request.length) || 10;
  const length =
    requestedLength === -1 ? 100 : Math.min(Math.max(requestedLength, 1), 100);

  const columnCount = options.columnCount || 0;
  const dateColumns = options.dateColumns || [];
  const numericColumns = options.numericColumns || [];

  const recordsTotal = rows.length;

  const search = String(request.search || "")
    .trim()
    .toLowerCase();

  let filteredRows = search
    ? rows.filter((row) => {
        for (let i = 0; i < columnCount; i++) {
          const value = String(
            getOpportunitiesCellValue_(row, i),
          ).toLowerCase();

          if (value.includes(search)) {
            return true;
          }
        }

        return false;
      })
    : rows.slice();

  const recordsFiltered = filteredRows.length;

  const orderColumn = Number(request.orderColumn);
  const orderDirection =
    String(request.orderDirection || "asc").toLowerCase() === "desc" ? -1 : 1;

  if (
    Number.isInteger(orderColumn) &&
    orderColumn >= 0 &&
    orderColumn < columnCount
  ) {
    filteredRows.sort((a, b) => {
      const aValue = getOpportunitiesCellValue_(a, orderColumn);
      const bValue = getOpportunitiesCellValue_(b, orderColumn);

      let comparison = 0;

      if (dateColumns.includes(orderColumn)) {
        comparison =
          parseOpportunityDate_(aValue) - parseOpportunityDate_(bValue);
      } else if (numericColumns.includes(orderColumn)) {
        comparison = (Number(aValue) || 0) - (Number(bValue) || 0);
      } else {
        comparison = String(aValue ?? "").localeCompare(
          String(bValue ?? ""),
          undefined,
          { numeric: true, sensitivity: "base" },
        );
      }

      return comparison * orderDirection;
    });
  }

  return {
    draw,
    recordsTotal,
    recordsFiltered,
    data: filteredRows.slice(start, start + length),
  };
}

function getUpsellRecordsDataTable(sessionId, signature, request) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "clients.view",
  );

  const sheet = spreadsheet.getSheetByName("Upsells");

  if (!sheet) {
    throw new Error('Sheet "Upsells" not found.');
  }

  const startRow = 21;
  const lastRow = sheet.getLastRow();

  if (lastRow < startRow) {
    return buildOpportunitiesDataTableResponse_([], request, {
      columnCount: 3,
      dateColumns: [2],
      numericColumns: [1],
    });
  }

  const values = sheet
    .getRange(startRow, 1, lastRow - startRow + 1, 6)
    .getValues();

  const records = values
    .filter((row) => isNonEmptyString(row[0]))
    .map((row) => [
      String(row[0]).trim(),
      Number(row[2]) || 0,
      formatDateSafe(row[4], "MM/dd/yyyy") || String(row[4] || ""),
    ]);

  return buildOpportunitiesDataTableResponse_(records, request, {
    columnCount: 3,
    dateColumns: [2],
    numericColumns: [1],
  });
}

function getLegacyClients(sessionId, signature) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "clients.view",
  );

  try {
    const sheet = spreadsheet.getSheetByName("Legacy Clients");

    if (!sheet) {
      throw new Error('Sheet "Legacy Clients" not found.');
    }

    const lastRow = sheet.getLastRow();

    if (lastRow < 2) {
      return {
        clients: [],
        total: 0,
        fixed: 0,
        hourly: 0,
        manual: 0,
      };
    }

    const values = sheet.getRange(2, 1, lastRow - 1, 2).getValues();

    const clients = values
      .filter((row) => isNonEmptyString(row[0]))
      .map((row) => ({
        name: String(row[0]).trim(),
        type: String(row[1] || "").trim(),
      }));

    const fixed = clients.filter(
      (client) => client.type.toLowerCase() === "fixed",
    ).length;

    const hourly = clients.filter(
      (client) => client.type.toLowerCase() === "hourly",
    ).length;

    const manual = clients.filter(
      (client) => client.type.toLowerCase() === "manual",
    ).length;

    return {
      clients,
      total: clients.length,
      fixed,
      hourly,
      manual,
    };
  } catch (err) {
    logResponse(`⚠️ getLegacyClients error: ${err.message}`);

    return {
      clients: [],
      total: 0,
      fixed: 0,
      hourly: 0,
      manual: 0,
    };
  }
}

function getLegacyClientsDataTable(sessionId, signature, request) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "clients.view",
  );

  const sheet = spreadsheet.getSheetByName("Legacy Clients");

  if (!sheet) {
    throw new Error('Sheet "Legacy Clients" not found.');
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return buildOpportunitiesDataTableResponse_([], request, {
      columnCount: 2,
    });
  }

  const values = sheet.getRange(2, 1, lastRow - 1, 2).getValues();

  const clients = values
    .filter((row) => isNonEmptyString(row[0]))
    .map((row) => [String(row[0]).trim(), String(row[1] || "").trim()]);

  return buildOpportunitiesDataTableResponse_(clients, request, {
    columnCount: 2,
  });
}

function getLegacyClientsSummary(sessionId, signature) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "clients.view",
  );

  const result = {
    total: 0,
    fixed: 0,
    hourly: 0,
    manual: 0,
  };

  const sheet = spreadsheet.getSheetByName("Legacy Clients");

  if (!sheet) {
    throw new Error('Sheet "Legacy Clients" not found.');
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < 2) return result;

  const values = sheet.getRange(2, 1, lastRow - 1, 2).getValues();

  values.forEach(([name, type]) => {
    if (!isNonEmptyString(name)) return;

    result.total++;

    const normalizedType = String(type || "")
      .trim()
      .toLowerCase();

    if (normalizedType === "fixed") {
      result.fixed++;
    } else if (normalizedType === "hourly") {
      result.hourly++;
    } else if (normalizedType === "manual") {
      result.manual++;
    }
  });

  return result;
}

// admin

function getAdminUpsellSummary(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();

  const summary = {
    total: 0,
    today: 0,
    month: 0,
    managerCount: managers.length,
    successfulManagerCount: 0,
    errors: [],
  };

  managers.forEach((manager) => {
    try {
      const ss = openSpreadsheetById(manager.spreadsheetId);
      const sheet = ss?.getSheetByName("Upsells");

      if (!sheet) {
        throw new Error("Upsells sheet not found.");
      }

      const values = sheet.getRange("A2:A6").getValues().flat();

      summary.total += Number(values[0]) || 0;
      summary.today += Number(values[2]) || 0;
      summary.month += Number(values[4]) || 0;

      summary.successfulManagerCount++;
    } catch (error) {
      summary.errors.push({
        managerId: manager.managerId,
        managerName: manager.managerName,
        error: error.message || String(error),
      });
    }
  });

  return summary;
}

function getAdminUpsellRecords(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();
  const records = [];
  const errors = [];

  managers.forEach((manager) => {
    try {
      const ss = openSpreadsheetById(manager.spreadsheetId);
      const sheet = ss?.getSheetByName("Upsells");

      if (!sheet) {
        throw new Error("Upsells sheet not found.");
      }

      const lastRow = sheet.getLastRow();

      if (lastRow < 21) return;

      const rows = sheet
        .getRange(21, 1, lastRow - 20, 6)
        .getValues()
        .filter((row) => row[0] !== "" && row[0] !== null);

      rows.forEach((row) => {
        records.push([
          row[0],
          row[2],
          formatDateSafe(row[4], "MM/dd/yyyy") || row[4],
          manager.managerId,
          manager.managerName,
        ]);
      });
    } catch (error) {
      errors.push({
        managerId: manager.managerId,
        managerName: manager.managerName,
        error: error.message || String(error),
      });
    }
  });

  return {
    records,
    managerCount: managers.length,
    errors,
    generatedAt: new Date().toISOString(),
  };
}

function getAdminUpsellRecordsDataTable(sessionId, signature, request) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();
  const records = [];

  managers.forEach((manager) => {
    try {
      const ss = openSpreadsheetById(manager.spreadsheetId);
      const sheet = ss?.getSheetByName("Upsells");

      if (!sheet) {
        throw new Error("Upsells sheet not found.");
      }

      const startRow = 21;
      const lastRow = sheet.getLastRow();

      if (lastRow < startRow) return;

      const values = sheet
        .getRange(startRow, 1, lastRow - startRow + 1, 6)
        .getValues();

      values.forEach((row) => {
        if (!isNonEmptyString(row[0])) return;

        records.push([
          String(row[0]).trim(),
          Number(row[2]) || 0,
          formatDateSafe(row[4], "MM/dd/yyyy") || String(row[4] || ""),
          manager.managerName || "",
        ]);
      });
    } catch (error) {
      console.error(
        `[Admin Upsell Records] ${manager.managerId}:`,
        error.message || error,
      );
    }
  });

  return buildOpportunitiesDataTableResponse_(records, request, {
    columnCount: 4,
    dateColumns: [2],
    numericColumns: [1],
  });
}

function getAdminLegacyClientsDataTable(sessionId, signature, request) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();
  const clients = [];

  managers.forEach((manager) => {
    try {
      const ss = openSpreadsheetById(manager.spreadsheetId);
      const sheet = ss?.getSheetByName("Legacy Clients");

      if (!sheet) {
        throw new Error("Legacy Clients sheet not found.");
      }

      const lastRow = sheet.getLastRow();

      if (lastRow < 2) return;

      const values = sheet.getRange(2, 1, lastRow - 1, 2).getValues();

      values.forEach((row) => {
        if (!isNonEmptyString(row[0])) return;

        clients.push([
          String(row[0]).trim(),
          String(row[1] || "").trim(),
          manager.managerName || "",
        ]);
      });
    } catch (error) {
      console.error(
        `[Admin Legacy Clients] ${manager.managerId}:`,
        error.message || error,
      );
    }
  });

  return buildOpportunitiesDataTableResponse_(clients, request, {
    columnCount: 3,
  });
}

function getAdminLegacyClientsSummary(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();

  const result = {
    total: 0,
    fixed: 0,
    hourly: 0,
    manual: 0,
  };

  managers.forEach((manager) => {
    try {
      const ss = openSpreadsheetById(manager.spreadsheetId);
      const sheet = ss?.getSheetByName("Legacy Clients");

      if (!sheet) {
        throw new Error("Legacy Clients sheet not found.");
      }

      const lastRow = sheet.getLastRow();

      if (lastRow < 2) return;

      const values = sheet.getRange(2, 1, lastRow - 1, 2).getValues();

      values.forEach(([name, type]) => {
        if (!isNonEmptyString(name)) return;

        result.total++;

        const normalizedType = String(type || "")
          .trim()
          .toLowerCase();

        if (normalizedType === "fixed") {
          result.fixed++;
        } else if (normalizedType === "hourly") {
          result.hourly++;
        } else if (normalizedType === "manual") {
          result.manual++;
        }
      });
    } catch (error) {
      console.error(
        `[Admin Legacy Summary] ${manager.managerId}:`,
        error.message || error,
      );
    }
  });

  return result;
}

function getAdminLegacyClients(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();

  const result = {
    clients: [],
    total: 0,
    fixed: 0,
    hourly: 0,
    manual: 0,
    managerCount: managers.length,
    successfulManagerCount: 0,
    errors: [],
  };

  managers.forEach((manager) => {
    try {
      const ss = openSpreadsheetById(manager.spreadsheetId);
      const sheet = ss?.getSheetByName("Legacy Clients");

      if (!sheet) {
        throw new Error("Legacy Clients sheet not found.");
      }

      const lastRow = sheet.getLastRow();

      if (lastRow < 2) {
        result.successfulManagerCount++;
        return;
      }

      const rows = sheet
        .getRange(2, 1, lastRow - 1, 2)
        .getValues()
        .filter(([name]) => name !== "" && name !== null);

      rows.forEach(([name, type]) => {
        const normalizedType = String(type || "")
          .trim()
          .toLowerCase();

        result.clients.push({
          name,
          type,
          managerId: manager.managerId,
          managerName: manager.managerName,
        });

        result.total++;

        if (normalizedType.includes("fixed")) {
          result.fixed++;
        } else if (normalizedType.includes("hourly")) {
          result.hourly++;
        } else if (normalizedType.includes("manual")) {
          result.manual++;
        }
      });

      result.successfulManagerCount++;
    } catch (error) {
      result.errors.push({
        managerId: manager.managerId,
        managerName: manager.managerName,
        error: error.message || String(error),
      });
    }
  });

  return result;
}

function getAdminTotalHourlyHours(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();
  let total = 0;

  managers.forEach((manager) => {
    try {
      const ss = openSpreadsheetById(manager.spreadsheetId);
      const sheet = ss?.getSheetByName("Hourly History");

      if (!sheet) {
        throw new Error("Hourly History sheet not found.");
      }

      total += Number(sheet.getRange("B8").getValue()) || 0;
    } catch (error) {
      console.error(
        `[Admin Total Hourly Hours] ${manager.managerId}:`,
        error.message || error,
      );
    }
  });

  return total;
}