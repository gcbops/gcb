import {
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { GcbAuthModule } from "../auth/auth";
import { AuthorizationUIModule } from "../auth/authorization-ui";
import { DataTableModule } from "../components/data-table";
import { TableModule } from "../tables/tables";
import { AppUtils } from "../utils/utils";
import { ProjectRankings } from "./project-rankings";
import { TableClientSelector } from "../tables/client-selector.js";

const ProjectDirectory = (() => {
  let initialized = false;

  const TABLE_ID = "#projectsTable";
  const TABLE_TITLE = "Project Directory";
  const CACHE_KEY = "allProjects";

  const ADMIN_TABLE_ID = "#adminProjectsManagersTable";
  const ADMIN_CACHE_KEY = "adminProjectDirectory";

  const adminProjectDetailsCache = new Map();
  const pendingAdminProjectDetails = new Map();

  const PROJECT_DIRECTORY_CACHE_EXPIRY = 30000;

  let projectDirectoryInitialLoad = true;
  let projectDirectoryRequestVersion = 0;
  let projectDirectoryLatestDraw = -1;
  let projectDirectoryLatestCacheIdentity = null;
  let forceProjectDirectoryRefresh = false;

  const ADMIN_PROJECT_DIRECTORY_CACHE_EXPIRY = 30000;

  let adminProjectDirectoryInitialLoad = true;
  let adminProjectDirectoryRequestVersion = 0;
  let adminProjectDirectoryLatestDraw = -1;
  let adminProjectDirectoryLatestCacheIdentity = null;
  let forceAdminProjectDirectoryRefresh = false;

  const expandedAdminProjectManagers = new Set();
  const failedAdminProjectManagerIds = new Set();

  function init() {
    if (initialized) {
      return;
    }

    initialized = true;

    bindEvents();

    const isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    if (isAdmin) {
      loadAdminProjectDirectory();
      return;
    }

    ProjectRankings.renderSummary();
    loadProjectDirectory();
    TableClientSelector.init();
  }

  function destroy() {
    if (!initialized) {
      return;
    }

    initialized = false;

    projectDirectoryRequestVersion++;
    projectDirectoryInitialLoad = true;
    projectDirectoryLatestDraw = -1;
    projectDirectoryLatestCacheIdentity = null;
    forceProjectDirectoryRefresh = false;

    TableModule.destroyMobileStackControls(ADMIN_TABLE_ID);

    adminProjectDirectoryRequestVersion++;
    adminProjectDirectoryInitialLoad = true;
    adminProjectDirectoryLatestDraw = -1;
    adminProjectDirectoryLatestCacheIdentity = null;
    forceAdminProjectDirectoryRefresh = false;

    failedAdminProjectManagerIds.clear();
    expandedAdminProjectManagers.clear();

    $(document).off(".projectDirectory");

    TableModule.destroyMobileStackControls(TABLE_ID);

    DataTableModule.destroy(TABLE_ID);
    DataTableModule.destroy(ADMIN_TABLE_ID);

    AppUtils.destroyQuickSearch("managerProjectDirectoryQuickSearch");
    AppUtils.destroyQuickSearch("adminProjectDirectoryQuickSearch");
  }

  function loadProjectDirectory() {
    projectDirectoryInitialLoad = true;
    projectDirectoryLatestDraw = -1;
    projectDirectoryLatestCacheIdentity = null;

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
        ordering: true,
        orderMulti: false,
        deferRender: true,
        scrollCollapse: true,

        paging: true,
        pageLength: 10,
        lengthChange: false,

        order: [[1, "asc"]],

        layout: {
          topStart: ["info"],
          topEnd: ["search", "paging"],
          bottomStart: null,
          bottomEnd: null,
        },

        columns: [
          {
            data: null,
            searchable: false,
            orderable: false,
            className: "text-center text-muted fw-bold",
            render: (data, type, row, meta) => {
              if (type !== "display") {
                return "";
              }

              const start = Number(meta.settings._iDisplayStart) || 0;

              return start + meta.row + 1;
            },
          },
          {
            data: 0,
          },
          {
            data: 4,
          },
          {
            data: 1,
            className: "text-center",
          },
          {
            data: 2,
            className: "text-center",
            render: (value, type) =>
              type === "display" ? renderStatusBadge(value) : value,
          },
          {
            data: 3,
            className: "text-center",
            render: (value, type) =>
              type === "display" ? renderStatusBadge(value) : value,
          },
          {
            data: 5,
            className: "text-center",
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: "getProjects",
            args: [context.sessionId, context.signature, context.request],
            staleCheck: true,
            onSuccess: done,
            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: PROJECT_DIRECTORY_CACHE_EXPIRY,
          backgroundRefresh: true,

          getKey: async (dtRequest) => {
            const requestVersion = projectDirectoryRequestVersion;

            const [sessionId, signature] = await GcbAuthModule.getAuthArgs();

            if (
              !initialized ||
              requestVersion !== projectDirectoryRequestVersion
            ) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            const cacheIdentity = DataTableModule.createCacheIdentity(
              CACHE_KEY,
              [sessionId, signature],
              {
                start: request.start,
                length: request.length,
                search: request.search,
                orderColumn: request.orderColumn,
                orderDirection: request.orderDirection,
              },
            );

            if (request.draw >= projectDirectoryLatestDraw) {
              projectDirectoryLatestDraw = request.draw;
              projectDirectoryLatestCacheIdentity = cacheIdentity;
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
            context.requestVersion === projectDirectoryRequestVersion &&
            context.request.draw === projectDirectoryLatestDraw &&
            context.cacheIdentity === projectDirectoryLatestCacheIdentity,

          shouldBypassCache: () => {
            const shouldBypass = forceProjectDirectoryRefresh;
            forceProjectDirectoryRefresh = false;

            return shouldBypass;
          },

          onCacheMiss: (context) => {
            if (!context) {
              return;
            }

            const table = DataTableModule.getInstance(TABLE_ID);
            const hasExistingRows = table && table.rows().any();

            if (!hasExistingRows && projectDirectoryInitialLoad) {
              DataTableModule.showLoaderDelayed(TABLE_ID, {
                delay: 3000,
                message: "Loading projects...",
                mobileContainerId: "#project-directory-mobile",
              });
            }
          },

          onCachedData: (response) => {
            applyProjectDirectoryResponse(response);
          },

          onFreshData: (response) => {
            applyProjectDirectoryResponse(response);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            DataTableModule.clearLoaderDelay(
              TABLE_ID,
              "#project-directory-mobile",
            );

            projectDirectoryInitialLoad = false;

            if (!handleInvalidSessionError(error)) {
              const message = error?.message || "Unable to load projects.";

              console.error(message, error);
              TableModule.showRegularTableError(TABLE_ID, message);
              AppUtils.errorDataMobileLoader(
                message,
                "#project-directory-mobile",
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
          icon: "pe-7s-folder",
          title: "No projects found",
          message: "No projects match your search.",
        },

        initialState: {
          icon: "pe-7s-folder",
          title: "Project directory",
          message: "Your project records will appear here once available.",
        },
      },
    });

    // Mobile stack controls
    TableModule.initMobileStackControls({
      tableId: TABLE_ID,
      containerId: "#project-directory-mobile",

      searchable: true,
      sortable: true,
      pagination: true,

      pageSizes: [10, 20, 50],

      sortColumns: [
        { column: 1, label: "Project" },
        { column: 2, label: "Client" },
        { column: 3, label: "Hours" },
        { column: 4, label: "Active This Year" },
        { column: 5, label: "Active This Month" },
        { column: 6, label: "Started Date" },
      ],

      defaultSortColumn: 1,
      defaultSortDirection: "asc",

      onRender: (rows) => renderProjectMobileStack(rows),
    });

    AppUtils.initQuickSearch({
      tableId: TABLE_ID,
      mobileContainerId: "#project-directory-mobile",
      namespace: "managerProjectDirectoryQuickSearch",
      debug: false,
      position: "center",
      duration: 1000,
    });
  }

  function applyProjectDirectoryResponse(response) {
    if (!response || !Array.isArray(response.data)) {
      return;
    }

    DataTableModule.clearLoaderDelay(TABLE_ID, "#project-directory-mobile");

    projectDirectoryInitialLoad = false;
  }

  function renderProjectMobileStack(rows = []) {
    const $container = $("#project-directory-mobile");

    if (!$container.length) {
      return;
    }

    if (!rows.length) {
      $container.html(`
        <div class="admin-client-empty">
          <i class="fa fa-folder-open"></i>
          <strong>No projects found</strong>
          <span>There are currently no project records to display.</span>
        </div>
      `);

      return;
    }

    const formatNumber = (value) =>
      (Number(value) || 0).toLocaleString("en-US", {
        maximumFractionDigits: 2,
      });

    const cards = rows.map((project, index) => {
      const projectName = String(project?.[0] ?? "").trim();
      const hours = project?.[1];
      const activeYear = project?.[2];
      const activeMonth = project?.[3];
      const clientName = project?.[4];
      const startedDate = project?.[5];

      return `
        <div class="table-details-mobile-stack-card">

          <div class="table-details-mobile-stack-heading">
            <div class="table-details-mobile-stack-identity">
              <strong>
                ${AppUtils.escapeHtml(projectName || "Untitled Project")}
              </strong>

              <small>
                ${AppUtils.escapeHtml(clientName || "Unassigned Client")}
              </small>
            </div>

            <span class="badge bg-light text-muted">
              #${index + 1}
            </span>
          </div>

          <div class="table-details-mobile-stack-summary">

            <div>
              <span>Hours</span>
              <strong>${formatNumber(hours)}</strong>
            </div>

            <div>
              <span>Active Year</span>
              <strong>${renderStatusBadge(activeYear)}</strong>
            </div>

            <div>
              <span>Active Month</span>
              <strong>${renderStatusBadge(activeMonth)}</strong>
            </div>

          </div>

          <div class="table-details-mobile-stack-details">

            <div class="d-flex align-items-center justify-content-between">
              <span class="text-muted font-size-xs">Started Date</span>

              <strong class="font-size-sm">
                ${AppUtils.escapeHtml(startedDate || "—")}
              </strong>
            </div>

          </div>

        </div>
      `;
    });

    $container.html(cards.join(""));
  }

  function renderStatusBadge(value) {
    const normalized = String(value ?? "")
      .trim()
      .toLowerCase();

    if (normalized === "yes" || normalized === "true") {
      return `
      <span class="badge bg-success-subtle text-success">
        Yes
      </span>
    `;
    }

    if (normalized === "no" || normalized === "false") {
      return `
      <span class="badge bg-secondary-subtle text-secondary">
        No
      </span>
    `;
    }

    return `
    <span class="badge bg-light text-muted">
      ${AppUtils.escapeHtml(value || "—")}
    </span>
  `;
  }

  function refreshProjectDirectory(button) {
    const loading = AppUtils.setButtonLoading(button, false, true);

    AppUtils.cacheClear(CACHE_KEY);
    AppUtils.cacheClear(ADMIN_CACHE_KEY);

    adminProjectDetailsCache.clear();

    const isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    if (isAdmin) {
      // Clear cached details for all managers.
      adminProjectDetailsCache.clear();

      $(`${ADMIN_TABLE_ID} tbody [data-admin-client-toggle]`).each(
        function () {
          const managerId = this.dataset.managerId;

          if (managerId) {
            AppUtils.cacheClear(`adminProjectDetails_${managerId}`);
          }
        },
      );

      expandedAdminProjectManagers.clear();

      const table = DataTableModule.getInstance(ADMIN_TABLE_ID);

      if (!table) {
        loadAdminProjectDirectory();
        loading.restore();
        return;
      }

      forceAdminProjectDirectoryRefresh = true;

      table.ajax.reload(() => {
        AppUtils.showDashboardToast(
          "Project directory refreshed successfully.",
          "success",
        );

        loading.restore();
      }, false);

      return;
    }

    const table = DataTableModule.getInstance(TABLE_ID);

    if (!table) {
      loadProjectDirectory();
      loading.restore();
      return;
    }

    forceProjectDirectoryRefresh = true;

    table.ajax.reload(() => {
      AppUtils.showDashboardToast(
        "Projects refreshed successfully.",
        "success",
      );

      loading.restore();
    }, false);
  }

  function bindEvents() {
    /*
     * Add Project
     */
    $(document)
      .off("click.projectDirectory", '[data-client-action="add-project"]')
      .on(
        "click.projectDirectory",
        '[data-client-action="add-project"]',
        function () {
          AppUtils.confirmAction(
            "addProjectDirectory",
            "Add Initial Hours?",
            "To register a new project, you must first assign its initial baseline hours. Do you want to proceed?",
            handleAddProjectClick,
          );
        },
      );

    /*
     * Refresh Project Directory
     */
    $(document)
      .off("click.projectDirectory", '[data-client-action="sync"]')
      .on("click.projectDirectory", '[data-client-action="sync"]', function () {
        const button = this;

        AppUtils.confirmAction(
          "refreshProjectDirectory",
          "Refresh Project Directory?",
          "This will pull the latest spreadsheet logging updates and sync the directory records. Proceed?",
          () => {
            refreshProjectDirectory(button);
          },
        );
      });

    $(document)
      .off("click.projectDirectory", "[data-admin-client-toggle]")
      .on(
        "click.projectDirectory",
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
  }

  function handleAddProjectClick() {
    AppUtils.toggleDrawer("#drawerManualAdd", {
      contentClass: "drawer-grid-5",
    });

    $("#taskForm .form-group").first().removeClass("element-hidden");
  }

  // admin
  
  function loadAdminProjectDirectory() {
    adminProjectDirectoryInitialLoad = true;
    adminProjectDirectoryLatestDraw = -1;
    adminProjectDirectoryLatestCacheIdentity = null;

    TableModule.destroyMobileStackControls(ADMIN_TABLE_ID);
    DataTableModule.destroy(ADMIN_TABLE_ID);

    DataTableModule.init({
      title: "Manager Projects",
      tableId: ADMIN_TABLE_ID,
      debug: false,

      options: {
        serverSide: true,
        processing: true,
        searching: true,
        searchDelay: 350,
        ordering: true,
        orderMulti: false,
        deferRender: true,
        scrollCollapse: true,

        paging: true,
        pageLength: 10,
        lengthChange: false,

        order: [[0, "asc"]],

        layout: {
          topStart: ["info"],
          topEnd: ["search", "paging"],
          bottomStart: null,
          bottomEnd: null,
        },

        columns: [
          {
            data: "managerName",
            render: (value, type, manager) => {
              if (type !== "display") {
                return value || "";
              }

              return `
                <div class="fw-bold">
                  ${AppUtils.escapeHtml(value || "—")}
                </div>
                <div class="text-muted font-size-xs">
                  ${AppUtils.escapeHtml(manager.managerId || "")}
                </div>
              `;
            },
          },
          {
            data: "totalProjects",
            className: "text-center",
          },
          {
            data: "activeYear",
            className: "text-center",
          },
          {
            data: "activeMonth",
            className: "text-center",
          },
          {
            data: "totalHours",
            className: "text-center",
            render: (value, type) =>
              type === "display"
                ? Number(value || 0).toLocaleString(undefined, {
                    maximumFractionDigits: 2,
                  })
                : value,
          },
          {
            data: null,
            searchable: false,
            orderable: false,
            className: "text-center",
            render: (data, type, manager) => {
              if (type !== "display") {
                return "";
              }

              return `
                <button
                  type="button"
                  class="btn btn-sm btn-light"
                  data-admin-client-toggle
                  data-admin-view="desktop"
                  data-manager-id="${AppUtils.escapeHtml(manager.managerId || "")}"
                  aria-expanded="false"
                  title="View projects"
                >
                  <i class="fa fa-chevron-down"></i>
                </button>
              `;
            },
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: "getAdminProjectDirectoryData",
            args: [context.sessionId, context.signature, context.request],
            staleCheck: true,
            onSuccess: done,
            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: ADMIN_PROJECT_DIRECTORY_CACHE_EXPIRY,
          backgroundRefresh: true,

          getKey: async (dtRequest) => {
            const requestVersion = adminProjectDirectoryRequestVersion;

            const [sessionId, signature] = await GcbAuthModule.getAuthArgs();

            if (
              !initialized ||
              requestVersion !== adminProjectDirectoryRequestVersion
            ) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            const cacheIdentity = DataTableModule.createCacheIdentity(
              ADMIN_CACHE_KEY,
              [sessionId, signature],
              {
                start: request.start,
                length: request.length,
                search: request.search,
                orderColumn: request.orderColumn,
                orderDirection: request.orderDirection,
              },
            );

            if (request.draw >= adminProjectDirectoryLatestDraw) {
              adminProjectDirectoryLatestDraw = request.draw;
              adminProjectDirectoryLatestCacheIdentity = cacheIdentity;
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
            context.requestVersion === adminProjectDirectoryRequestVersion &&
            context.request.draw === adminProjectDirectoryLatestDraw &&
            context.cacheIdentity === adminProjectDirectoryLatestCacheIdentity,

          shouldBypassCache: () => {
            const shouldBypass = forceAdminProjectDirectoryRefresh;
            forceAdminProjectDirectoryRefresh = false;

            return shouldBypass;
          },

          onCacheMiss: () => {
            if (adminProjectDirectoryInitialLoad) {
              const table = DataTableModule.getInstance(ADMIN_TABLE_ID);
              const hasRows = table && table.rows().any();

              if (!hasRows) {
                DataTableModule.showLoaderDelayed(ADMIN_TABLE_ID, {
                  delay: 3000,
                  message: "Loading manager projects...",
                  mobileContainerId: "#admin-project-directory-mobile",
                });
              }
            }
          },

          onCachedData: (response) => {
            applyAdminProjectDirectoryResponse(response);
          },

          onFreshData: (response) => {
            applyAdminProjectDirectoryResponse(response);
          },

          onError: (error, context, request, isBackground) => {
            if (isBackground) {
              return;
            }

            DataTableModule.clearLoaderDelay(
              ADMIN_TABLE_ID,
              "#admin-project-directory-mobile",
            );

            adminProjectDirectoryInitialLoad = false;

            if (!handleInvalidSessionError(error)) {
              const message =
                error?.message || "Unable to load manager projects.";

              console.error(message, error);
              TableModule.showRegularTableError(ADMIN_TABLE_ID, message);
              AppUtils.errorDataMobileLoader(
                message,
                "#admin-project-directory-mobile",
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
          icon: "pe-7s-folder",
          title: "No manager projects found",
          message: "No manager projects match your search.",
        },

        initialState: {
          icon: "pe-7s-folder",
          title: "Manager projects",
          message:
            "Projects across your managers will appear here once available.",
        },

        drawCallback: function () {
          const table = this.api();

          table.rows({ page: "current" }).every(function () {
            const manager = this.data();
            const managerId = String(manager?.managerId || "");

            if (!managerId || !expandedAdminProjectManagers.has(managerId)) {
              return;
            }

            const $button = $(this.node()).find(
              '[data-admin-client-toggle][data-admin-view="desktop"]',
            );

            if ($button.length) {
              const row = table.row(this.node());

              if (row.child.isShown()) {
                setProjectManagerToggleState($button, true);
                return;
              }

              toggleAdminDesktopManager($button, managerId);
            }
          });
        },
      },
    });

    TableModule.initMobileStackControls({
      tableId: ADMIN_TABLE_ID,
      containerId: "#admin-project-directory-mobile",

      searchable: true,
      sortable: true,
      pagination: true,

      pageSizes: [10, 20, 50],

      sortColumns: [
        { column: 0, label: "Manager" },
        { column: 1, label: "Total Projects" },
        { column: 2, label: "Active This Year" },
        { column: 3, label: "Active This Month" },
        { column: 4, label: "Total Hours" },
      ],

      defaultSortColumn: 0,
      defaultSortDirection: "asc",

      onRender: (rows) => renderAdminProjectMobileStack(rows),
    });

    AppUtils.initQuickSearch({
      tableId: ADMIN_TABLE_ID,
      mobileContainerId: "#admin-project-directory-mobile",
      namespace: "adminProjectDirectoryQuickSearch",
      debug: false,
      position: "center",
      duration: 1000,
    });
  }

  function renderAdminManagerProjectPanel(manager, projects = []) {
    const formatNumber = (value) =>
      (Number(value) || 0).toLocaleString("en-US", {
        maximumFractionDigits: 2,
      });

    const projectRows = projects
      .map((project, index) => {
        const projectName = String(project?.[0] ?? "");
        const hours = project?.[1];
        const activeYear = project?.[2];
        const activeMonth = project?.[3];
        const clientName = project?.[4];
        const startedDate = project?.[5];

        return `
        <tr>
          <td class="text-center">${index + 1}</td>
          <td>
            <strong>${AppUtils.escapeHtml(projectName)}</strong>
          </td>
          <td>${AppUtils.escapeHtml(clientName)}</td>
          <td class="text-end">${formatNumber(hours)}</td>
          <td class="text-center">${renderStatusBadge(activeYear)}</td>
          <td class="text-center">${renderStatusBadge(activeMonth)}</td>
          <td class="text-center">
            ${AppUtils.escapeHtml(startedDate)}
          </td>
        </tr>
      `;
      })
      .join("");

    return `
    <div class="admin-manager-detail-panel">

      <div class="admin-manager-detail-header">
        <div>
          <div class="admin-manager-detail-title">
            ${AppUtils.escapeHtml(manager.managerName || manager.managerId)}
            <span class="admin-manager-detail-id">
              ${AppUtils.escapeHtml(manager.managerId)}
            </span>
          </div>

          <div class="admin-manager-detail-subtitle">
            Project directory and activity breakdown
          </div>
        </div>

        <span class="admin-client-count">
          <i class="fa fa-folder-open me-1"></i>
          ${formatNumber(manager.totalProjects)} Projects
        </span>
      </div>

      <div class="admin-manager-detail-metrics">

        <div class="admin-detail-metric">
          <span>Total Projects</span>
          <strong>${formatNumber(manager.totalProjects)}</strong>
        </div>

        <div class="admin-detail-metric">
          <span>Total Hours</span>
          <strong>${formatNumber(manager.totalHours)}</strong>
        </div>

        <div class="admin-detail-metric">
          <span>Active This Year</span>
          <strong>
            ${formatNumber(
              projects.filter((project) => {
                const value = String(project?.[2] ?? "")
                  .trim()
                  .toLowerCase();

                return value === "yes" || value === "true";
              }).length,
            )}
          </strong>
        </div>

        <div class="admin-detail-metric">
          <span>Active This Month</span>
          <strong>
            ${formatNumber(
              projects.filter((project) => {
                const value = String(project?.[3] ?? "")
                  .trim()
                  .toLowerCase();

                return value === "yes" || value === "true";
              }).length,
            )}
          </strong>
        </div>

        <div class="admin-detail-metric">
          <span>New Projects This Year</span>
          <strong>
            ${formatNumber(
              projects.filter((project) => {
                const startedDate = project?.[5];

                if (!startedDate) {
                  return false;
                }

                const date =
                  startedDate instanceof Date ? startedDate : new Date(startedDate);

                return (
                  !isNaN(date.getTime()) &&
                  date.getFullYear() === new Date().getFullYear()
                );
              }).length,
            )}
          </strong>
        </div>

      </div>

      <div class="admin-client-list-header">
        <div>
          <strong>Project Records</strong>
          <small>Individual project breakdown</small>
        </div>
      </div>

      ${
        projects.length
          ? `
            <div class="admin-client-table-wrapper">
              <table class="admin-client-table">
                <thead>
                  <tr>
                    <th class="text-center">#</th>
                    <th>Project</th>
                    <th>Client</th>
                    <th class="text-end">Hours</th>
                    <th class="text-center">Active Year</th>
                    <th class="text-center">Active Month</th>
                    <th class="text-center">Started Date</th>
                  </tr>
                </thead>

                <tbody>
                  ${projectRows}
                </tbody>
              </table>
            </div>
          `
          : `
            <div class="admin-client-empty">
              <i class="fa fa-folder-open"></i>
              <strong>No project records yet</strong>
              <span>This manager doesn't have any registered projects.</span>
            </div>
          `
      }

    </div>
  `;
  }

  function renderAdminProjectErrors(errors) {
    const container = $("#adminProjectDirectoryErrors");

    container.empty();

    if (!errors.length) {
      return;
    }

    const messages = errors
      .map((error) => {
        return `
        <li>
          <strong>
            ${AppUtils.escapeHtml(error.managerName || error.managerId)}
          </strong>:
          ${AppUtils.escapeHtml(error.message || "Unable to load manager data.")}
        </li>
      `;
      })
      .join("");

    container.html(`
    <div class="alert alert-warning mb-0">
      <div class="fw-bold mb-1">
        Some manager project data could not be loaded.
      </div>
      <ul class="mb-0">
        ${messages}
      </ul>
    </div>
  `);
  }

  function applyAdminProjectDirectoryResponse(response) {
    if (!response || !Array.isArray(response.data)) {
      return;
    }

    const summary = response.summary || {};

    $("#admin-project-total-count").text(
      Number(summary.totalProjects || 0).toLocaleString(),
    );

    $("#admin-project-active-year-count").text(
      Number(summary.activeYear || 0).toLocaleString(),
    );

    $("#admin-project-active-month-count").text(
      Number(summary.activeMonth || 0).toLocaleString(),
    );

    $("#admin-project-total-hours").text(
      Number(summary.totalHours || 0).toLocaleString(undefined, {
        maximumFractionDigits: 2,
      }),
    );

    const errors = Array.isArray(response.errors) ? response.errors : [];

    failedAdminProjectManagerIds.clear();

    errors.forEach((error) => {
      if (error.managerId) {
        failedAdminProjectManagerIds.add(String(error.managerId));
      }
    });

    renderAdminProjectErrors(errors);

    DataTableModule.clearLoaderDelay(
      ADMIN_TABLE_ID,
      "#admin-project-directory-mobile",
    );

    adminProjectDirectoryInitialLoad = false;
  }
  
  function renderAdminProjectMobileStack(rows = []) {
    const $container = $("#admin-project-directory-mobile");

    if (!$container.length) {
      return;
    }

    if (!rows.length) {
      $container.html(`
        <div class="admin-client-empty">
          <i class="fa fa-folder-open"></i>
          <strong>No manager records found</strong>
          <span>There are no matching project records.</span>
        </div>
      `);

      return;
    }

    const formatNumber = (value) =>
      (Number(value) || 0).toLocaleString("en-US", {
        maximumFractionDigits: 2,
      });

    $container.html(
      rows
        .map((manager) => {
          const managerId = String(manager.managerId || "");
          const managerName = String(manager.managerName || "—");

          const failed = failedAdminProjectManagerIds.has(managerId);

          return `
            <div
              class="table-details-mobile-stack-card"
              data-manager-id="${AppUtils.escapeHtml(managerId)}"
            >

              <div class="table-details-mobile-stack-heading">

                <div class="table-details-mobile-stack-identity">
                  <strong>
                    ${AppUtils.escapeHtml(managerName)}
                  </strong>

                  <small>
                    ${AppUtils.escapeHtml(managerId)}
                  </small>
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
                        class="btn btn-sm btn-light"
                        data-admin-client-toggle
                        data-admin-view="mobile"
                        data-manager-id="${AppUtils.escapeHtml(managerId)}"
                        aria-expanded="false"
                        title="View projects"
                      >
                        <i class="fa fa-chevron-down"></i>
                      </button>
                    `
                }

              </div>

              <div class="table-details-mobile-stack-summary">
                <div class="admin-mobile-client-metrics">

                  <div>
                    <span>Total Projects</span>
                    <strong>${formatNumber(manager.totalProjects)}</strong>
                  </div>

                  <div>
                    <span>Total Hours</span>
                    <strong>${formatNumber(manager.totalHours)}</strong>
                  </div>

                  <div>
                    <span>Active This Year</span>
                    <strong>${formatNumber(manager.activeYear)}</strong>
                  </div>

                  <div>
                    <span>Active This Month</span>
                    <strong>${formatNumber(manager.activeMonth)}</strong>
                  </div>

                </div>
              </div>

              <div class="table-details-mobile-stack-expanded d-none">
                <div class="admin-mobile-client-results"></div>
              </div>

            </div>
          `;
        })
        .join(""),
    );

    // Restore previously expanded managers.
    rows.forEach((manager) => {
      const managerId = String(manager?.managerId || "");

      if (!managerId || !expandedAdminProjectManagers.has(managerId)) {
        return;
      }

      const $card = $container
        .find(".table-details-mobile-stack-card")
        .filter(function () {
          return String($(this).attr("data-manager-id") || "") === managerId;
        });

      const $button = $card.find(
        '[data-admin-client-toggle][data-admin-view="mobile"]',
      );

      const $details = $card.find(".table-details-mobile-stack-expanded");

      if (!$button.length || !$details.length) {
        return;
      }

      const $results = $details.find(".admin-mobile-client-results");

      if (!$results.children().length) {
        // Still collapsed, so the toggle function can expand and load it.
        toggleAdminMobileManager($button, managerId);
      } else {
        // Details are already loaded; simply restore the expanded state.
        $details.removeClass("d-none");
        setProjectManagerToggleState($button, true);
      }
    });
  }

  async function loadAdminManagerDetails(managerId) {
    const cached = adminProjectDetailsCache.get(managerId);

    if (cached) {
      return cached;
    }

    const pending = pendingAdminProjectDetails.get(managerId);

    if (pending) {
      return pending;
    }

    const requestPromise = (async () => {
      const [sessionId, signature] = await GcbAuthModule.getAuthArgs();

      return new Promise((resolve, reject) => {
        AppUtils.cachedGScriptCall(
          `adminProjectDetails_${managerId}`,
          "getAdminManagerProjectDetails",
          [sessionId, signature, managerId],
          (response) => {
            if (!response || !Array.isArray(response.projects)) {
              reject(new Error("Unable to load manager projects."));
              return;
            }

            adminProjectDetailsCache.set(managerId, response.projects);

            resolve(response.projects);
          },
          false,
          false,
        );
      });
    })();

    pendingAdminProjectDetails.set(managerId, requestPromise);

    try {
      return await requestPromise;
    } finally {
      if (pendingAdminProjectDetails.get(managerId) === requestPromise) {
        pendingAdminProjectDetails.delete(managerId);
      }
    }
  }

  function setProjectManagerToggleState($button, expanded) {
    $button.attr("aria-expanded", expanded ? "true" : "false");

    $button.find("i").toggleClass("fa-chevron-down", !expanded);
    $button.find("i").toggleClass("fa-chevron-up", expanded);
  }

  async function toggleAdminDesktopManager($button, managerId) {
    const table = DataTableModule.getInstance(ADMIN_TABLE_ID);

    if (!table) {return;}

    const row = table.row($button.closest("tr"));
    const manager = row.data();

    if (!manager) {return;}

    if (row.child.isShown()) {
      row.child.hide();
      setProjectManagerToggleState($button, false);
      expandedAdminProjectManagers.delete(managerId);
      return;
    }

    setProjectManagerToggleState($button, true);
    expandedAdminProjectManagers.add(managerId);

    row
      .child(
        `
    <div class="admin-manager-detail-panel p-3">
      <span class="data-details-loading py-3">
        <div class="bar-loader"> <span></span> <span></span> <span></span> </div>
        <span>Loading client records<span class="loading-dots"></span></span>
      </span>
    </div>
  `,
      )
      .show();

    try {
      const projects = await loadAdminManagerDetails(managerId);

      if (
        !DataTableModule.getInstance(ADMIN_TABLE_ID) ||
        !row.child.isShown()
      ) {
        return;
      }

      row.child(renderAdminManagerProjectPanel(manager, projects)).show();
    } catch (error) {
      if (!row.child.isShown()) {return;}

      row
        .child(
          `
      <div class="admin-manager-detail-panel p-3">
        <div class="alert alert-danger mb-0">
          ${AppUtils.escapeHtml(
            error?.message || "Unable to load project records.",
          )}
        </div>
      </div>
    `,
        )
        .show();
    }
  }

  async function toggleAdminMobileManager($button, managerId) {
    const $card = $button.closest(".table-details-mobile-stack-card");
    const $details = $card.find(".table-details-mobile-stack-expanded");

    if (!$card.length || !$details.length) {return;}

    if (!$details.hasClass("d-none")) {
      $details.addClass("d-none");
      setProjectManagerToggleState($button, false);
      expandedAdminProjectManagers.delete(managerId);
      return;
    }

    $details.removeClass("d-none");
    setProjectManagerToggleState($button, true);
    expandedAdminProjectManagers.add(managerId);

    const $results = $details.find(".admin-mobile-client-results");

    $results.html(`
    <span class="data-details-loading py-3">
      <div class="bar-loader"> <span></span> <span></span> <span></span> </div>
      <span>Loading project records<span class="loading-dots"></span></span>
    </span>
  `);

    try {
      const projects = await loadAdminManagerDetails(managerId);

      if (
        !DataTableModule.getInstance(ADMIN_TABLE_ID) ||
        !$details.length ||
        $details.hasClass("d-none")
      ) {
        return;
      }

      $results.html(renderAdminMobileProjectDetails(projects));
    } catch (error) {
      if ($details.hasClass("d-none")) {return;}

      $results.html(`
      <div class="alert alert-danger mb-0">
        ${AppUtils.escapeHtml(
          error?.message || "Unable to load project records.",
        )}
      </div>
    `);
    }
  }

  function renderAdminMobileProjectDetails(projects = []) {
    if (!projects.length) {
      return `
      <div class="text-center text-muted py-3">
        No project records found.
      </div>
    `;
    }

    const currentYear = new Date().getFullYear();

    const newProjectsThisYear = projects.filter((project) => {
      const startedDate = project?.[5];

      if (!startedDate) {
        return false;
      }

      // Server returns Started Date as MM/dd/yyyy.
      const parts = String(startedDate).split("/");

      if (parts.length !== 3) {
        return false;
      }

      const year = Number(parts[2]);

      return year === currentYear;
    }).length;

    const projectCards = projects
      .map((project) => {
        const [
          projectName,
          hours,
          activeYear,
          activeMonth,
          clientName,
          startedDate,
        ] = project;

        return `
        <div class="table-details-mobile-stack-card">
          <div class="admin-mobile-client-heading">
            <div class="fw-semibold">
              ${AppUtils.escapeHtml(projectName || "Untitled Project")}
            </div>
            <div class="text-muted font-size-sm">
              ${AppUtils.escapeHtml(clientName || "No client")}
            </div>
          </div>

          <div class="admin-mobile-client-metrics">
            <div>
              <span class="text-muted">Hours</span>
              <strong>${Number(hours || 0).toLocaleString(undefined, {
                maximumFractionDigits: 2,
              })}</strong>
            </div>

            <div>
              <span class="text-muted">Active This Year</span>
              <strong>${AppUtils.escapeHtml(activeYear || 0)}</strong>
            </div>

            <div>
              <span class="text-muted">Active This Month</span>
              <strong>${AppUtils.escapeHtml(activeMonth || 0)}</strong>
            </div>

            <div>
              <span class="text-muted">Started Date</span>
              <strong>${AppUtils.escapeHtml(startedDate || "—")}</strong>
            </div>
          </div>
        </div>
      `;
      })
      .join("");

    return `
    <div class="admin-mobile-client-metrics mb-3">
      <div>
        <span class="text-muted">New Projects This Year</span>
        <strong>${newProjectsThisYear.toLocaleString()}</strong>
      </div>
    </div>

    ${projectCards}
  `;
  }
  
  return {
    init,
    destroy,
    loadProjectDirectory,
  };
})();

export { ProjectDirectory };
