const GCB_ADMIN_REGISTRY_PROPERTY = "MANAGER_REGISTRY_SPREADSHEET_ID";

const GCB_ADMIN_SHEETS = {
  AUTHORIZED_USERS: "AUTHORIZED_USERS",
  MANAGERS: "Managers",
  AUDIT_LOG: "Audit_Log",
};

const GCB_ADMIN_AUDIT_HEADERS = [
  "Timestamp",
  "Actor Email",
  "Actor Role",
  "Action",
  "Target Manager ID",
  "Target Email",
  "Resource Type",
  "Resource ID",
  "Outcome",
  "Details",
  "Request ID",
];

/**
 * Validates an authenticated GCB session and requires admin role.
 *
 * The session identity and role are always resolved by the backend.
 * Never accept an email, role, or capability from the frontend here.
 */
function requireAdminSession_(sessionId, signature) {
  const session = requireAuthenticatedUser(sessionId, signature);

  const email = String(session.email || "")
    .trim()
    .toLowerCase();
  const googleSub = String(session.googleSub || "").trim();
  const role = String(session.role || "")
    .trim()
    .toLowerCase();

  if (!email || !googleSub) {
    throw new Error("A valid administrator identity is required.");
  }

  if (role !== "admin") {
    throw new Error("Administrator access is required.");
  }

  return session;
}

/**
 * Returns the central GCB Admin & Manager Registry spreadsheet.
 */
function getAdminRegistrySpreadsheet_() {
  const spreadsheetId = PropertiesService.getScriptProperties().getProperty(
    GCB_ADMIN_REGISTRY_PROPERTY,
  );

  if (!spreadsheetId) {
    throw new Error("MANAGER_REGISTRY_SPREADSHEET_ID is not configured.");
  }

  try {
    return openSpreadsheetById(spreadsheetId);
  } catch (error) {
    console.error(
      "[GCB Admin] Failed to open central registry:",
      error?.message || error,
    );

    throw new Error("The central GCB registry is currently unavailable.");
  }
}

/**
 * Returns enabled manager records from the central registry.
 * Operational spreadsheet IDs are read only from the trusted registry.
 */
function getAdminDashboardManagers_() {
  const registryId = PropertiesService.getScriptProperties().getProperty(
    "MANAGER_REGISTRY_SPREADSHEET_ID",
  );

  if (!registryId) {
    throw new Error("Manager registry spreadsheet ID is not configured.");
  }

  const registrySS = SpreadsheetApp.openById(registryId);
  const managersSheet = registrySS.getSheetByName("Managers");

  if (!managersSheet) {
    throw new Error('The registry is missing the "Managers" sheet.');
  }

  const values = managersSheet.getDataRange().getValues();

  if (values.length < 2) return [];

  const headers = values[0].map((header) => String(header).trim());
  const column = {
    managerId: headers.indexOf("Manager ID"),
    managerName: headers.indexOf("Manager Name"),
    enabled: headers.indexOf("Enabled"),
    spreadsheetId: headers.indexOf("Operational Spreadsheet ID"),
  };

  const missingHeaders = Object.entries(column)
    .filter(([, index]) => index === -1)
    .map(([name]) => name);

  if (missingHeaders.length) {
    throw new Error(
      `Managers sheet is missing required columns: ${missingHeaders.join(", ")}`,
    );
  }

  return values
    .slice(1)
    .filter((row) => {
      const enabled = row[column.enabled];

      return (
        enabled === true || String(enabled).trim().toUpperCase() === "TRUE"
      );
    })
    .map((row) => ({
      managerId: String(row[column.managerId] || "").trim(),
      managerName: String(row[column.managerName] || "").trim(),
      spreadsheetId: String(row[column.spreadsheetId] || "").trim(),
    }))
    .filter(
      (manager) =>
        manager.managerId && manager.managerName && manager.spreadsheetId,
    );
}

function getAdminClientWorkspace_(sessionId, signature, managerId) {
  requireAdminSession_(sessionId, signature);

  const targetId = String(managerId || "").trim();

  if (!targetId) {
    throw new Error("A manager ID is required.");
  }

  const manager = getAdminDashboardManagers_().find(
    (item) => String(item.managerId || "").trim() === targetId,
  );

  if (!manager || !manager.spreadsheetId) {
    throw new Error("Manager not found or unavailable.");
  }

  return {
    manager,
    spreadsheet: openSpreadsheetById(manager.spreadsheetId),
  };
}

/**
 * Returns a required sheet from the central registry.
 */
function getAdminRegistrySheet_(sheetName) {
  const spreadsheet = getAdminRegistrySpreadsheet_();
  const sheet = spreadsheet.getSheetByName(sheetName);

  if (!sheet) {
    throw new Error(`The central registry sheet "${sheetName}" was not found.`);
  }

  return sheet;
}

/**
 * Returns the AUTHORIZED_USERS sheet.
 */
function getAdminAuthorizedUsersSheet_() {
  return getAdminRegistrySheet_(GCB_ADMIN_SHEETS.AUTHORIZED_USERS);
}

/**
 * Returns the Managers sheet.
 */
function getAdminManagersSheet_() {
  return getAdminRegistrySheet_(GCB_ADMIN_SHEETS.MANAGERS);
}

/**
 * Returns the Audit_Log sheet.
 */
function getAdminAuditLogSheet_() {
  return getAdminRegistrySheet_(GCB_ADMIN_SHEETS.AUDIT_LOG);
}

/**
 * Records an administrative action in the central Audit_Log sheet.
 *
 * Call this after releasing any ScriptLock used by the main mutation.
 * This helper obtains its own lock to protect concurrent audit appends.
 */
function recordAdminAuditLog_(session, entry = {}) {
  if (!session?.email || !session?.googleSub) {
    throw new Error(
      "A valid administrator session is required for audit logging.",
    );
  }

  // Resolve the sheet and validate its schema before locking.
  const sheet = getAdminAuditLogSheet_();
  const lastColumn = Math.max(sheet.getLastColumn(), 1);

  const headers = sheet
    .getRange(1, 1, 1, lastColumn)
    .getValues()[0]
    .map((header) => String(header || "").trim());

  const missingHeaders = GCB_ADMIN_AUDIT_HEADERS.filter(
    (header) => !headers.includes(header),
  );

  if (missingHeaders.length) {
    throw new Error(
      `Audit_Log is missing required columns: ${missingHeaders.join(", ")}`,
    );
  }

  // Prepare the row before acquiring the lock.
  const valuesByHeader = {
    Timestamp: new Date(),
    "Actor Email": String(session.email || "")
      .trim()
      .toLowerCase(),
    "Actor Role": String(session.role || "").trim(),
    Action: String(entry.action || "").trim(),
    "Target Manager ID": String(entry.targetManagerId || "").trim(),
    "Target Email": String(entry.targetEmail || "")
      .trim()
      .toLowerCase(),
    "Resource Type": String(entry.resourceType || "").trim(),
    "Resource ID": String(entry.resourceId || "").trim(),
    Outcome: String(entry.outcome || "SUCCESS")
      .trim()
      .toUpperCase(),
    Details: String(entry.details || "")
      .trim()
      .slice(0, 2000),
    "Request ID": String(entry.requestId || "").trim(),
  };

  const row = headers.map((header) => valuesByHeader[header] ?? "");

  // Serialize only the actual append operation.
  const lock = LockService.getScriptLock();

  if (!lock.tryLock(10000)) {
    throw new Error("The admin audit log is busy. Please try again.");
  }

  try {
    sheet.appendRow(row);
    return true;
  } finally {
    lock.releaseLock();
  }
}

/* =========================================================
   ADMIN — READ-ONLY ENDPOINTS
   ========================================================= */

/**
 * Reads a registry sheet and converts its rows into objects
 * using the sheet's header names.
 */
function getAdminRegistryRecords_(
  sheetName,
  requiredHeaders,
  existingSheet = null,
) {
  const sheet = existingSheet || getAdminRegistrySheet_(sheetName);
  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();

  if (lastColumn < 1) {
    throw new Error(`The "${sheetName}" sheet has no headers.`);
  }

  const headers = sheet
    .getRange(1, 1, 1, lastColumn)
    .getValues()[0]
    .map((header) => String(header || "").trim());

  const missingHeaders = requiredHeaders.filter(
    (header) => !headers.includes(header),
  );

  if (missingHeaders.length) {
    throw new Error(
      `"${sheetName}" is missing required columns: ${missingHeaders.join(", ")}`,
    );
  }

  if (lastRow < 2) {
    return [];
  }

  const rows = sheet.getRange(2, 1, lastRow - 1, lastColumn).getValues();

  return rows.flatMap((row, index) => {
    const hasData = row.some((value) => value !== "" && value !== null);

    if (!hasData) return [];

    const record = {};

    headers.forEach((header, columnIndex) => {
      if (header) {
        record[header] = row[columnIndex];
      }
    });

    // Preserve the actual spreadsheet row number.
    record._rowNumber = index + 2;

    return [record];
  });
}

/**
 * Converts spreadsheet values into JSON-safe values.
 */
function serializeAdminValue_(value) {
  if (value instanceof Date) {
    return value.toISOString();
  }

  return value;
}

/**
 * Normalizes a registry Enabled value.
 */
function isAdminRecordEnabled_(value) {
  return (
    value === true ||
    String(value || "")
      .trim()
      .toLowerCase() === "true"
  );
}

/**
 * Returns manager records from the central registry.
 *
 * Does not open or modify manager operational spreadsheets.
 */
function getAdminManagers(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const records = getAdminRegistryRecords_(GCB_ADMIN_SHEETS.MANAGERS, [
    "Manager ID",
    "Manager Name",
    "Login Email",
    "Enabled",
    "Operational Spreadsheet ID",
    "External Sheets Folder ID",
    "Backup Folder ID",
    "Reports Folder ID",
  ]);

  const managers = records.map((record) => ({
    managerId: String(record["Manager ID"] || "").trim(),
    managerName: String(record["Manager Name"] || "").trim(),
    email: String(record["Login Email"] || "")
      .trim()
      .toLowerCase(),
    enabled: isAdminRecordEnabled_(record["Enabled"]),
    spreadsheetId: String(record["Operational Spreadsheet ID"] || "").trim(),
    externalSheetsFolderId: String(
      record["External Sheets Folder ID"] || "",
    ).trim(),
    backupFolderId: String(record["Backup Folder ID"] || "").trim(),
    reportsFolderId: String(record["Reports Folder ID"] || "").trim(),
    notes: String(record["Notes"] || "").trim(),
    createdAt: serializeAdminValue_(record["Created At"] || ""),
    updatedAt: serializeAdminValue_(record["Updated At"] || ""),
    rowNumber: record._rowNumber,
  }));

  return {
    success: true,
    managers,
    total: managers.length,
    enabledCount: managers.filter((manager) => manager.enabled).length,
    disabledCount: managers.filter((manager) => !manager.enabled).length,
  };
}

/**
 * Returns authorized-user records from the central registry.
 *
 * Google Sub is deliberately excluded from the response.
 */
