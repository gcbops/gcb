function getPerformanceOverview(sessionId, signature) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "hours.view",
  );

  try {
    const analyticsSheet = spreadsheet.getSheetByName("Other Analytics");

    if (!analyticsSheet) {
      throw new Error('Sheet "Other Analytics" was not found.');
    }

    /*
     * Yearly performance data.
     * Headers are on row 4, data starts on row 5.
     */
    const values = analyticsSheet.getRange("A5:N").getValues();

    const yearlyData = values
      .filter((row) => row[0] !== "")
      .map((row) => [
        row[0],
        Number(row[1]) || 0,
        Number(row[2]) || 0,
        Number(row[3]) || 0,
        Number(row[4]) || 0,
        Number(row[5]) || 0,
        Number(row[6]) || 0,
        Number(row[7]) || 0,
        Number(row[8]) || 0,
        Number(row[9]) || 0,
        Number(row[10]) || 0,
        Number(row[11]) || 0,
        Number(row[12]) || 0,
        Number(row[13]) || 0,
      ]);

    /*
     * Current target inputs:
     * P1:Y2
     *
     * Calculated target metrics:
     * P4:Y5
     */
    const targetValues = analyticsSheet.getRange("P1:Y5").getValues();

    const calculatedHeaders = targetValues[3];
    const calculatedData = targetValues[4];

    const getCalculatedValue = (header) => {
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

    /*
     * Task metrics.
     *
     * R8 = Tasks Completed This Month
     * V8 = Tasks Completed This Year
     */
    const tasksCompletedThisMonth = toNumber(
      analyticsSheet.getRange("R8").getValue(),
    );

    const tasksCompletedThisYear = toNumber(
      analyticsSheet.getRange("V8").getValue(),
    );

    return {
      yearlyData,

      target: {
        targetYear: toNumber(analyticsSheet.getRange("P2").getValue()),
        currentMonth: analyticsSheet.getRange("Q2").getValue(),
        monthlyTarget: toNumber(analyticsSheet.getRange("R2").getValue()),
        dailyTarget: toNumber(analyticsSheet.getRange("S2").getValue()),
        workingDays: toNumber(analyticsSheet.getRange("T2").getValue()),

        currentMonthHours: toNumber(analyticsSheet.getRange("U2").getValue()),
        ytdHours: toNumber(analyticsSheet.getRange("V2").getValue()),
        annualTarget: toNumber(analyticsSheet.getRange("W2").getValue()),

        projectedAnnualHours: toNumber(
          analyticsSheet.getRange("X2").getValue(),
        ),

        ytdTarget: toNumber(getCalculatedValue("YTD Target")),
        ytdProgress: toNumber(getCalculatedValue("YTD Progress")),
        annualProgress: toNumber(getCalculatedValue("Annual Progress")),

        projectedAnnualProgress: toNumber(
          getCalculatedValue("Projected Annual Progress"),
        ),

        tasksCompletedThisMonth,
        tasksCompletedThisYear,
      },
    };
  } catch (err) {
    throw new Error(`getPerformanceOverview failed: ${err.message}`);
  }
}

function getCurrentTargetProgress(sessionId, signature) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "hours.view",
  );

  try {
    const sheet = spreadsheet.getSheetByName("Other Analytics");

    if (!sheet) {
      throw new Error('Sheet "Other Analytics" was not found.');
    }

    const values = sheet.getRange("P1:Y5").getValues();

    const inputHeaders = values[0];
    const inputData = values[1];

    const calculatedHeaders = values[3];
    const calculatedData = values[4];

    const getInputValue = (header) => {
      const index = inputHeaders.indexOf(header);
      return index === -1 ? null : inputData[index];
    };

    const getCalculatedValue = (header) => {
      const index = calculatedHeaders.indexOf(header);
      return index === -1 ? null : calculatedData[index];
    };

    const toNumber = (value) => {
      if (value === null || value === "" || value === undefined) {
        return null;
      }

      const number = Number(value);
      return Number.isFinite(number) ? number : null;
    };

    const currentYear = toNumber(getInputValue("Target Year"));
    const currentMonth = getInputValue("Current Month");
    const monthlyTarget = toNumber(getInputValue("Monthly Target"));
    const dailyTarget = toNumber(getInputValue("Daily Target"));
    const workingDays = toNumber(getInputValue("Working Days"));
    const currentMonthHours = toNumber(getInputValue("Current Month Hours"));
    const ytdHours = toNumber(getInputValue("YTD Hours"));
    const annualTarget = toNumber(getInputValue("Annual Target"));

    const projectedAnnualHours = toNumber(
      getInputValue("Projected Annual Hours"),
    );

    const dailyElapsedTarget =
      dailyTarget !== null && workingDays !== null
        ? dailyTarget * workingDays
        : null;

    const dailyProgress =
      currentMonthHours !== null &&
      dailyElapsedTarget !== null &&
      dailyElapsedTarget > 0
        ? currentMonthHours / dailyElapsedTarget
        : null;

    return {
      currentYear,
      currentMonth,
      monthlyTarget,
      dailyTarget,
      workingDays,
      currentMonthHours,
      dailyElapsedTarget,
      dailyProgress,
      ytdHours,
      annualTarget,
      projectedAnnualHours,

      currentMonthTarget: toNumber(getCalculatedValue("Current Month Target")),

      monthlyProgress: toNumber(getCalculatedValue("Current Month Progress")),

      ytdTarget: toNumber(getCalculatedValue("YTD Target")),
      ytdProgress: toNumber(getCalculatedValue("YTD Progress")),
      annualProgress: toNumber(getCalculatedValue("Annual Progress")),

      projectedProgress: toNumber(
        getCalculatedValue("Projected Annual Progress"),
      ),
    };
  } catch (err) {
    throw new Error(err.message || String(err));
  }
}

