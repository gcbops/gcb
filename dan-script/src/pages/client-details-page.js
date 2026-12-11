import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { ChartModule } from "../components/charts.js";
import { RouterModule } from "../routers.js";
import { DataTableModule } from "../components/data-table.js";
import { AppUtils } from "../utils/utils.js";
import { AuthorizationUIModule } from "../auth/authorization-ui.js";
import { TableModule } from "../tables/tables.js";
import { Select2Module } from "../components/select2.js";

const clientDetailsPage = (() => {
  let bound = false;
  let clientName = "";
  let managerId = "";
  let managerName = "";

  const isGitHubEmbedded = window.GCB_IS_GITHUB_EMBEDDED === true;

  const CACHE_KEY_PREFIX = "clientDetails_";

  let clientDetailsData = null;
  let selectedHoursYear = null;

  let activityInitialLoad = true;
  let activityRequestVersion = 0;

  let activityLatestDraw = -1;
  let activityLatestCacheIdentity = null;

  let forceActivityRefresh = false;

  const ACTIVITY_CACHE_PREFIX = "clientActivity_";
  const ACTIVITY_CACHE_EXPIRY = 5 * 60 * 1000;

  function init() {
    if (bound) {
      return;
    }

    bound = true;

    const urlClient = String(window.GCB_INITIAL_CLIENT || "").trim();

    if (isGitHubEmbedded && urlClient) {
      clientName = urlClient.replace(/_/g, " ");

      sessionStorage.setItem("clientDetailsName", clientName);
    } else {
      clientName = String(
        sessionStorage.getItem("clientDetailsName") || "",
      ).trim();
    }

    managerId = String(
      sessionStorage.getItem("clientDetailsManagerId") || "",
    ).trim();

    managerName = String(
      sessionStorage.getItem("clientDetailsManagerName") || "",
    ).trim();

    if (!clientName) {
      console.error("No client selected.");
      returnToWorkingPage();
      return;
    }

    $("#client-details-name").html(`
      <span>${AppUtils.escapeHtml(clientName)}</span>
      <span class="client-details-loading ms-2">
        <div class="bar-loader"> <span></span> <span></span> <span></span> </div>
        <span>Checking client details<span class="loading-dots"></span></span>
      </span>
    `);

    AppUtils.showScreenLoader({
      id: "mobile-stack",
      message: "Checking client...",
      vertical: "center",
      horizontal: "center",
      overlay: true,
      breakpoint: "mobile",
      offset: 20,
    });

    const pageToken = RouterModule.getPageToken();
    checkClientSheetExists(pageToken);
  }

  function getClientDetailsCacheKey() {
    const clientKey = encodeURIComponent(clientName);

    if (AuthorizationUIModule.canAccessRequirement({ role: "admin" })) {
      const managerKey = encodeURIComponent(managerId);

      return `${CACHE_KEY_PREFIX}${managerKey}_${clientKey}`;
    }

    return `${CACHE_KEY_PREFIX}${clientKey}`;
  }

  function destroy() {
    if (!bound) {
      return;
    }

    bound = false;

    ChartModule.destroyChart?.("client-hours-month");
    ChartModule.destroyChart?.("client-daily-hours");
    ChartModule.destroyChart?.("client-paid-owed");

    DataTableModule.destroy?.("#client-paid-owed-history");
    DataTableModule.destroy?.("#client-projects");
    DataTableModule.destroy?.("#client-activity");

    $(document).off(
      "change.clientDetails",
      "#client-hours-year",
      "[data-client-action]",
      ".edit-info",
    );

    $("#client-hours-year").off(".clientDetails");

    document.removeEventListener("click", handleClick);

    clientDetailsData = null;
    selectedHoursYear = null;
    clientName = "";
    managerId = "";
    managerName = "";

    activityRequestVersion++;

    TableModule.destroyMobileStackControls("#client-activity");
  }

  async function checkClientSheetExists(pageToken) {
    try {
      const [sessionId, signature] = await getAuthArgs();

      if (pageToken !== RouterModule.getPageToken()) {
        returnToWorkingPage();
        return;
      }

      const isAdmin = AuthorizationUIModule.canAccessRequirement({
        role: "admin",
      });

      if (isAdmin && !managerId) {
        AppUtils.showDashboardToast(
          "Manager information is missing. Please reopen Client Details from the admin client list.",
          "warning",
        );

        returnToWorkingPage();
        return;
      }

      AppUtils.gScriptRun({
        gscriptFunc: isAdmin ? "adminClientSheetExists" : "clientSheetExists",

        args: isAdmin
          ? [sessionId, signature, managerId, clientName]
          : [sessionId, signature, clientName],

        onSuccess: (exists) => {
          if (pageToken !== RouterModule.getPageToken()) {
            returnToWorkingPage();
            return;
          }

          if (!exists) {
            console.warn(
              `[Client Details] Client sheet not found: ${clientName}`,
            );

            sessionStorage.removeItem("clientDetailsName");

            AppUtils.showDashboardToast(
              `Client not found: ${clientName}`,
              "error",
            );

            returnToWorkingPage();
            return;
          }

          bindEvents();
          AppUtils.hideScreenLoader("mobile-stack");
          load();
        },

        onError: (error) => {
          console.error("[Client Details] Existence check failed:", error);
          returnToWorkingPage();
        },
      });
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Failed to verify client sheet.");
    }
  }

  async function load(reset = false) {
    const cacheKey = getClientDetailsCacheKey();

    try {
      const [sessionId, signature] = await getAuthArgs();

      const isAdmin = AuthorizationUIModule.canAccessRequirement({
        role: "admin",
      });

      if (isAdmin && !managerId) {
        AppUtils.showDashboardToast(
          "Manager information is missing. Please reopen Client Details from the admin client list.",
          "warning",
        );

        returnToWorkingPage();
        return;
      }

      AppUtils.cachedGScriptCall(
        cacheKey,
        isAdmin ? "getAdminClientDetails" : "getClientDetails",
        isAdmin
          ? [sessionId, signature, managerId, clientName]
          : [sessionId, signature, clientName],
        render,
        false,
        reset,
      );
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Failed to load client details");
    }
  }

  function render(data) {
    if (!data) {
      showError("No client data found.");
      return;
    }

    clientDetailsData = data;

    renderProfile(data.profile);
    renderSummary(data.summary);
    renderTasks(data.tasks);
    renderCurrentActivity(data.currentActivity);

    renderYearOptions(data.hoursByMonth);

    renderHoursByMonthChart();
    renderDailyHoursChart();
    renderPaidOwedChart();

    renderPaidOwedHistory(data.yearlyBilling);
    renderProjects(data.projects);
    initActivityTable();

    const managerElement = document.getElementById("client-details-manager");
    const managerNameElement = document.getElementById(
      "client-details-manager-name",
    );

    if (managerElement && managerNameElement) {
      const displayManagerName = String(
        data?.managerName || managerName || "",
      ).trim();

      managerNameElement.textContent = displayManagerName;
    }
  }

  function renderProfile(profile = {}) {
    setText("#client-details-name", profile.name);
    setText("#client-details-role", profile.role || "—");

    setText("#client-details-email .edit-info-value", profile.email || "—");
    setText(
      "#client-details-owner .edit-info-value",
      profile.accountOwner || "—",
    );
    setText(
      "#client-details-payment .edit-info-value",
      profile.paymentDetails || "—",
    );
  }

  function renderSummary(summary = {}) {
    setMetric("client-projects", summary.projects);
    setMetric("client-hours", summary.totalRenderedTime);

    setMetric("client-paid", summary.totalPaid);
    setMetric("client-owed", summary.totalOwed);

    setMetric("total-balance-owed", summary.totalBalanceOwed);
    setMetric("current-month-owed", summary.currentMonthBalanceOwed);

    setMetric("project-count", summary.projects);
  }

  function renderTasks(tasks = {}) {
    setMetric("dev-tasks", tasks.dev);
    setMetric("design-tasks", tasks.design);
    setMetric("seo-tasks", tasks.seo);
  }

  function renderCurrentActivity(activity = {}) {
    setMetric("current-week-hours", activity.week);
    setMetric("current-month-hours", activity.month);
    setMetric("current-year-hours", activity.year);
  }

  function renderYearOptions(data) {
    const select = document.getElementById("client-hours-year");

    if (!select) {
      return;
    }

    const years = [
      ...new Set((data || []).map((item) => Number(item.year)).filter(Boolean)),
    ].sort((a, b) => b - a);

    if (!years.length) {
      select.innerHTML = "";
      selectedHoursYear = null;
      return;
    }

    if (!selectedHoursYear || !years.includes(selectedHoursYear)) {
      selectedHoursYear = years[0];
    }

    select.innerHTML = years
      .map(
        (year) =>
          `<option value="${year}" ${
            year === selectedHoursYear ? "selected" : ""
          }>${year}</option>`,
      )
      .join("");

    // Select2Module.init("#client-hours-year");
  }

  function renderProjects(data) {
    const table = document.querySelector("#client-projects tbody");

    if (!table) {
      return;
    }

    table.innerHTML = (data || [])
      .map(
        (project) => `
        <tr>
          <td>${AppUtils.escapeHtml(project.name)}</td>
          <td>${formatHours(project.totalHours)}</td>
          <td>${AppUtils.escapeHtml(String(project.activeYear || ""))}</td>
          <td>${AppUtils.escapeHtml(String(project.activeMonth || ""))}</td>
          <td>${AppUtils.escapeHtml(String(project.startDate || ""))}</td>
        </tr>
      `,
      )
      .join("");

    DataTableModule.init({
      title: "Projects",
      tableId: "#client-projects",
      debug: false,
      options: {
        hideAllControls: true,
        scrollY: "450px",
        columnAlignments: {
          1: "center",
        },
      },
    });

    renderProjectsMobile(data);
  }

  function renderPaidOwedHistory(data) {
    const table = document.querySelector("#client-paid-owed-history tbody");

    if (!table) {
      return;
    }

    table.innerHTML = (data || [])
      .map(
        (item) => `
        <tr>
          <td>${item.year}</td>
          <td>${formatHours(item.hoursPaid)}</td>
          <td>${formatHours(item.hoursOwed)}</td>
          <td>${formatHours(item.netHours)}</td>
        </tr>
      `,
      )
      .join("");

    DataTableModule.init({
      title: "Billing History",
      tableId: "#client-paid-owed-history",
      debug: false,
      options: {
        hideAllControls: true,
        scrollY: "450px",
        columnAlignments: {
          0: "left",
        },
      },
    });

    renderPaidOwedHistoryMobile(data);
  }

  function initActivityTable() {
    const tableId = "#client-activity";
    const containerId = "#client-activity-mobile";

    activityInitialLoad = true;

    activityRequestVersion++;
    activityLatestDraw = -1;
    activityLatestCacheIdentity = null;

    TableModule.destroyMobileStackControls(tableId);
    DataTableModule.destroy(tableId);

    const isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    const serverFunction = isAdmin
      ? "getAdminClientActivityData"
      : "getClientActivityData";

    DataTableModule.init({
      title: "Activity",
      tableId,
      debug: false,
      options: {
        serverSide: true,
        processing: true,
        searching: true,
        searchDelay: 350,
        orderMulti: false,
        deferRender: true,
        scrollCollapse: true,

        order: [[3, "desc"]],

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info"],
          bottomEnd: ["search", "paging"],
        },

        columns: [
          {
            data: "type",
            render: (value, type) => {
              const text = String(value || "");

              return type === "display" ? AppUtils.escapeHtml(text) : text;
            },
          },
          {
            data: "project",
            render: (value, type) => {
              const text = String(value || "");

              return type === "display" ? AppUtils.escapeHtml(text) : text;
            },
          },
          {
            data: "hours",
            className: "text-center",
            render: (value, type) =>
              type === "display" ? formatHours(value) : value,
          },
          {
            data: "date",
            className: "text-center",
            render: (value, type) => {
              const text = String(value || "");

              return type === "display" ? AppUtils.escapeHtml(text) : text;
            },
          },
          {
            data: "paymentStatus",
            render: (data, type) => {
              if (type !== "display") {
                return normalizePaymentStatus(data);
              }

              return renderPaymentStatusBadge(data);
            },
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          const args = context.isAdmin
            ? [
                context.sessionId,
                context.signature,
                context.managerId,
                context.clientName,
                context.request,
              ]
            : [
                context.sessionId,
                context.signature,
                context.clientName,
                context.request,
              ];

          AppUtils.gScriptRun({
            gscriptFunc: serverFunction,
            args,
            staleCheck: true,
            onSuccess: done,
            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: ACTIVITY_CACHE_EXPIRY,
          backgroundRefresh: true,

          getKey: async (dtRequest) => {
            const requestVersion = activityRequestVersion;

            const [sessionId, signature] = await getAuthArgs();

            if (requestVersion !== activityRequestVersion) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            const cacheIdentity = DataTableModule.createCacheIdentity(
              ACTIVITY_CACHE_PREFIX,
              [sessionId, signature, isAdmin ? managerId : "", clientName],
              {
                start: request.start,
                length: request.length,
                search: request.search,
                orderColumn: request.orderColumn,
                orderDirection: request.orderDirection,
              },
            );

            if (request.draw >= activityLatestDraw) {
              activityLatestDraw = request.draw;
              activityLatestCacheIdentity = cacheIdentity;
            }

            return {
              key: cacheIdentity,
              context: {
                sessionId,
                signature,
                request,
                requestVersion,
                cacheIdentity,
                isAdmin,
                managerId,
                clientName,
              },
            };
          },

          isCurrent: (context) =>
            !!context &&
            context.requestVersion === activityRequestVersion &&
            context.request.draw === activityLatestDraw &&
            context.cacheIdentity === activityLatestCacheIdentity &&
            context.clientName === clientName &&
            context.managerId === managerId,

          shouldBypassCache: () => {
            const shouldBypass = forceActivityRefresh;
            forceActivityRefresh = false;

            return shouldBypass;
          },

          onCacheMiss: () => {
            const table = DataTableModule.getInstance(tableId);
            const hasExistingRows = table && table.rows().any();

            if (!hasExistingRows && activityInitialLoad) {
              TableModule.showRegularTableLoader(
                tableId,
                "Loading activity...",
              );

              AppUtils.showDataMobileLoader("Loading activity...", containerId);
            }
          },

          onCachedData: () => {
            TableModule.hideRegularTableLoader(tableId);
            AppUtils.hideDataMobileLoader(containerId);

            activityInitialLoad = false;
          },

          onFreshData: () => {
            TableModule.hideRegularTableLoader(tableId);
            AppUtils.hideDataMobileLoader(containerId);

            activityInitialLoad = false;
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            TableModule.hideRegularTableLoader(tableId);
            AppUtils.hideDataMobileLoader(containerId);

            activityInitialLoad = false;

            if (!handleInvalidSessionError(error)) {
              const message =
                error?.message || "Failed to load client activity.";

              console.error(message, error);

              TableModule.showRegularTableError(tableId, message);

              AppUtils.errorDataMobileLoader(message, containerId);
            }
          },

          errorResponse: (request) => ({
            draw: request.draw,
            recordsTotal: 0,
            recordsFiltered: 0,
            data: [],
          }),
        },
      },
    });

    TableModule.initMobileStackControls({
      tableId,
      containerId,

      searchable: false,
      sortable: true,
      pagination: true,

      pageSizes: [10, 20, 50],

      defaultSortColumn: 3,
      defaultSortDirection: "desc",

      sortColumns: [
        { label: "Type", column: 0 },
        { label: "Project", column: 1 },
        { label: "Hours", column: 2 },
        { label: "Date", column: 3 },
        { label: "Payment Status", column: 4 },
      ],

      onRender: (rows) => {
        renderActivityMobile(rows);
        Select2Module.init($(".mobile-stack-controls"));
      },
    });
  }

  function renderHoursByMonthChart() {
    if (!clientDetailsData?.hoursByMonth || !selectedHoursYear) {
      return;
    }

    const data = clientDetailsData.hoursByMonth
      .filter((item) => item.year === selectedHoursYear)
      .sort((a, b) => a.monthIndex - b.monthIndex)
      .map((item) => [item.monthIndex, item.hours]);

    ChartModule.drawChart(
      "client_hours_month",
      {
        [selectedHoursYear]: data,
      },
      false,
      false,
    );
  }

  function renderDailyHoursChart() {
    if (!clientDetailsData?.dailyHours) {
      return;
    }

    const data = clientDetailsData.dailyHours.map((item) => [
      item.day,
      item.hours,
    ]);

    ChartModule.drawChart("client_daily_hours", data, false, false);
  }

  function renderPaidOwedChart() {
    if (!clientDetailsData?.yearlyBilling) {
      return;
    }

    ChartModule.drawChart(
      "client_paid_owed",
      clientDetailsData.yearlyBilling,
      false,
      false,
    );
  }

  function bindEvents() {
    document.addEventListener("click", handleClick);

    const yearSelect = document.getElementById("client-hours-year");

    if (yearSelect) {
      $(yearSelect)
        .off("change.clientDetails")
        .on("change.clientDetails", function () {
          selectedHoursYear = Number($(this).val()) || null;
          renderHoursByMonthChart();
        });
    }
  }

  function handleClick(event) {
    const action = event.target.closest("[data-client-action], .edit-info");

    if (!action) {
      return;
    }

    const type = action.dataset.clientAction || action.id;

    switch (type) {
      case "open-sheet":
        event.preventDefault();

        openClientSheet();
        break;

      case "edit-email":
      case "edit-account-owner":
      case "edit-payment-details": {
        const field = getEditableField(type);

        if (!field || !clientName) {
          return;
        }

        openEditableInfo(action, clientName, field);
        break;
      }
    }
  }

  async function openClientSheet() {
    try {
      const [sessionId, signature] = await getAuthArgs();

      const isAdmin = AuthorizationUIModule.canAccessRequirement({
        role: "admin",
      });

      if (isAdmin && !managerId) {
        AppUtils.showDashboardToast(
          "Manager information is missing. Please reopen Client Details from the admin client list.",
          "warning",
        );

        returnToWorkingPage();
        return;
      }

      AppUtils.showDashboardToast(
        "Redirecting to client sheet.",
        "info",
      );

      AppUtils.gScriptRun({
        gscriptFunc: isAdmin ? "getAdminClientSheetUrl" : "getClientSheetUrl",

        args: isAdmin
          ? [sessionId, signature, managerId, clientName]
          : [sessionId, signature, clientName],

        onSuccess: (url) => {
          if (url) {
            window.open(url, "_blank");
          }
        },

        onError: (error) => {
          AppUtils.showError(error?.message || "Unable to open client sheet.");
        },
      });
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Unable to open client sheet");
    }
  }

  function getEditableField(buttonId) {
    const fields = {
      "edit-email": {
        key: "email",
        label: "Email",
      },

      "edit-account-owner": {
        key: "accountOwner",
        label: "Account Owner",
      },

      "edit-payment-details": {
        key: "paymentDetails",
        label: "Payment Details",
      },
    };

    return fields[buttonId] || null;
  }

  function openEditableInfo(button, clientName, field) {
    const container = button.closest(".text-dark");

    if (!container) {
      return;
    }

    const valueElement = container.querySelector(".edit-info-value");

    if (!valueElement) {
      return;
    }

    const currentValue = valueElement.textContent.trim();

    const input = document.createElement("input");

    input.type = "text";
    input.className = "form-control form-control-sm";
    input.value = currentValue === "—" ? "" : currentValue;

    const saveButton = document.createElement("button");

    saveButton.type = "button";
    saveButton.className = "btn btn-sm btn-gc ms-2";
    saveButton.innerHTML = '<i class="fa-solid fa-check"></i>';

    const cancelButton = document.createElement("button");

    cancelButton.type = "button";
    cancelButton.className = "btn btn-sm btn-light ms-1";
    cancelButton.innerHTML = '<i class="fa-solid fa-xmark"></i>';

    const editor = document.createElement("div");

    editor.className = "d-flex align-items-center w-100";
    editor.append(input, saveButton, cancelButton);

    container.replaceChildren(editor);

    input.focus();
    input.select();

    const cancel = () => {
      restoreEditButton(container.id, currentValue === "—" ? "" : currentValue);
    };

    cancelButton.addEventListener("click", cancel);

    saveButton.addEventListener("click", () => {
      saveEditableInfo(
        clientName,
        field,
        input.value.trim(),
        container.id,
        saveButton,
      );
    });

    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        saveButton.click();
      }

      if (event.key === "Escape") {
        cancel();
      }
    });
  }

  function restoreEditButton(containerId, value) {
    const config = {
      "client-details-email": {
        buttonId: "edit-email",
        title: "Edit email",
      },

      "client-details-owner": {
        buttonId: "edit-account-owner",
        title: "Edit account owner",
      },

      "client-details-payment": {
        buttonId: "edit-payment-details",
        title: "Edit payment details",
      },
    };

    const item = config[containerId];

    if (!item) {
      return;
    }

    const container = document.getElementById(containerId);

    if (!container) {
      return;
    }

    value = value || "—";

    container.innerHTML = `
      <span class="edit-info-value">
        ${AppUtils.escapeHtml(value)}
      </span>

      <button
        type="button"
        class="btn btn-sm btn-link edit-info text-secondary p-1 ms-1"
        id="${item.buttonId}"
        title="${item.title}"
        aria-label="${item.title}"
      >
        <i class="fa-solid fa-pencil"></i>
      </button>
    `;
  }

  function saveEditableInfo(clientName, field, value, containerId, saveButton) {
    if (saveButton.disabled) {
      return;
    }

    AppUtils.confirmAction(
      `updateClientInformation-${field.key}`,
      `Update ${field.label}?`,
      `This will update the client's ${field.label.toLowerCase()} to "${
        value || "blank"
      }". Proceed?`,
      () => {
        submitEditableInfo(
          clientName,
          field.key,
          value,
          containerId,
          saveButton,
        );
      },
    );
  }

  async function submitEditableInfo(
    clientName,
    field,
    value,
    containerId,
    saveButton,
  ) {
    if (saveButton.disabled) {
      return;
    }

    saveButton.disabled = true;
    saveButton.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';

    const input = saveButton.closest(".d-flex")?.querySelector("input");

    if (input) {
      input.disabled = true;
    }

    try {
      const [sessionId, signature] = await getAuthArgs();

      const isAdmin = AuthorizationUIModule.canAccessRequirement({
        role: "admin",
      });

      if (isAdmin && !managerId) {
        AppUtils.showDashboardToast(
          "Manager information is missing. Please reopen Client Details from the admin client list.",
          "warning",
        );

        returnToWorkingPage();
        return;
      }

      AppUtils.gScriptRun({
        gscriptFunc: isAdmin
          ? "updateAdminClientInformation"
          : "updateClientInformation",

        args: isAdmin
          ? [sessionId, signature, managerId, clientName, field, value]
          : [sessionId, signature, clientName, field, value],

        onSuccess: () => {
          restoreEditButton(containerId, value);

          AppUtils.showDashboardToast("Client information updated.", "success");
          const cacheKey = getClientDetailsCacheKey();

          AppUtils.cacheClear(cacheKey);
        },

        onError: (error) => {
          saveButton.disabled = false;

          if (input) {
            input.disabled = false;
          }

          saveButton.innerHTML = '<i class="fa-solid fa-check"></i>';

          AppUtils.showError(
            error?.message || "Unable to update client information.",
          );
        },
      });
    } catch (error) {
      saveButton.disabled = false;

      if (input) {
        input.disabled = false;
      }

      saveButton.innerHTML = '<i class="fa-solid fa-check"></i>';

      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(
        error?.message || "Unable to update client information.",
      );
    }
  }

  function setText(selector, value) {
    const element = document.querySelector(selector);

    if (element) {
      element.textContent = value ?? "—";
    }
  }

  function setMetric(name, value) {
    const element = document.querySelector(`[data-metric="${name}"]`);

    if (element) {
      element.textContent = formatNumber(value);
    }
  }

  function formatNumber(value) {
    const number = Number(value);

    if (!Number.isFinite(number)) {
      return "0.0";
    }

    return number.toLocaleString(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    });
  }

  function formatHours(value) {
    return Number(value || 0).toLocaleString(undefined, {
      maximumFractionDigits: 2,
    });
  }

  function showError(message) {
    AppUtils.showError(message);
  }

  function returnToWorkingPage() {
    const ns = "client-not-found";
    const title = "Client Not Found";
    const message =
      "The selected or requested client could not be found. It may have been deleted, renamed, or is no longer available. Would you like to return to the homepage or go back to the previous page?";

    AppUtils.openConfirmationModal({
      ns,
      title,
      message,

      showDefaultActions: false,

      showBackButton: false,
      showProceedButton: false,

      showCloseButton: false,

      customActions: [
        {
          label: "Back",
          icon: "",
          className: "btn-secondary",
          onClick: () => {
            AppUtils.closeModal("#app-modal");
            AppUtils.hideScreenLoader("mobile-stack");

            RouterModule.returnLastPage();
          },
        },
        {
          label: "Go to Clients Page",
          icon: "pe-7s-users",
          className: "btn-gc",
          onClick: () => {
            AppUtils.closeModal("#app-modal");
            AppUtils.hideScreenLoader("mobile-stack");

            RouterModule.go("clientDirectory");
          },
        },
      ],
    });
  }

  function renderPaidOwedHistoryMobile(data = []) {
    renderMobileStack(
      "#client-paid-owed-history-mobile",
      data,
      (item) => `
      <div class="table-details-mobile-stack-card">

        <div class="table-details-mobile-stack-heading">
          <div class="table-details-mobile-stack-identity">
            <strong>${AppUtils.escapeHtml(String(item.year ?? "—"))}</strong>
          </div>
        </div>

        <div class="table-details-mobile-stack-metrics">
          ${mobileCardField("Paid Hours", formatHours(item.hoursPaid))}
          ${mobileCardField("Owed Hours", formatHours(item.hoursOwed))}
          ${mobileCardField("Net Hours", formatHours(item.netHours))}
        </div>

      </div>
    `,
      "No billing history found.",
    );
  }

  function renderMobileStack(containerId, data, renderCard, emptyMessage) {
    const $container = $(containerId);

    if (!$container.length) {return;}

    if (!Array.isArray(data) || !data.length) {
      $container.html(`
      <div class="admin-client-empty">
        <i class="fa fa-folder-open"></i>
        <strong>${AppUtils.escapeHtml(emptyMessage || "No records found.")}</strong>
        <span>There are currently no records available.</span>
      </div>
    `);

      return;
    }

    $container.html(data.map(renderCard).join(""));
  }

  function mobileCardField(label, value) {
    return `
    <div>
      <span>${AppUtils.escapeHtml(label)}</span>
      <strong>${AppUtils.escapeHtml(String(value ?? "—"))}</strong>
    </div>
  `;
  }

  function renderProjectsMobile(data = []) {
    renderMobileStack(
      "#client-projects-mobile",
      data,
      (project) => `
      <div class="table-details-mobile-stack-card">

        <div class="table-details-mobile-stack-heading">
          <div class="table-details-mobile-stack-identity">
            <strong>${AppUtils.escapeHtml(String(project.name ?? "Unnamed Project"))}</strong>
          </div>
        </div>

        <div class="table-details-mobile-stack-metrics">
          ${mobileCardField("Total Hours", formatHours(project.totalHours))}
          ${mobileCardField("Active This Year", project.activeYear || "—")}
          ${mobileCardField("Active This Month", project.activeMonth || "—")}
          ${mobileCardField("Start Date", project.startDate || "—")}
        </div>

      </div>
    `,
      "No projects found.",
    );
  }

  function renderActivityMobile(data = []) {
    renderMobileStack(
      "#client-activity-mobile",
      data,
      (item) => `
      <div class="table-details-mobile-stack-card">

        <div class="table-details-mobile-stack-heading">
          <div class="table-details-mobile-stack-identity">
            <strong>
              ${AppUtils.escapeHtml(item.project || item.type || "Activity")}
            </strong>
          </div>
        </div>

        <div class="table-details-mobile-stack-metrics">
          ${mobileCardField("Type", item.type)}
          ${mobileCardField("Hours", formatHours(item.hours))}
          ${mobileCardField("Date", item.date)}
          <div>
            <span>Payment Status</span>
            ${renderPaymentStatusBadge(item.paymentStatus)}
          </div>
        </div>

      </div>
    `,
      "No activity records found.",
    );
  }

  function refreshClientActivity() {
    forceActivityRefresh = true;

    const table = DataTableModule.getInstance("#client-activity");

    if (table) {
      table.ajax.reload(null, false);
    }
  }

  function normalizePaymentStatus(status = "") {
    const value = String(status)
      .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F]/gu, "")
      .trim()
      .toUpperCase();

    const normalized = value.replace(/[^A-Z\s]/g, "").trim();

    const statusMap = {
      INVOICED: "INVOICED",
      PAID: "PAID",
      OUTSTANDING: "OUTSTANDING",
      DISPUTED: "DISPUTED",
      UNPAID: "UNPAID",
    };

    return statusMap[normalized] || normalized || "UNKNOWN";
  }

  function renderPaymentStatusBadge(status = "") {
    const normalized = normalizePaymentStatus(status);

    const badgeClasses = {
      PAID: "badge badge-success",
      INVOICED: "badge badge-primary",
      OUTSTANDING: "badge badge-warning",
      DISPUTED: "badge badge-danger",
      UNPAID: "badge badge-secondary",
    };

    const badgeClass = badgeClasses[normalized] || "badge badge-light";

    return `
    <span class="${badgeClass}">
      ${AppUtils.escapeHtml(normalized)}
    </span>
  `;
  }

  return {
    init,
    destroy,
    load,
    checkClientSheetExists,
    refreshClientActivity
  };
})();

export { clientDetailsPage };