function getAdminAuthorizedUsers(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const records = getAdminRegistryRecords_(GCB_ADMIN_SHEETS.AUTHORIZED_USERS, [
    "Email",
    "Google Sub",
    "Enabled",
    "Role",
    "Capabilities",
    "Notes",
  ]);

  const onlineEmails = getAdminOnlineUserEmails_();

  const users = records.map((record) => {
    const email = String(record["Email"] || "").trim();
    const enabled = isAdminRecordEnabled_(record["Enabled"]);

    return {
      email,
      enabled,
      role: String(record["Role"] || "").trim(),
      capabilities: String(record["Capabilities"] || "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
      notes: String(record["Notes"] || ""),
      online: enabled && onlineEmails.has(email.toLowerCase()),
      rowNumber: record._rowNumber,
    };
  });

  return {
    success: true,
    users,
    total: users.length,
    enabledCount: users.filter((user) => user.enabled).length,
    disabledCount: users.filter((user) => !user.enabled).length,
    onlineCount: users.filter((user) => user.online).length,
    summary: {
      total: users.length,
      enabled: users.filter((user) => user.enabled).length,
      disabled: users.filter((user) => !user.enabled).length,
      online: users.filter((user) => user.online).length,
    },
  };
}

/**
 * Returns audit log records from the central registry.
 *
 * Supported filters:
 * {
 *   actorEmail: "admin@example.com",
 *   action: "UPDATE_MANAGER",
 *   outcome: "SUCCESS",
 *   managerId: "MGR-0001",
 *   targetEmail: "user@example.com",
 *   startDate: "2026-11-01",
 *   endDate: "2026-11-04",
 *   limit: 100
 * }
 */

function getAdminAuditLogs(sessionId, signature, filters = {}) {
  requireAdminSession_(sessionId, signature);

  filters = filters && typeof filters === "object" ? filters : {};

  const draw = Math.max(0, Math.floor(Number(filters.draw) || 0));
  const start = Math.max(0, Math.floor(Number(filters.start) || 0));
  const length = Math.min(
    100,
    Math.max(1, Math.floor(Number(filters.length) || 25)),
  );

  const records = getAdminRegistryRecords_(
    GCB_ADMIN_SHEETS.AUDIT_LOG,
    GCB_ADMIN_AUDIT_HEADERS,
  );

  const recordsTotal = records.length;

  const normalize = (value) =>
    String(value ?? "")
      .trim()
      .toLowerCase();

  const parseFilterDate = (value, endOfDay = false) => {
    if (!value) return null;

    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);

    if (!match) {
      throw new Error("An audit log date filter is invalid.");
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);

    const date = new Date(year, month - 1, day);

    if (
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day
    ) {
      throw new Error("An audit log date filter is invalid.");
    }

    if (endOfDay) {
      date.setHours(23, 59, 59, 999);
    } else {
      date.setHours(0, 0, 0, 0);
    }

    return date;
  };

  const startDate = parseFilterDate(filters.startDate);
  const endDate = parseFilterDate(filters.endDate, true);

  if (startDate && endDate && startDate > endDate) {
    throw new Error("The audit log start date cannot be after the end date.");
  }

  const globalSearch = normalize(filters.search);

  const actorEmailFilter = normalize(filters.actorEmail);
  const actionFilter = normalize(filters.action);
  const outcomeFilter =
    normalize(filters.outcome) === "all" ? "" : normalize(filters.outcome);
  const managerIdFilter = normalize(filters.managerId);
  const targetEmailFilter = normalize(filters.targetEmail);

  let filtered = records.filter((record) => {
    const actorEmail = normalize(record["Actor Email"]);
    const action = normalize(record["Action"]);
    const outcome = normalize(record["Outcome"]);
    const managerId = normalize(record["Target Manager ID"]);
    const targetEmail = normalize(record["Target Email"]);

    if (actorEmailFilter && !actorEmail.includes(actorEmailFilter)) {
      return false;
    }

    if (actionFilter && action !== actionFilter) {
      return false;
    }

    if (outcomeFilter && outcome !== outcomeFilter) {
      return false;
    }

    if (managerIdFilter && managerId !== managerIdFilter) {
      return false;
    }

    if (targetEmailFilter && !targetEmail.includes(targetEmailFilter)) {
      return false;
    }

    const timestamp =
      record["Timestamp"] instanceof Date
        ? record["Timestamp"]
        : new Date(record["Timestamp"]);

    if (startDate || endDate) {
      if (Number.isNaN(timestamp.getTime())) {
        return false;
      }

      if (startDate && timestamp < startDate) {
        return false;
      }

      if (endDate && timestamp > endDate) {
        return false;
      }
    }

    if (globalSearch) {
      const searchableValues = [
        record["Timestamp"],
        record["Actor Email"],
        record["Actor Role"],
        record["Action"],
        record["Target Manager ID"],
        record["Target Email"],
        record["Resource Type"],
        record["Resource ID"],
        record["Outcome"],
        record["Details"],
        record["Request ID"],
      ];

      const matchesSearch = searchableValues.some((value) =>
        normalize(value).includes(globalSearch),
      );

      if (!matchesSearch) {
        return false;
      }
    }

    return true;
  });

  const recordsFiltered = filtered.length;

  // Match the Audit Logs table column order:
  // 0 Timestamp, 1 Administrator, 2 Action,
  // 3 Target, 4 Resource, 5 Outcome, 6 Details.
  const sortableColumns = [
    (record) => {
      const value = record["Timestamp"];
      const timestamp = value instanceof Date ? value : new Date(value);

      return timestamp.getTime() || 0;
    },
    (record) => record["Actor Email"],
    (record) => record["Action"],
    (record) => record["Target Email"] || record["Target Manager ID"],
    (record) =>
      `${record["Resource Type"] || ""} ${record["Resource ID"] || ""}`,
    (record) => record["Outcome"],
    (record) => record["Details"],
  ];

  const orderColumn = Math.floor(Number(filters.orderColumn) || 0);
  const orderDirection =
    String(filters.orderDirection || "desc").toLowerCase() === "asc" ? 1 : -1;

  const getSortValue = sortableColumns[orderColumn] || sortableColumns[0];

  filtered.sort((a, b) => {
    const valueA = getSortValue(a);
    const valueB = getSortValue(b);

    if (typeof valueA === "number" && typeof valueB === "number") {
      return (valueA - valueB) * orderDirection;
    }

    return (
      String(valueA ?? "").localeCompare(String(valueB ?? ""), undefined, {
        numeric: true,
        sensitivity: "base",
      }) * orderDirection
    );
  });

  const data = filtered.slice(start, start + length).map((record) => ({
    timestamp: serializeAdminValue_(record["Timestamp"]),
    actorEmail: String(record["Actor Email"] || "").trim(),
    actorRole: String(record["Actor Role"] || "").trim(),
    action: String(record["Action"] || "").trim(),
    targetManagerId: String(record["Target Manager ID"] || "").trim(),
    targetEmail: String(record["Target Email"] || "").trim(),
    resourceType: String(record["Resource Type"] || "").trim(),
    resourceId: String(record["Resource ID"] || "").trim(),
    outcome: String(record["Outcome"] || "").trim(),
    details: String(record["Details"] || "").trim(),
    requestId: String(record["Request ID"] || "").trim(),
  }));

  return {
    draw,
    recordsTotal,
    recordsFiltered,
    data,
  };
}


/**
 * Returns summary metrics for the Admin dashboard.
 *
 * Counts are based exclusively on central registry records.
 */
function getAdminDashboardData(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const managersResult = getAdminManagers(sessionId, signature);
  const usersResult = getAdminAuthorizedUsers(sessionId, signature);

  const auditResult = getAdminAuditLogs(sessionId, signature, { limit: 10 });

  const roleCounts = {};

  usersResult.users.forEach((user) => {
    const role = user.role || "unassigned";
    roleCounts[role] = (roleCounts[role] || 0) + 1;
  });

  return {
    success: true,

    summary: {
      totalManagers: managersResult.total,
      enabledManagers: managersResult.enabledCount,
      disabledManagers: managersResult.disabledCount,

      totalAuthorizedUsers: usersResult.total,
      enabledAuthorizedUsers: usersResult.enabledCount,
      disabledAuthorizedUsers: usersResult.disabledCount,

      usersByRole: roleCounts,
    },

    recentAuditLogs: auditResult.logs,
  };
}

const GCB_ADMIN_USER_ROLE_OPTIONS = ["admin", "manager", "workforce", "staff"];

const GCB_ADMIN_USER_CAPABILITY_OPTIONS = ["*", "settings.manage"];

