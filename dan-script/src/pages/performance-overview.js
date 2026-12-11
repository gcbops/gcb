import { DataTableModule } from "../components/data-table";
import { ChartModule } from "../components/charts";
import { AppUtils } from "../utils/utils";
import { GcbAuthModule } from "../auth/auth";
import { AuthorizationUIModule } from "../auth/authorization-ui";
import { TableModule } from "../tables/tables";

const performanceOverviewPage = (() => {
  let initialized = false;
  let eventsBound = false;

  const TABLE_ID = "#performance-yearly-table";
  const TABLE_TITLE = "Yearly Performance";
  const CACHE_KEY = "performanceOverview";

  const MOBILE_CONTAINER_ID = "#performance-yearly-mobile";
  const ADMIN_CACHE_KEY = "adminPerformanceOverview";

  let isAdmin = false;

  function init() {
    if (initialized) {
      return;
    }

    initialized = true;

    isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    bindEvents();

    initYearlyPerformanceTable();

    loadData();
  }

  function loadData() {
    if (isAdmin) {
      ChartModule.loadAdminMonthlyTargetChart();
      return;
    }

    ChartModule.loadMonthlyTargetChart();
  }

  function destroy() {
    if (!initialized) {
      return;
    }

    initialized = false;

    TableModule.destroyMobileStackControls(TABLE_ID);
    DataTableModule.destroy(TABLE_ID);

    $(MOBILE_CONTAINER_ID).empty();
  }

  function bindEvents() {
    if (eventsBound) {
      return;
    }

    eventsBound = true;
  }

  function renderSummary(data) {
    const target = data?.target || {};

    const ytdHours = toNumber(target.ytdHours);
    const currentMonthHours = toNumber(target.currentMonthHours);
    const ytdTarget = toNumber(target.ytdTarget);
    const annualTarget = toNumber(target.annualTarget);
    const projectedAnnualHours = toNumber(target.projectedAnnualHours);

    const monthsElapsed = new Date().getMonth() + 1;

    const monthlyAverage =
      ytdHours !== null && monthsElapsed > 0 ? ytdHours / monthsElapsed : null;

    /*
     * YTD Hours
     */
    setMetric("ytd-hours", AppUtils.formatHours(ytdHours));

    setMetric("current-month-label", target.currentMonth || "—");

    setMetric("current-month-hours", AppUtils.formatHours(currentMonthHours));

    /*
     * YTD Target
     */
    setMetric("ytd-target", AppUtils.formatHours(ytdTarget));

    setMetric("ytd-progress", AppUtils.formatPercent(target.ytdProgress));

    /*
     * Tasks Completed
     */
    setMetric("tasks-completed", formatCount(target.tasksCompletedThisYear));

    setMetric(
      "tasks-completed-month",
      formatCount(target.tasksCompletedThisMonth),
    );

    /*
     * Monthly Average
     */
    setMetric("monthly-average", formatHoursPerMonth(monthlyAverage));

    setMetric("ytd-hours-secondary", AppUtils.formatHours(ytdHours));

    /*
     * Annual Target
     */
    setMetric("annual-target", AppUtils.formatHours(annualTarget));

    setMetric("annual-progress", AppUtils.formatPercent(target.annualProgress));

    /*
     * Projected Annual
     */
    setMetric(
      "projected-annual-hours",
      AppUtils.formatHours(projectedAnnualHours),
    );

    setMetric(
      "projected-annual-progress",
      AppUtils.formatPercent(target.projectedAnnualProgress),
    );
  }

  function renderCurrentPerformance(data) {
    const target = data?.target || {};

    const ytdHours = toNumber(target.ytdHours);
    const ytdTarget = toNumber(target.ytdTarget);

    const tasksCompleted = toNumber(target.tasksCompletedThisYear);

    const hoursPerTask =
      tasksCompleted > 0 && ytdHours !== null
        ? ytdHours / tasksCompleted
        : null;

    setMetric(
      "ytd-progress-detail",
      AppUtils.formatPercent(target.ytdProgress),
    );

    setMetric("ytd-hours-detail", AppUtils.formatHours(ytdHours));

    setMetric("ytd-target-detail", AppUtils.formatHours(ytdTarget));

    setMetric("tasks-completed-detail", formatCount(tasksCompleted));

    setMetric("hours-per-task", formatHoursPerTask(hoursPerTask));

    const progressBar = document.getElementById("performance-ytd-progress-bar");

    if (progressBar) {
      const progress = Math.max(
        0,
        Math.min(1, Number(target.ytdProgress) || 0),
      );

      const progressPercent = progress * 100;

      progressBar.style.width = `${progressPercent}%`;

      progressBar.setAttribute("aria-valuenow", String(progressPercent));
    }
  }

  function setMetric(name, value) {
    document
      .querySelectorAll(`[data-performance="${name}"]`)
      .forEach((element) => {
        element.textContent = value;
      });
  }

  function toNumber(value) {
    if (value === null || value === undefined || value === "") {
      return null;
    }

    const number = Number(value);

    return Number.isFinite(number) ? number : null;
  }

  function formatCount(value) {
    const number = toNumber(value);

    return number === null ? "—" : number.toLocaleString();
  }

  function formatHoursPerMonth(value) {
    const number = toNumber(value);

    return number === null ? "—" : `${number.toFixed(2)} hrs/mo`;
  }

  function formatHoursPerTask(value) {
    const number = toNumber(value);

    return number === null ? "—" : `${number.toFixed(2)} hrs`;
  }

  function renderYearlyPerformanceMobile(rows) {
    const $container = $(MOBILE_CONTAINER_ID);

    if (!$container.length) {
      return;
    }

    if (!Array.isArray(rows) || !rows.length) {
      $container.empty();
      return;
    }

    const value = (row, index) => AppUtils.escapeHtml(row?.[index] ?? "—");

    const hours = (row, index) =>
      AppUtils.escapeHtml(AppUtils.formatHours(row?.[index] ?? 0));

    const percent = (row, index) =>
      AppUtils.escapeHtml(AppUtils.formatPercent(row?.[index] ?? 0));

    const mobileCards = rows.map(
      (row) => `
    <div class="table-details-mobile-stack-card">

      <div class="table-details-mobile-stack-heading">
        <div class="table-details-mobile-stack-identity">
          <strong class="fw-semibold">
            ${value(row, 0)}
          </strong>

          <small class="text-muted">
            Yearly Performance
          </small>
        </div>

        <strong class="fw-semibold text-gc">
          ${hours(row, 1)}
        </strong>
      </div>

      <div class="table-details-mobile-stack-summary">
        <div>
          <span>Paid Hours</span>
          <strong>${hours(row, 2)}</strong>
        </div>

        <div>
          <span>Owed Hours</span>
          <strong>${hours(row, 3)}</strong>
        </div>

        <div>
          <span>Net Hours</span>
          <strong>${hours(row, 4)}</strong>
        </div>

        <div>
          <span>Monthly Average</span>
          <strong>${hours(row, 13)}</strong>
        </div>
      </div>

      <div class="table-details-mobile-stack-footer">
        <div>
          <span>Collection</span>
          <strong>${percent(row, 6)}</strong>
        </div>

        <div>
          <span>Debt Exposure</span>
          <strong>${percent(row, 7)}</strong>
        </div>

        <div>
          <span>Vs Last Year</span>
          <strong>${percent(row, 9)}</strong>
        </div>
      </div>

    </div>
  `,
    );

    $container.html(mobileCards.join(""));
  }
  
  function initYearlyPerformanceTable() {
    DataTableModule.showLoaderDelayed(TABLE_ID, {
      delay: 3000,
      message: isAdmin
        ? "Loading organization performance..."
        : "Loading yearly performance...",
      mobileContainerId: MOBILE_CONTAINER_ID,
    });

    DataTableModule.init({
      title: TABLE_TITLE,
      tableId: TABLE_ID,
      debug: false,

      options: {
        processing: true,
        ordering: true,
        orderMulti: false,
        deferRender: true,
        scrollCollapse: true,

        paging: true,
        pageLength: 10,
        lengthChange: false,

        searching: false,
        order: [[0, "desc"]],

        hideAllControls: true,
        scrollY: "450px",

        columns: [
          {
            data: 0,
          },
          {
            data: 1,
            className: "text-center",
            render: (value, type) =>
              type === "display" ? AppUtils.formatHours(value) : value,
          },
          {
            data: 2,
            className: "text-center",
            render: (value, type) =>
              type === "display" ? AppUtils.formatHours(value) : value,
          },
          {
            data: 3,
            className: "text-center",
            render: (value, type) =>
              type === "display" ? AppUtils.formatHours(value) : value,
          },
          {
            data: 4,
            className: "text-center",
            render: (value, type) =>
              type === "display" ? AppUtils.formatHours(value) : value,
          },
          {
            data: 6,
            className: "text-center",
            render: (value, type) =>
              type === "display" ? AppUtils.formatPercent(value) : value,
          },
          {
            data: 7,
            className: "text-center",
            render: (value, type) =>
              type === "display" ? AppUtils.formatPercent(value) : value,
          },
          {
            data: 9,
            className: "text-center",
            render: (value, type) =>
              type === "display" ? AppUtils.formatPercent(value) : value,
          },
          {
            data: 13,
            className: "text-center",
            render: (value, type) =>
              type === "display" ? AppUtils.formatHours(value) : value,
          },
        ],

        ajax: (request, done, settings, context, fail) => {

          GcbAuthModule.getAuthArgs()
            .then(([sessionId, signature]) => {
              if (!initialized) {
                return;
              }

              const cacheKey = isAdmin ? ADMIN_CACHE_KEY : CACHE_KEY;

              const functionName = isAdmin
                ? "getAdminPerformanceOverview"
                : "getPerformanceOverview";

              AppUtils.cachedGScriptCall(
                cacheKey,
                functionName,
                [sessionId, signature],
                (result) => {
                  if (!initialized) {
                    return;
                  }

                  DataTableModule.clearLoaderDelay(
                    TABLE_ID,
                    MOBILE_CONTAINER_ID,
                  );

                  if (
                    !result ||
                    typeof result !== "object" ||
                    !Array.isArray(result.yearlyData)
                  ) {
                    const message = "Unable to load performance data.";

                    TableModule.showRegularTableError(TABLE_ID, message);

                    AppUtils.errorDataMobileLoader(
                      message,
                      MOBILE_CONTAINER_ID,
                    );

                    done({
                      data: [],
                    });

                    return;
                  }

                  renderSummary(result);
                  renderCurrentPerformance(result);

                  if (isAdmin && result.errors?.length) {
                    console.warn(
                      "[PerformanceOverview] Some manager data could not be included:",
                      result.errors,
                    );
                  }

                  done({
                    data: result.yearlyData,
                  });
                },
                false,
                false,
              );
            })
            .catch((error) => {
              DataTableModule.clearLoaderDelay(TABLE_ID, MOBILE_CONTAINER_ID);

              if (!initialized) {
                return;
              }

              console.error(
                "[PerformanceOverview] Failed to load performance data:",
                error,
              );

              const message =
                error?.message || "Unable to load performance data.";

              TableModule.showRegularTableError(TABLE_ID, message);

              AppUtils.errorDataMobileLoader(message, MOBILE_CONTAINER_ID);
            });
        },

        initialState: {
          icon: "pe-7s-graph",
          title: "Yearly Performance",
          message:
            "Your yearly performance records will appear here once loaded.",
        },

        emptyState: {
          icon: "pe-7s-graph",
          title: "No yearly performance data found",
          message:
            "Yearly performance data will appear here when records are available.",
        },
      },
    });

    TableModule.initMobileStackControls({
      tableId: TABLE_ID,
      containerId: MOBILE_CONTAINER_ID,

      searchable: false,
      sortable: true,
      pagination: true,

      pageSizes: [5, 10, 20],

      sortColumns: [
        { column: 0, label: "Year" },
        { column: 1, label: "Total Hours" },
        { column: 2, label: "Paid Hours" },
        { column: 3, label: "Owed Hours" },
        { column: 4, label: "Net Hours" },
        { column: 5, label: "Collection" },
        { column: 6, label: "Debt Exposure" },
        { column: 7, label: "Vs Last Year" },
        { column: 8, label: "Monthly Average" },
      ],

      defaultSortColumn: 0,
      defaultSortDirection: "desc",

      onRender: renderYearlyPerformanceMobile,
    });
  }

  return {
    init,
    destroy,
  };
})();

export { performanceOverviewPage };
