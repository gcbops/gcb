const STATUS_PROPERTY_IDS = [
  "MANAGER_REGISTRY_SPREADSHEET_ID",
  "EXTERNAL_SHEET_TEMPLATE_ID",
  "ADMIN_COMBINED_BACKUP_FOLDER_ID",
];

function getPropertyStatus(sessionId, signature, propertyId) {
  getManagerIntegrationContext_(sessionId, signature);

  const allowedPropertyId = Validation.enumValue(
    propertyId,
    "propertyId",
    STATUS_PROPERTY_IDS,
  );

  const value =
    PropertiesService.getScriptProperties().getProperty(allowedPropertyId);

  return {
    success: true,
    propertyId: allowedPropertyId,
    configured: Boolean(value),
    masked: value ? maskSecret(value) : null,
  };
}

function getIntegrationStatus(sessionId, signature) {
  const { workspace } = getManagerIntegrationContext_(sessionId, signature);

  const properties = PropertiesService.getScriptProperties();

  const notificationEmail = String(workspace.email || "").trim();
  const discordWebhook = String(workspace.discordWebhookUrl || "").trim();
  const asanaAccessToken = String(workspace.asanaAccessToken || "").trim();

  const templateId = String(
    properties.getProperty(EXTERNAL_SHEETS_CONFIG.templateProperty) || "",
  ).trim();

  const getAuthorization = (integration) => {
    try {
      return getIntegrationAuthorizationStatus(
        sessionId,
        signature,
        integration,
      );
    } catch (error) {
      console.error(`[Integration] ${integration} status failed:`, error);

      return {
        authorized: false,
        service: integration,
        message: "Authorization status unavailable.",
      };
    }
  };

  return {
    gmail: {
      authorization: getAuthorization("gmail"),
      notifEmail: {
        configured: Boolean(notificationEmail),
        masked: notificationEmail ? maskSecret(notificationEmail) : null,
      },
      readOnly: true,
    },

    discord: {
      authorization: getAuthorization("discord"),
      notifDiscord: {
        configured: Boolean(discordWebhook),
        masked: discordWebhook ? maskSecret(discordWebhook) : null,
      },
    },

    asana: {
      authorization: {
        authorized: true,
        service: "asana",
        message: "Asana uses a manager-specific access token.",
      },
      asanaAccessToken: {
        configured: Boolean(asanaAccessToken),
        masked: asanaAccessToken ? maskSecret(asanaAccessToken) : null,
      },
    },

    sheets: {
      authorization: getAuthorization("sheets"),
      spreadsheetId: {
        configured: Boolean(workspace.spreadsheetId),
        masked: workspace.spreadsheetId
          ? maskSecret(workspace.spreadsheetId)
          : null,
      },
      externalSheetTemplateId: {
        configured: Boolean(templateId),
        masked: templateId ? maskSecret(templateId) : null,
      },
    },

    drive: {
      authorization: getAuthorization("drive"),
      externalSheetsFolderId: {
        configured: Boolean(workspace.externalSheetsFolderId),
        masked: workspace.externalSheetsFolderId
          ? maskSecret(workspace.externalSheetsFolderId)
          : null,
      },
      backupFolderId: {
        configured: Boolean(workspace.backupFolderId),
        masked: workspace.backupFolderId
          ? maskSecret(workspace.backupFolderId)
          : null,
      },
      reportsFolderId: {
        configured: Boolean(workspace.reportsFolderId),
        masked: workspace.reportsFolderId
          ? maskSecret(workspace.reportsFolderId)
          : null,
      },
    },

    calendar: {
      authorization: {
        authorized: false,
        service: "calendar",
        configured: false,
        message: "Google Calendar integration is not implemented yet.",
      },
    },
  };
}

function getIntegrationConfigStatus(sessionId, signature, integration) {
  const { workspace } = getManagerIntegrationContext_(sessionId, signature);
  const properties = PropertiesService.getScriptProperties();

  const integrationType = Validation.enumValue(integration, "integration", [
    "gmail",
    "discord",
    "sheets",
    "drive",
    "asana",
  ]);

  switch (integrationType) {
    case "gmail": {
      const email = String(workspace.email || "").trim();

      return {
        fields: {
          notifEmail: {
            configured: Boolean(email),
            masked: email ? maskSecret(email) : null,
          },
        },
        readOnly: true,
      };
    }

    case "discord": {
      const webhook = String(workspace.discordWebhookUrl || "").trim();

      return {
        fields: {
          notifDiscord: {
            configured: Boolean(webhook),
            masked: webhook ? maskSecret(webhook) : null,
          },
        },
      };
    }

    case "asana": {
      const token = String(workspace.asanaAccessToken || "").trim();

      return {
        fields: {
          asanaAccessToken: {
            configured: Boolean(token),
            masked: token ? maskSecret(token) : null,
          },
        },
      };
    }

    case "sheets": {
      const templateId = String(
        properties.getProperty(EXTERNAL_SHEETS_CONFIG.templateProperty) || "",
      ).trim();

      return {
        fields: {
          spreadsheetId: {
            configured: Boolean(workspace.spreadsheetId),
            masked: workspace.spreadsheetId
              ? maskSecret(workspace.spreadsheetId)
              : null,
          },
          externalSheetTemplateId: {
            configured: Boolean(templateId),
            masked: templateId ? maskSecret(templateId) : null,
          },
        },
        readOnly: true,
      };
    }

    case "drive":
      return {
        fields: {
          externalSheetsFolderId: {
            configured: Boolean(workspace.externalSheetsFolderId),
            masked: workspace.externalSheetsFolderId
              ? maskSecret(workspace.externalSheetsFolderId)
              : null,
          },
          backupFolderId: {
            configured: Boolean(workspace.backupFolderId),
            masked: workspace.backupFolderId
              ? maskSecret(workspace.backupFolderId)
              : null,
          },
          reportsFolderId: {
            configured: Boolean(workspace.reportsFolderId),
            masked: workspace.reportsFolderId
              ? maskSecret(workspace.reportsFolderId)
              : null,
          },
          operationalSpreadsheetId: {
            configured: Boolean(workspace.spreadsheetId),
            masked: workspace.spreadsheetId
              ? maskSecret(workspace.spreadsheetId)
              : null,
          },
        },
        readOnly: true,
      };

    default:
      throw new Error(`Unsupported integration: ${integrationType}`);
  }
}