function getAdminAuthorizedUserOptions(sessionId, signature) {
  requireAdminSession_(sessionId, signature);

  const records = getAdminRegistryRecords_(GCB_ADMIN_SHEETS.AUTHORIZED_USERS, [
    "Email",
    "Google Sub",
    "Enabled",
    "Role",
    "Capabilities",
    "Notes",
  ]);

  const roles = new Set(GCB_ADMIN_USER_ROLE_OPTIONS);
  const capabilities = new Set(GCB_ADMIN_USER_CAPABILITY_OPTIONS);

  records.forEach((record) => {
    const role = String(record.Role || "").trim();

    if (role) roles.add(role);

    String(record.Capabilities || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .forEach((item) => capabilities.add(item));
  });

  return {
    success: true,
    roles: Array.from(roles).sort(),
    capabilities: Array.from(capabilities).sort(),
  };
}

const GCB_ADMIN_SESSION_PROPERTY_PREFIX = "GCB_SESSION_RECORD_";

function getAdminOnlineUserEmails_() {
  const properties = PropertiesService.getScriptProperties().getProperties();
  const now = Date.now();
  const onlineEmails = new Set();

  Object.entries(properties).forEach(([key, value]) => {
    if (!key.startsWith(GCB_ADMIN_SESSION_PROPERTY_PREFIX)) return;

    try {
      const record = JSON.parse(value);

      if (!record || typeof record !== "object") return;

      const email = String(
        record.email || record.userEmail || record.user?.email || "",
      )
        .trim()
        .toLowerCase();

      const expiresAt = record.expiresAt;
      const expiry =
        typeof expiresAt === "number" ? expiresAt : Date.parse(expiresAt);

      if (email && Number.isFinite(expiry) && expiry > now) {
        onlineEmails.add(email);
      }
    } catch (error) {
      // Ignore malformed session records.
    }
  });

  return onlineEmails;
}

// Allow changing a manager's Enabled status, capabilities, and notes.
// Keep their role as manager.
// Synchronize their Enabled value in both AUTHORIZED_USERS and Managers.
// Update the manager's Updated At timestamp.
// Don't allow promoting an ordinary account to manager through Edit User, because that would bypass Drive provisioning.
// Don't allow demoting a manager through this function, because that needs a coordinated manager deactivation/demotion workflow.
function updateAdminAuthorizedUserInternal_(sessionId, signature, payload) {
  const session = requireAdminSession_(sessionId, signature);

  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid user update.");
  }

  const email = String(payload.email || "")
    .trim()
    .toLowerCase();

  const role = String(payload.role || "")
    .trim()
    .toLowerCase();

  const enabled = payload.enabled === true;
  const notes = String(payload.notes || "").trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("A valid user email is required.");
  }

  if (!role) {
    throw new Error("A role is required.");
  }

  if (notes.length > 1000) {
    throw new Error("Notes cannot exceed 1000 characters.");
  }

  if (!Array.isArray(payload.capabilities)) {
    throw new Error("Capabilities must be a list.");
  }

  const capabilities = [
    ...new Set(
      payload.capabilities
        .map((item) => String(item || "").trim())
        .filter(Boolean),
    ),
  ];

  if (capabilities.includes("*") && capabilities.length > 1) {
    throw new Error(
      'The "*" capability cannot be combined with other capabilities.',
    );
  }

  const options = getAdminAuthorizedUserOptions(sessionId, signature);

  if (!options.roles.includes(role)) {
    throw new Error("Invalid role selected.");
  }

  const invalidCapability = capabilities.find(
    (item) => !options.capabilities.includes(item),
  );

  if (invalidCapability) {
    throw new Error(`Invalid capability selected: ${invalidCapability}`);
  }

  const registrySS = getAdminRegistrySpreadsheet_();

  const sheet = registrySS.getSheetByName(GCB_ADMIN_SHEETS.AUTHORIZED_USERS);

  const managersSheet = registrySS.getSheetByName(GCB_ADMIN_SHEETS.MANAGERS);

  if (!sheet || !managersSheet) {
    throw new Error("The central registry is missing a required sheet.");
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(10000)) {
    throw new Error("User management is busy. Please try again.");
  }

  let previousUser;
  let managerUpdate = null;

  try {
    const values = sheet.getDataRange().getValues();

    if (!values.length) {
      throw new Error("AUTHORIZED_USERS has no header row.");
    }

    const headers = values[0].map((item) => String(item || "").trim());

    const requiredHeaders = [
      "Email",
      "Google Sub",
      "Enabled",
      "Role",
      "Capabilities",
      "Notes",
    ];

    const columns = {};

    requiredHeaders.forEach((header) => {
      const index = headers.indexOf(header);

      if (index === -1) {
        throw new Error(`AUTHORIZED_USERS is missing "${header}".`);
      }

      columns[header] = index;
    });

    const matches = [];

    values.slice(1).forEach((row, index) => {
      const rowEmail = String(row[columns.Email] || "")
        .trim()
        .toLowerCase();

      if (rowEmail === email) {
        matches.push({
          rowNumber: index + 2,
          row,
        });
      }
    });

    if (matches.length !== 1) {
      throw new Error(
        matches.length
          ? "Duplicate email records were found. Resolve them before editing."
          : "User not found.",
      );
    }

    const target = matches[0];
    const row = target.row;

    const currentEnabled = isAdminRecordEnabled_(row[columns.Enabled]);

    const currentRole = String(row[columns.Role] || "")
      .trim()
      .toLowerCase();

    // Manager accounts must be created through the provisioning workflow.
    if (role === "manager" && currentRole !== "manager") {
      throw new Error(
        "Manager accounts must be created through Create User so their workspace can be provisioned.",
      );
    }

    // Prevent manager demotion through ordinary user editing.
    if (currentRole === "manager" && role !== "manager") {
      throw new Error(
        "Manager role changes must be handled through manager account management.",
      );
    }

    // Preserve at least one enabled administrator.
    const removesAdminAccess =
      currentEnabled &&
      currentRole === "admin" &&
      (!enabled || role !== "admin");

    if (removesAdminAccess) {
      const enabledAdmins = values.slice(1).filter(
        (item) =>
          isAdminRecordEnabled_(item[columns.Enabled]) &&
          String(item[columns.Role] || "")
            .trim()
            .toLowerCase() === "admin",
      );

      if (enabledAdmins.length <= 1) {
        throw new Error(
          "The last enabled admin cannot be disabled or demoted.",
        );
      }
    }

    previousUser = {
      email,
      googleSub: String(row[columns["Google Sub"]] || "").trim(),
      enabled: currentEnabled,
      role: currentRole,
      capabilities: String(row[columns.Capabilities] || ""),
      notes: String(row[columns.Notes] || ""),
    };

    // Prepare the authorized user update.
    const updatedRow = row.slice();

    updatedRow[columns.Enabled] = enabled;
    updatedRow[columns.Role] = role;
    updatedRow[columns.Capabilities] = capabilities.join(", ");
    updatedRow[columns.Notes] = notes;

    // If this is an existing manager, also update Managers.Enabled.
    if (currentRole === "manager") {
      const managerValues = managersSheet.getDataRange().getValues();

      if (!managerValues.length) {
        throw new Error("Managers has no header row.");
      }

      const managerHeaders = managerValues[0].map((item) =>
        String(item || "").trim(),
      );

      const managerIdColumn = managerHeaders.indexOf("Manager ID");
      const managerEmailColumn = managerHeaders.indexOf("Login Email");
      const managerEnabledColumn = managerHeaders.indexOf("Enabled");
      const managerUpdatedColumn = managerHeaders.indexOf("Updated At");

      if (
        managerIdColumn === -1 ||
        managerEmailColumn === -1 ||
        managerEnabledColumn === -1 ||
        managerUpdatedColumn === -1
      ) {
        throw new Error(
          "Managers is missing Manager ID, Login Email, Enabled, or Updated At.",
        );
      }

      const managerMatches = [];

      managerValues.slice(1).forEach((managerRow, index) => {
        const managerEmail = String(managerRow[managerEmailColumn] || "")
          .trim()
          .toLowerCase();

        if (managerEmail === email) {
          managerMatches.push({
            rowNumber: index + 2,
            row: managerRow,
          });
        }
      });

      if (managerMatches.length !== 1) {
        throw new Error(
          managerMatches.length
            ? "Duplicate manager records were found. Resolve them before editing."
            : "The manager account has no matching Managers registry record.",
        );
      }

      const managerTarget = managerMatches[0];
      const updatedManagerRow = managerTarget.row.slice();

      const previousManagerEnabled = managerTarget.row[managerEnabledColumn];

      const previousManagerUpdatedAt = managerTarget.row[managerUpdatedColumn];

      updatedManagerRow[managerEnabledColumn] = enabled;
      updatedManagerRow[managerUpdatedColumn] = new Date();

      managerUpdate = {
        sheet: managersSheet,
        rowNumber: managerTarget.rowNumber,
        updatedRow: updatedManagerRow,
        previousRow: managerTarget.row.slice(),
        previousEnabled: previousManagerEnabled,
        previousUpdatedAt: previousManagerUpdatedAt,
        managerId: String(managerTarget.row[managerIdColumn] || ""),
      };
    }

    // Update the manager registry first, then AUTHORIZED_USERS.
    // Update both registries with rollback protection.
    try {
      if (managerUpdate) {
        managerUpdate.sheet
          .getRange(
            managerUpdate.rowNumber,
            1,
            1,
            managerUpdate.updatedRow.length,
          )
          .setValues([managerUpdate.updatedRow]);
      }

      sheet
        .getRange(target.rowNumber, 1, 1, updatedRow.length)
        .setValues([updatedRow]);
    } catch (writeError) {
      // Restore AUTHORIZED_USERS.
      try {
        sheet.getRange(target.rowNumber, 1, 1, row.length).setValues([row]);
      } catch (rollbackError) {
        console.error(
          "[GCB Admin] AUTHORIZED_USERS rollback failed:",
          rollbackError,
        );
      }

      // Restore Managers.
      if (managerUpdate) {
        try {
          managerUpdate.sheet
            .getRange(
              managerUpdate.rowNumber,
              1,
              1,
              managerUpdate.previousRow.length,
            )
            .setValues([managerUpdate.previousRow]);
        } catch (rollbackError) {
          console.error("[GCB Admin] Managers rollback failed:", rollbackError);
        }
      }

      throw writeError;
    }
  } finally {
    lock.releaseLock();
  }

  // Revoke existing sessions when an account is disabled or its role changes.
  const shouldRevokeSessions =
    previousUser.googleSub &&
    ((previousUser.enabled && !enabled) || previousUser.role !== role);

  if (shouldRevokeSessions) {
    const revokedCount = revokeGcbSessionsForGoogleSub_(previousUser.googleSub);

    console.log(`[GCB Admin] Revoked ${revokedCount} sessions for ${email}.`);
  }

  // Audit after releasing the mutation lock.
  let auditWarning = "";

  try {
    recordAdminAuditLog_(session, {
      action: managerUpdate
        ? "UPDATE_MANAGER_ACCESS"
        : "UPDATE_AUTHORIZED_USER",
      targetManagerId: managerUpdate ? managerUpdate.managerId : "",
      targetEmail: email,
      resourceType: "AUTHORIZED_USER",
      resourceId: email,
      outcome: "SUCCESS",
      details: JSON.stringify({
        previous: {
          email: previousUser.email,
          enabled: previousUser.enabled,
          role: previousUser.role,
          capabilities: previousUser.capabilities,
          notes: previousUser.notes,
        },
        updated: {
          email,
          enabled,
          role,
          capabilities,
          notes,
        },
        managerRegistrySynchronized: Boolean(managerUpdate),
      }),
    });
  } catch (error) {
    console.error("[GCB Admin] User update audit failed:", error);

    auditWarning =
      " The user was updated, but the audit entry could not be saved.";
  }

  const result = getAdminAuthorizedUsers(sessionId, signature);

  return {
    success: true,
    message: `User access settings updated.${auditWarning}`,
    data: result,
    auditWarning: Boolean(auditWarning),
  };
}


/**
 * Creates an authorized user in the central AUTHORIZED_USERS registry.
 *
 * New users start with a blank Google Sub.
 * The existing authentication flow binds their Google identity on first login.
 *
 * Manager accounts additionally receive:
 * - Operational Drive folder
 * - External Sheets subfolder
 * - Cloned Manual Sheets spreadsheet
 * - Backup folder
 * - Reports folder
 * - Managers registry record
 *
 * Creation is split into:
 * 1. Reservation under a short ScriptLock.
 * 2. Drive provisioning without a ScriptLock.
 * 3. Registry commit under a short ScriptLock.
 */