function updatePerformanceTarget(sessionId, signature, type, value) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "hours.edit",
  );

  try {
    const sheet = spreadsheet.getSheetByName("Other Analytics");

    if (!sheet) {
      throw new Error('Sheet "Other Analytics" was not found.');
    }

    const target = Validation.number(value, "Performance target", {
      min: Number.EPSILON,
    });

    const targetType = Validation.enumValue(type, "performance target type", [
      "daily",
      "monthly",
    ]);

    if (targetType === "monthly") {
      sheet.getRange("R2").setValue(target);
    } else {
      sheet.getRange("S2").setValue(target);
    }

    SpreadsheetApp.flush();

    return {
      success: true,
      targetType,
      value: target,
    };
  } catch (err) {
    throw new Error(err.message || String(err));
  }
}

function getProductivityOverview(sessionId, signature) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "hours.view",
  );

  try {
    const analyticsSheet = spreadsheet.getSheetByName("Other Analytics");

    if (!analyticsSheet) {
      throw new Error('Sheet "Other Analytics" was not found.');
    }

    const values = analyticsSheet.getRange("P1:X2").getValues();

    const headers = values[0];
    const data = values[1];

    const getValue = (header) => {
      const index = headers.indexOf(header);
      return index === -1 ? null : data[index];
    };

    const toNumber = (value) => {
      if (value === null || value === "" || value === undefined) {
        return null;
      }

      const number = Number(value);
      return Number.isFinite(number) ? number : null;
    };

    return {
      targetYear: toNumber(getValue("Target Year")),
      currentMonth: getValue("Current Month"),
      currentMonthHours: toNumber(getValue("Current Month Hours")),
      ytdHours: toNumber(getValue("YTD Hours")),
      projectedAnnualHours: toNumber(getValue("Projected Annual Hours")),

      tasksCompletedThisMonth: toNumber(
        analyticsSheet.getRange("R8").getValue(),
      ),

      tasksCompletedThisYear: toNumber(
        analyticsSheet.getRange("V8").getValue(),
      ),
    };
  } catch (err) {
    throw new Error(err.message || String(err));
  }
}

function getPerformanceSummary(sessionId, signature, yearType) {
  const { spreadsheet } = getManagerWorkspaceForCapability_(
    sessionId,
    signature,
    "hours.view",
  );

  const sheet = spreadsheet.getSheetByName("Other Analytics");

  if (!sheet) {
    throw new Error('Sheet "Other Analytics" was not found.');
  }

  const currentYear = new Date().getFullYear();

  const year =
    yearType === "current"
      ? currentYear
      : yearType === "previous"
        ? currentYear - 1
        : null;

  if (!year) {
    return null;
  }

  const lastColumn = sheet.getLastColumn();
  const lastRow = sheet.getLastRow();

  if (lastColumn < 1 || lastRow < 5) {
    return {
      year,
      percentages: [],
      paidGrowth: 0,
    };
  }

  const headers = sheet
    .getRange(4, 1, 1, lastColumn)
    .getValues()[0]
    .map((header) => String(header).trim());

  const data = sheet.getRange(5, 1, lastRow - 4, lastColumn).getValues();

  const columnMap = {};

  headers.forEach((header, index) => {
    if (header) {
      columnMap[header] = index;
    }
  });

  const requiredMetrics = [
    "Collection Rate",
    "Debt Exposure Rate",
    "Net Hours Yield",
    "% of Lifetime Vol",
  ];

  const requiredColumns = ["Net Yr", ...requiredMetrics, "Paid vs Last Year"];

  const missing = requiredColumns.filter(
    (column) => columnMap[column] === undefined,
  );

  if (missing.length) {
    throw new Error(
      `Missing columns in Other Analytics: ${missing.join(", ")}`,
    );
  }

  const yearRow = data.find((row) => Number(row[columnMap["Net Yr"]]) === year);

  if (!yearRow) {
    return {
      year,
      percentages: [],
      paidGrowth: 0,
    };
  }

  const percentages = requiredMetrics.map((metric) => {
    const value = Number(yearRow[columnMap[metric]]) || 0;
    return [metric, value * 100];
  });

  const paidGrowth =
    (Number(yearRow[columnMap["Paid vs Last Year"]]) || 0) * 100;

  return {
    year,
    percentages,
    paidGrowth,
  };
}

