function getProjects(sessionId, signature, request = {}) {
  const session = requireCapability(sessionId, signature, "clients.view");

  const sheet = getManagerSheetSafeForSession_(session, "Projects");

  if (!sheet) {
    return {
      draw: Number(request.draw) || 0,
      recordsTotal: 0,
      recordsFiltered: 0,
      data: [],
    };
  }

  const lastRow = sheet.getLastRow();

  const values =
    lastRow >= 2
      ? sheet
          .getRange(2, 1, lastRow - 1, 6)
          .getValues()
          .filter((row) => row[0])
      : [];

  const rows = values.map((row) => [
    String(row[0] ?? ""),
    Number(row[1]) || 0,
    String(row[2] ?? ""),
    String(row[3] ?? ""),
    String(row[4] ?? ""),
    row[5] ? formatDateSafe(row[5], "MM/dd/yyyy") : "",
  ]);

  const recordsTotal = rows.length;

  // Search
  const searchValue = String(request.search?.value || "")
    .trim()
    .toLowerCase();

  let filteredRows = rows;

  if (searchValue) {
    filteredRows = rows.filter((row) =>
      row.some((value) =>
        String(value ?? "")
          .toLowerCase()
          .includes(searchValue),
      ),
    );
  }

  const recordsFiltered = filteredRows.length;

  // Visible DataTable column -> project data field.
  const orderFields = [
    null, // #
    0, // Project
    4, // Client
    1, // Hours
    2, // Active This Year
    3, // Active This Month
    5, // Started Date
  ];

  const orderColumn = Number(request.order?.[0]?.column ?? 1);

  const direction =
    String(request.order?.[0]?.dir || "asc").toLowerCase() === "desc" ? -1 : 1;

  const sortIndex = orderFields[orderColumn];

  if (sortIndex !== null && sortIndex !== undefined) {
    filteredRows.sort((a, b) => {
      const valueA = a[sortIndex];
      const valueB = b[sortIndex];

      if (typeof valueA === "number" && typeof valueB === "number") {
        return (valueA - valueB) * direction;
      }

      return (
        String(valueA ?? "").localeCompare(String(valueB ?? "")) * direction
      );
    });
  }

  // Pagination
  const draw = Number(request.draw) || 0;
  const start = Math.max(0, Number(request.start) || 0);
  const length = Math.max(1, Number(request.length) || 10);

  const data = filteredRows.slice(start, start + length);

  return {
    draw,
    recordsTotal,
    recordsFiltered,
    data,
  };
}

