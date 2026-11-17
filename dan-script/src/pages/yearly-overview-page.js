import { AuthorizationUIModule } from "../auth/authorization-ui.js";
import { ChartModule } from "../components/charts.js";
import { HourSummary } from "../hours/hour-summary.js";
import { AppUtils } from "../utils/utils.js";

const yearlyOverviewPage = (() => {
  let isAdmin = false;

  function init() {
    isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    loadData();
  }

  function loadData() {
    if (isAdmin) {
      loadAdminData();
      return;
    }

    loadMemberData();
  }

  function loadAdminData() {
    HourSummary.loadAdminYearHoursSummary("#year-hours-summary");
    
    initYearlyMonthlyHoursChart();
  }

  function loadMemberData() {
    HourSummary.loadYearHoursSummary("#year-hours-summary");

    initYearlyMonthlyHoursChart();
  }

  function destroy() {
    $(document).off(".yearlyMonthlyHours");

    ChartModule.destroyChart?.("yearly_monthly_hours");
  }

  function loadYearlyMonthlyHoursChart(
    selectedYear = null,
  ) {
    const year = selectedYear ?? Number($("#chartYearFilter").val());

    if (!Number.isInteger(year) || year < 2024) {
      AppUtils.showError("Please select a valid year.");
      return;
    }

    const loader = isAdmin
      ? ChartModule.loadAdminYearlyMonthlyHoursChart
      : ChartModule.loadYearlyMonthlyHoursChart;

    loader(year);
  }

  function bindYearlyMonthlyHoursChartFilters() {
    $(document)
      .off("click.yearlyMonthlyHours", "#chartFilterSubmit")
      .on("click.yearlyMonthlyHours", "#chartFilterSubmit", function () {
        loadYearlyMonthlyHoursChart();
      });
  }

  function initYearlyMonthlyHoursFilters() {
    const currentYear = new Date().getFullYear();

    const $year = $("#chartYearFilter");

    $year.empty();

    // 2024 → current year
    for (let year = 2024; year <= currentYear; year++) {
      $year.append(`<option value="${year}">${year}</option>`);
    }

    // Default to current year
    $year.val(String(currentYear));

    return currentYear;
  }

  function initYearlyMonthlyHoursChart() {
    const currentYear = initYearlyMonthlyHoursFilters();

    bindYearlyMonthlyHoursChartFilters();

    loadYearlyMonthlyHoursChart(currentYear);
  }

  return {
    init,
    destroy,
  };
})();

export { yearlyOverviewPage };
