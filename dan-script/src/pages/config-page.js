import { RouterModule } from "../routers.js";
import { AppUtils } from "../utils/utils.js";
import { ValidationModule } from "../utils/validations.js";
import { GcbAuthModule } from "../auth/auth";
import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { DataTableModule } from "../components/data-table.js";
import { RequestManager } from "../requests/request-manager.js";
import { TableModule } from "../tables/tables.js";

const settingsConfigurationPage = (() => {
  let initialized = false;
  const MODAL_ID = "#app-modal";

  const BACKUP_HISTORY_CACHE_KEY = "backup_history";
  const BACKUP_HISTORY_TABLE_ID = "#backup-history-table";
  const BACKUP_HISTORY_TABLE_BODY_ID = "backup-history-body";
  const BACKUP_HISTORY_TABLE_TITLE = "Backup History";

  const OPERATION_LOGS_CACHE_KEY = "operationLogs";
  const OPERATION_LOGS_TABLE_ID = "#operation-logs-table";
  const OPERATION_LOGS_TABLE_TITLE = "Operation Logs";
  const OPERATION_LOGS_TABLE_BODY_ID = "operation-logs-body";

  const AUDIT_LOGS_CACHE_KEY = "adminAuditLogs";
  const AUDIT_LOGS_TABLE_ID = "#audit-logs-table";
  const AUDIT_LOGS_TABLE_BODY_ID = "audit-logs-body";
  const AUDIT_LOGS_TABLE_TITLE = "Audit Logs";

  let operationLogsInitialLoad = true;
  let operationLogsLatestDraw = -1;
  let operationLogsLatestCacheIdentity = null;
  let operationLogsRequestVersion = 0;
  let forceOperationLogsRefresh = false;

  let auditLogsInitialLoad = true;
  let auditLogsLatestDraw = -1;
  let auditLogsLatestCacheIdentity = null;
  let auditLogsRequestVersion = 0;
  let forceAuditLogsRefresh = false;

  let operationLogsLoaded = false;
  let auditLogsLoaded = false;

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
    "#btnRefreshAuditLogs",
  ].join(", ");

  const tabHandlers = {
    "#backups-tab-content": loadBackupHistory,
    "#logs-tab-content": loadOperationLogs,

    // Nested Logs tabs
    "#audit-logs-content": loadAuditLogs,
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

      case "btnRefreshAuditLogs":
        refreshAuditLogs($(btn));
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

    DataTableModule.showLoaderDelayed(BACKUP_HISTORY_TABLE_ID, {
      delay: 3000,
      message: "Loading backup history...",
      mobileContainerId: "#backup-history-table-mobile",
    });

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
    // Cancel any pending delayed loader before rendering.
    DataTableModule.clearLoaderDelay(BACKUP_HISTORY_TABLE_ID);

    const tbody = document.getElementById(BACKUP_HISTORY_TABLE_BODY_ID);
    const message = document.getElementById("backup-history-message");

    if (!tbody || !message) {
      console.error("[BackupHistory] Required DOM elements missing.");
      return;
    }

    const records = Array.isArray(backups) ? backups : [];

    TableModule.destroyMobileStackControls(BACKUP_HISTORY_TABLE_ID);
    DataTableModule.destroy(BACKUP_HISTORY_TABLE_ID);

    DataTableModule.hideLoader(BACKUP_HISTORY_TABLE_ID);

    updateBackupSummary(records);

    tbody.replaceChildren();
    document.getElementById("backup-history-table-mobile")?.replaceChildren();

    message.textContent = records.length
      ? `${records.length} backup(s) found across all destinations.`
      : "No backup records found.";

    records.forEach((backup) => {
      tbody.appendChild(createBackupHistoryRow(backup));
    });

    DataTableModule.init({
      title: BACKUP_HISTORY_TABLE_TITLE,
      tableId: BACKUP_HISTORY_TABLE_ID,
      debug: false,

      options: {
        paging: true,
        pageLength: 10,
        lengthMenu: [10, 25, 50, 100],

        processing: false,
        searching: true,
        searchDelay: 350,

        ordering: true,
        orderMulti: false,
        order: [[0, "desc"]],

        responsive: false,
        deferRender: true,

        language: {
          loadingRecords: "",
        },

        columnDefs: [
          {
            targets: 0,
            type: "string",
          },
          {
            targets: [2, 3],
            orderable: false,
            searchable: false,
          },
        ],

        emptyState: {
          icon: "pe-7s-cloud",
          title: "No backups found",
          message: "There are no backup records available yet.",
        },
      },
    });

    TableModule.initMobileStackControls({
      tableId: BACKUP_HISTORY_TABLE_ID,
      containerId: "#backup-history-table-mobile",

      searchable: true,
      sortable: true,
      pagination: true,
      bottomControls: true,

      pageSizes: [10, 25, 50],

      sortColumns: [
        { column: 0, label: "Backup Date" },
        { column: 1, label: "Backup Name" },
      ],

      defaultSortColumn: 0,
      defaultSortDirection: "desc",

      onRender: (rows) => renderBackupHistoryMobile(rows),
    });

    DataTableModule.hideLoader(BACKUP_HISTORY_TABLE_ID);

    if (typeof callback === "function") {
      callback();
    }
  }
  
  function renderBackupHistoryMobile(rows = []) {

    const container = document.getElementById("backup-history-table-mobile");

    if (!container) {
      console.error("[BackupHistory] Mobile container not found.");
      return;
    }

    container.replaceChildren();

    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "admin-client-empty";

      const icon = document.createElement("i");
      icon.className = "fa fa-cloud";

      const title = document.createElement("strong");
      title.textContent = "No backups found";

      const description = document.createElement("span");
      description.textContent = "There are no backup records available yet.";

      empty.append(icon, title, description);
      container.appendChild(empty);

      return;
    }

    rows.forEach((row) => {
      // Support DOM rows and DataTables array-based row data.
      const getCell = (index) => {
        const value = row?.cells ? row.cells[index] : row?.[index];

        if (value === null || value === undefined) {
          return null;
        }

        if (value instanceof HTMLElement) {
          return value;
        }

        const element = document.createElement("div");
        element.innerHTML = String(value);

        return element;
      };

      const getText = (index) => getCell(index)?.textContent?.trim() || "";

      const date = getText(0) || "—";
      const name = getText(1) || "Unnamed backup";
      const fileCount = getText(2) || "0";

      const actionCell = getCell(3);
      const originalLink = actionCell?.querySelector("a");

      const card = document.createElement("div");
      card.className = "table-details-mobile-stack-card";

      const heading = document.createElement("div");
      heading.className = "table-details-mobile-stack-heading";

      const identity = document.createElement("div");
      identity.className = "table-details-mobile-stack-identity";

      const backupName = document.createElement("strong");
      backupName.textContent = name;

      const backupFiles = document.createElement("small");
      backupFiles.textContent = `${fileCount} file(s)`;

      identity.append(backupName, backupFiles);

      const actions = document.createElement("div");
      actions.className = "text-end";

      if (originalLink) {
        actions.appendChild(originalLink.cloneNode(true));
      }

      heading.append(identity, actions);

      const details = document.createElement("div");
      details.className = "table-details-mobile-stack-details";

      const dateRow = document.createElement("div");
      dateRow.className = "d-flex align-items-center justify-content-between";

      const dateLabel = document.createElement("span");
      dateLabel.className = "text-muted font-size-xs";
      dateLabel.textContent = "Backup Date";

      const dateValue = document.createElement("span");
      dateValue.className = "font-size-xs";
      dateValue.textContent = date;

      dateRow.append(dateLabel, dateValue);
      details.appendChild(dateRow);

      card.append(heading, details);
      container.appendChild(card);
    });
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

    actionsCell.appendChild(createBackupDownloadAction(backup));

    row.append(dateCell, nameCell, filesCell, actionsCell);

    return row;
  }

  function createBackupDownloadAction(backup) {
    const link = document.createElement("a");
    const zipUrl = backup.zipDownloadUrl || backup.zipUrl;

    link.className = "btn btn-link p-0 border-0";

    if (zipUrl) {
      link.href = zipUrl;
      link.title = "Download backup ZIP";
      link.setAttribute(
        "aria-label",
        `Download ${backup.name || "backup ZIP"}`,
      );

      link.addEventListener("click", () => {
        AppUtils.showDashboardToast(
          "Preparing your backup download. Please wait...",
          "info",
        );
      });
    } else if (backup.folderUrl) {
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
  
  function loadAuditLogs(forceRefresh = false, button = null) {
    const loading = button?.length
      ? AppUtils.setButtonLoading(button[0], false, true)
      : null;

    const table = DataTableModule.getInstance(AUDIT_LOGS_TABLE_ID);

    if (table) {
      if (forceRefresh) {
        forceAuditLogsRefresh = true;

        table.ajax.reload(() => {
          loading?.restore();
        }, false);
      } else {
        loading?.restore();
      }

      return;
    }

    auditLogsInitialLoad = true;
    auditLogsLatestDraw = -1;
    auditLogsLatestCacheIdentity = null;
    auditLogsRequestVersion++;

    initializeAuditLogFilters();
    initializeAuditLogsTable(loading);
  }

  function refreshAuditLogs(button = null) {
    loadAuditLogs(true, button);
  }

  function applyAuditLogsResponse(response) {
    DataTableModule.clearLoaderDelay(
      AUDIT_LOGS_TABLE_ID,
      "#audit-logs-table-mobile",
    );

    auditLogsInitialLoad = false;
    auditLogsLoaded = true;

    const message = document.getElementById("audit-log-message");

    if (message) {
      const count = Number(response?.recordsFiltered) || 0;
      const total = Number(response?.recordsTotal) || 0;

      message.textContent = count
        ? `${count.toLocaleString()} audit log(s) found.`
        : total
          ? "No audit logs match the current filters."
          : "No audit logs available.";
    }
  }

  function initializeAuditLogsTable() {
    TableModule.destroyMobileStackControls(AUDIT_LOGS_TABLE_ID);
    DataTableModule.destroy(AUDIT_LOGS_TABLE_ID);

    document.getElementById(AUDIT_LOGS_TABLE_BODY_ID)?.replaceChildren();
    document.getElementById("audit-logs-table-mobile")?.replaceChildren();

    DataTableModule.init({
      title: AUDIT_LOGS_TABLE_TITLE,
      tableId: AUDIT_LOGS_TABLE_ID,
      debug: false,

      options: {
        serverSide: true,
        processing: true,
        searching: true,
        searchDelay: 350,
        ordering: true,
        orderMulti: false,
        deferRender: true,

        responsive: false,
        order: [[0, "desc"]],

        columns: [
          {
            data: null,
            render: (_data, type, log) => {
              if (type === "sort" || type === "type") {
                return new Date(log.timestamp).getTime() || 0;
              }

              return createAuditLogRow(log).cells[0].innerHTML;
            },
          },
          {
            data: null,
            render: (_data, _type, log) =>
              createAuditLogRow(log).cells[1].innerHTML,
          },
          {
            data: null,
            render: (_data, _type, log) =>
              createAuditLogRow(log).cells[2].innerHTML,
          },
          {
            data: null,
            render: (_data, _type, log) =>
              createAuditLogRow(log).cells[3].innerHTML,
          },
          {
            data: null,
            render: (_data, _type, log) =>
              createAuditLogRow(log).cells[4].innerHTML,
          },
          {
            data: null,
            render: (_data, _type, log) =>
              createAuditLogRow(log).cells[5].innerHTML,
          },
          {
            data: null,
            render: (_data, _type, log) =>
              createAuditLogRow(log).cells[6].innerHTML,
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: "getAdminAuditLogs",
            args: [context.sessionId, context.signature, context.request],
            staleCheck: true,
            onSuccess: done,
            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: 60 * 1000,
          backgroundRefresh: true,

          getKey: async (dtRequest) => {
            const requestVersion = auditLogsRequestVersion;

            const [sessionId, signature] = await GcbAuthModule.getAuthArgs();

            if (!initialized || requestVersion !== auditLogsRequestVersion) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            request.outcome =
              document.getElementById("audit-log-outcome")?.value || "ALL";

            request.startDate =
              document.getElementById("audit-log-date-from")?.value || "";

            request.endDate =
              document.getElementById("audit-log-date-to")?.value || "";

            const cacheIdentity = DataTableModule.createCacheIdentity(
              AUDIT_LOGS_CACHE_KEY,
              [sessionId, signature],
              {
                start: request.start,
                length: request.length,
                search: request.search,
                orderColumn: request.orderColumn,
                orderDirection: request.orderDirection,
                outcome: request.outcome,
                startDate: request.startDate,
                endDate: request.endDate,
              },
            );

            if (request.draw >= auditLogsLatestDraw) {
              auditLogsLatestDraw = request.draw;
              auditLogsLatestCacheIdentity = cacheIdentity;
            }

            return {
              key: cacheIdentity,

              context: {
                sessionId,
                signature,
                request,
                requestVersion,
                cacheIdentity,
              },
            };
          },

          isCurrent: (context) =>
            !!context &&
            initialized &&
            context.requestVersion === auditLogsRequestVersion &&
            context.request.draw === auditLogsLatestDraw &&
            context.cacheIdentity === auditLogsLatestCacheIdentity,

          shouldBypassCache: () => {
            const shouldBypass = forceAuditLogsRefresh;
            forceAuditLogsRefresh = false;

            return shouldBypass;
          },

          onCacheMiss: (context) => {
            if (!context) {
              return;
            }

            const table = DataTableModule.getInstance(AUDIT_LOGS_TABLE_ID);
            const hasExistingRows = table && table.rows().any();

            if (!hasExistingRows && auditLogsInitialLoad) {
              DataTableModule.showLoaderDelayed(AUDIT_LOGS_TABLE_ID, {
                delay: 3000,
                message: "Loading audit logs...",
                mobileContainerId: "#audit-logs-table-mobile",
              });
            }
          },

          onCachedData: (response) => {
            applyAuditLogsResponse(response);
          },

          onFreshData: (response) => {
            applyAuditLogsResponse(response);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            DataTableModule.clearLoaderDelay(
              AUDIT_LOGS_TABLE_ID,
              "#audit-logs-table-mobile",
            );

            auditLogsInitialLoad = false;

            if (!handleInvalidSessionError(error)) {
              const message = error?.message || "Unable to load audit logs.";

              TableModule.showRegularTableError(AUDIT_LOGS_TABLE_ID, message);

              AppUtils.errorDataMobileLoader(
                message,
                "#audit-logs-table-mobile",
              );

              AppUtils.showError(message);
            }
          },

          errorResponse: (request) => ({
            draw: request.draw,
            recordsTotal: 0,
            recordsFiltered: 0,
            data: [],
          }),
        },

        emptyState: {
          icon: "pe-7s-notebook",
          title: "No audit logs found",
          message: "There are no administrative records matching your filters.",
        },

        initialState: {
          icon: "pe-7s-notebook",
          title: "Audit logs",
          message:
            "Your administrative records will appear here once available.",
        },
      },
    });

    TableModule.initMobileStackControls({
      tableId: AUDIT_LOGS_TABLE_ID,
      containerId: "#audit-logs-table-mobile",

      searchable: false,
      sortable: true,
      pagination: true,
      bottomControls: true,

      pageSizes: [25, 50, 100],

      sortColumns: [
        { column: 0, label: "Timestamp" },
        { column: 1, label: "Administrator" },
        { column: 2, label: "Action" },
        { column: 5, label: "Outcome" },
      ],

      defaultSortColumn: 0,
      defaultSortDirection: "desc",

      onRender: (rows) => renderAuditLogsMobile(rows),
    });
  }

  function createAuditLogRow(log) {
    const row = document.createElement("tr");

    // Timestamp
    const timestampCell = document.createElement("td");

    timestampCell.textContent = formatOperationLogTimestamp(log.timestamp);

    const timestamp = new Date(log.timestamp).getTime();

    timestampCell.setAttribute(
      "data-order",
      Number.isFinite(timestamp) ? String(timestamp) : "0",
    );

    // Administrator
    const actorCell = document.createElement("td");

    const actorEmail = document.createElement("div");
    actorEmail.textContent = log.actorEmail || "Unknown";

    const actorRole = document.createElement("div");
    actorRole.className = "small text-muted";
    actorRole.textContent = log.actorRole || "—";

    actorCell.append(actorEmail, actorRole);

    // Action
    const actionCell = document.createElement("td");
    actionCell.textContent = log.action || "UNKNOWN";

    // Target
    const targetCell = document.createElement("td");

    const targetEmail = document.createElement("div");
    targetEmail.textContent = log.targetEmail || "—";

    targetCell.appendChild(targetEmail);

    if (log.targetManagerId) {
      const managerId = document.createElement("div");
      managerId.className = "small text-muted";
      managerId.textContent = log.targetManagerId;

      targetCell.appendChild(managerId);
    }

    // Resource
    const resourceCell = document.createElement("td");

    const resourceType = document.createElement("div");
    resourceType.textContent = log.resourceType || "—";

    const resourceId = document.createElement("div");
    resourceId.className = "small text-muted";
    resourceId.textContent = log.resourceId || "";

    resourceCell.append(resourceType, resourceId);

    // Outcome
    const outcomeCell = document.createElement("td");
    const badge = document.createElement("span");

    const outcome = String(log.outcome || "UNKNOWN").toUpperCase();

    const outcomeClasses = {
      SUCCESS: "bg-success",
      FAILED: "bg-danger",
      PARTIAL: "bg-warning text-dark",
    };

    badge.className = `badge ${outcomeClasses[outcome] || "bg-secondary"}`;
    badge.textContent = outcome;

    outcomeCell.appendChild(badge);

    // Details
    const detailsCell = document.createElement("td");
    detailsCell.className = "text-wrap";

    if (log.details) {
      const details = document.createElement("details");
      details.className = "audit-log-details";

      const summary = document.createElement("summary");
      summary.className = "text-gc";
      summary.textContent = "View details";

      const detailsContent = document.createElement("div");
      detailsContent.className = "audit-log-details-content mt-2";

      renderAuditLogDetails(detailsContent, log.details);

      details.append(summary, detailsContent);
      detailsCell.appendChild(details);
    } else {
      detailsCell.textContent = "—";
    }

    if (log.requestId) {
      const requestId = document.createElement("div");
      requestId.className = "text-muted small mt-2";
      requestId.textContent = `Request ID: ${log.requestId}`;

      detailsCell.appendChild(requestId);
    }

    row.append(
      timestampCell,
      actorCell,
      actionCell,
      targetCell,
      resourceCell,
      outcomeCell,
      detailsCell,
    );

    return row;
  }

  function renderAuditLogDetails(container, rawDetails) {
    let parsed = rawDetails;

    if (typeof rawDetails === "string") {
      try {
        parsed = JSON.parse(rawDetails);
      } catch {
        // Non-JSON details should remain readable as plain text.
        const message = document.createElement("div");
        message.className = "audit-log-detail-message";
        message.textContent = rawDetails;

        container.appendChild(message);
        return;
      }
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      const message = document.createElement("div");
      message.textContent = formatAuditLogDetailValue(parsed);

      container.appendChild(message);
      return;
    }

    Object.entries(parsed).forEach(([key, value]) => {
      if (
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value)
      ) {
        const section = document.createElement("div");
        section.className = "audit-log-detail-section";

        const heading = document.createElement("div");
        heading.className = "audit-log-detail-heading";
        heading.textContent = formatAuditLogDetailLabel(key);

        const fields = document.createElement("div");
        fields.className = "audit-log-detail-fields";

        Object.entries(value).forEach(([nestedKey, nestedValue]) => {
          appendAuditLogDetailField(fields, nestedKey, nestedValue);
        });

        section.append(heading, fields);
        container.appendChild(section);

        return;
      }

      if (Array.isArray(value)) {
        const section = document.createElement("div");
        section.className = "audit-log-detail-section";

        const heading = document.createElement("div");
        heading.className = "audit-log-detail-heading";
        heading.textContent = formatAuditLogDetailLabel(key);

        const list = document.createElement("ul");
        list.className = "audit-log-detail-list";

        value.forEach((item) => {
          const listItem = document.createElement("li");
          listItem.textContent =
            typeof item === "object" && item !== null
              ? JSON.stringify(item)
              : formatAuditLogDetailValue(item);

          list.appendChild(listItem);
        });

        section.append(heading, list);
        container.appendChild(section);

        return;
      }

      appendAuditLogDetailField(container, key, value);
    });
  }

  function appendAuditLogDetailField(container, key, value) {
    const row = document.createElement("div");
    row.className = "audit-log-detail-field";

    const label = document.createElement("span");
    label.className = "audit-log-detail-label";
    label.textContent = formatAuditLogDetailLabel(key);

    const content = document.createElement("span");
    content.className = "audit-log-detail-value";
    content.textContent = formatAuditLogDetailValue(value);

    row.append(label, content);
    container.appendChild(row);
  }

  function formatAuditLogDetailLabel(key) {
    const labels = {
      message: "Message",
      error: "Error",
      previous: "Previous information",
      updated: "Updated information",
      previousRole: "Previous role",
      previousEnabled: "Previous account status",
      managerAccessDisabled: "Manager access disabled",
      operationalDataPreserved: "Operational data preserved",
      sessionRevocationWarning: "Session revocation warning",
      managerRegistrySynchronized: "Manager registry synchronized",
      notes: "Notes",
      email: "Email",
      enabled: "Account status",
      role: "Role",
      capabilities: "Capabilities",
      managerId: "Manager ID",
    };

    if (labels[key]) {
      return labels[key];
    }

    return String(key)
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, (character) => character.toUpperCase());
  }

  function formatAuditLogDetailValue(value) {
    if (value === null || value === undefined || value === "") {
      return "—";
    }

    if (typeof value === "boolean") {
      return value ? "Yes" : "No";
    }

    if (Array.isArray(value)) {
      return value.length
        ? value.map(formatAuditLogDetailValue).join(", ")
        : "None";
    }

    if (typeof value === "object") {
      return JSON.stringify(value);
    }

    return String(value);
  }
  
  function initializeAuditLogFilters() {
    const fromElement = document.getElementById("audit-log-date-from");
    const toElement = document.getElementById("audit-log-date-to");

    [fromElement, toElement].filter(Boolean).forEach((element) => {
      if (element._flatpickr) {
        return;
      }

      window.flatpickr(element, {
        dateFormat: "Y-m-d",
        altInput: true,
        altFormat: "F j, Y",
        allowInput: true,
        disableMobile: true,
        onChange: applyAuditLogFilters,
      });
    });
  }

  function applyAuditLogFilters() {
    const table = DataTableModule.getInstance(AUDIT_LOGS_TABLE_ID);

    if (!table) {
      return;
    }

    table.ajax.reload(null, true);
  }
  
  function loadOperationLogs(forceRefresh = false, button = null) {
    const loading = button?.length
      ? AppUtils.setButtonLoading(button[0], false, true)
      : null;

    const table = DataTableModule.getInstance(OPERATION_LOGS_TABLE_ID);

    if (table) {
      if (forceRefresh) {
        forceOperationLogsRefresh = true;

        table.ajax.reload(() => {
          loading?.restore();
        }, false);
      } else {
        loading?.restore();
      }

      return;
    }

    operationLogsInitialLoad = true;
    operationLogsLatestDraw = -1;
    operationLogsLatestCacheIdentity = null;
    operationLogsRequestVersion++;

    initializeOperationLogsTable(loading);
  }

  function refreshOperationLogs(button = null) {
    loadOperationLogs(true, button);
  }

  function applyOperationLogsResponse(response) {
    DataTableModule.clearLoaderDelay(
      OPERATION_LOGS_TABLE_ID,
      "#operation-logs-table-mobile",
    );

    operationLogsInitialLoad = false;
    operationLogsLoaded = true;

    const message = document.getElementById("operation-log-message");

    if (message) {
      const count = Number(response?.recordsFiltered) || 0;
      const total = Number(response?.recordsTotal) || 0;

      message.textContent = count
        ? `${count.toLocaleString()} operation log(s) found.`
        : total
          ? "No operation logs match the current filters."
          : "No operation logs available.";
    }
  }

  function initializeOperationLogsTable() {
    TableModule.destroyMobileStackControls(OPERATION_LOGS_TABLE_ID);
    DataTableModule.destroy(OPERATION_LOGS_TABLE_ID);

    document.getElementById(OPERATION_LOGS_TABLE_BODY_ID)?.replaceChildren();
    document.getElementById("operation-logs-table-mobile")?.replaceChildren();

    DataTableModule.init({
      title: OPERATION_LOGS_TABLE_TITLE,
      tableId: OPERATION_LOGS_TABLE_ID,
      debug: false,

      options: {
        serverSide: true,
        processing: true,
        searching: true,
        searchDelay: 350,
        ordering: true,
        orderMulti: false,
        deferRender: true,

        responsive: false,
        order: [[0, "desc"]],

        columns: [
          {
            data: null,
            render: (_data, type, log) => {
              if (type === "sort" || type === "type") {
                return new Date(log.timestamp).getTime() || 0;
              }

              return createOperationLogRow(log).cells[0].innerHTML;
            },
          },
          {
            data: null,
            render: (_data, _type, log) =>
              createOperationLogRow(log).cells[1].innerHTML,
          },
          {
            data: null,
            render: (_data, _type, log) =>
              createOperationLogRow(log).cells[2].innerHTML,
          },
          {
            data: null,
            render: (_data, _type, log) =>
              createOperationLogRow(log).cells[3].innerHTML,
          },
          {
            data: null,
            render: (_data, _type, log) =>
              createOperationLogRow(log).cells[4].innerHTML,
          },
          {
            data: null,
            render: (_data, _type, log) =>
              createOperationLogRow(log).cells[5].innerHTML,
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: "getOperationLogHistory",
            args: [context.sessionId, context.signature, context.request],
            staleCheck: true,
            onSuccess: done,
            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: 60 * 1000,
          backgroundRefresh: true,

          getKey: async (dtRequest) => {
            const requestVersion = operationLogsRequestVersion;

            const [sessionId, signature] = await GcbAuthModule.getAuthArgs();

            if (
              !initialized ||
              requestVersion !== operationLogsRequestVersion
            ) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            request.category =
              document.getElementById("operation-log-category")?.value || "ALL";

            request.status =
              document.getElementById("operation-log-status")?.value || "ALL";

            const cacheIdentity = DataTableModule.createCacheIdentity(
              OPERATION_LOGS_CACHE_KEY,
              [sessionId, signature],
              {
                start: request.start,
                length: request.length,
                search: request.search,
                orderColumn: request.orderColumn,
                orderDirection: request.orderDirection,
                category: request.category,
                status: request.status,
              },
            );

            if (request.draw >= operationLogsLatestDraw) {
              operationLogsLatestDraw = request.draw;
              operationLogsLatestCacheIdentity = cacheIdentity;
            }

            return {
              key: cacheIdentity,

              context: {
                sessionId,
                signature,
                request,
                requestVersion,
                cacheIdentity,
              },
            };
          },

          isCurrent: (context) =>
            !!context &&
            initialized &&
            context.requestVersion === operationLogsRequestVersion &&
            context.request.draw === operationLogsLatestDraw &&
            context.cacheIdentity === operationLogsLatestCacheIdentity,

          shouldBypassCache: () => {
            const shouldBypass = forceOperationLogsRefresh;
            forceOperationLogsRefresh = false;

            return shouldBypass;
          },

          onCacheMiss: (context) => {
            if (!context) {
              return;
            }

            const table = DataTableModule.getInstance(OPERATION_LOGS_TABLE_ID);
            const hasExistingRows = table && table.rows().any();

            if (!hasExistingRows && operationLogsInitialLoad) {
              DataTableModule.showLoaderDelayed(OPERATION_LOGS_TABLE_ID, {
                delay: 3000,
                message: "Loading operation logs...",
                mobileContainerId: "#operation-logs-table-mobile",
              });
            }
          },

          onCachedData: (response) => {
            applyOperationLogsResponse(response);
          },

          onFreshData: (response) => {
            applyOperationLogsResponse(response);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            DataTableModule.clearLoaderDelay(
              OPERATION_LOGS_TABLE_ID,
              "#operation-logs-table-mobile",
            );

            operationLogsInitialLoad = false;

            if (!handleInvalidSessionError(error)) {
              const message =
                error?.message || "Unable to load operation logs.";

              TableModule.showRegularTableError(
                OPERATION_LOGS_TABLE_ID,
                message,
              );

              AppUtils.errorDataMobileLoader(
                message,
                "#operation-logs-table-mobile",
              );

              AppUtils.showError(message);
            }
          },

          errorResponse: (request) => ({
            draw: request.draw,
            recordsTotal: 0,
            recordsFiltered: 0,
            data: [],
          }),
        },

        emptyState: {
          icon: "pe-7s-notebook",
          title: "No operation logs found",
          message: "There are no operation records matching your filters.",
        },

        initialState: {
          icon: "pe-7s-notebook",
          title: "Operation logs",
          message: "Your operation records will appear here once available.",
        },
      },
    });

    TableModule.initMobileStackControls({
      tableId: OPERATION_LOGS_TABLE_ID,
      containerId: "#operation-logs-table-mobile",

      searchable: false,
      sortable: true,
      pagination: true,
      bottomControls: true,

      pageSizes: [25, 50, 100],

      sortColumns: [
        { column: 0, label: "Timestamp" },
        { column: 1, label: "Category" },
        { column: 2, label: "Operation" },
        { column: 3, label: "Status" },
      ],

      defaultSortColumn: 0,
      defaultSortDirection: "desc",

      onRender: (rows) => renderOperationLogsMobile(rows),
    });
  }

  function applyOperationLogFilters() {
    const table = DataTableModule.getInstance(OPERATION_LOGS_TABLE_ID);

    if (!table) {
      return;
    }

    table.ajax.reload(null, true);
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

  function renderOperationLogsMobile(rows = []) {
    const $container = $("#operation-logs-table-mobile");

    if (!$container.length) {
      return;
    }

    if (!rows.length) {
      $container.html(`
        <div class="admin-client-empty">
          <i class="fa fa-clipboard-list"></i>
          <strong>No operation logs found</strong>
          <span>There are no operation records matching the current filters.</span>
        </div>
      `);

      return;
    }

    const cards = rows.map((log) => {
      const cells = createOperationLogRow(log).cells;

      return `
        <div class="table-details-mobile-stack-card">

          <div class="table-details-mobile-stack-heading">
            <div class="table-details-mobile-stack-identity">
              <strong>${cells[2].innerHTML}</strong>
              <small>${cells[1].innerHTML}</small>
            </div>

            <div class="text-end">
              ${cells[3].innerHTML}
            </div>
          </div>

          <div class="table-details-mobile-stack-details">

            <div class="d-flex align-items-center justify-content-between mb-2">
              <span class="text-muted font-size-xs">Timestamp</span>
              <span class="font-size-xs">${cells[0].innerHTML}</span>
            </div>

            <div class="mb-2">
              <span class="text-muted font-size-xs d-block">Target</span>
              <strong class="font-size-sm">${cells[4].innerHTML}</strong>
            </div>

            <div class="operation-log-mobile-details">
              ${cells[5].innerHTML}
            </div>

          </div>
        </div>
      `;
    });

    $container.html(cards.join(""));
  }
  
  function renderAuditLogsMobile(rows = []) {
    const $container = $("#audit-logs-table-mobile");

    if (!$container.length) {
      return;
    }

    if (!rows.length) {
      $container.html(`
        <div class="admin-client-empty">
          <i class="fa fa-clipboard-list"></i>
          <strong>No audit logs found</strong>
          <span>There are no administrative records matching the current filters.</span>
        </div>
      `);

      return;
    }

    const cards = rows.map((log) => {
      const cells = createAuditLogRow(log).cells;

      return `
        <div class="table-details-mobile-stack-card">

          <div class="table-details-mobile-stack-heading">
            <div class="table-details-mobile-stack-identity">
              <strong>${cells[2].innerHTML}</strong>
              <small>${cells[1].innerHTML}</small>
            </div>

            <div class="text-end">
              ${cells[5].innerHTML}
            </div>
          </div>

          <div class="table-details-mobile-stack-details">

            <div class="d-flex align-items-center justify-content-between mb-2">
              <span class="text-muted font-size-xs">Timestamp</span>
              <span class="font-size-xs">${cells[0].innerHTML}</span>
            </div>

            <div class="mb-2">
              <span class="text-muted font-size-xs d-block">Target</span>
              <strong class="font-size-sm">${cells[3].innerHTML}</strong>
            </div>

            <div class="mb-2">
              <span class="text-muted font-size-xs d-block">Resource</span>
              <strong class="font-size-sm">${cells[4].innerHTML}</strong>
            </div>

            <div class="audit-log-mobile-details">
              ${cells[6].innerHTML}
            </div>

          </div>
        </div>
      `;
    });

    $container.html(cards.join(""));
  }

  function handleIntegrationListClick(e) {
    const item = e.target.closest(".integration-list-item");
    if (!item) {
      return;
    }

    // Ignore "Coming soon" item
    if (item.classList.contains("integration-list-item-coming")) {
      return;
    }

    const integration = item.getAttribute("data-integration");
    if (!integration) {
      return;
    }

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
      scrollable: true,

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
                style="text-transform: uppercase"
                autocapitalize="characters"
                oninput="
                  const s = this.selectionStart, e = this.selectionEnd;
                  this.value = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
                  this.setSelectionRange(s, e);
                "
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

          <!-- HEADER -->
          <div class="mb-4">
            <div class="d-flex align-items-center gap-2 mb-1">
              <span class="badge bg-primary">FINAL REVIEW</span>
              <span class="small text-muted">Formula Clone</span>
            </div>

            <h5 class="mb-1 fw-bold">Review Template Deployment</h5>

            <p class="text-muted small mb-0">
              Review the source, deployment configuration, destination sheets,
              and backup plan before starting the operation.
            </p>
          </div>

          <!-- DEPLOYMENT CONFIGURATION -->
          <div class="card card-shadow-sm border-0 mb-3">
            <div class="card-body p-3 p-lg-4">

              <div class="d-flex align-items-center justify-content-between mb-3">
                <h6 class="fw-bold mb-0">Deployment Configuration</h6>
                <i class="fa fa-sliders text-muted"></i>
              </div>

              <div id="formulaCloneReviewDetails"></div>

            </div>
          </div>

          <!-- WHAT WILL BE DEPLOYED -->
          <div class="card card-shadow-sm border-0 mb-3">
            <div class="card-body p-3 p-lg-4">

              <div class="d-flex align-items-center gap-2 mb-3">
                <i class="fa fa-copy text-muted"></i>
                <h6 class="fw-bold mb-0">Deployment Changes</h6>
              </div>

              <div id="formulaCloneReviewChanges"></div>

              <div class="small text-muted mt-3">
                Only the selected existing destination tab will be modified.
                Other tabs in the destination spreadsheets will remain untouched.
              </div>

            </div>
          </div>

          <!-- DESTINATIONS -->
          <div class="card card-shadow-sm border-0 mb-3">
            <div class="card-body p-3 p-lg-4">

              <div class="d-flex justify-content-between align-items-center mb-3">
                <div>
                  <h6 class="fw-bold mb-0">Destination Sheets</h6>
                  <small class="text-muted">
                    Eligible spreadsheets included in this operation.
                  </small>
                </div>

                <span
                  class="badge bg-light text-dark"
                  id="formulaCloneReviewDestinationCount"
                >
                  0 Destinations
                </span>
              </div>

              <div id="formulaCloneReviewDestinations"></div>

            </div>
          </div>

          <!-- BACKUP PLAN -->
          <div class="card card-shadow-sm border-0 mb-3">
            <div class="card-body p-3 p-lg-4">

              <div class="d-flex align-items-center gap-2 mb-3">
                <i class="fa fa-shield text-muted"></i>
                <h6 class="fw-bold mb-0">Backup & Recovery Plan</h6>
              </div>

              <p class="text-muted small mb-3">
                All required backups must be completed successfully before
                Formula Clone is allowed to modify any destination spreadsheet.
              </p>

              <!-- SOURCE SNAPSHOT -->
              <div class="d-flex gap-3 mb-3">
                <div
                  class="rounded bg-light d-flex align-items-center justify-content-center flex-shrink-0"
                  style="width: 38px; height: 38px;"
                >
                  <i class="fa fa-camera text-muted"></i>
                </div>

                <div class="min-w-0">
                  <div class="fw-semibold small">Source Spreadsheet Snapshot</div>
                  <div class="text-muted small">
                    A full copy of the source spreadsheet is created to preserve
                    the original template used for this deployment.
                  </div>
                </div>
              </div>

              <!-- DESTINATION BACKUPS -->
              <div class="d-flex gap-3 mb-3">
                <div
                  class="rounded bg-light d-flex align-items-center justify-content-center flex-shrink-0"
                  style="width: 38px; height: 38px;"
                >
                  <i class="fa fa-file-excel text-muted"></i>
                </div>

                <div class="min-w-0">
                  <div class="fw-semibold small">Destination Spreadsheet Backups</div>
                  <div class="text-muted small">
                    A full spreadsheet backup is created for every eligible
                    destination before its selected tab is modified.
                  </div>
                </div>
              </div>

              <!-- TXT AUDIT -->
              <div class="d-flex gap-3">
                <div
                  class="rounded bg-light d-flex align-items-center justify-content-center flex-shrink-0"
                  style="width: 38px; height: 38px;"
                >
                  <i class="fa fa-file-text text-muted"></i>
                </div>

                <div class="min-w-0">
                  <div class="fw-semibold small">TXT Audit Backups</div>
                  <div class="text-muted small">
                    A readable audit copy of the existing destination data,
                    including captured formulas and static values, is generated
                    for each destination.
                  </div>
                </div>
              </div>

              <hr class="my-3">

              <!-- BACKUP LOCATION -->
              <div class="small">
                <div class="text-muted mb-1">Backup Storage Location</div>

                <div class="d-flex align-items-center gap-2">
                  <i class="fa fa-folder-open text-muted"></i>
                  <strong>Formula Clone Backups</strong>
                </div>

                <div class="text-muted mt-1">
                  Organized by date and individual deployment operation.
                </div>
              </div>

              <div class="alert alert-light border small mt-3 mb-0">
                <i class="fa fa-info-circle me-1"></i>
                Deployment will remain blocked if any required destination
                backup is missing or incomplete.
              </div>

            </div>
          </div>

          <!-- DEPLOYMENT SAFETY -->
          <div class="alert alert-warning mb-0">
            <div class="d-flex gap-2">
              <i class="fa fa-exclamation-triangle mt-1"></i>

              <div>
                <strong>Before you proceed</strong>

                <div class="small mt-1">
                  This operation will modify the selected destination tabs.
                  Review the deployment mode and destination list carefully.
                  Once a destination has been modified, an unsuccessful operation
                  may require manual recovery using its backup.
                </div>
              </div>
            </div>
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

          const manualInputStrategy =
            config.cloneMode === "full"
              ? $modal
                  .find('input[name="formulaCloneManualInputStrategy"]:checked')
                  .val() || "PRESERVE"
              : "OVERRIDE";

          executeFormulaCloneRequest({
            target: config.target,
            sheetName: config.sheetName,
            cloneMode: config.cloneMode,
            manualInputStrategy,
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

    if (!target) {
      return;
    }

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

          if (handleInvalidSessionError(error)) {
            return;
          }

          console.error("Formula injection sheet options failed:", error);

          AppUtils.showDashboardToast(
            error?.message || "Failed to load sheet tabs.",
            "error",
          );
        },
      });
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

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

    AppUtils.showDashboardToast("Preparing the preview.", "info");

    const loading = AppUtils.setButtonLoading($btn[0], "Reviewing Request");

    let restored = false;

    const restoreLoading = () => {
      if (restored) {return;}
      restored = true;
      loading.restore();
    };

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "previewFormulaClone",
        args: [sessionId, signature, target, sheetName, cloneMode],

        onSuccess: (result) => {
          restoreLoading();

          if (!result || !result.success) {
            AppUtils.showError(
              result?.message || "Unable to prepare the clone preview.",
            );
            return;
          }

          const eligible = Array.isArray(result.destinations)
            ? result.destinations
            : [];

          const preview = {
            ...result,
            eligible,
            eligibleCount: eligible.length,
          };

          const config = {
            target,
            sheetName,
            cloneMode,
            manualInputStrategy: "PRESERVE",
            preview,
          };

          $modal.data("formulaCloneReview", config);

          renderFormulaCloneReview($modal, config);

          // Switch to clone review.
          $modal.find("#formula-injection-main").addClass("d-none");
          $modal.find("#formula-injection-review").addClass("d-none");
          $modal.find("#formulaCloneReviewScreen").removeClass("d-none");

          // Switch footer actions.
          $modal.find("#formula-injection-main-footer").addClass("d-none");
          $modal.find("#formula-injection-review-footer").addClass("d-none");
          $modal.find(".btn-preview-clone").addClass("d-none");

          $modal.find(".btn-back-clone").removeClass("d-none");

          // Deploy is available only when eligible destinations exist.
          $modal
            .find(".btn-confirm-clone")
            .prop("disabled", eligible.length === 0)
            .toggleClass("d-none", eligible.length === 0);
        },

        onError: (error) => {
          restoreLoading();

          AppUtils.showError(error?.message || "Clone preview failed.");
        },
      });
    } catch (error) {
      restoreLoading();

      AppUtils.showError(error.message || "Authentication failed.");
    }
  }

  function renderFormulaCloneReview($modal, config) {
    const { target, sheetName, cloneMode, preview } = config;

    const destinations = Array.isArray(preview.eligible)
      ? preview.eligible
      : [];

    const skipped = Array.isArray(preview.skipped) ? preview.skipped : [];

    const targetLabels = {
      main: "Main Sheets",
      "external-main": "External Client Sheets",
    };

    const cloneModes = {
      full: {
        label: "Full Copy",
        description:
          "Copies formulas, values, and formatting from the source tab.",
        icon: "fa-copy",
      },

      formulas: {
        label: "Formulas Only",
        description:
          "Applies the source formulas to matching destination tabs without performing a full template copy.",
        icon: "fa-calculator",
      },

      formatting: {
        label: "Formatting Only",
        description:
          "Applies the source tab's formatting to matching destination tabs.",
        icon: "fa-paint-brush",
      },
    };

    const mode = cloneModes[cloneMode] || {
      label: cloneMode,
      description: "Selected clone operation.",
      icon: "fa-copy",
    };

    const escapeHtml = (value) => AppUtils.escapeHtml(String(value ?? ""));

    const targetLabel = targetLabels[target] || target;

    // -------------------------------------------------------
    // DEPLOYMENT CONFIGURATION
    // -------------------------------------------------------

    $modal.find("#formulaCloneReviewDetails").html(`
      <div class="row g-3">

        <div class="col-6">
          <div class="small text-muted mb-1">Spreadsheet Target</div>
          <div class="fw-semibold">
            ${escapeHtml(targetLabel)}
          </div>
        </div>

        <div class="col-6">
          <div class="small text-muted mb-1">Deployment Mode</div>
          <div class="fw-semibold">
            ${escapeHtml(mode.label)}
          </div>
        </div>

        <div class="col-12">
          <div class="small text-muted mb-1">Source Template Tab</div>
          <div class="fw-semibold">
            <i class="fa fa-table text-muted me-1"></i>
            ${escapeHtml(sheetName)}
          </div>
        </div>

        <div class="col-12">
          <div class="small text-muted mb-1">Eligible Destinations</div>
          <div class="fw-semibold">
            ${destinations.length} spreadsheets
          </div>
        </div>

      </div>
    `);

    // -------------------------------------------------------
    // DEPLOYMENT CHANGES
    // -------------------------------------------------------

    $modal.find("#formulaCloneReviewChanges").html(`
      <div class="d-flex align-items-start gap-3">

        <div
          class="rounded bg-light d-flex align-items-center justify-content-center flex-shrink-0"
          style="width: 38px; height: 38px;"
        >
          <i class="fa ${escapeHtml(mode.icon)} text-muted"></i>
        </div>

        <div>
          <div class="fw-semibold">
            ${escapeHtml(mode.label)}
          </div>

          <div class="small text-muted">
            ${escapeHtml(mode.description)}
          </div>
        </div>

      </div>
    `);

    // -------------------------------------------------------
    // MANUAL INPUT PRESERVATION
    // -------------------------------------------------------

    const manualInputTotal = Number(preview.manualInputTotal) || 0;
    const formulaConflictTotal = Number(preview.formulaConflictTotal) || 0;

    const isFullCopy = cloneMode === "full";

    const strategyHtml = isFullCopy
      ? `
    <div class="border rounded-3 p-3 mt-3">

      <div class="fw-semibold mb-1">
        Manual Input Protection
      </div>

      <div class="small text-muted mb-3">
        ${
          manualInputTotal > 0
            ? `${manualInputTotal} potential manual input(s) detected across the destination tabs.`
            : "No potential manual inputs were detected in the destination tabs."
        }
      </div>

      <div class="form-check mb-3">
        <input
          class="form-check-input"
          type="radio"
          name="formulaCloneManualInputStrategy"
          id="formulaClonePreserveInputs"
          value="PRESERVE"
          checked
        >

        <label
          class="form-check-label"
          for="formulaClonePreserveInputs"
        >
          <span class="fw-semibold">Preserve manual inputs</span>
          <span class="d-block small text-muted">
            Keep detected destination values while updating the template.
          </span>
        </label>
      </div>

      <div class="form-check">
        <input
          class="form-check-input"
          type="radio"
          name="formulaCloneManualInputStrategy"
          id="formulaCloneOverrideInputs"
          value="OVERRIDE"
        >

        <label
          class="form-check-label"
          for="formulaCloneOverrideInputs"
        >
          <span class="fw-semibold">Override manual inputs</span>
          <span class="d-block small text-muted">
            Replace destination values with the source template.
          </span>
        </label>
      </div>

      ${
        formulaConflictTotal > 0
          ? `
            <div class="small text-muted border-top pt-2 mt-3">
              <i class="fa fa-info-circle me-1"></i>
              ${formulaConflictTotal} formula conflict(s) detected.
              These follow the selected clone mode and are not protected
              by the manual-input preservation setting.
            </div>
          `
          : ""
      }

    </div>
  `
      : "";

    $modal.find("#formulaCloneReviewChanges").append(strategyHtml);

    // -------------------------------------------------------
    // DESTINATION COUNT
    // -------------------------------------------------------

    $modal
      .find("#formulaCloneReviewDestinationCount")
      .text(`${destinations.length} Destinations`);

    // -------------------------------------------------------
    // DESTINATION LIST
    // -------------------------------------------------------

    if (!destinations.length) {
      $modal.find("#formulaCloneReviewDestinations").html(`
        <div class="text-center py-4">
          <i class="fa fa-folder-open text-muted fa-2x mb-2"></i>
          <div class="fw-semibold">No eligible destinations</div>
          <div class="small text-muted">
            No matching destination tabs were found for this configuration.
          </div>
        </div>
      `);
    } else {
      const destinationHtml = destinations
        .map((item, index) => {
          const spreadsheetName = item.spreadsheetName || "Unnamed Spreadsheet";

          const destinationSheet = item.sheetName || sheetName;

          const managerId = item.managerId || "";

          return `
          <div class="d-flex align-items-start gap-3 py-3 ${
            index < destinations.length - 1 ? "border-bottom" : ""
          }">

            <div
              class="rounded bg-light d-flex align-items-center justify-content-center flex-shrink-0"
              style="width: 36px; height: 36px;"
            >
              <i class="fa fa-file-excel text-muted"></i>
            </div>

            <div class="min-w-0 flex-grow-1">

              <div class="fw-semibold text-break">
                ${escapeHtml(spreadsheetName)}
              </div>

              <div class="small text-muted">
                Destination tab:
                <strong>${escapeHtml(destinationSheet)}</strong>
              </div>

              ${
                managerId
                  ? `
                    <div class="small text-muted">
                      Manager ID: ${escapeHtml(managerId)}
                    </div>
                  `
                  : ""
              }

            </div>

            <span class="badge bg-light text-success flex-shrink-0">
              Eligible
            </span>

          </div>
        `;
        })
        .join("");

      $modal.find("#formulaCloneReviewDestinations").html(destinationHtml);
    }

    $modal
      .find("#formulaCloneReviewDestinations")
      .find(".formula-clone-skipped")
      .remove();

    // -------------------------------------------------------
    // SKIPPED DESTINATIONS
    // -------------------------------------------------------

    // Optional information, only displayed when supplied by backend.

    if (skipped.length) {
      const skippedHtml = `
        <div class="formula-clone-skipped mt-3 pt-3 border-top">

          <div class="small fw-semibold text-muted mb-2">
            ${skipped.length} Skipped Destinations
          </div>

          <div class="small text-muted">
            Some destinations were excluded from this operation.
            They will not be modified.
          </div>

        </div>
      `;

      $modal.find("#formulaCloneReviewDestinations").append(skippedHtml);
    }
  }

  function executeFormulaCloneRequest({
    target,
    sheetName,
    cloneMode,
    manualInputStrategy = "PRESERVE",
  }) {
    try {
      const requestId = RequestManager.enqueue(
        "formula-clone",
        {
          target,
          sheetName,
          cloneMode,
          manualInputStrategy,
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

    if (!target) {
      return;
    }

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

          if (handleInvalidSessionError(error)) {
            return;
          }

          console.error("getFormulaExportSheetOptions failed:", error);

          AppUtils.showDashboardToast(
            error?.message || "Failed to load sheet tabs.",
            "error",
          );
        },
      });
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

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

      if (handleInvalidSessionError(error)) {
        return;
      }

      console.error("Formula list export authentication failed:", error);

      AppUtils.showDashboardToast(
        error?.message || "Failed to authenticate formula export.",
        "error",
      );
    }
  }

  function handleTabShown(e) {
    const target =
      e.target.getAttribute("data-bs-target") || e.target.getAttribute("href");

    if (!target) {
      return;
    }

    // Avoid reinitializing an already loaded table when revisiting a tab.
    if (target === "#logs-tab-content") {
      if (!operationLogsLoaded) {
        loadOperationLogs();
      }
      return;
    }

    if (target === "#audit-logs-content") {
      if (!auditLogsLoaded) {
        loadAuditLogs();
      }
      return;
    }

    const handler = tabHandlers[target];

    if (typeof handler === "function") {
      handler();
    }
  }

  function handleOperationLogFilterChange(e) {
    const target = e.target;

    if (!target) {
      return;
    }

    if (target.matches("#operation-log-category, #operation-log-status")) {
      applyOperationLogFilters();
      return;
    }

    if (
      target.matches(
        "#audit-log-outcome, #audit-log-date-from, #audit-log-date-to",
      )
    ) {
      applyAuditLogFilters();
    }
  }

  function init() {
    if (initialized) {
      return;
    }

    initialized = true;

    document.addEventListener("click", handleClick);
    document.addEventListener("click", handleIntegrationListClick);
    document.addEventListener("shown.bs.tab", handleTabShown);
    
    $(document).on(
      "change.operationLogs",
      [
        "#operation-log-category",
        "#operation-log-status",
        "#audit-log-outcome",
      ].join(", "),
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

    // Destroy Backup History.
    if ($.fn.DataTable.isDataTable(BACKUP_HISTORY_TABLE_ID)) {
      DataTableModule.destroy(BACKUP_HISTORY_TABLE_ID);
    }

    // Destroy Operation Logs.
    TableModule.destroyMobileStackControls(OPERATION_LOGS_TABLE_ID);
    DataTableModule.destroy(OPERATION_LOGS_TABLE_ID);

    // Destroy Audit Logs.
    TableModule.destroyMobileStackControls(AUDIT_LOGS_TABLE_ID);
    DataTableModule.destroy(AUDIT_LOGS_TABLE_ID);

    // Reset lazy-load state for the next page initialization.
    operationLogsLoaded = false;
    auditLogsLoaded = false;
  }

  return {
    init,
    destroy,
    fetchBackupHistory,
  };
})();

export { settingsConfigurationPage };