function getIntegrationAuthorizationStatus(sessionId, signature, integration) {
  const { workspace } = getManagerIntegrationContext_(sessionId, signature);

  const integrationType = Validation.enumValue(integration, "integration", [
    "gmail",
    "discord",
    "sheets",
    "drive",
    "asana",
  ]);

  switch (integrationType) {
    case "discord":
      return {
        authorized: true,
        service: "discord",
        message: "Discord does not require Google authorization.",
      };

    case "asana":
      return {
        authorized: true,
        service: "asana",
        message: "Asana uses a manager-specific access token.",
      };

    case "drive": {
      try {
        const folders = [
          workspace.externalSheetsFolderId,
          workspace.backupFolderId,
          workspace.reportsFolderId,
        ].filter(Boolean);

        for (const folderId of folders) {
          DriveApp.getFolderById(folderId).getName();
        }

        DriveApp.getRootFolder();

        return {
          authorized: true,
          service: "drive",
          message: folders.length
            ? "Google Drive access and assigned workspace folders are accessible."
            : "Google Drive access is authorized, but no manager folders are configured.",
        };
      } catch (error) {
        console.error("[Integration] Manager Drive check failed:", error);

        return {
          authorized: false,
          service: "drive",
          message:
            "Google Drive access or one of the assigned workspace folders is unavailable.",
        };
      }
    }

    case "sheets": {
      if (!workspace.spreadsheetId) {
        return {
          authorized: false,
          service: "sheets",
          message: "No operational spreadsheet is assigned to this manager.",
        };
      }

      try {
        const spreadsheet = openSpreadsheetById(workspace.spreadsheetId);

        return {
          authorized: true,
          service: "sheets",
          message: "The assigned operational spreadsheet is accessible.",
          name: spreadsheet.getName(),
        };
      } catch (error) {
        console.error("[Integration] Manager Sheets check failed:", error);

        return {
          authorized: false,
          service: "sheets",
          message:
            "The assigned operational spreadsheet could not be accessed.",
        };
      }
    }

    case "gmail": {
      try {
        MailApp.getRemainingDailyQuota();

        return {
          authorized: true,
          service: "gmail",
          message: "Google mail access is authorized.",
        };
      } catch (error) {
        console.error("[Integration] Gmail authorization check failed:", error);

        return {
          authorized: false,
          service: "gmail",
          message: "Google mail access is not available.",
        };
      }
    }

    default:
      throw new Error(`Unsupported integration: ${integrationType}`);
  }
}

function getIntegrationAuthorizationMessage(integration, authorized) {
  if (authorized) {
    switch (integration) {
      case "gmail":
        return "Google mail access is authorized.";

      case "sheets":
        return "Google Sheets access is authorized.";

      case "drive":
        return "Google Drive access is authorized.";

      default:
        return "Google service access is authorized.";
    }
  }

  switch (integration) {
    case "gmail":
      return "Google mail authorization is required.";

    case "sheets":
      return "Google Sheets authorization is required.";

    case "drive":
      return "Google Drive authorization is required.";

    default:
      return "Google service authorization is required.";
  }
}

function getIntegrationAuthorizationUrl(sessionId, signature, integration) {
  getManagerIntegrationContext_(sessionId, signature);

  const integrationType = Validation.enumValue(integration, "integration", [
    "gmail",
    "sheets",
    "drive",
    "asana",
  ]);

  const scopeMap = {
    gmail: "https://www.googleapis.com/auth/script.send_mail",
    sheets: "https://www.googleapis.com/auth/spreadsheets",
    drive: "https://www.googleapis.com/auth/drive",
  };

  const authInfo = ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL, [
    scopeMap[integrationType],
  ]);

  if (
    authInfo.getAuthorizationStatus() ===
    ScriptApp.AuthorizationStatus.NOT_REQUIRED
  ) {
    return {
      authorized: true,
      url: null,
      integration: integrationType,
    };
  }

  const url = authInfo.getAuthorizationUrl();

  if (!url) {
    throw new Error("Google authorization URL could not be generated.");
  }

  return {
    authorized: false,
    url,
    integration: integrationType,
  };
}

function verifyDriveFolderAccess(folderId, label) {
  Validation.driveFolderId(folderId, label);

  try {
    const folder = DriveApp.getFolderById(folderId);

    return {
      id: folderId,
      name: folder.getName(),
      accessible: true,
    };
  } catch (error) {
    throw new Error(
      `${label} could not be accessed. ` +
        "Make sure the folder exists and the authorized Google account has access to it.",
    );
  }
}

function verifySpreadsheetAccess(spreadsheetId, label) {
  const validatedId = Validation.spreadsheetId(spreadsheetId, label);

  try {
    const spreadsheet = openSpreadsheetById(validatedId);

    return {
      id: validatedId,
      name: spreadsheet.getName(),
      accessible: true,
    };
  } catch (error) {
    throw new Error(
      `${label} could not be accessed. ` +
        "Make sure the spreadsheet exists and the authorized Google account has access to it.",
    );
  }
}