function createAdminAuthorizedUserInternal_(
  sessionId,
  signature,
  payload = {},
) {
  const session = requireAdminSession_(sessionId, signature);

  const email = String(payload.email || "")
    .trim()
    .toLowerCase();

  const role = String(payload.role || "")
    .trim()
    .toLowerCase();

  const enabled = payload.enabled !== false;

  const capabilities = Array.isArray(payload.capabilities)
    ? [
        ...new Set(
          payload.capabilities
            .map((item) => String(item || "").trim())
            .filter(Boolean),
        ),
      ]
    : [];

  if (capabilities.includes("*") && capabilities.length > 1) {
    throw new Error(
      'The "*" capability cannot be combined with other capabilities.',
    );
  }

  const availableOptions = getAdminAuthorizedUserOptions(
    sessionId,
    signature,
  );

  const invalidCapability = capabilities.find(
    (item) => !availableOptions.capabilities.includes(item),
  );

  if (invalidCapability) {
    throw new Error(`Invalid capability selected: ${invalidCapability}`);
  }

  const notes = String(payload.notes || "").trim();

  if (notes.length > 1000) {
    throw new Error("Notes cannot exceed 1000 characters.");
  }

  const managerName = String(payload.managerName || "").trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Please provide a valid email address.");
  }

  if (!["admin", "manager", "workforce", "staff"].includes(role)) {
    throw new Error("Invalid user role.");
  }

  if (role === "manager" && !managerName) {
    throw new Error("Manager Name is required for manager accounts.");
  }

  if (managerName.length > 100) {
    throw new Error("Manager Name must not exceed 100 characters.");
  }

  let reservation = null;
  let managerWorkspace = null;
  let result = null;

  // Track resources locally as an additional cleanup safeguard.
  const createdDriveResources = [];

  try {
    // =========================================================
    // PHASE 1: RESERVE EMAIL AND MANAGER ID
    // =========================================================

    reservation = reserveAdminAuthorizedUserCreation_(
      email,
      role,
    );

    // =========================================================
    // PHASE 2: PROVISION DRIVE RESOURCES WITHOUT SCRIPTLOCK
    // =========================================================

    if (role === "manager") {
      const properties = PropertiesService.getScriptProperties();

      const operationalRootId = properties.getProperty(
        "MAIN_SHEETS_FOLDER_ID",
      );

      const backupRootId = properties.getProperty(
        "MAIN_BACKUPS_FOLDER_ID",
      );

      const reportsRootId = properties.getProperty(
        "MAIN_REPORTS_FOLDER_ID",
      );

      const templateId = properties.getProperty(
        "MAIN_SHEET_TEMPLATE_ID",
      );

      if (
        !operationalRootId ||
        !backupRootId ||
        !reportsRootId ||
        !templateId
      ) {
        throw new Error(
          "Manager Drive configuration is incomplete. Check MAIN_SHEETS_FOLDER_ID, MAIN_BACKUPS_FOLDER_ID, MAIN_REPORTS_FOLDER_ID, and MAIN_SHEET_TEMPLATE_ID.",
        );
      }

      // Validate the parent folders and template before creating anything.
      const operationalRoot = DriveApp.getFolderById(
        operationalRootId,
      );

      const backupRoot = DriveApp.getFolderById(backupRootId);

      const reportsRoot = DriveApp.getFolderById(reportsRootId);

      const templateFile = DriveApp.getFileById(templateId);

      if (templateFile.getMimeType() !== MimeType.GOOGLE_SHEETS) {
        throw new Error(
          "MAIN_SHEET_TEMPLATE_ID must reference a Google Sheets spreadsheet.",
        );
      }

      const managerId = reservation.managerId;

      if (!managerId) {
        throw new Error(
          "The manager ID reservation is missing. Please retry account creation.",
        );
      }

      const operationalFolderName =
        `${managerId} — ${managerName.toUpperCase()}`;

      const backupFolderName = `${managerId} — Backups`;

      const reportsFolderName = `${managerId} — Reports`;

      /**
       * Record every newly created resource immediately.
       * If reservation tracking fails, the outer catch will still
       * know about the resource and attempt to clean it up.
       */
      const registerCreatedResource = (resource, type) => {
        const resourceRecord = {
          type,
          id: resource.getId(),
        };

        createdDriveResources.push(resourceRecord);

        trackAdminCreateReservationResource_(
          reservation,
          resourceRecord,
        );

        return resource;
      };

      // Create operational folder.
      const operationalFolder = registerCreatedResource(
        operationalRoot.createFolder(operationalFolderName),
        "folder",
      );

      // Create External Sheets folder.
      const externalFolder = registerCreatedResource(
        operationalFolder.createFolder("External Sheets"),
        "folder",
      );

      // Create backup folder.
      const backupFolder = registerCreatedResource(
        backupRoot.createFolder(backupFolderName),
        "folder",
      );

      // Create reports folder.
      const reportsFolder = registerCreatedResource(
        reportsRoot.createFolder(reportsFolderName),
        "folder",
      );

      // Preserve the existing spreadsheet filename format.
      const spreadsheetName =
        managerName
          .toLowerCase()
          .replace(/\b\w/g, (character) => character.toUpperCase()) +
        " - Manual Sheets";

      // Clone the blank operational template.
      const copiedSpreadsheet = registerCreatedResource(
        templateFile.makeCopy(
          spreadsheetName,
          operationalFolder,
        ),
        "file",
      );

      const spreadsheetId = copiedSpreadsheet.getId();

      // Open and configure the copied spreadsheet.
      const managerSpreadsheet = SpreadsheetApp.openById(
        spreadsheetId,
      );

      const systemSheet = managerSpreadsheet.getSheetByName(
        "Lab 3.0",
      );

      if (!systemSheet) {
        throw new Error(
          'The manager spreadsheet template is missing the "Lab 3.0" sheet.',
        );
      }

      // Preserve the existing creation-date location and format.
      systemSheet
        .getRange("BE15")
        .setValue(new Date())
        .setNumberFormat("m/d/yyyy");

      managerWorkspace = {
        managerId,
        managerName: managerName.toUpperCase(),
        spreadsheetId,
        operationalFolderId: operationalFolder.getId(),
        externalFolderId: externalFolder.getId(),
        backupFolderId: backupFolder.getId(),
        reportsFolderId: reportsFolder.getId(),
      };
    }

    // =========================================================
    // PHASE 3: COMMIT REGISTRY RECORDS UNDER SHORT SCRIPTLOCK
    // =========================================================

    result = commitAdminAuthorizedUserCreation_(
      reservation,
      {
        enabled,
        capabilities,
        notes,
      },
      managerWorkspace,
    );

    // The commit helper removes the reservation after successful writes.
    // Clear local references so the success path cannot clean up resources.
    createdDriveResources.length = 0;
  } catch (error) {
    console.error(
      "Authorized user creation failed:",
      email,
      role,
      error,
    );

    // Release only this operation's reservation.
    if (reservation) {
      try {
        releaseAdminCreateReservation_(reservation);
      } catch (releaseError) {
        console.error(
          "Account-creation reservation release failed:",
          releaseError,
        );
      }
    }

    // Clean up only resources created by this operation.
    // This happens outside the ScriptLock.
    if (createdDriveResources.length) {
      const cleanupFailures = cleanupAdminCreateResources_(
        createdDriveResources.slice().reverse(),
      );

      if (cleanupFailures.length) {
        console.error(
          "Some resources from the failed account creation could not be cleaned up:",
          cleanupFailures,
        );
      }
    }

    throw error;
  }

  // =========================================================
  // AUDIT AFTER REGISTRY COMMIT AND LOCK RELEASE
  // =========================================================

  try {
    recordAdminAuditLog_(session, {
      action:
        role === "manager"
          ? "CREATE_MANAGER"
          : "CREATE_AUTHORIZED_USER",

      targetManagerId:
        role === "manager"
          ? reservation.managerId
          : "",

      targetEmail: email,

      resourceType:
        role === "manager"
          ? "MANAGER"
          : "AUTHORIZED_USER",

      resourceId:
        role === "manager"
          ? reservation.managerId
          : email,

      outcome: "SUCCESS",

      details:
        role === "manager"
          ? `Created manager workspace and account. Operational Spreadsheet: ${managerWorkspace.spreadsheetId}`
          : `Created ${role} account.`,
    });
  } catch (auditError) {
    console.error(
      "Admin audit logging failed:",
      auditError,
    );

    result.warning =
      "The account was created, but the audit log could not be written.";
  }

  return result;
}


/**
 * Public endpoint: update authorized-user access.
 *
 * Records failed attempts without replacing the original error.
 * Successful operations are audited by the internal function.
 */
function updateAdminAuthorizedUser(sessionId, signature, payload) {
  const session = requireAdminSession_(sessionId, signature);

  try {
    return updateAdminAuthorizedUserInternal_(sessionId, signature, payload);
  } catch (error) {
    try {
      recordAdminAuditLog_(session, {
        action: "UPDATE_AUTHORIZED_USER",
        targetEmail: String(payload?.email || "")
          .trim()
          .toLowerCase(),
        resourceType: "AUTHORIZED_USER",
        resourceId: String(payload?.email || "")
          .trim()
          .toLowerCase(),
        outcome: "FAILED",
        requestId: String(payload?.requestId || ""),
        details: `User access update failed: ${String(
          error?.message || error,
        ).slice(0, 1500)}`,
      });
    } catch (auditError) {
      console.error(
        "[GCB Admin] Failed to audit unsuccessful user update:",
        auditError,
      );
    }

    throw error;
  }
}

/**
 * Public endpoint: create authorized user or manager.
 *
 * Records failed attempts, including failed manager provisioning.
 * Successful operations are audited by the internal function.
 */
function createAdminAuthorizedUser(sessionId, signature, payload = {}) {
  const session = requireAdminSession_(sessionId, signature);

  try {
    return createAdminAuthorizedUserInternal_(sessionId, signature, payload);
  } catch (error) {
    const role = String(payload?.role || "")
      .trim()
      .toLowerCase();

    const isManager = role === "manager";

    try {
      recordAdminAuditLog_(session, {
        action: isManager ? "CREATE_MANAGER" : "CREATE_AUTHORIZED_USER",

        targetEmail: String(payload?.email || "")
          .trim()
          .toLowerCase(),

        resourceType: isManager ? "MANAGER" : "AUTHORIZED_USER",

        resourceId: String(payload?.email || "")
          .trim()
          .toLowerCase(),

        outcome: "FAILED",

        requestId: String(payload?.requestId || ""),

        details: `${isManager ? "Manager" : "User"} creation failed: ${String(
          error?.message || error,
        ).slice(0, 1500)}`,
      });
    } catch (auditError) {
      console.error(
        "[GCB Admin] Failed to audit unsuccessful account creation:",
        auditError,
      );
    }

    throw error;
  }
}


/**
 * Temporary reservations for authorized-user creation.
 *
 * Reservations are stored in Script Properties and coordinated
 * with the project-wide ScriptLock.
 */
const ADMIN_CREATE_RESERVATION_PREFIX_ =
  "GCB_ADMIN_CREATE_RESERVATION_";

const ADMIN_CREATE_RESERVATION_TTL_MS_ = 15 * 60 * 1000;


/**
 * Generates a stable property key for a normalized email address.
 */
function getAdminCreateReservationKey_(email) {
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(email || "").trim().toLowerCase(),
    Utilities.Charset.UTF_8,
  );

  const hash = digest
    .map((byte) => ("0" + (byte & 0xff).toString(16)).slice(-2))
    .join("");

  return ADMIN_CREATE_RESERVATION_PREFIX_ + hash;
}


/**
 * Parses a reservation property safely.
 */
function parseAdminCreateReservation_(raw) {
  if (!raw) return null;

  try {
    const reservation = JSON.parse(raw);

    if (
      !reservation ||
      typeof reservation !== "object" ||
      !reservation.token ||
      !reservation.email ||
      !Number.isFinite(Number(reservation.expiresAt)) ||
      !Array.isArray(reservation.resources)
    ) {
      return null;
    }

    return reservation;
  } catch (error) {
    console.error("Invalid account-creation reservation:", error);
    return null;
  }
}


/**
 * Deletes only Drive resources recorded by a reservation.
 *
 * This function must be called outside the ScriptLock.
 */
function cleanupAdminCreateResources_(resources = []) {
  const failures = [];

  resources.forEach((resource) => {
    if (!resource || !resource.id) return;

    try {
      if (resource.type === "folder") {
        DriveApp.getFolderById(resource.id).setTrashed(true);
      } else if (resource.type === "file") {
        DriveApp.getFileById(resource.id).setTrashed(true);
      } else {
        throw new Error("Unknown Drive resource type.");
      }
    } catch (error) {
      failures.push({
        id: resource.id,
        type: resource.type,
        message: error.message,
      });

      console.error(
        "Account-creation Drive cleanup failed:",
        resource.id,
        error,
      );
    }
  });

  return failures;
}


/**
 * Reserves an email address and, for managers, a manager ID.
 *
 * The lock protects duplicate checks and reservation creation only.
 */