function getProjectRankings(sessionId, signature) {
  const session = requireCapability(sessionId, signature, "clients.view");

  // Resolve the authorized manager's workspace before the catch block.
  // Workspace authorization/configuration errors must not be swallowed.
  const sheet = getManagerSheetSafeForSession_(session, "Projects");

  try {
    if (!sheet) {
      throw new Error('Sheet "Projects" not found.');
    }

    const lastRow = sheet.getLastRow();

    if (lastRow < 2) {
      return {
        summary: {
          total: 0,
          activeYear: 0,
          activeMonth: 0,
          newYear: 0,
        },
        topProjects: [],
        recentProjects: [],
        activity: {
          activeYear: 0,
          inactiveYear: 0,
          activeMonth: 0,
          inactiveMonth: 0,
          totalHours: 0,
          averageHours: 0,
        },
        clientSummary: [],
      };
    }

    const values = sheet
      .getRange(2, 1, lastRow - 1, 6)
      .getValues()
      .filter((row) => row[0]);

    const currentDate = new Date();
    const currentYear = currentDate.getFullYear();

    const projects = values.map((row) => ({
      name: String(row[0] || "").trim(),

      hours: Number(row[1]) || 0,

      activeYear: ["yes", "true"].includes(
        String(row[2] || "")
          .trim()
          .toLowerCase(),
      ),

      activeMonth: ["yes", "true"].includes(
        String(row[3] || "")
          .trim()
          .toLowerCase(),
      ),

      client: String(row[4] || "").trim(),

      startedDate: row[5] || "",
    }));

    /*
     * Summary
     *
     * Existing sheet metrics:
     * I3  = Number of Projects
     * I6  = Active Projects This Year
     * I9  = Active Projects This Month
     * I12 = New Projects This Year
     */
    const calculatedTotal = projects.length;

    const calculatedActiveYear = projects.filter(
      (project) => project.activeYear,
    ).length;

    const calculatedActiveMonth = projects.filter(
      (project) => project.activeMonth,
    ).length;

    const calculatedNewYear = projects.filter((project) => {
      return isDateInYear(project.startedDate, currentYear);
    }).length;

    const summary = {
      total:
        sheet.getRange("I3").getValue() !== ""
          ? Number(sheet.getRange("I3").getValue()) || 0
          : calculatedTotal,

      activeYear:
        sheet.getRange("I6").getValue() !== ""
          ? Number(sheet.getRange("I6").getValue()) || 0
          : calculatedActiveYear,

      activeMonth:
        sheet.getRange("I9").getValue() !== ""
          ? Number(sheet.getRange("I9").getValue()) || 0
          : calculatedActiveMonth,

      newYear:
        sheet.getRange("I12").getValue() !== ""
          ? Number(sheet.getRange("I12").getValue()) || 0
          : calculatedNewYear,
    };

    /*
     * Top projects by hours
     */
    const topProjects = [...projects]
      .sort((a, b) => b.hours - a.hours)
      .slice(0, 10)
      .map((project) => ({
        name: project.name,
        client: project.client,
        hours: project.hours,
      }));

    /*
     * Most recently started projects
     */
    const recentProjects = [...projects]
      .filter((project) => isValidDate(project.startedDate))
      .sort((a, b) => {
        return (
          new Date(b.startedDate).getTime() - new Date(a.startedDate).getTime()
        );
      })
      .slice(0, 10)
      .map((project) => ({
        name: project.name,
        client: project.client,
        started: formatProjectDate(project.startedDate),
      }));

    /*
     * Activity
     */
    const activeYear = calculatedActiveYear;
    const activeMonth = calculatedActiveMonth;

    const totalHours = projects.reduce(
      (total, project) => total + project.hours,
      0,
    );

    const averageHours = projects.length > 0 ? totalHours / projects.length : 0;

    const activity = {
      activeYear,
      inactiveYear: projects.length - activeYear,

      activeMonth,
      inactiveMonth: projects.length - activeMonth,

      totalHours,
      averageHours,
    };

    /*
     * Client summary
     */
    const clientMap = {};

    projects.forEach((project) => {
      const client = project.client || "Unassigned";

      if (!clientMap[client]) {
        clientMap[client] = {
          name: client,
          projects: 0,
          hours: 0,
        };
      }

      clientMap[client].projects += 1;
      clientMap[client].hours += project.hours;
    });

    const clientSummary = Object.values(clientMap)
      .sort((a, b) => {
        if (b.projects !== a.projects) {
          return b.projects - a.projects;
        }

        return b.hours - a.hours;
      })
      .slice(0, 10);

    return {
      summary,
      topProjects,
      recentProjects,
      activity,
      clientSummary,
    };
  } catch (err) {
    logResponse(`⚠️ getProjectRankings error: ${err.message}`);

    return null;
  }
}