function saveManagerDiscordWebhookProperty_(managerId, webhookUrl) {
  const normalizedManagerId = String(managerId || "").trim();

  if (!/^[A-Za-z0-9_-]+$/.test(normalizedManagerId)) {
    throw new Error("Invalid manager ID.");
  }

  const normalizedWebhookUrl = String(webhookUrl || "").trim();

  if (!normalizedWebhookUrl) {
    throw new Error("A Discord webhook URL is required.");
  }

  const propertyKey = getManagerIntegrationPropertyKey_(
    normalizedManagerId,
    "DISCORD_WEBHOOK_URL",
  );

  PropertiesService.getScriptProperties().setProperty(
    propertyKey,
    normalizedWebhookUrl,
  );

  return {
    managerId: normalizedManagerId,
    updated: true,
  };
}

function saveIntegration(
  sessionId,
  signature,
  integration,
  value,
  requestId = "",
) {
  const { workspace } = getManagerIntegrationContext_(sessionId, signature);

  const startedAt = Date.now();
  const managerId = workspace.managerId || "";

  let integrationType = "UNKNOWN";
  let updatedSettings = [];

  try {
    integrationType = Validation.enumValue(integration, "integration", [
      "gmail",
      "discord",
      "sheets",
      "drive",
      "asana",
    ]);

    if (integrationType === "gmail") {
      throw new Error(
        "The Gmail recipient is managed by the manager registry Login Email and cannot be changed here.",
      );
    }

    if (!["discord", "asana"].includes(integrationType)) {
      throw new Error(
        "This integration is assigned through the manager registry and cannot be changed here.",
      );
    }

    const cleanValue = Validation.requiredString(value, "Configuration value", {
      maxLength: 500,
    });

    if (integrationType === "discord") {
      const validatedValue = Validation.discordWebhook(
        cleanValue,
        "Discord webhook",
      );

      saveManagerDiscordWebhookProperty_(managerId, validatedValue);

      updatedSettings = ["Discord Webhook URL"];
    }

    if (integrationType === "asana") {
      saveManagerAsanaAccessTokenProperty_(managerId, cleanValue);

      updatedSettings = ["Asana Access Token"];
    }

    logIntegrationSave_({
      integration: integrationType,
      updatedSettings,
      startedAt,
      requestId,
      managerId,
      status: "SUCCESS",
    });

    return {
      success: true,
      integration: integrationType,
      managerId,
    };
  } catch (error) {
    logIntegrationSave_({
      integration: integrationType,
      updatedSettings,
      startedAt,
      requestId,
      managerId,
      status: "FAILED",
      error,
    });

    throw error;
  }
}

function logIntegrationSave_({
  integration = "UNKNOWN",
  updatedSettings = [],
  startedAt = Date.now(),
  requestId = "",
  managerId = "",
  status = "UNKNOWN",
  error = null,
} = {}) {
  try {
    const completedAt = Date.now();

    const settings = Array.isArray(updatedSettings) ? updatedSettings : [];

    recordGcbOperationLog_({
      timestamp: new Date(completedAt),
      startedAt,
      completedAt,
      requestId,
      managerId,
      category: "INTEGRATION",
      operation: "SAVE_INTEGRATION",
      status,
      trigger: "MANUAL",
      durationMs: Math.max(0, completedAt - startedAt),
      processed: 1,
      succeeded: status === "SUCCESS" ? 1 : 0,
      failed: status === "FAILED" ? 1 : 0,
      target: integration,
      message: settings.length
        ? `Updated settings: ${settings.join(", ")}.`
        : status === "FAILED"
          ? "Integration configuration update failed."
          : "Integration save completed; no settings were changed.",
      error: error ? String(error.message || error).slice(0, 2000) : "",
    });
  } catch (logError) {
    console.error(
      "[Integration] Failed to write operation log:",
      logError?.message || logError,
    );
  }
}

function getManagerIntegrationContext_(sessionId, signature) {
  const session = requireCapability(sessionId, signature, "settings.manage");

  const workspace = getManagerWorkspaceForSession_(session);

  if (!workspace || !workspace.managerId) {
    throw new Error(
      "No enabled manager workspace is associated with the authenticated account.",
    );
  }

  return { session, workspace };
}

function getManagerIntegrationPropertyKey_(managerId, setting) {
  const id = String(managerId || "").trim();

  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new Error("Invalid manager ID.");
  }

  const allowedSettings = [
    "NOTIFICATION_EMAIL",
    "DISCORD_WEBHOOK_URL",
    "ASANA_ACCESS_TOKEN",
  ];

  if (!allowedSettings.includes(setting)) {
    throw new Error("Unsupported manager integration setting.");
  }

  return `MANAGER_${id}_${setting}`;
}

function getManagerIntegrationValue_(managerId, setting) {
  const normalizedManagerId = String(managerId || "").trim();

  if (!/^[A-Za-z0-9_-]+$/.test(normalizedManagerId)) {
    throw new Error("Invalid manager ID.");
  }

  const managers = getManagers_();

  const matches = managers.filter(
    (manager) => manager.managerId === normalizedManagerId,
  );

  if (matches.length !== 1) {
    throw new Error(
      matches.length === 0
        ? `Enabled manager ${normalizedManagerId} was not found.`
        : `Manager ${normalizedManagerId} appears more than once.`,
    );
  }

  const manager = matches[0];

  switch (setting) {
    case "NOTIFICATION_EMAIL":
      return String(manager.email || "").trim();

    case "DISCORD_WEBHOOK_URL":
      return String(manager.discordWebhookUrl || "").trim();

    default:
      throw new Error("Unsupported manager integration setting.");
  }
}

function saveManagerAsanaAccessTokenProperty_(managerId, accessToken) {
  const normalizedManagerId = String(managerId || "").trim();

  if (!/^[A-Za-z0-9_-]+$/.test(normalizedManagerId)) {
    throw new Error("Invalid manager ID.");
  }

  const normalizedAccessToken = String(accessToken || "").trim();

  if (!normalizedAccessToken) {
    throw new Error("An Asana access token is required.");
  }

  const propertyKey = getManagerIntegrationPropertyKey_(
    normalizedManagerId,
    "ASANA_ACCESS_TOKEN",
  );

  PropertiesService.getScriptProperties().setProperty(
    propertyKey,
    normalizedAccessToken,
  );

  return {
    managerId: normalizedManagerId,
    updated: true,
  };
}


