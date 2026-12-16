import { ChartModule } from "../components/charts.js";
import { HourSummary } from "../hours/hour-summary.js";
import { clientRankings } from "../clients/client-ranking.js";
import { ProjectRankings } from "../projects/project-rankings.js";
import { PerformanceMetrics } from "../performance/performance-metrics.js";
import { ClientDataService } from "../clients/client-data-service.js";
import { ProfilePopoverModule } from "../clients/profile-popover.js";
import { AuthorizationUIModule } from "../auth/authorization-ui.js";

const HomePage = (() => {
  let initialized = false;
  let isAdmin = false;

  const DAILY_CHART_OPTIONS = {
    showAxes: false,
    showGrid: false,
    showPoints: false,
    showTooltip: false,
    showLegend: false,
    showLabel: false,
  };

  function init() {
    if (initialized) {
      return;
    }

    initialized = true;

    isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    loadData();
    bindEvents();
  }

  function loadData() {
    if (isAdmin) {
      loadAdminData();
      return;
    }

    loadMemberData();
  }

  function loadAdminData() {
    HourSummary.loadAdminHoursSummary("#hours-summary");
    HourSummary.loadAdminTodayChargedHours();

    ChartModule.loadAdminMonthlyChart();
    ChartModule.loadAdminMonthlyComparisonChart();
    loadDailyChart();

    PerformanceMetrics.loadAdminPerformanceSummary(
      "current-performance-summary",
      "current-paid-growth",
      "current",
    );

    PerformanceMetrics.loadAdminPerformanceSummary(
      "previous-performance-summary",
      "previous-paid-growth",
      "previous",
    );

    clientRankings.renderAdminRankings();
    ProjectRankings.renderAdminTopProjects();

    ClientDataService.renderAdminActivePaidOwedClients();
    ClientDataService.loadHomepageClientInsights(true);
  }

  function loadMemberData() {
    HourSummary.loadHoursSummary("#hours-summary");
    HourSummary.loadTodayChargedHours();

    ChartModule.loadChart("monthly");
    ChartModule.loadPrevYearCombinedChart();
    loadDailyChart();

    PerformanceMetrics.loadPerformanceSummary(
      "current-performance-summary",
      "current-paid-growth",
      "current",
    );

    PerformanceMetrics.loadPerformanceSummary(
      "previous-performance-summary",
      "previous-paid-growth",
      "previous",
    );

    clientRankings.renderTopPaidClients();
    ProjectRankings.renderTopProjects();

    ClientDataService.renderActivePaidOwedClients();
    ClientDataService.loadHomepageClientInsights(false);
  }

  function bindEvents() {
    document.addEventListener("click", handleClientDetailsClick);
  }

  function destroy() {
    if (!initialized) {
      return;
    }

    initialized = false;

    document.removeEventListener("click", handleClientDetailsClick);
    ClientDataService.destroy?.();
    clientRankings.destroy?.();
    ProjectRankings.destroy?.();
    PerformanceMetrics.destroy?.();
    HourSummary.destroy?.();
  }

  function handleClientDetailsClick(event) {
    const trigger = event.target.closest("[data-client-details]");

    if (!trigger) {
      return;
    }

    const clientName = trigger.dataset.clientName?.trim();

    if (!clientName) {
      return;
    }

    const managerId = trigger.dataset.managerId?.trim() || "";
    const managerName = trigger.dataset.managerName?.trim() || "";

    ProfilePopoverModule.openClientDetails(clientName, managerId, managerName);
  }

  function loadDailyChart() {
    ChartModule.loadChart(
      "daily",
      false,
      false,
      false,
      false,
      DAILY_CHART_OPTIONS,
    );
  }

  return {
    init,
    destroy,
  };
})();

export { HomePage };