// admin

function getAdminPerformanceSummary(sessionId, signature, yearType) {
  requireAdminSession_(sessionId, signature);

  if (!["current", "previous"].includes(yearType)) {
    throw new Error("Invalid performance year type.");
  }

  const currentYear = new Date().getFullYear();
  const selectedYear = yearType === "current" ? currentYear : currentYear - 1;

  const managers = getAdminDashboardManagers_();

  const totals = {
    hours: 0,
    paid: 0,
    owed: 0,
    net: 0,
    lifetimeHours: 0,
  };

  const errors = [];

  const toNumber = (value) => {
    const number = Number(String(value ?? "").replace(/,/g, ""));
    return Number.isFinite(number) ? number : 0;
  };

  managers.forEach((manager) => {
    try {
      const spreadsheet = openSpreadsheetById(manager.spreadsheetId);
      const sheet = spreadsheet.getSheetByName("Other Analytics");

      if (!sheet) {
        throw new Error('Missing "Other Analytics" sheet.');
      }

      const lastRow = sheet.getLastRow();

      if (lastRow < 5) return;

      // A:F contains yearly performance metrics.
      const rows = sheet.getRange(5, 1, lastRow - 4, 6).getValues();

      rows.forEach((row) => {
        const year = Number(row[0]);

        if (!year) return;

        const hours = toNumber(row[1]);
        const paid = toNumber(row[2]);
        const owed = toNumber(row[3]);
        const net = toNumber(row[4]);

        // Lifetime volume denominator.
        totals.lifetimeHours += hours;

        // Only aggregate the requested year.
        if (year !== selectedYear) return;

        totals.hours += hours;
        totals.paid += paid;
        totals.owed += owed;
        totals.net += net;
      });
    } catch (error) {
      console.error(
        `[Admin Performance] Failed to read ${manager.managerId}:`,
        error,
      );

      errors.push(manager.managerId);
    }
  });

  const percentages = [
    [
      "Collection Rate",
      totals.hours > 0 ? (totals.paid / totals.hours) * 100 : 0,
    ],
    [
      "Debt Exposure Rate",
      totals.hours > 0 ? (totals.owed / totals.hours) * 100 : 0,
    ],
    [
      "Net Hours Yield",
      totals.hours > 0 ? (totals.net / totals.hours) * 100 : 0,
    ],
    [
      "% of Lifetime Vol",
      totals.lifetimeHours > 0
        ? (totals.hours / totals.lifetimeHours) * 100
        : 0,
    ],
  ];

  let paidGrowth = 0;

  if (yearType === "current") {
    const previous = getAdminPerformanceTotals_(managers, currentYear - 1);

    if (previous.paid > 0) {
      paidGrowth = (totals.paid / previous.paid - 1) * 100;
    }
  } else {
    const previous = getAdminPerformanceTotals_(managers, currentYear - 2);

    if (previous.paid > 0) {
      paidGrowth = (totals.paid / previous.paid - 1) * 100;
    }
  }

  console.log(
    `[Admin Performance] ${selectedYear}: ${managers.length - errors.length}/${managers.length} managers loaded. Failed: ${errors.length}.`,
  );

  return {
    year: selectedYear,
    percentages,
    paidGrowth,
    errors,
  };
}

function getAdminPerformanceTotals_(managers, targetYear) {
  const totals = {
    hours: 0,
    paid: 0,
    owed: 0,
    net: 0,
  };

  managers.forEach((manager) => {
    try {
      const spreadsheet = openSpreadsheetById(manager.spreadsheetId);
      const sheet = spreadsheet.getSheetByName("Other Analytics");

      if (!sheet) return;

      const lastRow = sheet.getLastRow();
      if (lastRow < 5) return;

      const rows = sheet.getRange(5, 1, lastRow - 4, 5).getValues();

      rows.forEach((row) => {
        if (Number(row[0]) !== targetYear) return;

        const number = (value) => {
          const parsed = Number(String(value ?? "").replace(/,/g, ""));
          return Number.isFinite(parsed) ? parsed : 0;
        };

        totals.hours += number(row[1]);
        totals.paid += number(row[2]);
        totals.owed += number(row[3]);
        totals.net += number(row[4]);
      });
    } catch (error) {
      console.error(
        `[Admin Performance Growth] Failed: ${manager.managerId}`,
        error,
      );
    }
  });

  return totals;
}