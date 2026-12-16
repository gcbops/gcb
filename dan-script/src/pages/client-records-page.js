import { AppUtils } from "../utils/utils.js";
import { RequestManager } from "../requests/request-manager.js";
import { Select2Module } from "../components/select2.js";
import { DataTableModule } from "../components/data-table.js";
import { TableModule } from "../tables/tables.js";
import { GcbAuthModule } from "../auth/auth.js";
import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";

const ClientRecordsPage = (() => {
  const ROOT_ID = "client-records-page";
  const TABLE_ID = "#client-records-table";
  const MOBILE_ID = "#client-records-table-mobile";
  const REQUEST_TYPE = "update-admin-client-record-status";
  const CACHE_PREFIX = "adminClientRecords";

  const STATUS_OPTIONS = [
    "PAID",
    "UNPAID",
    "OUTSTANDING",
    "DISPUTED",
    "INVOICED",
  ];

  const PAGE_SIZE = 20;

  const TABLE_INITIAL_STATE = {
    icon: "pe-7s-folder",
    title: "Client records",
    message: "Select a client to view its records.",
  };

  const TABLE_EMPTY_STATE = {
    icon: "pe-7s-folder",
    title: "No client records found",
    message: "Try changing the selected status, project, or search filters.",
  };

  let root = null;
  let managers = [];
  let clients = [];

  let managerId = "";
  let managerName = "";
  let clientName = "";
  let sheetUrl = "";
  let spreadsheetId = "";
  let sheetId = "";

  let clientNames = [];
  let clientSummaryView = "combined";
  let managerSummaryRequestVersion = 0;

  let tableApi = null;
  let searchTimer = null;

  let destroyed = false;
  let fetchVersion = 0;
  let tableRequestVersion = 0;
  let latestTableDraw = null;
  
  let unsubscribe = null;
  let pendingCells = new Set();
  const pendingStatusChanges = new Map();

  const selectedRecords = new Map();
  let dateRangePicker = null;

  const visibleRecords = new Map();

  const refreshedManagerClientIds = new Set();

  let hasInitialTableLoadCompleted = false;

  function escapeHtml(value) {
    return String(value ?? "").replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char],
    );
  }

  function getElement(id) {
    return root?.querySelector(`#${id}`) || null;
  }

  function setText(id, value) {
    const element = getElement(id);

    if (element) {
      element.textContent = value;
    }
  }

  async function callServer(gscriptFunc, extraArgs = []) {
    const authArgs = await getAuthArgs();

    if (!Array.isArray(authArgs)) {
      throw new Error("Unable to retrieve authentication arguments.");
    }

    return new Promise((resolve, reject) => {
      AppUtils.gScriptRun({
        gscriptFunc,
        args: [...authArgs, ...extraArgs],
        staleCheck: false,
        onSuccess: resolve,
        onError: reject,
      });
    });
  }

  function initializeRowSelects(container) {
    if (!container) {return;}

    const $selects = $(container).find(".client-records-status-select");

    if (!$selects.length) {return;}

    $selects.each(function () {
      if ($(this).hasClass("select2-hidden-accessible")) {
        $(this).select2("destroy");
      }
    });

    Select2Module.init($selects);
  }

  function refreshSelect2(select) {
    if (select && $.fn.select2) {
      $(select).trigger("change.select2");
    }
  }

  function resetSelect(select, placeholder, disabled = false) {
    if (!select) {
      return;
    }

    select.innerHTML = select.multiple
      ? ""
      : `<option value="">${escapeHtml(placeholder)}</option>`;

    if (select.multiple) {
      $(select).val([]);
    } else {
      select.value = "";
    }

    select.disabled = disabled;

    refreshSelect2(select);
  }

  function populateSelect(select, items, placeholder, getValue, getLabel) {
    if (!select) {
      return;
    }

    const previousValues = select.multiple
      ? $(select).val() || []
      : [select.value];

    select.innerHTML = [
      ...(!select.multiple
        ? [`<option value="">${escapeHtml(placeholder)}</option>`]
        : []),

      ...items.map((item) => {
        const value = String(getValue(item) ?? "");
        const label = String(getLabel(item) ?? "");

        return `
        <option value="${escapeHtml(value)}">
          ${escapeHtml(label)}
        </option>
      `;
      }),
    ].join("");

    select.disabled = false;

    const availableValues = new Set(
      items.map((item) => String(getValue(item) ?? "")),
    );

    const restoredValues = previousValues.filter((value) =>
      availableValues.has(String(value)),
    );

    if (select.multiple) {
      $(select).val(restoredValues);
    } else {
      select.value = restoredValues[0] || "";
    }

    refreshSelect2(select);
  }

  function getFilteredClients() {
    const activeOnly = getElement("client-records-active-filter")?.checked;
    const untrackedOnly = getElement(
      "client-records-untracked-filter",
    )?.checked;

    if (!activeOnly && !untrackedOnly) {
      return clients;
    }

    return clients.filter((client) => {
      const isActive = client.isActive === true;
      const hasUntracked = client.hasUntracked === true;

      // OR behavior when both filters are enabled.
      return (activeOnly && isActive) || (untrackedOnly && hasUntracked);
    });
  }

  function handleClientFilterChange() {
    const select = getElement("client-records-client");

    const previousClients = $(select).val() || [];
    const filteredClients = getFilteredClients();

    populateSelect(
      select,
      filteredClients,
      filteredClients.length ? "Select clients" : "No matching clients",
      (client) => client.name,
      (client) => client.name,
    );

    const currentClients = $(select).val() || [];

    if (
      JSON.stringify([...previousClients].sort()) !==
      JSON.stringify([...currentClients].sort())
    ) {
      loadClient(currentClients);
    }

    renderActiveFilters();
  }

  function handleManagerChange() {
    loadManagerClients($(this).val());
    renderActiveFilters();
  }

  function handleClientChange() {
    loadClient($(this).val() || []);
    renderActiveFilters();
  }

  function handleStatusFilterChange() {
    renderActiveFilters();
    applyServerFilters();
  }

  function handleTaskChange() {
    renderActiveFilters();
    applyServerFilters();
  }

  function getSelectedStatuses() {
    return $(getElement("client-records-status-filter")).val() || [];
  }

  function getSelectedTasks() {
    return $(getElement("client-records-task")).val() || [];
  }

  function getRecordKey(record) {
    return [
      record.spreadsheetId || spreadsheetId,
      record.sheetId || sheetId,
      record.rowIndex,
      record.statusColumnIndex,
    ].join(":");
  }

  function findRecord(key) {
    return visibleRecords.get(key) || null;
  }

  function formatHours(value) {
    return `${(Number(value) || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} hrs`;
  }

  function updateSelectionUI() {
    const count = getElement("client-records-selected-count");
    const selectAll = getElement("client-records-select-all");

    if (count) {
      count.textContent = `. ${selectedRecords.size} selected`;
      count.hidden = selectedRecords.size === 0;
    }

    // Update the select-all checkbox for the current DataTable page.
    if (selectAll) {
      const selectableKeys = [...visibleRecords.keys()].filter(
        (key) => !pendingCells.has(key),
      );

      const selectedCount = selectableKeys.filter((key) =>
        selectedRecords.has(key),
      ).length;

      selectAll.checked =
        selectableKeys.length > 0 && selectedCount === selectableKeys.length;

      selectAll.indeterminate =
        selectedCount > 0 && selectedCount < selectableKeys.length;

      selectAll.disabled = selectableKeys.length === 0;
    }

    // Keep desktop and mobile checkboxes synchronized.
    root?.querySelectorAll(".client-records-row-select").forEach((checkbox) => {
      checkbox.checked = selectedRecords.has(checkbox.dataset.recordKey);
    });

    updateBulkControls();
  }

  function clearRecordSelection() {
    selectedRecords.clear();
    updateSelectionUI();
  }

  function handleRowSelection(event) {
    const checkbox = event.target.closest(".client-records-row-select");

    if (!checkbox) {
      return;
    }

    const key = checkbox.dataset.recordKey;
    const record = findRecord(key);

    if (!record || pendingCells.has(key)) {
      checkbox.checked = false;
      return;
    }

    if (checkbox.checked) {
      selectedRecords.set(key, record);
    } else {
      selectedRecords.delete(key);
    }

    updateSelectionUI();
  }

  function handleSelectAll(event) {
    const checked = event.target.checked;

    visibleRecords.forEach((record, key) => {
      if (pendingCells.has(key)) {
        selectedRecords.delete(key);
        return;
      }

      if (checked) {
        selectedRecords.set(key, record);
      } else {
        selectedRecords.delete(key);
      }
    });

    updateSelectionUI();
  }

  function initializeDateRangePicker() {
    const input = getElement("client-records-date-filter");

    if (!input || !window.flatpickr) {
      return;
    }

    dateRangePicker?.destroy();

    dateRangePicker = window.flatpickr(input, {
      mode: "range",
      showMonths: window.innerWidth <= 767 ? 1 : 2,
      dateFormat: "M d, Y",
      maxDate: "today",
      disableMobile: true,

      onOpen(selectedDates, dateStr, instance) {
        instance.set("minDate", null);
      },

      onChange(selectedDates, dateStr, instance) {
        if (selectedDates.length === 1) {
          instance.set("minDate", selectedDates[0]);
          return;
        }

        if (selectedDates.length === 2 || selectedDates.length === 0) {
          renderActiveFilters();
          loadManagerSummary();
          applyServerFilters();
        }
      },
    });
  }

  function handleDateRangeClear() {
    if (!dateRangePicker) {
      return;
    }

    dateRangePicker.clear();
    dateRangePicker.set("minDate", null);
  }

  function getSelectedDateRange() {
    const dates = dateRangePicker?.selectedDates || [];

    if (dates.length !== 2) {
      return {
        startDate: "",
        endDate: "",
      };
    }

    return {
      startDate: dateRangePicker.formatDate(dates[0], "Y-m-d"),
      endDate: dateRangePicker.formatDate(dates[1], "Y-m-d"),
    };
  }

  function setSummary(summary) {
    if (!summary) {
      return;
    }

    setText("client-records-total", summary.total ?? 0);
    setText("client-records-total-hours", formatHours(summary.totalHours));

    setText("client-records-paid", summary.paid ?? 0);
    setText("client-records-paid-hours", formatHours(summary.paidHours));

    setText("client-records-unpaid", summary.unpaid ?? 0);
    setText("client-records-unpaid-hours", formatHours(summary.unpaidHours));

    setText("client-records-untracked", summary.untracked ?? 0);
    setText(
      "client-records-untracked-hours",
      formatHours(summary.untrackedHours),
    );

    const statusElements = {
      "client-records-outstanding": summary.outstanding,
      "client-records-outstanding-hours": formatHours(summary.outstandingHours),

      "client-records-disputed": summary.disputed,
      "client-records-disputed-hours": formatHours(summary.disputedHours),

      "client-records-invoiced": summary.invoiced,
      "client-records-invoiced-hours": formatHours(summary.invoicedHours),

      // Existing IDs, retained for compatibility.
      "client-records-status-paid": summary.paid,
      "client-records-status-unpaid": summary.unpaidStatus,
      "client-records-status-outstanding": summary.outstanding,
      "client-records-status-disputed": summary.disputed,
      "client-records-status-invoiced": summary.invoiced,

      "client-records-status-paid-hours": formatHours(summary.paidHours),
      "client-records-status-unpaid-hours": formatHours(
        summary.unpaidStatusHours,
      ),
      "client-records-status-outstanding-hours": formatHours(
        summary.outstandingHours,
      ),
      "client-records-status-disputed-hours": formatHours(
        summary.disputedHours,
      ),
      "client-records-status-invoiced-hours": formatHours(
        summary.invoicedHours,
      ),
    };

    Object.entries(statusElements).forEach(([id, value]) => {
      setText(id, value ?? 0);
    });
  }

  function renderSeparateClientSummaries(clientSummaries = []) {
    const container = getElement("client-records-summary-clients");

    if (!container) {return;}

    if (!clientSummaries.length) {
      container.innerHTML = `
        <div class="col-12">
          <div class="card skeleton-target card-shadow-sm border-0 bg-white">
            <div class="card-body text-center py-5">
              <div class="text-muted mb-2">
                <i class="fas fa-users fa-2x"></i>
              </div>
              <div class="fw-semibold text-dark mb-1">
                No client summaries available
              </div>
              <p class="text-muted small mb-0">
                Select one or more clients to view their individual summaries.
              </p>
            </div>
          </div>
        </div>
      `;
      return;
    }

    const statuses = [
      { key: "paid", label: "Paid" },
      { key: "unpaid", label: "Unpaid" },
      { key: "untracked", label: "Untracked" },
      { key: "outstanding", label: "Outstanding" },
      { key: "disputed", label: "Disputed" },
      { key: "invoiced", label: "Invoiced" },
    ];

    container.innerHTML = clientSummaries
      .map(({ clientName, summary = {} }) => {
        const statusRows = statuses
          .map(
            ({ key, label }) => `
        <div class="d-flex justify-content-between align-items-center py-2 border-bottom">
          <span class="text-muted small">${label}</span>
          <div class="d-flex align-items-center gap-3">
            <span class="fw-semibold text-dark small">
              ${(Number(summary[key]) || 0).toLocaleString()}
            </span>
            <span class="text-muted small text-end" style="min-width: 65px;">
              ${escapeHtml(formatHours(summary[`${key}Hours`]))}
            </span>
          </div>
        </div>
      `,
          )
          .join("");

        return `
        <div class="col-12 col-xl-6">
          <div class="card skeleton-target card-shadow-sm border-0 bg-white">
            <div class="card-body p-3 p-lg-4">

              <!-- CLIENT HEADER -->
              <div class="d-flex align-items-center gap-3 mb-4">
                <div class="rounded-circle bg-primary-light text-primary d-flex align-items-center justify-content-center flex-shrink-0"
                    style="width: 42px; height: 42px;">
                  <i class="fas fa-user"></i>
                </div>

                <div class="flex-grow-1 min-w-0">
                  <div class="text-muted small mb-1">CLIENT</div>
                  <h6 class="fw-bold text-dark mb-0 text-break">
                    ${escapeHtml(clientName)}
                  </h6>
                </div>

                <span class="badge bg-light text-muted border fw-medium">
                  Summary
                </span>
              </div>

              <!-- PRIMARY METRICS -->
              <div class="row g-3 mb-4">
                <div class="col-6">
                  <div class="bg-light rounded p-3">
                    <div class="text-muted small mb-1">Total Records</div>
                    <div class="h4 fw-bold text-dark mb-0">
                      ${(Number(summary.total) || 0).toLocaleString()}
                    </div>
                  </div>
                </div>

                <div class="col-6">
                  <div class="bg-light rounded p-3">
                    <div class="text-muted small mb-1">Total Hours</div>
                    <div class="h4 fw-bold text-dark mb-0">
                      ${escapeHtml(formatHours(summary.totalHours))}
                    </div>
                  </div>
                </div>
              </div>

              <!-- STATUS BREAKDOWN -->
              <div class="border-top pt-3">
                <div class="d-flex justify-content-between align-items-center mb-2">
                  <span class="fw-semibold text-dark small">Status Breakdown</span>
                  <span class="text-muted small">Records / Hours</span>
                </div>

                <div>
                  ${statusRows.replace(/border-bottom(?=(?:[\s\S]*$))/, "")}
                </div>
              </div>

            </div>
          </div>
        </div>
      `;
      })
      .join("");
  }

  async function loadManagerSummary() {
    if (!managerId || !clients.length) {
      resetManagerSummary();
      setSummaryLoading("manager", false);
      return;
    }

    const requestVersion = ++managerSummaryRequestVersion;
    const requestManagerId = managerId;
    const dateRange = getSelectedDateRange();

    setSummaryLoading("manager", true);

    try {
      const response = await callServer("getAdminClientRecordsManagerSummary", [
        {
          managerId: requestManagerId,
          managerClientNames: clients.map((client) => client.name),
          startDate: dateRange.startDate,
          endDate: dateRange.endDate,
        },
      ]);

      if (
        requestVersion !== managerSummaryRequestVersion ||
        managerId !== requestManagerId
      ) {
        return;
      }

      setManagerSummary(response.managerSummary, "manager-summary");
      setManagerDateRangeSummary(response.managerDateRangeSummary);
    } catch (error) {
      if (
        requestVersion !== managerSummaryRequestVersion ||
        managerId !== requestManagerId
      ) {
        return;
      }

      console.error("[ClientRecords] Manager summary error:", error);
      resetManagerSummary();
    } finally {
      if (
        requestVersion === managerSummaryRequestVersion &&
        managerId === requestManagerId
      ) {
        setSummaryLoading("manager", false);
      }
    }
  }

  function setManagerSummary(summary, prefix) {
    const values = {
      total: summary?.total ?? 0,
      "total-hours": formatHours(summary?.totalHours),

      paid: summary?.paid ?? 0,
      "paid-hours": formatHours(summary?.paidHours),

      unpaid: summary?.unpaid ?? 0,
      "unpaid-hours": formatHours(summary?.unpaidHours),

      untracked: summary?.untracked ?? 0,
      "untracked-hours": formatHours(summary?.untrackedHours),
    };

    Object.entries(values).forEach(([suffix, value]) => {
      setText(`${prefix}-${suffix}`, value);
    });
  }

  function updateManagerDateRangeLabel() {
    const dates = dateRangePicker?.selectedDates || [];

    if (dates.length !== 2) {
      setText(
        "manager-summary-date-label",
        "All dates — select a date range to see a period-specific overview.",
      );
      return;
    }

    const start = dateRangePicker.formatDate(dates[0], "M d, Y");
    const end = dateRangePicker.formatDate(dates[1], "M d, Y");

    setText("manager-summary-date-label", `${start} – ${end}`);
  }

  function setManagerDateRangeSummary(summary) {
    const dates = dateRangePicker?.selectedDates || [];

    if (dates.length !== 2) {
      [
        "manager-summary-range-total",
        "manager-summary-range-total-hours",
        "manager-summary-range-paid",
        "manager-summary-range-paid-hours",
        "manager-summary-range-unpaid",
        "manager-summary-range-unpaid-hours",
        "manager-summary-range-untracked",
        "manager-summary-range-untracked-hours",
      ].forEach((id) => setText(id, "—"));

      updateManagerDateRangeLabel();
      return;
    }

    setManagerSummary(summary, "manager-summary-range");
    updateManagerDateRangeLabel();
  }

  function setClientSummaryView(view) {
    clientSummaryView = view === "separate" ? "separate" : "combined";

    const combined = getElement("client-records-summary-combined");
    const separate = getElement("client-records-summary-separate");

    if (combined) {
      combined.hidden = clientSummaryView !== "combined";
    }

    if (separate) {
      separate.hidden = clientSummaryView !== "separate";
    }

    root?.querySelectorAll("[data-client-summary-view]").forEach((button) => {
      const active = button.dataset.clientSummaryView === clientSummaryView;

      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function handleClientSummaryViewChange(event) {
    const button = event.target.closest("[data-client-summary-view]");

    if (!button) {
      return;
    }

    setClientSummaryView(button.dataset.clientSummaryView);
  }

  function setMatchingSummary(summary) {
    if (!summary) {
      return;
    }

    setText("client-records-matching-count", summary.total ?? 0);
    setText("client-records-matching-hours", formatHours(summary.totalHours));
  }

  function updateTaskOptions(taskOptions) {
    if (!Array.isArray(taskOptions)) {
      return;
    }

    populateSelect(
      getElement("client-records-task"),
      taskOptions,
      "All projects and tasks",
      (task) => task,
      (task) => task,
    );

    renderActiveFilters();
  }

  function resetSummary() {
    [
      "client-records-total",
      "client-records-paid",
      "client-records-unpaid",
      "client-records-untracked",

      "client-records-total-hours",
      "client-records-paid-hours",
      "client-records-unpaid-hours",
      "client-records-untracked-hours",

      "client-records-outstanding",
      "client-records-outstanding-hours",
      "client-records-disputed",
      "client-records-disputed-hours",
      "client-records-invoiced",
      "client-records-invoiced-hours",

      "client-records-status-paid",
      "client-records-status-unpaid",
      "client-records-status-outstanding",
      "client-records-status-disputed",
      "client-records-status-invoiced",

      "client-records-status-paid-hours",
      "client-records-status-unpaid-hours",
      "client-records-status-outstanding-hours",
      "client-records-status-disputed-hours",
      "client-records-status-invoiced-hours",

      "client-records-matching-count",
      "client-records-matching-hours",
    ].forEach((id) => setText(id, "—"));
  }

  function resetManagerSummary() {
    [
      "manager-summary-total",
      "manager-summary-total-hours",
      "manager-summary-paid",
      "manager-summary-paid-hours",
      "manager-summary-unpaid",
      "manager-summary-unpaid-hours",
      "manager-summary-untracked",
      "manager-summary-untracked-hours",

      "manager-summary-range-total",
      "manager-summary-range-total-hours",
      "manager-summary-range-paid",
      "manager-summary-range-paid-hours",
      "manager-summary-range-unpaid",
      "manager-summary-range-unpaid-hours",
      "manager-summary-range-untracked",
      "manager-summary-range-untracked-hours",
    ].forEach((id) => setText(id, "—"));

    updateManagerDateRangeLabel();
  }

  function updateSheetLink() {
    const link = getElement("client-records-open-sheet");

    if (!link) {return;}

    link.hidden = !sheetUrl;

    if (sheetUrl) {
      link.href = sheetUrl;
    } else {
      link.removeAttribute("href");
    }
  }

  function updateClientSheetLink() {
    const link = getElement("client-records-open-client-sheet");

    if (!link) {
      return;
    }

    const hasClientSheet =
      clientNames.length === 1 &&
      Boolean(spreadsheetId) &&
      sheetId !== "" &&
      sheetId !== null &&
      sheetId !== undefined;

    link.hidden = !hasClientSheet;

    if (hasClientSheet) {
      link.href = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit#gid=${encodeURIComponent(sheetId)}`;
    } else {
      link.removeAttribute("href");
    }
  }

  function updateRecordsButton() {
    const button = getElement("client-records-update-button");
    const count = getElement("client-records-update-count");
    const revertButton = getElement("client-records-revert-changes");

    const total = pendingStatusChanges.size;

    if (button) {
      button.classList.toggle("d-none", total === 0);
    }

    if (count) {
      count.textContent = String(total);
    }

    if (revertButton) {
      revertButton.classList.toggle("d-none", total === 0);
    }
  }

  function updateBulkControls() {
    const applyButton = getElement("client-records-bulk-apply");
    const statusSelect = getElement("client-records-bulk-status");

    if (applyButton) {
      applyButton.disabled = selectedRecords.size === 0 || !statusSelect?.value;
    }
  }

  function getPendingStatusOperations() {
    return Array.from(pendingStatusChanges.values());
  }

  async function loadManagers() {
    const version = ++fetchVersion;

    DataTableModule.showInitialState(TABLE_ID, {
      icon: "pe-7s-folder",
      title: "Client records",
      message: "Select a manager to view client records.",
    });
    
    TableModule.showMobileStackInitialState(MOBILE_ID, {
      icon: "pe-7s-folder",
      title: "Client records",
      message: "Select a manager to view client records.",
    });

    DataTableModule.showLoaderDelayed(TABLE_ID, {
      delay: 300,
      message: "Loading organization managers...",
      mobileContainerId: MOBILE_ID,
    });

    try {
      const result = await callServer("getAdminClientRecordManagers");

      if (destroyed || version !== fetchVersion) {
        return;
      }

      DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_ID);
      TableModule.hideMobileStackLoader(MOBILE_ID);

      managers = Array.isArray(result) ? result : [];

      populateSelect(
        getElement("client-records-manager"),
        managers,
        "Select manager",
        (manager) => manager.managerId,
        (manager) => manager.managerName,
      );

      if (!managers.length) {
        AppUtils.showFeedback("No enabled managers are available.", {
          target: "#client-records-feedback",
          type: "info",
        });
        return;
      }

      AppUtils.showFeedback("", {
        target: "#client-records-feedback",
      });
    } catch (error) {
      DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_ID);
      TableModule.hideMobileStackLoader(MOBILE_ID);
      
      if (destroyed || version !== fetchVersion) {
        return;
      }

      const message = "Unable to load organization managers.";
      
      AppUtils.showFeedback(message, {
        target: "#client-records-feedback",
        type: "error",
      });

      console.error("[ClientRecords] Error:", error?.message || message);
    }
  }
  
  async function loadManagerClients(selectedManagerId) {
    const version = ++fetchVersion;

    tableRequestVersion++;
    latestTableDraw = null;

    pendingStatusChanges.clear();

    updateRecordsButton();
    updateBulkControls();

    managerId = String(selectedManagerId || "").trim();

    const requestManagerId = managerId;

    const manager = managers.find((item) => String(item.managerId) === managerId);

    managerName = manager?.managerName || "";

    clientName = "";
    clientNames = [];
    clients = [];
    sheetUrl = "";
    spreadsheetId = "";
    sheetId = "";

    updateSheetLink();
    updateClientSheetLink();

    clearRecordSelection();
    visibleRecords.clear();
    pendingCells.clear();

    resetSelect(getElement("client-records-client"), "Select client", true);
    resetSelect(getElement("client-records-task"), "All projects and tasks");

    managerSummaryRequestVersion++;
    hasInitialTableLoadCompleted = false;

    resetSummary();
    resetManagerSummary();

    destroyTable();
    updateSheetLink();

    DataTableModule.showInitialState(TABLE_ID, TABLE_INITIAL_STATE);
    TableModule.showMobileStackInitialState(MOBILE_ID, TABLE_INITIAL_STATE);

    if (!managerId) {
      AppUtils.showFeedback("", {
        target: "#client-records-feedback",
      });
      return;
    }

    AppUtils.showFeedback("Loading manager clients...", {
      target: "#client-records-feedback",
      type: "info",
    });

    const cacheKey = `adminClientRecords_managerClients_${requestManagerId}`;

    // Refresh this manager's cache once per page load.
    const shouldRefresh = !refreshedManagerClientIds.has(requestManagerId);

    if (shouldRefresh) {
      refreshedManagerClientIds.add(requestManagerId);
    }

    let lastClientDataKey = null;

    try {
      AppUtils.cachedGScriptCall(
        cacheKey,
        "getAdminManagerClientDetails",
        [requestManagerId],

        // Called immediately with cached data, then again with fresh data.
        (result) => {
          if (
            destroyed ||
            version !== fetchVersion ||
            managerId !== requestManagerId
          ) {
            return;
          }

          const clientDataKey = JSON.stringify(result?.clients || []);

          // Avoid rendering identical cached and fresh responses twice.
          if (clientDataKey === lastClientDataKey) {
            return;
          }

          lastClientDataKey = clientDataKey;

          clients = Array.isArray(result?.clients)
            ? result.clients
                .filter((client) => client?.name)
                .sort((a, b) => a.name.localeCompare(b.name))
            : [];

          if (!clients.length) {
            resetManagerSummary();

            resetSelect(
              getElement("client-records-client"),
              "No clients available",
              true,
            );

            AppUtils.showFeedback(`No clients were found for ${managerName}.`, {
              target: "#client-records-feedback",
              type: "info",
            });

            return;
          }

          // Load manager summary without delaying the client dropdown.
          loadManagerSummary();

          const filteredClients = getFilteredClients();

          populateSelect(
            getElement("client-records-client"),
            filteredClients,
            filteredClients.length ? "Select client" : "No matching clients",
            (client) => client.name,
            (client) => client.name,
          );

          renderActiveFilters();

          AppUtils.showFeedback("", {
            target: "#client-records-feedback",
          });
        },

        false, // log
        shouldRefresh, // reset: refresh on first visit this page load
        24 * 60 * 60 * 1000, // cache expiry: 24 hours
        null, // onFreshData: callback already handles fresh data

        // Background refresh error handling.
        (error) => {
          refreshedManagerClientIds.delete(requestManagerId);

          if (
            destroyed ||
            version !== fetchVersion ||
            managerId !== requestManagerId
          ) {
            return;
          }

          if (clients.length) {
            AppUtils.showFeedback(
              "Showing saved client data. Unable to refresh the latest client list.",
              {
                target: "#client-records-feedback",
                type: "error",
              },
            );
          } else {
            resetSelect(
              getElement("client-records-client"),
              "Unable to load clients",
              true,
            );

            AppUtils.showFeedback("Unable to load the manager's clients.", {
              target: "#client-records-feedback",
              type: "error",
            });
          }

          console.error(
            "[ClientRecords] Error loading manager clients:",
            error?.message || error,
          );
        },
      );
    } catch (error) {
      refreshedManagerClientIds.delete(requestManagerId);

      if (
        destroyed ||
        version !== fetchVersion ||
        managerId !== requestManagerId
      ) {
        return;
      }

      AppUtils.showFeedback("Unable to load the manager's clients.", {
        target: "#client-records-feedback",
        type: "error",
      });

      console.error("[ClientRecords] Error:", error?.message || error);
    }
  }

  function loadClient(names) {
    const version = ++fetchVersion;

    tableRequestVersion++;
    latestTableDraw = null;

    pendingStatusChanges.clear();

    updateRecordsButton();
    updateBulkControls();

    clientNames = [
      ...new Set(
        (Array.isArray(names) ? names : names ? [names] : [])
          .map((name) => String(name || "").trim())
          .filter(Boolean),
      ),
    ];

    // Preserve the singular value only when exactly one client is selected.
    clientName = clientNames.length === 1 ? clientNames[0] : "";

    sheetUrl = "";
    spreadsheetId = "";
    sheetId = "";

    updateSheetLink();
    updateClientSheetLink();

    clearRecordSelection();
    visibleRecords.clear();
    pendingCells.clear();

    resetSummary();
    destroyTable();

    if (managerId) {
      handleRequestState(RequestManager.getState());
    }

    AppUtils.showFeedback("", {
      target: "#client-records-feedback",
    });

    // A manager is required, but selecting specific clients is optional.
    if (!managerId) {
      return;
    }

    try {
      initializeTable();

      if (destroyed || version !== fetchVersion) {
        return;
      }
    } catch (error) {
      if (destroyed || version !== fetchVersion) {
        return;
      }

      const message = "Unable to initialize client records.";

      AppUtils.showFeedback(message, {
        target: "#client-records-feedback",
        type: "error",
      });

      console.error("[ClientRecords] Error:", error?.message || message);
    }
  }

  function setSummaryLoading(type, loading) {
    const id =
      type === "manager"
        ? "client-records-manager-summary-loading"
        : "client-records-summary-loading";

    const element = getElement(id);

    if (!element) {return;}

    element.classList.toggle("d-none", !loading);
    element.classList.toggle("d-flex", loading);
  }

  function clearRecordCache() {
    AppUtils.cacheClearByPrefix(CACHE_PREFIX);
  }

  function getServerParams(request = {}) {
    const order = request.order?.[0] || {};
    const dateRange = getSelectedDateRange();

    const requestedColumn = Number.isInteger(order.column) ? order.column : 4;

    return {
      managerId,

      clientNames: [...clientNames],
      managerClientNames: clients.map((client) => client.name),

      start: Number(request.start) || 0,
      length: Number(request.length) || PAGE_SIZE,

      statuses: getSelectedStatuses(),
      tasks: getSelectedTasks(),

      startDate: dateRange.startDate,
      endDate: dateRange.endDate,

      search: String(request.search?.value || "").trim(),

      orderColumn: Math.max(0, requestedColumn - 1),
      orderDirection: order.dir === "asc" ? "asc" : "desc",
    };
  }

  function createTableAjax() {
    return function (request, success, settings, context, error) {
      if (!context) {
        error?.(new Error("Missing client records request context."));
        return;
      }

      AppUtils.gScriptRun({
        gscriptFunc: "getAdminClientRecordsData",

        args: [context.sessionId, context.signature, context.params],

        staleCheck: false,

        onSuccess(result) {
          if (destroyed || !isCurrentCache(context)) {
            return;
          }

          const records = Array.isArray(result?.data) ? result.data : [];

          sheetUrl = result?.sheetUrl || "";

          // A sheet ID is only unambiguous when one client is selected.
          spreadsheetId =
            clientNames.length === 1 ? result?.spreadsheetId || "" : "";

          sheetId = clientNames.length === 1 ? (result?.sheetId ?? "") : "";

          updateSheetLink();
          updateClientSheetLink();

          handleCachedResponse(result);

          const data = records.map((record) => ({
            ...record,

            managerId,
            managerName,

            // Preserve each record's own sheet identity.
            clientName: record.clientName || "",
            spreadsheetId: record.spreadsheetId || "",
            sheetId: record.sheetId ?? "",
          }));

          success({
            ...result,

            draw: request.draw,
            data,

            recordsTotal: Number(result?.recordsTotal) || 0,
            recordsFiltered: Number(result?.recordsFiltered) || 0,
          });
        },

        onError: error,
      });
    };
  }

  async function getBatchCacheKey(dtRequest) {
    const request = DataTableModule.normalizeRequest(dtRequest);

    // Capture request state BEFORE awaiting authentication.
    const requestVersion = tableRequestVersion;

    latestTableDraw = request.draw;

    const params = getServerParams(dtRequest);

    params.draw = request.draw;

    const [sessionId, signature] = await GcbAuthModule.getAuthArgs();

    const cacheIdentity = DataTableModule.createCacheIdentity(
      CACHE_PREFIX,
      [sessionId, signature],
      {
        managerId: params.managerId,

        clientNames: [...params.clientNames].sort(),
        managerClientNames: [...params.managerClientNames].sort(),

        statuses: params.statuses,
        tasks: params.tasks,

        start: params.start,
        length: params.length,

        search: params.search,

        orderColumn: params.orderColumn,
        orderDirection: params.orderDirection,

        startDate: params.startDate,
        endDate: params.endDate,
      },
    );

    return {
      key: cacheIdentity,

      context: {
        sessionId,
        signature,

        request,
        params,

        requestVersion,
        cacheIdentity,
      },
    };
  }

  function isCurrentCache(context) {
    if (!context || destroyed) {
      return false;
    }

    const dateRange = getSelectedDateRange();

    const currentManagerClients = clients.map((client) => client.name);

    return (
      context.params?.startDate === dateRange.startDate &&
      context.params?.endDate === dateRange.endDate &&
      context.requestVersion === tableRequestVersion &&
      context.request?.draw === latestTableDraw &&
      context.params?.managerId === managerId &&
      JSON.stringify([...(context.params?.clientNames || [])].sort()) ===
        JSON.stringify([...clientNames].sort()) &&
      JSON.stringify([...(context.params?.managerClientNames || [])].sort()) ===
        JSON.stringify([...currentManagerClients].sort()) &&
      JSON.stringify(context.params?.statuses || []) ===
        JSON.stringify(getSelectedStatuses()) &&
      JSON.stringify(context.params?.tasks || []) ===
        JSON.stringify(getSelectedTasks())
    );
  }

  function getDefaultPageSize() {
    const statuses = getSelectedStatuses();
    const tasks = getSelectedTasks();

    const isDefaultUntrackedView =
      statuses.length === 1 &&
      statuses[0] === "UNTRACKED" &&
      tasks.length === 0;

    return isDefaultUntrackedView ? 20 : 10;
  }

  function handleCachedResponse(response) {
    if (!response || destroyed) {
      return;
    }

    setSummary(response.statusSummary);

    renderSeparateClientSummaries(response.clientSummaries || []);

    setMatchingSummary(response.matchingSummary);

    updateTaskOptions(response.taskOptions);

    if (response.sheetUrl) {
      sheetUrl = response.sheetUrl;
      updateSheetLink();
    }

    setSummaryLoading("client", true);

    DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_ID);
    TableModule.hideMobileStackLoader(MOBILE_ID);
  }

  function createColumns() {
    return [
      {
        data: null,
        orderable: false,
        searchable: false,
        className: "text-center align-middle",
        width: "40px",
        render(data, type, record) {
          if (type !== "display") {
            return "";
          }

          const key = getRecordKey(record);
          const selected = selectedRecords.has(key);
          const pending = pendingCells.has(key);

          return `
      <input
        type="checkbox"
        class="form-check-input client-records-row-select"
        data-record-key="${escapeHtml(key)}"
        ${selected ? "checked" : ""}
        ${pending ? "disabled" : ""}
        aria-label="Select ${escapeHtml(record.task || "record")}"
      >
    `;
        },
      },
      {
        data: "type",
        defaultContent: "",
        render(data, type) {
          return type === "display" ? escapeHtml(data ?? "—") : (data ?? "");
        },
      },
      {
        data: "task",
        defaultContent: "",
        render(data, type) {
          return type === "display" ? escapeHtml(data ?? "—") : (data ?? "");
        },
      },
      {
        data: "hours",
        className: "text-center",
        defaultContent: "",
        render(data, type) {
          return type === "display"
            ? escapeHtml(data ?? "—")
            : Number(data) || 0;
        },
      },
      {
        data: "date",
        render: function (data, type) {
          if (!data) {
            return "";
          }

          if (type !== "display") {
            return data;
          }

          const date = new Date(`${data}T00:00:00`);

          if (Number.isNaN(date.getTime())) {
            return data;
          }

          return `${date.getMonth() + 1}/${date.getDate()}/${date.getFullYear()}`;
        },
        className: "text-center",
      },
      {
        data: "status",
        className: "client-records-status-cell text-center",
        orderable: true,
        render(data, type, record) {
          if (type !== "display") {
            return data || "";
          }

          return `
            <div>
              ${renderStatusSelect(record)}
            </div>
          `;
        },
      },
    ];
  }

  function renderStatusSelect(record) {
    const key = getRecordKey(record);
    const pending = pendingCells.has(key);

    const currentStatus = String(record.status || "")
      .trim()
      .toUpperCase();

    const currentStatusNormalized = currentStatus.replace(/[^A-Z0-9]/g, "");

    const stagedStatus = pendingStatusChanges.get(key)?.newStatus || "";
    const displayStatus = stagedStatus || currentStatusNormalized;

    const options = [
      `<option value="" ${
        !displayStatus ? "selected" : ""
      }>Select Status</option>`,

      ...STATUS_OPTIONS.map(
        (status) => `
        <option
          value="${status}"
          ${displayStatus === status ? "selected" : ""}
        >
          ${status.charAt(0) + status.slice(1).toLowerCase()}
        </option>
      `,
      ),

      // Only allow removing an existing status.
      ...(currentStatus || stagedStatus
        ? [
            `<option value="UNTRACKED" ${
              displayStatus === "UNTRACKED" ? "selected" : ""
            }>Untracked</option>`,
          ]
        : []),

      // Preserve an existing non-standard value.
      ...(currentStatus &&
      !STATUS_OPTIONS.some((status) => status === currentStatusNormalized)
        ? [
            `
      <option
        value="${escapeHtml(currentStatus)}"
        ${!stagedStatus ? "selected" : ""}
      >
        ${escapeHtml(currentStatus)}
      </option>
    `,
          ]
        : []),
    ].join("");

    return `
    <select
      class="client-records-status-select custom-select js-select2 select2-md and select2-w-auto"
      data-status-record="${escapeHtml(key)}"
      aria-label="Update status for ${escapeHtml(record.task)}"
      ${pending ? "disabled" : ""}
    >
      ${options}
    </select>
    ${
      pending
        ? '<small class="text-muted d-block mt-1">Queued or processing...</small>'
        : ""
    }
  `;
  }

  function renderMobileRows(rows = []) {
    const container = getElement("client-records-table-mobile");

    if (!container) {
      return;
    }

    if (!Array.isArray(rows) || !rows.length) {
      container.innerHTML = `
      <div class="text-center py-5">
        <div class="rounded-circle bg-light d-inline-flex align-items-center justify-content-center p-3 mb-3">
          <i class="fa-solid fa-folder-open text-muted fs-3"></i>
        </div>

        <h6 class="fw-bold text-dark mb-1">
          ${escapeHtml(TABLE_EMPTY_STATE.title)}
        </h6>

        <p class="font-size-sm text-secondary mb-0">
          ${escapeHtml(TABLE_EMPTY_STATE.message)}
        </p>
      </div>
    `;
      return;
    }

    const cards = rows.map((record) => {
      const key = getRecordKey(record);

      return `
      <div
        class="table-details-mobile-stack-card client-records-mobile-card"
        data-record-key="${escapeHtml(key)}"
      >

        <div class="table-details-mobile-stack-heading">

          <div class="d-flex align-items-start gap-2">

            <input
              type="checkbox"
              class="form-check-input client-records-row-select mt-1"
              data-record-key="${escapeHtml(key)}"
              ${selectedRecords.has(key) ? "checked" : ""}
              ${pendingCells.has(key) ? "disabled" : ""}
              aria-label="Select ${escapeHtml(record.task || "record")}"
            >

            <div class="table-details-mobile-stack-identity flex-grow-1">
              <strong>
                ${escapeHtml(record.task || "Untitled Task")}
              </strong>

              <small>
                ${escapeHtml(record.type || "Uncategorized")}
              </small>
            </div>

          </div>

          <span class="badge bg-light text-dark">
            ${escapeHtml(record.hours ?? 0)} hrs
          </span>

        </div>

        <div class="table-details-mobile-stack-details">

          <div class="d-flex justify-content-between align-items-center">
            <span class="text-muted font-size-xs">Date</span>

            <strong class="font-size-sm">
              ${escapeHtml(record.date || "—")}
            </strong>
          </div>

          <div class="client-records-mobile-status">

            <label class="text-muted font-size-xs mb-2">
              Payment Status
            </label>

            ${renderStatusSelect(record)}

          </div>

        </div>

      </div>
    `;
    });

    container.innerHTML = cards.join("");

    initializeRowSelects(container);
  }

  function updateResultCount(api) {
    if (!api) {return;}

    const info = api.page.info();

    setText(
      "client-records-result-count",
      `${info.recordsDisplay} of ${info.recordsTotal} records`,
    );
  }

  function handleTableDraw() {
    if (!tableApi || destroyed) {
      return;
    }

    const rows = tableApi.rows({ page: "current" }).data().toArray();

    visibleRecords.clear();

    rows.forEach((record) => {
      visibleRecords.set(getRecordKey(record), record);
    });

    initializeRowSelects(getElement("client-records-tbody"));

    updateResultCount(tableApi);
    updateBulkControls();
    updateSelectionUI();
  }

  function handleTableError(error, context) {
    if (destroyed || !isCurrentCache(context)) {
      return;
    }

    DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_ID);
    TableModule.hideMobileStackLoader(MOBILE_ID);

    if (handleInvalidSessionError(error)) {
      return;
    }

    const message = error?.message || "Unable to load client records.";

    console.error("[ClientRecords] Table loading failed:", message);

    TableModule.showRegularTableError(TABLE_ID, message);
    AppUtils.errorDataMobileLoader(message, MOBILE_ID);
  }

  function initializeTable() {
    if (!managerId) {
      return;
    }

    destroyTable();

    const ajax = createTableAjax();

    DataTableModule.init({
      title: "Client Records",
      tableId: TABLE_ID,

      options: {
        serverSide: true,
        processing: true,
        deferRender: true,
        searching: true,
        searchDelay: 350,
        orderMulti: false,
        pageLength: getDefaultPageSize(),
        lengthMenu: [10, 20, 25, 50, 100],
        order: [[4, "desc"]],

        ajax,
        columns: createColumns(),

        batchCache: {
          enabled: true,
          expiry: 5 * 60 * 1000,
          backgroundRefresh: false,
          getKey: getBatchCacheKey,
          isCurrent: isCurrentCache,

          onCacheMiss: () => {
            setSummaryLoading("client", true);

            if (hasInitialTableLoadCompleted) {
              return;
            }

            DataTableModule.showLoaderDelayed(TABLE_ID, {
              delay: 3000,
              message: "Loading client records...",
              mobileContainerId: MOBILE_ID,
            });
          },

          onCachedData: (response) => {
            hasInitialTableLoadCompleted = true;
            handleCachedResponse(response);
            setSummaryLoading("client", false);
          },

          onFreshData: (response, context, request, isBackground) => {
            hasInitialTableLoadCompleted = true;
            handleCachedResponse(response);
            setSummaryLoading("client", false);
          },

          onError: (error) => {
            setSummaryLoading("client", false);
            handleTableError(error);
          },

          errorResponse: {
            data: [],
            recordsTotal: 0,
            recordsFiltered: 0,
          },
        },

        drawCallback: function () {
          const api = this.api();
          const hasRecords = api.page.info().recordsDisplay > 0;

          if (!hasRecords) {
            TableModule.showRegularTableEmpty(TABLE_ID, {
              icon: "pe-7s-search",
              title: "No matching records",
              message: "No client records match the selected filters.",
              footer: "Try adjusting your filters to see more records.",
            });
          } else {
            TableModule.clearRegularTableState(TABLE_ID);
          }
        },

        initialState: TABLE_INITIAL_STATE,
        emptyState: TABLE_EMPTY_STATE,
      },

      callback(api) {
        if (destroyed) {
          return;
        }

        tableApi = api;

        $(TABLE_ID)
          .off("draw.dt.clientRecords")
          .on("draw.dt.clientRecords", handleTableDraw);

        handleTableDraw();
      },
    });

    TableModule.initMobileStackControls({
      tableId: TABLE_ID,
      containerId: MOBILE_ID,

      searchable: false,
      sortable: true,
      pagination: true,

      pageSizes: [10, 20, 25, 50],

      sortColumns: [
        { column: 1, label: "Type" },
        { column: 2, label: "Task" },
        { column: 3, label: "Hours" },
        { column: 4, label: "Date" },
        { column: 5, label: "Status" },
      ],

      defaultSortColumn: 4,
      defaultSortDirection: "desc",

      initialState: TABLE_INITIAL_STATE,
      emptyState: TABLE_EMPTY_STATE,

      onRender(rows) {
        renderMobileRows(rows);
      },
    });
  }

  function destroyTable() {
    DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_ID);
    TableModule.hideMobileStackLoader(MOBILE_ID);

    $(TABLE_ID).off(".clientRecords");

    TableModule.destroyMobileStackControls(TABLE_ID);
    DataTableModule.destroy(TABLE_ID);

    tableApi = null;
    visibleRecords.clear();

    const tbody = getElement("client-records-tbody");
    const mobile = getElement("client-records-table-mobile");

    if (tbody) {
      tbody.innerHTML = "";
    }

    if (mobile) {
      mobile.innerHTML = "";
    }
  }

  function reloadTable(resetPaging = false) {
    if (!tableApi) {return;}

    tableApi.ajax.reload(null, resetPaging);
  }

  function applyServerFilters() {
    if (!tableApi || destroyed) {
      return;
    }

    const table = DataTableModule.getInstance(TABLE_ID);

    if (!table) {
      return;
    }

    tableRequestVersion++;

    clearRecordCache();
    clearRecordSelection();

    TableModule.showRegularTableLoader(
      TABLE_ID,
      "Applying client record filters...",
    );

    TableModule.showMobileStackLoader(
      MOBILE_ID,
      "Applying client record filters...",
    );

    const pageSize = getDefaultPageSize();

    if (table.page.len() !== pageSize) {
      table.page.len(pageSize);
    }

    table.page("first").draw();
  }

  function renderActiveFilters() {
    const container = getElement("client-records-active-filters");
    const chipsContainer = getElement("client-records-active-filter-chips");

    if (!container || !chipsContainer) {
      return;
    }

    chipsContainer.innerHTML = "";

    const filters = [];

    function addFilter(type, value, label) {
      filters.push({ type, value, label });
    }

    // MANAGER
    const managerSelect = getElement("client-records-manager");
    const selectedManager = managerSelect?.selectedOptions?.[0];

    if (managerSelect?.value && selectedManager) {
      addFilter(
        "manager",
        managerSelect.value,
        `Manager: ${selectedManager.textContent.trim()}`,
      );
    }

    // CLIENTS
    const selectedClients = Array.from(
      getElement("client-records-client")?.selectedOptions || [],
    )
      .map((option) => option.textContent.trim())
      .filter(Boolean);

    if (selectedClients.length) {
      addFilter("clients", "", `Client: ${selectedClients.join(", ")}`);
    }

    // PROJECTS / TASKS
    const selectedTasks = Array.from(
      getElement("client-records-task")?.selectedOptions || [],
    )
      .map((option) => option.textContent.trim())
      .filter(Boolean);

    if (selectedTasks.length) {
      addFilter("tasks", "", `Project: ${selectedTasks.join(", ")}`);
    }

    // PAYMENT STATUS
    const selectedStatuses = Array.from(
      getElement("client-records-status-filter")?.selectedOptions || [],
    )
      .map((option) => option.textContent.trim())
      .filter(Boolean);

    if (selectedStatuses.length) {
      addFilter(
        "statuses",
        "",
        `Payment Status: ${selectedStatuses.join(", ")}`,
      );
    }

    // CLIENT LIST CHECKBOXES
    if (getElement("client-records-active-filter")?.checked) {
      addFilter("active", "active", "Client filter: Active");
    }

    if (getElement("client-records-untracked-filter")?.checked) {
      addFilter("untracked", "untracked", "Client filter: Untracked");
    }

    // DATE RANGE
    const dateRange = getSelectedDateRange();

    if (dateRange.startDate && dateRange.endDate) {
      const dates = dateRangePicker.selectedDates;

      const start = dateRangePicker.formatDate(dates[0], "M j, Y");
      const end = dateRangePicker.formatDate(dates[1], "M j, Y");

      addFilter("date", "date", `Date: ${start} – ${end}`);
    }

    // HIDE WHEN THERE ARE NO FILTERS
    container.hidden = filters.length === 0;

    filters.forEach((filter) => {
      const chip = document.createElement("button");

      chip.type = "button";
      chip.className =
        "btn btn-sm rounded-pill d-inline-flex align-items-center gap-2";
      chip.dataset.filterType = filter.type;
      chip.dataset.filterValue = filter.value;
      chip.setAttribute("aria-label", `Remove ${filter.label}`);

      const label = document.createElement("span");
      label.textContent = filter.label;

      const removeIcon = document.createElement("i");
      removeIcon.className = "fa-solid fa-xmark text-muted";

      chip.append(label, removeIcon);
      chipsContainer.appendChild(chip);
    });
  }

  function removeActiveFilter(type, value) {
    const $ = window.jQuery;

    switch (type) {
      case "manager":
        $(getElement("client-records-manager")).val("").trigger("change");
        break;

      case "clients":
        $(getElement("client-records-client")).val([]).trigger("change");
        break;

      case "tasks":
        $(getElement("client-records-task")).val([]).trigger("change");
        break;

      case "statuses":
        $(getElement("client-records-status-filter")).val([]).trigger("change");
        break;

      case "active":
        $(getElement("client-records-active-filter"))
          .prop("checked", false)
          .trigger("change");
        break;

      case "untracked":
        $(getElement("client-records-untracked-filter"))
          .prop("checked", false)
          .trigger("change");
        break;

      case "date":
        if (dateRangePicker) {
          dateRangePicker.clear();
          dateRangePicker.set("minDate", null);
        }
        break;
    }

    renderActiveFilters();
  }

  function handleClearActiveFilters() {
    const $ = window.jQuery;

    // Keep the currently selected manager.
    // Clear client selection.
    $(getElement("client-records-client")).val([]).trigger("change");

    // Clear project/task selection.
    $(getElement("client-records-task")).val([]).trigger("change");

    // Restore the initial payment status filter.
    $(getElement("client-records-status-filter"))
      .val(["UNTRACKED"])
      .trigger("change");

    // Clear client-list filters.
    $(getElement("client-records-active-filter"))
      .prop("checked", false)
      .trigger("change");

    $(getElement("client-records-untracked-filter"))
      .prop("checked", false)
      .trigger("change");

    // Clear date range.
    if (dateRangePicker) {
      dateRangePicker.clear();
      dateRangePicker.set("minDate", null);
    }

    renderActiveFilters();
  }

  function stageStatusChange(record, newStatus) {
    if (!record) {
      return false;
    }

    const key = getRecordKey(record);

    if (pendingCells.has(key)) {
      return false;
    }

    const normalizedStatus = String(newStatus || "")
      .trim()
      .toUpperCase();

    if (
      !STATUS_OPTIONS.includes(normalizedStatus) &&
      normalizedStatus !== "UNTRACKED"
    ) {
      return false;
    }

    const previousStatus =
      String(record.status || "")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "") || "UNTRACKED";

    // Selecting the original status cancels the staged change.
    if (normalizedStatus === previousStatus) {
      pendingStatusChanges.delete(key);
      return true;
    }

    const operation = {
      clientName: record.clientName || clientName,
      spreadsheetId: record.spreadsheetId || spreadsheetId,
      sheetId: record.sheetId || sheetId,

      rowIndex: record.rowIndex,
      statusColumnIndex: record.statusColumnIndex,
      cellA1: record.cellA1,

      originalStatus: record.originalStatus,

      expectedType: record.expectedType,
      expectedTask: record.expectedTask,
      expectedHours: record.expectedHours,
      expectedDate: record.expectedDate,

      newStatus: normalizedStatus,
    };

    pendingStatusChanges.set(key, operation);

    return true;
  }

  function handleStatusChange(event) {
    const select = event.target.closest(".client-records-status-select");

    if (!select) {
      return;
    }

    const key = select.dataset.statusRecord;
    const record = findRecord(key);

    if (!record) {
      AppUtils.showFeedback("Record not found. Reload the client records.", {
        target: "#client-records-feedback",
        type: "error",
      });
      return;
    }

    const newStatus = String(select.value || "")
      .trim()
      .toUpperCase();

    if (pendingCells.has(key)) {
      reloadTable(false);
      return;
    }

    const staged = stageStatusChange(record, newStatus);

    if (!staged) {
      const existing = pendingStatusChanges.get(key);

      select.value =
        existing?.newStatus ||
        String(record.status || "")
          .trim()
          .toUpperCase();

      refreshSelect2(select);
      return;
    }

    updateRecordsButton();
    updateBulkControls();
    syncStagedStatusUI();
  }

  function handleBulkStatusApply() {
    const statusSelect = getElement("client-records-bulk-status");

    const status = String(statusSelect?.value || "")
      .trim()
      .toUpperCase();

    if (!STATUS_OPTIONS.includes(status) && status !== "UNTRACKED") {
      return;
    }

    if (!selectedRecords.size) {
      AppUtils.showFeedback("Please select at least one record to update.", {
        target: "#client-records-feedback",
        type: "info",
      });
      return;
    }

    let updated = 0;
    let skipped = 0;

    selectedRecords.forEach((record, key) => {
      if (pendingCells.has(key)) {
        skipped++;
        return;
      }

      if (stageStatusChange(record, status)) {
        updated++;
      }
    });

    selectedRecords.clear();

    updateRecordsButton();
    syncStagedStatusUI();
    updateSelectionUI();

    $(statusSelect).val("").trigger("change");

    if (updated > 0) {
      AppUtils.showFeedback(
        `${updated} selected record(s) staged for ${
          status === "UNTRACKED" ? "Untracked" : status.toLowerCase()
        }. Review the changes before submitting.`,
        {
          target: "#client-records-feedback",
          type: skipped ? "warning" : "success",
          duration: 5000,
        },
      );
    } else if (skipped > 0) {
      AppUtils.showFeedback(
        `${skipped} queued or processing record(s) were skipped.`,
        {
          target: "#client-records-feedback",
          type: "info",
        },
      );
    } else {
      AppUtils.showFeedback(
        "The selected records already have the chosen status.",
        {
          target: "#client-records-feedback",
          type: "info",
        },
      );
    }
  }

  function handleRevertChanges() {
    const total = pendingStatusChanges.size;

    if (!total) {
      return;
    }

    // Remove all locally staged changes.
    pendingStatusChanges.clear();

    // Restore desktop and mobile dropdowns to their original statuses.
    syncStagedStatusUI();

    updateRecordsButton();
    updateBulkControls();

    AppUtils.showFeedback(
      `${total} staged status change(s) reverted. Original statuses restored.`,
      {
        target: "#client-records-feedback",
        type: "success",
        duration: 5000,
      },
    );
  }

  function syncStagedStatusUI() {
    if (!root) {
      return;
    }

    root.querySelectorAll(".client-records-status-select").forEach((select) => {
      const key = select.dataset.statusRecord;
      const record = findRecord(key);

      if (!record) {
        return;
      }

      const staged = pendingStatusChanges.get(key);

      select.value =
        staged?.newStatus ||
        String(record.status || "")
          .trim()
          .toUpperCase();

      refreshSelect2(select);
    });
  }

  function handleRequestState(state) {
    const selectedClientSet = new Set(clientNames);

    const activeRequests = (state?.queue || []).filter((request) => {
      if (
        request.type !== REQUEST_TYPE ||
        request.payload?.managerId !== managerId
      ) {
        return false;
      }

      // Legacy single-client requests.
      if (
        !Array.isArray(request.payload?.operations) ||
        !request.payload.operations.length
      ) {
        return selectedClientSet.has(String(request.payload?.clientName || ""));
      }

      return request.payload.operations.some((operation) => {
        const operationClientName = String(
          operation?.clientName || request.payload?.clientName || "",
        );

        return selectedClientSet.has(operationClientName);
      });
    });

    const activeKeys = new Set();

    activeRequests.forEach((request) => {
      (request.payload?.operations || []).forEach((operation) => {
        const operationClientName = String(
          operation?.clientName || request.payload?.clientName || "",
        );

        if (!selectedClientSet.has(operationClientName)) {
          return;
        }

        const key = [
          operation.spreadsheetId,
          operation.sheetId,
          operation.rowIndex,
          operation.statusColumnIndex,
        ].join(":");

        activeKeys.add(key);
      });
    });

    const hasChanged =
      activeKeys.size !== pendingCells.size ||
      [...activeKeys].some((key) => !pendingCells.has(key));

    if (!hasChanged) {
      return;
    }

    pendingCells = activeKeys;

    activeKeys.forEach((key) => {
      selectedRecords.delete(key);
    });

    if (tableApi) {
      tableApi.rows().invalidate("data").draw(false);
    }

    updateSelectionUI();
  }

  function handleStatusUpdated(event) {
    const detail = event.detail || {};

    if (detail.managerId !== managerId) {
      return;
    }

    const updatedClientNames = new Set(
      Array.isArray(detail.clientNames)
        ? detail.clientNames
        : detail.clientName
          ? [detail.clientName]
          : [],
    );

    // If the event does not identify a client, refresh the current manager view.
    if (
      updatedClientNames.size &&
      !clientNames.some((name) => updatedClientNames.has(name))
    ) {
      return;
    }

    tableRequestVersion++;

    clearRecordSelection();
    updateBulkControls();

    clearRecordCache();
    reloadTable(false);
  }

  function openStatusUpdateReviewModal() {
    const operations = getPendingStatusOperations();

    if (!operations.length) {
      updateRecordsButton();
      return;
    }

    const escape = (value) => escapeHtml(String(value ?? ""));

    const getStatusLabel = (value) => {
      const normalized = String(value || "")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "");

      const label = normalized || "UNTRACKED";

      return `
    <span class="badge ${
      label === "UNTRACKED" ? "bg-light text-muted" : "bg-light text-dark"
    }">
      ${escape(label.charAt(0) + label.slice(1).toLowerCase())}
    </span>
  `;
    };

    const renderReviewTable = (items) => {
      const rows = items
        .map((operation, index) => {
          return `
          <tr>
            <td class="text-muted">${index + 1}</td>
            <td>
              <div class="fw-semibold">
                ${escape(operation.expectedTask || "—")}
              </div>
              <small class="text-muted">
                ${escape(operation.expectedDate || "")}
              </small>
            </td>
            <td>
              ${getStatusLabel(operation.originalStatus)}
            </td>
            <td>
              ${getStatusLabel(operation.newStatus)}
            </td>
          </tr>
        `;
        })
        .join("");

      return `
      <div class="table-responsive text-start">
        <table class="table table-sm table-hover align-middle mb-0">
          <thead>
            <tr>
              <th>#</th>
              <th>Project / Task</th>
              <th>Current Status</th>
              <th>New Status</th>
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>
    `;
    };

    AppUtils.openModal("#app-modal", {
      size: "lg",
      placement: "center",
      scrollable: true,

      header: `
      <div>
        <h5 class="modal-title fw-bold mb-0">
          Review Record Updates
        </h5>
      </div>
    `,

      body: `
      <div id="main-modal-body">
        <div class="text-start">
          <p class="mb-2">
            Review the status changes before submitting them.
          </p>

          <div class="d-flex align-items-center justify-content-between
                      rounded bg-light p-3 mb-3">
            <span class="text-muted">Records to update</span>
            <strong>${operations.length}</strong>
          </div>

          <p class="text-muted small mb-0">
            No records will be updated until you confirm the submission.
          </p>
        </div>
      </div>

      <div id="review-modal-body" class="d-none">
        <div class="text-start">
          <p class="text-muted small mb-3">
            Confirm that each record has the correct new status.
          </p>

          <div id="client-records-review-table">
            ${renderReviewTable(operations)}
          </div>
        </div>
      </div>
    `,

      footer: `
      <div id="main-modal-footer"
           class="d-flex gap-2 justify-content-center">
        <button type="button" class="btn btn-light"
                data-bs-dismiss="modal">
          Cancel
        </button>

        <button type="button" class="btn btn-gc btn-review">
          Review Changes
        </button>
      </div>

      <div id="review-modal-footer"
           class="d-none d-flex gap-2 justify-content-center">
        <button type="button" class="btn btn-light btn-modal-back">
          Back
        </button>

        <button type="button" class="btn btn-gc btn-proceed">
          <i class="pe-7s-check me-1"></i>
          Submit Updates
        </button>
      </div>
    `,

      review: {
        enabled: true,

        getData: () => {
          // Read the latest staged changes when entering review.
          const latestOperations = getPendingStatusOperations();

          return latestOperations.length ? latestOperations : null;
        },

        onReview: ($modal, reviewedOperations) => {
          $modal
            .find("#client-records-review-table")
            .html(renderReviewTable(reviewedOperations));
        },

        onProceed: ($modal, reviewedOperations, $btn, { release }) => {
          try {
            // Prevent submission if the staged changes have been cleared.
            if (!reviewedOperations?.length) {
              release();
              return false;
            }

            RequestManager.enqueue(
              REQUEST_TYPE,
              {
                managerId,
                managerName,

                // Each operation contains its own clientName, spreadsheetId, and sheetId.
                clientNames: [
                  ...new Set(
                    reviewedOperations
                      .map((operation) => operation.clientName)
                      .filter(Boolean),
                  ),
                ],

                operations: reviewedOperations,
              },
              `Update ${managerName} — ${
                new Set(
                  reviewedOperations.map((operation) => operation.clientName),
                ).size
              } client(s)`,
            );

            // Clear staged changes only after the request was accepted.
            pendingStatusChanges.clear();

            updateRecordsButton();
            handleRequestState(RequestManager.getState());

            AppUtils.showDashboardToast(
              `${reviewedOperations.length} status update(s) added to Request Manager.`,
              "success",
            );

            AppUtils.closeModal("#app-modal");

            return true;
          } catch (error) {
            AppUtils.showError(error?.message || "Unable to queue the status updates.");

            release();
            return false;
          }
        },
      },
    });
  }

  function bindEvents() {
    $(getElement("client-records-manager"))
      .off(".clientRecords")
      .on("change.clientRecords", handleManagerChange);

    $(getElement("client-records-client"))
      .off(".clientRecords")
      .on("change.clientRecords", handleClientChange);

    $(getElement("client-records-status-filter"))
      .off(".clientRecords")
      .on("change.clientRecords", handleStatusFilterChange);

    $(getElement("client-records-task"))
      .off(".clientRecords")
      .on("change.clientRecords", handleTaskChange);

    $(getElement("client-records-update-button"))
      .off(".clientRecords")
      .on("click.clientRecords", openStatusUpdateReviewModal);

    $(getElement("client-records-active-filter"))
      .off(".clientRecords")
      .on("change.clientRecords", handleClientFilterChange);

    $(getElement("client-records-untracked-filter"))
      .off(".clientRecords")
      .on("change.clientRecords", handleClientFilterChange);

    $(getElement("client-records-bulk-apply"))
      .off(".clientRecords")
      .on("click.clientRecords", handleBulkStatusApply);

    $(getElement("client-records-bulk-status"))
      .off(".clientRecords")
      .on("change.clientRecords", updateBulkControls);

    $(getElement("client-records-revert-changes"))
      .off(".clientRecords")
      .on("click.clientRecords", handleRevertChanges);

    $(getElement("client-records-select-all"))
      .off(".clientRecords")
      .on("change.clientRecords", handleSelectAll);

    $(getElement("client-records-date-clear"))
      .off(".clientRecords")
      .on("click.clientRecords", handleDateRangeClear);

    $(root)
      .off("click.clientRecords", "[data-client-summary-view]")
      .on(
        "click.clientRecords",
        "[data-client-summary-view]",
        handleClientSummaryViewChange,
      );

    $(root)
      .off("change.clientRecords", ".client-records-row-select")
      .on(
        "change.clientRecords",
        ".client-records-row-select",
        handleRowSelection,
      );

    $(root)
      .off("change.clientRecords", ".client-records-status-select")
      .on(
        "change.clientRecords",
        ".client-records-status-select",
        handleStatusChange,
      );

    // REMOVE INDIVIDUAL FILTER
    $(root)
      .off(
        "click.clientRecords",
        "#client-records-active-filter-chips [data-filter-type]",
      )
      .on(
        "click.clientRecords",
        "#client-records-active-filter-chips [data-filter-type]",
        function () {
          removeActiveFilter(this.dataset.filterType, this.dataset.filterValue);
        },
      );

    // CLEAR ALL FILTERS
    $(root)
      .off("click.clientRecords", "#client-records-clear-filters")
      .on(
        "click.clientRecords",
        "#client-records-clear-filters",
        handleClearActiveFilters,
      );
  }

  function init() {
    root = document.getElementById(ROOT_ID);

    if (!root) {
      throw new Error(`#${ROOT_ID} was not found in the loaded page.`);
    }

    destroyed = false;

    resetSelect(
      getElement("client-records-client"),
      "Select manager first",
      true,
    );

    // Default to Untracked.
    const statusSelect = getElement("client-records-status-filter");

    if (statusSelect) {
      $(statusSelect).val(["UNTRACKED"]).trigger("change.select2");
    }

    updateBulkControls();
    
    initializeDateRangePicker();

    bindEvents();

    setClientSummaryView("combined");

    renderActiveFilters();

    setClientSummaryView("combined");

    unsubscribe = RequestManager.subscribe(handleRequestState);

    document.addEventListener(
      "gcb:admin-client-record-status-updated",
      handleStatusUpdated,
    );

    resetSummary();

    loadManagers();
  }

  function destroy() {
    destroyed = true;
    fetchVersion++;
    tableRequestVersion++;
    latestTableDraw = null;

    clearTimeout(searchTimer);
    searchTimer = null;

    unsubscribe?.();
    unsubscribe = null;

    pendingStatusChanges.clear();

    document.removeEventListener(
      "gcb:admin-client-record-status-updated",
      handleStatusUpdated,
    );

    $(getElement("client-records-manager")).off(".clientRecords");
    $(getElement("client-records-client")).off(".clientRecords");
    $(getElement("client-records-status-filter")).off(".clientRecords");
    $(getElement("client-records-task")).off(".clientRecords");
    $(getElement("client-records-update-button")).off(".clientRecords");

    $(getElement("client-records-active-filter")).off(".clientRecords");
    $(getElement("client-records-untracked-filter")).off(".clientRecords");

    $(root).off("change.clientRecords", ".client-records-status-select");
    $(root).off("click.clientRecords", "[data-client-summary-view]");

    $(getElement("client-records-bulk-apply")).off(".clientRecords");
    $(getElement("client-records-revert-changes")).off(".clientRecords");

    $(getElement("client-records-date-clear")).off(".clientRecords");

    destroyTable();

    [
      "client-records-manager",
      "client-records-client",
      "client-records-task",
      "client-records-status-filter",
      "client-records-bulk-status",
    ].forEach((id) => {
      const select = getElement(id);

      if (select && $(select).hasClass("select2-hidden-accessible")) {
        $(select).select2("destroy");
      }
    });

    dateRangePicker?.destroy();
    dateRangePicker = null;

    selectedRecords.clear();

    $(getElement("client-records-select-all")).off(".clientRecords");

    $(root).off("change.clientRecords", ".client-records-row-select");

    $(root).off(
      "click.clientRecords",
      "#client-records-active-filter-chips [data-filter-type]",
    );

    $(root).off("click.clientRecords", "#client-records-clear-filters");

    managers = [];
    clients = [];

    pendingCells.clear();
    visibleRecords.clear();

    managerId = "";
    managerName = "";
    clientName = "";
    clientNames = [];
    clientSummaryView = "combined";
    sheetUrl = "";
    spreadsheetId = "";
    sheetId = "";

    root = null;
  }

  return { init, destroy };
})();

export { ClientRecordsPage };

