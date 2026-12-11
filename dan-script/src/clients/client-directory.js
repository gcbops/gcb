import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { ProfilePopoverModule } from "./profile-popover.js";
import { TableClientSelector } from "../tables/client-selector";
import { DataTableModule } from "../components/data-table.js";
import { AppUtils } from "../utils/utils.js";
import { AuthorizationUIModule } from "../auth/authorization-ui.js";
import { TableModule } from "../tables/tables.js";

const ClientDirectory = (() => {
  let initialized = false;

  const TABLE_ID = "#clientsTable";
  const TABLE_TITLE = "Clients";
  const ADMIN_TABLE_ID = "#adminManagersTable";

  const CACHE_KEY = "clientDirectoryData";
  const SERVER_FUNCTION = "getClientDirectoryData";

  const ADMIN_SERVER_FUNCTION = "getAdminClientDirectoryData";

  const DIRECTORY_CACHE_PREFIX = "clientDirectoryPage";
  const DIRECTORY_CACHE_EXPIRY = 5 * 60 * 1000;

  let directoryRequestVersion = 0;
  let forceDirectoryRefresh = false;

  const ADMIN_DIRECTORY_CACHE_PREFIX = "adminClientDirectoryPage";
  const ADMIN_DIRECTORY_CACHE_EXPIRY = 5 * 60 * 1000;

  let adminDirectoryRequestVersion = 0;
  let forceAdminDirectoryRefresh = false;
  const adminManagerDetailsCache = new Map();
  const adminManagerDetailsPending = new Map();
  let adminDirectoryLatestCacheIdentity = "";
  let adminDirectoryLatestDraw = 0;

  const ADMIN_MANAGER_DETAILS_CACHE_PREFIX = "adminManagerClientDetails";
  const ADMIN_MANAGER_DETAILS_CACHE_EXPIRY = 5 * 60 * 1000;

  const adminManagerDetailsRefreshAt = new Map();
  let adminDirectoryInitialLoad = true;
  let memberDirectoryInitialLoad = true;

  let directoryLatestDraw = -1;
  let directoryLatestCacheIdentity = null;

  let isAdmin = false;

  function init(source = CACHE_KEY) {
    if (initialized) {return;}

    isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    initialized = true;

    if (!isAdmin) {
      ProfilePopoverModule.init();
      ProfilePopoverModule.setProfileBuilder(getClientProfilePopoverOptions);
      TableClientSelector.init();
    }

    loadData(source);
  }

  function loadData(source = CACHE_KEY) {
    if (isAdmin) {
      loadAdminData();
      bindAdminDirectoryEvents();
      return;
    }

    loadMemberData(source);
    bindDirectoryEvents();
  }

  function loadMemberData(source = CACHE_KEY) {
    loadClientDirectory(source);
  }

  function canManageClients() {
    return !isAdmin;
  }

  function destroy() {
    if (!initialized) {return;}

    initialized = false;

    directoryRequestVersion++;
    adminDirectoryRequestVersion++;

    adminManagerDetailsCache.clear();
    adminManagerDetailsPending.clear();

    TableModule.destroyMobileStackControls(TABLE_ID);
    TableModule.destroyMobileStackControls(ADMIN_TABLE_ID);

    DataTableModule.destroy(TABLE_ID);
    DataTableModule.destroy(ADMIN_TABLE_ID);

    AppUtils.destroyQuickSearch("clientDirectoryQuickSearch");
    AppUtils.destroyQuickSearch("adminClientDirectoryQuickSearch");

    $(document).off(".clientDirectoryDetails");
    $(document).off(".clientDirectoryAdmin");
    $(document).off(".adminClientDirectory");
    $(document).off(".adminClientDirectoryDetails");
    $(document).off("[data-admin-client-toggle]");
  }

  function loadClientDirectory() {
    memberDirectoryInitialLoad = true;

    directoryLatestDraw = -1;
    directoryLatestCacheIdentity = null;

    TableModule.destroyMobileStackControls(TABLE_ID);
    DataTableModule.destroy(TABLE_ID);

    DataTableModule.init({
      title: TABLE_TITLE,
      tableId: TABLE_ID,
      debug: false,

      options: {
        serverSide: true,
        processing: true,
        searching: true,
        searchDelay: 350,
        orderMulti: false,
        deferRender: true,
        scrollCollapse: true,
        order: [[0, "asc"]],

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info"],
          bottomEnd: ["search", "paging"],
        },

        columns: [
          {
            data: "name",
            render: (value, type) => {
              const name = String(value || "");

              if (type !== "display") {
                return name;
              }

              const safeName = AppUtils.escapeHtml(name);

              return `
            <span
              class="client-action-name client-profile-trigger"
              role="button"
              tabindex="0"
              data-profile-popover
              data-client-name="${safeName}"
            >
              ${safeName}
            </span>
          `;
            },
          },
          {
            data: "projects",
            className: "text-center",
            render: (value, type) =>
              type === "display"
                ? Number(value || 0).toLocaleString("en-PH")
                : value,
          },
          {
            data: "hours",
            className: "text-center",
            render: (value, type) =>
              type === "display" ? formatHours(value) : value,
          },
          {
            data: "paid",
            className: "text-center",
            render: (value, type) =>
              type === "display" ? formatAmount(value) : value,
          },
          {
            data: "owed",
            className: "text-center",
            render: (value, type) =>
              type === "display" ? formatAmount(value) : value,
          },
          {
            data: "collectionRate",
            className: "text-center",
            render: (value, type) =>
              type === "display" ? formatPercent(value) : value,
          },
          {
            data: "debtExposure",
            className: "text-center",
            render: (value, type) =>
              type === "display" ? formatPercent(value) : value,
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: SERVER_FUNCTION,
            args: [context.sessionId, context.signature, context.request],
            staleCheck: true,
            onSuccess: done,
            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: DIRECTORY_CACHE_EXPIRY,
          backgroundRefresh: true,

          getKey: async (dtRequest) => {
            const requestVersion = directoryRequestVersion;

            const [sessionId, signature] = await getAuthArgs();

            if (!initialized || requestVersion !== directoryRequestVersion) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            const cacheIdentity = DataTableModule.createCacheIdentity(
              DIRECTORY_CACHE_PREFIX,
              [sessionId, signature],
              {
                start: request.start,
                length: request.length,
                search: request.search,
                orderColumn: request.orderColumn,
                orderDirection: request.orderDirection,
              },
            );

            if (request.draw >= directoryLatestDraw) {
              directoryLatestDraw = request.draw;
              directoryLatestCacheIdentity = cacheIdentity;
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
            context.requestVersion === directoryRequestVersion &&
            context.request.draw === directoryLatestDraw &&
            context.cacheIdentity === directoryLatestCacheIdentity,

          shouldBypassCache: () => {
            const shouldBypass = forceDirectoryRefresh;
            forceDirectoryRefresh = false;
            return shouldBypass;
          },

          onCacheMiss: () => {
            const table = DataTableModule.getInstance(TABLE_ID);
            const hasExistingRows = table && table.rows().any();

            if (!hasExistingRows && memberDirectoryInitialLoad) {
              DataTableModule.showLoaderDelayed(TABLE_ID, {
                delay: 3000,
                message: "Loading clients...",
                mobileContainerId: "#client-directory-mobile",
              });
            }
          },

          onCachedData: (response) => {
            memberDirectoryInitialLoad = false;

            applyMemberDirectoryResponse(response);
          },

          onFreshData: (response) => {
            memberDirectoryInitialLoad = false;

            applyMemberDirectoryResponse(response);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            DataTableModule.clearLoaderDelay(
              TABLE_ID,
              "#client-directory-mobile",
            );

            memberDirectoryInitialLoad = false;

            if (!handleInvalidSessionError(error)) {
              const message = error?.message || "Failed to load clients.";

              console.error(message, error);
              TableModule.showRegularTableError(TABLE_ID, message);
              AppUtils.errorDataMobileLoader(
                message,
                "#client-directory-mobile",
              );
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
          title: "No clients found",
          message: "No clients match your search.",
        },

        initialState: {
          icon: "pe-7s-users",
          title: "Client directory",
          message: "Your client records will appear here once available.",
        },
      },
    });

    TableModule.initMobileStackControls({
      tableId: TABLE_ID,
      containerId: "#client-directory-mobile",

      searchable: true,
      sortable: true,
      pagination: true,

      pageSizes: [10, 20, 50],

      defaultSortColumn: 0,
      defaultSortDirection: "asc",

      sortColumns: [
        { label: "Client", column: 0 },
        { label: "Projects", column: 1 },
        { label: "Total Hours", column: 2 },
        { label: "Paid Hours", column: 3 },
        { label: "Owed Hours", column: 4 },
        { label: "Collection", column: 5 },
        { label: "Debt Exposure", column: 6 },
      ],

      onRender: (rows) => {
        renderMemberClientDirectory(rows);
      },
    });

    AppUtils.initQuickSearch({
      tableId: TABLE_ID,
      mobileContainerId: "#client-directory-mobile",
      namespace: "clientDirectoryQuickSearch",
      debug: false,
      position: "center",
      duration: 1000,
    });
  }

  function hashDirectoryValue(value) {
    let hash = 2166136261;

    for (let i = 0; i < value.length; i++) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    return (hash >>> 0).toString(36);
  }

  function applyMemberDirectoryResponse(response) {
    const clients = Array.isArray(response.data) ? response.data : [];

    ProfilePopoverModule.setClientData(clients);

    renderDirectorySummary(response.summary || {});

    DataTableModule.clearLoaderDelay(TABLE_ID, "#client-directory-mobile");
  }

  function clearClientDirectoryPageCache() {
    AppUtils.cacheClearByPrefix(DIRECTORY_CACHE_PREFIX);
  }

  function renderDirectorySummary(summary = {}) {
    setMetric("total-clients", summary.totalClients || 0);
    setMetric("total-hours", summary.totalHours || 0, "h");
    setMetric("total-paid", summary.totalPaid || 0);
    setMetric("total-owed", summary.totalOwed || 0);
  }

  async function refreshClientDirectory(button = false) {
    const table = DataTableModule.getInstance(TABLE_ID);

    if (!table) {
      return;
    }

    const loading = button
      ? AppUtils.setButtonLoading(button, false, true)
      : null;

    clearClientDirectoryPageCache();

    directoryRequestVersion++;
    forceDirectoryRefresh = true;

    table.ajax.reload(() => {
      forceDirectoryRefresh = false;

      if (loading && typeof loading.restore === "function") {
        loading.restore();
      }
    }, false);
  }

  function setMetric(name, value, suffix = "") {
    const element = document.querySelector(`[data-metric="${name}"]`);

    if (!element) {
      return;
    }

    const number = Number(value) || 0;

    element.textContent = `${number.toLocaleString("en-PH", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })}${suffix}`;
  }

  function getClientProfilePopoverOptions(client) {
    return {
      profileButton: true,
      showDetails: true,

      actions: `
      <button
        type="button"
        class="app-profile-popover-action btn-transition btn btn-outline-link"
        data-required-role="manager"
        data-profile-client-action="add-hours"
        data-client-name="${AppUtils.escapeHtml(client.name)}"
      >
        <i class="pe-7s-magic-wand"></i>
        <span>Add Hours</span>
      </button>

      <button
        type="button"
        class="app-profile-popover-action btn-transition btn btn-outline-link"
        data-required-capability="clients.edit"
        data-profile-client-action="open-sheet"
        data-client-name="${AppUtils.escapeHtml(client.name)}"
      >
        <i class="pe-7s-edit"></i>
        <span>Open Sheet</span>
      </button>
    `,
    };
  }

  function formatAmount(value) {
    return (Number(value) || 0).toLocaleString("en-PH", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  }

  function formatHours(value) {
    return `${(Number(value) || 0).toLocaleString("en-PH", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })}h`;
  }

  function formatPercent(value) {
    return `${((Number(value) || 0) * 100).toFixed(2)}%`;
  }

  function escapeDirectoryHtml(value) {
    return $("<div>")
      .text(String(value ?? ""))
      .html();
  }

  function renderMemberClientDirectory(clients = []) {
    const $mobileContainer = $("#client-directory-mobile");

    if (!$mobileContainer.length) {return;}

    const formatNumber = (value) =>
      (Number(value) || 0).toLocaleString("en-US", {
        maximumFractionDigits: 2,
      });

    const formatPercent = (value) => `${formatNumber(value)}%`;

    const escapeHtml = (value) =>
      $("<div>")
        .text(String(value ?? ""))
        .html();

    if (!clients.length) {
      $mobileContainer.html(`
      <div class="admin-client-empty">
        <i class="fa fa-folder-open"></i>
        <strong>No clients found</strong>
        <span>There are currently no client records available.</span>
      </div>
    `);

      return;
    }

    const mobileCards = clients.map((client) => {
      const clientName = String(client.name || "Unnamed Client");
      const safeClientName = escapeHtml(clientName);

      return `
      <div class="table-details-mobile-stack-card">

        <div class="table-details-mobile-stack-heading">
          <div class="table-details-mobile-stack-identity">
            <strong
              class="client-action-name"
              data-client-details
              data-client-name="${safeClientName}"
            >
              ${safeClientName}
            </strong>
          </div>
        </div>

        <div class="table-details-mobile-stack-metrics">

          <div>
            <span>Projects</span>
            <strong>${formatNumber(client.projects)}</strong>
          </div>

          <div>
            <span>Total Hours</span>
            <strong>${formatNumber(client.hours)}</strong>
          </div>

          <div>
            <span>Paid Hours</span>
            <strong>${formatNumber(client.paid)}</strong>
          </div>

          <div>
            <span>Owed Hours</span>
            <strong>${formatNumber(client.owed)}</strong>
          </div>

        </div>

        <div class="table-details-mobile-stack-footer">
          <div>
            <span>Collection</span>
            <strong>${formatPercent(client.collectionRate)}</strong>
          </div>

          <div>
            <span>Debt Exposure</span>
            <strong>${formatPercent(client.debtExposure)}</strong>
          </div>
        </div>

      </div>
    `;
    });

    $mobileContainer.html(mobileCards.join(""));
  }

  function bindDirectoryEvents() {
    $(document)
      .off("click.clientDirectoryDetails", "[data-client-details]")
      .on(
        "click.clientDirectoryDetails",
        "[data-client-details]",
        handleClientDetailsClick,
      );

    $(document)
      .off("keydown.clientDirectoryDetails", "[data-client-details]")
      .on(
        "keydown.clientDirectoryDetails",
        "[data-client-details]",
        function (event) {
          if (event.key !== "Enter" && event.key !== " ") {
            return;
          }

          event.preventDefault();
          handleClientDetailsClick(event);
        },
      );
  }

  function handleClientDetailsClick(event) {
    const trigger = event.target.closest("[data-client-details]");

    if (!trigger) {
      return;
    }

    const clientName = trigger.dataset.clientName?.trim();

    if (!clientName) {
      AppUtils.showFeedback("Client information is missing.", {
        target: "#client-directory-feedback",
        type: "warning",
      });
      return;
    }

    ProfilePopoverModule.openClientDetails(clientName);
  }

  // admin

  function loadAdminData() {
    loadAdminManagersTable();
  }

  function renderAdminClientDirectory(data = {}) {
    const managers = Array.isArray(data.data) ? data.data : [];

    const formatNumber = (value) =>
      (Number(value) || 0).toLocaleString("en-US", {
        maximumFractionDigits: 2,
      });

    const formatPercent = (value) => `${formatNumber(value)}%`;

    const escapeHtml = (value) =>
      $("<div>")
        .text(String(value ?? ""))
        .html();

    const $mobileContainer = $(".gc-table-mobile");

    if (!$mobileContainer.length) {
      return;
    }

    if (!managers.length) {
      $mobileContainer.html(`
      <div class="admin-client-empty">
        <i class="fa fa-folder-open"></i>
        <strong>No manager records found</strong>
        <span>There are currently no manager records available.</span>
      </div>
    `);

      return;
    }

    const mobileCards = managers.map((manager) => {
      const managerId = String(manager.managerId || "");
      const failed = manager.status === "failed";

      const safeManagerId = escapeHtml(managerId);
      const managerName = escapeHtml(manager.managerName || manager.managerId);

      const details = failed
        ? `
        <div class="admin-mobile-error">
          <i class="fa fa-exclamation-circle mr-2"></i>
          <div>
            <strong>Unable to load client records</strong>
            <small>${escapeHtml(manager.error || "Manager data unavailable.")}</small>
          </div>
        </div>
      `
        : `
        <div class="table-details-mobile-stack-details">
          <div class="admin-mobile-section-heading">
            <strong>Manager Overview</strong>
            <span>${formatNumber(manager.clientCount)} Clients</span>
          </div>

          <div class="table-details-mobile-stack-footer">
            <div>
              <span>Projects</span>
              <strong>${formatNumber(manager.projectCount)}</strong>
            </div>

            <div>
              <span>Total Hours</span>
              <strong>${formatNumber(manager.hours)}</strong>
            </div>

            <div>
              <span>Paid Hours</span>
              <strong>${formatNumber(manager.paid)}</strong>
            </div>

            <div>
              <span>Owed Hours</span>
              <strong>${formatNumber(manager.owed)}</strong>
            </div>

            <div>
              <span>Collection</span>
              <strong>${formatPercent(manager.collectionRate)}</strong>
            </div>

            <div>
              <span>Debt Exposure</span>
              <strong>${formatPercent(manager.debtExposure)}</strong>
            </div>
          </div>

          <div class="admin-mobile-section-heading admin-mobile-client-section">
            <strong>Client Records</strong>
            <span>${formatNumber(manager.clientCount)} Clients</span>
          </div>

          <div class="admin-mobile-client-results">
            <div class="admin-client-empty">
              <span>Expand to load client records.</span>
            </div>
          </div>
        </div>
      `;

      return `
      <div class="table-details-mobile-stack-card">

        <div class="table-details-mobile-stack-heading">
          <div class="table-details-mobile-stack-identity">
            <strong>${managerName}</strong>
            <small>${safeManagerId}</small>
          </div>

          ${
            failed
              ? `
                <span class="table-details-mobile-stack-error">
                  <i class="fa fa-exclamation-circle"></i>
                  Unavailable
                </span>
              `
              : `
                <button
                  type="button"
                  class="btn btn-sm btn-light admin-mobile-toggle"
                  data-admin-client-toggle
                  data-manager-id="${safeManagerId}"
                  data-admin-view="mobile"
                  aria-expanded="false"
                  title="View clients"
                >
                  <i class="fa fa-chevron-down"></i>
                </button>
              `
          }
        </div>

        <div class="table-details-mobile-stack-summary">
          <div>
            <span>Clients</span>
            <strong>${formatNumber(manager.clientCount)}</strong>
          </div>

          <div>
            <span>Projects</span>
            <strong>${formatNumber(manager.projectCount)}</strong>
          </div>

          <div>
            <span>Hours</span>
            <strong>${formatNumber(manager.hours)}</strong>
          </div>

          <div>
            <span>Paid</span>
            <strong>${formatNumber(manager.paid)}</strong>
          </div>

          <div>
            <span>Owed</span>
            <strong>${formatNumber(manager.owed)}</strong>
          </div>

          <div>
            <span>Collection</span>
            <strong>${formatPercent(manager.collectionRate)}</strong>
          </div>
        </div>

        ${
          failed
            ? details
            : `
              <div
                class="table-details-mobile-stack-expanded d-none"
                data-admin-manager-details="${safeManagerId}"
              >
                ${details}
              </div>
            `
        }

      </div>
    `;
    });

    $mobileContainer.html(mobileCards.join(""));

    // Preserve incomplete-manager reporting.
    const errors = Array.isArray(data.errors) ? data.errors : [];
    
    if (errors.length) {
      const message = `${errors.length} of ${Number(data.summary?.totalManagers || managers.length)} managers could not be loaded. Some directory totals may be incomplete. `;

      AppUtils.showFeedback(message, {
        target: "#client-directory-feedback",
        type: "error",
      });

      console.error("[ClientDirectory] Error:", data.errors || message);
    }
  }

  function loadAdminManagersTable() {
    adminDirectoryInitialLoad = true;

    DataTableModule.destroy(ADMIN_TABLE_ID);

    DataTableModule.init({
      title: "Admin Client Directory",
      tableId: ADMIN_TABLE_ID,
      debug: false,

      options: {
        serverSide: true,
        processing: true,
        searching: true,
        searchDelay: 350,
        orderMulti: false,
        deferRender: true,
        order: [[0, "asc"]],

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info"],
          bottomEnd: ["search", "paging"],
        },

        columns: [
          {
            data: "managerName",
            render: (value, type, manager) => {
              if (type !== "display") {
                return value || "";
              }

              const managerId = escapeDirectoryHtml(manager.managerId || "");
              const managerName = escapeDirectoryHtml(
                value || manager.managerId || "Unknown Manager",
              );

              if (manager.status === "failed") {
                return `
                <div class="admin-manager-identity">
                  <div class="font-weight-semibold admin-manager-name">
                    ${managerName}
                  </div>
                  <small class="text-muted">${managerId}</small>
                </div>
              `;
              }

              return `
                <div class="d-flex align-items-center gap-2 admin-manager-identity">
                  <button
                    type="button"
                    class="btn btn-sm btn-light"
                    data-admin-client-toggle
                    data-manager-id="${managerId}"
                    data-admin-view="desktop"
                    aria-expanded="false"
                    title="View clients"
                  >
                    <i class="fa fa-chevron-down"></i>
                  </button>

                  <div>
                    <div class="font-weight-semibold admin-manager-name">
                      ${managerName}
                    </div>
                    <small class="text-muted d-block">${managerId}</small>
                  </div>
                </div>
              `;
            },
          },
          {
            data: "clientCount",
            className: "text-right",
          },
          {
            data: "projectCount",
            className: "text-right",
          },
          {
            data: "hours",
            className: "text-right",
            render: (value, type) =>
              type === "display" ? formatHours(value) : value,
          },
          {
            data: "paid",
            className: "text-right",
            render: (value, type) =>
              type === "display" ? formatAmount(value) : value,
          },
          {
            data: "owed",
            className: "text-right",
            render: (value, type) =>
              type === "display" ? formatAmount(value) : value,
          },
          {
            data: "collectionRate",
            className: "text-right",
            render: (value, type) =>
              type === "display" ? formatPercent(value) : value,
          },
          {
            data: "debtExposure",
            className: "text-right",
            render: (value, type) =>
              type === "display" ? formatPercent(value) : value,
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: ADMIN_SERVER_FUNCTION,
            args: [context.sessionId, context.signature, context.request],
            staleCheck: true,
            onSuccess: done,
            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: ADMIN_DIRECTORY_CACHE_EXPIRY,
          backgroundRefresh: true,

          getKey: async (dtRequest) => {
            const requestVersion = adminDirectoryRequestVersion;

            const [sessionId, signature] = await getAuthArgs();

            if (
              !initialized ||
              !isAdmin ||
              requestVersion !== adminDirectoryRequestVersion
            ) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            const cacheIdentity = DataTableModule.createCacheIdentity(
              ADMIN_DIRECTORY_CACHE_PREFIX,
              [sessionId, signature],
              {
                start: request.start,
                length: request.length,
                search: request.search,
                orderColumn: request.orderColumn,
                orderDirection: request.orderDirection,
              },
            );

            if (request.draw >= adminDirectoryLatestDraw) {
              adminDirectoryLatestDraw = request.draw;
              adminDirectoryLatestCacheIdentity = cacheIdentity;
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
            isAdmin &&
            context.requestVersion === adminDirectoryRequestVersion &&
            context.request.draw === adminDirectoryLatestDraw &&
            context.cacheIdentity === adminDirectoryLatestCacheIdentity,

          shouldBypassCache: () => {
            const shouldBypass = forceAdminDirectoryRefresh;
            forceAdminDirectoryRefresh = false;

            return shouldBypass;
          },

          onCacheMiss: (context) => {
            if (!context) {
              return;
            }

            const table = DataTableModule.getInstance(ADMIN_TABLE_ID);
            const hasExistingRows = table && table.rows().any();

            if (!hasExistingRows && adminDirectoryInitialLoad) {
              DataTableModule.showLoaderDelayed(ADMIN_TABLE_ID, {
                delay: 3000,
                message: "Loading managers...",
                mobileContainerId: "#client-directory-mobile",
              });
            }
          },

          onCachedData: (response) => {
            applyAdminDirectoryResponse(response);
          },

          onFreshData: (response) => {
            applyAdminDirectoryResponse(response);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            DataTableModule.clearLoaderDelay(
              ADMIN_TABLE_ID,
              "#client-directory-mobile",
            );

            adminDirectoryInitialLoad = false;

            if (!handleInvalidSessionError(error)) {
              const message =
                error?.message || "Unable to load the admin client directory.";

              console.error(message, error);
              TableModule.showRegularTableError(TABLE_ID, message);
              AppUtils.errorDataMobileLoader(
                message,
                "#client-directory-mobile",
              );
            }
          },

          errorResponse: (request) => ({
            draw: request.draw,
            recordsTotal: 0,
            recordsFiltered: 0,
            data: [],
            summary: {},
            errors: [],
          }),

          onBackgroundRefreshStart: () => {
            return getExpandedAdminManagerIds();
          },

          onBackgroundRefreshComplete: (expandedManagerIds, response) => {
            if (!response || !expandedManagerIds?.length) {
              return;
            }

            restoreExpandedAdminManagers(expandedManagerIds);
          },
        },

        emptyState: {
          icon: "pe-7s-users",
          title: "No managers found",
          message: "No managers match your search.",
        },

        initialState: {
          icon: "pe-7s-users",
          title: "Client directory",
          message:
            "Manager and client information will appear here once available.",
        },
      },
    });

    AppUtils.initQuickSearch({
      tableId: ADMIN_TABLE_ID,
      mobileContainerId: "#client-directory-mobile",
      namespace: "adminClientDirectoryQuickSearch",
      debug: false,
      position: "center",
      duration: 1000,
    });
  }

  function applyAdminDirectoryResponse(response) {
    DataTableModule.clearLoaderDelay(
      ADMIN_TABLE_ID,
      "#client-directory-mobile",
    );

    adminDirectoryInitialLoad = false;

    updateAdminDirectorySummary(response.summary || {});
    renderAdminClientDirectory(response);
  }

  function updateAdminDirectorySummary(summary = {}) {
    const metrics = {
      "total-clients": summary.totalClients || 0,
      "active-managers": summary.successfulManagerCount || 0,
      "total-hours": summary.totalHours || 0,
      "total-projects": summary.totalProjects || 0,
    };

    Object.entries(metrics).forEach(([name, value]) => {
      const element = document.querySelector(`[data-admin-metric="${name}"]`);

      if (element) {
        element.textContent = Number(value).toLocaleString("en-PH");
      }
    });
  }

  async function loadAdminManagerDetails(managerId) {
    const key = String(managerId || "").trim();

    if (!key) {
      throw new Error("Missing manager ID.");
    }

    const [sessionId, signature] = await getAuthArgs();

    const cacheKey = createAdminManagerDetailsCacheKey(
      sessionId,
      signature,
      key,
    );

    // 1. Check persistent cache first.
    const cached = AppUtils.cacheGet(
      cacheKey,
      ADMIN_MANAGER_DETAILS_CACHE_EXPIRY,
    );

    if (Array.isArray(cached)) {
      adminManagerDetailsCache.set(cacheKey, cached);
      const lastRefresh = adminManagerDetailsRefreshAt.get(cacheKey) || 0;

      if (Date.now() - lastRefresh > 60 * 1000) {
        refreshAdminManagerDetailsInBackground(
          key,
          cacheKey,
          sessionId,
          signature,
        );
      }

      return cached;
    }

    // 2. Use the in-memory cache if available.
    if (adminManagerDetailsCache.has(cacheKey)) {
      return adminManagerDetailsCache.get(cacheKey);
    }

    // 3. No cache: wait for the initial request.
    return requestAdminManagerDetails(key, cacheKey, sessionId, signature);
  }

  function createAdminManagerDetailsCacheKey(sessionId, signature, managerId) {
    const identity = [
      String(sessionId || ""),
      String(signature || ""),
      String(managerId || ""),
    ].join("|");

    return `${ADMIN_MANAGER_DETAILS_CACHE_PREFIX}_${hashDirectoryValue(identity)}`;
  }

  function requestAdminManagerDetails(
    managerId,
    cacheKey,
    sessionId,
    signature,
  ) {
    if (adminManagerDetailsPending.has(cacheKey)) {
      return adminManagerDetailsPending.get(cacheKey);
    }

    const request = new Promise((resolve, reject) => {
      AppUtils.gScriptRun({
        gscriptFunc: "getAdminManagerClientDetails",
        args: [sessionId, signature, managerId],
        staleCheck: false,

        onSuccess: (response) => {
          if (!response || !Array.isArray(response.clients)) {
            reject(new Error("Invalid manager client response."));
            return;
          }

          const clients = response.clients;

          // Persist for the next page visit.
          AppUtils.cacheSet(
            cacheKey,
            clients,
            ADMIN_MANAGER_DETAILS_CACHE_EXPIRY,
          );

          adminManagerDetailsCache.set(cacheKey, clients);
          adminManagerDetailsRefreshAt.set(cacheKey, Date.now());

          resolve(clients);
        },

        onError: reject,
      });
    });

    adminManagerDetailsPending.set(cacheKey, request);

    request
      .finally(() => {
        if (adminManagerDetailsPending.get(cacheKey) === request) {
          adminManagerDetailsPending.delete(cacheKey);
        }
      })
      .catch(() => {});

    return request;
  }

  function refreshAdminManagerDetailsInBackground(
    managerId,
    cacheKey,
    sessionId,
    signature,
  ) {
    if (adminManagerDetailsPending.has(cacheKey)) {
      return;
    }

    const request = requestAdminManagerDetails(
      managerId,
      cacheKey,
      sessionId,
      signature,
    );

    request
      .then((clients) => {
        // Update the currently expanded UI without requiring another click.
        updateVisibleAdminManagerDetails(managerId, clients);
      })
      .catch((error) => {
        // Cached records remain visible if refreshing fails.
        if (!handleInvalidSessionError(error)) {
          console.warn(
            `[ClientDirectory] Background client refresh failed: ${managerId}`,
            error,
          );
        }
      });
  }

  function getExpandedAdminManagerIds() {
    const expandedIds = new Set();

    // Desktop expanded rows.
    const table = DataTableModule.getInstance(ADMIN_TABLE_ID);

    if (table) {
      table.rows().every(function () {
        const manager = this.data();

        if (manager && this.child.isShown()) {
          expandedIds.add(String(manager.managerId || ""));
        }
      });
    }

    // Mobile expanded cards.
    $(".table-details-mobile-stack-expanded:not(.d-none)").each(function () {
      const managerId = String(
        $(this).attr("data-admin-manager-details") || "",
      );

      if (managerId) {
        expandedIds.add(managerId);
      }
    });

    expandedIds.delete("");

    return [...expandedIds];
  }

  async function restoreExpandedAdminManagers(managerIds = []) {
    if (!initialized || !isAdmin || !managerIds.length) {
      return;
    }

    const table = DataTableModule.getInstance(ADMIN_TABLE_ID);

    for (const managerId of managerIds) {
      try {
        const clients = await loadAdminManagerDetails(managerId);

        if (!initialized || !isAdmin) {
          return;
        }

        // Restore desktop expansion.
        if (table) {
          table.rows().every(function () {
            const row = this;
            const manager = row.data();

            if (!manager || String(manager.managerId || "") !== managerId) {
              return;
            }

            if (!row.child.isShown()) {
              row.child(renderAdminManagerDetails(manager, clients)).show();
            }

            const $button = $(row.node())
              .find("[data-admin-client-toggle]")
              .filter(function () {
                return (
                  String($(this).attr("data-manager-id") || "") === managerId
                );
              });

            setAdminManagerToggleState($button, true);
          });
        }

        // Restore mobile expansion.
        const $card = $(".table-details-mobile-stack-card").filter(function () {
          return (
            String(
              $(this)
                .find("[data-admin-client-toggle]")
                .attr("data-manager-id") || "",
            ) === managerId
          );
        });

        if ($card.length) {
          const $details = $card.find(".table-details-mobile-stack-expanded");

          if ($details.length) {
            $details.removeClass("d-none");

            const manager = table
              ? table
                  .rows()
                  .data()
                  .toArray()
                  .find((item) => String(item.managerId || "") === managerId)
              : null;

            $details
              .find(".admin-mobile-client-results")
              .html(renderAdminMobileClientDetails(clients, manager));

            setAdminManagerToggleState(
              $card.find("[data-admin-client-toggle]"),
              true,
            );
          }
        }
      } catch (error) {
        console.warn(
          `[ClientDirectory] Unable to restore manager expansion: ${managerId}`,
          error,
        );
      }
    }
  }

  function updateVisibleAdminManagerDetails(managerId, clients) {
    if (!initialized || !isAdmin) {return;}

    const key = String(managerId || "");

    // Update an expanded desktop DataTables child row.
    const table = DataTableModule.getInstance(ADMIN_TABLE_ID);

    if (table) {
      table.rows().every(function () {
        const row = this;
        const manager = row.data();

        if (
          !manager ||
          String(manager.managerId || "") !== key ||
          !row.child.isShown()
        ) {
          return;
        }

        row.child(renderAdminManagerDetails(manager, clients)).show();
      });
    }

    // Update an expanded mobile manager card.
    const $details = $(".table-details-mobile-stack-expanded").filter(function () {
      return String($(this).attr("data-admin-manager-details") || "") === key;
    });

    const manager = table
      ? table
          .rows()
          .data()
          .toArray()
          .find((item) => String(item.managerId || "") === key)
      : null;

    if ($details.length && !$details.hasClass("d-none")) {
      $details
        .find(".admin-mobile-client-results")
        .html(renderAdminMobileClientDetails(clients, manager));
    }
  }

  function renderAdminManagerDetails(manager, clients = []) {
    const formatNumber = (value) =>
      (Number(value) || 0).toLocaleString("en-US", {
        maximumFractionDigits: 2,
      });

    const formatPercent = (value) => `${formatNumber(value)}%`;

    const clientRows = clients
      .map(
        (client) => `
          <tr>
            <td>
              <div
                class="font-weight-semibold client-action-name"
                role="button"
                tabindex="0"
                data-admin-client-details
                data-client-name="${escapeDirectoryHtml(client.name)}"
                data-manager-id="${escapeDirectoryHtml(manager.managerId)}"
                data-manager-name="${escapeDirectoryHtml(manager.managerName || "")}"
              >
                ${escapeDirectoryHtml(client.name)}
              </div>

              ${
                client.role
                  ? `<small>${escapeDirectoryHtml(client.role)}</small>`
                  : ""
              }
            </td>
            <td class="text-right">${formatNumber(client.projects)}</td>
            <td class="text-right">${formatNumber(client.hours)}</td>
            <td class="text-right">${formatNumber(client.paid)}</td>
            <td class="text-right">${formatNumber(client.owed)}</td>
            <td class="text-right">${formatPercent(client.collectionRate)}</td>
            <td class="text-right">${formatPercent(client.debtExposure)}</td>
          </tr>
        `,
      )
      .join("");

    return `
    <div class="admin-manager-detail-panel">
      <div class="admin-manager-detail-header">
        <div>
          <div class="admin-manager-detail-title">
            ${escapeDirectoryHtml(manager.managerName || manager.managerId)}
            <span class="admin-manager-detail-id">
              ${escapeDirectoryHtml(manager.managerId)}
            </span>
          </div>
          <div class="admin-manager-detail-subtitle">
            Client performance breakdown
          </div>
        </div>

        <span class="admin-client-count">
          <i class="fa fa-users mr-1"></i>
          ${formatNumber(manager.clientCount)} Clients
        </span>
      </div>

      <div class="admin-manager-detail-metrics">
        <div class="admin-detail-metric">
          <span>Projects</span>
          <strong>${formatNumber(manager.projectCount)}</strong>
        </div>
        <div class="admin-detail-metric">
          <span>Total Hours</span>
          <strong>${formatNumber(manager.hours)}</strong>
        </div>
        <div class="admin-detail-metric">
          <span>Paid Hours</span>
          <strong>${formatNumber(manager.paid)}</strong>
        </div>
        <div class="admin-detail-metric">
          <span>Owed Hours</span>
          <strong>${formatNumber(manager.owed)}</strong>
        </div>
        <div class="admin-detail-metric">
          <span>Collection</span>
          <strong>${formatPercent(manager.collectionRate)}</strong>
        </div>
        <div class="admin-detail-metric">
          <span>Debt Exposure</span>
          <strong>${formatPercent(manager.debtExposure)}</strong>
        </div>
      </div>

      <div class="admin-client-list-header">
        <div>
          <strong>Client Records</strong>
          <small>Individual client breakdown</small>
        </div>
      </div>

      ${
        clients.length
          ? `
            <div class="admin-client-table-wrapper">
              <table class="admin-client-table">
                <thead>
                  <tr>
                    <th>Client</th>
                    <th class="text-right">Projects</th>
                    <th class="text-right">Hours</th>
                    <th class="text-right">Paid</th>
                    <th class="text-right">Owed</th>
                    <th class="text-right">Collection</th>
                    <th class="text-right">Debt Exposure</th>
                  </tr>
                </thead>
                <tbody>${clientRows}</tbody>
              </table>
            </div>
          `
          : `
            <div class="admin-client-empty">
              <i class="fa fa-folder-open"></i>
              <strong>No client records yet</strong>
              <span>This manager doesn't have any clients in Client Analytics.</span>
            </div>
          `
      }
    </div>
  `;
  }

  function renderAdminMobileClientDetails(clients = [], manager = {}) {
    const formatNumber = (value) =>
      (Number(value) || 0).toLocaleString("en-US", {
        maximumFractionDigits: 2,
      });

    const formatPercent = (value) => `${formatNumber(value)}%`;

    if (!clients.length) {
      return `
      <div class="admin-client-empty">
        <i class="fa fa-folder-open"></i>
        <strong>No client records yet</strong>
        <span>This manager doesn't have any clients in Client Analytics.</span>
      </div>
    `;
    }

    return clients
      .map(
        (client) => `
    <div class="table-details-mobile-stack-card">
      <div class="admin-mobile-client-heading">
        <strong
          class="client-action-name"
          role="button"
          tabindex="0"
          data-admin-client-details
          data-client-name="${escapeDirectoryHtml(client.name)}"
          data-manager-id="${escapeDirectoryHtml(manager.managerId || "")}"
          data-manager-name="${escapeDirectoryHtml(manager.managerName || "")}"
        >
          ${escapeDirectoryHtml(client.name)}
        </strong>
        ${
          client.role
            ? `<small>${escapeDirectoryHtml(client.role)}</small>`
            : ""
        }
      </div>

      <div class="admin-mobile-client-metrics">
        <div>
          <span>Projects</span>
          <strong>${formatNumber(client.projects)}</strong>
        </div>
        <div>
          <span>Hours</span>
          <strong>${formatNumber(client.hours)}</strong>
        </div>
        <div>
          <span>Paid</span>
          <strong>${formatNumber(client.paid)}</strong>
        </div>
        <div>
          <span>Owed</span>
          <strong>${formatNumber(client.owed)}</strong>
        </div>
        <div>
          <span>Collection</span>
          <strong>${formatPercent(client.collectionRate)}</strong>
        </div>
        <div>
          <span>Debt Exposure</span>
          <strong>${formatPercent(client.debtExposure)}</strong>
        </div>
      </div>
    </div>
  `,
      )
      .join("");
  }

  function bindAdminDirectoryEvents() {
    $(document)
      .off("click.adminClientDirectory", "[data-admin-client-toggle]")
      .on(
        "click.adminClientDirectory",
        "[data-admin-client-toggle]",
        function (event) {
          event.preventDefault();

          const $button = $(this);
          const managerId = String(
            $button.attr("data-manager-id") || "",
          ).trim();

          const view = $button.attr("data-admin-view");

          if (!managerId) {return;}

          if (view === "desktop") {
            toggleAdminDesktopManager($button, managerId);
          } else if (view === "mobile") {
            toggleAdminMobileManager($button, managerId);
          }
        },
      );

    $(document)
      .off("click.adminClientDirectoryDetails", "[data-admin-client-details]")
      .on(
        "click.adminClientDirectoryDetails",
        "[data-admin-client-details]",
        handleAdminClientDetailsClick,
      );

    $(document)
      .off("keydown.adminClientDirectoryDetails", "[data-admin-client-details]")
      .on(
        "keydown.adminClientDirectoryDetails",
        "[data-admin-client-details]",
        function (event) {
          if (event.key !== "Enter" && event.key !== " ") {
            return;
          }

          event.preventDefault();
          handleAdminClientDetailsClick(event);
        },
      );
  }

  function handleAdminClientDetailsClick(event) {
    const trigger = event.target.closest("[data-admin-client-details]");

    if (!trigger) {
      return;
    }

    const clientName = trigger.dataset.clientName?.trim();
    const managerId = trigger.dataset.managerId?.trim();
    const managerName = trigger.dataset.managerName?.trim() || "";

    if (!clientName || !managerId) {
      AppUtils.showFeedback("Client or manager information is missing.", {
        target: "#client-directory-feedback",
        type: "warning",
      });
      return;
    }

    ProfilePopoverModule.openClientDetails(clientName, managerId, managerName);
  }

  async function toggleAdminDesktopManager($button, managerId) {
    const table = DataTableModule.getInstance(ADMIN_TABLE_ID);

    if (!table) {return;}

    const row = table.row($button.closest("tr"));
    const manager = row.data();

    if (!manager) {return;}

    if (row.child.isShown()) {
      row.child.hide();
      setAdminManagerToggleState($button, false);
      return;
    }

    row
      .child(
        `
    <div class="admin-manager-detail-panel">
      <span class="data-details-loading py-3">
        <div class="bar-loader"> <span></span> <span></span> <span></span> </div>
        <span>Loading client records<span class="loading-dots"></span></span>
      </span>
    </div>
  `,
      )
      .show();

    setAdminManagerToggleState($button, true);

    try {
      const clients = await loadAdminManagerDetails(managerId);

      if (!initialized || !row.child.isShown()) {return;}

      row.child(renderAdminManagerDetails(manager, clients)).show();
    } catch (error) {
      if (!initialized || !row.child.isShown()) {return;}

      row
        .child(
          `
      <div class="admin-client-error">
        <i class="fa fa-exclamation-circle mr-2"></i>
        <div>
          <strong>Unable to load client records</strong>
          <div class="small mt-1">
            ${escapeDirectoryHtml(error?.message || "Please try again.")}
          </div>
        </div>
      </div>
    `,
        )
        .show();

      if (!handleInvalidSessionError(error)) {
        console.error("[ClientDirectory] Manager details error:", error);
      }
    }
  }

  async function toggleAdminMobileManager($button, managerId) {
    const $card = $button.closest(".table-details-mobile-stack-card");
    const $details = $card.find(".table-details-mobile-stack-expanded");

    if (!$details.length) {return;}

    if (!$details.hasClass("d-none")) {
      $details.addClass("d-none");
      setAdminManagerToggleState($button, false);
      return;
    }

    $details.removeClass("d-none");

    const $results = $details.find(".admin-mobile-client-results");

    $results.html(`
    <span class="data-details-loading py-3">
      <div class="bar-loader"> <span></span> <span></span> <span></span> </div>
      <span>Loading client records<span class="loading-dots"></span></span>
    </span>
  `);

    setAdminManagerToggleState($button, true);

    try {
      const clients = await loadAdminManagerDetails(managerId);

      if (!initialized || !$details.length || $details.hasClass("d-none")) {
        return;
      }

      const table = DataTableModule.getInstance(ADMIN_TABLE_ID);

      const manager = table
        ? table
            .rows()
            .data()
            .toArray()
            .find((item) => String(item.managerId || "") === String(managerId))
        : null;

      $results.html(renderAdminMobileClientDetails(clients, manager));
    } catch (error) {
      if (!initialized || $details.hasClass("d-none")) {return;}

      $results.html(`
      <div class="admin-mobile-error">
        <i class="fa fa-exclamation-circle mr-2"></i>
        <div>
          <strong>Unable to load client records</strong>
          <small>${escapeDirectoryHtml(error?.message || "Please try again.")}</small>
        </div>
      </div>
    `);

      if (!handleInvalidSessionError(error)) {
        console.error("[ClientDirectory] Mobile manager details error:", error);
      }
    }
  }

  function setAdminManagerToggleState($button, expanded) {
    $button.attr("aria-expanded", expanded ? "true" : "false");

    $button
      .find("i")
      .toggleClass("fa-chevron-down", !expanded)
      .toggleClass("fa-chevron-up", expanded);
  }

  return {
    init,
    destroy,
    refreshClientDirectory,
    canManageClients,
  };
})();

export { ClientDirectory };