function reserveAdminAuthorizedUserCreation_(email, role) {
  const lock = LockService.getScriptLock();
  const properties = PropertiesService.getScriptProperties();

  const reservationKey = getAdminCreateReservationKey_(email);

  let reservation = null;
  let expiredResources = [];
  let operationError = null;

  lock.waitLock(30000);

  try {
    const now = Date.now();
    const existingRaw = properties.getProperty(reservationKey);
    const existingReservation =
      parseAdminCreateReservation_(existingRaw);

    if (
      existingReservation &&
      Number(existingReservation.expiresAt) > now
    ) {
      throw new Error(
        "An account creation for this email address is already in progress. Please wait and try again.",
      );
    }

    // Reclaim an expired reservation for this email.
    if (existingReservation) {
      expiredResources = existingReservation.resources || [];
    }

    if (existingRaw) {
      properties.deleteProperty(reservationKey);
    }

    const usersSheet = getAdminAuthorizedUsersSheet_();
    const usersValues = usersSheet.getDataRange().getValues();

    if (!usersValues.length) {
      throw new Error("AUTHORIZED_USERS does not contain a header row.");
    }

    const userHeaders = usersValues[0].map((header) =>
      String(header || "").trim(),
    );

    const userColumn = {};

    userHeaders.forEach((header, index) => {
      userColumn[header] = index;
    });

    [
      "Email",
      "Google Sub",
      "Enabled",
      "Role",
      "Capabilities",
      "Notes",
    ].forEach((header) => {
      if (userColumn[header] === undefined) {
        throw new Error(
          `AUTHORIZED_USERS is missing the "${header}" column.`,
        );
      }
    });

    const existingUser = usersValues.slice(1).some((row) => {
      return (
        String(row[userColumn.Email] || "")
          .trim()
          .toLowerCase() === email
      );
    });

    if (existingUser) {
      throw new Error("A user with this email address already exists.");
    }

    let managerId = "";

    if (role === "manager") {
      const managersSheet = getAdminManagersSheet_();
      const managerValues = managersSheet.getDataRange().getValues();

      if (!managerValues.length) {
        throw new Error("Managers does not contain a header row.");
      }

      const managerHeaders = managerValues[0].map((header) =>
        String(header || "").trim(),
      );

      const managerColumn = {};

      managerHeaders.forEach((header, index) => {
        managerColumn[header] = index;
      });

      const requiredManagerHeaders = [
        "Manager ID",
        "Manager Name",
        "Login Email",
        "Enabled",
        "Operational Spreadsheet ID",
        "External Sheets Folder ID",
        "Backup Folder ID",
        "Reports Folder ID",
        "Operational Folder ID",
        "Notes",
        "Created At",
        "Updated At",
      ];

      requiredManagerHeaders.forEach((header) => {
        if (managerColumn[header] === undefined) {
          throw new Error(`Managers is missing the "${header}" column.`);
        }
      });

      const existingManager = managerValues.slice(1).some((row) => {
        return (
          String(row[managerColumn["Login Email"]] || "")
            .trim()
            .toLowerCase() === email
        );
      });

      if (existingManager) {
        throw new Error(
          "A manager record with this email address already exists.",
        );
      }

      let highestId = 0;

      managerValues.slice(1).forEach((row) => {
        const currentId = String(
          row[managerColumn["Manager ID"]] || "",
        ).trim();

        const match = currentId.match(/^MGR-(\d+)$/i);

        if (match) {
          highestId = Math.max(highestId, Number(match[1]));
        }
      });

      // Include manager IDs reserved by other active operations.
      const allProperties = properties.getProperties();

      Object.keys(allProperties).forEach((key) => {
        if (!key.startsWith(ADMIN_CREATE_RESERVATION_PREFIX_)) {
          return;
        }

        if (key === reservationKey) return;

        const activeReservation = parseAdminCreateReservation_(
          allProperties[key],
        );

        if (
          !activeReservation ||
          Number(activeReservation.expiresAt) <= now
        ) {
          return;
        }

        const match = String(
          activeReservation.managerId || "",
        ).match(/^MGR-(\d+)$/i);

        if (match) {
          highestId = Math.max(highestId, Number(match[1]));
        }
      });

      managerId = `MGR-${String(highestId + 1).padStart(4, "0")}`;
    }

    reservation = {
      token: Utilities.getUuid(),
      email,
      role,
      managerId,
      createdAt: now,
      expiresAt: now + ADMIN_CREATE_RESERVATION_TTL_MS_,
      resources: [],
    };

    properties.setProperty(
      reservationKey,
      JSON.stringify(reservation),
    );
  } catch (error) {
    operationError = error;
  } finally {
    lock.releaseLock();
  }

  // Never perform Drive operations while holding the ScriptLock.
  if (expiredResources.length) {
    const failures = cleanupAdminCreateResources_(expiredResources);

    if (failures.length) {
      console.error(
        "Some expired reservation resources could not be cleaned up:",
        failures,
      );
    }
  }

  if (operationError) {
    throw operationError;
  }

  return reservation;
}


/**
 * Renews a reservation and records a newly created Drive resource.
 *
 * Throws if the reservation expired, was replaced, or no longer exists.
 */
function trackAdminCreateReservationResource_(
  reservation,
  resource,
) {
  const lock = LockService.getScriptLock();
  const properties = PropertiesService.getScriptProperties();

  const reservationKey = getAdminCreateReservationKey_(
    reservation.email,
  );

  let operationError = null;

  lock.waitLock(30000);

  try {
    const current = parseAdminCreateReservation_(
      properties.getProperty(reservationKey),
    );

    if (
      !current ||
      current.token !== reservation.token ||
      Number(current.expiresAt) <= Date.now()
    ) {
      throw new Error(
        "The account-creation reservation expired or was replaced. The operation cannot continue.",
      );
    }

    current.resources.push({
      type: resource.type,
      id: resource.id,
    });

    current.expiresAt =
      Date.now() + ADMIN_CREATE_RESERVATION_TTL_MS_;

    properties.setProperty(
      reservationKey,
      JSON.stringify(current),
    );

    reservation.expiresAt = current.expiresAt;
    reservation.resources = current.resources;
  } catch (error) {
    operationError = error;
  } finally {
    lock.releaseLock();
  }

  if (operationError) {
    throw operationError;
  }
}


/**
 * Removes a reservation only when its token still matches.
 */
function releaseAdminCreateReservation_(reservation) {
  if (!reservation || !reservation.email || !reservation.token) {
    return;
  }

  const lock = LockService.getScriptLock();
  const properties = PropertiesService.getScriptProperties();

  const reservationKey = getAdminCreateReservationKey_(
    reservation.email,
  );

  lock.waitLock(30000);

  try {
    const current = parseAdminCreateReservation_(
      properties.getProperty(reservationKey),
    );

    if (current && current.token === reservation.token) {
      properties.deleteProperty(reservationKey);
    }
  } finally {
    lock.releaseLock();
  }
}


/**
 * Commits the registry records for a reserved account creation.
 *
 * Drive provisioning must already be complete.
 */
function commitAdminAuthorizedUserCreation_(
  reservation,
  payload,
  managerWorkspace = null,
) {
  const lock = LockService.getScriptLock();
  const properties = PropertiesService.getScriptProperties();

  const reservationKey = getAdminCreateReservationKey_(
    reservation.email,
  );

  const email = reservation.email;
  const role = reservation.role;

  const enabled = payload.enabled !== false;
  const capabilities = Array.isArray(payload.capabilities)
    ? payload.capabilities
    : [];

  const notes = String(payload.notes || "").trim();

  let result = null;
  let operationError = null;

  let usersSheet = null;
  let managersSheet = null;

  let authorizedRowNumber = null;
  let managerRowNumber = null;

  let authorizedRowWritten = false;
  let managerRowWritten = false;

  lock.waitLock(30000);

  try {
    const currentReservation = parseAdminCreateReservation_(
      properties.getProperty(reservationKey),
    );

    if (
      !currentReservation ||
      currentReservation.token !== reservation.token ||
      Number(currentReservation.expiresAt) <= Date.now()
    ) {
      throw new Error(
        "The account-creation reservation expired or was replaced. No registry records were committed.",
      );
    }

    usersSheet = getAdminAuthorizedUsersSheet_();

    const usersValues = usersSheet.getDataRange().getValues();

    if (!usersValues.length) {
      throw new Error("AUTHORIZED_USERS does not contain a header row.");
    }

    const userHeaders = usersValues[0].map((header) =>
      String(header || "").trim(),
    );

    const userColumn = {};

    userHeaders.forEach((header, index) => {
      userColumn[header] = index;
    });

    [
      "Email",
      "Google Sub",
      "Enabled",
      "Role",
      "Capabilities",
      "Notes",
    ].forEach((header) => {
      if (userColumn[header] === undefined) {
        throw new Error(
          `AUTHORIZED_USERS is missing the "${header}" column.`,
        );
      }
    });

    const existingUser = usersValues.slice(1).some((row) => {
      return (
        String(row[userColumn.Email] || "")
          .trim()
          .toLowerCase() === email
      );
    });

    if (existingUser) {
      throw new Error("A user with this email address already exists.");
    }

    const userRow = new Array(userHeaders.length).fill("");

    userRow[userColumn.Email] = email;
    userRow[userColumn["Google Sub"]] = "";
    userRow[userColumn.Enabled] = enabled;
    userRow[userColumn.Role] = role;
    userRow[userColumn.Capabilities] = capabilities.join(",");
    userRow[userColumn.Notes] = notes;

    let managerRow = null;

    if (role === "manager") {
      if (!managerWorkspace || !reservation.managerId) {
        throw new Error(
          "Manager workspace information is missing. No registry records were committed.",
        );
      }

      managersSheet = getAdminManagersSheet_();

      const managerValues = managersSheet.getDataRange().getValues();

      if (!managerValues.length) {
        throw new Error("Managers does not contain a header row.");
      }

      const managerHeaders = managerValues[0].map((header) =>
        String(header || "").trim(),
      );

      const managerColumn = {};

      managerHeaders.forEach((header, index) => {
        managerColumn[header] = index;
      });

      const requiredManagerHeaders = [
        "Manager ID",
        "Manager Name",
        "Login Email",
        "Enabled",
        "Operational Spreadsheet ID",
        "External Sheets Folder ID",
        "Backup Folder ID",
        "Reports Folder ID",
        "Operational Folder ID",
        "Notes",
        "Created At",
        "Updated At",
      ];

      requiredManagerHeaders.forEach((header) => {
        if (managerColumn[header] === undefined) {
          throw new Error(`Managers is missing the "${header}" column.`);
        }
      });

      const existingManager = managerValues.slice(1).some((row) => {
        return (
          String(row[managerColumn["Login Email"]] || "")
            .trim()
            .toLowerCase() === email
        );
      });

      if (existingManager) {
        throw new Error(
          "A manager record with this email address already exists.",
        );
      }

      const managerIdExists = managerValues.slice(1).some((row) => {
        return (
          String(row[managerColumn["Manager ID"]] || "").trim() ===
          reservation.managerId
        );
      });

      if (managerIdExists) {
        throw new Error(
          "The reserved Manager ID is already in use. Please retry account creation.",
        );
      }

      managerRow = new Array(managerHeaders.length).fill("");

      managerRow[managerColumn["Manager ID"]] = reservation.managerId;
      managerRow[managerColumn["Manager Name"]] =
        managerWorkspace.managerName;
      managerRow[managerColumn["Login Email"]] = email;
      managerRow[managerColumn.Enabled] = enabled;
      managerRow[managerColumn["Operational Spreadsheet ID"]] =
        managerWorkspace.spreadsheetId;
      managerRow[managerColumn["External Sheets Folder ID"]] =
        managerWorkspace.externalFolderId;
      managerRow[managerColumn["Backup Folder ID"]] =
        managerWorkspace.backupFolderId;
      managerRow[managerColumn["Reports Folder ID"]] =
        managerWorkspace.reportsFolderId;
      managerRow[managerColumn["Operational Folder ID"]] =
        managerWorkspace.operationalFolderId;
      managerRow[managerColumn.Notes] = notes;
      managerRow[managerColumn["Created At"]] = new Date();
      managerRow[managerColumn["Updated At"]] = new Date();
    }

    // Write the manager record first, then the authorized-user record.
    // The ScriptLock protects these coordinated writes from other
    // code paths that use the same project-wide lock.
    if (managerRow) {
      managerRowNumber = managersSheet.getLastRow() + 1;

      managersSheet
        .getRange(managerRowNumber, 1, 1, managerRow.length)
        .setValues([managerRow]);

      managerRowWritten = true;
    }

    authorizedRowNumber = usersSheet.getLastRow() + 1;

    usersSheet
      .getRange(authorizedRowNumber, 1, 1, userRow.length)
      .setValues([userRow]);

    authorizedRowWritten = true;

    // Clear only this operation's reservation.
    const latestReservation = parseAdminCreateReservation_(
      properties.getProperty(reservationKey),
    );

    if (
      !latestReservation ||
      latestReservation.token !== reservation.token
    ) {
      throw new Error(
        "The account-creation reservation changed during commit.",
      );
    }

    properties.deleteProperty(reservationKey);

    result =
      role === "manager"
        ? {
            success: true,
            message: "Manager account and workspace created successfully.",
            manager: managerWorkspace,
          }
        : {
            success: true,
            message: "User account created successfully.",
          };
  } catch (error) {
    operationError = error;

    // Compensating rollback. Google Sheets does not provide a
    // transaction spanning these two registry writes.
    if (authorizedRowWritten && usersSheet) {
      try {
        usersSheet.deleteRow(authorizedRowNumber);
      } catch (rollbackError) {
        console.error(
          "Authorized user registry rollback failed:",
          rollbackError,
        );
      }
    }

    if (managerRowWritten && managersSheet) {
      try {
        managersSheet.deleteRow(managerRowNumber);
      } catch (rollbackError) {
        console.error("Manager registry rollback failed:", rollbackError);
      }
    }
  } finally {
    lock.releaseLock();
  }

  if (operationError) {
    throw operationError;
  }

  return result;
}

