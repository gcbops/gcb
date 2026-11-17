import { AppUtils } from "../utils/utils.js";
import { ChartModule } from "../components/charts.js";
import { HourSummary } from "../hours/hour-summary.js";
import { ValidationModule } from "../utils/validations.js";
import { AuthorizationUIModule } from "../auth/authorization-ui.js";

const dailyOverviewPage = (() => {
  const DATE_RANGE_CACHE_KEY = "dailyOverviewSelectedRange";

  let datePicker = null;
  let isAdmin = false;

  function init() {
    isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    initDateRangePicker();
    bindDateRangeFilter();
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
    HourSummary.loadAdminDailyOverviewSummary();
    
    loadInitialChart();
  }

  function loadMemberData() {
    HourSummary.loadDailyOverviewSummary();

    loadInitialChart();
  }

  function initDateRangePicker() {
    const $input = $("#dailyOverviewDateRange");

    if (!$input.length || typeof window.flatpickr !== "function") {
      console.warn("[DailyOverview] Flatpickr is not available.");
      return;
    }

    const today = new Date();
    const todayString = formatDate(today);

    const cachedRange = AppUtils.cacheGet(DATE_RANGE_CACHE_KEY);

    const startDate = cachedRange?.startDate || todayString;
    const endDate = cachedRange?.endDate || todayString;

    datePicker = window.flatpickr($input[0], {
      mode: "range",
      showMonths: window.innerWidth <= 767 ? 1 : 2,
      dateFormat: "M d, Y",

      defaultDate: [parseLocalDate(startDate), parseLocalDate(endDate)],

      maxDate: "today",
      disableMobile: true,

      onOpen: function (selectedDates, dateStr, instance) {
        instance.set("minDate", null);
      },

      onChange: function (selectedDates, dateStr, instance) {
        if (selectedDates.length === 1) {
          instance.set("minDate", selectedDates[0]);
        }
      },
    });
  }

  function bindDateRangeFilter() {
    $(document)
      .off("click.dailyOverview", "#dailyOverviewFilterSubmit")
      .on("click.dailyOverview", "#dailyOverviewFilterSubmit", function () {
        const dates = datePicker?.selectedDates || [];

        if (!dates.length) {
          AppUtils.showError("Please select a date.");
          return;
        }

        const { startDate, endDate } = getSelectedDateRange(dates);

        const validation = validateDateRange(startDate, endDate);

        if (!validation.valid) {
          AppUtils.showError(validation.message);
          return;
        }

        saveDateRange(validation.value.startDate, validation.value.endDate);

        loadDailyOverviewChart(
          validation.value.startDate,
          validation.value.endDate,
        );
      });
  }

  function getSelectedDateRange(dates) {
    return {
      startDate: formatDate(dates[0]),
      endDate: formatDate(dates[1] || dates[0]),
    };
  }

  function validateDateRange(startDate, endDate) {
    const start = ValidationModule.requiredString(startDate, "Start date", {
      maxLength: 10,
      rejectFormula: false,
    });

    if (!start.valid) {
      return start;
    }

    const end = ValidationModule.requiredString(endDate, "End date", {
      maxLength: 10,
      rejectFormula: false,
    });

    if (!end.valid) {
      return end;
    }

    const startValue = parseLocalDate(start.value);
    const endValue = parseLocalDate(end.value);

    if (
      Number.isNaN(startValue.getTime()) ||
      Number.isNaN(endValue.getTime())
    ) {
      return {
        valid: false,
        message: "Invalid date range.",
      };
    }

    if (startValue > endValue) {
      return {
        valid: false,
        message: "Start date cannot be after end date.",
      };
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    if (startValue > today || endValue > today) {
      return {
        valid: false,
        message: "Dates cannot be in the future.",
      };
    }

    return {
      valid: true,
      value: {
        startDate: start.value,
        endDate: end.value,
      },
    };
  }

  function loadInitialChart() {
    const dates = datePicker?.selectedDates || [];

    if (!dates.length) {
      return;
    }

    const { startDate, endDate } = getSelectedDateRange(dates);

    loadDailyOverviewChart(startDate, endDate);
  }

  function loadDailyOverviewChart(startDate, endDate) {
    if (!startDate || !endDate) {
      return;
    }

    const loader = isAdmin
      ? ChartModule.loadAdminDailyOverviewChart
      : ChartModule.loadDailyOverviewChart;

    loader(startDate, endDate);
  }

  function saveDateRange(startDate, endDate) {
    AppUtils.cacheSet(DATE_RANGE_CACHE_KEY, {
      startDate,
      endDate,
    });
  }

  function formatDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  }

  function parseLocalDate(dateString) {
    const [year, month, day] = dateString.split("-").map(Number);

    return new Date(year, month - 1, day);
  }

  function destroy() {
    $(document).off(".dailyOverview");

    if (datePicker) {
      datePicker.destroy();
      datePicker = null;
    }

    ChartModule.destroyChart?.("daily_overview");
  }

  return {
    init,
    destroy,
  };
})();

export { dailyOverviewPage };