function syncClientProjects(sessionId, signature) {
  const session = requireCapability(sessionId, signature, "clients.manage");

  const managerSpreadsheet = getManagerSpreadsheetForSession_(session);

  const clientsSheet = managerSpreadsheet.getSheetByName("Client Names");

  const projectsSheet = managerSpreadsheet.getSheetByName("Projects");

  if (!clientsSheet || !projectsSheet) {
    return;
  }

  const lastRow = clientsSheet.getLastRow();

  if (lastRow < 2) {
    return;
  }

  const clientNames = clientsSheet
    .getRange(2, 1, lastRow - 1, 1)
    .getValues()
    .flat()
    .filter(isNonEmptyString);

  const aggregated = [];

  clientNames.forEach((clientName) => {
    try {
      const clientSheet = managerSpreadsheet.getSheetByName(clientName);

      if (!clientSheet) {
        return;
      }

      const lastClientRow = clientSheet.getLastRow();
      const rangeEnd = Math.max(51, lastClientRow);

      // T=20, U=21, V=22, W=23, X=24
      // T = Project
      // U = Total Hours
      // V = Active (This Year)
      // W = Active (This Month)
      // X = Start Date
      const data = clientSheet
        .getRange(`T51:X${rangeEnd}`)
        .getDisplayValues()
        .map((row) =>
          row.map((value) =>
            /^#(N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!)/i.test(
              String(value).trim(),
            )
              ? ""
              : value,
          ),
        );

      const projectMap = {};

      data.forEach(
        ([projectValue, hours, activeYear, activeMonth, startDate]) => {
          if (
            !projectValue ||
            /^#(N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!)/i.test(
              String(projectValue).trim(),
            )
          ) {
            return;
          }

          const projectName = String(projectValue).split(" - ")[0].trim();

          const projectHours = Number(hours) || 0;
          const projActiveYear = String(activeYear || "").trim();
          const projActiveMonth = String(activeMonth || "").trim();

          if (!projectMap[projectName]) {
            projectMap[projectName] = {
              hours: 0,
              activeYear: projActiveYear || "No",
              activeMonth: projActiveMonth || "No",
              startDate: startDate || "",
            };
          }

          projectMap[projectName].hours += projectHours;

          // If any row says Yes, keep it Yes.
          if (projActiveYear === "Yes") {
            projectMap[projectName].activeYear = "Yes";
          }

          if (projActiveMonth === "Yes") {
            projectMap[projectName].activeMonth = "Yes";
          }

          // Keep the earliest non-empty start date.
          if (startDate) {
            const currentStartDate = projectMap[projectName].startDate;

            if (!currentStartDate || startDate < currentStartDate) {
              projectMap[projectName].startDate = startDate;
            }
          }
        },
      );

      Object.entries(projectMap).forEach(([project, obj]) => {
        aggregated.push([
          project,
          obj.hours,
          obj.activeYear,
          obj.activeMonth,
          clientName,
          obj.startDate,
        ]);
      });
    } catch (err) {
      logResponse(`Skipped ${clientName}: ${err}`);
    }
  });

  // Clear existing project data.
  // A = Project, B = Total Hours, C = Active (This Year),
  // D = Active (This Month), E = Client, F = Start Date.
  const maxRows = projectsSheet.getMaxRows();

  if (maxRows >= 2) {
    projectsSheet.getRange(2, 1, maxRows - 1, 6).clearContent();
  }

  // Write new project data.
  if (aggregated.length) {
    projectsSheet.getRange(2, 1, aggregated.length, 6).setValues(aggregated);
  }
}

function isDateInYear(value, year) {
  if (!isValidDate(value)) {
    return false;
  }

  return new Date(value).getFullYear() === year;
}

function formatProjectDate(value) {
  if (!isValidDate(value)) {
    return "";
  }

  return Utilities.formatDate(
    new Date(value),
    Session.getScriptTimeZone(),
    "MM/dd/yyyy",
  );
}