/**
 * Normalizes the Enabled value specifically for organization reports.
 *
 * Supports common Google Sheets checkbox and text representations.
 * Does not change the existing admin registry helper behavior.
 */
function isOrganizationReportManagerEnabled_(value) {
  if (value === true || value === 1) {
    return true;
  }

  return ["true", "1", "yes"].includes(
    String(value || "")
      .trim()
      .toLowerCase(),
  );
}

/**
 * Retrieves and validates every enabled manager for organization-wide
 * report generation.
 *
 * Strict completeness policy:
 * - Every enabled registry record must contain the required information.
 * - Every enabled manager's operational spreadsheet must be accessible.
 * - Duplicate manager IDs and operational spreadsheet IDs are rejected.
 * - Any validation or spreadsheet access failure blocks report generation.
 *
 * This helper is intentionally separate from getAdminDashboardManagers_().
 */
function getOrganizationReportManagers_() {
  const requiredHeaders = [
    "Manager ID",
    "Manager Name",
    "Enabled",
    "Operational Spreadsheet ID",
  ];

  const records = getAdminRegistryRecords_("Managers", requiredHeaders);

  const enabledRecords = records.filter((record) =>
    isOrganizationReportManagerEnabled_(record["Enabled"]),
  );

  if (!enabledRecords.length) {
    throw new Error(
      "Organization report generation cannot proceed because there are no enabled managers in the registry.",
    );
  }

  const errors = [];
  const managerIds = new Set();
  const spreadsheetIds = new Set();

  const validatedManagers = [];

  // First pass: validate every enabled registry record.
  enabledRecords.forEach((record) => {
    const rowNumber = record._rowNumber;

    const managerId = String(record["Manager ID"] || "").trim();
    const managerName = String(record["Manager Name"] || "").trim();
    const spreadsheetId = String(
      record["Operational Spreadsheet ID"] || "",
    ).trim();

    const managerLabel =
      managerName || managerId || `Registry row ${rowNumber}`;

    const missingFields = [];

    if (!managerId) missingFields.push("Manager ID");
    if (!managerName) missingFields.push("Manager Name");
    if (!spreadsheetId) {
      missingFields.push("Operational Spreadsheet ID");
    }

    if (missingFields.length) {
      errors.push(
        `${managerLabel} (row ${rowNumber}): missing ${missingFields.join(", ")}.`,
      );

      return;
    }

    if (managerIds.has(managerId)) {
      errors.push(
        `${managerLabel} (row ${rowNumber}): duplicate Manager ID "${managerId}".`,
      );

      return;
    }

    if (spreadsheetIds.has(spreadsheetId)) {
      errors.push(
        `${managerLabel} (row ${rowNumber}): duplicate Operational Spreadsheet ID.`,
      );

      return;
    }

    managerIds.add(managerId);
    spreadsheetIds.add(spreadsheetId);

    validatedManagers.push({
      managerId,
      managerName,
      spreadsheetId,
      registryRow: rowNumber,
    });
  });

  // Do not attempt spreadsheet processing if registry validation failed.
  if (errors.length) {
    throw new Error(
      "Organization report generation blocked. The manager registry contains incomplete or invalid enabled records:\n\n" +
        errors.map((error) => `• ${error}`).join("\n"),
    );
  }

  // Second pass: verify that every enabled manager spreadsheet is accessible.
  const managers = [];

  validatedManagers.forEach((manager) => {
    try {
      const spreadsheet = openSpreadsheetById(manager.spreadsheetId);

      if (!spreadsheet) {
        throw new Error("Spreadsheet could not be opened.");
      }

      managers.push({
        ...manager,
        spreadsheet,
      });
    } catch (error) {
      errors.push(
        `${manager.managerName} (${manager.managerId}): unable to open operational spreadsheet. ${error.message || error}`,
      );
    }
  });

  if (errors.length) {
    throw new Error(
      "Organization report generation blocked. Not all enabled managers could be accessed:\n\n" +
        errors.map((error) => `• ${error}`).join("\n"),
    );
  }

  // Defensive completeness check.
  if (managers.length !== enabledRecords.length) {
    throw new Error(
      "Organization report generation blocked because the number of accessible managers does not match the number of enabled registry records.",
    );
  }

  return managers;
}

/**
 * Retrieves administrative audit history.
 *
 * Admin-only.
 * Returns newest records first.
 */
function getAdminAuditLogHistory(sessionId, signature, limit = 300) {
  requireRole(sessionId, signature, "admin");

  const maxRecords = Math.min(
    500,
    Math.max(1, Math.floor(Number(limit) || 300)),
  );

  const sheet = getAdminAuditLogSheet_();

  const lastRow = sheet.getLastRow();
  const lastColumn = sheet.getLastColumn();

  if (lastRow < 2 || lastColumn < 1) {
    return {
      success: true,
      logs: [],
      total: 0,
      limit: maxRecords,
    };
  }

  const headers = sheet
    .getRange(1, 1, 1, lastColumn)
    .getValues()[0]
    .map((header) => String(header || "").trim());

  const missingHeaders = GCB_ADMIN_AUDIT_HEADERS.filter(
    (header) => !headers.includes(header),
  );

  if (missingHeaders.length) {
    throw new Error(
      `Audit_Log is missing required columns: ${missingHeaders.join(", ")}`,
    );
  }

  const columns = {};

  headers.forEach((header, index) => {
    columns[header] = index;
  });

  const availableRecords = lastRow - 1;
  const recordsToRead = Math.min(availableRecords, maxRecords);
  const startRow = lastRow - recordsToRead + 1;

  const values = sheet
    .getRange(startRow, 1, recordsToRead, lastColumn)
    .getValues()
    .reverse();

  const logs = values.map((row) => {
    const timestamp = row[columns["Timestamp"]];

    return {
      timestamp:
        timestamp instanceof Date
          ? timestamp.toISOString()
          : String(timestamp || ""),

      actorEmail: String(row[columns["Actor Email"]] || ""),
      actorRole: String(row[columns["Actor Role"]] || ""),

      action: String(row[columns.Action] || ""),

      targetManagerId: String(row[columns["Target Manager ID"]] || ""),

      targetEmail: String(row[columns["Target Email"]] || ""),

      resourceType: String(row[columns["Resource Type"]] || ""),

      resourceId: String(row[columns["Resource ID"]] || ""),

      outcome: String(row[columns.Outcome] || "UNKNOWN").toUpperCase(),

      details: String(row[columns.Details] || ""),

      requestId: String(row[columns["Request ID"]] || ""),
    };
  });

  return {
    success: true,
    logs,
    total: availableRecords,
    limit: maxRecords,
    truncated: availableRecords > recordsToRead,
  };
}

const GCB_ACCOUNT_DELETION_CONFIG = {
  OTP_EXPIRY_MS: 5 * 60 * 1000,
  OTP_MAX_ATTEMPTS: 5,
  OTP_MAX_REQUESTS: 3,
  OTP_REQUEST_WINDOW_MS: 15 * 60 * 1000,
  DELETION_TOKEN_EXPIRY_MS: 5 * 60 * 1000,
  PROPERTY_PREFIX: "GCB_ACCOUNT_DELETION_",
  AUTHORIZED_USER_HEADERS: ["Email", "Google Sub", "Enabled", "Role"],
  MANAGER_HEADERS: ["Manager ID", "Login Email", "Enabled", "Updated At"],
};

/**
 * Creates a SHA-256 hash.
 */
function hashAdminDeletionValue_(value) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(value),
    Utilities.Charset.UTF_8,
  );

  return bytes
    .map((byte) => {
      const unsignedByte = byte < 0 ? byte + 256 : byte;
      return unsignedByte.toString(16).padStart(2, "0");
    })
    .join("");
}

/**
 * Generates an OTP using the random UUID source provided by Apps Script.
 * The UUID is not stored or sent to the user.
 */
function generateAdminDeletionOTP_() {
  const uuid = Utilities.getUuid().replace(/-/g, "");
  const number = parseInt(uuid.substring(0, 8), 16);

  return String(number % 100000000).padStart(8, "0");
}

/**
 * Generates a high-entropy deletion authorization token.
 */
function generateAdminDeletionToken_() {
  return (
    Utilities.getUuid().replace(/-/g, "") +
    Utilities.getUuid().replace(/-/g, "")
  );
}

/**
 * Returns the state property key for an administrator.
 */
function getAdminDeletionStateKey_(googleSub) {
  const identityHash = hashAdminDeletionValue_(googleSub);

  return GCB_ACCOUNT_DELETION_CONFIG.PROPERTY_PREFIX + identityHash;
}

/**
 * Safely reads temporary deletion state.
 */
