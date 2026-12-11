import { RouterModule } from "../routers.js";
import { AppUtils } from "../utils/utils.js";
import { ValidationModule } from "../utils/validations.js";
import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { DataTableModule } from "../components/data-table.js";
import { RequestManager } from "../requests/request-manager.js";

const settingsConfigurationPage = (() => {
  let initialized = false;
  const MODAL_ID = "#app-modal";

  const BACKUP_HISTORY_CACHE_KEY = "backup_history";
  const BACKUP_HISTORY_TABLE_ID = "backup-history-table";
  const BACKUP_HISTORY_TABLE_BODY_ID = "backup-history-body";
  const BACKUP_HISTORY_TABLE_TITLE = "Backup History";

  const OPERATION_LOGS_CACHE_KEY = "operationLogs";
  const OPERATION_LOGS_TABLE_ID = "operation-logs-table";
  const OPERATION_LOGS_TABLE_TITLE = "Operation Logs";
  const OPERATION_LOGS_TABLE_BODY_ID = "operation-logs-body";
  const OPERATION_LOGS_LIMIT = 200;
  let operationLogsAllRecords = [];

  const SETTINGS_CLICK_SELECTOR = [
    "[data-settings-action]",
    "#btnClearCache",
    "#btnSyncClient",
    "#btnSyncProjectLists",
    "#btnBackupAllSheets",
    "#btnSyncExternalClients",
    "#btnRefreshOperationLogs",
    "#btnOpenFormulaInjection",
    "#btnExportFormulaList",
  ].join(", ");

  const tabHandlers = {
    "#backups-tab-content": loadBackupHistory,
    "#logs-tab-content": loadOperationLogs,
  };

  function handleClick(e) {
    if (RouterModule.getCurrentPage() !== "settingsConfiguration") {
      return;
    }
    
    const btn = e.target.closest(SETTINGS_CLICK_SELECTOR);

    if (!btn) {
      return;
    }

    e.preventDefault();

    const settingsAction = btn.dataset.settingsAction;
    let el_id = btn.id;

    if (settingsAction) {
      el_id = settingsAction;
    }

    switch (el_id) {
      //main tab click
      case "btnClearCache":
        AppUtils.openConfirmationModal({
          ns: "clearCache",
          title: "Clear Application Cache?",
          message:
            "This will clear all temporary data from your browser's local storage. You may need to log in or reload configurations again.",
          onProceed: ($modal, $btn) => {
            clearCache($btn);
          },
        });
        break;

      case "btnSyncClient":
        AppUtils.openConfirmationModal({
          ns: "syncClient",
          title: "Sync Client Sheets?",
          message:
            "This will refresh and synchronize the client names on the main sheet. This could take a few moments to pull the latest records.",
          onProceed: ($modal, $btn) => {
            syncClientSheets($btn);
          },
        });
        break;

      case "btnSyncExternalClients":
        AppUtils.openConfirmationModal({
          ns: "syncClient",
          title: "Sync External Client Sheets?",
          message:
            "This will refresh and synchronize the client names and records from the registered external client sheets. This could take a few moments to pull the latest records.",
          onProceed: ($modal, $btn) => {
            syncExternalClientSheets($btn);
          },
        });
        break;

      case "btnSyncProjectLists":
        AppUtils.openConfirmationModal({
          ns: "syncProject",
          title: "Update Project List?",
          message:
            "This will refresh and synchronize the overall project list with the latest project records. This could take a few moments.",
          onProceed: ($modal, $btn) => {
            syncClientProjectsFromMain($btn);
          },
        });

        break;

      case "btnOpenFormulaInjection":
        openFormulaInjectionModal();
        break;

      case "create-manual-backup":
      case "btnBackupAllSheets":
        AppUtils.openConfirmationModal({
          ns: "backupAllSheets",
          title: "Create Admin Combined Backup?",
          message:
            "This will export the Google Sheets belonging to all enabled managers into one ZIP archive in the Admin Combined Backups folder. This process may take a few moments.",
          onProceed: ($modal, $btn) => {
            BackupAllSheets($btn);
          },
        });
        break;

      case "btnRefreshOperationLogs":
        refreshOperationLogs($(btn));
        break;

      case "sync-backup-history":
        refreshBackupHistory($(btn));
        break;

      case "btnExportFormulaList":
        openFormulaListExportModal();
        break;

      default:
        // Unknown button; ignore or log if needed
        break;
    }
  }

  function clearCache(btn) {
    const loading = AppUtils.setButtonLoading(btn, "Clearing cache");

    AppUtils.clearAppCache();

    AppUtils.showDashboardToast("App cache cleared successfully!", "success");

    AppUtils.closeModal(MODAL_ID);
    
    loading.setSuccess("Cleared Cache");
  }

  async function syncExternalClientSheets(btn) {
    const loading = AppUtils.setButtonLoading(btn, "Syncing sheets");

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "reconcileExternalSheets",
        args: [sessionId, signature],

        onSuccess: (result) => {
          const count = Array.isArray(result) ? result.length : 0;

          AppUtils.showDashboardToast(
            count
              ? `${count} external sheet(s) synchronized successfully.`
              : "External sheets are already synchronized.",
            "success",
          );

          loading.setSuccess("Clients Synced");

          AppUtils.closeModal(MODAL_ID);
        },

        onError: (err) => {
          console.error("reconcileExternalSheets failed:", err);

          AppUtils.showDashboardToast(
            "Failed to synchronize external client sheets. Please try again.",
            "error",
          );

          loading.restore();
        },
      });
    } catch (error) {
      loading.restore();

      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showDashboardToast(
        error?.message || "Failed to synchronize external sheets.",
        "error",
      );
    }
  }

  async function syncClientSheets(btn) {
    const loading = AppUtils.setButtonLoading(btn, "Syncing clients");

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "syncClientSheetList",
        args: [sessionId, signature],

        onSuccess: () => {
          AppUtils.showDashboardToast(
            "Client list synced successfully!",
            "success",
          );

          loading.setSuccess("Clients Synced");

          AppUtils.closeModal(MODAL_ID);
        },

        onError: (err) => {
          console.error("syncClientSheetList failed:", err);

          AppUtils.showDashboardToast(
            "Client list sync failed. Please try again.",
            "error",
          );

          loading.restore();
        },
      });
    } catch (error) {
      loading.restore();

      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showDashboardToast(
        error?.message || "Failed to synchronize client list.",
        "error",
      );
    }
  }

  async function syncClientProjectsFromMain(btn) {
    const loading = AppUtils.setButtonLoading(btn, "Updating projects");

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "syncClientProjects",
        args: [sessionId, signature],

        onSuccess: () => {
          AppUtils.showDashboardToast(
            "Project data updated successfully.",
            "success",
          );

          loading.setSuccess("Projects Updated");

          AppUtils.closeModal(MODAL_ID);
        },

        onError: (err) => {
          console.error("syncClientProjects failed:", err);

          AppUtils.showDashboardToast(
            "Failed to update project data. Please try again.",
            "error",
          );

          loading.restore();
        },
      });
    } catch (error) {
      loading.restore();

      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showDashboardToast(
        error?.message || "Failed to synchronize project list.",
        "error",
      );
    }
  }

  function BackupAllSheets(btn) {
    const loading = AppUtils.setButtonLoading(btn, "Queueing Backup");

    try {
      const requestId = RequestManager.enqueue(
        "admin-combined-backup",
        {},
        "Admin Combined Backup",
      );

      if (!requestId) {
        throw new Error("Unable to add the backup to Request Manager.");
      }

      loading.setSuccess("Queued");

      AppUtils.closeModal(MODAL_ID);

      AppUtils.showDashboardToast(
        "Admin combined backup added to Request Manager.",
        "success",
      );
    } catch (error) {
      loading.restore();

      AppUtils.showError(
        error?.message || "Unable to queue the admin combined backup.",
      );
    }
  }

  function loadBackupHistory() {
    const cached = AppUtils.cacheGet(BACKUP_HISTORY_CACHE_KEY);

    if (Array.isArray(cached) && cached.length > 0) {
      renderBackupHistory(cached);

      refreshBackupHistoryInBackground(cached);

      return;
    }

    DataTableModule.showLoader(BACKUP_HISTORY_TABLE_ID);

    fetchBackupHistory();
  }

  async function fetchBackupHistory(callback = null, forceRefresh = false) {
    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        BACKUP_HISTORY_CACHE_KEY,
        "getBackupHistory",
        [sessionId, signature],
        (result) => {
          // console.log("[BackupHistory] Backend result:", result);
          // console.log("[BackupHistory] Result success:", result?.success);
          // console.log("[BackupHistory] Backups:", result?.backups?.length);

          if (!result?.success || !Array.isArray(result.backups)) {
            AppUtils.showDashboardToast(
              "Unable to load backup history.",
              "error",
            );
            return;
          }

          updateBackupDestinationStatus(result);
          renderBackupHistory(result.backups, callback);
        },
        false,
        forceRefresh,
      );
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Failed to load backup history.");
    }
  }

  function renderBackupHistory(backups, callback = null) {
    const tbody = document.getElementById(BACKUP_HISTORY_TABLE_BODY_ID);
    const message = document.getElementById("backup-history-message");

    if (!tbody || !message) {
      console.error("[BackupHistory] Required DOM elements missing:", {
        tbodyId: BACKUP_HISTORY_TABLE_BODY_ID,
        tbodyFound: Boolean(tbody),
        messageFound: Boolean(message),
        tableFound: Boolean(document.getElementById(BACKUP_HISTORY_TABLE_ID)),
      });
      return;
    }

    // console.log("[BackupHistory] Rendering", backups?.length, "records");

    DataTableModule.hideLoader(BACKUP_HISTORY_TABLE_ID);

    updateBackupSummary(backups);

    // Destroy only if already initialized
    if ($.fn.DataTable.isDataTable("#" + BACKUP_HISTORY_TABLE_ID)) {
      DataTableModule.destroy(BACKUP_HISTORY_TABLE_ID);
    }

    tbody.innerHTML = "";

    if (!Array.isArray(backups) || backups.length === 0) {
      DataTableModule.showEmpty(
        BACKUP_HISTORY_TABLE_ID,
        "No backups have been created yet.",
      );
      message.textContent = "No backup records found.";
      return;
    }

    message.textContent = `${backups.length} backup(s) found across all destinations.`;

    backups.forEach((backup) => {
      tbody.appendChild(createBackupHistoryRow(backup));
    });

    // Initialize the table with a small delay to ensure the tab is visible
    // and DataTables can properly calculate dimensions
    setTimeout(() => {
      DataTableModule.init({
        title: BACKUP_HISTORY_TABLE_TITLE,
        tableId: "#" + BACKUP_HISTORY_TABLE_ID,
        debug: false,
        options: {
          paging: false,
          scrollY: "420px",
          layout: {
            topStart: null,
            topEnd: null,
            bottomStart: ["info"],
            bottomEnd: ["search"],
          },
          columnAlignments: {
            0: "left",
          },
        },
      });
    }, 50);
  }

  function createBackupHistoryRow(backup) {
    const row = document.createElement("tr");

    const dateCell = document.createElement("td");
    dateCell.textContent = backup.createdAtLabel || "—";

    const nameCell = document.createElement("td");
    nameCell.textContent = backup.name || "Unnamed backup";

    const filesCell = document.createElement("td");
    filesCell.textContent = String(backup.fileCount ?? 0);

    const actionsCell = document.createElement("td");
    actionsCell.className = "action-btn-group";

    actionsCell.appendChild(createBackupDownloadAction(backup));;

    row.append(dateCell, nameCell, filesCell, actionsCell);

    return row;
  }
  
  function createBackupDownloadAction(backup) {
    const link = document.createElement("a");
    const zipUrl = backup.zipDownloadUrl || backup.zipUrl;

    link.className = "btn btn-link p-0 border-0";

    if (zipUrl) {
      // Existing ZIP backup.
      link.href = zipUrl;
      link.title = "Download backup ZIP";
      link.setAttribute("aria-label", `Download ${backup.name || "backup ZIP"}`);
    } else if (backup.folderUrl) {
      // Native Drive backup: open its folder.
      link.href = backup.folderUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.title = "Open backup folder";
      link.setAttribute("aria-label", `Open ${backup.name || "backup folder"}`);
    } else {
      link.href = "#";
      link.classList.add("disabled");
      link.setAttribute("aria-disabled", "true");
      link.title = "Backup is not available";
    }

    const icon = document.createElement("i");

    icon.className = zipUrl ? "pe-7s-download" : "pe-7s-folder";

    icon.setAttribute("aria-hidden", "true");

    link.appendChild(icon);

    return link;
  }

  function updateBackupSummary(backups) {
    const totalCount = document.getElementById("backup-total-count");

    const latestDate = document.getElementById("backup-latest-date");

    if (totalCount) {
      totalCount.textContent = backups.length;
    }

    if (latestDate) {
      latestDate.textContent = backups[0]?.createdAtLabel || "No backups yet";
    }
  }

  function updateBackupDestinationStatus(result) {
    const destinationStatus = document.getElementById(
      "backup-destination-status",
    );

    if (!destinationStatus) {
      return;
    }

    const configured = Boolean(result?.success && result?.destinationUrl);

    destinationStatus.textContent = configured
      ? "Configured"
      : result?.success
        ? "Not configured"
        : "Unable to verify";

    destinationStatus.classList.toggle("text-success", configured);
    destinationStatus.classList.toggle(
      "text-danger",
      result?.success === true && !configured,
    );

    destinationStatus.classList.toggle(
      "text-muted",
      !configured && result?.success !== true,
    );

    destinationStatus.title = configured ? result.destinationUrl : "";
  }

  async function refreshBackupHistory(button = null, callback = null) {
    const loading = button?.length
      ? AppUtils.setButtonLoading(button[0], false, true)
      : null;

    DataTableModule.showLoader(BACKUP_HISTORY_TABLE_ID);
    AppUtils.cacheClear(BACKUP_HISTORY_CACHE_KEY);

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        BACKUP_HISTORY_CACHE_KEY,
        "getBackupHistory",
        [sessionId, signature],
        (result) => {
          loading?.restore();

          if (!result?.success || !Array.isArray(result.backups)) {
            AppUtils.showDashboardToast(
              "Something went wrong refreshing backup history!",
              "error",
            );
            return;
          }

          updateBackupDestinationStatus(result);
          renderBackupHistory(result.backups, callback);
        },
        false,
        true,
      );
    } catch (error) {
      loading?.restore();

      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Failed to refresh backup history.");
    }
  }

  async function refreshBackupHistoryInBackground(cached) {
    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        BACKUP_HISTORY_CACHE_KEY,
        "getBackupHistory",
        [sessionId, signature],
        (result) => {
          if (!result?.success || !Array.isArray(result.backups)) {
            return;
          }

          const fresh = result.backups;

          if (JSON.stringify(fresh) === JSON.stringify(cached)) {
            return;
          }

          updateBackupDestinationStatus(result);
          renderBackupHistory(fresh);
        },
        false,
        true,
      );
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      console.error("[BackupHistory] Background refresh failed:", error);
    }
  }

  function loadOperationLogs(forceRefresh = false, button = null) {
    const cached = getCachedOperationLogs();

    if (!forceRefresh && cached) {
      renderOperationLogs(cached);
      return;
    }

    if (forceRefresh) {
      AppUtils.cacheClear(OPERATION_LOGS_CACHE_KEY);
    }

    const loading = button?.length
      ? AppUtils.setButtonLoading(button[0], false, true)
      : null;

    DataTableModule.showLoader(OPERATION_LOGS_TABLE_ID);

    getAuthArgs()
      .then(([sessionId, signature]) => {
        AppUtils.cachedGScriptCall(
          OPERATION_LOGS_CACHE_KEY,
          "getOperationLogHistory",
          [sessionId, signature, OPERATION_LOGS_LIMIT],
          (result) => {
            loading?.restore();

            if (!result?.success || !Array.isArray(result.logs)) {
              AppUtils.showDashboardToast(
                "Unable to load operation logs.",
                "error",
              );
              return;
            }

            renderOperationLogs(result.logs);
          },
          false,
          true,
        );
      })
      .catch((error) => {
        loading?.restore();

        if (handleInvalidSessionError(error)) {
          return;
        }

        AppUtils.showError(error?.message || "Failed to load operation logs.");
      });
  }

  function refreshOperationLogs(button = null) {
    loadOperationLogs(true, button);
  }

  function renderOperationLogs(logs) {
    operationLogsAllRecords = Array.isArray(logs) ? [...logs] : [];

    const tbody = document.getElementById(OPERATION_LOGS_TABLE_BODY_ID);
    const message = document.getElementById("operation-log-message");

    if (!tbody || !message || !Array.isArray(logs)) {
      console.error("[OperationLogs] Cannot render logs:", {
        tbodyFound: Boolean(tbody),
        messageFound: Boolean(message),
        logsIsArray: Array.isArray(logs),
      });
      return;
    }

    const tableSelector = `#${OPERATION_LOGS_TABLE_ID}`;

    DataTableModule.hideLoader(OPERATION_LOGS_TABLE_ID);

    if ($.fn.DataTable.isDataTable(tableSelector)) {
      DataTableModule.destroy(OPERATION_LOGS_TABLE_ID);
    }

    tbody.replaceChildren();

    logs.forEach((log) => {
      tbody.appendChild(createOperationLogRow(log));
    });

    message.textContent = `${logs.length} record(s) loaded.`;

    setTimeout(() => {
      const tableElement = document.getElementById(OPERATION_LOGS_TABLE_ID);

      if (!tableElement?.isConnected) {
        console.warn("[OperationLogs] Table is no longer in the document.");
        return;
      }

      const instance = DataTableModule.init({
        title: OPERATION_LOGS_TABLE_TITLE,
        tableId: tableSelector,
        debug: false,
        options: {
          paging: false,
          scrollY: "80vh",
          order: [[0, "desc"]],
          layout: {
            topStart: null,
            topEnd: null,
            bottomStart: ["info"],
            bottomEnd: ["search"],
          },
        },
      });

      if (instance) {
        applyOperationLogFilters();
      }
    }, 50);
  }

  function applyOperationLogFilters() {
    const categoryElement = document.getElementById("operation-log-category");
    const statusElement = document.getElementById("operation-log-status");
    const message = document.getElementById("operation-log-message");

    const table = DataTableModule.getInstance(`#${OPERATION_LOGS_TABLE_ID}`);

    if (!categoryElement || !statusElement || !table) {
      console.warn("[OperationLogs] Filter dependencies missing.");
      return;
    }

    const selectedCategory = categoryElement.value.trim().toUpperCase();
    const selectedStatus = statusElement.value.trim().toUpperCase();

    const category = selectedCategory === "ALL" ? "" : selectedCategory;
    const status = selectedStatus === "ALL" ? "" : selectedStatus;

    const filteredLogs = operationLogsAllRecords.filter((log) => {
      const logCategory = String(log.category ?? "")
        .trim()
        .toUpperCase();
      const logStatus = String(log.status ?? "")
        .trim()
        .toUpperCase();

      return (
        (!category || logCategory === category) &&
        (!status || logStatus === status)
      );
    });

    // Replace the table's data without reinitializing DataTables.
    table.clear();

    filteredLogs.forEach((log) => {
      table.row.add(createOperationLogRow(log));
    });

    table.draw();

    if (message) {
      message.textContent = filteredLogs.length
        ? `${filteredLogs.length} record(s) shown from ${operationLogsAllRecords.length} loaded.`
        : `No logs match the selected filters. ${operationLogsAllRecords.length} record(s) loaded.`;
    }
  }

  function getCachedOperationLogs() {
    const cached = AppUtils.cacheGet(OPERATION_LOGS_CACHE_KEY);

    if (Array.isArray(cached)) {
      return cached;
    }

    if (Array.isArray(cached?.logs)) {
      return cached.logs;
    }

    return null;
  }

  function createOperationLogRow(log) {
    const row = document.createElement("tr");

    const timestampCell = document.createElement("td");
    timestampCell.textContent = formatOperationLogTimestamp(log.timestamp);

    // Sort by the actual timestamp, not the displayed date string.
    const timestamp = new Date(log.timestamp).getTime();

    timestampCell.setAttribute(
      "data-order",
      Number.isFinite(timestamp) ? String(timestamp) : "0",
    );

    const categoryCell = document.createElement("td");
    categoryCell.textContent = log.category || "GENERAL";

    const operationCell = document.createElement("td");
    operationCell.textContent = log.operation || "UNKNOWN";

    const statusCell = document.createElement("td");
    const badge = document.createElement("span");

    const statusClasses = {
      SUCCESS: "bg-success",
      PARTIAL: "bg-warning text-dark",
      FAILED: "bg-danger",
    };

    badge.className = `badge ${statusClasses[log.status] || "bg-secondary"}`;

    badge.textContent = log.status || "UNKNOWN";
    statusCell.appendChild(badge);

    const targetCell = document.createElement("td");
    targetCell.textContent = log.target || "—";

    const detailsCell = document.createElement("td");
    detailsCell.className = "text-wrap";

    const message = document.createElement("div");
    message.textContent = log.message || "No additional details.";

    detailsCell.appendChild(message);

    if (log.error) {
      const errorDetails = document.createElement("details");
      errorDetails.className = "mt-2";

      const summary = document.createElement("summary");
      summary.className = "text-danger";
      summary.textContent = "View error";

      const errorText = document.createElement("pre");
      errorText.className = "small text-wrap mt-2 mb-0";
      errorText.style.whiteSpace = "pre-wrap";
      errorText.textContent = log.error;

      errorDetails.append(summary, errorText);
      detailsCell.appendChild(errorDetails);
    }

    const metadata = document.createElement("div");
    metadata.className = "text-muted small mt-2";
    metadata.textContent =
      `${log.trigger || "UNKNOWN"} · ${Number(log.durationMs) || 0} ms` +
      ` · Processed: ${Number(log.processed) || 0}` +
      ` · Succeeded: ${Number(log.succeeded) || 0}` +
      ` · Failed: ${Number(log.failed) || 0}`;

    detailsCell.appendChild(metadata);

    row.append(
      timestampCell,
      categoryCell,
      operationCell,
      statusCell,
      targetCell,
      detailsCell,
    );

    return row;
  }

  function formatOperationLogTimestamp(value) {
    if (!value) {
      return "—";
    }

    const date = new Date(value);

    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }

  function handleIntegrationListClick(e) {
    const item = e.target.closest(".integration-list-item");
    if (!item) {return;}

    // Ignore "Coming soon" item
    if (item.classList.contains("integration-list-item-coming")) {return;}

    const integration = item.getAttribute("data-integration");
    if (!integration) {return;}

    // Store which integration was clicked
    AppUtils.cacheSet("selectedIntegration", integration);

    // Navigate to integrations page
    RouterModule.go("integrationsConfiguration");
  }

  function openFormulaInjectionModal() {
    const ns = ".formulaInjection";

    AppUtils.openModal(MODAL_ID, {
      size: "md",
      placement: "center",

      header: `
        <div>
          <div class="fw-bold">Formula Injection</div>
          <div class="text-muted small">
            Deploy formulas to selected Google Sheets.
          </div>
        </div>
      `,

      body: `
        <!-- STEP 1: CONFIGURATION -->
        <div id="formula-injection-main">

          <div class="mb-3">
            <label for="formulaInjectionMode" class="form-label">
              Deployment Mode
            </label>

            <select
              id="formulaInjectionMode"
              class="form-control js-select2"
              data-placeholder="Select deployment mode"
            >
              <option value="manual">Manual Formula Injection</option>
              <option value="clone">Clone Template Tab</option>
            </select>
          </div>

          <div class="mb-3">
            <label for="formulaInjectionTarget" class="form-label">
              Spreadsheet Target
            </label>

            <select
              id="formulaInjectionTarget"
              class="form-control js-select2"
              data-placeholder="Select spreadsheet target"
            >
              <option value=""></option>
              <option value="main">Main Sheets</option>
              <option value="external-main">External Client Sheets</option>
            </select>
          </div>

          <div class="mb-3">
            <label class="form-label d-block">
              Deployment Scope
            </label>

            <div
              id="formulaInjectionScopeOptions"
              class="d-flex flex-column gap-2"
            >
              <!-- Options are rendered according to the selected target. -->
            </div>
          </div>

          <div
            class="mb-3 d-none"
            id="formulaIndividualSheetGroup"
          >
            <label for="formulaIndividualSheetName" class="form-label">
              Template Sheet Tab
            </label>

            <select
              id="formulaIndividualSheetName"
              class="form-control js-select2"
              data-placeholder="Select template sheet tab"
              disabled
            >
              <option value=""></option>
            </select>

            <div class="form-text" id="formulaSheetHelp">
              Select the exact tab to update across applicable manager spreadsheets.
            </div>
          </div>

          <div class="mb-3 d-none" id="formulaCloneModeGroup">
            <label for="formulaCloneMode" class="form-label">
              Clone Operation
            </label>

            <select
              id="formulaCloneMode"
              class="form-control js-select2"
              data-placeholder="Select clone operation"
            >
              <option value="full">Full Copy — Formulas, Values & Formatting</option>
              <option value="formulas">Formulas Only</option>
              <option value="formatting">Formatting Only</option>
            </select>

            <div class="form-text">
              Only the selected template tab will be copied to matching existing
              destination tabs. Other tabs will not be affected.
            </div>
          </div>

          <div id="formulaManualFields">
            <div class="mb-3">
              <label
                for="formulaInjectionCell"
                class="form-label"
              >
                Cell Reference
              </label>

              <input
                type="text"
                class="form-control"
                id="formulaInjectionCell"
                placeholder="B39"
                autocomplete="off"
              >

              <div class="form-text">
                Example: B39, N18, or AB25.
              </div>
            </div>

            <div class="mb-3">
              <label
                for="formulaInjectionValue"
                class="form-label"
              >
                Formula
              </label>

              <textarea
                class="form-control"
                id="formulaInjectionValue"
                rows="8"
                style="height: 200px;"
                placeholder='=COUNTIF(B41:B,"<>")'
              ></textarea>
            </div>
          </div>

          <div class="small text-muted" id="formulaInjectionHelp">
            Review the deployment target and formula carefully before proceeding.
          </div>
        </div>

        <!-- STEP 2: REVIEW -->
        <div id="formula-injection-review" class="d-none">

          <h5 class="modal-title mb-2">
            <strong>Review Formula Injection</strong>
          </h5>

          <p class="text-muted">
            Please verify the following details before applying the formula.
          </p>

          <div class="border rounded p-3 mb-3">
            <div class="mb-3">
              <div class="small text-muted">Spreadsheet Target</div>
              <div
                class="fw-bold"
                id="formulaReviewTarget"
              ></div>
            </div>

            <div class="mb-3">
              <div class="small text-muted">Deployment Scope</div>
              <div
                class="fw-bold"
                id="formulaReviewScope"
              ></div>
            </div>

            <div
              class="mb-3 d-none"
              id="formulaReviewSheetGroup"
            >
              <div class="small text-muted">Sheet Tab Name</div>
              <div
                class="fw-bold"
                id="formulaReviewSheet"
              ></div>
            </div>

            <div class="mb-3">
              <div class="small text-muted">Cell Reference</div>
              <div
                class="fw-bold"
                id="formulaReviewCell"
              ></div>
            </div>

            <div>
              <div class="small text-muted mb-1">Formula</div>
              <pre
                id="formulaReviewValue"
                class="bg-light rounded p-2 mb-0 scroll-area-sm"
                style="white-space: pre-wrap; overflow-wrap: anywhere;"
              ></pre>
            </div>
          </div>

          <div class="alert alert-warning small mb-0">
            This operation may update multiple spreadsheets. Make sure the
            target and formula are correct before continuing.
          </div>
        </div>

        <div id="formulaCloneReviewScreen" class="d-none">
          <div class="mb-4">
            <h5 class="mb-1">Review Template Clone</h5>
            <p class="text-muted mb-0">
              Review the deployment details and backup plan before proceeding.
            </p>
          </div>

          <div class="card card-shadow-sm border-0 mb-3">
            <div class="card-body">
              <div id="formulaCloneReviewDetails"></div>
            </div>
          </div>

          <div class="card card-shadow-sm border-0 mb-3">
            <div class="card-body">
              <h6 class="mb-2">Destination Sheets</h6>
              <div id="formulaCloneReviewDestinations"></div>
            </div>
          </div>

          <div class="card card-shadow-sm border-0 mb-3">
            <div class="card-body">
              <h6 class="mb-2">Backup Plan</h6>
              <p class="mb-1">
                <i class="pe-7s-file"></i>
                Spreadsheet backups for every eligible destination
              </p>
              <p class="mb-0">
                <i class="pe-7s-note2"></i>
                TXT audit backup containing existing formulas and static values
              </p>
              <small class="text-muted">
                Both backup types will be saved in your configured Google Drive backup folder
                before any destination is modified.
              </small>
            </div>
          </div>

          <div class="alert alert-warning mb-0">
            <strong>Important:</strong> This operation will modify the selected destination
            tabs. Confirm only after reviewing the destinations and backup plan.
          </div>
        </div>
      `,

      footer: `
        <!-- STEP 1 ACTIONS -->
        <div
          id="formula-injection-main-footer"
          class="d-flex gap-2"
        >
          <button
            type="button"
            class="btn btn-secondary btn-cancel"
          >
            Cancel
          </button>

          <button
            type="button"
            class="btn btn-gc btn-review-formula"
          >
            Review Formula
          </button>
        </div>

        <!-- STEP 2 ACTIONS -->
        <div
          id="formula-injection-review-footer"
          class="d-flex gap-2 d-none"
        >
          <button
            type="button"
            class="btn btn-secondary btn-modal-back"
          >
            Back
          </button>

          <button
            type="button"
            class="btn btn-success btn-proceed"
          >
            Proceed
          </button>
        </div>

        <button
          type="button"
          class="btn btn-primary btn-preview-clone d-none"
        >
          <i class="fa fa-eye me-1"></i>
          Preview & Backup
        </button>

        <button type="button" class="btn btn-light btn-back-clone d-none">
          Back
        </button>

        <button type="button" class="btn btn-primary btn-confirm-clone d-none">
          Confirm & Deploy
        </button>
      `,

      review: {
        enabled: true,

        selectors: {
          main: "#formula-injection-main, #formula-injection-main-footer",
          review: "#formula-injection-review, #formula-injection-review-footer",
          trigger: ".btn-review-formula",
          back: ".btn-modal-back",
          proceed: ".btn-proceed",
        },

        // Validate and capture the exact values being reviewed.
        getData($modal) {
          return getFormulaInjectionFormData($modal);
        },

        // Populate the review screen.
        onReview($modal, data) {
          const targetLabels = {
            main: "Main Sheets",
            "external-main": "External Client Sheets",
          };

          const scopeLabels = {
            all:
              data.target === "external-main"
                ? "All Client Sheets (Internal Tabs)"
                : "All Client Sheets",
            project: "Project Tab",
            individual: "Specific Sheet Tab",
          };

          $modal
            .find("#formulaReviewTarget")
            .text(targetLabels[data.target] || data.target);

          $modal
            .find("#formulaReviewScope")
            .text(scopeLabels[data.scope] || data.scope);

          $modal
            .find("#formulaReviewSheetGroup")
            .toggleClass("d-none", data.scope !== "individual");

          $modal.find("#formulaReviewSheet").text(data.sheetName || "");
          $modal.find("#formulaReviewCell").text(data.cellRef);
          $modal.find("#formulaReviewValue").text(data.formula);
        },

        onProceed($modal, data, $btn, controls) {
          return submitFormulaInjection($modal, $btn, data, controls);
        },
      },

      onOpen($modal) {
        $modal.off(ns);

        renderFormulaInjectionScopes($modal);
        syncFormulaInjectionMode($modal);

        $modal.on(`change${ns}`, "#formulaInjectionTarget", () => {
          renderFormulaInjectionScopes($modal);
          loadFormulaInjectionSheetOptions($modal);
        });

        $modal.on(`change${ns}`, "#formulaInjectionMode", () => {
          syncFormulaInjectionMode($modal);
        });

        $modal.on(`change${ns}`, '[name="formulaInjectionScope"]', () => {
          syncFormulaInjectionScope($modal);
        });

        $modal.on(`change${ns}`, "#formulaIndividualSheetName", function () {
          $(this).removeClass("is-invalid");
        });

        $modal.on(`click${ns}`, ".btn-cancel", () => {
          AppUtils.closeModal(MODAL_ID);
        });

        $modal.on(`click${ns}`, ".btn-preview-clone", function () {
          previewAndExecuteFormulaClone($modal, $(this));
        });

        $modal.on(`click${ns}`, ".btn-back-clone", function () {
          $modal.find("#formulaCloneReviewScreen").addClass("d-none");
          $modal.find("#formula-injection-main").removeClass("d-none");

          $modal.find("#formula-injection-main-footer").removeClass("d-none");
          $modal.find(".btn-back-clone, .btn-confirm-clone").addClass("d-none");
          $modal.find(".btn-preview-clone").removeClass("d-none");
        });

        $modal.on(`click${ns}`, ".btn-confirm-clone", function () {
          const config = $modal.data("formulaCloneReview");

          if (!config) {
            AppUtils.showError("Please preview the clone operation first.");
            return;
          }

          executeFormulaCloneRequest({
            target: config.target,
            sheetName: config.sheetName,
            cloneMode: config.cloneMode,
          });
        });
      },

      onClose($modal) {
        $modal.off(ns);
      },
    });
  }

  function renderFormulaInjectionScopes($modal) {
    const target = String(
      $modal.find("#formulaInjectionTarget").val() || "",
    ).trim();

    const $options = $modal.find("#formulaInjectionScopeOptions");
    const currentScope = String(
      $modal.find('[name="formulaInjectionScope"]:checked').val() || "",
    );

    const scopeOptions = {
      main: [
        {
          value: "all",
          label: "All Client Sheets",
        },
        {
          value: "individual",
          label: "Specific Sheet Tab",
        },
      ],

      "external-main": [
        {
          value: "all",
          label: "All Client Sheets (Internal Tabs)",
        },
        {
          value: "project",
          label: "Project Tab",
        },
        {
          value: "individual",
          label: "Specific Sheet Tab",
        },
      ],
    };

    const options = scopeOptions[target] || [];

    $options.html(
      options
        .map(
          (option, index) => `
          <div class="custom-control custom-radio">
            <input
              type="radio"
              class="custom-control-input"
              id="formulaScope${option.value}"
              name="formulaInjectionScope"
              value="${option.value}"
              ${currentScope === option.value || (!options.some((item) => item.value === currentScope) && index === 0) ? "checked" : ""}
            >
            <label
              class="custom-control-label"
              for="formulaScope${option.value}"
            >
              ${option.label}
            </label>
          </div>
        `,
        )
        .join(""),
    );

    syncFormulaInjectionScope($modal);
    syncFormulaInjectionMode($modal);
  }

  function renderFormulaCloneReview($modal, config) {
    const { target, sheetName, cloneMode, preview } = config;

    const targetLabel =
      target === "main" ? "Main Sheets" : "External Client Sheets";

    const modeLabels = {
      full: "Full Copy",
      formulas: "Formulas Only",
      formatting: "Formatting Only",
    };

    const eligible = preview.eligible || [];
    const skipped = preview.skipped || [];

    const escape = (value) => AppUtils.escapeHtml(String(value ?? ""));

    $modal.find("#formulaCloneReviewDetails").html(`
    <div class="row">
      <div class="col-md-6 mb-3">
        <small class="text-muted d-block">Target</small>
        <strong>${escape(targetLabel)}</strong>
      </div>

      <div class="col-md-6 mb-3">
        <small class="text-muted d-block">Template Tab</small>
        <strong>${escape(sheetName)}</strong>
      </div>

      <div class="col-md-6 mb-3">
        <small class="text-muted d-block">Clone Operation</small>
        <strong>${escape(modeLabels[cloneMode] || cloneMode)}</strong>
      </div>

      <div class="col-md-6 mb-3">
        <small class="text-muted d-block">Eligible Destinations</small>
        <strong>${eligible.length}</strong>
      </div>

      <div class="col-md-6">
        <small class="text-muted d-block">Skipped Destinations</small>
        <strong>${skipped.length}</strong>
      </div>
    </div>
  `);

    const destinationRows = eligible
      .map(
        (item) => `
    <div class="d-flex justify-content-between align-items-center border-bottom py-2">
      <span>${escape(item.spreadsheetName || item.name || "Spreadsheet")}</span>
      <span class="text-muted">${escape(item.sheetName || sheetName)}</span>
    </div>
  `,
      )
      .join("");

    const skippedRows = skipped
      .map(
        (item) => `
    <div class="d-flex justify-content-between align-items-center border-bottom py-2">
      <span>${escape(item.spreadsheetName || item.name || "Spreadsheet")}</span>
      <small class="text-muted">${escape(item.reason || "Skipped")}</small>
    </div>
  `,
      )
      .join("");

    $modal.find("#formulaCloneReviewDestinations").html(`
    ${destinationRows || '<p class="text-muted mb-0">No eligible destinations found.</p>'}

    ${
      skipped.length
        ? `
      <div class="mt-3">
        <strong class="text-warning">Skipped</strong>
        ${skippedRows}
      </div>
    `
        : ""
    }
  `);
  }

  function syncFormulaInjectionMode($modal) {
    const mode = String($modal.find("#formulaInjectionMode").val() || "manual");

    const isClone = mode === "clone";

    $modal
      .find("#formulaInjectionScopeOptions")
      .closest(".mb-3")
      .toggleClass("d-none", isClone);

    $modal.find("#formulaManualFields").toggleClass("d-none", isClone);

    $modal.find("#formulaCloneModeGroup").toggleClass("d-none", !isClone);

    $modal.find(".btn-review-formula").toggleClass("d-none", isClone);

    $modal.find(".btn-preview-clone").toggleClass("d-none", !isClone);

    $modal
      .find("#formulaInjectionHelp")
      .text(
        isClone
          ? "Only the selected template tab will be deployed. Existing destination tabs will be backed up before changes."
          : "Review the deployment target and formula carefully before proceeding.",
      );

    syncFormulaInjectionScope($modal);
  }

  function syncFormulaInjectionScope($modal) {
    const mode = String($modal.find("#formulaInjectionMode").val() || "manual");

    const scope = String(
      $modal.find('[name="formulaInjectionScope"]:checked').val() || "",
    );

    const showSheet =
      mode === "clone" || (mode === "manual" && scope === "individual");

    $modal
      .find("#formulaIndividualSheetGroup")
      .toggleClass("d-none", !showSheet);

    if (!showSheet) {
      $modal.find("#formulaIndividualSheetName").removeClass("is-invalid");
    }
  }

  async function loadFormulaInjectionSheetOptions($modal) {
    const target = String(
      $modal.find("#formulaInjectionTarget").val() || "",
    ).trim();

    const $sheet = $modal.find("#formulaIndividualSheetName");

    $sheet
      .empty()
      .append('<option value=""></option>')
      .prop("disabled", true)
      .trigger("change");

    if (!target) {return;}

    // The formula export endpoint expects "external", not "external-main".
    const exportTarget = target === "external-main" ? "external" : "main";

    const requestId = ($modal.data("formulaSheetRequestId") || 0) + 1;

    $modal.data("formulaSheetRequestId", requestId);

    $sheet
      .append('<option value="">Loading sheet tabs...</option>')
      .trigger("change.select2");

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "getFormulaExportSheetOptions",
        args: [sessionId, signature, exportTarget],

        onSuccess: (result) => {
          // Ignore responses belonging to an earlier target selection.
          if (requestId !== $modal.data("formulaSheetRequestId")) {
            return;
          }

          $sheet.empty().append('<option value=""></option>');

          if (!result?.success || !Array.isArray(result.sheets)) {
            $sheet.prop("disabled", true).trigger("change.select2");

            AppUtils.showDashboardToast(
              "Unable to load template sheet tabs.",
              "error",
            );
            return;
          }

          result.sheets.forEach((name) => {
            $("<option>").val(name).text(name).appendTo($sheet);
          });

          $sheet
            .prop("disabled", result.sheets.length === 0)
            .trigger("change.select2");

          if (!result.sheets.length) {
            AppUtils.showDashboardToast(
              "No sheet tabs were found in the selected template.",
              "error",
            );
          }
        },

        onError: (error) => {
          if (requestId !== $modal.data("formulaSheetRequestId")) {
            return;
          }

          $sheet
            .empty()
            .append('<option value=""></option>')
            .prop("disabled", true)
            .trigger("change.select2");

          if (handleInvalidSessionError(error)) {return;}

          console.error("Formula injection sheet options failed:", error);

          AppUtils.showDashboardToast(
            error?.message || "Failed to load sheet tabs.",
            "error",
          );
        },
      });
    } catch (error) {
      if (handleInvalidSessionError(error)) {return;}

      console.error("Formula injection sheet authentication failed:", error);

      AppUtils.showDashboardToast(
        error?.message || "Failed to authenticate.",
        "error",
      );
    }
  }

  function getFormulaInjectionFormData($modal) {
    const $target = $modal.find("#formulaInjectionTarget");
    const $sheetName = $modal.find("#formulaIndividualSheetName");
    const $cellRef = $modal.find("#formulaInjectionCell");
    const $formula = $modal.find("#formulaInjectionValue");

    const target = String($target.val() || "").trim();

    const scope = String(
      $modal.find('[name="formulaInjectionScope"]:checked').val() || "",
    ).trim();

    const sheetName = String($sheetName.val() || "").trim();

    $target.removeClass("is-invalid");
    $sheetName.removeClass("is-invalid");
    $cellRef.removeClass("is-invalid");
    $formula.removeClass("is-invalid");

    const validScopes = {
      main: ["all", "individual"],
      "external-main": ["all", "project", "individual"],
    };

    let isValid = true;
    let errorMessage = "";

    if (!Object.prototype.hasOwnProperty.call(validScopes, target)) {
      $target.addClass("is-invalid");
      isValid = false;
      errorMessage = "Please select a spreadsheet target.";
    } else if (!validScopes[target].includes(scope)) {
      isValid = false;
      errorMessage = "Please select a valid deployment scope.";
    }

    if (scope === "individual") {
      if (!sheetName) {
        $sheetName.addClass("is-invalid");
        isValid = false;
        errorMessage ||= "Please select a sheet tab.";
      }
    }

    const cellRefResult = ValidationModule.cellReference(
      $cellRef.val(),
      "Cell reference",
    );

    if (!cellRefResult.valid) {
      $cellRef.addClass("is-invalid");
      isValid = false;
      errorMessage ||= cellRefResult.message;
    }

    const formulaResult = ValidationModule.formula($formula.val(), "Formula");

    if (!formulaResult.valid) {
      $formula.addClass("is-invalid");
      isValid = false;
      errorMessage ||= formulaResult.message;
    }

    if (!isValid) {
      AppUtils.showDashboardToast(errorMessage, "error");
      return null;
    }

    return {
      target,
      scope,
      sheetName: scope === "individual" ? sheetName : "",
      cellRef: cellRefResult.value,
      formula: formulaResult.value,
    };
  }
  
  async function previewAndExecuteFormulaClone($modal, $btn) {
    const target = $modal.find("#formulaInjectionTarget").val();
    const sheetName = $modal.find("#formulaIndividualSheetName").val();
    const cloneMode = $modal.find("#formulaCloneMode").val();

    if (!target || !sheetName || !cloneMode) {
      AppUtils.showError("Please complete the clone configuration.");
      return;
    }

    const loading = AppUtils.setButtonLoading($btn[0], "Reviewing Request");

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "previewFormulaClone",
        args: [sessionId, signature, target, sheetName, cloneMode],

        onSuccess: (result) => {
          if (!result || !result.success) {
            AppUtils.showError(
              result?.message || "Unable to prepare the clone preview.",
            );
            return;
          }

          // Backend returns "destinations", not "eligible".
          const eligible = Array.isArray(result.destinations)
            ? result.destinations
            : [];

          const eligibleCount = eligible.length;

          const preview = {
            ...result,
            eligible,
            eligibleCount,
          };

          $modal.data("formulaCloneReview", {
            target,
            sheetName,
            cloneMode,
            preview,
          });

          renderFormulaCloneReview($modal, {
            target,
            sheetName,
            cloneMode,
            preview,
          });

          // Switch to clone review.
          $modal.find("#formula-injection-main").addClass("d-none");
          $modal.find("#formula-injection-review").addClass("d-none");
          $modal.find("#formulaCloneReviewScreen").removeClass("d-none");

          // Switch footer actions.
          $modal.find("#formula-injection-main-footer").addClass("d-none");
          $modal.find("#formula-injection-review-footer").addClass("d-none");
          $modal.find(".btn-preview-clone").addClass("d-none");

          $modal.find(".btn-back-clone").removeClass("d-none");

          // Deploy is available only when destinations exist.
          $modal
            .find(".btn-confirm-clone")
            .prop("disabled", eligibleCount === 0)
            .toggleClass("d-none", eligibleCount === 0);
        },

        onError: (error) => {
          AppUtils.showError(error.message || "Clone preview failed.");
          loading.restore();
        },
      });
    } catch (error) {
      AppUtils.showError(error.message || "Authentication failed.");
      loading.restore();
    } finally {
      loading.restore();
    }
  }

  function executeFormulaCloneRequest({ target, sheetName, cloneMode }) {
    try {
      const requestId = RequestManager.enqueue(
        "formula-clone",
        {
          target,
          sheetName,
          cloneMode,
        },
        `Formula Clone — ${sheetName}`,
      );

      if (!requestId) {
        throw new Error("Unable to queue the formula clone request.");
      }

      AppUtils.closeModal("#app-modal");

      AppUtils.showDashboardToast(
        "Formula clone deployment added to Request Manager.",
        "success",
      );
    } catch (error) {
      AppUtils.showError(
        error?.message || "Unable to queue the formula clone deployment.",
      );
    }
  }

  async function submitFormulaInjection($modal, $btn, data, controls = {}) {
    if (!data) {
      return false;
    }

    const loading = AppUtils.setButtonLoading($btn[0], "Queueing Formula");

    try {
      const requestId = RequestManager.enqueue(
        "formula-injection",
        {
          target: data.target,
          scope: data.scope,
          sheetName: data.sheetName || "",
          cellRef: data.cellRef,
          formula: data.formula,
        },
        `Formula Injection — ${data.cellRef}`,
      );

      if (!requestId) {
        throw new Error("Unable to queue the formula injection request.");
      }

      loading.setSuccess("Queued");

      AppUtils.closeModal(MODAL_ID);

      AppUtils.showDashboardToast(
        "Formula injection added to Request Manager.",
        "success",
      );

      return true;
    } catch (error) {
      loading.restore();
      controls.release?.();

      AppUtils.showError(
        error?.message || "Failed to queue the formula injection.",
      );

      return false;
    }
  }

  function openFormulaListExportModal() {
    const ns = ".formulaListExport";

    AppUtils.openModal(MODAL_ID, {
      size: "md",
      placement: "center",

      header: `
      <div>
        <div class="fw-bold">Export Formula List</div>
        <div class="text-muted small">
          Export formulas and cell values from a template sheet.
        </div>
      </div>
    `,

      body: `
      <div class="mb-3">
        <label for="formulaExportTarget" class="form-label">
          Spreadsheet Type
        </label>

        <select
          id="formulaExportTarget"
          class="form-control js-select2"
          data-placeholder="Select spreadsheet type"
        >
          <option value=""></option>
          <option value="main">Main Sheet</option>
          <option value="external">External Client Sheet</option>
        </select>
      </div>

      <div class="mb-3">
        <label for="formulaExportSheet" class="form-label">
          Sheet Tab
        </label>

        <select
          id="formulaExportSheet"
          class="form-control js-select2"
          data-placeholder="Select sheet tab"
          disabled
        >
          <option value=""></option>
        </select>

        <div class="form-text">
          Available tabs are loaded from the selected template spreadsheet.
        </div>
      </div>

      <div class="mb-3">
        <label for="formulaExportMode" class="form-label">
          Export Contents
        </label>

        <select
          id="formulaExportMode"
          class="form-control js-select2"
          data-placeholder="Select export contents"
        >
          <option value=""></option>
          <option value="formulas_headers_only">
            Formulas and Static Headers Only
          </option>
          <option value="formulas_all_values">
            Formulas and All Static Values
          </option>
        </select>

        <div class="form-text">
          Choose whether to include only header values or all static cell values.
        </div>
      </div>

      <div class="alert alert-light border small mb-0">
        <i class="fa fa-info-circle me-1"></i>
        Formula cells will always export their formulas. Static values can be
        limited to headers or include every populated cell.
      </div>
    `,

      footer: `
      <div class="d-flex gap-2">
        <button type="button" class="btn btn-secondary btn-cancel">
          Cancel
        </button>

        <button
          type="button"
          class="btn btn-gc btn-export-formula-list"
          disabled
        >
          <i class="fa fa-download me-1"></i>
          Download TXT
        </button>
      </div>
    `,

      onOpen($modal) {
        $modal.off(ns);

        $modal.on(`change${ns}`, "#formulaExportTarget", function () {
          loadFormulaExportSheetOptions($modal);
        });

        $modal.on(`change${ns}`, "#formulaExportSheet", function () {
          const hasSelection = Boolean($(this).val());

          $modal
            .find(".btn-export-formula-list")
            .prop("disabled", !hasSelection);
        });

        $modal.on(`click${ns}`, ".btn-cancel", () => {
          AppUtils.closeModal(MODAL_ID);
        });

        $modal.on(`click${ns}`, ".btn-export-formula-list", function () {
          exportSelectedFormulaList($modal, $(this));
        });
      },

      onClose($modal) {
        $modal.off(ns);
      },
    });
  }

  async function loadFormulaExportSheetOptions($modal) {
    const target = String(
      $modal.find("#formulaExportTarget").val() || "",
    ).trim();

    const $sheet = $modal.find("#formulaExportSheet");
    const $button = $modal.find(".btn-export-formula-list");

    $sheet
      .empty()
      .append('<option value=""></option>')
      .prop("disabled", true)
      .trigger("change");

    $button.prop("disabled", true);

    if (!target) {return;}

    $sheet
      .append('<option value="">Loading sheet tabs...</option>')
      .trigger("change.select2");

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "getFormulaExportSheetOptions",
        args: [sessionId, signature, target],

        onSuccess: (result) => {
          $sheet.empty().append('<option value=""></option>');

          if (!result?.success || !Array.isArray(result.sheets)) {
            throw new Error("Unable to load sheet tabs.");
          }

          result.sheets.forEach((name) => {
            $("<option>").val(name).text(name).appendTo($sheet);
          });

          $sheet
            .prop("disabled", result.sheets.length === 0)
            .trigger("change.select2");

          if (!result.sheets.length) {
            AppUtils.showDashboardToast(
              "No sheet tabs were found in this template.",
              "error",
            );
          }
        },

        onError: (error) => {
          $sheet
            .empty()
            .append('<option value=""></option>')
            .prop("disabled", true)
            .trigger("change.select2");

          if (handleInvalidSessionError(error)) {return;}

          console.error("getFormulaExportSheetOptions failed:", error);

          AppUtils.showDashboardToast(
            error?.message || "Failed to load sheet tabs.",
            "error",
          );
        },
      });
    } catch (error) {
      if (handleInvalidSessionError(error)) {return;}

      console.error("Formula export options failed:", error);

      AppUtils.showDashboardToast(
        error?.message || "Failed to authenticate.",
        "error",
      );
    }
  }

  async function exportSelectedFormulaList($modal, $btn) {
    const target = String(
      $modal.find("#formulaExportTarget").val() || "",
    ).trim();

    const sheetName = String(
      $modal.find("#formulaExportSheet").val() || "",
    ).trim();

    const exportMode = String(
      $modal.find("#formulaExportMode").val() || "",
    ).trim();

    if (!target || !sheetName || !exportMode) {
      AppUtils.showDashboardToast(
        "Please select a spreadsheet type, sheet tab, and export contents.",
        "error",
      );
      return;
    }

    const loading = AppUtils.setButtonLoading($btn[0], "Preparing Export");

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "exportFormulaList",
        args: [sessionId, signature, target, sheetName, exportMode],

        onSuccess: (result) => {
          if (
            !result?.success ||
            typeof result.content !== "string" ||
            !result.content
          ) {
            loading.restore();

            AppUtils.showDashboardToast(
              "The formula list could not be generated.",
              "error",
            );
            return;
          }

          try {
            const blob = new Blob([result.content], {
              type: "text/plain;charset=utf-8",
            });

            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");

            link.href = url;
            link.download = result.fileName || "Formula-List.txt";

            document.body.appendChild(link);
            link.click();
            link.remove();

            URL.revokeObjectURL(url);

            loading.setSuccess("Downloaded");

            AppUtils.showDashboardToast(
              `Formula list downloaded successfully (${result.totalEntries} entries).`,
              "success",
            );

            AppUtils.closeModal(MODAL_ID);
          } catch (error) {
            loading.restore();

            console.error("Formula list download failed:", error);

            AppUtils.showDashboardToast(
              "Failed to download the formula list.",
              "error",
            );
          }
        },

        onError: (error) => {
          loading.restore();

          if (handleInvalidSessionError(error)) {
            return;
          }

          console.error("exportFormulaList failed:", error);

          AppUtils.showDashboardToast(
            error?.message || "Failed to export the formula list.",
            "error",
          );
        },
      });
    } catch (error) {
      loading.restore();

      if (handleInvalidSessionError(error)) {return;}

      console.error("Formula list export authentication failed:", error);

      AppUtils.showDashboardToast(
        error?.message || "Failed to authenticate formula export.",
        "error",
      );
    }
  }

  function handleTabShown(e) {
    const target = e.target.getAttribute("href");

    if (!target) {
      return;
    }

    const handler = tabHandlers[target];

    if (typeof handler === "function") {
      handler();
    }
  }

  function handleOperationLogFilterChange(e) {
    const target = e.target;

    if (
      !target ||
      !target.matches("#operation-log-category, #operation-log-status")
    ) {
      return;
    }

    // Filter the already-loaded table. No cache lookup or server call.
    applyOperationLogFilters();
  }

  function init() {
    if (initialized) {
      return;
    }
    
    initialized = true;

    document.addEventListener("click", handleClick);
    document.addEventListener("click", handleIntegrationListClick);
    document.addEventListener("shown.bs.tab", handleTabShown);
    document.addEventListener("change", handleOperationLogFilterChange);

    $(document).on(
      "change.operationLogs",
      "#operation-log-category, #operation-log-status",
      handleOperationLogFilterChange,
    );
  }

  function destroy() {
    if (!initialized) {
      return;
    }

    initialized = false;

    document.removeEventListener("click", handleClick);
    document.removeEventListener("click", handleIntegrationListClick);
    document.removeEventListener("shown.bs.tab", handleTabShown);
    document.removeEventListener("change", handleOperationLogFilterChange);

    $(document).off(".operationLogs");

    for (const tableId of [BACKUP_HISTORY_TABLE_ID, OPERATION_LOGS_TABLE_ID]) {
      if ($.fn.DataTable.isDataTable("#" + tableId)) {
        DataTableModule.destroy(tableId);
      }
    }
  }

  return {
    init,
    destroy,
    fetchBackupHistory
  };
})();

export { settingsConfigurationPage };