function getTaskOptions(sessionId, signature, clientName) {
  const session = requireCapability(sessionId, signature, "hours.view");

  if (!clientName || !String(clientName).trim()) {
    return [];
  }

  try {
    const workspace = getManagerWorkspaceForSession_(session);
    const managerSS = workspace.spreadsheet;
    const normalizedClient = normalizeText(String(clientName).trim());

    const tasks = new Set();

    // 1. Collect tasks already available on the internal client sheet.
    const clientSheet = managerSS
      .getSheets()
      .find((sheet) => normalizeText(sheet.getName()) === normalizedClient);

    if (clientSheet) {
      const lastRow = clientSheet.getLastRow();

      if (lastRow >= 3) {
        clientSheet
          .getRange(3, 6, lastRow - 2, 1)
          .getDisplayValues()
          .flat()
          .map((task) => String(task || "").trim())
          .filter(Boolean)
          .forEach((task) => tasks.add(task));
      }
    }

    // 2. Look up the client in this manager's External Sheets registry.
    const externalRegistry = managerSS.getSheetByName("External Sheets");

    if (externalRegistry && externalRegistry.getLastRow() >= 2) {
      const registryRows = externalRegistry
        .getRange(2, 1, externalRegistry.getLastRow() - 1, 2)
        .getDisplayValues();

      const matchingRow = registryRows.find((row) => {
        const spreadsheetId = String(row[0] || "").trim();

        const registeredClients = String(row[1] || "")
          .split(",")
          .map((client) => normalizeText(client.trim()))
          .filter(Boolean);

        return spreadsheetId && registeredClients.includes(normalizedClient);
      });

      if (matchingRow) {
        const externalSS = openSpreadsheetById(String(matchingRow[0]).trim());

        // 3. Add project tab names directly from the external workbook.
        getExternalProjectSheets_(externalSS).forEach((sheet) => {
          const task = String(sheet.getName() || "").trim();

          if (task) {
            tasks.add(task);
          }
        });
      }
    }

    // 4. Return the combined task list.
    return [...tasks].sort((a, b) => a.localeCompare(b));
  } catch (err) {
    logResponse(`getTaskOptions error: ${err?.message || String(err)}`);
    throw err;
  }
}

// admin

function getAdminProjectRankings(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();
  const projects = [];
  const errors = [];

  const currentYear = new Date().getFullYear();

  managers.forEach((manager) => {
    try {
      const ss = SpreadsheetApp.openById(manager.spreadsheetId);
      const sheet = ss.getSheetByName("Projects");

      if (!sheet) {
        errors.push({
          managerId: manager.managerId,
          managerName: manager.managerName,
          error: 'Missing "Projects" sheet',
        });
        return;
      }

      const lastRow = sheet.getLastRow();
      if (lastRow < 2) return;

      const rows = sheet.getRange(2, 1, lastRow - 1, 6).getValues();

      rows.forEach((row) => {
        const name = String(row[0] || "").trim();
        if (!name) return;

        const startedDate =
          row[5] instanceof Date && !isNaN(row[5].getTime()) ? row[5] : null;

        projects.push({
          name,
          hours: Number(row[1]) || 0,
          activeYear: ["yes", "true"].includes(
            String(row[2] || "")
              .trim()
              .toLowerCase(),
          ),

          activeMonth: ["yes", "true"].includes(
            String(row[3] || "")
              .trim()
              .toLowerCase(),
          ),
          client: String(row[4] || "").trim(),
          startedDate,
          managerId: manager.managerId,
          managerName: manager.managerName,
        });
      });
    } catch (error) {
      errors.push({
        managerId: manager.managerId,
        managerName: manager.managerName,
        error: error.message || String(error),
      });
    }
  });

  const totalProjects = projects.length;
  const activeYear = projects.filter((item) => item.activeYear).length;
  const activeMonth = projects.filter((item) => item.activeMonth).length;
  const newYear = projects.filter(
    (item) =>
      item.startedDate && item.startedDate.getFullYear() === currentYear,
  ).length;

  const totalHours = projects.reduce((sum, item) => sum + item.hours, 0);

  const topProjects = [...projects]
    .sort((a, b) => b.hours - a.hours)
    .slice(0, 10)
    .map(({ name, client, hours, managerId, managerName }) => ({
      name,
      client,
      hours,
      managerId,
      managerName,
    }));

  const recentProjects = projects
    .filter((item) => item.startedDate)
    .sort((a, b) => b.startedDate - a.startedDate)
    .slice(0, 10)
    .map((item) => ({
      name: item.name,
      client: item.client,
      started: Utilities.formatDate(
        item.startedDate,
        Session.getScriptTimeZone(),
        "MMM d, yyyy",
      ),
      managerId: item.managerId,
      managerName: item.managerName,
    }));

  const clientMap = new Map();

  projects.forEach((project) => {
    const client = project.client.trim();
    if (!client) return;

    const key = client.toLowerCase();

    if (!clientMap.has(key)) {
      clientMap.set(key, {
        client,
        projects: 0,
        hours: 0,
      });
    }

    const item = clientMap.get(key);
    item.projects++;
    item.hours += project.hours;
  });

  const clientSummary = Array.from(clientMap.values())
    .sort((a, b) => {
      return b.projects - a.projects || b.hours - a.hours;
    })
    .slice(0, 10);

  return {
    summary: {
      total: totalProjects,
      activeYear,
      activeMonth,
      newYear,
    },
    topProjects,
    recentProjects,
    activity: {
      activeYear,
      inactiveYear: totalProjects - activeYear,
      activeMonth,
      inactiveMonth: totalProjects - activeMonth,
      totalHours,
      averageHours: totalProjects ? totalHours / totalProjects : 0,
    },
    clientSummary,
    managerCount: managers.length,
    successfulManagerCount: managers.length - errors.length,
    errors,
    generatedAt: new Date().toISOString(),
  };
}