// scope

// lets determine what is good and what needs adjustments

// backend/reports 1234

// function reconcileTimedOutCustomReportPDF(
//   sessionId,
//   signature,
//   type,
//   requestId,
// ) {
//   const { workspace, spreadsheet: ss } = getManagerWorkspaceForCapability_(
//     sessionId,
//     signature,
//     "reports.generate",
//   );

//   const reportType = Validation.enumValue(type, "Report type", [
//     "monthly",
//     "yearly",
//   ]);

//   const stableRequestId = Validation.requiredString(requestId, "Request ID", {
//     maxLength: 200,
//   });

//   const operationKey = `${sessionId}:${stableRequestId}`;

//   const logSheetName =
//     reportType === "yearly" ? "YearlyReport_Log" : "MonthlyReport_Log";

//   const lock = LockService.getScriptLock();

//   lock.waitLock(30000);

//   try {
//     const logSheet = ss.getSheetByName(logSheetName);

//     if (!logSheet) {
//       throw new Error(`Report log sheet "${logSheetName}" not found.`);
//     }

//     ensureCustomReportOperationColumns_(logSheet);

//     const operation = findCustomReportOperation_(logSheet, operationKey);

//     if (!operation) {
//       throw new Error("The timed-out report operation could not be found.");
//     }

//     // Already completed: verify and return the existing PDF.
//     if (operation.status === "COMPLETED") {
//       return {
//         ...getCompletedCustomReportResult_(workspace, operation),
//         type: reportType,
//       };
//     }

//     // Only a PROCESSING operation needs reconciliation.
//     if (operation.status === "PROCESSING") {
//       const recovered = recoverCustomReportOperation_(
//         workspace,
//         logSheet,
//         operation,
//       );

//       if (recovered) {
//         return {
//           ...recovered,
//           type: reportType,
//         };
//       }

//       // This endpoint is called only after a confirmed Apps Script
//       // maximum-execution-time termination.
//       //
//       // The original execution has ended. No verified PDF exists.
//       logSheet.getRange(operation.row, 6).setValue("RETRYABLE");

//       updateCustomReportProgress_(
//         logSheet,
//         operation.row,
//         "Previous execution timed out — safe to retry",
//       );

//       SpreadsheetApp.flush();

//       return {
//         success: false,
//         status: "RETRYABLE",
//         operationKey,
//         message:
//           "The previous execution timed out without saving a verifiable PDF. The same request can now be retried.",
//       };
//     }

//     if (operation.status === "RETRYABLE") {
//       return {
//         success: false,
//         status: "RETRYABLE",
//         operationKey,
//         message: "This report operation is ready to retry.",
//       };
//     }

//     return {
//       success: false,
//       status: operation.status || "UNKNOWN",
//       operationKey,
//       message:
//         "This report operation is not eligible for automatic timeout recovery.",
//     };
//   } finally {
//     lock.releaseLock();
//   }
// }

// backend/reports 1750:

// function generateCustomReportPDF(
//   sessionId,
//   signature,
//   type,
//   month,
//   year,
//   requestId,
// ) {
//   const { workspace, spreadsheet: ss } = getManagerWorkspaceForCapability_(
//     sessionId,
//     signature,
//     "reports.generate",
//   );

//   const reportType = Validation.enumValue(type, "Report type", [
//     "monthly",
//     "yearly",
//   ]);

//   const stableRequestId = Validation.requiredString(requestId, "Request ID", {
//     maxLength: 200,
//   });

//   const operationKey = `${sessionId}:${stableRequestId}`;

//   const configs = {
//     monthly: {
//       reportType: "monthly",
//       logSheet: "MonthlyReport_Log",
//     },

//     yearly: {
//       reportType: "yearly",
//       logSheet: "YearlyReport_Log",
//     },
//   };

//   const config = {
//     ...configs[reportType],
//     trigger: "MANUAL",
//   };

//   const reportYear = Validation.number(year, "Report year", {
//     min: 2024,
//     max: new Date().getFullYear(),
//   });

//   // The Slides renderer needs the selected year directly.
//   if (reportType === "yearly") {
//     config.year = reportYear;
//   }

//   const lock = LockService.getScriptLock();
//   let lockAcquired = false;
//   let deferredOperationLog = null;

//   try {
//     lock.waitLock(30000);
//     lockAcquired = true;

//     const logSheet = ss.getSheetByName(config.logSheet);

//     if (!logSheet) {
//       throw new Error(`Report log sheet "${config.logSheet}" not found.`);
//     }

//     ensureCustomReportOperationColumns_(logSheet);

//     // -------------------------------------------------------
//     // 1. IDEMPOTENCY CHECK
//     // -------------------------------------------------------

//     const existingOperation = findCustomReportOperation_(
//       logSheet,
//       operationKey,
//     );

//     if (existingOperation?.status === "COMPLETED") {
//       return {
//         ...getCompletedCustomReportResult_(workspace, existingOperation),
//         type: reportType,
//       };
//     }

//     if (existingOperation?.status === "PROCESSING") {
//       console.log("[Custom Report Recovery] Existing operation:", {
//         row: existingOperation.row,
//         operationKey: existingOperation.operationKey,
//         status: existingOperation.status,
//         reportNum: existingOperation.reportNum,
//         reportName: existingOperation.reportName,
//         fileId: existingOperation.fileId,
//         fileUrl: existingOperation.fileUrl,
//       });

//       const recovered = recoverCustomReportOperation_(
//         workspace,
//         logSheet,
//         existingOperation,
//       );

//       console.log("[Custom Report Recovery] Recovery result:", recovered);

//       if (recovered) {
//         return {
//           ...recovered,
//           type: reportType,
//         };
//       }