function getAdminDeletionState_(googleSub) {
  const properties = PropertiesService.getScriptProperties();
  const key = getAdminDeletionStateKey_(googleSub);
  const raw = properties.getProperty(key);

  if (!raw) return null;

  try {
    return JSON.parse(raw);
  } catch (error) {
    properties.deleteProperty(key);
    return null;
  }
}

/**
 * Safely saves temporary deletion state.
 */
function saveAdminDeletionState_(googleSub, state) {
  PropertiesService.getScriptProperties().setProperty(
    getAdminDeletionStateKey_(googleSub),
    JSON.stringify(state),
  );
}

/**
 * Converts common spreadsheet boolean values to a boolean.
 */
function isAdminDeletionEnabled_(value) {
  return value === true || String(value).trim().toLowerCase() === "true";
}

/**
 * Returns a normalized email.
 */
function normalizeAdminDeletionEmail_(email) {
  return String(email || "")
    .trim()
    .toLowerCase();
}

/**
 * Adds an audit record without allowing audit failures to replace
 * the actual operation result.
 */
function safeAdminDeletionAudit_(session, entry) {
  try {
    recordAdminAuditLog_(session, entry);
    return null;
  } catch (error) {
    console.error("[AccountDeletion] Audit failure:", error.message);

    return error.message;
  }
}

/**
 * Returns a column index using a sheet header name.
 */
function getAdminDeletionColumnIndex_(sheet, headerName) {
  const lastColumn = sheet.getLastColumn();

  if (!lastColumn) {
    throw new Error("The registry sheet has no headers.");
  }

  const headers = sheet.getRange(1, 1, 1, lastColumn).getDisplayValues()[0];

  const index = headers.findIndex(
    (header) => String(header).trim() === headerName,
  );

  if (index === -1) {
    throw new Error(`Required column "${headerName}" was not found.`);
  }

  return index + 1;
}

/**
 * Requests an account-deletion OTP.
 *
 * OTP is sent to the authenticated administrator's email.
 * A new request invalidates any previously issued OTP.
 */
function requestAdminAccountDeletionOTP(sessionId, signature, targetEmail) {
  let session = null;
  let normalizedTargetEmail = normalizeAdminDeletionEmail_(targetEmail);

  try {
    session = requireAdminSession_(sessionId, signature);

    const adminEmail = normalizeAdminDeletionEmail_(session.email);
    const securityEmail = getAccountDeletionSecurityEmail_();
    const googleSub = String(session.googleSub || "").trim();

    if (!normalizedTargetEmail) {
      throw new Error("A target account email is required.");
    }

    if (normalizedTargetEmail === adminEmail) {
      throw new Error("You cannot delete your own administrator account.");
    }

    const lock = LockService.getScriptLock();

    if (!lock.tryLock(10000)) {
      throw new Error(
        "The account deletion service is busy. Please try again.",
      );
    }

    let otp;
    let state;

    try {
      const now = Date.now();
      const existing = getAdminDeletionState_(googleSub);

      let requestWindowStart = existing
        ? Number(existing.requestWindowStart || 0)
        : 0;

      let requestCount = existing ? Number(existing.requestCount || 0) : 0;

      if (
        !requestWindowStart ||
        now - requestWindowStart >=
          GCB_ACCOUNT_DELETION_CONFIG.OTP_REQUEST_WINDOW_MS
      ) {
        requestWindowStart = now;
        requestCount = 0;
      }

      if (requestCount >= GCB_ACCOUNT_DELETION_CONFIG.OTP_MAX_REQUESTS) {
        throw new Error(
          "You have reached the OTP request limit. Please try again later.",
        );
      }

      otp = generateAdminDeletionOTP_();

      const salt = Utilities.getUuid();

      state = {
        targetEmail: normalizedTargetEmail,
        adminEmail: adminEmail,
        sessionHash: hashAdminDeletionValue_(String(sessionId)),
        salt: salt,

        otpHash: hashAdminDeletionValue_(
          salt + "|" + otp + "|" + googleSub + "|" + normalizedTargetEmail,
        ),

        otpExpiresAt: now + GCB_ACCOUNT_DELETION_CONFIG.OTP_EXPIRY_MS,

        attempts: 0,

        requestWindowStart: requestWindowStart,
        requestCount: requestCount + 1,

        deletionTokenHash: "",
        deletionTokenExpiresAt: 0,
      };

      saveAdminDeletionState_(googleSub, state);
    } finally {
      lock.releaseLock();
    }

    MailApp.sendEmail({
      to: securityEmail,
      subject: "GCB Account Deletion Verification Code",
      body:
        "You requested to permanently remove an account's access " +
        "from the GCB administration system.\n\n" +
        "Your verification code is: " +
        otp +
        "\n\n" +
        "Target account: " +
        normalizedTargetEmail +
        "\n\n" +
        "This code expires in 5 minutes and can only be used once.\n" +
        "If you did not initiate this request, you can ignore this email.",
      htmlBody:
        '<div style="font-family:Arial,sans-serif;max-width:520px;">' +
        "<h2>Account Deletion Verification</h2>" +
        "<p>A request was made to remove an account from the GCB " +
        "administration system.</p>" +
        "<p><strong>Target account:</strong> " +
        normalizedTargetEmail +
        "</p>" +
        "<p>Your verification code is:</p>" +
        '<div style="font-size:28px;font-weight:bold;' +
        "letter-spacing:6px;padding:16px;background:#f3f4f6;" +
        'display:inline-block;border-radius:8px;">' +
        otp +
        "</div>" +
        "<p>This code expires in 5 minutes and can only be used once.</p>" +
        "<p>If you did not initiate this request, ignore this email.</p>" +
        "</div>",
    });

    const auditWarning = safeAdminDeletionAudit_(session, {
      action: "REQUEST_ACCOUNT_DELETION_OTP",
      targetEmail: normalizedTargetEmail,
      resourceType: "AUTHORIZED_USER",
      resourceId: normalizedTargetEmail,
      outcome: "SUCCESS",
      details: JSON.stringify({
        message: "Account deletion OTP requested.",
      }),
    });

    return {
      success: true,
      message:
        "A verification code has been sent to your configured security email.",
      expiresInSeconds: 300,
      auditWarning: auditWarning || undefined,
    };
  } catch (error) {
    if (session) {
      safeAdminDeletionAudit_(session, {
        action: "REQUEST_ACCOUNT_DELETION_OTP",
        targetEmail: normalizedTargetEmail,
        resourceType: "AUTHORIZED_USER",
        resourceId: normalizedTargetEmail,
        outcome: "FAILED",
        details: JSON.stringify({
          error: error.message,
        }),
      });
    }

    return {
      success: false,
      message: error.message || "Unable to request a verification code.",
    };
  }
}

/**
 * Verifies the account-deletion OTP.
 *
 * On success, returns a short-lived deletion authorization token.
 * The OTP itself becomes invalid immediately.
 */