function getAdminProjectDirectoryData(sessionId, signature, request = {}) {
  requireAdminSession_(sessionId, signature);

  const managers = getAdminDashboardManagers_();

  const managerRows = [];
  const errors = [];

  const summary = {
    totalManagers: managers.length,
    totalProjects: 0,
    activeYear: 0,
    activeMonth: 0,
    newProjectsYear: 0,
    totalHours: 0,
    successfulManagerCount: 0,
  };

  managers.forEach((manager) => {
    const managerId = manager.managerId;
    const managerName = manager.managerName || "";

    try {
      if (!manager.spreadsheetId) {
        throw new Error("Operational spreadsheet ID is missing.");
      }

      const spreadsheet = SpreadsheetApp.openById(manager.spreadsheetId);

      const sheet = spreadsheet.getSheetByName("Projects");

      if (!sheet) {
        throw new Error("Projects sheet not found.");
      }

      const spreadsheetTimeZone = spreadsheet.getSpreadsheetTimeZone();

      const currentYear = Utilities.formatDate(
        new Date(),
        spreadsheetTimeZone,
        "yyyy",
      );

      const lastRow = sheet.getLastRow();

      let projects = [];

      if (lastRow >= 2) {
        const data = sheet.getRange(2, 1, lastRow - 1, 6).getValues();

        projects = data.filter((row) => row[0]);
      }

      const managerSummary = {
        managerId,
        managerName,
        totalProjects: projects.length,
        activeYear: 0,
        activeMonth: 0,
        newProjectsYear: 0,
        totalHours: 0,
      };

      projects.forEach((project) => {
        managerSummary.totalHours += Number(project[1]) || 0;

        const activeYear = String(project[2] ?? "")
          .trim()
          .toLowerCase();

        const activeMonth = String(project[3] ?? "")
          .trim()
          .toLowerCase();

        if (activeYear === "yes" || activeYear === "true") {
          managerSummary.activeYear++;
        }

        if (activeMonth === "yes" || activeMonth === "true") {
          managerSummary.activeMonth++;
        }

        const startedDate = project[5];

        if (
          startedDate instanceof Date &&
          !isNaN(startedDate.getTime()) &&
          Utilities.formatDate(startedDate, spreadsheetTimeZone, "yyyy") ===
            currentYear
        ) {
          managerSummary.newProjectsYear++;
        }
      });

      summary.totalProjects += managerSummary.totalProjects;
      summary.activeYear += managerSummary.activeYear;
      summary.activeMonth += managerSummary.activeMonth;
      summary.newProjectsYear += managerSummary.newProjectsYear;
      summary.totalHours += managerSummary.totalHours;
      summary.successfulManagerCount++;

      managerRows.push(managerSummary);
    } catch (error) {
      errors.push({
        managerId,
        managerName,
        message: error.message || String(error),
      });

      // Keep the manager visible even when their spreadsheet
      // cannot be accessed.
      managerRows.push({
        managerId,
        managerName,
        totalProjects: 0,
        activeYear: 0,
        activeMonth: 0,
        newProjectsYear: 0,
        totalHours: 0,
      });
    }
  });

  // DataTables request parameters.
  const draw = Number(request.draw) || 0;
  const start = Math.max(0, Number(request.start) || 0);
  const length = Math.max(1, Number(request.length) || 10);

  const searchValue = String(request.search?.value || "")
    .trim()
    .toLowerCase();

  // Filter manager rows.
  let filteredRows = managerRows;

  if (searchValue) {
    filteredRows = managerRows.filter((manager) => {
      return (
        String(manager.managerName).toLowerCase().includes(searchValue) ||
        String(manager.managerId).toLowerCase().includes(searchValue)
      );
    });
  }

  const recordsTotal = managerRows.length;
  const recordsFiltered = filteredRows.length;

  // Column ordering.
  const orderColumn = Number(request.order?.[0]?.column ?? 0);

  const orderDirection =
    String(request.order?.[0]?.dir || "asc").toLowerCase() === "desc" ? -1 : 1;

  const orderFields = [
    "managerName",
    "totalProjects",
    "activeYear",
    "activeMonth",
    "totalHours",
  ];

  const orderField = orderFields[orderColumn] || "managerName";

  filteredRows.sort((a, b) => {
    const valueA = a[orderField];
    const valueB = b[orderField];

    if (typeof valueA === "number" && typeof valueB === "number") {
      return (valueA - valueB) * orderDirection;
    }

    return (
      String(valueA || "").localeCompare(String(valueB || "")) * orderDirection
    );
  });

  const paginatedRows = filteredRows.slice(start, start + length);

  return {
    draw,
    recordsTotal,
    recordsFiltered,
    data: paginatedRows,
    summary,
    errors,
    generatedAt: new Date().toISOString(),
  };
}

function getAdminManagerProjectDetails(sessionId, signature, managerId) {
  requireAdminSession_(sessionId, signature);

  if (!managerId) {
    throw new Error("Manager ID is required.");
  }

  const managers = getAdminDashboardManagers_();

  const manager = managers.find(
    (item) => String(item.managerId) === String(managerId),
  );

  if (!manager) {
    throw new Error("Manager not found or is not enabled.");
  }

  if (!manager.spreadsheetId) {
    throw new Error("Operational spreadsheet ID is missing.");
  }

  const spreadsheet = SpreadsheetApp.openById(manager.spreadsheetId);

  const sheet = spreadsheet.getSheetByName("Projects");

  if (!sheet) {
    throw new Error("Projects sheet not found.");
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return {
      managerId: manager.managerId,
      managerName: manager.managerName,
      projects: [],
    };
  }

  const data = sheet.getRange(2, 1, lastRow - 1, 6).getValues();

  const projects = data
    .filter((row) => row[0])
    .map((row) => [
      row[0],
      row[1],
      row[2],
      row[3],
      row[4],
      row[5] ? formatDateSafe(row[5], "MM/dd/yyyy") : "",
    ]);

  return {
    managerId: manager.managerId,
    managerName: manager.managerName,
    projects,
  };
}