//       console.error("[Custom Report Recovery] No matching PDF found.", {
//         operationKey,
//         reportFolderId: getReportFolder(workspace).getId(),
//       });

//       throw new Error(
//         "This report request is still marked PROCESSING, but no matching saved PDF could be verified. " +
//           "The operation requires reconciliation before it can be retried safely.",
//       );
//     }

//     if (existingOperation?.status === "RETRYABLE") {
//       console.info(
//         `[Custom Report] Retrying abandoned operation: ${operationKey}`,
//       );
//     }

//     if (existingOperation && existingOperation.status !== "RETRYABLE") {
//       throw new Error(
//         `This report request has status "${existingOperation.status || "UNKNOWN"}". ` +
//           "Reconcile the operation before retrying.",
//       );
//     }

//     // -------------------------------------------------------
//     // 2. RATE LIMITS
//     // -------------------------------------------------------

//     if (!existingOperation) {
//       enforceUserRateLimit("report_generation", sessionId, 3, 60);
//       enforceGlobalRateLimit("report_generation", 5, 60);
//     }

//     // -------------------------------------------------------
//     // 3. VALIDATE REPORT TYPE
//     // -------------------------------------------------------

//     let reportNum;
//     let reportName;
//     let monthlyPeriod = null;

//     if (reportType === "monthly") {
//       monthlyPeriod = getMonthlyReportPeriod_(month, reportYear);

//       const validation = validateCustomMonthlyReport(
//         sessionId,
//         signature,
//         month,
//         reportYear,
//         ss,
//       );

//       if (!validation.valid) {
//         throw new Error(validation.message);
//       }

//       reportNum = monthlyPeriod.monthKey;
//       reportName = `${monthlyPeriod.monthName} ${monthlyPeriod.year} Performance`;
//     } else {
//       const validation = validateCustomYearlyReport(
//         sessionId,
//         signature,
//         reportYear,
//         ss,
//       );

//       if (!validation.valid) {
//         throw new Error(validation.message);
//       }

//       reportNum = reportYear;
//       reportName = `${reportYear} Performance`;
//     }

//     // -------------------------------------------------------
//     // 4. RESERVE OPERATION
//     // -------------------------------------------------------

//     const operationRow =
//       existingOperation?.status === "RETRYABLE"
//         ? existingOperation.row
//         : logSheet.getLastRow() + 1;

//     logSheet
//       .getRange(operationRow, 1, 1, 7)
//       .setValues([
//         [
//           existingOperation?.date || new Date(),
//           reportNum,
//           reportName,
//           "",
//           operationKey,
//           "PROCESSING",
//           "",
//         ],
//       ]);

//     SpreadsheetApp.flush();

//     // -------------------------------------------------------
//     // 5.1 RELEASE LOCK BEFORE YEARLY RENDERING
//     // -------------------------------------------------------

//     lock.releaseLock();
//     lockAcquired = false;

//     // Both monthly and yearly PDF rendering run without holding
//     // the global script lock. The lock is used only for operation
//     // reservation and idempotency checks.

//     // -------------------------------------------------------
//     // 5.2 GENERATE AND SAVE PDF
//     // -------------------------------------------------------

//     let fileUrl;

//     try {
//       fileUrl = saveReportPDF(
//         {
//           ...config,
//           ...(monthlyPeriod
//             ? {
//                 month: monthlyPeriod.month,
//                 monthName: monthlyPeriod.monthName,
//                 year: monthlyPeriod.year,
//                 reportNum,
//                 reportName,
//               }
//             : {}),
//           operationKey,
//           operationRow,
//         },
//         workspace,
//         {
//           requestId: stableRequestId,
//           trigger: "MANUAL",
//           onOperationLog: (entry) => {
//             deferredOperationLog = entry;
//           },
//         },
//       );
//     } catch (error) {
//       try {
//         const failedOperation = findCustomReportOperation_(
//           logSheet,
//           operationKey,
//         );

//         if (failedOperation?.status === "PROCESSING") {
//           const reconciliation = reconcileFailedCustomReportOperation_(
//             workspace,
//             logSheet,
//             failedOperation,
//             error,
//           );

//           if (reconciliation?.success) {
//             return reconciliation;
//           }
//         }
//       } catch (reconciliationError) {
//         console.error(
//           "[Custom Report] Reconciliation failed:",
//           reconciliationError,
//         );
//       }

//       throw error;
//     }

//     // -------------------------------------------------------
//     // 6. VERIFY COMPLETED OPERATION
//     // -------------------------------------------------------

//     let operation;

//     try {
//       operation = findCustomReportOperation_(logSheet, operationKey);

//       if (
//         !operation ||
//         operation.status !== "COMPLETED" ||
//         !operation.fileId ||
//         operation.fileUrl !== fileUrl
//       ) {
//         throw new Error(
//           "The PDF save returned, but the operation log was not completed correctly. " +
//             "Reconcile the operation before retrying.",
//         );
//       }
//     } catch (error) {
//       try {
//         const failedOperation = findCustomReportOperation_(
//           logSheet,
//           operationKey,
//         );

//         if (failedOperation?.status === "PROCESSING") {
//           const reconciliation = reconcileFailedCustomReportOperation_(
//             workspace,
//             logSheet,
//             failedOperation,
//             error,
//           );

//           if (reconciliation?.success) {
//             return {
//               ...reconciliation,
//               type: reportType,
//             };
//           }
//         }
//       } catch (reconciliationError) {
//         console.error(
//           "[Custom Report] Final verification reconciliation failed:",
//           reconciliationError,
//         );
//       }

//       throw error;
//     }

//     // -------------------------------------------------------
//     // 7. RETURN RESULT
//     // -------------------------------------------------------

//     const response = {
//       success: true,
//       reusedExisting: false,
//       type: reportType,
//       reportName: String(operation.reportName || ""),

//       // Use the normalized report period instead of the
//       // potentially Date-valued spreadsheet cell.
//       reportNum: reportType === "monthly" ? monthlyPeriod.monthKey : reportYear,

