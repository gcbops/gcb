import { AuthorizationUIModule } from "../auth/authorization-ui.js";
import { ChartModule } from "../components/charts.js";
import { HourSummary } from "../hours/hour-summary.js";
import { AppUtils } from "../utils/utils.js";

const monthlyOverviewPage = (() => {
  const FIRST_SUPPORTED_YEAR = 2024;

  const MONTH_NAMES = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];

  let isAdmin = false;

  function init() {
    isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    initCurrentMonthLogFilters();
    bindCurrentMonthLogChartFilters();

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
    HourSummary.loadAdminMonthlyHoursSummary("#monthly-hours-summary");
    
    loadCurrentMonthLogChart();
  }

  function loadMemberData() {
    HourSummary.loadMonthlyHoursSummary("#monthly-hours-summary");

    loadCurrentMonthLogChart();
  }

  function destroy() {
    $(document).off(".currentMonthLog");

    ChartModule.destroyChart?.("current_month_log");
  }

  function loadCurrentMonthLogChart() {
    const { month, year } = getSelectedFilters();

    if (!month || !year) {
      return;
    }

    const loader = isAdmin
      ? ChartModule.loadAdminCurrentMonthLogChart
      : ChartModule.loadCurrentMonthLogChart;

    loader(month, year);
  }

  function getSelectedFilters() {
    const month = Number($("#chartMonthFilter").val());
    const year = Number($("#chartYearFilter").val());

    if (!isValidMonth(month)) {
      AppUtils.showError("Please select a valid month.");
      return {};
    }

    if (!isValidYear(year)) {
      AppUtils.showError("Please select a valid year.");
      return {};
    }

    return { month, year };
  }

  function isValidMonth(month) {
    return Number.isInteger(month) && month >= 1 && month <= 12;
  }

  function isValidYear(year) {
    return (
      Number.isInteger(year) &&
      year >= FIRST_SUPPORTED_YEAR &&
      year <= new Date().getFullYear()
    );
  }

  function bindCurrentMonthLogChartFilters() {
    $(document)
      .off("change.currentMonthLog", "#chartYearFilter")
      .on("change.currentMonthLog", "#chartYearFilter", function () {
        const selectedYear = Number(this.value);
        const currentMonth = new Date().getMonth() + 1;

        updateCurrentMonthLogMonthOptions(selectedYear, currentMonth);
      });

    $(document)
      .off("click.currentMonthLog", "#chartFilterSubmit")
      .on("click.currentMonthLog", "#chartFilterSubmit", function () {
        loadCurrentMonthLogChart();
      });
  }

  function initCurrentMonthLogFilters() {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;

    const $year = $("#chartYearFilter");

    $year.empty();

    for (let year = FIRST_SUPPORTED_YEAR; year <= currentYear; year++) {
      $year.append(new Option(year, year));
    }

    $year.val(currentYear);

    updateCurrentMonthLogMonthOptions(currentYear, currentMonth);
  }

  function updateCurrentMonthLogMonthOptions(selectedYear, currentMonth) {
    const $month = $("#chartMonthFilter");
    const currentYear = new Date().getFullYear();

    const maxMonth =
      selectedYear === currentYear ? currentMonth : MONTH_NAMES.length;

    $month.empty();

    for (let month = 1; month <= maxMonth; month++) {
      $month.append(new Option(MONTH_NAMES[month - 1], month));
    }

    $month.val(selectedYear === currentYear ? currentMonth : maxMonth);
  }

  return {
    init,
    destroy,
  };
})();

export { monthlyOverviewPage };