function verifyAdminAccountDeletionOTP(sessionId, signature, targetEmail, otp) {
  let session = null;
  let normalizedTargetEmail = normalizeAdminDeletionEmail_(targetEmail);
  let result = null;
  let auditOutcome = "FAILED";
  let auditDetails = {};

  try {
    session = requireAdminSession_(sessionId, signature);

    const googleSub = String(session.googleSub || "").trim();
    const adminEmail = normalizeAdminDeletionEmail_(session.email);
    const normalizedOTP = String(otp || "").trim();

    if (!normalizedTargetEmail || !normalizedOTP) {
      throw new Error("The target email and verification code are required.");
    }

    if (!/^\d{8}$/.test(normalizedOTP)) {
      throw new Error("Enter the valid 8-digit verification code.");
    }

    const lock = LockService.getScriptLock();

    if (!lock.tryLock(10000)) {
      throw new Error("The verification service is busy. Please try again.");
    }

    try {
      const state = getAdminDeletionState_(googleSub);
      const now = Date.now();

      if (!state || !state.otpHash) {
        throw new Error(
          "No active verification code was found. Request a new code.",
        );
      }

      if (
        state.adminEmail !== adminEmail ||
        state.targetEmail !== normalizedTargetEmail ||
        state.sessionHash !== hashAdminDeletionValue_(String(sessionId))
      ) {
        throw new Error(
          "The verification request does not match this account or session.",
        );
      }

      if (now > Number(state.otpExpiresAt || 0)) {
        state.otpHash = "";
        state.deletionTokenHash = "";
        saveAdminDeletionState_(googleSub, state);

        throw new Error(
          "The verification code has expired. Request a new code.",
        );
      }

      if (
        Number(state.attempts || 0) >=
        GCB_ACCOUNT_DELETION_CONFIG.OTP_MAX_ATTEMPTS
      ) {
        state.otpHash = "";
        saveAdminDeletionState_(googleSub, state);

        throw new Error(
          "The maximum verification attempts have been reached. Request a new code.",
        );
      }

      const submittedHash = hashAdminDeletionValue_(
        state.salt +
          "|" +
          normalizedOTP +
          "|" +
          googleSub +
          "|" +
          normalizedTargetEmail,
      );

      if (submittedHash !== state.otpHash) {
        state.attempts = Number(state.attempts || 0) + 1;

        if (state.attempts >= GCB_ACCOUNT_DELETION_CONFIG.OTP_MAX_ATTEMPTS) {
          state.otpHash = "";
        }

        saveAdminDeletionState_(googleSub, state);

        throw new Error(
          state.attempts >= GCB_ACCOUNT_DELETION_CONFIG.OTP_MAX_ATTEMPTS
            ? "The maximum verification attempts have been reached. Request a new code."
            : "Incorrect verification code.",
        );
      }

      const deletionToken = generateAdminDeletionToken_();

      state.otpHash = "";
      state.deletionTokenHash = hashAdminDeletionValue_(
        state.salt +
          "|" +
          deletionToken +
          "|" +
          googleSub +
          "|" +
          normalizedTargetEmail,
      );

      state.deletionTokenExpiresAt =
        now + GCB_ACCOUNT_DELETION_CONFIG.DELETION_TOKEN_EXPIRY_MS;

      saveAdminDeletionState_(googleSub, state);

      result = {
        success: true,
        message:
          "Verification successful. You may now confirm account deletion.",
        deletionToken: deletionToken,
        expiresInSeconds: 300,
      };

      auditOutcome = "SUCCESS";
      auditDetails = {
        message: "Account deletion OTP verified.",
      };
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    result = {
      success: false,
      message: error.message || "Unable to verify the code.",
    };

    auditDetails = {
      error: error.message,
    };
  }

  if (session) {
    const auditWarning = safeAdminDeletionAudit_(session, {
      action: "VERIFY_ACCOUNT_DELETION_OTP",
      targetEmail: normalizedTargetEmail,
      resourceType: "AUTHORIZED_USER",
      resourceId: normalizedTargetEmail,
      outcome: auditOutcome,
      details: JSON.stringify(auditDetails),
    });

    if (auditWarning && result) {
      result.auditWarning = auditWarning;
    }
  }

  return result;
}

function deleteAdminAuthorizedUser(
  sessionId,
  signature,
  targetEmail,
  deletionToken,
  confirmationEmail,
) {
  let session = null;

  const normalizedTargetEmail = normalizeAdminDeletionEmail_(targetEmail);

  const normalizedConfirmationEmail =
    normalizeAdminDeletionEmail_(confirmationEmail);

  let targetUser = null;
  let targetManager = null;
  let targetGoogleSub = "";

  let managerRowNumber = 0;
  let previousManagerEnabled;
  let previousManagerUpdatedAt;
  let managerWasUpdated = false;
  let mutationCommitted = false;
  let lock = null;

  try {
    session = requireAdminSession_(sessionId, signature);

    const adminEmail = normalizeAdminDeletionEmail_(session.email);
    const adminGoogleSub = String(session.googleSub || "").trim();

    if (!adminGoogleSub) {
      throw new Error("The administrator identity could not be verified.");
    }

    if (
      !normalizedTargetEmail ||
      !normalizedConfirmationEmail ||
      !deletionToken
    ) {
      throw new Error(
        "Target email, confirmation email, and deletion authorization are required.",
      );
    }

    if (normalizedConfirmationEmail !== normalizedTargetEmail) {
      throw new Error(
        "The confirmation email does not match the target account.",
      );
    }

    if (normalizedTargetEmail === adminEmail) {
      throw new Error("You cannot delete your own administrator account.");
    }

    // Resolve registry resources before acquiring the global ScriptLock.
    const registrySpreadsheet = getAdminRegistrySpreadsheet_();

    const authorizedUsersSheet = registrySpreadsheet.getSheetByName(
      GCB_ADMIN_SHEETS.AUTHORIZED_USERS,
    );

    const managersSheet = registrySpreadsheet.getSheetByName(
      GCB_ADMIN_SHEETS.MANAGERS,
    );

    if (!authorizedUsersSheet || !managersSheet) {
      throw new Error("The central registry is missing a required sheet.");
    }

    const managerLastColumn = managersSheet.getLastColumn();

    const managerHeaders = managerLastColumn
      ? managersSheet
          .getRange(1, 1, 1, managerLastColumn)
          .getDisplayValues()[0]
          .map((header) => String(header).trim())
      : [];

    const managerEnabledColumn = managerHeaders.indexOf("Enabled") + 1;
    const managerUpdatedAtColumn = managerHeaders.indexOf("Updated At") + 1;

    lock = LockService.getScriptLock();

    if (!lock.tryLock(10000)) {
      throw new Error(
        "The account deletion service is busy. Please try again.",
      );
    }

    try {
      // Validate and consume the one-time deletion authorization.
      const state = getAdminDeletionState_(adminGoogleSub);
      const now = Date.now();

      if (!state || !state.deletionTokenHash) {
        throw new Error(
          "No valid deletion authorization was found. Verify your email again.",
        );
      }

      if (
        state.adminEmail !== adminEmail ||
        state.targetEmail !== normalizedTargetEmail ||
        state.sessionHash !== hashAdminDeletionValue_(String(sessionId))
      ) {
        throw new Error(
          "The deletion authorization does not match this account or session.",
        );
      }

      if (now > Number(state.deletionTokenExpiresAt || 0)) {
        state.deletionTokenHash = "";
        state.deletionTokenExpiresAt = 0;
        saveAdminDeletionState_(adminGoogleSub, state);

        throw new Error(
          "The deletion authorization has expired. Verify your email again.",
        );
      }

      const submittedTokenHash = hashAdminDeletionValue_(
        state.salt +
          "|" +
          String(deletionToken) +
          "|" +
          adminGoogleSub +
          "|" +
          normalizedTargetEmail,
      );

      if (submittedTokenHash !== state.deletionTokenHash) {
        throw new Error("Invalid deletion authorization.");
      }

      // Consume authorization before changing registry records.
      state.deletionTokenHash = "";
      state.deletionTokenExpiresAt = 0;
      state.otpHash = "";
      state.consumedAt = now;

      saveAdminDeletionState_(adminGoogleSub, state);

      // Read the latest records while holding the lock.
      const authorizedUsers = getAdminRegistryRecords_(
        GCB_ADMIN_SHEETS.AUTHORIZED_USERS,
        GCB_ACCOUNT_DELETION_CONFIG.AUTHORIZED_USER_HEADERS,
        authorizedUsersSheet,
      );

      targetUser = authorizedUsers.find(
        (user) =>
          normalizeAdminDeletionEmail_(user.Email) === normalizedTargetEmail,
      );

      if (!targetUser) {
        throw new Error("The target account was not found.");
      }

      targetGoogleSub = String(targetUser["Google Sub"] || "").trim();

      const targetRole = String(targetUser.Role || "")
        .trim()
        .toLowerCase();

      const targetEnabled = isAdminDeletionEnabled_(targetUser.Enabled);

      // Check both email and Google identity to prevent self-deletion.
      if (
        normalizedTargetEmail === adminEmail ||
        (targetGoogleSub && targetGoogleSub === adminGoogleSub)
      ) {
        throw new Error("You cannot delete your own account.");
      }

      // Protect the last enabled administrator.
      if (targetRole === "admin" && targetEnabled) {
        const enabledAdmins = authorizedUsers.filter(
          (user) =>
            String(user.Role || "")
              .trim()
              .toLowerCase() === "admin" &&
            isAdminDeletionEnabled_(user.Enabled),
        );

        if (enabledAdmins.length <= 1) {
          throw new Error("The last enabled administrator cannot be deleted.");
        }
      }

      // Manager records are retained, but their access is disabled.
      if (targetRole === "manager") {
        if (!managerEnabledColumn || !managerUpdatedAtColumn) {
          throw new Error(
            'The Managers sheet is missing the required "Enabled" or "Updated At" column.',
          );
        }
        
        const managers = getAdminRegistryRecords_(
          GCB_ADMIN_SHEETS.MANAGERS,
          GCB_ACCOUNT_DELETION_CONFIG.MANAGER_HEADERS,
          managersSheet,
        );

        const matchingManagers = managers.filter(
          (manager) =>
            normalizeAdminDeletionEmail_(manager["Login Email"]) ===
            normalizedTargetEmail,
        );

        if (matchingManagers.length === 0) {
          throw new Error(
            "The manager registry record could not be found. No account changes were made.",
          );
        }

        if (matchingManagers.length > 1) {
          throw new Error(
            "Multiple manager records use this login email. No account changes were made.",
          );
        }

        targetManager = matchingManagers[0];
        managerRowNumber = Number(targetManager._rowNumber);

        if (!Number.isInteger(managerRowNumber) || managerRowNumber < 2) {
          throw new Error("The manager registry row could not be identified.");
        }

        previousManagerEnabled = managersSheet
          .getRange(managerRowNumber, managerEnabledColumn)
          .getValue();

        previousManagerUpdatedAt = managersSheet
          .getRange(managerRowNumber, managerUpdatedAtColumn)
          .getValue();

        // Mark for rollback before the first write. This also covers
        // a failure between the two manager-field updates.
        managerWasUpdated = true;

        managersSheet
          .getRange(managerRowNumber, managerEnabledColumn)
          .setValue(false);

        managersSheet
          .getRange(managerRowNumber, managerUpdatedAtColumn)
          .setValue(new Date());
      }

      // Remove the authorization row using its actual row number.
      const authorizedRowNumber = Number(targetUser._rowNumber);

      if (!Number.isInteger(authorizedRowNumber) || authorizedRowNumber < 2) {
        throw new Error(
          "The authorized-user registry row could not be identified.",
        );
      }

      authorizedUsersSheet.deleteRow(authorizedRowNumber);

      mutationCommitted = true;

      // Clear temporary authorization data while still holding the lock.
      // Preserve request rate-limit counters.
      try {
        const currentState = getAdminDeletionState_(adminGoogleSub);

        if (currentState) {
          currentState.targetEmail = "";
          currentState.adminEmail = "";
          currentState.sessionHash = "";
          currentState.salt = "";
          currentState.otpHash = "";
          currentState.otpExpiresAt = 0;
          currentState.deletionTokenHash = "";
          currentState.deletionTokenExpiresAt = 0;
          currentState.attempts = 0;

          saveAdminDeletionState_(adminGoogleSub, currentState);
        }
      } catch (cleanupError) {
        console.error(
          "[AccountDeletion] Temporary state cleanup failed:",
          cleanupError.message,
        );
      }
    } catch (error) {
      // Restore the manager record if authorization removal failed.
      if (managerWasUpdated && !mutationCommitted) {
        try {
          managersSheet
            .getRange(managerRowNumber, managerEnabledColumn)
            .setValue(previousManagerEnabled);

          managersSheet
            .getRange(managerRowNumber, managerUpdatedAtColumn)
            .setValue(previousManagerUpdatedAt);
        } catch (rollbackError) {
          console.error(
            "[AccountDeletion] Manager rollback failed:",
            rollbackError.message,
          );
        }
      }

      throw error;
    } finally {
      lock.releaseLock();
      lock = null;
    }

    // Revoke sessions only after the registry mutation has committed.
    let sessionRevocationWarning = null;

    if (targetGoogleSub) {
      try {
        revokeGcbSessionsForGoogleSub_(targetGoogleSub);
      } catch (revokeError) {
        sessionRevocationWarning = revokeError.message;

        console.error(
          "[AccountDeletion] Session revocation failed:",
          revokeError.message,
        );
      }
    }

    const isManager =
      String(targetUser.Role || "")
        .trim()
        .toLowerCase() === "manager";

    const auditWarning = safeAdminDeletionAudit_(session, {
      action: isManager ? "DELETE_MANAGER_ACCESS" : "DELETE_AUTHORIZED_USER",
      targetManagerId: targetManager ? targetManager["Manager ID"] : "",
      targetEmail: normalizedTargetEmail,
      resourceType: isManager ? "MANAGER" : "AUTHORIZED_USER",
      resourceId: isManager
        ? targetManager["Manager ID"]
        : normalizedTargetEmail,
      outcome: "SUCCESS",
      details: JSON.stringify({
        previousRole: targetUser.Role,
        previousEnabled: targetUser.Enabled,
        managerAccessDisabled: isManager,
        operationalDataPreserved: true,
        sessionRevocationWarning: sessionRevocationWarning,
      }),
    });

    return {
      success: true,
      message: isManager
        ? "Manager access was removed. The manager record and operational data were preserved."
        : "The authorized user account was permanently removed.",
      deletedEmail: normalizedTargetEmail,
      managerAccessDisabled: isManager,
      operationalDataPreserved: true,
      sessionRevocationWarning: sessionRevocationWarning || undefined,
      auditWarning: auditWarning || undefined,
    };
  } catch (error) {
    if (lock) {
      try {
        lock.releaseLock();
      } catch (releaseError) {
        console.error(releaseError);
      }
    }

    if (session) {
      safeAdminDeletionAudit_(session, {
        action: "DELETE_AUTHORIZED_USER",
        targetManagerId: targetManager ? targetManager["Manager ID"] : "",
        targetEmail: normalizedTargetEmail,
        resourceType: "AUTHORIZED_USER",
        resourceId: normalizedTargetEmail,
        outcome: "FAILED",
        details: JSON.stringify({
          error: error.message,
          mutationCommitted: mutationCommitted,
        }),
      });
    }

    return {
      success: false,
      message: error.message || "Unable to delete the account.",
    };
  }
}

function getAccountDeletionSecurityEmail_() {
  const email = PropertiesService.getScriptProperties().getProperty(
    "GCB_ACCOUNT_DELETION_SECURITY_EMAIL",
  );

  const normalizedEmail = String(email || "")
    .trim()
    .toLowerCase();

  if (!normalizedEmail) {
    throw new Error("Account deletion security email is not configured.");
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error("Account deletion security email is invalid.");
  }

  return normalizedEmail;
}