//       reportUrl: String(operation.fileUrl || ""),
//       reportId: String(operation.fileId || ""),
//       year: reportYear,

//       ...(reportType === "monthly" ? { month: monthlyPeriod.monthName } : {}),
//     };

//     return response;
//   } finally {
//     // Release the report-generation lock first.
//     if (lockAcquired) {
//       lock.releaseLock();
//       lockAcquired = false;
//     }

//     // Write the deferred central operation log only after
//     // the script lock has been released.
//     if (deferredOperationLog) {
//       recordGcbOperationLog_(deferredOperationLog);
//     }
//   }
// }

// backend/reports line 6789:

// function reserveOrganizationReportOperation_(
//   operationKey,
//   reportType,
//   reportPeriod,
// ) {
//   if (!operationKey) {
//     throw new Error("A stable organization report operation key is required.");
//   }

//   const normalizedType = String(reportType || "").trim().toUpperCase();

//   if (!["MONTHLY", "YEARLY"].includes(normalizedType)) {
//     throw new Error("Unsupported organization report type.");
//   }

//   const normalizedPeriod = String(reportPeriod || "").trim();

//   if (!normalizedPeriod) {
//     throw new Error("An organization report period is required.");
//   }

//   const lock = LockService.getScriptLock();

//   lock.waitLock(30000);

//   try {
//     const sheet = getOrganizationReportLogSheet_();

//     const existing = findOrganizationReportOperation_(
//       sheet,
//       operationKey,
//     );

//     if (existing) {
//       if (existing.reportType !== normalizedType) {
//         throw new Error(
//           "The request ID is already associated with a different report type.",
//         );
//       }

//       if (existing.reportPeriod !== normalizedPeriod) {
//         throw new Error(
//           "The request ID is already associated with a different report period.",
//         );
//       }

//       if (existing.status === "COMPLETED") {
//         return {
//           reserved: false,
//           existing,
//         };
//       }

//       if (existing.status === "PROCESSING") {
//         return {
//           reserved: false,
//           existing,
//         };
//       }

//       if (existing.status !== "RETRYABLE") {
//         throw new Error(
//           `This organization report operation has status "${existing.status || "UNKNOWN"}". ` +
//             "Reconcile it before retrying.",
//         );
//       }

//       // Reuse the existing row for an explicitly retryable operation.
//       sheet.getRange(existing.row, 1, 1, 9).setValues([
//         [
//           existing.createdAt || new Date(),
//           normalizedType,
//           normalizedPeriod,
//           "",
//           operationKey,
//           "PROCESSING",
//           "",
//           "Retry reserved — preparing report",
//           new Date(),
//         ],
//       ]);

//       SpreadsheetApp.flush();

//       return {
//         reserved: true,
//         row: existing.row,
//         operationKey,
//         reportType: normalizedType,
//         reportPeriod: normalizedPeriod,
//       };
//     }

//     const operationRow = sheet.getLastRow() + 1;

//     sheet.getRange(operationRow, 1, 1, 9).setValues([
//       [
//         new Date(),
//         normalizedType,
//         normalizedPeriod,
//         "",
//         operationKey,
//         "PROCESSING",
//         "",
//         "Preparing report request",
//         new Date(),
//       ],
//     ]);

//     SpreadsheetApp.flush();

//     return {
//       reserved: true,
//       row: operationRow,
//       operationKey,
//       reportType: normalizedType,
//       reportPeriod: normalizedPeriod,
//     };
//   } finally {
//     lock.releaseLock();
//   }
// }

// backend/reports line 6900:

// function updateOrganizationReportProgress_(operationKey, stage) {
//   if (!operationKey) {
//     throw new Error("An organization report operation key is required.");
//   }

//   const lock = LockService.getScriptLock();

//   lock.waitLock(30000);

//   try {
//     const sheet = getOrganizationReportLogSheet_();

//     const operation = findOrganizationReportOperation_(sheet, operationKey);

//     if (!operation) {
//       throw new Error("The organization report operation could not be found.");
//     }

//     if (operation.status !== "PROCESSING") {
//       throw new Error(
//         `Cannot update progress for an operation with status "${operation.status}".`,
//       );
//     }

//     sheet
//       .getRange(operation.row, 8, 1, 2)
//       .setValues([[String(stage || ""), new Date()]]);

//     SpreadsheetApp.flush();
//   } finally {
//     lock.releaseLock();
//   }
// }

// backend/reports line 7093:

// function completeOrganizationReportOperation_(
//   operationKey,
//   file,
// ) {
//   if (!operationKey || !file) {
//     throw new Error(
//       "An operation key and verified organization report PDF are required.",
//     );
//   }

//   const lock = LockService.getScriptLock();

//   lock.waitLock(30000);

//   try {
//     const sheet = getOrganizationReportLogSheet_();

//     const operation = findOrganizationReportOperation_(
//       sheet,
//       operationKey,
//     );

//     if (!operation) {
//       throw new Error(
//         "The organization report operation could not be found.",
//       );
//     }

//     // Verify the file again immediately before completion.
//     const verifiedFile = getVerifiedOrganizationReportFile_(
//       file.getId(),
//       operationKey,
//     );

//     if (!verifiedFile) {
//       throw new Error(
//         "The organization report PDF failed final verification.",
//       );
//     }

//     if (
//       !["PROCESSING", "RETRYABLE", "FAILED", "COMPLETED"].includes(
//         operation.status,
//       )
//     ) {
//       throw new Error(
//         `Cannot complete an organization report with status "${operation.status}".`,
//       );
//     }

//     const fileUrl = verifiedFile.getUrl();

//     sheet.getRange(operation.row, 1, 1, 9).setValues([
//       [
//         operation.createdAt || new Date(),
//         operation.reportType,
//         operation.reportPeriod,
//         fileUrl,
//         operationKey,
//         "COMPLETED",
//         verifiedFile.getId(),
//         "Organization report completed",
//         new Date(),
//       ],
//     ]);

