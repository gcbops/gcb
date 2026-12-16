import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { HourSummary } from "../hours/hour-summary.js";
import { RequestManager } from "../requests/request-manager.js";
import { AppUtils } from "../utils/utils.js";
import { ValidationModule } from "../utils/validations.js";
import { DataTableModule } from "../components/data-table.js";
import { TableModule } from "./tables.js";
import { TableRenderer } from "./table-renderer.js";
import { TodayHoursEditor } from "./today-hours-editor.js";
import { ProfilePopoverModule } from "../clients/profile-popover.js";
import { RouterModule } from "../routers.js";

const ActivityToday = (() => {
  const ACTIVITY_TABLE_ID = "#table";
  const ACTIVITY_CACHE_KEY = "cache_ActivityToday";

  const REFRESH_INTERVAL = 5 * 60 * 1000; // 5 minutes
  const ERROR_REFRESH_INTERVAL = 3 * 60 * 1000; // 3 minutes
  const REFRESH_LOCK_TIMEOUT = 60_000;

  const MAX_CLIENT_NAME_LENGTH = 100;
  const MAX_TYPE_LENGTH = 100;
  const MAX_TASK_LENGTH = 500;

  const MIN_HOURS = 0;
  const MAX_HOURS = 24;

  const SPECIAL_STATUSES = [
    "Moved to PM",
    "Revisions Done",
    "Complete",
    "For QA",
  ];

  const resetableCacheKeyForUpdatingHours = [
    "cache_ActiveClients",
    "topProjects",
    "hoursSummary",
    "hourTotals",
    "chartData_daily",
    "chartData_monthly",
    "chartData_yearly",
    "chartData_yearly_all",
  ];

  let refreshTimer = null;
  let refreshLockTimer = null;

  let activeRequestId = null;
  let nextRequestId = 0;
  let refreshGeneration = 0;

  let taskLoadRequestId = 0;

  let pendingImmediateRefresh = false;
  let pendingRefreshTable = null;
  let pendingForceSourceRefresh = false;
  let pendingRefreshCallback = null;

  /* ---------------------------------------------------------
   * FILTERS
   * --------------------------------------------------------- */

  function setupFilters(dataTable) {
    if (!dataTable) {
      return;
    }

    updateFilterCounts(dataTable);

    const $wrapper = $(".activity-filter-buttons");

    setupFilterButton(
      $wrapper,
      ".not-done-div",
      ".not-done-text",
      "#dashFilter",
      '[data-activity-action="pending"]',
      (row) => row[7] === "PENDING",
      dataTable,
    );

    setupFilterButton(
      $wrapper,
      ".special-div",
      ".special-count",
      "#waitingFilter",
      '[data-activity-action="waiting"]',
      (row) => SPECIAL_STATUSES.includes(row[2]) && row[7] === "PENDING",
      dataTable,
    );
  }

  function setupFilterButton(
    $wrapper,
    containerSelector,
    countSelector,
    buttonSelector,
    mobileSelector,
    filter,
    dataTable,
  ) {
    if (!$wrapper.find(containerSelector).length) {
      return;
    }

    const count = countRows(dataTable, filter);

    $wrapper.find(countSelector).text(count);

    /*
     * Desktop button.
     */
    $(document)
      .off(`click.activityToday`, buttonSelector)
      .on(`click.activityToday`, buttonSelector, () => {
        toggleActivityFilter(dataTable, filter);
      });

    /*
     * Mobile button.
     */
    $(document)
      .off("click.activityToday", mobileSelector)
      .on("click.activityToday", mobileSelector, function (event) {
        event.preventDefault();
        event.stopPropagation();

        toggleActivityFilter(dataTable, filter);

        /*
         * Close mobile dropdown after selection.
         */
        this.blur();

        const dropdown = this.closest(".dropdown");
        const dropdownMenu = this.closest(".dropdown-menu");

        if (dropdown && dropdownMenu?.classList.contains("show")) {
          const dropdownButton = dropdown.querySelector(
            '[data-bs-toggle="dropdown"]',
          );

          if (dropdownButton) {
            dropdownButton.click();
          }
        }
      });
  }

  function toggleActivityFilter(dataTable, filter) {
    const $table = $(ACTIVITY_TABLE_ID);

    if (!$table.hasClass("gc-table-filtered")) {
      $("#resetFilterCustom").show();

      applyFilter(dataTable, filter);

      $table.addClass("gc-table-filtered");

      return;
    }

    resetFilters(dataTable);

    $table.removeClass("gc-table-filtered");
  }

  function applyFilter(dataTable, filter) {
    $.fn.dataTable.ext.search = [(settings, rowData) => filter(rowData)];

    dataTable.draw();
  }

  function resetFilters(dataTable) {
    $.fn.dataTable.ext.search = [];

    dataTable.search("").columns().search("").draw();

    $(ACTIVITY_TABLE_ID).removeClass("gc-table-filtered");

    $("#resetFilterCustom").hide();
  }

  function updateFilterCounts(dataTable) {
    const counts = getActivityCounts(dataTable);

    $(".not-done-text").text(counts.notDone);
    $(".special-count").text(counts.special);
  }

  function getActivityCounts(dataTable) {
    let notDone = 0;
    let special = 0;

    if (!dataTable) {
      return { notDone, special };
    }

    try {
      dataTable.rows().every(function () {
        const row = this.data();

        if (!row) {
          return;
        }

        if (row[7] === "PENDING") {
          notDone++;
        }

        if (SPECIAL_STATUSES.includes(row[2]) && row[7] === "PENDING") {
          special++;
        }
      });
    } catch (error) {
      console.error("Failed to count Activity Today rows:", error);
    }

    return {
      notDone,
      special,
    };
  }

  function getActivityTasksForClient(clientName) {
    const dataTable = DataTableModule.getInstance(ACTIVITY_TABLE_ID);

    if (!dataTable || !clientName) {
      return [];
    }

    const normalizedClient = String(clientName).trim().toLowerCase();
    const tasks = [];
    const seenTasks = new Set();

    dataTable.rows({ order: "applied" }).every(function () {
      const row = this.data();

      const rowClient = String(row?.[0] ?? "")
        .trim()
        .toLowerCase();

      const taskName = String(row?.[1] ?? "").trim();

      if (rowClient !== normalizedClient || !taskName) {
        return;
      }

      const normalizedTask = normalizeTaskText(taskName);

      if (!normalizedTask || seenTasks.has(normalizedTask)) {
        return;
      }

      seenTasks.add(normalizedTask);
      tasks.push(taskName);
    });

    return tasks;
  }

  function countRows(dataTable, filter) {
    let count = 0;

    if (!dataTable || typeof filter !== "function") {
      return count;
    }

    try {
      dataTable.rows().every(function () {
        if (filter(this.data())) {
          count++;
        }
      });
    } catch (error) {
      console.error("Failed to count Activity Today rows:", error);
    }

    return count;
  }

  function normalizeTaskWord(word) {
    const value = String(word || "")
      .toLowerCase()
      .trim();

    // Handle common plural variations.
    if (value.length > 4 && value.endsWith("ies")) {
      return value.slice(0, -3) + "y";
    }

    if (value.length > 5 && /(?:ches|shes|xes|zes|sses)$/.test(value)) {
      return value.slice(0, -2);
    }

    if (
      value.length > 3 &&
      value.endsWith("s") &&
      !/(?:ss|us|is)$/.test(value)
    ) {
      return value.slice(0, -1);
    }

    return value;
  }

  function normalizeTaskText(value) {
    return splitTaskWords(value)
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .map(normalizeTaskWord)
      .join(" ");
  }

  function splitTaskWords(value) {
    return (
      String(value || "")
        // Split acronym-to-word boundaries: XMLParser → XML Parser
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        // Split lowercase/digit-to-uppercase boundaries: EquipmentMedical
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/&/g, " and ")
        .replace(/[^a-zA-Z0-9\s]/g, " ")
        .trim()
    );
  }

  function getTaskAcronym(value) {
    return splitTaskWords(value)
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => word[0])
      .join("");
  }

  function isExactTaskOrAcronymMatch(taskName, optionText, optionValue) {
    const normalizedTask = normalizeTaskText(taskName);

    const normalizedOptionText = normalizeTaskText(optionText);
    const normalizedOptionValue = normalizeTaskText(optionValue);

    const taskAcronym = normalizeTaskText(getTaskAcronym(taskName));

    return (
      normalizedTask === normalizedOptionText ||
      normalizedTask === normalizedOptionValue ||
      (taskAcronym &&
        (taskAcronym === normalizedOptionText ||
          taskAcronym === normalizedOptionValue))
    );
  }

  function getTaskMatchScore(preferredTask, candidateTask) {
    const preferred = normalizeTaskText(preferredTask);
    const candidate = normalizeTaskText(candidateTask);

    if (!preferred || !candidate) {return 0;}

    // Exact normalized match, including singular/plural variations.
    if (preferred === candidate) {return 100;}

    // Acronym match: Syracuse Medical = SM, Clash of Clans = COC.
    const preferredAcronym = getTaskAcronym(preferredTask);
    const candidateAcronym = getTaskAcronym(candidateTask);

    const rawPreferred = splitTaskWords(preferredTask)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");

    const rawCandidate = splitTaskWords(candidateTask)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");

    if (
      (rawPreferred.length <= 5 && rawPreferred === candidateAcronym) ||
      (rawCandidate.length <= 5 && rawCandidate === preferredAcronym)
    ) {
      return 95;
    }

    // Same words, even if the order differs.
    const preferredWords = preferred.split(/\s+/).sort();
    const candidateWords = candidate.split(/\s+/).sort();

    if (
      preferredWords.length === candidateWords.length &&
      preferredWords.every((word, index) => word === candidateWords[index])
    ) {
      return 90;
    }

    return 0;
  }

  function findBestTaskOption($taskSelect, preferredTask) {
    if (!preferredTask || !$taskSelect?.length) {return null;}

    let bestOption = null;
    let bestScore = 0;
    let tied = false;

    $taskSelect.find("option").each(function () {
      const $option = $(this);

      if (this.disabled || !$option.val()) {return;}

      const score = Math.max(
        getTaskMatchScore(preferredTask, $option.text()),
        getTaskMatchScore(preferredTask, $option.val()),
      );

      if (score > bestScore) {
        bestOption = this;
        bestScore = score;
        tied = false;
      } else if (score > 0 && score === bestScore) {
        tied = true;
      }
    });

    // Don't guess when two options have equally strong matches.
    return bestScore >= 90 && !tied ? bestOption : null;
  }

  /* ---------------------------------------------------------
   * TASK FORM
   * --------------------------------------------------------- */

  function setupTaskForm() {
    const $taskSelect = $("#task");
    const $clientInput = $("#client");
    const $selectClient = $("#selectClient-a-m");
    const $taskForm = $("#taskForm");

    if (!$taskSelect.length || !$taskForm.length || !$clientInput.length) {
      return;
    }

    setupClientSelector($selectClient, $taskForm);

    // Mobile Add Activity
    $(document)
      .off("click.activityToday", '[data-activity-action="add"]')
      .on(
        "click.activityToday",
        '[data-activity-action="add"]',
        function (event) {
          event.preventDefault();
          event.stopPropagation();

          const dropdown = this.closest(".dropdown");
          const dropdownMenu = this.closest(".dropdown-menu");

          // Remove focus before Bootstrap hides the dropdown.
          this.blur();

          if (dropdown && dropdownMenu?.classList.contains("show")) {
            const dropdownButton = dropdown.querySelector(
              '[data-bs-toggle="dropdown"]',
            );

            if (dropdownButton) {
              dropdownButton.click();
            }
          }

          openClientSelector();
        },
      );

    $("#submit-new-hours")
      .off("click.activityToday")
      .on("click.activityToday", handleTaskSubmit);

    $(document)
      .off("activityTodayAddHours.activityToday")
      .on("activityTodayAddHours.activityToday", (event, clientName) => {
        if (clientName) {
          addClientHours(clientName);
        }
      });
  }

  function setupClientSelector($selectClient, $taskForm) {
    if (!$selectClient.length) {
      return;
    }

    $selectClient
      .off("click.activityToday")
      .on("click.activityToday", function (event) {
        event.preventDefault();

        openClientSelector();
      });
  }

  function openClientSelector() {
    const drawerId = "#drawerManualAdd";

    if (!$("#drawerManualAdd").hasClass("drawer-open")) {
      AppUtils.openDrawer(drawerId);
    }
  }

  function handleTaskSubmit(event) {
    event.preventDefault();

    const formData = {
      client: String($("#client").val() || "").trim(),
      hour: String($("#hour").val() || "").trim(),
      type: String($("#type").val() || "").trim(),
      task: String($("#task").val() || "").trim(),
    };

    const validation = clientActivityForm(formData);

    if (!validation.valid) {
      AppUtils.showDashboardToast(validation.message, "error");
      return;
    }

    const validatedData = validation.value;

    try {
      RequestManager.enqueue(
        "record-hours",
        validatedData,
        `Add ${validatedData.hour} hours — ${validatedData.client}`,
      );

      $("#hour").val("");

      AppUtils.showDashboardToast(
        "Hours request added to the queue.",
        "success",
      );
    } catch (error) {
      console.error("[ActivityToday] Unable to queue hours:", error);

      AppUtils.showDashboardToast(
        error?.message || "Unable to queue this hours request.",
        "error",
      );
    }
  }

  function handleTaskSaveSuccess(formData) {
    AppUtils.showDashboardToast(
      "Hours have been successfully recorded!",
      "success",
    );

    HourSummary.loadTodayChargedHours();

    const activityTable = DataTableModule.getInstance("#table");

    if (activityTable) {
      refreshActivityTable(activityTable);
    }

    const task = formData.task;
    const client = formData.client;

    const cacheKey = `gcb_getTaskOptions_${client}`;
    const cachedTasks = AppUtils.cacheGet(cacheKey) || [];

    if (!cachedTasks.includes(task)) {
      (async () => {
        try {
          const [sessionId, signature] = await getAuthArgs();

          AppUtils.gScriptRun({
            gscriptFunc: "syncClientProjects",
            args: [sessionId, signature],

            onError: (error) => {
              console.warn(
                "[TaskSubmit] Failed to sync client projects:",
                error,
              );
            },
          });
        } catch (error) {
          if (handleInvalidSessionError(error)) {
            return;
          }

          console.warn(
            "[TaskSubmit] Unable to authenticate project sync:",
            error,
          );
        }
      })();
    }

    clearClientCaches(client);

    AppUtils.resetCacheKeys(resetableCacheKeyForUpdatingHours);

    resetYearlyChartCaches();
  }

  function clientActivityForm(data) {
    const client = ValidationModule.requiredString(data.client, "Client", {
      maxLength: MAX_CLIENT_NAME_LENGTH,
    });

    if (!client.valid) {
      return client;
    }

    const hour = ValidationModule.number(data.hour, "Hours", {
      min: MIN_HOURS,
      max: MAX_HOURS,
    });

    if (!hour.valid) {
      return hour;
    }

    const type = ValidationModule.requiredString(data.type, "Type", {
      maxLength: MAX_TYPE_LENGTH,
    });

    if (!type.valid) {
      return type;
    }

    const task = ValidationModule.requiredString(data.task, "Task", {
      maxLength: MAX_TASK_LENGTH,
    });

    if (!task.valid) {
      return task;
    }

    if (task.value.toLowerCase() === "loading...") {
      return {
        valid: false,
        message: "Please enter a valid task.",
      };
    }

    return {
      valid: true,
      value: {
        client: client.value,
        hour: hour.value,
        type: type.value,
        task: task.value,
      },
    };
  }

  function refreshActivityTable(
    dataTable,
    forceSourceRefresh = false,
    callback,
  ) {
    if (!dataTable) {
      callback?.(false);
      return;
    }

    if (activeRequestId !== null) {
      pendingImmediateRefresh = true;
      pendingRefreshTable = dataTable;

      // Preserve a forced refresh when another request is active.
      pendingForceSourceRefresh =
        pendingForceSourceRefresh || forceSourceRefresh;

      pendingRefreshCallback = callback || pendingRefreshCallback;

      return;
    }

    pendingImmediateRefresh = false;
    pendingRefreshTable = null;
    pendingForceSourceRefresh = false;
    pendingRefreshCallback = null;

    loadActivity(
      dataTable,
      callback,
      true,
      refreshGeneration,
      forceSourceRefresh,
    );
  }

  function refreshAfterSave() {
    const activityTable = DataTableModule.getInstance(ACTIVITY_TABLE_ID);

    if (activityTable) {
      refreshActivityTable(activityTable);
    }
  }

  function resetYearlyChartCaches(startYear = 2024) {
    const currentYear = new Date().getFullYear();

    const keys = [];

    for (let year = startYear; year <= currentYear; year++) {
      keys.push(`chartData_yearly_${year}`);
      keys.push(`chartData_yearly_monthly_hours_${year}`);
      keys.push(`chartData_monthly_hours_by_year_${year}`);
    }

    AppUtils.resetCacheKeys(keys);
  }

  function clearClientCaches(clientName) {
    const keys = [
      `getClientHourLogData_${clientName}`,
      `getClientHourLogData_${clientName}_time`,
      `getClientHours_${clientName}`,
      `getClientHours_${clientName}_time`,
    ];

    keys.forEach((key) => {
      AppUtils.cacheClear(key);
    });
  }

  function renderAsanaCell(data, type) {
    const rawValue = String(data ?? "").trim();

    // Handle existing HTML if the cell originated from rendered markup.
    const urlMatch = rawValue.match(/data-asana-url=["']([^"']*)["']/i);
    const url = urlMatch ? urlMatch[1] : rawValue;

    if (!url) {
      return type === "display" ? '<span class="text-muted">—</span>' : "";
    }

    let parsed;

    try {
      parsed = new URL(url);
    } catch {
      return type === "display" ? '<span class="text-muted">—</span>' : url;
    }

    const isValidAsanaUrl =
      parsed.protocol === "https:" &&
      (parsed.hostname === "asana.com" ||
        parsed.hostname.endsWith(".asana.com"));

    if (!isValidAsanaUrl) {
      return type === "display" ? '<span class="text-muted">—</span>' : url;
    }

    // Keep original URL for sorting, filtering, and other DataTables operations.
    if (type !== "display") {
      return parsed.href;
    }

    const safeUrl = AppUtils.escapeHtml(parsed.href);

    return `
    <button
      type="button"
      class="asana-link-trigger"
      title="View Asana task"
      aria-label="View Asana task"
      data-asana-url="${safeUrl}"
    >
      <img
        src="https://s15.gifyu.com/images/bWDTF.png"
        alt="Asana"
        class="asana-icon"
      >
    </button>
  `;
  }

  function renderActivityClientCell(data, type, row) {
    const clientName = String(data ?? "").trim();

    if (!clientName) {
      return "";
    }

    // Preserve the raw value for sorting and filtering.
    if (type !== "display") {
      return clientName;
    }

    const asanaUrl = String(row?.[3] ?? "").trim();

    return `
    <span
      class="client-profile-trigger client-action-name"
      data-client-name="${AppUtils.escapeHtml(clientName)}"
      data-profile-click-popover=""
      data-asana-url="${AppUtils.escapeHtml(asanaUrl)}"
    >${AppUtils.escapeHtml(clientName)}</span>
  `;
  }

  function renderActivityStatusCell(data, type) {
    const value = String(data ?? "").trim();

    if (type !== "display") {
      return value;
    }

    if (!value) {
      return '<span class="text-muted">—</span>';
    }

    const statusClasses = {
      "in progress": "bg-primary",
      "on hold": "bg-warning text-dark",
      "not yet started": "bg-secondary",
      complete: "bg-success",
      incomplete: "bg-danger",
      continue: "bg-info text-dark",
      "qa checking": "bg-info text-dark",
      "for qa": "bg-info text-dark",
      "moved to pm": "bg-primary",
      "for revision": "bg-warning text-dark",
      "need help,pm!!": "bg-danger",
      "moved to qa dept": "bg-info text-dark",
      "qa done": "bg-success",
      "qa not done": "bg-danger",
      "for tomorrow": "bg-secondary",
    };

    const badgeClass = statusClasses[value.toLowerCase()] || "bg-secondary";

    return `
    <span class="badge ${badgeClass}">
      ${AppUtils.escapeHtml(value)}
    </span>
  `;
  }

  function renderActivityReportStatusCell(data, type) {
    const value = String(data ?? "").trim();

    if (type !== "display") {
      return value;
    }

    if (!value) {
      return '<span class="text-muted">—</span>';
    }

    const reportClasses = {
      done: "bg-success",
      waiting: "bg-warning text-dark",
      pending: "bg-secondary",
    };

    const badgeClass = reportClasses[value.toLowerCase()] || "bg-secondary";

    return `
    <span class="badge ${badgeClass}">
      ${AppUtils.escapeHtml(value)}
    </span>
  `;
  }

  function renderActivityChargedHourCell(data, type) {
    if (type !== "display") {
      return data;
    }

    if (data === "" || data === null || data === undefined) {
      return '<span class="text-muted">—</span>';
    }

    return AppUtils.escapeHtml(String(data));
  }

  /* ---------------------------------------------------------
   * SHEET VIEW
   * --------------------------------------------------------- */

  function setupSheetViewButton() {
    $("#viewMySheet-v-h")
      .off("click.activityToday")
      .on("click.activityToday", handleSheetView);
  }

  async function handleSheetView(e) {
    const clientName = String($("#client-view-hours").val() || "").trim();

    const btn = e.currentTarget;

    if (!clientName) {
      AppUtils.showError("Please select a client first.");

      return;
    }

    const loading = AppUtils.setButtonLoading(btn, "Redirecting");

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "getClientSheetUrl",
        args: [sessionId, signature, clientName],

        onSuccess: (url) => {
          if (url) {
            window.open(url, "_blank");
          }

          loading.restore();
        },

        onError: () => {
          AppUtils.showError("Sheet doesn't exist!");

          loading.restore();
        },
      });
    } catch (error) {
      loading.restore();

      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Sheet doesn't exist.");
    }
  }

  function handleActivityRefresh(event) {
    const button = event.target.closest('[data-activity-action="refresh"]');

    if (!button) {
      return;
    }

    event.preventDefault();

    if (button.disabled) {
      return;
    }

    const activityTable = DataTableModule.getInstance("#table");

    if (!activityTable) {
      return;
    }

    const originalContent = button.innerHTML;

    button.disabled = true;

    button.innerHTML = `
    <span
      class="spinner-border spinner-border-sm me-2"
      role="status"
      aria-hidden="true"
    ></span>
    Refreshing...
  `;

    // Show loaders immediately before starting the refresh.
    TableModule.showRegularTableLoader(
      ACTIVITY_TABLE_ID,
      "Syncing activities...",
    );

    AppUtils.showDataMobileLoader(
      "Syncing activities...",
      "#activity-today-mobile",
    );

    ActivityToday.refreshActivityTable(activityTable, true, (success) => {
      // Hide loaders after the refresh completes.
      TableModule.hideRegularTableLoader(ACTIVITY_TABLE_ID);
      AppUtils.hideDataMobileLoader("#activity-today-mobile");

      button.disabled = false;
      button.innerHTML = originalContent;

      if (!success) {
        AppUtils.showError(
          "Unable to refresh today's activities. Please try again.",
        );
      }
    });
  }

  /* ---------------------------------------------------------
   * ACTION BUTTONS
   * --------------------------------------------------------- */

  function buildActionButtons(row = []) {
    const hours = parseHoursValue(row[5]);
    const canEdit = hours > 0;

    return $(`
    <div class="btn-group dropstart action-btn-group">
      <button
        type="button"
        class="p-0 btn border-0"
        data-bs-toggle="dropdown"
        aria-haspopup="true"
        aria-expanded="false"
        title="Activity actions"
      >
        <i class="pe-7s-more"></i>
      </button>

      <div class="dropdown-menu">
        <button
          type="button"
          data-required-role="manager"
          class="dropdown-item add-hours"
        >
          <i class="pe-7s-plus me-2 text-primary"></i>
          Add Hours
        </button>

        ${
          canEdit
            ? `
              <button
                type="button"
                data-required-role="manager"
                class="dropdown-item edit-today-hours"
              >
                <i class="pe-7s-note me-2 text-primary"></i>
                Edit Today's Hours
              </button>
            `
            : ""
        }

        <button
          type="button"
          class="dropdown-item view-hour-history"
        >
          <i class="pe-7s-look me-2 text-success"></i>
          View Recent
        </button>

        <button
          type="button"
          data-required-capability="clients.edit"
          class="dropdown-item view-client-details"
        >
          <i class="pe-7s-note2 me-2 text-info"></i>
          View Details
        </button>
      </div>
    </div>
  `);
  }

  function bindTableActions($tbody, tableId = "#table") {
    if (!$tbody?.length) {
      return;
    }

    /*
     * Dropdown actions
     */
    $tbody
      .off(
        "click.activityToday",
        ".action-btn-group .dropdown-menu .dropdown-item",
      )
      .on(
        "click.activityToday",
        ".action-btn-group .dropdown-menu .dropdown-item",
        function (e) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();

          const $btn = $(this);
          const $tr = $btn.closest("tr");

          const dataTable = DataTableModule.getInstance(tableId);

          if (!dataTable) {
            console.error("[ActivityToday] DataTable instance not found.");
            AppUtils.showError("DataTable instance not found.");
            return;
          }

          const row = dataTable.row($tr).data();

          if (!row) {
            console.error("[ActivityToday] No row data found.");
            AppUtils.showError("No row data found.");
            return;
          }

          const clientName = String(row[0] || "").trim();
          const taskName = String(row[1] || "").trim();

          if (!clientName) {
            console.error("[ActivityToday] No client name found:", row);
            AppUtils.showError("No client name found.");
            return;
          }

          closeActivityDropdown($btn, () => {
            if ($btn.hasClass("add-hours")) {
              addClientHours(clientName, false, false, taskName);
              return;
            }

            if ($btn.hasClass("edit-today-hours")) {
              TodayHoursEditor.open(clientName);
              return;
            }

            if ($btn.hasClass("view-hour-history")) {
              viewClientHoursHistory(clientName);
              return;
            }

            if ($btn.hasClass("view-client-details")) {
              viewClientDetails(clientName);
            }
          });
        },
      );

    /*
     * Client profile popover
     */
    $tbody
      .off("click.activityProfile", "[data-profile-click-popover]")
      .on(
        "click.activityProfile",
        "[data-profile-click-popover]",
        function (e) {
          e.preventDefault();

          const $td = $(this);

          const clientName = String($td.attr("data-client-name") || "").trim();

          const asanaUrl = String($td.attr("data-asana-url") || "").trim();

          if (!clientName) {
            return;
          }

          ProfilePopoverModule.toggle(this, {
            name: clientName,
            asanaUrl: asanaUrl,
          });
        },
      );

    /*
     * Asana link modal
     */
    $tbody
      .off("click.activityAsana", ".asana-link-trigger")
      .on("click.activityAsana", ".asana-link-trigger", function (e) {
        e.preventDefault();
        e.stopPropagation();

        const url = String($(this).attr("data-asana-url") || "").trim();

        const dataTable = DataTableModule.getInstance(tableId);
        const row = dataTable?.row($(this).closest("tr")).data();

        const clientName = String(row?.[0] || "").trim();
        const taskName = String(row?.[1] || "").trim();

        // Open the Asana modal.
        ProfilePopoverModule.openAsanaModal(url, clientName, taskName);

        // Prepare the Add Hours drawer with the selected client and task.
        if (clientName) {
          addClientHours(clientName, false, false, taskName);
        }
      });

    document.addEventListener("click", handleActivityRefresh);
  }

  function closeActivityDropdown($btn, callback) {
    const dropdownMenu = $btn.closest(".dropdown-menu")[0];
    const dropdown = $btn.closest(".action-btn-group")[0];

    const toggle = dropdown?.querySelector('[data-bs-toggle="dropdown"]');

    // Remove focus before Bootstrap hides the menu.
    $btn.trigger("blur");

    if (dropdownMenu?.classList.contains("show") && toggle) {
      toggle.addEventListener(
        "hidden.bs.dropdown",
        () => {
          callback?.();
        },
        { once: true },
      );

      // Use Bootstrap's native data API.
      toggle.click();
      return;
    }

    // The dropdown is already closed.
    callback?.();
  }

  /* ============================================================
   * CLIENT ACTIONS
   * ========================================================== */

  async function addClientHours(
    clientName,
    manual = false,
    isForProject = false,
    preferredTask = "",
  ) {

    if (!clientName || typeof clientName !== "string") {
      console.warn(
        "[ActivityToday] Invalid clientName passed to addClientHours:",
        clientName,
      );
      return;
    }

    // Every new Add Hours request invalidates older task-loading requests.
    const requestId = ++taskLoadRequestId;

    // Use the explicitly supplied task, otherwise find one from Activity Today.
    
    const hasPreferredTask = Boolean(String(preferredTask || "").trim());

    const taskCandidates = hasPreferredTask
      ? [String(preferredTask).trim()]
      : getActivityTasksForClient(clientName);

    const $clientSelect = $("#client");

    if ($clientSelect.length && !manual) {
      $clientSelect.val(clientName).trigger("change.select2");
    }

    openClientSelector();

    const $submitBtn = $("#submit-new-hours");

    if ($submitBtn.length) {
      $submitBtn.prop("disabled", true);
    }

    try {
      const [sessionId, signature] = await getAuthArgs();

      // Ignore requests superseded while authentication was loading.
      if (requestId !== taskLoadRequestId) {
        return;
      }

      AppUtils.cachedGScriptCall(
        `sheetExists_${clientName}`,
        "sheetExists",
        [sessionId, signature, clientName],
        (exists) => {
          // Ignore stale cached or asynchronous responses.
          if (requestId !== taskLoadRequestId) {
            return;
          }

          if (!exists) {
            AppUtils.showDashboardToast(
              `Sheet ${clientName} not found!`,
              "error",
            );

            $submitBtn.prop("disabled", false);
            return;
          }

          if (!isForProject) {
            loadClientTasks(
              clientName,
              $submitBtn,
              taskCandidates,
              requestId,
              hasPreferredTask,
            );
          } else {
            $submitBtn.prop("disabled", false);
          }
        },
      );
    } catch (error) {
      if (requestId === taskLoadRequestId) {
        $submitBtn.prop("disabled", false);
      }

      if (handleInvalidSessionError(error)) {
        return;
      }

      console.error("[ActivityToday] Failed to check client sheet:", error);

      AppUtils.showError(error?.message || "Unable to check client sheet.");
    }
  }

  async function viewClientHoursHistory(clientName) {
    if (!clientName) {
      return;
    }

    $("#client-view-hours").val(clientName);

    AppUtils.showDashboardToast("Loading records ...", "info");

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        `sheetExists_${clientName}`,
        "sheetExists",
        [sessionId, signature, clientName],
        (exists) => {
          if (!exists) {
            AppUtils.showDashboardToast(
              `Sheet ${clientName} not found!`,
              "error",
            );
            return;
          }

          loadClientHours(clientName);
          loadClientHoursOverview(clientName);
        },
      );
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      console.error("[TableModule] Failed to check client sheet:", error);

      AppUtils.showError(error?.message || "Unable to check client sheet.");
    }
  }

  async function viewClientDetails(clientName) {
    if (!clientName) {
      AppUtils.showError("The client name is missing.");
      return;
    }

    RouterModule.go("clientDetails", true, {
      client: clientName,
    });
  }

  /* ============================================================
   * CLIENT TASKS
   * ========================================================== */

  async function loadClientTasks(
    clientName,
    $submitBtn = $("#submit-new-hours"),
    preferredTasks = [],
    requestId = taskLoadRequestId,
    strictPreferredTask = false,
  ) {
    if (!clientName || !$submitBtn?.length) {
      return;
    }

    if (requestId !== taskLoadRequestId) {
      return;
    }

    const $taskSelect = $("#task");

    if (!$taskSelect.length) {
      return;
    }

    $submitBtn.prop("disabled", true);

    try {
      const [sessionId, signature] = await getAuthArgs();

      if (requestId !== taskLoadRequestId) {
        return;
      }

      AppUtils.cachedGScriptCall(
        `getTaskOptions_${clientName}`,
        "getTaskOptions",
        [sessionId, signature, clientName],
        (returned) => {
          if (requestId !== taskLoadRequestId) {
            return;
          }

          const tasks = parseTaskOptions(returned);

          $taskSelect.empty();

          if (!tasks.length) {
            $taskSelect.append(new Option("", ""));

            setTaskSelectReady("No tasks found");

            $taskSelect.val(null).trigger("change");

            $submitBtn.prop("disabled", false);

            return;
          }

          tasks.forEach((task) => {
            const value =
              typeof task === "object" ? task.value || task.id || "" : task;

            const text =
              typeof task === "object"
                ? task.label || task.name || value
                : task;

            if (!value && !text) {
              return;
            }

            $taskSelect.append(new Option(text, value));
          });

          /*
           * Restore the normal Select2 placeholder
           * after the real task options are loaded.
           */
          setTaskSelectReady("Select a task");

          const taskCandidates = (
            Array.isArray(preferredTasks) ? preferredTasks : [preferredTasks]
          )
            .map((task) => String(task || "").trim())
            .filter(Boolean);

          let selectedOption = null;

          // Log all available options before matching.
          const availableTasks = $taskSelect
            .find("option")
            .map(function () {
              return {
                value: String(this.value || "").trim(),
                text: String($(this).text() || "").trim(),
                normalizedText: normalizeTaskText($(this).text()),
                normalizedValue: normalizeTaskText(this.value),
              };
            })
            .get();

          // Check each candidate in priority order.
          for (const task of taskCandidates) {
            if (strictPreferredTask) {
              // Explicit row clicks require an exact normalized match.
              selectedOption = $taskSelect
                .find("option")
                .filter(function () {
                  return isExactTaskOrAcronymMatch(
                    task,
                    $(this).text(),
                    this.value,
                  );
                })
                .first()[0];

              if (selectedOption) {
                break;
              }

              console.warn("Exact task match not found:", task);

              // Do not fuzzy-match or substitute another project.
              continue;
            }

            // Generic Add Hours retains the existing smart matching.
            selectedOption = findBestTaskOption($taskSelect, task);

            if (selectedOption) {
              break;
            }
          }

          // Generic Add Hours with no candidates can use the first available option.
          if (
            !selectedOption &&
            !taskCandidates.length &&
            !strictPreferredTask
          ) {
            selectedOption = $taskSelect
              .find("option")
              .filter(function () {
                return !this.disabled && Boolean(this.value);
              })
              .first()[0];
          }

          if (selectedOption) {
            $taskSelect.val(selectedOption.value).trigger("change");

          } else {
            $taskSelect.val("").trigger("change");

            console.warn("[ActivityToday] NO TASK SELECTED:", {
              clientName,
              strictPreferredTask,
              taskCandidates,
              availableTasks,
            });
          }

          $submitBtn.prop("disabled", false);
        },
      );
    } catch (error) {
      if (requestId !== taskLoadRequestId) {
        return;
      }

      $taskSelect.empty().append(new Option("", ""));

      setTaskSelectReady("Unable to load tasks");

      $taskSelect.val(null).trigger("change");

      $submitBtn.prop("disabled", true);

      if (handleInvalidSessionError(error)) {
        return;
      }

      console.error("[TableModule] Failed to load client tasks:", error);

      AppUtils.showError(error?.message || "Unable to load client tasks.");
    }
  }

  function setTaskSelectReady(placeholder = "Select a task") {
    const $taskSelect = $("#task");

    if (!$taskSelect.length || !$.fn.select2) {
      return;
    }

    $taskSelect.select2("destroy");

    $taskSelect.select2({
      width: "100%",
      placeholder,
      allowClear: false,
      closeOnSelect: true,
      dropdownParent: $taskSelect.closest(".drawer"),
    });
  }

  function parseTaskOptions(returned) {
    if (Array.isArray(returned)) {
      return returned;
    }

    if (typeof returned !== "string") {
      return [];
    }

    try {
      const parsed = JSON.parse(returned);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /* ============================================================
   * CLIENT HOURS
   * ========================================================== */

  async function loadClientHours(clientName) {
    const $table = $("#client-hours-table");
    const $tbody = $table.find("tbody");

    if (!$table.length || !$tbody.length) {
      return;
    }

    /*
     * Use the table header to determine colspan.
     */
    const colspan = TableModule.getTableColumnCount($table);

    $tbody.html(`
      <tr>
        <td colspan="${colspan}" class="text-center">
          Loading new records ...
        </td>
      </tr>
    `);

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        `getClientHourLogData_${clientName}`,
        "getClientHourLogData",
        [sessionId, signature, clientName],
        (data) => {
          if (!Array.isArray(data) || !data.length) {
            $tbody.html(`
            <tr>
              <td colspan="${colspan}" class="text-center">
                No records found
              </td>
            </tr>
          `);

            return;
          }

          $tbody.empty();

          data
            .sort((a, b) => new Date(b[3]) - new Date(a[3]))
            .slice(0, 5)
            .forEach((row) => {
              $tbody.append(`
              <tr>
                <td>${AppUtils.escapeHtml(row[0] ?? "")}</td>
                <td>${AppUtils.escapeHtml(row[1] ?? "")}</td>
                <td>${AppUtils.escapeHtml(row[2] ?? "")}</td>
                <td>${AppUtils.escapeHtml(row[3] ?? "")}</td>
              </tr>
            `);
            });
        },
      );
    } catch (error) {
      $tbody.html(`
      <tr>
        <td colspan="${colspan}" class="text-center">
          Unable to load records
        </td>
      </tr>
    `);

      if (handleInvalidSessionError(error)) {
        return;
      }

      console.error("[TableModule] Failed to load client hour history:", error);
    }
  }

  async function loadClientHoursOverview(clientName) {
    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        `getClientHours_${clientName}`,
        "getClientHoursForOverview",
        [sessionId, signature, clientName],
        (data) => {
          if (!data || data.error === "NOT_FOUND") {
            AppUtils.showError("Sheet not found!");
            return;
          }

          AppUtils.toggleDrawer("#drawerManualInfo");

          $("#total-hours").text(data.totalHrs || 0);
          $("#weekly-hours").text(data.weekHrs || 0);
          $("#monthly-hours").text(data.monthHrs || 0);
          $("#yearly-hours").text(data.yearHrs || 0);
        },
      );
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      console.error(
        "[TableModule] Failed to load client hours overview:",
        error,
      );

      AppUtils.showError(
        error?.message || "Unable to load client hours overview.",
      );
    }
  }

  /* ============================================================
   * GENERIC CLIENT DATA TABLE
   * ========================================================== */

  function renderClientData(data, title) {
    const $tbody = $("#data-table-body");

    if (!$tbody.length) {
      return;
    }

    const $table = $tbody.closest("table");
    const tableId = $table.attr("id");

    if (!$table.length) {
      return;
    }

    if (!Array.isArray(data) && title !== "Activity Today") {
      AppUtils.showError(title);

      TableModule.showRegularTableEmpty(tableId);
      return;
    }

    if (!data.length && title !== "Activity Today") {
      TableModule.showRegularTableEmpty(tableId);
      return;
    }

    TableRenderer.renderTableBody($tbody, data, title);

    if (!tableId) {
      return;
    }

    const selector = `#${tableId}`;

    bindTableActions($tbody, selector);

    DataTableModule.init({
      title: title,
      tableId: selector,
      debug: false,

      options: {
        lengthChange: false,
        pageLength: 5,

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info"],
          bottomEnd: ["search", "paging"],
        },

        emptyState: {
          icon: "pe-7s-clock",
          title: "No activity found",
          message: "There are no client activities to display today.",
        },
      },
    });

    TableModule.initMobileStackControls({
      tableId: "#table",
      containerId: "#activity-today-mobile",
      searchable: true,
      sortable: true,
      pagination: true,
      bottomControls: true,
      pageSizes: [10, 20, 50],

      sortColumns: [
        { column: 0, label: "Client" },
        { column: 1, label: "Project" },
        { column: 2, label: "Status" },
        { column: 4, label: "Member" },
        { column: 5, label: "Work Hour" },
        { column: 6, label: "Charged Hour" },
      ],

      defaultSortColumn: 0,
      defaultSortDirection: "asc",

      onRender: (rows) => {
        renderActivityMobileStack(rows);
      },
    });

    AppUtils.initQuickSearch({
      tableId: "#table",
      mobileContainerId: "#activity-today-mobile",
      namespace: "activityTodayQuickSearch",
      debug: false,
      position: "center",
      duration: 1000,
    });
  }

  /* ---------------------------------------------------------
   * AUTO REFRESH — LOCKED & SELF-RECOVERING
   * --------------------------------------------------------- */

  function startRefresh(tableId) {
    stopRefresh();

    const dataTable = DataTableModule.getInstance(tableId);

    if (!dataTable) {
      return;
    }

    const generation = refreshGeneration;

    function scheduleNextRefresh(success) {
      // Ignore callbacks belonging to a stopped/restarted cycle.
      if (generation !== refreshGeneration) {
        return;
      }

      clearTimeout(refreshTimer);

      refreshTimer = setTimeout(
        refresh,
        success ? REFRESH_INTERVAL : ERROR_REFRESH_INTERVAL,
      );
    }

    function refresh() {
      if (generation !== refreshGeneration) {
        return;
      }

      refreshTimer = null;

      loadActivity(
        dataTable,
        (success) => scheduleNextRefresh(success),
        false,
        generation,
      );
    }

    refresh();
  }

  function stopRefresh() {
    // Invalidate callbacks from the previous refresh cycle.
    refreshGeneration++;

    if (refreshTimer !== null) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }

    /*
     * Do not release an active request's lock here.
     * Its callback or watchdog must release the lock.
     */
  }

  function acquireRefreshLock(callback, requestGeneration) {
    if (activeRequestId !== null) {
      return null;
    }

    const requestId = ++nextRequestId;

    activeRequestId = requestId;

    clearTimeout(refreshLockTimer);

    refreshLockTimer = setTimeout(() => {
      if (activeRequestId !== requestId) {
        return;
      }

      console.warn("[ActivityToday] Refresh lock timed out after 45 seconds.");

      releaseRefreshLock(requestId);

      if (requestGeneration === refreshGeneration) {
        callback?.(false);
      }
    }, REFRESH_LOCK_TIMEOUT);

    return requestId;
  }

  function releaseRefreshLock(requestId) {
    if (activeRequestId !== requestId) {
      return false;
    }

    clearTimeout(refreshLockTimer);
    refreshLockTimer = null;
    activeRequestId = null;

    if (pendingImmediateRefresh && pendingRefreshTable) {
      setTimeout(() => {
        // Another request may have started before this callback runs.
        if (activeRequestId !== null) {
          return;
        }

        if (!pendingImmediateRefresh || !pendingRefreshTable) {
          return;
        }

        // Capture all pending values before clearing them.
        const table = pendingRefreshTable;
        const forceSourceRefresh = pendingForceSourceRefresh;
        const callback = pendingRefreshCallback;

        // Reset pending state.
        pendingImmediateRefresh = false;
        pendingRefreshTable = null;
        pendingForceSourceRefresh = false;
        pendingRefreshCallback = null;

        // Run the queued refresh exactly once.
        refreshActivityTable(table, forceSourceRefresh, callback);
      }, 0);
    }

    return true;
  }

  async function loadActivity(
    dataTable,
    callback,
    force = false,
    requestGeneration = refreshGeneration,
    forceSourceRefresh = false,
  ) {

    if (!dataTable) {
      callback?.(false);
      return;
    }

    /*
     * `force` intentionally does not bypass the lock.
     * Manual refreshes must follow the same concurrency rules.
     */
    const requestId = acquireRefreshLock(callback, requestGeneration);

    if (requestId === null) {
      callback?.(false);
      return;
    }

    try {
      const [sessionId, signature] = await getAuthArgs();

      // The request may have timed out while authentication was pending.
      if (activeRequestId !== requestId) {
        return;
      }

      // console.log("[ActivityToday] Sending getDailyActivityData request:", {
      //   requestId,
      //   requestGeneration,
      // });

      AppUtils.gScriptRun({
        gscriptFunc: "getDailyActivityData",
        args: [sessionId, signature, forceSourceRefresh],

        onSuccess: (data) => {
          if (!releaseRefreshLock(requestId)) {
            return;
          }

          // Do not update a page belonging to an old refresh cycle.
          if (requestGeneration !== refreshGeneration) {
            return;
          }

          // console.log("[ActivityToday] Server response received:", {
          //   requestId,
          //   isArray: Array.isArray(data),
          //   rowCount: Array.isArray(data) ? data.length : null,
          //   sampleRows: Array.isArray(data) ? data.slice(0, 5) : data,
          //   timestamp: new Date().toISOString(),
          // });

          try {
            updateActivityTable(data, dataTable);

            updateFilterCounts(dataTable);
            HourSummary.loadTodayChargedHours();

            callback?.(true);
          } catch (error) {
            console.error("[ActivityToday] Failed to process refresh:", error);

            AppUtils.showError(
              error?.message || "Unable to update today's activities.",
            );

            callback?.(false);
          }
        },

        onError: (error) => {
          if (!releaseRefreshLock(requestId)) {
            return;
          }

          if (requestGeneration !== refreshGeneration) {
            return;
          }

          console.error("[ActivityToday] Refresh failed:", error);

          callback?.(false);
        },
        staleCheck: true,
        log: false,
      });
    } catch (error) {
      if (!releaseRefreshLock(requestId)) {
        return;
      }

      if (requestGeneration !== refreshGeneration) {
        return;
      }

      if (!handleInvalidSessionError(error)) {
        console.error("[ActivityToday] Unable to authenticate refresh:", error);

        AppUtils.showError(
          error?.message || "Unable to refresh activities today.",
        );
      }

      // Includes invalid-session failures: do not retry every 10 seconds.
      callback?.(false);
    }
  }

  /* ---------------------------------------------------------
   * TABLE UPDATE
   * --------------------------------------------------------- */

  function updateActivityTable(data, dataTable) {
    if (!dataTable || !Array.isArray(data)) {
      console.warn("[ActivityToday] Table update skipped:", {
        hasDataTable: Boolean(dataTable),
        isArray: Array.isArray(data),
      });

      return;
    }

    const cachedData = AppUtils.cacheGet(ACTIVITY_CACHE_KEY);

    if (isSameData(data, cachedData)) {
      return;
    }

    AppUtils.cacheSet(ACTIVITY_CACHE_KEY, data);

    const tableData = data.map((row) => [...row, ""]);

    dataTable.clear();
    dataTable.rows.add(tableData);
    dataTable.draw();

    AppUtils.playActivityNotif();
  }

  async function refreshSourceData(callback) {
    // console.log("[ActivityToday] Starting forced source refresh...");

    DataTableModule.showLoaderDelayed(ACTIVITY_TABLE_ID, {
      delay: 3000,
      message: "Loading activities...",
      mobileContainerId: "#activity-today-mobile",
    });

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "getDailyActivityData",
        args: [sessionId, signature, true],

        onSuccess: (data) => {
          callback?.(true);
        },

        onError: (error) => {
          const message = error?.message || "Forced source refresh failed.";

          console.error("[ActivityToday] Forced source refresh failed:", error);
          DataTableModule.clearLoaderDelay(
            ACTIVITY_TABLE_ID,
            "#activity-today-mobile",
          );

          TableModule.showRegularTableError(ACTIVITY_TABLE_ID, message);
          AppUtils.errorDataMobileLoader(message, "#activity-today-mobile");

          callback?.(false);
        },

        staleCheck: true,
        log: false,
      });
    } catch (error) {
      console.error(
        "[ActivityToday] Unable to start forced source refresh:",
        error,
      );

      callback?.(false);
    }
  }

  function isSameData(newData, cachedData) {
    if (!Array.isArray(cachedData)) {
      return false;
    }

    if (newData.length !== cachedData.length) {
      return false;
    }

    return newData.every((newRow, rowIndex) => {
      const cachedRow = cachedData[rowIndex];

      if (!Array.isArray(cachedRow)) {
        return false;
      }

      if (newRow.length !== cachedRow.length) {
        return false;
      }

      return newRow.every(
        (value, columnIndex) => value === cachedRow[columnIndex],
      );
    });
  }

  function parseHoursValue(value) {
    if (value === null || value === undefined || value === "") {
      return 0;
    }

    // Numeric value
    if (typeof value === "number") {
      return value;
    }

    const text = String(value).trim();

    // Handle H:MM:SS
    if (text.includes(":")) {
      const parts = text.split(":").map(Number);

      if (parts.length === 3 && parts.every(Number.isFinite)) {
        const [hours, minutes, seconds] = parts;

        return hours + minutes / 60 + seconds / 3600;
      }

      if (parts.length === 2 && parts.every(Number.isFinite)) {
        const [hours, minutes] = parts;

        return hours + minutes / 60;
      }
    }

    return Number(text) || 0;
  }

  function renderActivityMobileStack(rows = []) {
    const $container = $("#activity-today-mobile");

    if (!$container.length) {
      return;
    }

    const escapeHtml = (value) => AppUtils.escapeHtml(value ?? "");

    if (!Array.isArray(rows) || !rows.length) {
      $container.html(`
      <div class="text-center py-4">
        <div class="dt-empty-state">
          <div class="dt-empty-icon">
            <i class="pe-7s-server"></i>
          </div>
          <div class="dt-empty-title">No activities found</div>
          <div class="dt-empty-message">
            There are no activities to display on this page.
          </div>
        </div>
      </div>
    `);

      return;
    }

    const cards = rows.map((row) => {
      const clientName = String(row[0] || "").trim();
      const project = String(row[1] || "").trim();
      const status = row[2];
      const asana = row[3];
      const member = row[4];
      const workHours = row[5];
      const chargedHours = row[6];
      const reportStatus = row[7];

      const actionButtons = buildActionButtons(row);

      const actionHtml = actionButtons.prop("outerHTML") || "";

      return `
      <div
        class="card card-shadow-sm border-0 bg-white mb-3 activity-mobile-card"
        data-client-name="${escapeHtml(clientName)}"
        data-task-name="${escapeHtml(project)}"
      >
        <div class="card-body">

          <!-- CLIENT / PROJECT -->
          <div class="d-flex align-items-start justify-content-between mb-3">
            <div class="flex-grow-1 min-width-0 me-2">
              <div class="font-weight-bold mb-1">
                ${renderActivityClientCell(clientName, "display", row)}
              </div>

              <div class="font-size-sm text-muted">
                ${escapeHtml(project || "No project")}
              </div>
            </div>

            <div class="flex-shrink-0">
              ${renderActivityStatusCell(status, "display")}
            </div>
          </div>

          <!-- ASANA / MEMBER -->
          <div class="d-flex align-items-center justify-content-between mb-3">
            <div class="d-flex align-items-center">
              ${renderAsanaCell(asana, "display")}
              <span class="font-size-sm text-muted ms-2">
                ${escapeHtml(member || "Unassigned")}
              </span>
            </div>
          </div>

          <!-- HOURS -->
          <div class="row g-2 mb-3">
            <div class="col-6">
              <div class="font-size-xs text-muted mb-1">
                Work Hour
              </div>

              <div class="font-weight-bold">
                ${escapeHtml(workHours || "—")}
              </div>
            </div>

            <div class="col-6">
              <div class="font-size-xs text-muted mb-1">
                Charged Hour
              </div>

              <div class="font-weight-bold">
                ${renderActivityChargedHourCell(chargedHours, "display")}
              </div>
            </div>
          </div>

          <!-- REPORT STATUS -->
          <div class="d-flex align-items-center justify-content-between border-top pt-3">
            <div>
              <div class="font-size-xs text-muted mb-1">
                Report Status
              </div>

              ${renderActivityReportStatusCell(reportStatus, "display")}
            </div>

            <div class="ms-2">
              ${actionHtml}
            </div>
          </div>

        </div>
      </div>
    `;
    });

    $container.html(cards.join(""));

    bindMobileActivityActions();
  }

  function bindMobileActivityActions() {
    const $container = $("#activity-today-mobile");

    if (!$container.length) {
      return;
    }

    // Dropdown actions
    $container
      .off(
        "click.activityToday",
        ".action-btn-group .dropdown-menu .dropdown-item",
      )
      .on(
        "click.activityToday",
        ".action-btn-group .dropdown-menu .dropdown-item",
        function (e) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();

          const $btn = $(this);

          const $card = $btn.closest(".activity-mobile-card");

          const clientName = String(
            $card.attr("data-client-name") || "",
          ).trim();

          const taskName = String($card.attr("data-task-name") || "").trim();

          if (!clientName) {
            return;
          }

          closeActivityDropdown($btn, () => {
            if ($btn.hasClass("add-hours")) {
              addClientHours(clientName, false, false, taskName);
              return;
            }

            if ($btn.hasClass("edit-today-hours")) {
              TodayHoursEditor.open(clientName);
              return;
            }

            if ($btn.hasClass("view-hour-history")) {
              viewClientHoursHistory(clientName);
              return;
            }

            if ($btn.hasClass("view-client-details")) {
              viewClientDetails(clientName);
            }
          });
        },
      );

    // Client profile popover
    $container
      .off("click.activityProfile", "[data-profile-click-popover]")
      .on(
        "click.activityProfile",
        "[data-profile-click-popover]",
        function (e) {
          e.preventDefault();

          const $trigger = $(this);

          const clientName = String(
            $trigger.attr("data-client-name") || "",
          ).trim();

          const asanaUrl = String($trigger.attr("data-asana-url") || "").trim();

          if (!clientName) {
            return;
          }

          ProfilePopoverModule.toggle(this, {
            name: clientName,
            asanaUrl,
          });
        },
      );

    // Asana modal
    $container
      .off("click.activityAsana", ".asana-link-trigger")
      .on("click.activityAsana", ".asana-link-trigger", function (e) {
        e.preventDefault();
        e.stopPropagation();

        const $trigger = $(this);

        const url = String($trigger.attr("data-asana-url") || "").trim();

        const clientName = String(
          $trigger.closest(".activity-mobile-card").attr("data-client-name") ||
            "",
        ).trim();

        ProfilePopoverModule.openAsanaModal(url, clientName);
      });
  }

  function destroy() {
    // Remove Activity Today document events.
    $(document).off(".activityToday");
    $(document).off(".activityProfile");
    document.removeEventListener("click", handleActivityRefresh);

    // Remove Activity Today table events.
    $(ACTIVITY_TABLE_ID).off(".activityToday");
    $(`${ACTIVITY_TABLE_ID} tbody`).off(".activityToday");

    // Remove any specifically named legacy handlers.
    $(`${ACTIVITY_TABLE_ID} tbody`).off(".activityAsana");

    // Destroy the DataTable instance owned by this page.
    DataTableModule.destroy(ACTIVITY_TABLE_ID);

    AppUtils.destroyQuickSearch("activityTodayQuickSearch");
  }

  return {
    resetableCacheKeyForUpdatingHours,

    setupFilters,
    setupTaskForm,
    setupSheetViewButton,
    buildActionButtons,
    startRefresh,
    stopRefresh,
    updateActivityTable,
    handleTaskSaveSuccess,
    clearClientCaches,
    resetYearlyChartCaches,
    refreshActivityTable,
    refreshAfterSave,
    renderAsanaCell,
    renderActivityClientCell,
    renderActivityStatusCell,
    renderActivityReportStatusCell,
    renderActivityChargedHourCell,

    renderClientData,
    bindTableActions,
    addClientHours,
    viewClientHoursHistory,
    viewClientDetails,
    refreshSourceData,

    destroy,
  };
})();

export { ActivityToday };
