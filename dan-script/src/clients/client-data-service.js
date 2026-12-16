import { AppUtils } from "../utils/utils.js";
import { TableModule } from "../tables/tables";
import { DataTableModule } from "../components/data-table.js";
import { ChartModule } from "../components/charts.js";
import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { ActivityToday } from "../tables/activity-today.js";

const ClientDataService = (() => {
  const ACTIVE_CLIENTS_TABLE_ID = "#active-clients";
  const CLIENT_DATA_TABLE_ID = "#table";

  let paidOwedChartData = [];
  let paidOwedChartResizeBound = false;

  let paidOwedFilterHandler = null;

  const PAID_OWED_CACHE_PREFIX = "paidOwedClientsTable";
  const PAID_OWED_CACHE_EXPIRY = 5 * 60 * 1000;

  const paidOwedRequestVersion = 0;
  let forcePaidOwedRefresh = false;
  let paidOwedLatestCacheIdentity = null;
  let paidOwedTableInitialLoad = true;

  const ADMIN_PAID_OWED_CACHE_PREFIX = "adminPaidOwedClientsTable";
  const ADMIN_PAID_OWED_CACHE_EXPIRY = 5 * 60 * 1000;

  const HOMEPAGE_INSIGHTS_CACHE_EXPIRY = 5 * 60 * 1000;

  const adminPaidOwedRequestVersion = 0;
  let adminPaidOwedLatestCacheIdentity = null;
  let forceAdminPaidOwedRefresh = false;
  let adminPaidOwedTableInitialLoad = true;
  let adminPaidOwedChartData = [];
  let paidOwedTableInitializing = false;

  async function renderClientDataByStatus(
    sourceSheet,
    title,
    category,
    debug = false,
  ) {
    const log = (...args) => debug && console.log(...args);
    const cacheKey = getCacheKey(category);

    log("[renderClientDataByStatus] start", {
      sourceSheet,
      title,
      category,
      cacheKey,
    });

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        cacheKey,
        "getClientDataByStatus",
        [sessionId, signature, category, sourceSheet],
        (data) => {
          handleClientDataResponse(data, title, log);
        },
        debug,
      );
    } catch (error) {
      DataTableModule.clearLoaderDelay(
        CLIENT_DATA_TABLE_ID,
        "#activity-today-mobile",
      );

      if (handleInvalidSessionError(error)) {
        return;
      }

      const message = error?.message || "Failed to load client data.";
      
      TableModule.showRegularTableError(CLIENT_DATA_TABLE_ID, message);
      AppUtils.errorDataMobileLoader(message, "#activity-today-mobile");

      AppUtils.showError(message);
    }
  }

  function handleClientDataResponse(data, title, log) {
    log("[renderClientDataByStatus] callback data:", data);

    if (!Array.isArray(data)) {
      DataTableModule.clearLoaderDelay(
        CLIENT_DATA_TABLE_ID,
        "#activity-today-mobile",
      );

      DataTableModule.showError(CLIENT_DATA_TABLE_ID);

      AppUtils.errorDataMobileLoader(
        "Invalid client data.",
        "#activity-today-mobile",
      );

      AppUtils.showError("Invalid client data.");
      return;
    }

    if (!data.length) {
      DataTableModule.clearLoaderDelay(
        CLIENT_DATA_TABLE_ID,
        "#activity-today-mobile",
      );
      
      DataTableModule.showEmpty(CLIENT_DATA_TABLE_ID);

      AppUtils.emptyDataMobileLoader(
        "No activities found.",
        "#activity-today-mobile",
      );

      ActivityToday.startRefresh("#table");
      return;
    }

    ActivityToday.renderClientData(data, title);

    DataTableModule.clearLoaderDelay(
      CLIENT_DATA_TABLE_ID,
      "#activity-today-mobile",
    );
  }

  function getCacheKey(category) {
    return `cache_${category.replace(/\s+/g, "")}`;
  }
  
  async function renderActivePaidOwedClients(
    debug = false,
    reset = false,
    callback,
  ) {
    const log = (...args) =>
      debug && console.log("[renderActivePaidOwedClients]", ...args);

    const tableId = ACTIVE_CLIENTS_TABLE_ID;

    TableModule.showRegularTableLoader(tableId, "Loading active clients...");

    AppUtils.showDataMobileLoader(
      "Loading active clients...",
      "#active-clients-mobile",
    );

    try {
      const [sessionId, signature] = await getAuthArgs();

      if (reset) {
        forcePaidOwedRefresh = true;
      }

      const table = DataTableModule.getInstance(tableId);

      const isInitialized = table && $.fn.DataTable.isDataTable($(tableId)[0]);

      if (isInitialized) {
        log("Refreshing existing DataTable", { reset });

        table.ajax.reload(() => {
          log("DataTable refresh complete");
          callback?.();
        }, false);

        return;
      }

      // Prevent multiple initializations while the first one is pending.
      if (paidOwedTableInitializing) {
        log("Initialization already in progress");
        return;
      }

      paidOwedTableInitializing = true;
      paidOwedTableInitialLoad = true;

      log("Initializing DataTable");

      initPaidOwedDataTable(sessionId, signature, debug, () => {
        paidOwedTableInitializing = false;
        callback?.();
      });
    } catch (error) {
      paidOwedTableInitializing = false;

      TableModule.hideRegularTableLoader(tableId);
      AppUtils.hideDataMobileLoader("#active-clients-mobile");

      if (handleInvalidSessionError(error)) {return;}

      const message = error?.message || "Failed to load active clients.";

      console.error("[ActiveClients] Loading failed:", error);

      TableModule.showRegularTableError(tableId, message);
      AppUtils.errorDataMobileLoader(message, "#active-clients-mobile");
    }
  }

  function initPaidOwedDataTable(sessionId, signature, debug = false, callback) {
    const tableId = ACTIVE_CLIENTS_TABLE_ID;

    const table = DataTableModule.init({
      title: "Active Clients",
      tableId,
      debug,
      options: {
        processing: true,
        serverSide: false,
        searching: true,
        scrollY: "620px",
        order: [[1, "asc"]],

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info"],
          bottomEnd: ["search", "paging"],
        },

        /*
         * Fetch the complete dataset from Apps Script.
         * DataTableModule's batch cache wraps this function.
         */
        ajax: (_request, done, _settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: "getActiveClientsPaidOwed",
            args: [context.sessionId, context.signature],
            staleCheck: true,

            onSuccess: (data) => {
              if (!Array.isArray(data)) {
                fail(new Error("Invalid active clients response."));
                return;
              }

              const rows = data.map((row, index) => ({
                ...row,
                _paidOwedChartIndex: index,
              }));

              done({
                recordsTotal: rows.length,
                recordsFiltered: rows.length,
                data: rows,
              });
            },

            onError: (error) => {
              console.error("[ActiveClients] AJAX failed:", error);
              fail(error);
            },
          });
        },

        columns: [
          {
            data: null,
            className: "text-center align-middle",
            orderable: false,
            searchable: false,
            render: (_data, type, _row, meta) => {
              if (type !== "display") {
                return "";
              }

              const pageStart = Number(meta.settings?._iDisplayStart) || 0;

              return Number(meta.row) + pageStart + 1;
            },
          },
          {
            data: "client",
            className: "align-middle",
            render: (value, type) => {
              if (type !== "display") {
                return value || "";
              }

              const safeName = AppUtils.escapeHtml(String(value || "").trim());

              return `
                <span
                  class="client-action-name"
                  role="button"
                  tabindex="0"
                  data-client-details
                  data-client-name="${safeName}"
                >
                  ${safeName}
                </span>
              `;
            },
          },
          {
            data: "paidOwedHistory",
            className: "align-middle datatable--chart-cell",
            orderable: false,
            searchable: false,
            render: (_data, type, row) => {
              if (type !== "display") {
                return "";
              }

              return `
                <div class="datatable--row-chart">
                  <canvas
                    id="clientHoursChart-desktop-${row._paidOwedChartIndex}"
                    data-chart-index="${row._paidOwedChartIndex}"
                  ></canvas>
                </div>
              `;
            },
          },
          {
            data: "totalOwed",
            className: "text-center align-middle",
            render: (value, type) =>
              type === "display" ? formatAmount(value) : Number(value) || 0,
          },
          {
            data: "currentMonthOwed",
            className: "text-center align-middle",
            render: (value, type) =>
              type === "display" ? formatAmount(value) : Number(value) || 0,
          },
          {
            data: "totalPaid",
            className: "text-center align-middle",
            render: (value, type) =>
              type === "display" ? formatAmount(value) : Number(value) || 0,
          },
          {
            data: "today",
            className: "text-center align-middle",
            render: (value, type) => {
              const isIdle =
                String(value || "")
                  .trim()
                  .toLowerCase() === "idle";

              if (type !== "display") {
                return isIdle ? "Idle" : "Online";
              }

              return isIdle
                ? '<span class="badge bg-danger">Idle</span>'
                : '<span class="badge bg-success">Online</span>';
            },
          },
        ],

        batchCache: {
          enabled: true,
          expiry: PAID_OWED_CACHE_EXPIRY,
          backgroundRefresh: true,

          getKey: () => {
            const cacheIdentity = DataTableModule.createCacheIdentity(
              PAID_OWED_CACHE_PREFIX,
              [sessionId, signature],
              {},
            );

            paidOwedLatestCacheIdentity = cacheIdentity;

            return {
              key: cacheIdentity,
              context: {
                sessionId,
                signature,
                requestVersion: paidOwedRequestVersion,
                cacheIdentity,
              },
            };
          },

          isCurrent: (context) =>
            !!context &&
            context.requestVersion === paidOwedRequestVersion &&
            context.cacheIdentity === paidOwedLatestCacheIdentity,

          shouldBypassCache: () => {
            if (!forcePaidOwedRefresh) {
              return false;
            }

            forcePaidOwedRefresh = false;
            return true;
          },

          onCacheMiss: () => {
            if (!paidOwedTableInitialLoad) {
              return;
            }

            TableModule.showRegularTableLoader(
              tableId,
              "Loading active clients...",
            );

            AppUtils.showDataMobileLoader(
              "Loading active clients...",
              "#active-clients-mobile",
            );
          },

          onCachedData: (response) => {
            handlePaidOwedData(response.data, false);
          },

          onFreshData: (response) => {
            handlePaidOwedData(response.data, true);
          },

          onError: (error, _context, _request, isBackground) => {
            if (isBackground) {
              return;
            }

            TableModule.hideRegularTableLoader(tableId);
            AppUtils.hideDataMobileLoader("#active-clients-mobile");

            if (!handleInvalidSessionError(error)) {
              const message =
                error?.message || "Failed to load active clients.";

              console.error(message, error);
              TableModule.showRegularTableError(tableId, message);
              AppUtils.errorDataMobileLoader(message, "#active-clients-mobile");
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
          icon: "pe-7s-users",
          title: "No active clients found",
          message: "There are no active clients to display.",
        },

        initialState: {
          icon: "pe-7s-users",
          title: "Active clients",
          message:
            "Your active client records will appear here once available.",
        },
      },

      // DataTableModule calls this through initComplete.
      callback,
    });

    if (!table) {
      paidOwedTableInitializing = false;

      TableModule.hideRegularTableLoader(tableId);
      AppUtils.hideDataMobileLoader("#active-clients-mobile");

      return;
    }

    /*
    * Keep the shared DataTableModule drawCallback intact.
    * Only attach our page-specific chart rendering.
    */
    table.off("draw.dt.paidOwed");

    table.on("draw.dt.paidOwed", () => {
      requestAnimationFrame(drawVisiblePaidOwedCharts);
    });

    requestAnimationFrame(drawVisiblePaidOwedCharts);
  }

  function handlePaidOwedData(data, isFresh = false) {
    if (!Array.isArray(data)) {
      const message = "Invalid active clients response.";

      TableModule.hideRegularTableLoader(ACTIVE_CLIENTS_TABLE_ID);
      AppUtils.hideDataMobileLoader("#active-clients-mobile");

      TableModule.showRegularTableError(ACTIVE_CLIENTS_TABLE_ID, message);

      AppUtils.errorDataMobileLoader(message, "#active-clients-mobile");

      return;
    }

    paidOwedChartData = data.map((row, index) => ({
      ...row,
      _paidOwedChartIndex: index,
    }));

    renderPaidOwedMobileCards(paidOwedChartData);

    TableModule.hideRegularTableLoader(ACTIVE_CLIENTS_TABLE_ID);
    AppUtils.hideDataMobileLoader("#active-clients-mobile");

    paidOwedTableInitialLoad = false;

    bindPaidOwedChartResize();

    initPaidOwedCategoryFilter();

    requestAnimationFrame(drawVisiblePaidOwedCharts);
  }

  function renderPaidOwedMobileCards(data) {
    const container = document.getElementById("active-clients-mobile");

    if (!container) {return;}

    destroyPaidOwedCharts();

    container.innerHTML = "";

    if (!data.length) {
      container.innerHTML = `
      <div class="text-muted text-center py-4">
        No active clients found.
      </div>
    `;

      return;
    }

    const fragment = document.createDocumentFragment();

    data.forEach((row, index) => {
      fragment.appendChild(createPaidOwedMobileCard(row, index, false));
    });

    container.appendChild(fragment);
  }

  async function renderActiveClients(debug = false, reset = false) {
    const log = (...args) => debug && console.log(...args);

    const cacheKey = "paidOwedClients";

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        cacheKey,
        "getActiveClientsPaidOwed",
        [sessionId, signature],
        (data) => {
          log("[renderActiveClients] callback:", data);

          if (!Array.isArray(data)) {
            AppUtils.showError("⚠️ Invalid active client data.");
            return;
          }

          renderActiveClientList(data);
        },
        debug,
        reset,
      );
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Failed to load active clients data.");
    }
  }

  function renderActiveClientList(data) {
    const container = document.getElementById("active-clients-list");

    if (!container) {
      return;
    }

    const parent = container.parentElement;

    if (!parent) {
      return;
    }

    container.innerHTML = "";
    container.classList.remove("scrollable");

    parent.querySelector("#active-clients-count")?.remove();

    const summary = document.getElementById("today-hours-summary");

    if (summary) {
      summary.hidden = false;
      summary.classList.remove("is-collapsing");
    }

    if (!Array.isArray(data) || !data.length) {
      container.innerHTML = `
      <div class="text-muted text-center py-3">
        No active clients found.
      </div>
    `;

      return;
    }

    data.forEach((client) => {
      container.appendChild(createActiveClientItem(client));
    });

    const remaining = Math.max(data.length - 4, 0);

    if (remaining > 0) {
      const more = document.createElement("div");

      more.id = "active-clients-count";
      more.className = "active-clients-count text-center text-muted fs-7 mt-3";
      more.setAttribute("role", "button");
      more.setAttribute("tabindex", "0");
      more.setAttribute("aria-controls", "today-hours-summary");
      more.setAttribute("aria-expanded", "false");
      more.textContent = `+${remaining} more active clients`;

      parent.appendChild(more);

      setupActiveClientsToggle(container, more, remaining);
    }
  }

  function setupActiveClientsToggle(container, more, remaining) {
    const summary = document.getElementById("today-hours-summary");

    if (!summary) {
      return;
    }

    const toggleSummary = () => {
      const isHidden = summary.classList.contains("is-collapsing");

      if (isHidden) {
        showTodaySummary(summary, more, remaining, container);
      } else {
        hideTodaySummary(summary, more, container);
      }
    };

    more.addEventListener("click", toggleSummary);

    more.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggleSummary();
      }
    });
  }

  function hideTodaySummary(summary, more, container) {
    summary.classList.add("is-collapsing");

    more.setAttribute("aria-expanded", "true");
    
    const screen = AppUtils.checkScreen();

    if (!screen.isMobile) {
      more.textContent = "Show today summary";
      summary.addEventListener(
        "transitionend",
        (e) => {
          if (e.propertyName !== "max-height") {
            container.classList.add("scrollable", "scrollbar-hover");
            return;
          }
  
          summary.hidden = true;
        },
        { once: true },
      );
    }

    more.textContent = "Show less";
    container.classList.add("scrollable", "scrollbar-hover");
  }

  function showTodaySummary(summary, more, remaining, container) {
    container.classList.remove("scrollable", "scrollbar-hover");

    summary.hidden = false;

    summary.offsetHeight;

    summary.classList.remove("is-collapsing");

    more.setAttribute("aria-expanded", "false");
    more.textContent = `+${remaining} more active clients`;
  }

  function createActiveClientItem(client) {
    const item = document.createElement("div");

    item.className =
      "client-activity-active-client d-flex align-items-center";

    const status = String(client?.today || "").trim();

    const isIdle = status.toLowerCase() === "idle";

    const statusClass = isIdle ? "bg-danger" : "bg-success";

    const name = AppUtils.escapeHtml(String(client?.client || "").trim());

    const initials = AppUtils.escapeHtml(
      AppUtils.getInitials(client?.client || ""),
    );

    item.innerHTML = `
    <div class="avatar-circle bg-light text-info rounded-circle
                d-flex align-items-center justify-content-center me-2">
      ${initials}
    </div>

    <div class="flex-grow-1 text-truncate">
      <div class="fw-normal text-truncate">
        ${name}
      </div>

      <div class="text-muted fs-8">
        ${formatAmount(client?.totalPaid)} paid
      </div>
    </div>

    <span
      class="rounded-circle ${statusClass} me-0 me-lg-2"
      style="width:8px;height:8px;"
      title="${isIdle ? "Idle" : "Online"}"
    ></span>
  `;

    return item;
  }

  function createPaidOwedDesktopRow(row, index, showManager = false) {
    const tr = document.createElement("tr");

    const status = String(row?.today || "").trim();
    const isIdle = status.toLowerCase() === "idle";

    const statusValue = isIdle ? "Idle" : "Online";

    const safeName = AppUtils.escapeHtml(String(row?.client || "").trim());

    const managerId = showManager
      ? AppUtils.escapeHtml(String(row?.managerId || "").trim())
      : "";

    const managerName = showManager
      ? AppUtils.escapeHtml(String(row?.managerName || "").trim())
      : "";

    const statusHtml = isIdle
      ? `<span class="badge bg-danger">Idle</span>`
      : `<span class="badge bg-success">Online</span>`;

    tr.dataset.clientStatus = statusValue.toLowerCase();

    tr.innerHTML = `
        <td class="text-center align-middle">
            ${index + 1}
        </td>

        <td
            class="align-middle client-action-name"
            role="button"
            tabindex="0"
            data-client-details
            data-client-name="${safeName}"
            data-manager-id="${managerId}"
            data-manager-name="${managerName}"
        >
            <span>${safeName}</span>
        </td>

        <td class="align-middle datatable--chart-cell">
            <div class="datatable--row-chart">
                <canvas id="clientHoursChart-desktop-${index}"></canvas>
            </div>
        </td>

        <td class="text-center align-middle">
            ${formatAmount(row?.totalOwed)}
        </td>

        <td class="text-center align-middle">
            ${formatAmount(row?.currentMonthOwed)}
        </td>

        <td class="text-center align-middle">
            ${formatAmount(row?.totalPaid)}
        </td>

        <td class="text-center align-middle">
            ${statusHtml}
        </td>
    `;

    return tr;
  }

  function createPaidOwedMobileCard(row, index, showManager = false) {
    const card = document.createElement("div");

    const status = String(row?.today || "").trim();
    const isIdle = status.toLowerCase() === "idle";

    const statusValue = isIdle ? "idle" : "online";

    const safeName = AppUtils.escapeHtml(String(row?.client || "").trim());

    const managerId = showManager
      ? AppUtils.escapeHtml(String(row?.managerId || "").trim())
      : "";

    const managerName = showManager
      ? AppUtils.escapeHtml(String(row?.managerName || "").trim())
      : "";

    const managerBadge = managerName
      ? `
            <span class="badge bg-light text-muted border fw-normal">
                ${managerName}
            </span>
        `
      : "";

    const statusBadge = isIdle
      ? `<span class="badge bg-danger">Idle</span>`
      : `<span class="badge bg-success">Online</span>`;

    card.className = "table-details-mobile-stack-card";
    card.dataset.clientStatus = statusValue;

    card.innerHTML = `
        <div class="d-flex align-items-start justify-content-between gap-2 mb-3">

            <div class="min-w-0">

                <div
                    class="widget-heading client-action-name text-truncate"
                    role="button"
                    tabindex="0"
                    data-client-details
                    data-client-name="${safeName}"
                    data-manager-id="${managerId}"
                    data-manager-name="${managerName}"
                >
                    ${safeName}
                </div>

                ${
                  managerBadge
                    ? `
                    <div class="mt-1">
                        ${managerBadge}
                    </div>
                `
                    : ""
                }

            </div>

            ${statusBadge}

        </div>

        <div class="mb-3">
            <div class="text-muted fs-8 mb-2">
                Paid & Owed History
            </div>

            <div class="datatable--row-chart">
                <canvas id="clientHoursChart-mobile-${index}"></canvas>
            </div>
        </div>

        <div class="table-details-mobile-stack-metrics">

            <div>
                <div class="text-muted fs-8">Total Owed</div>
                <div class="fw-bold">
                    ${formatAmount(row?.totalOwed)}
                </div>
            </div>

            <div>
                <div class="text-muted fs-8">Current Month Owed</div>
                <div class="fw-bold">
                    ${formatAmount(row?.currentMonthOwed)}
                </div>
            </div>

            <div>
                <div class="text-muted fs-8">Total Paid</div>
                <div class="fw-bold">
                    ${formatAmount(row?.totalPaid)}
                </div>
            </div>

            <div>
                <div class="text-muted fs-8">Today</div>
                <div class="fw-bold">
                    ${statusValue === "idle" ? "Idle" : "Online"}
                </div>
            </div>

        </div>
    `;

    return card;
  }

  function destroyPaidOwedCharts() {
    document
      .querySelectorAll("#active-clients canvas, #active-clients-mobile canvas")
      .forEach((canvas) => {
        const chart = Chart.getChart(canvas);

        if (chart) {
          chart.destroy();
        }
      });
  }

  function drawVisiblePaidOwedCharts() {
    if (!paidOwedChartData.length) {
      return;
    }

    const isDesktop = window.matchMedia("(min-width: 992px)").matches;
    const layout = isDesktop ? "desktop" : "mobile";

    paidOwedChartData.forEach((row, index) => {
      const canvas = document.getElementById(
        `clientHoursChart-${layout}-${index}`,
      );

      if (!canvas || !canvas.getClientRects().length) {return;}

      if (!canvas) {
        return;
      }

      const existing = Chart.getChart(canvas);

      if (existing) {
        existing.destroy();
      }

      const ctx = canvas.getContext("2d");

      if (!ctx) {
        return;
      }

      ChartModule.drawClientPaidOwedHistoryChart(
        ctx,
        `client_paid_owed_history_${layout}_${index}`,
        row?.paidOwedHistory || [],
        false,
        {
          showLabel: false,
          showTooltip: true,
          showLegend: false,
          showXAxis: false,
          showYAxis: true,
          showGrid: false,
        },
      );
    });
  }

  function buildAdminPaidOwedDetailsTable(manager) {
    const table = document.createElement("table");

    table.className = "table table-hovered w-100 mb-0 gc-table";

    table.innerHTML = `
    <thead>
      <tr>
        <th class="text-center">#</th>
        <th>Client</th>
        <th class="text-center">History</th>
        <th class="text-center">Total Owed</th>
        <th class="text-center">Current Month Owed</th>
        <th class="text-center">Total Paid</th>
        <th class="text-center">Today</th>
      </tr>
    </thead>
    <tbody></tbody>
  `;

    const tbody = table.querySelector("tbody");

    (manager.clients || []).forEach((client) => {
      const index = client._adminChartIndex;

      tbody.appendChild(
        createPaidOwedDesktopRow(
          {
            ...client,
            managerName: manager.managerName,
          },
          index,
          true,
        ),
      );
    });

    return table;
  }

  function bindPaidOwedChartResize() {
    if (paidOwedChartResizeBound) {return;}

    paidOwedChartResizeBound = true;

    let resizeFrame = null;

    window.addEventListener("resize", () => {
      if (!paidOwedChartData.length) {return;}

      if (resizeFrame) {
        cancelAnimationFrame(resizeFrame);
      }

      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = null;

        drawVisiblePaidOwedCharts();
      });
    });
  }

  function initPaidOwedCategoryFilter() {
    const dropdownId = "categoryDtFilter";
    const dataAttribute = "client-status";

    const desktopDropdown = document.getElementById(dropdownId);

    const items = Array.from(
      document.querySelectorAll(`.dropdown-item[data-${dataAttribute}]`),
    );

    if (!items.length) {
      return;
    }

    if (paidOwedFilterHandler) {
      document.removeEventListener("click", paidOwedFilterHandler);
      paidOwedFilterHandler = null;
    }

    const setSelected = (value) => {
      const selectedValue = String(value || "all").toLowerCase();

      // Update desktop dropdown label.
      const toggleBtn = desktopDropdown?.querySelector(
        '[data-bs-toggle="dropdown"] > span',
      );

      if (toggleBtn) {
        const selectedItem = items.find(
          (item) =>
            String(item.dataset.clientStatus || "").toLowerCase() ===
            selectedValue,
        );

        toggleBtn.textContent = selectedItem?.textContent.trim() || "Show All";
      }

      // Synchronize selected state across desktop and mobile dropdowns.
      items.forEach((item) => {
        const itemValue = String(item.dataset.clientStatus || "").toLowerCase();

        const isSelected = itemValue === selectedValue;

        item.classList.toggle("disabled", isSelected);

        if (isSelected) {
          item.setAttribute("aria-disabled", "true");
        } else {
          item.removeAttribute("aria-disabled");
        }
      });

      applyPaidOwedCategoryFilter(selectedValue);
    };

    paidOwedFilterHandler = (event) => {
      const target = event.target;

      if (!(target instanceof Element)) {
        return;
      }

      const item = target.closest(`.dropdown-item[data-${dataAttribute}]`);

      if (!item || !items.includes(item)) {
        return;
      }

      if (
        item.classList.contains("disabled") ||
        item.getAttribute("aria-disabled") === "true"
      ) {
        return;
      }

      // Capture the selected value before closing the dropdown.
      const selectedValue = item.dataset.clientStatus || "all";

      // Remove focus before Bootstrap hides the menu.
      item.blur();

      setSelected(selectedValue);

      // Close only the dropdown that was actually clicked.
      const dropdownMenu = item.closest(".dropdown-menu");
      const dropdown = dropdownMenu?.closest(".dropdown");

      const button = dropdown?.querySelector('[data-bs-toggle="dropdown"]');

      if (button && dropdownMenu?.classList.contains("show")) {
        button.click();
      }
    };

    document.addEventListener("click", paidOwedFilterHandler);

    setSelected("all");
  }

  function applyPaidOwedCategoryFilter(value = "all") {
    const selected = String(value || "all").toLowerCase();

    // Filter desktop DataTable using the Today column.
    const table = DataTableModule.getInstance(ACTIVE_CLIENTS_TABLE_ID);

    if (table) {
      const search =
        selected === "all" ? "" : selected === "idle" ? "^Idle$" : "^Online$";

      table.column(6).search(search, true, false).draw();
    }

    // Filter mobile cards independently.
    document
      .querySelectorAll("#active-clients-mobile [data-client-status]")
      .forEach((card) => {
        const status = String(card.dataset.clientStatus || "").toLowerCase();

        card.hidden = selected !== "all" && status !== selected;
      });
  }

  function formatAmount(value) {
    return (Number(value) || 0).toLocaleString("en-PH", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  async function loadHomepageClientInsights(isAdmin = false, reset = false) {
    try {
      const [sessionId, signature] = await getAuthArgs();

      const cacheKey = isAdmin
        ? "adminHomepageClientInsights"
        : "homepageClientInsights";

      const functionName = isAdmin
        ? "getAdminHomepageClientInsights"
        : "getHomepageClientInsights";

      AppUtils.cachedGScriptCall(
        cacheKey,
        functionName,
        [sessionId, signature],
        (response) => {
          if (!response || !response.health || !response.analytics) {
            showHomepageInsightsError("Invalid client insights response.");
            return;
          }

          renderHomepageClientInsights(response);
        },
        false,
        reset,
        HOMEPAGE_INSIGHTS_CACHE_EXPIRY,
      );
    } catch (error) {
      if (handleInvalidSessionError(error)) {return;}

      showHomepageInsightsError(
        error?.message || "Unable to load client insights.",
      );
    }
  }

  function renderHomepageClientInsights(response) {
    const health = response.health;
    const analytics = response.analytics;

    const setValue = (selector, value) => {
      const element = document.querySelector(selector);
      if (element) {element.textContent = value;}
    };

    const formatNumber = (value, decimals = 0) =>
      (Number(value) || 0).toLocaleString("en-PH", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });

    const formatPercent = (value) => `${formatNumber(value, 2)}%`;

    // Client Health
    setValue(
      '[data-homepage-health="active-clients"]',
      formatNumber(health.activeClients),
    );

    setValue(
      '[data-homepage-health="online-clients"]',
      formatNumber(health.onlineClients),
    );

    setValue(
      '[data-homepage-health="idle-clients"]',
      formatNumber(health.idleClients),
    );

    setValue(
      '[data-homepage-health="owed-clients"]',
      formatNumber(health.clientsWithOwedHours),
    );

    setValue(
      '[data-homepage-health="monthly-active-clients"]',
      formatNumber(health.clientsWithMonthlyActivity),
    );

    setValue(
      '[data-homepage-health="monthly-hours"]',
      `${formatNumber(health.totalMonthlyHours, 1)} hrs`,
    );

    // Client Analytics
    setValue(
      '[data-homepage-analytics="total-paid"]',
      `${formatNumber(analytics.totalPaid, 2)} hrs`,
    );

    setValue(
      '[data-homepage-analytics="total-owed"]',
      `${formatNumber(analytics.totalOwed, 2)} hrs`,
    );

    setValue(
      '[data-homepage-analytics="collection-rate"]',
      formatPercent(analytics.collectionRate),
    );

    setValue(
      '[data-homepage-analytics="debt-exposure"]',
      formatPercent(analytics.debtExposure),
    );

    setValue(
      '[data-homepage-analytics="total-hours"]',
      `${formatNumber(analytics.totalHours, 1)} hrs`,
    );

    setValue(
      '[data-homepage-analytics="total-projects"]',
      formatNumber(analytics.totalProjects),
    );

    renderHomepageClientRankings(response.rankings || {});

    const statusElement = document.querySelector(
      "[data-homepage-insights-status]",
    );

    if (statusElement) {
      const failedCount = response.failedManagers?.length || 0;

      statusElement.hidden = !response.partial;

      statusElement.textContent = response.partial
        ? `Partial organization data: ${failedCount} manager source(s) could not be loaded.`
        : "";
    }
  }

  function renderHomepageClientRankings(rankings) {
    const renderList = (selector, clients, metric, suffix) => {
      const container = document.querySelector(selector);
      if (!container) {return;}

      if (!Array.isArray(clients) || !clients.length) {
        container.innerHTML = `
        <div class="text-muted small text-center py-3">
          No client data available.
        </div>
      `;
        return;
      }

      container.innerHTML = clients
        .map((client, index) => {
          const name = AppUtils.escapeHtml(String(client.client || "").trim());

          const manager = client.managerName
            ? `<div class="text-muted font-size-xs">${AppUtils.escapeHtml(client.managerName)}</div>`
            : "";

          const value = formatAmount(client[metric]);

          return `
        <div class="d-flex justify-content-between align-items-center gap-3 py-2 ${index ? "border-top" : ""}">
          <div class="min-w-0">
            <div class="font-weight-bold text-truncate">${name}</div>
            ${manager}
          </div>
          <div class="font-weight-bold text-nowrap">${value} ${suffix}</div>
        </div>
      `;
        })
        .join("");
    };

    renderList(
      '[data-homepage-ranking="highest-owed"]',
      rankings.highestOwed,
      "owed",
      "hrs",
    );

    renderList(
      '[data-homepage-ranking="highest-hours"]',
      rankings.highestHours,
      "hours",
      "hrs",
    );
  }

  function showHomepageInsightsError(message) {
    const statusElement = document.querySelector(
      "[data-homepage-insights-status]",
    );

    if (statusElement) {
      statusElement.hidden = false;
      statusElement.textContent = message;
    }

    document
      .querySelectorAll("[data-homepage-health], [data-homepage-analytics]")
      .forEach((element) => {
        element.textContent = "—";
      });
  }

  // admin

  async function renderAdminActivePaidOwedClients(
    debug = false,
    reset = false,
    callback,
  ) {
    const log = (...args) => debug && console.log(...args);
    const tableId = ACTIVE_CLIENTS_TABLE_ID;

    log("[renderAdminActivePaidOwedClients] loading");

    TableModule.showRegularTableLoader(tableId, "Loading active clients...");

    AppUtils.showDataMobileLoader(
      "Loading active clients...",
      "#active-clients-mobile",
    );

    try {
      const [sessionId, signature] = await getAuthArgs();

      if (reset) {
        forceAdminPaidOwedRefresh = true;
      }

      adminPaidOwedTableInitialLoad = true;

      DataTableModule.destroy(tableId);

      initAdminPaidOwedDataTable(sessionId, signature, debug, () => {
        adminPaidOwedTableInitialLoad = false;
        log("[renderAdminActivePaidOwedClients] initialized");
        callback?.();
      });
    } catch (error) {
      TableModule.hideRegularTableLoader(tableId);
      AppUtils.hideDataMobileLoader("#active-clients-mobile");

      if (handleInvalidSessionError(error)) {return;}

      const message = error?.message || "Failed to load admin active clients.";

      TableModule.showRegularTableError(tableId, message);
      AppUtils.errorDataMobileLoader(message, "#active-clients-mobile");
    }
  }

  function normalizeAdminPaidOwedManagers(data) {
    if (!Array.isArray(data) || !data.length) {
      return [];
    }

    // Already grouped by manager.
    if (data.every((item) => Array.isArray(item.clients))) {
      return data;
    }

    // Convert the legacy flat client response into manager groups.
    const managers = new Map();

    data.forEach((client) => {
      const managerId = client.managerId || "";
      const managerName = client.managerName || "Unassigned";
      const key = String(managerId || managerName).trim();

      if (!managers.has(key)) {
        managers.set(key, {
          managerId,
          managerName,
          clientCount: 0,
          totalOwed: 0,
          currentMonthOwed: 0,
          totalPaid: 0,
          clients: [],
        });
      }

      const manager = managers.get(key);

      manager.clients.push(client);
      manager.clientCount++;

      manager.totalOwed += Number(client.totalOwed) || 0;
      manager.currentMonthOwed += Number(client.currentMonthOwed) || 0;
      manager.totalPaid += Number(client.totalPaid) || 0;
    });

    return Array.from(managers.values());
  }

  function initAdminPaidOwedDataTable(
    sessionId,
    signature,
    debug = false,
    callback,
  ) {
    const tableId = ACTIVE_CLIENTS_TABLE_ID;

    const table = DataTableModule.init({
      title: "Admin Active Clients",
      tableId,
      debug,
      options: {
        processing: true,
        serverSide: false,
        searching: true,
        order: [[1, "asc"]],
        scrollX: false,
        scrollY: "620px",

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: null,
          bottomEnd: null,
        },

        ajax: (_request, done, _settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: "getAdminActiveClientsPaidOwed",
            args: [context.sessionId, context.signature],
            staleCheck: true,

            onSuccess: (data) => {
              if (!Array.isArray(data)) {
                fail(new Error("Invalid admin active clients response."));
                return;
              }

              const managers = normalizeAdminPaidOwedManagers(data).map(
                (manager, index) => ({
                  ...manager,
                  _adminManagerIndex: index,
                }),
              );

              done({
                recordsTotal: managers.length,
                recordsFiltered: managers.length,
                data: managers,
              });
            },

            onError: fail,
          });
        },

        columns: [
          {
            data: null,
            className: "text-center align-middle",
            orderable: false,
            searchable: false,
            render: (_data, type, _row, meta) => {
              if (type !== "display") {
                return "";
              }

              const pageStart = Number(meta.settings?._iDisplayStart) || 0;
              return Number(meta.row) + pageStart + 1;
            },
          },
          {
            data: "managerName",
            className: "align-middle",
            render: (value, type, row) => {
              const name = String(value || "Unassigned").trim();

              if (type !== "display") {
                return name;
              }

              const safeName = AppUtils.escapeHtml(name);
              const safeId = AppUtils.escapeHtml(String(row.managerId || ""));

              return `
              <div class="fw-semibold">${safeName}</div>
              ${safeId ? `<small class="text-muted">${safeId}</small>` : ""}
            `;
            },
          },
          {
            data: "clientCount",
            className: "text-center align-middle",
            render: (value, type, row) => {
              const count = Number(value ?? row.clients?.length) || 0;
              return type === "display" ? count.toLocaleString() : count;
            },
          },
          {
            data: "totalOwed",
            className: "text-center align-middle",
            render: (value, type) =>
              type === "display" ? formatAmount(value) : Number(value) || 0,
          },
          {
            data: "currentMonthOwed",
            className: "text-center align-middle",
            render: (value, type) =>
              type === "display" ? formatAmount(value) : Number(value) || 0,
          },
          {
            data: "totalPaid",
            className: "text-center align-middle",
            render: (value, type) =>
              type === "display" ? formatAmount(value) : Number(value) || 0,
          },
          {
            data: null,
            className: "text-center align-middle",
            orderable: false,
            searchable: false,
            render: (_data, type) => {
              if (type !== "display") {
                return "";
              }

              return `
              <button
                type="button"
                class="btn btn-sm btn-light"
                data-admin-client-toggle
                data-admin-manager-details
                aria-expanded="false"
              >
                <i class="fas fa-chevron-down"></i>  
              </button>
            `;
            },
          },
        ],

        batchCache: {
          enabled: true,
          expiry: ADMIN_PAID_OWED_CACHE_EXPIRY,
          backgroundRefresh: true,

          getKey: () => {
            const cacheIdentity = DataTableModule.createCacheIdentity(
              ADMIN_PAID_OWED_CACHE_PREFIX,
              [sessionId, signature],
              {},
            );

            adminPaidOwedLatestCacheIdentity = cacheIdentity;

            return {
              key: cacheIdentity,
              context: {
                sessionId,
                signature,
                requestVersion: adminPaidOwedRequestVersion,
                cacheIdentity,
              },
            };
          },

          isCurrent: (context) =>
            !!context &&
            context.requestVersion === adminPaidOwedRequestVersion &&
            context.cacheIdentity === adminPaidOwedLatestCacheIdentity,

          shouldBypassCache: () => {
            if (!forceAdminPaidOwedRefresh) {
              return false;
            }

            forceAdminPaidOwedRefresh = false;
            return true;
          },

          onCacheMiss: () => {
            if (!adminPaidOwedTableInitialLoad) {
              return;
            }

            TableModule.showRegularTableLoader(
              tableId,
              "Loading active clients...",
            );

            AppUtils.showDataMobileLoader(
              "Loading active clients...",
              "#active-clients-mobile",
            );
          },

          onCachedData: (response) => {
            handleAdminPaidOwedData(response.data, false);
          },

          onFreshData: (response) => {
            handleAdminPaidOwedData(response.data, true);
          },

          onError: (error, _context, _request, isBackground) => {
            if (isBackground) {
              return;
            }

            TableModule.hideRegularTableLoader(tableId);
            AppUtils.hideDataMobileLoader("#active-clients-mobile");

            if (!handleInvalidSessionError(error)) {
              const message =
                error?.message || "Failed to load admin active clients.";

              console.error(message, error);
              TableModule.showRegularTableError(tableId, message);
              AppUtils.errorDataMobileLoader(message, "#active-clients-mobile");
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
          icon: "pe-7s-users",
          title: "No active clients found",
          message: "No manager active client records are currently available.",
        },

        initialState: {
          icon: "pe-7s-users",
          title: "Organization active clients",
          message:
            "Manager and active client records will appear here once available.",
        },
      },
      callback,
    });

    if (!table) {
      TableModule.hideRegularTableLoader(tableId);
      AppUtils.hideDataMobileLoader("#active-clients-mobile");

      return;
    }

    table.off("draw.dt.adminPaidOwed");

    table.on("draw.dt.adminPaidOwed", () => {
      requestAnimationFrame(drawAdminPaidOwedCharts);
    });

    requestAnimationFrame(drawAdminPaidOwedCharts);
  }

  function createAdminPaidOwedMobileManagerCard(manager) {
    const card = document.createElement("div");

    const managerName = AppUtils.escapeHtml(
      String(manager.managerName || "Unassigned").trim(),
    );

    const detailsId = `admin-manager-mobile-details-${manager._adminManagerIndex}`;

    const clients = manager.clients || [];

    const details = document.createElement("div");
    details.id = detailsId;
    details.className = "admin-manager-mobile-details p-3 d-none";

    clients.forEach((client) => {
      details.appendChild(
        createPaidOwedMobileCard(
          {
            ...client,
            managerName: manager.managerName,
          },
          client._adminChartIndex,
          true,
        ),
      );
    });

    card.className = "card card-shadow-sm border-0 mb-3";

    card.innerHTML = `
    <div class="card-body p-3">

      <div class="d-flex justify-content-between align-items-start gap-2 mb-3">
        <div class="min-w-0">
          <div class="fw-bold">${managerName}</div>
          <small class="text-muted">
            ${Number(manager.clientCount ?? clients.length) || 0} active clients
          </small>
        </div>

        <button
          type="button"
          class="btn btn-sm btn-light admin-mobile-toggle"
          data-admin-client-toggle
          data-table-details-mobile-stack-toggle="${detailsId}"
          aria-expanded="false"
          title="View clients"
        >
          <i class="fas fa-chevron-down"></i>
        </button>
      </div>

      <div class="table-details-mobile-stack-metrics">
        <div>
          <div class="text-muted fs-8">Total Owed</div>
          <div class="fw-bold">${formatAmount(manager.totalOwed)}</div>
        </div>

        <div>
          <div class="text-muted fs-8">Current Month Owed</div>
          <div class="fw-bold">${formatAmount(manager.currentMonthOwed)}</div>
        </div>

        <div>
          <div class="text-muted fs-8">Total Paid</div>
          <div class="fw-bold">${formatAmount(manager.totalPaid)}</div>
        </div>
      </div>

    </div>
  `;

    card.appendChild(details);

    return card;
  }

  function renderAdminPaidOwedMobileManagers(managers) {
    const container = document.querySelector("#active-clients-mobile");

    if (!container) {return;}

    container.innerHTML = "";

    if (!managers.length) {
      container.innerHTML = `
      <div class="text-center text-muted py-4">
        No active clients found.
      </div>
    `;
      return;
    }

    const fragment = document.createDocumentFragment();

    managers.forEach((manager) => {
      fragment.appendChild(createAdminPaidOwedMobileManagerCard(manager));
    });

    container.appendChild(fragment);
  }

  function bindAdminPaidOwedDetailsEvents() {
    const $table = $(ACTIVE_CLIENTS_TABLE_ID);

    $table
      .off("click.adminPaidOwedDetails", "[data-admin-manager-details]")
      .on(
        "click.adminPaidOwedDetails",
        "[data-admin-manager-details]",
        function () {
          const dt = DataTableModule.getInstance(ACTIVE_CLIENTS_TABLE_ID);
          if (!dt) {return;}

          const $tr = $(this).closest("tr");
          const row = dt.row($tr);
          const manager = row.data();

          if (!manager) {return;}

          if (row.child.isShown()) {
            row.child.hide();
            $tr.removeClass("shown");

            $(this)
              .attr("aria-expanded", "false")
              .html('<i class="fas fa-chevron-down"></i>');

            return;
          }

          row.child(buildAdminPaidOwedDetailsTable(manager)).show();
          $tr.addClass("shown");

          $(this)
            .attr("aria-expanded", "true")
            .html('<i class="fas fa-chevron-up me-1"></i>');

          requestAnimationFrame(drawAdminPaidOwedCharts);
        },
      );

    $(document)
      .off("click.adminPaidOwedMobile", "[data-table-details-mobile-stack-toggle]")
      .on(
        "click.adminPaidOwedMobile",
        "[data-table-details-mobile-stack-toggle]",
        function () {
          const detailsId = $(this).attr("data-table-details-mobile-stack-toggle");

          const details = document.getElementById(detailsId);
          if (!details) {return;}

          const expanded = $(this).attr("aria-expanded") === "true";

          details.classList.toggle("d-none", expanded);

          $(this)
            .attr("aria-expanded", String(!expanded))
            .html(
              expanded
                ? '<i class="fas fa-chevron-down"></i>'
                : '<i class="fas fa-chevron-up"></i>',
            );

          if (!expanded) {
            requestAnimationFrame(drawAdminPaidOwedCharts);
          }
        },
      );
  }

  function drawAdminPaidOwedCharts() {
    if (!adminPaidOwedChartData.length) {return;}

    const isDesktop = window.matchMedia("(min-width: 992px)").matches;
    const layout = isDesktop ? "desktop" : "mobile";

    adminPaidOwedChartData.forEach((row) => {
      const index = row._adminChartIndex;

      const canvas = document.getElementById(
        `clientHoursChart-${layout}-${index}`,
      );

      if (!canvas || !canvas.getClientRects().length) {return;}

      const existing = Chart.getChart(canvas);

      if (existing) {
        existing.destroy();
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) {return;}

      ChartModule.drawClientPaidOwedHistoryChart(
        ctx,
        `admin_client_paid_owed_history_${layout}_${index}`,
        row?.paidOwedHistory || [],
        false,
        {
          showLabel: false,
          showTooltip: true,
          showLegend: false,
          showXAxis: false,
          showYAxis: true,
          showGrid: false,
        },
      );
    });
  }

  function handleAdminPaidOwedData(data, isFresh = false) {
    if (!Array.isArray(data)) {
      const message = "Invalid admin active clients response.";

      TableModule.hideRegularTableLoader(ACTIVE_CLIENTS_TABLE_ID);
      AppUtils.hideDataMobileLoader("#active-clients-mobile");

      TableModule.showRegularTableError(ACTIVE_CLIENTS_TABLE_ID, message);
      AppUtils.errorDataMobileLoader(message, "#active-clients-mobile");

      console.error("[AdminActiveClients] Invalid response:", data);
      return;
    }
    
    const managers = normalizeAdminPaidOwedManagers(data);

    let chartIndex = 0;

    managers.forEach((manager, managerIndex) => {
      manager._adminManagerIndex = managerIndex;

      manager.clients = (manager.clients || []).map((client) => ({
        ...client,
        _adminChartIndex: chartIndex++,
      }));
    });

    adminPaidOwedChartData = managers.flatMap((manager) => manager.clients);

    renderAdminPaidOwedMobileManagers(managers);
    bindAdminPaidOwedDetailsEvents();

    TableModule.hideRegularTableLoader(ACTIVE_CLIENTS_TABLE_ID);
    AppUtils.hideDataMobileLoader("#active-clients-mobile");

    adminPaidOwedTableInitialLoad = false;

    if (!managers.length) {
      TableModule.showRegularTableEmpty(
        ACTIVE_CLIENTS_TABLE_ID,
        "No active clients found.",
      );
    }

    requestAnimationFrame(drawAdminPaidOwedCharts);
  }

  function destroy() {
    $(document).off("click.adminPaidOwed");
  }

  return {
    renderClientDataByStatus,
    renderActivePaidOwedClients,
    renderActiveClients,
    renderAdminActivePaidOwedClients,
    loadHomepageClientInsights,
    destroy,
  };
})();

export { ClientDataService };