//     SpreadsheetApp.flush();

//     return {
//       success: true,
//       reusedExisting: operation.status === "COMPLETED",
//       reportType: operation.reportType.toLowerCase(),
//       reportPeriod: operation.reportPeriod,
//       reportUrl: fileUrl,
//       reportId: verifiedFile.getId(),
//     };
//   } finally {
//     lock.releaseLock();
//   }
// }

// backend/reports line 7631:

// function generateOrganizationReportPDF(
//   sessionId,
//   signature,
//   type,
//   month,
//   year,
//   requestId,
// ) {
//   const startedAt = new Date();

//   let operationKey = null;
//   let operationReserved = false;

//   try {
//     // 1. Admin authorization
//     requireAdminSession_(sessionId, signature);

//     // 2. Validate report type and request ID
//     const reportTypeInput = String(type || "")
//       .trim()
//       .toLowerCase();

//     if (!["monthly", "yearly"].includes(reportTypeInput)) {
//       throw new Error("Invalid organization report type.");
//     }

//     const reportType = reportTypeInput === "monthly" ? "Monthly" : "Yearly";

//     requestId = String(requestId || "").trim();

//     if (!requestId || requestId.length > 200) {
//       throw new Error("A valid report request ID is required.");
//     }

//     // 3. Validate report period
//     let reportPeriod;
//     let reportYear;
//     let reportMonth = null;
//     let reportMonthName = null;

//     if (reportType === "Monthly") {
//       const period = getMonthlyReportPeriod_(month, year);

//       reportYear = Number(period.year);
//       reportMonth = period.month;
//       reportMonthName = period.monthName;
//       reportPeriod = period.monthKey;
//     } else {
//       reportYear = Number(year);

//       const currentYear = new Date().getFullYear();

//       if (
//         !Number.isInteger(reportYear) ||
//         reportYear < 2024 ||
//         reportYear > currentYear
//       ) {
//         throw new Error("Invalid organization report year.");
//       }

//       reportPeriod = String(reportYear);

//       // The annual aggregation builder must exist before reserving.
//       if (typeof buildOrganizationYearlyReportData_ !== "function") {
//         throw new Error(
//           "The organization yearly report data builder has not been added yet.",
//         );
//       }
//     }

//     // 4. Validate organization report destination
//     getOrganizationReportFolder_();

//     // Keep the same request ID scoped to the admin session.
//     operationKey = `${String(sessionId)}:${requestId}`;

//     // 5. Reserve the operation before doing expensive work
//     const reservation = reserveOrganizationReportOperation_(
//       operationKey,
//       reportType,
//       reportPeriod,
//     );

//     if (!reservation.reserved) {
//       // Recover a completed or previously interrupted operation if possible.
//       const recovered = recoverOrganizationReportOperation_(operationKey);

//       if (recovered) {
//         return recovered;
//       }

//       throw new Error(
//         "This organization report request is already being processed. " +
//           "Please wait for the existing operation to finish.",
//       );
//     }

//     operationReserved = true;

//     const reportProgress = (stage) => {
//       updateOrganizationReportProgress_(
//         operationKey,
//         String(stage || "Processing organization report"),
//       );
//     };

//     // 6. Load every enabled manager
//     reportProgress("Loading enabled managers");

//     const managers = getOrganizationReportManagers_();

//     if (!managers.length) {
//       throw new Error(
//         "No enabled managers were found. The organization report cannot be generated.",
//       );
//     }

//     // 7. Strictly validate all manager source spreadsheets
//     reportProgress("Validating manager source spreadsheets");

//     validateOrganizationReportSourceSheets_(managers, reportType);

//     // 8. Build consolidated organization data
//     reportProgress("Aggregating organization report data");

//     let reportData;

//     if (reportType === "Monthly") {
//       reportData = buildOrganizationMonthlyReportData_(
//         managers,
//         reportMonth,
//         reportYear,
//         reportProgress,
//       );
//     } else {
//       reportData = buildOrganizationYearlyReportData_(
//         managers,
//         reportYear,
//         reportProgress,
//       );
//     }

//     // ---------------------------------------------------------
//     // FINAL ORGANIZATION COVERAGE VALIDATION
//     // ---------------------------------------------------------

//     const expectedManagerIds = managers.map((manager) =>
//       String(manager.managerId || "").trim(),
//     );

//     if (expectedManagerIds.some((id) => !id)) {
//       throw new Error(
//         "Organization report coverage validation failed. " +
//           "An enabled manager has a missing manager ID.",
//       );
//     }

//     const includedManagers = Array.isArray(reportData?.includedManagers)
//       ? reportData.includedManagers
//       : [];

//     const includedManagerIds = includedManagers.map((manager) =>
//       String(manager?.managerId || "").trim(),
//     );

//     const includedManagerIdSet = new Set(includedManagerIds);

//     const coverageValid =
//       reportData &&
//       reportData.reportScope === "Organization" &&
//       reportData.managerCount === managers.length &&
//       includedManagers.length === managers.length &&
//       includedManagerIdSet.size === managers.length &&
//       expectedManagerIds.every((managerId) =>
//         includedManagerIdSet.has(managerId),
//       );

//     if (!coverageValid) {
//       console.error("[Organization Report] Coverage validation failed:", {
//         reportScope: reportData?.reportScope ?? null,
//         expectedManagers: managers.length,
//         managerCount: reportData?.managerCount ?? null,
//         includedManagers: includedManagers.length,
//         expectedManagerIds,
//         includedManagerIds,
//       });

//       throw new Error(
//         "Organization report coverage validation failed. " +
//           "The report will not be generated.",
//       );
//     }

//     // 9. Render the organization PDF
//     reportProgress("Rendering organization PDF");

//     const pdfName =
//       reportType === "Monthly"
//         ? `OrganizationMonthlyReport_${reportPeriod}.pdf`
//         : `OrganizationYearlyReport_${reportYear}.pdf`;

//     const pdfBlob =
//       reportType === "Monthly"
//         ? createOrganizationMonthlyReportPdfBlob_(reportData, reportProgress)
//         : createOrganizationYearlyReportPdfBlob_(reportData, reportProgress);

//     // 10. Save, verify, and complete the operation
//     reportProgress("Saving and verifying organization PDF");

//     const result = saveOrganizationReportPDF_({
//       blob: pdfBlob,
//       pdfName,
//       operationKey,
//     });

//     return {
//       ...result,
//       success: true,
//       reportType,
//       reportPeriod,
//       reportName:
//         reportType === "Monthly"
//           ? `${reportMonthName} ${reportYear} Organization Report`
//           : `${reportYear} Organization Report`,
//       managerCount: managers.length,
//       includedManagers: reportData.includedManagers,
//     };
//   } catch (error) {
//     // Try recovery before marking a synchronous failure as retryable.
//     if (operationReserved && operationKey) {
//       try {
//         const recovered = recoverOrganizationReportOperation_(operationKey);

//         if (recovered) {
//           return recovered;
//         }
//       } catch (recoveryError) {
//         console.error("Organization report recovery failed:", recoveryError);
//       }

//       // The current execution has ended without a recoverable PDF.
//       // Allow a later request with the same request ID to retry.
//       try {
//         const lock = LockService.getScriptLock();

//         lock.waitLock(30000);

//         try {
//           const sheet = getOrganizationReportLogSheet_();
//           const operation = findOrganizationReportOperation_(
//             sheet,
//             operationKey,
//           );

//           if (operation && operation.status === "PROCESSING") {
//             sheet.getRange(operation.row, 6).setValue("RETRYABLE");
//             sheet
//               .getRange(operation.row, 8)
//               .setValue(
//                 `Generation failed: ${String(error.message || error).slice(0, 500)}`,
//               );
//             sheet.getRange(operation.row, 9).setValue(new Date());

//             SpreadsheetApp.flush();
//           }
//         } finally {
//           lock.releaseLock();
//         }
//       } catch (statusError) {
//         console.error(
//           "Could not update organization report operation status:",
//           statusError,
//         );
//       }
//     }

//     console.error("Organization report generation failed:", error);

//     const wrappedError = new Error(
//       `Organization ${String(type || "").trim()} report failed: ${
//         error?.message || error
//       }`,
//     );

//     wrappedError.cause = error;

//     throw wrappedError;
//   }
// }

// backend/reports line 7824:

// function reconcileOrganizationReportOperation(sessionId, signature, requestId) {
//   requireAdminSession_(sessionId, signature);

//   requestId = String(requestId || "").trim();

//   if (!requestId || requestId.length > 200) {
//     throw new Error("A valid report request ID is required.");
//   }

//   const operationKey = `${String(sessionId)}:${requestId}`;

//   // 1. Attempt file recovery before changing operation status.
//   const recovered = recoverOrganizationReportOperation_(operationKey);

//   if (recovered) {
//     return {
//       success: true,
//       status: "COMPLETED",
//       recovered: true,
//       result: recovered,
//     };
//   }

//   // 2. Inspect and update stale operations under a short lock.
//   const lock = LockService.getScriptLock();

//   lock.waitLock(30000);

//   try {
//     const sheet = getOrganizationReportLogSheet_();

//     const operation = findOrganizationReportOperation_(sheet, operationKey);

//     if (!operation) {
//       throw new Error("Organization report operation was not found.");
//     }

//     const rowValues = sheet.getRange(operation.row, 1, 1, 9).getValues()[0];

//     const status = String(rowValues[5] || "")
//       .trim()
//       .toUpperCase();

//     if (status === "COMPLETED") {
//       return {
//         success: true,
//         status: "COMPLETED",
//         recovered: false,
//         message: "The organization report is already completed.",
//       };
//     }

//     if (status === "RETRYABLE") {
//       return {
//         success: true,
//         status: "RETRYABLE",
//         recovered: false,
//         message: "The previous operation can be retried.",
//       };
//     }

//     if (status !== "PROCESSING") {
//       return {
//         success: true,
//         status,
//         recovered: false,
//         message: `The operation is currently ${status || "unknown"}.`,
//       };
//     }

//     // Prefer the last progress update; fall back to creation time.
//     const lastUpdated =
//       rowValues[8] instanceof Date
//         ? rowValues[8]
//         : rowValues[0] instanceof Date
//           ? rowValues[0]
//           : null;

//     if (!lastUpdated || isNaN(lastUpdated.getTime())) {
//       return {
//         success: true,
//         status: "PROCESSING",
//         recovered: false,
//         message:
//           "The operation timestamp could not be verified. No status change was made.",
//       };
//     }

//     const STALE_AFTER_MS = 35 * 60 * 1000;
//     const elapsedMs = Date.now() - lastUpdated.getTime();

//     if (elapsedMs < STALE_AFTER_MS) {
//       return {
//         success: true,
//         status: "PROCESSING",
//         recovered: false,
//         message:
//           "The operation has not exceeded the timeout recovery threshold.",
//       };
//     }

//     // 3. Mark stale operation as retryable.
//     sheet.getRange(operation.row, 6).setValue("RETRYABLE");

//     sheet
//       .getRange(operation.row, 8)
//       .setValue(
//         "Execution timed out or stopped unexpectedly. " +
//           "No recoverable PDF was found. This operation can be retried.",
//       );

//     sheet.getRange(operation.row, 9).setValue(new Date());

//     SpreadsheetApp.flush();

//     return {
//       success: true,
//       status: "RETRYABLE",
//       recovered: false,
//       message:
//         "The previous execution appears to have stopped. The operation can now be retried.",
//     };
//   } finally {
//     lock.releaseLock();
//   }
// }
