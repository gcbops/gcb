import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { GcbAuthModule } from "../auth/auth.js";
import { AppUtils } from "../utils/utils.js";
import { Select2Module } from "./select2.js";

const ChartModule = (() => {
  Chart.defaults.font.family = "Inter";

  const CHART_CONFIG = {
    daily: {
      serverFunction: "getDailyChartData",
      cacheKey: "chartData_daily",
    },

    monthly: {
      serverFunction: "getMonthlyChartData",
      cacheKey: "chartData_monthly",
    },

    yearly: {
      serverFunction: "getYearlyChartData",
      cacheKey: (year) => `chartData_yearly_${year}`,
    },

    hourly: {
      serverFunction: "getHourlyChartData",
      cacheKey: "chartData_hourly",
    },

    monthly_prev: {
      serverFunction: "getPrevYearMonthlyChartData",
      cacheKey: "chartData_monthly_prev",
    },

    // client_paid_owed_history: {
    //   serverFunction: "getClientPaidOwedHistoryChart",
    //   cacheKey: "chartData_client_paid_owed_history",
    // },

    current_month_log: {
      serverFunction: "getCurrentMonthLogChartData",
      cacheKey: (month, year) => `chartData_current_month_log_${year}_${month}`,
    },

    yearly_monthly_hours: {
      serverFunction: "getYearlyMonthlyHoursChartData",
      cacheKey: (year) => `chartData_yearly_monthly_hours_${year}`,
    },

    monthly_hours_by_year: {
      serverFunction: "getMonthlyHoursByYears",
      cacheKey: (years) => `chartData_monthly_hours_by_year_${years.join("_")}`,
    },

    monthly_target_hours: {
      cacheKey: "targetChart",
      serverFunction: "getCurrentYearTargetChartData",
    },
  };

  const chartInstances = {};
  const animationFrames = {};

  const REPORT_MONTHS = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];

  const MONTH_MAP = {
    January: 1,
    February: 2,
    March: 3,
    April: 4,
    May: 5,
    June: 6,
    July: 7,
    August: 8,
    September: 9,
    October: 10,
    November: 11,
    December: 12,
  };

  let tabEventsBound = false;

  const adminChartState = {
    managers: [],

    charts: {},
  };

  function bindTabEvents() {
    if (tabEventsBound) {
      return;
    }

    tabEventsBound = true;

    $(document)
      .off("shown.bs.tab.ChartModule")
      .on(
        "shown.bs.tab.ChartModule",
        '[data-bs-toggle="tab"], [data-bs-toggle="pill"]',
        () => {
          requestAnimationFrame(() => {
            resizeAllCharts();
          });
        },
      );
  }

  // --------------------------------------------------
  // DATA LOADING
  // --------------------------------------------------

  async function loadChart(
    chartType,
    animated = false,
    year = "all",
    refresh = false,
    log = false,
    chartOpts = {},
    month = new Date().getMonth() + 1,
    onComplete = null,
  ) {
    const logMessage = (...args) => {
      if (log) {
        console.log("[Charts]", ...args);
      }
    };

    const chartDiv = document.getElementById(`chart-${chartType}`);

    if (!chartDiv) {
      return AppUtils.showError(
        `Chart container not found: chart-${chartType}`,
      );
    }

    const config = CHART_CONFIG[chartType];

    if (!config) {
      return AppUtils.showError(
        `No chart configuration found for: ${chartType}`,
      );
    }

    const isAdminDaily =
      chartType === "daily" && GcbAuthModule.getRole() === "admin";

    const serverFunction = isAdminDaily
      ? "getAdminDailyChartData"
      : config.serverFunction;

    const cacheKey = isAdminDaily
      ? "adminChartData_daily"
      : typeof config.cacheKey === "function"
        ? chartType === "current_month_log"
          ? config.cacheKey(month, year)
          : config.cacheKey(year)
        : config.cacheKey;

    const args =
      chartType === "yearly"
        ? [year]
        : chartType === "monthly_hours_by_year" ||
            chartType === "yearly_monthly_hours"
          ? [year]
          : chartType === "current_month_log"
            ? [month, year]
            : [];

    logMessage("Loading chart:", {
      chartType,
      year,
      cacheKey,
      args,
      refresh,
      animated,
    });

    showChartLoading(chartType);

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        cacheKey,
        serverFunction,
        [sessionId, signature, ...args],
        (data) => {
          hideChartLoading(chartType);
          logMessage("Chart data received:", data);

          if (!document.body.contains(chartDiv)) {
            logMessage("Chart container no longer exists.");
            return;
          }

          const hasChartData =
            chartType === "monthly_hours_by_year"
              ? data && typeof data === "object" && Object.keys(data).length > 0
              : chartType === "monthly_target_hours"
                ? Array.isArray(data)
                  ? data.length > 0
                  : !!(
                      data &&
                      typeof data === "object" &&
                      Array.isArray(data.labels) &&
                      data.labels.length > 0
                    )
                : Array.isArray(data) && data.length > 0;

          if (!hasChartData) {
            logMessage("No chart data found.");

            if (chartType === "daily") {
              showEmptyState(chartDiv, {
                icon: "",
                message: "",
              });
            } else {
              showEmptyState(chartDiv);
            }

            if (typeof onComplete === "function") {
              onComplete();
            }

            return;
          }

          logMessage("Drawing chart:", {
            chartType,
            rows: data.length,
          });

          drawChart(chartType, data, false, animated, chartOpts, onComplete);
        },
        log,
        refresh,
      );
    } catch (error) {
      hideChartLoading(chartType);
      logMessage("Chart loading failed:", error);

      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Failed to load chart data.");
    }
  }

  async function loadChartData(chartType, callback) {
    const config = CHART_CONFIG[chartType];

    if (!config) {
      AppUtils.showError(`Unknown chart type: ${chartType}`);
      return;
    }

    if (typeof callback !== "function") {
      console.warn(
        `[ChartModule] Invalid callback for chart type: ${chartType}`,
      );
      return;
    }

    bindTabEvents();

    const cacheKey =
      typeof config.cacheKey === "function"
        ? config.cacheKey("all")
        : config.cacheKey;

    const args = chartType === "yearly" ? ["all"] : [];

    showChartLoading(chartType);

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        cacheKey,
        config.serverFunction,
        [sessionId, signature, ...args],
        (data) => {
          hideChartLoading(chartType);
          callback(data);
        },
      );
    } catch (error) {
      hideChartLoading(chartType);
      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Failed to load chart data.");
    }
  }

  function loadPrevYearCombinedChart(refresh = false, log = false) {
    const chartId = "monthly-prev-merged";

    if (log) {
      console.log("[Charts] Loading previous/current year combined chart:", {
        refresh,
      });
    }

    loadChartData(
      "monthly_prev",
      (prevData) => {
        if (!Array.isArray(prevData)) {
          hideChartLoading(chartId);
          AppUtils.showError("Invalid previous year chart data.");
          return;
        }

        loadChartData(
          "monthly",
          (currentData) => {
            hideChartLoading(chartId);

            if (!Array.isArray(currentData)) {
              AppUtils.showError("Invalid current year chart data.");
              return;
            }

            if (log) {
              console.log("[Charts] Combined chart data:", {
                prevYear: prevData,
                currentYear: currentData,
              });
            }

            drawChart(chartId, {
              prevYear: prevData,
              currentYear: currentData,
            });
          },
          refresh,
          log,
        );
      },
      refresh,
      log,
    );
  }

  function loadDailyOverviewChart(startDate, endDate) {
    if (!startDate || !endDate) {
      return;
    }

    const cacheKey = `dailyOverviewChart_${startDate}_${endDate}`;
    const cached = AppUtils.cacheGet(cacheKey);

    if (Array.isArray(cached)) {
      drawChart("daily_overview", cached, false, false);

      requestDailyOverviewChart(cacheKey, startDate, endDate, true, cached);

      return;
    }

    showChartLoading("daily_overview");

    requestDailyOverviewChart(cacheKey, startDate, endDate, false, null);
  }

  function loadCurrentMonthLogChart(month, year, refresh = false, log = false) {
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return AppUtils.showError("Please select a valid month.");
    }

    if (!Number.isInteger(year) || year < 2024) {
      return AppUtils.showError("Please select a valid year.");
    }

    return loadChart("current_month_log", false, year, refresh, log, {}, month);
  }

  function loadYearlyMonthlyHoursChart(year) {
    if (!Number.isInteger(year) || year < 2024) {
      return AppUtils.showError("Please select a valid year.");
    }

    return loadChart("yearly_monthly_hours", false, year, false, false);
  }

  function loadMonthlyHoursByYearChart(years) {
    const selectedYears = [
      ...new Set((Array.isArray(years) ? years : []).map(Number)),
    ].sort((a, b) => a - b);

    if (
      !selectedYears.length ||
      selectedYears.some(
        (year) =>
          !Number.isInteger(year) ||
          year < 2024 ||
          year > new Date().getFullYear(),
      )
    ) {
      return AppUtils.showError("Please select valid years.");
    }

    return loadChart(
      "monthly_hours_by_year",
      false,
      selectedYears,
      false,
      false,
    );
  }

  function loadMonthlyTargetChart(refresh = false, log = false) {
    return loadChart("monthly_target_hours", false, "all", refresh, log);
  }

  function drawChart(
    type,
    data,
    debug = false,
    animated = false,
    chartOpts = {},
    onComplete,
  ) {
    const chartDiv = document.getElementById(`chart-${type}`);

    if (!chartDiv) {
      return AppUtils.showError(`chart-${type} not found`);
    }

    if (debug) {
      console.log(`[ChartModule] Drawing ${type}`, data);
    }

    clearEmptyState(chartDiv);

    destroyChart(type);

    const canvas = createChartCanvas(chartDiv, type);
    const ctx = canvas.getContext("2d");

    if (!ctx) {
      return AppUtils.showError(`Unable to create chart context for ${type}`);
    }

    switch (type) {
      case "yearly":
        return drawYearlyChart(ctx, type, data, true, onComplete);

      case "hourly":
        if (!Array.isArray(data)) {
          return drawAdminHourlyChart(ctx, type, data, animated, onComplete);
        }

        return drawHourlyChart(ctx, type, data, true, onComplete);

      case "monthly-prev-merged":
        return drawMonthlyComparisonChart(ctx, type, data, true, onComplete);

      case "current_month_log":
        if (!Array.isArray(data)) {
          return drawAdminCurrentMonthLogChart(
            ctx,
            type,
            data,
            animated,
            onComplete,
          );
        }

        return drawLineChart(ctx, type, data, animated, chartOpts, onComplete);

      case "yearly_monthly_hours":
        if (!Array.isArray(data)) {
          return drawAdminYearlyMonthlyHoursChart(
            ctx,
            type,
            data,
            animated,
            onComplete,
          );
        }

        return drawLineChart(ctx, type, data, animated, chartOpts, onComplete);

      case "daily":
      case "monthly":
        return drawLineChart(ctx, type, data, animated, chartOpts, onComplete);

      case "monthly_hours_by_year":
        return drawMonthlyHoursByYearChart(
          ctx,
          type,
          data,
          animated,
          onComplete,
        );

      case "daily_overview":
        return drawDailyOverviewChart(ctx, type, data, animated, onComplete);

      case "client_hours_month":
        return drawClientMonthlyHoursChart(
          ctx,
          type,
          data,
          animated,
          onComplete,
        );

      case "client_daily_hours":
        return drawClientDailyHoursChart(ctx, type, data, animated, onComplete);

      case "client_paid_owed":
        return drawClientPaidOwedHistoryChart(
          ctx,
          type,
          data,
          animated,
          onComplete,
        );

      case "monthly_target_hours":
        return drawMonthlyTargetChart(ctx, type, data, animated, onComplete);

      default:
        return AppUtils.showError(`Unknown chart type: ${type}`);
    }
  }

  function drawYearlyChart(ctx, type, data, animated = false, onComplete) {
    const labels = data.map((row) => row?.[0] ?? "");

    const paid = data.map((row) => Number(row?.[2]) || 0);
    const owed = data.map((row) => Number(row?.[3]) || 0);
    const net = data.map((row) => Number(row?.[4]) || 0);

    const paidPeakIndex = getPeakIndex(paid);
    const owedPeakIndex = getPeakIndex(owed);
    const netPeakIndex = getPeakIndex(net);

    chartInstances[type] = new Chart(ctx, {
      type: "bar",

      data: {
        labels,

        datasets: [
          {
            label: "Net Paid",
            data: paid,

            backgroundColor: paid.map((value, index) =>
              index === paidPeakIndex
                ? "rgba(14, 165, 233, 1)"
                : createGradient(
                    ctx,
                    "rgba(14, 165, 233, 0.8)",
                    "rgba(14, 165, 233, 0.4)",
                  ),
            ),

            borderColor: "#0ea5e9",

            borderWidth: paid.map((value, index) =>
              index === paidPeakIndex ? 2 : 1,
            ),

            borderRadius: 6,
            borderSkipped: false,

            barPercentage: 0.8,
            categoryPercentage: 0.75,
          },

          {
            label: "Net Owed",
            data: owed,

            backgroundColor: owed.map((value, index) =>
              index === owedPeakIndex
                ? "rgba(249, 115, 22, 1)"
                : createGradient(
                    ctx,
                    "rgba(249, 115, 22, 0.8)",
                    "rgba(249, 115, 22, 0.4)",
                  ),
            ),

            borderColor: "#f97316",

            borderWidth: owed.map((value, index) =>
              index === owedPeakIndex ? 2 : 1,
            ),

            borderRadius: 6,
            borderSkipped: false,

            barPercentage: 0.8,
            categoryPercentage: 0.75,
          },

          {
            label: "Net Hrs",
            data: net,

            backgroundColor: net.map((value, index) =>
              index === netPeakIndex
                ? "rgba(16, 185, 129, 1)"
                : createGradient(
                    ctx,
                    "rgba(16, 185, 129, 0.8)",
                    "rgba(16, 185, 129, 0.4)",
                  ),
            ),

            borderColor: "#10b981",

            borderWidth: net.map((value, index) =>
              index === netPeakIndex ? 2 : 1,
            ),

            borderRadius: 6,
            borderSkipped: false,

            barPercentage: 0.8,
            categoryPercentage: 0.75,
          },
        ],
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,

        animation: animated ? undefined : false,

        ...(animated && {
          animations: {
            y: {
              duration: 1200,
              easing: "easeOutQuart",
              from: 0,
            },
          },
        }),

        interaction: {
          mode: "index",
          axis: "x",
          intersect: false,
        },

        plugins: {
          legend: {
            position: "top",
          },

          tooltip: {
            enabled: true,

            mode: "index",
            axis: "x",
            intersect: false,

            backgroundColor: "rgba(255, 255, 255, 0.95)",

            titleColor: "#111827",
            bodyColor: "#374151",

            borderColor: "#e5e7eb",
            borderWidth: 1,

            padding: 8,
            cornerRadius: 6,

            titleFont: {
              size: 11,
              weight: "600",
            },

            bodyFont: {
              size: 11,
            },

            displayColors: true,
            boxPadding: 3,

            callbacks: {
              label: (context) => {
                const value = Number(context.parsed.y) || 0;

                return `${context.dataset.label}: ${value.toLocaleString()} hrs`;
              },
            },
          },
        },

        scales: {
          x: {
            stacked: false,

            grid: {
              color: gridColor,
            },

            ticks: {
              font: {
                size: 10,
              },
            },

            border: {
              display: false,
            },
          },

          y: {
            beginAtZero: true,
            stacked: false,

            title: {
              display: true,
              text: "Hours",
            },

            grid: {
              color: gridColor,
            },

            ticks: {
              font: {
                size: 10,
              },

              callback: (value) => `${value} hrs`,
            },

            border: {
              display: false,
            },
          },
        },
      },
    });

    if (typeof onComplete === "function") {
      onComplete();
    }
  }

  function drawHourlyChart(ctx, type, data, animated = false, onComplete) {
    const labels = data.map((row) => String(row?.[0] || ""));
    const values = data.map((row) => Number(row?.[1]) || 0);
    const peakIndex = getPeakIndex(values);

    chartInstances[type] = new Chart(ctx, {
      type: "bar",

      data: {
        labels,

        datasets: [
          {
            label: "Total",

            data: values,

            backgroundColor: values.map((value, index) =>
              index === peakIndex
                ? "rgba(14, 165, 233, 1)"
                : createGradient(
                    ctx,
                    "rgba(14, 165, 233, 0.8)",
                    "rgba(14, 165, 233, 0.4)",
                  ),
            ),

            borderColor: "#0ea5e9",

            borderWidth: values.map((value, index) =>
              index === peakIndex ? 3 : 2,
            ),

            borderRadius: 6,
            borderSkipped: false,

            barPercentage: 0.8,
            categoryPercentage: 0.75,

            hoverBackgroundColor: "rgba(14, 165, 233, 0.95)",
            hoverBorderColor: "#0284c7",
            hoverBorderWidth: 2,
          },
        ],
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,

        animation: animated ? undefined : false,

        ...(animated && {
          animations: {
            y: {
              duration: 1200,
              easing: "easeOutQuart",
              from: 0,
            },
          },
        }),

        interaction: {
          mode: "index",
          axis: "x",
          intersect: false,
        },

        plugins: {
          legend: {
            display: false,
          },

          title: {
            display: true,
            text: "Hourly History by Year",
            color: "#334155",

            font: {
              size: 18,
              weight: "600",
            },

            padding: {
              bottom: 16,
            },
          },

          tooltip: {
            enabled: true,

            mode: "index",
            axis: "x",
            intersect: false,

            backgroundColor: "rgba(255, 255, 255, 0.95)",

            titleColor: "#111827",
            bodyColor: "#374151",

            borderColor: "#e5e7eb",
            borderWidth: 1,

            padding: 8,
            cornerRadius: 6,

            titleFont: {
              size: 11,
              weight: "600",
            },

            bodyFont: {
              size: 11,
            },

            displayColors: true,
            boxPadding: 3,

            callbacks: {
              title: (tooltipItems) => {
                return tooltipItems[0]?.label || "";
              },

              label: (context) => {
                const value = Number(context.parsed.y) || 0;

                return `Total: ${value.toLocaleString()} hrs`;
              },
            },
          },
        },

        scales: {
          x: {
            grid: {
              color: gridColor,
            },

            ticks: {
              font: {
                size: 10,
              },

              autoSkip: true,
              maxRotation: 0,
            },

            border: {
              display: false,
            },
          },

          y: {
            beginAtZero: true,

            title: {
              display: true,
              text: "Hours",
            },

            grid: {
              color: gridColor,
            },

            ticks: {
              font: {
                size: 10,
              },

              callback: (value) => `${value} hrs`,
            },

            border: {
              display: false,
            },
          },
        },
      },
    });

    if (typeof onComplete === "function") {
      onComplete();
    }
  }

  function drawMonthlyComparisonChart(
    ctx,
    type,
    data,
    animated = false,
    onComplete,
  ) {
    const prev = fillMonthlyData(data?.prevYear || []);
    const current = fillMonthlyData(data?.currentYear || []);
    const prevPeakIndex = getPeakIndex(prev);
    const currentPeakIndex = getPeakIndex(current);

    chartInstances[type] = new Chart(ctx, {
      type: "bar",

      data: {
        labels: REPORT_MONTHS,

        datasets: Array.isArray(data?.datasets)
          ? data.datasets
          : [
              {
                label: "Previous Year",
                data: prev,

                backgroundColor: prev.map((value, index) =>
                  index === prevPeakIndex
                    ? "rgba(249, 115, 22, 1)"
                    : createGradient(
                        ctx,
                        "rgba(249, 115, 22, 0.9)",
                        "rgba(249, 115, 22, 0.5)",
                      ),
                ),

                borderColor: "#f97316",
                borderWidth: prev.map((value, index) =>
                  index === prevPeakIndex ? 2 : 1,
                ),

                borderRadius: 6,
                borderSkipped: false,

                barPercentage: 0.8,
                categoryPercentage: 0.75,

                hoverBackgroundColor: "rgba(249, 115, 22, 1)",
                hoverBorderColor: "#ea580c",
                hoverBorderWidth: 1,
              },

              {
                label: "Current Year",
                data: current,

                // Lighter, related orange/amber for current year
                backgroundColor: current.map((value, index) =>
                  index === currentPeakIndex
                    ? "rgba(251, 146, 60, 1)"
                    : createGradient(
                        ctx,
                        "rgba(251, 146, 60, 0.9)",
                        "rgba(251, 146, 60, 0.5)",
                      ),
                ),

                borderColor: "#fb923c",
                borderWidth: current.map((value, index) =>
                  index === currentPeakIndex ? 2 : 1,
                ),

                borderRadius: 6,
                borderSkipped: false,

                barPercentage: 0.8,
                categoryPercentage: 0.75,

                hoverBackgroundColor: "rgba(251, 146, 60, 1)",
                hoverBorderColor: "#f97316",
                hoverBorderWidth: 1,
              },
            ],
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,

        animation: animated ? undefined : false,

        ...(animated && {
          animations: {
            y: {
              duration: 1200,
              easing: "easeOutQuart",
              from: 0,
            },
          },
        }),

        interaction: {
          mode: "index",
          axis: "x",
          intersect: false,
        },

        plugins: {
          legend: {
            display: true,
            position: "top",
          },

          tooltip: {
            enabled: true,
            mode: "index",
            axis: "x",
            intersect: false,

            backgroundColor: "rgba(255, 255, 255, 0.95)",

            titleColor: "#111827",
            bodyColor: "#374151",

            borderColor: "#e5e7eb",
            borderWidth: 1,

            padding: 8,
            cornerRadius: 6,

            titleFont: {
              size: 11,
              weight: "600",
            },

            bodyFont: {
              size: 11,
            },

            displayColors: true,
            boxPadding: 3,

            callbacks: {
              label: function (context) {
                const value = Number(context.parsed.y) || 0;

                return `${context.dataset.label}: ${value.toLocaleString()}`;
              },
            },
          },
        },

        scales: {
          x: {
            grid: {
              color: gridColor,
            },

            ticks: {
              font: {
                size: 10,
              },
            },

            border: {
              display: false,
            },
          },

          y: {
            beginAtZero: true,

            grid: {
              color: gridColor,
            },

            ticks: {
              font: {
                size: 10,
              },

              callback: (value) => `${value}`,
            },

            border: {
              display: false,
            },
          },
        },
      },
    });

    // HOMEPAGE PREVIOUS YEAR ACTIVITY SUMMARY
    const comparisonDatasets = chartInstances[type].data.datasets || [];

    const previousDataset =
      comparisonDatasets.find((dataset) =>
        /previous/i.test(dataset.label || ""),
      ) || comparisonDatasets[0];

    const previousValues = Array.isArray(data?.prevYear)
      ? prev
      : previousDataset?.data || [];

    updateHomepageActivitySummary("previous", REPORT_MONTHS, previousValues);

    if (typeof onComplete === "function") {
      onComplete();
    }
  }

  function drawMonthlyHoursByYearChart(
    ctx,
    type,
    data,
    animated = false,
    onComplete,
  ) {
    const yearColors = [
      {
        base: "rgba(14, 165, 233, 0.85)",
        light: "rgba(14, 165, 233, 0.45)",
        peak: "rgba(14, 165, 233, 1)",
        border: "#0284c7",
      },
      {
        base: "rgba(139, 92, 246, 0.85)",
        light: "rgba(139, 92, 246, 0.45)",
        peak: "rgba(139, 92, 246, 1)",
        border: "#7c3aed",
      },
      {
        base: "rgba(16, 185, 129, 0.85)",
        light: "rgba(16, 185, 129, 0.45)",
        peak: "rgba(16, 185, 129, 1)",
        border: "#059669",
      },
      {
        base: "rgba(245, 158, 11, 0.85)",
        light: "rgba(245, 158, 11, 0.45)",
        peak: "rgba(245, 158, 11, 1)",
        border: "#d97706",
      },
      {
        base: "rgba(236, 72, 153, 0.85)",
        light: "rgba(236, 72, 153, 0.45)",
        peak: "rgba(236, 72, 153, 1)",
        border: "#db2777",
      },
    ];

    const datasets = Object.entries(data || {}).map(
      ([year, rows], yearIndex) => {
        const monthlyData = Array(12).fill(0);

        (rows || []).forEach(([monthIndex, hours]) => {
          if (
            Number.isInteger(monthIndex) &&
            monthIndex >= 0 &&
            monthIndex < 12
          ) {
            monthlyData[monthIndex] = Number(hours) || 0;
          }
        });

        const peakIndex = getPeakIndex(monthlyData);

        const colors = yearColors[yearIndex % yearColors.length];

        return {
          label: year,
          data: monthlyData,

          backgroundColor: monthlyData.map((value, index) =>
            index === peakIndex
              ? colors.peak
              : createGradient(ctx, colors.base, colors.light),
          ),

          borderColor: colors.border,

          borderWidth: monthlyData.map((value, index) =>
            index === peakIndex ? 2 : 1,
          ),

          borderRadius: 6,
          borderSkipped: false,

          barPercentage: 0.8,
          categoryPercentage: 0.75,

          hoverBackgroundColor: colors.peak,
          hoverBorderColor: colors.border,
          hoverBorderWidth: 1,
        };
      },
    );

    chartInstances[type] = new Chart(ctx, {
      type: "bar",

      data: {
        labels: REPORT_MONTHS,
        datasets,
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,

        animation: animated
          ? {
              duration: 1200,
              easing: "easeOutQuart",
            }
          : false,

        interaction: {
          mode: "index",
          axis: "x",
          intersect: false,
        },

        plugins: {
          legend: {
            display: true,
            position: "top",
          },

          tooltip: {
            enabled: true,
            mode: "index",
            axis: "x",
            intersect: false,

            backgroundColor: "rgba(255, 255, 255, 0.95)",

            titleColor: "#111827",
            bodyColor: "#374151",

            borderColor: "#e5e7eb",
            borderWidth: 1,

            padding: 8,
            cornerRadius: 6,

            titleFont: {
              size: 11,
              weight: "600",
            },

            bodyFont: {
              size: 11,
            },

            displayColors: true,
            boxPadding: 3,

            callbacks: {
              label: function (context) {
                const value = Number(context.parsed.y) || 0;

                return `${context.dataset.label}: ${value.toLocaleString()}`;
              },
            },
          },
        },

        scales: {
          x: {
            grid: {
              color: gridColor,
            },

            ticks: {
              font: {
                size: 10,
              },
            },

            border: {
              display: false,
            },
          },

          y: {
            beginAtZero: true,

            grid: {
              color: gridColor,
            },

            ticks: {
              font: {
                size: 10,
              },

              callback: (value) => `${value}`,
            },

            border: {
              display: false,
            },
          },
        },
      },
    });

    if (typeof onComplete === "function") {
      onComplete();
    }
  }

  function drawDailyOverviewChart(ctx, type, data, animated, onComplete) {
    let chartData;

    // Manager format: [[clientName, hours], ...]
    if (Array.isArray(data)) {
      chartData = {
        labels: data.map(([clientName]) => String(clientName || "")),
        datasets: [
          {
            label: "Hours",
            data: data.map(([, hours]) => Number(hours) || 0),
            backgroundColor: "rgba(59, 130, 246, 0.75)",
            borderColor: "#3b82f6",
            borderWidth: 1,
            borderRadius: 5,
          },
        ],
      };
    } else if (
      data &&
      Array.isArray(data.labels) &&
      Array.isArray(data.datasets)
    ) {
      // Admin format: { labels, datasets }
      chartData = {
        labels: data.labels,
        datasets: data.datasets,
      };
    } else {
      console.error("[Daily Overview] Unsupported chart data:", data);
      return;
    }

    if (!ctx || !chartData.labels.length || !chartData.datasets.length) {
      return;
    }

    chartInstances[type] = new Chart(ctx, {
      type: "bar",

      data: chartData,

      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,

        animation: animated ? { onComplete } : false,

        interaction: {
          mode: "index",
          axis: "y",
          intersect: false,
        },

        plugins: {
          legend: {
            display: chartData.datasets.length > 1,
            position: "top",
          },

          tooltip: {
            enabled: true,
            mode: "index",
            axis: "y",
            intersect: false,

            backgroundColor: "rgba(255, 255, 255, 0.95)",

            titleColor: "#111827",
            bodyColor: "#374151",

            borderColor: "#e5e7eb",
            borderWidth: 1,

            padding: 8,
            cornerRadius: 6,

            titleFont: {
              size: 11,
              weight: "600",
            },

            bodyFont: {
              size: 11,
            },

            displayColors: true,
            boxPadding: 3,

            callbacks: {
              label(context) {
                const value = Number(context.parsed.x) || 0;

                return `${context.dataset.label}: ${value.toLocaleString()} hrs`;
              },
            },
          },
        },

        scales: {
          x: {
            beginAtZero: true,

            grid: {
              color: gridColor,
            },

            ticks: {
              callback: (value) => Number(value).toLocaleString(),
            },

            border: {
              display: false,
            },
          },

          y: {
            grid: {
              display: false,
            },

            border: {
              display: false,
            },
          },
        },
      },
    });
  }

  function drawLineChart(
    ctx,
    type,
    data,
    animated = false,
    chartOpts = {},
    onComplete,
  ) {
    const {
      showLabel = true,
      showPoints = true,
      showTooltip = true,
      showLegend = false,
      showAxes = true,
      showXAxis,
      showYAxis,
      showGrid = true,
    } = chartOpts || {};

    const displayX = showXAxis ?? showAxes;
    const displayY = showYAxis ?? showAxes;

    const labels = data.map((row) => row?.[0] ?? "");
    const values = data.map((row) => Number(row?.[1]) || 0);

    const isMonthly = type === "monthly" || type === "yearly_monthly_hours";

    const isCurrentMonthLog = type === "current_month_log";

    const lineColor = isCurrentMonthLog
      ? "#8b5cf6"
      : isMonthly
        ? "#22c55e"
        : "#0ea5e9";

    const gradientTopColor = isCurrentMonthLog
      ? "rgba(139, 92, 246, 0.5)"
      : isMonthly
        ? "rgba(34, 197, 94, 0.5)"
        : "rgba(14, 165, 233, 0.5)";

    const gradientBottomColor = isCurrentMonthLog
      ? "rgba(237, 233, 254, 0.2)"
      : isMonthly
        ? "rgba(220, 252, 231, 0.2)"
        : "rgba(231, 246, 254, 0.2)";

    const peakIndex = getPeakIndex(values);

    const pointRadius = showPoints
      ? values.map((value, index) => (index === peakIndex ? 7 : 2))
      : 0;

    const pointHoverRadius = showPoints
      ? values.map((value, index) => (index === peakIndex ? 9 : 5))
      : 0;

    chartInstances[type] = new Chart(ctx, {
      type: "line",

      data: {
        labels,

        datasets: [
          {
            label:
              showLabel || showLegend || showTooltip
                ? isMonthly
                  ? "Monthly Data"
                  : "Daily Data"
                : "",

            data: values,

            borderColor: lineColor,

            backgroundColor: createGradient(
              ctx,
              gradientTopColor,
              gradientBottomColor,
            ),

            fill: true,
            tension: 0.4,

            pointRadius,
            pointHoverRadius,

            pointBackgroundColor: values.map((value, index) =>
              index === peakIndex ? lineColor : "#ffffff",
            ),

            pointBorderColor: lineColor,

            pointBorderWidth: values.map((value, index) =>
              index === peakIndex ? 3 : 2,
            ),

            borderWidth: 2,
          },
        ],
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,

        animation: animated ? undefined : false,

        ...(animated && {
          animations: {
            tension: {
              duration: 1500,
              easing: "easeInOutQuart",
              from: 1,
              to: 0.4,
              loop: true,
            },
          },
        }),

        scales: {
          x: {
            display: displayX,

            ticks: {
              font: {
                size: 10,
              },
            },

            border: {
              display: false,
            },

            grid: {
              display: showGrid,
              color: gridColor,
            },
          },

          y: {
            display: displayY,

            beginAtZero: true,

            ticks: {
              font: {
                size: 10,
              },
            },

            border: {
              display: false,
            },

            grid: {
              display: showGrid,
              color: gridColor,
            },
          },
        },

        plugins: {
          legend: {
            display: !!showLegend,
          },

          tooltip: {
            enabled: !!showTooltip,

            mode: "index",
            axis: "x",
            intersect: false,

            backgroundColor: "rgba(255, 255, 255, 0.95)",

            titleColor: "#111827",
            bodyColor: "#374151",

            borderColor: "#e5e7eb",
            borderWidth: 1,

            padding: 8,
            cornerRadius: 6,

            titleFont: {
              size: 11,
              weight: "600",
            },

            bodyFont: {
              size: 11,
            },

            displayColors: true,
            boxPadding: 3,

            callbacks: {
              label: function (context) {
                if (!showLabel && !showLegend) {
                  return `${Number(context.parsed.y).toLocaleString()}`;
                }

                const value = Number(context.parsed.y) || 0;

                return `${context.dataset.label}: ${value.toLocaleString()}`;
              },
            },
          },
        },

        interaction: {
          mode: showTooltip ? "index" : "none",
          axis: "x",
          intersect: false,
        },
      },
    });

    // HOMEPAGE ACTIVITY SUMMARY
    if (type === "monthly") {
      updateHomepageActivitySummary("current", labels, values);
    }

    if (showTooltip && peakIndex >= 0) {
      setTimeout(
        () => {
          if (!chartInstances[type]) {
            return;
          }

          chartInstances[type].setActiveElements([
            {
              datasetIndex: 0,
              index: peakIndex,
            },
          ]);

          chartInstances[type].tooltip.setActiveElements(
            [
              {
                datasetIndex: 0,
                index: peakIndex,
              },
            ],
            {
              x: 0,
              y: 0,
            },
          );

          chartInstances[type].update();
        },
        animated ? 1200 : 0,
      );
    }

    if (typeof onComplete === "function") {
      onComplete();
    }
  }

  function drawClientPaidOwedHistoryChart(
    ctx,
    type,
    yearlyData,
    animated = false,
    chartOpts = {},
    onComplete,
  ) {
    const {
      showLabel = true,
      showTooltip = true,
      showLegend = false,
      showAxes = true,
      showXAxis,
      showYAxis,
      showGrid = true,
    } = chartOpts || {};

    const labels = yearlyData.map((item) => String(item?.year ?? ""));

    const paidHours = yearlyData.map((item) => Number(item?.hoursPaid) || 0);

    const owedHours = yearlyData.map((item) => Number(item?.hoursOwed) || 0);

    const paidPeakIndex = getPeakIndex(paidHours);
    const owedPeakIndex = getPeakIndex(owedHours);

    chartInstances[type] = new Chart(ctx, {
      type: "bar",

      data: {
        labels,

        datasets: [
          {
            label: showLabel ? "Paid Hours" : "",
            data: paidHours,

            backgroundColor: paidHours.map((value, index) =>
              index === paidPeakIndex
                ? "rgba(14, 165, 233, 1)"
                : createGradient(
                    ctx,
                    "rgba(14, 165, 233, 0.9)",
                    "rgba(14, 165, 233, 0.5)",
                  ),
            ),

            borderColor: "#0ea5e9",
            borderWidth: paidHours.map((value, index) =>
              index === paidPeakIndex ? 2 : 1,
            ),

            borderRadius: 6,
            borderSkipped: false,

            barPercentage: 0.8,
            categoryPercentage: 0.75,

            hoverBackgroundColor: "rgba(14, 165, 233, 1)",
            hoverBorderColor: "#0284c7",
            hoverBorderWidth: 1,
          },

          {
            label: showLabel ? "Owed Hours" : "",
            data: owedHours,

            backgroundColor: owedHours.map((value, index) =>
              index === owedPeakIndex
                ? "rgba(249, 115, 22, 1)"
                : createGradient(
                    ctx,
                    "rgba(249, 115, 22, 0.9)",
                    "rgba(249, 115, 22, 0.5)",
                  ),
            ),

            borderColor: "#f97316",
            borderWidth: owedHours.map((value, index) =>
              index === owedPeakIndex ? 2 : 1,
            ),

            borderRadius: 6,
            borderSkipped: false,

            barPercentage: 0.8,
            categoryPercentage: 0.75,

            hoverBackgroundColor: "rgba(249, 115, 22, 1)",
            hoverBorderColor: "#ea580c",
            hoverBorderWidth: 1,
          },
        ],
      },

      options: {
        indexAxis: "y", // <-- makes it horizontal

        responsive: true,
        maintainAspectRatio: false,
        resizeDelay: 100,

        animation: animated ? undefined : false,

        ...(animated && {
          animations: {
            x: {
              duration: 1200,
              easing: "easeOutQuart",
              from: 0,
            },
          },
        }),

        interaction: {
          mode: "index",
          axis: "y", // match indexAxis
          intersect: false,
        },

        plugins: {
          legend: {
            display: !!showLegend,
          },

          tooltip: {
            enabled: !!showTooltip,

            mode: "index",
            axis: "y",
            intersect: false,

            backgroundColor: "rgba(255, 255, 255, 0.95)",

            titleColor: "#111827",
            bodyColor: "#374151",

            borderColor: "#e5e7eb",
            borderWidth: 1,

            padding: 8,
            cornerRadius: 6,

            titleFont: {
              size: 11,
              weight: "600",
            },

            bodyFont: {
              size: 11,
            },

            displayColors: true,
            boxPadding: 3,

            callbacks: {
              title: (items) => `Year: ${items[0]?.label || ""}`,

              label: (item) => {
                const value = Number(item.parsed.x) || 0;

                return `${item.dataset.label}: ${value.toLocaleString()} hrs`;
              },
            },
          },
        },

        scales: {
          x: {
            display: showXAxis ?? showAxes,

            beginAtZero: true,

            ticks: {
              font: {
                size: 10,
              },

              callback: (value) => `${value} hrs`,
            },

            border: {
              display: false,
            },

            grid: {
              display: showGrid,
              color: gridColor,
            },
          },

          y: {
            display: showYAxis ?? showAxes,

            ticks: {
              font: {
                size: 10,
              },
            },

            border: {
              display: false,
            },

            grid: {
              display: showGrid,
              color: gridColor,
            },
          },
        },
      },
    });

    if (typeof onComplete === "function") {
      onComplete();
    } else {
      hideChartLoading(type);
    }
  }

  function drawMonthlyTargetChart(
    ctx,
    type,
    data,
    animated = false,
    onComplete,
  ) {
    let chartData;

    if (Array.isArray(data)) {
      // Manager data
      chartData = {
        labels: data.map((item) => item.month),

        datasets: [
          {
            label: "Actual Hours",
            data: data.map((item) => item.actual),
            type: "bar",
            borderWidth: 1,
          },
          {
            label: "Monthly Target",
            data: data.map((item) => item.target),
            type: "line",
            borderWidth: 2,
            pointRadius: 3,
            fill: false,
          },
        ],
      };
    } else {
      // Admin data (already normalized)
      chartData = {
        labels: data.labels || [],
        datasets: data.datasets || [],
      };
    }

    destroyChart(type);

    chartInstances[type] = new Chart(ctx, {
      type: "bar",

      data: chartData,

      options: {
        responsive: true,
        maintainAspectRatio: false,

        animation: animated ? undefined : false,

        interaction: {
          mode: "index",
          intersect: false,
        },

        plugins: {
          legend: {
            display: true,
          },

          tooltip: {
            enabled: true,
            mode: "index",
            axis: "x",
            intersect: false,

            backgroundColor: "rgba(255, 255, 255, 0.95)",

            titleColor: "#111827",
            bodyColor: "#374151",

            borderColor: "#e5e7eb",
            borderWidth: 1,

            padding: 8,
            cornerRadius: 6,

            titleFont: {
              size: 11,
              weight: "600",
            },

            bodyFont: {
              size: 11,
            },

            displayColors: true,
            boxPadding: 3,
            callbacks: {
              label(context) {
                const value = Number(context.parsed.y) || 0;

                return `${context.dataset.label}: ${value.toFixed(2)} hrs`;
              },
            },
          },
        },

        scales: {
          x: {
            title: {
              display: true,
              text: "Month",
            },
          },

          y: {
            beginAtZero: true,

            title: {
              display: true,
              text: "Hours",
            },

            ticks: {
              callback(value) {
                return `${value} hrs`;
              },
            },
          },
        },
      },
    });

    if (typeof onComplete === "function") {
      onComplete();
    }
  }

  function drawClientMonthlyHoursChart(
    ctx,
    type,
    data,
    animated = false,
    onComplete,
  ) {
    const years = Object.keys(data || {});

    const year = years[0];

    const rows = data?.[year] || [];

    const labels = Array.from({ length: 12 }, (_, index) =>
      new Date(2000, index, 1).toLocaleString("en-US", { month: "short" }),
    );

    const values = Array(12).fill(0);

    rows.forEach(([monthIndex, hours]) => {
      const index = Number(monthIndex) - 1;

      if (index >= 0 && index < 12) {
        values[index] = Number(hours) || 0;
      }
    });

    destroyChart(type);

    chartInstances[type] = new Chart(ctx, {
      type: "bar",

      data: {
        labels,

        datasets: [
          {
            label: `${year} Hours`,
            data: values,
            borderWidth: 1,
          },
        ],
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,

        animation: animated ? undefined : false,

        scales: {
          y: {
            beginAtZero: true,
          },
        },

        plugins: {
          legend: {
            display: false,
          },
        },
      },
    });

    if (typeof onComplete === "function") {
      onComplete();
    } else {
      hideChartLoading(type);
    }
  }

  function drawClientDailyHoursChart(
    ctx,
    type,
    data,
    animated = false,
    onComplete,
  ) {
    const labels = data.map((row) => String(row[0]));
    const values = data.map((row) => Number(row[1]) || 0);

    destroyChart(type);

    chartInstances[type] = new Chart(ctx, {
      type: "bar",

      data: {
        labels,

        datasets: [
          {
            label: "Hours",
            data: values,
            borderWidth: 1,
          },
        ],
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,

        animation: animated ? undefined : false,

        scales: {
          y: {
            beginAtZero: true,
          },

          x: {
            ticks: {
              autoSkip: true,
              maxTicksLimit: 15,
            },
          },
        },

        plugins: {
          legend: {
            display: false,
          },
        },
      },
    });

    if (typeof onComplete === "function") {
      onComplete();
    } else {
      hideChartLoading(type);
    }
  }

  function updateHomepageActivitySummary(period, labels = [], values = []) {
    const summary = document.getElementById(`homepage-${period}-year-summary`);

    if (!summary) {return;}

    const metrics = {
      total: summary.querySelector(
        `[data-homepage-chart-metric="${period}-total"]`,
      ),
      average: summary.querySelector(
        `[data-homepage-chart-metric="${period}-average"]`,
      ),
      peak: summary.querySelector(
        `[data-homepage-chart-metric="${period}-peak"]`,
      ),
      peakHours: summary.querySelector(
        `[data-homepage-chart-metric="${period}-peak-hours"]`,
      ),
    };

    const numberFormat = new Intl.NumberFormat("en-PH", {
      maximumFractionDigits: 2,
    });

    const monthlyValues = values.map((value) => Number(value) || 0);
    const total = monthlyValues.reduce((sum, value) => sum + value, 0);

    // Average only across months with recorded activity.
    const activeMonths = monthlyValues.filter((value) => value > 0);
    const average = activeMonths.length ? total / activeMonths.length : 0;

    const peakIndex = getPeakIndex(monthlyValues);
    const peakValue = peakIndex >= 0 ? monthlyValues[peakIndex] : 0;

    if (metrics.total) {
      metrics.total.textContent = numberFormat.format(total);
    }

    if (metrics.average) {
      metrics.average.textContent = activeMonths.length
        ? numberFormat.format(average)
        : "--";
    }

    if (metrics.peak) {
      metrics.peak.textContent =
        peakValue > 0 ? String(labels[peakIndex] || "--") : "--";
    }

    if (metrics.peakHours) {
      metrics.peakHours.textContent =
        peakValue > 0
          ? `${numberFormat.format(peakValue)} hrs`
          : "No recorded activity";
    }
  }

  // --------------------------------------------------
  // HELPERS
  // --------------------------------------------------

  function hasChartInstance(chartType) {
    return !!chartInstances[chartType];
  }

  async function requestDailyOverviewChart(
    cacheKey,
    startDate,
    endDate,
    backgroundRefresh = false,
    previousData = null,
  ) {
    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        cacheKey,
        "updateDailyOverviewChartRange",
        [sessionId, signature, startDate, endDate],
        (data) => {
          hideChartLoading("daily_overview");

          if (!Array.isArray(data)) {
            if (!backgroundRefresh) {
              animateChart("daily_overview", false);
            }

            console.error("[Daily Overview] Invalid chart data.", data);
            return;
          }

          // Skip unchanged background refreshes.
          if (
            backgroundRefresh &&
            JSON.stringify(previousData) === JSON.stringify(data)
          ) {
            return;
          }

          // No data available.
          if (!data.length) {
            showEmptyState("daily_overview");

            if (!backgroundRefresh) {
              animateChart("daily_overview", false);
            }

            return;
          }

          // Clear previous empty state before drawing.
          clearEmptyState("daily_overview");

          drawChart("daily_overview", data, false, false);

          if (!backgroundRefresh) {
            animateChart("daily_overview", false);
          }
        },
        false,
        backgroundRefresh,
      );
    } catch (error) {
      hideChartLoading("daily_overview");

      if (handleInvalidSessionError(error)) {
        return;
      }

      if (!backgroundRefresh) {
        animateChart("daily_overview", false);
      }

      console.error("[Daily Overview] Failed to load chart:", error);

      if (!backgroundRefresh) {
        AppUtils.showError(
          error?.message || "Failed to load Daily Overview chart.",
        );
      }
    }
  }

  function fillMonthlyData(data) {
    const values = Array(12).fill(0);

    data.forEach((row) => {
      if (!Array.isArray(row) || row.length < 2) {
        return;
      }

      const monthName = String(row[0] || "").split(" ")[0];
      const monthNumber = MONTH_MAP[monthName];

      if (!monthNumber) {
        return;
      }

      values[monthNumber - 1] = Number(row[1]) || 0;
    });

    return values;
  }

  function resizeAllCharts() {
    Object.values(chartInstances).forEach((chart) => {
      chart.resize();
    });
  }

  function animateChart(type, enabled = true, duration = 1800) {
    const chart = chartInstances[type];

    if (!chart) {
      return;
    }

    // Stop animation
    if (!enabled) {
      chart.options.animation = false;
      chart.options.animations = {};

      if (chart._waveAnimation) {
        cancelAnimationFrame(chart._waveAnimation);
        chart._waveAnimation = null;
      }

      if (chart._waveOriginalData) {
        chart.data.datasets[0].data = [...chart._waveOriginalData];
        chart._waveOriginalData = null;
      }

      chart.update("none");
      return;
    }

    // Prevent multiple wave animations
    if (chart._waveAnimation) {
      return;
    }

    const dataset = chart.data.datasets[0];

    // Preserve original values
    chart._waveOriginalData = [...dataset.data];

    const originalData = chart._waveOriginalData;
    const startTime = performance.now();

    function wave(time) {
      if (!chartInstances[type]) {
        return;
      }

      const elapsed = time - startTime;
      const progress = (elapsed % duration) / duration;

      dataset.data = originalData.map((value, index) => {
        const wave = Math.sin(index * 0.7 + progress * Math.PI * 2) * 0.025;

        return value * (1 + wave);
      });

      chart.update("none");

      chart._waveAnimation = requestAnimationFrame(wave);
    }

    chart._waveAnimation = requestAnimationFrame(wave);
  }

  function getPeakIndex(values) {
    if (!values?.length) {
      return -1;
    }

    return values.reduce(
      (maxIndex, value, index, array) =>
        value > array[maxIndex] ? index : maxIndex,
      0,
    );
  }

  function createGradient(ctx, startColor, endColor) {
    if (!startColor || !endColor) {
      console.warn("Invalid gradient colors:", {
        startColor,
        endColor,
      });

      return startColor || endColor || "rgba(14, 165, 233, 0.5)";
    }

    const height = ctx.canvas.height || 300;

    const gradient = ctx.createLinearGradient(0, 0, 0, height);

    gradient.addColorStop(0, startColor);
    gradient.addColorStop(1, endColor);

    return gradient;
  }

  const gridColor = (context) => {
    const tickCount = context.scale?.ticks?.length || 1;
    const index = context.index || 0;

    const ratio = tickCount > 1 ? index / (tickCount - 1) : 0;

    const alpha = 0.04 - ratio * 0.025;

    return `rgba(0, 0, 0, ${alpha})`;
  };

  function createChartCanvas(chartDiv, type) {
    if (!chartDiv) {
      return null;
    }

    /*
     * Remove any existing canvas/chart DOM.
     */
    chartDiv.replaceChildren();

    const canvas = document.createElement("canvas");

    canvas.id = `chartCanvas_${type}`;
    canvas.setAttribute("aria-label", `${type} chart`);

    /*
     * Make sure Chart.js has a proper responsive container.
     */
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";

    chartDiv.appendChild(canvas);

    return canvas;
  }

  function showChartLoading(chartType) {
    if (!hasChartInstance(chartType)) {
      return;
    }

    animateChart(chartType, true, 1800);

    $(`#chart-${chartType}-loading`).removeClass("d-none");

    const filters = document.querySelector(
      `.admin-chart-filters[data-admin-chart="${chartType}"]`,
    );

    if (filters) {
      $(filters).find("select").prop("disabled", true);
      $(filters).find("select").trigger("change.select2");
    }
  }

  function hideChartLoading(chartType) {
    animateChart(chartType, false);

    $(`#chart-${chartType}-loading`).addClass("d-none");

    const filters = document.querySelector(
      `.admin-chart-filters[data-admin-chart="${chartType}"]`,
    );

    if (filters) {
      $(filters).find("select").prop("disabled", false);
      $(filters).find("select").trigger("change.select2");
    }
  }

  function showEmptyState(
    chartType,
    {
      title = "Nothing to visualize yet",
      message = "There isn't enough recorded data to generate this chart. Once activity is recorded, your analytics will appear here.",
      icon = "pe-7s-graph",
      footer = "Chart data will appear automatically",
    } = {},
  ) {
    const chartDiv =
      typeof chartType === "string"
        ? document.getElementById(
            chartType.startsWith("chart-") ? chartType : `chart-${chartType}`,
          )
        : chartType;

    if (!chartDiv) {
      return;
    }

    // Destroy any existing chart.
    const chartId = chartDiv.id.replace(/^chart-/, "");

    destroyChart(chartId);

    chartDiv.innerHTML = `
      <div class="chart-empty-state">

        ${
          icon
            ? `
              <div class="chart-empty-icon">
                <i class="${icon}"></i>
              </div>
            `
            : ""
        }

        ${title ? `<div class="chart-empty-title">${title}</div>` : ""}

        ${message ? `<div class="chart-empty-message">${message}</div>` : ""}

        ${
          footer
            ? `
              <div class="chart-empty-footer">
                <i class="pe-7s-info"></i>
                <span>${footer}</span>
              </div>
            `
            : ""
        }

      </div>
    `;

    chartDiv.classList.add("chart-empty-container");
  }

  function clearEmptyState(chartType) {
    const chartDiv =
      typeof chartType === "string"
        ? document.getElementById(
            chartType.startsWith("chart-") ? chartType : `chart-${chartType}`,
          )
        : chartType;

    if (!chartDiv) {
      return;
    }

    chartDiv.classList.remove("chart-empty-container");
  }

  function destroyChart(type) {
    if (!chartInstances[type]) {
      return;
    }

    chartInstances[type].destroy();

    delete chartInstances[type];
  }

  function destroyAllCharts() {
    Object.keys(animationFrames).forEach((type) => {
      cancelAnimationFrame(animationFrames[type]);
      delete animationFrames[type];
    });

    Object.keys(chartInstances).forEach((type) => {
      destroyChart(type);
    });
  }

  // admin

  function getAdminChartState(chartType) {
    if (!adminChartState.charts[chartType]) {
      adminChartState.charts[chartType] = {
        mode: "overall",
        managerId: "",
        data: null,
      };
    }

    return adminChartState.charts[chartType];
  }

  function updateAdminManagers(managers) {
    if (!Array.isArray(managers)) {
      return;
    }

    const current = JSON.stringify(adminChartState.managers);
    const incoming = JSON.stringify(managers);

    if (current === incoming) {
      return;
    }

    adminChartState.managers = managers;

    // Update manager options in every admin chart filter.
    document.querySelectorAll(".admin-chart-filters").forEach((container) => {
      populateAdminChartFilters(container.dataset.adminChart);
    });
  }

  async function loadAdminChartData(
    chartType,
    serverFunction,
    cacheKey,
    extraArgs = [],
  ) {
    const cached = AppUtils.cacheGet(cacheKey);

    // Render cached data immediately, then refresh in the background.
    if (cached) {
      hideChartLoading(chartType);

      if (isValidAdminChartData(chartType, cached)) {
        updateAdminChartData(chartType, cached);

        refreshAdminChartDataInBackground(
          chartType,
          serverFunction,
          cacheKey,
          cached,
          extraArgs,
        );

        return;
      }
    }

    showChartLoading(chartType);

    fetchAdminChartData(chartType, serverFunction, cacheKey, extraArgs);
  }

  async function fetchAdminChartData(
    chartType,
    serverFunction,
    cacheKey,
    extraArgs = [],
  ) {
    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        cacheKey,
        serverFunction,
        [sessionId, signature, ...extraArgs],
        (data) => {
          hideChartLoading(chartType);

          if (!isValidAdminChartData(chartType, data)) {
            console.error(
              `[Admin Chart] Invalid ${chartType} chart data.`,
              data,
            );
            return;
          }

          updateAdminChartData(chartType, data);
        },
      );
    } catch (error) {
      hideChartLoading(chartType);

      if (handleInvalidSessionError(error)) {
        return;
      }

      console.error(`[Admin Chart] Failed to load ${chartType}:`, error);

      AppUtils.showError(
        error?.message || `Failed to load admin ${chartType} chart.`,
      );
    }
  }

  async function refreshAdminChartDataInBackground(
    chartType,
    serverFunction,
    cacheKey,
    cached,
    extraArgs = [],
  ) {
    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        cacheKey,
        serverFunction,
        [sessionId, signature, ...extraArgs],
        (data) => {
          if (!isValidAdminChartData(chartType, data)) {
            return;
          }

          // Ignore volatile metadata such as generatedAt when comparing.
          const previous = getComparableAdminChartData(chartType, cached);
          const fresh = getComparableAdminChartData(chartType, data);

          if (JSON.stringify(previous) === JSON.stringify(fresh)) {
            return;
          }

          updateAdminChartData(chartType, data);
        },
        false,
        true,
      );
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      console.error(
        `[Admin Chart] Background refresh failed for ${chartType}:`,
        error,
      );
    }
  }

  function getComparableAdminChartData(chartType, data) {
    switch (chartType) {
      case "monthly":
      case "daily_overview":
        return {
          labels: data.labels,
          managers: data.managers,
          overall: data.overall,
        };

      case "monthly-prev-merged":
        return {
          managers: data.managers,
          overall: data.overall,
        };

      case "current_month_log":
        return {
          labels: data.labels,
          managers: data.managers,
          overall: data.overall,
        };

      case "yearly_monthly_hours":
        return {
          labels: data.labels,
          managers: data.managers,
          overall: data.overall,
        };

      case "monthly_hours_by_year":
        return {
          years: data.years,
          labels: data.labels,
          managers: data.managers,
          overall: data.overall,
        };

      case "hourly":
        return {
          labels: data.labels,
          managers: data.managers,
          overall: data.overall,
        };

      case "monthly_target_hours":
        return {
          labels: data.labels,
          managers: data.managers,
          overall: data.overall,
        };

      default:
        return data;
    }
  }

  function populateAdminChartFilters(chartType) {
    const container = document.querySelector(
      `.admin-chart-filters[data-admin-chart="${chartType}"]`,
    );

    if (!container) {
      return;
    }

    const state = getAdminChartState(chartType);
    const selection = container.querySelector(".admin-chart-selection");
    const managerGroup = selection?.querySelector(".admin-manager-options");

    if (!selection || !managerGroup) {
      return;
    }

    const managers = adminChartState.managers || [];
    const previousMode = state.mode;
    const previousManagerId = state.managerId;

    // Rebuild manager options.
    managerGroup.replaceChildren();

    managers.forEach((manager) => {
      managerGroup.append(
        new Option(manager.managerName, `manager:${manager.managerId}`),
      );
    });

    // Preserve the previous manager selection if it still exists.
    const managerExists = managers.some(
      (manager) => manager.managerId === previousManagerId,
    );

    state.managerId = managerExists ? previousManagerId : "";

    if (previousMode === "manager" && !state.managerId) {
      state.mode = "overall";
    }

    // Restore the selected value before initializing Select2.
    selection.value =
      state.mode === "manager" && state.managerId
        ? `manager:${state.managerId}`
        : state.mode;

    // Reinitialize using the existing module.
    Select2Module.init(selection);
  }

  function bindAdminChartEvents() {
    document.querySelectorAll(".admin-chart-filters").forEach((container) => {
      if (container.dataset.eventsBound === "true") {
        return;
      }

      const chartType = container.dataset.adminChart;
      const selection = container.querySelector(".admin-chart-selection");

      if (!chartType || !selection) {
        return;
      }

      $(selection)
        .off("change.adminChart")
        .on("change.adminChart", function () {
          const state = getAdminChartState(chartType);
          const value = this.value;

          if (value.startsWith("manager:")) {
            state.mode = "manager";
            state.managerId = value.substring("manager:".length);
          } else {
            state.mode = value;
            state.managerId = "";
          }

          renderAdminChart(chartType);
        });

      container.dataset.eventsBound = "true";
    });
  }

  function renderAdminChart(chartType) {
    switch (chartType) {
      case "monthly":
        return renderAdminMonthlyChart();

      case "monthly-prev-merged":
        return renderAdminMonthlyComparisonChart();

      case "daily_overview":
        return renderAdminDailyOverviewChart();

      case "current_month_log":
        return renderAdminCurrentMonthLogChart();

      case "yearly_monthly_hours":
        return renderAdminYearlyMonthlyHoursChart();

      case "monthly_hours_by_year":
        return renderAdminMonthlyHoursByYearChart();

      case "hourly":
        return renderAdminHourlyChart();

      case "monthly_target_hours":
        return renderAdminMonthlyTargetChart();
    }
  }

  function updateAdminChartData(chartType, data) {
    const state = getAdminChartState(chartType);

    state.data = data;

    updateAdminManagers(data.managers || []);

    bindAdminChartEvents();
    populateAdminChartFilters(chartType);

    renderAdminChart(chartType);
  }

  function isValidAdminChartData(chartType, data) {
    if (!data || typeof data !== "object") {
      return false;
    }

    switch (chartType) {
      case "monthly":
        return Array.isArray(data.labels);

      case "monthly-prev-merged":
        return (
          data.overall &&
          Array.isArray(data.overall.prevYear) &&
          Array.isArray(data.overall.currentYear) &&
          Array.isArray(data.managers)
        );

      case "daily_overview":
        return (
          Array.isArray(data.labels) &&
          Array.isArray(data.managers) &&
          Array.isArray(data.overall) &&
          data.labels.length === data.overall.length &&
          data.managers.every(
            (manager) =>
              manager &&
              typeof manager.managerId === "string" &&
              Array.isArray(manager.data) &&
              manager.data.length === data.labels.length,
          )
        );

      case "current_month_log":
        return (
          Array.isArray(data.labels) &&
          Array.isArray(data.managers) &&
          Array.isArray(data.overall) &&
          data.managers.every(
            (manager) =>
              Array.isArray(manager.data) &&
              manager.data.length === data.labels.length,
          ) &&
          data.overall.length === data.labels.length
        );

      case "yearly_monthly_hours":
        return (
          Array.isArray(data.labels) &&
          Array.isArray(data.managers) &&
          Array.isArray(data.overall) &&
          data.managers.every(
            (manager) =>
              Array.isArray(manager.data) &&
              manager.data.length === data.labels.length,
          ) &&
          data.overall.length === data.labels.length
        );

      case "monthly_hours_by_year":
        return (
          Array.isArray(data.years) &&
          Array.isArray(data.labels) &&
          data.labels.length === 12 &&
          Array.isArray(data.managers) &&
          data.overall &&
          typeof data.overall === "object" &&
          data.years.every(
            (year) =>
              Array.isArray(data.overall[year]) &&
              data.overall[year].length === 12,
          ) &&
          data.managers.every(
            (manager) =>
              manager.data &&
              data.years.every(
                (year) =>
                  Array.isArray(manager.data[year]) &&
                  manager.data[year].length === 12,
              ),
          )
        );

      case "hourly":
        return (
          Array.isArray(data.labels) &&
          Array.isArray(data.managers) &&
          data.overall &&
          data.managers.every(
            (manager) =>
              manager.managerId &&
              manager.data &&
              data.labels.every((label) =>
                Number.isFinite(Number(manager.data[label] ?? 0)),
              ),
          ) &&
          data.labels.every((label) =>
            Number.isFinite(Number(data.overall[label] ?? 0)),
          )
        );

      case "monthly_target_hours":
        return (
          Array.isArray(data.labels) &&
          Array.isArray(data.managers) &&
          Array.isArray(data.overall) &&
          data.overall.every(
            (item) =>
              item &&
              typeof item.month === "string" &&
              Number.isFinite(Number(item.actual)) &&
              Number.isFinite(Number(item.target)),
          ) &&
          data.managers.every(
            (manager) =>
              manager.managerId &&
              Array.isArray(manager.data) &&
              manager.data.every(
                (item) =>
                  item &&
                  typeof item.month === "string" &&
                  Number.isFinite(Number(item.actual)) &&
                  Number.isFinite(Number(item.target)),
              ),
          )
        );
    }

    return false;
  }

  //admin charts

  function loadAdminMonthlyChart() {
    loadAdminChartData(
      "monthly",
      "getAdminMonthlyChartData",
      "adminChartData_monthly",
    );
  }

  function loadAdminMonthlyComparisonChart() {
    loadAdminChartData(
      "monthly-prev-merged",
      "getAdminMonthlyComparisonChartData",
      "adminChartData_monthly_prev_merged",
    );
  }

  function renderAdminMonthlyChart() {
    const state = getAdminChartState("monthly");
    const data = state.data;

    if (!data) {
      return;
    }

    const chartDiv = document.getElementById("chart-monthly");

    if (!chartDiv) {
      return;
    }

    const { labels, managers, overall } = data;

    destroyChart("adminMonthly");

    if (!labels?.length) {
      showEmptyState(chartDiv, {
        title: "No monthly data available",
        message:
          "Monthly hours will appear here when managers have recorded activity.",
      });
      return;
    }

    let datasets = [];

    const canvas = createChartCanvas(chartDiv, "adminMonthly");

    if (!canvas) {
      return;
    }

    const ctx = canvas.getContext("2d");

    if (state.mode === "overall") {
      datasets = [
        {
          label: "Combined Hours",
          data: overall || [],
          borderColor: "#22c55e",
          backgroundColor: "rgba(34, 197, 94, 0.12)",
          pointBackgroundColor: "#22c55e",
          pointBorderColor: "#ffffff",
          pointBorderWidth: 2,
          pointRadius: 4,
          pointHoverRadius: 7,
          borderWidth: 2.5,
          tension: 0.35,
          fill: true,
        },
      ];
    } else if (state.mode === "manager") {
      const manager = managers.find(
        (item) => item.managerId === state.managerId,
      );

      if (!manager) {
        showEmptyState(chartDiv, {
          title: "Select a manager",
          message: "Choose a manager to view their monthly hours.",
        });
        return;
      }

      datasets = [createAdminMonthlyDataset(manager, 0, ctx)];
    } else if (state.mode === "comparison") {
      datasets = managers.map((manager, index) =>
        createAdminMonthlyDataset(manager, index, ctx),
      );
    }

    if (!datasets.length) {
      showEmptyState(chartDiv, {
        title: "No manager data available",
        message: "There are no manager datasets to display.",
      });
      return;
    }

    clearEmptyState(chartDiv);

    chartInstances.adminMonthly = new Chart(ctx, {
      type: "line",

      data: {
        labels,
        datasets,
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,

        animation: false,

        interaction: {
          mode: "index",
          axis: "x",
          intersect: false,
        },

        plugins: {
          legend: {
            display: datasets.length > 1,
            position: "top",
          },

          tooltip: {
            enabled: true,
            mode: "index",
            axis: "x",
            intersect: false,

            backgroundColor: "rgba(255, 255, 255, 0.95)",

            titleColor: "#111827",
            bodyColor: "#374151",

            borderColor: "#e5e7eb",
            borderWidth: 1,

            padding: 8,
            cornerRadius: 6,

            titleFont: {
              size: 11,
              weight: "600",
            },

            bodyFont: {
              size: 11,
            },

            displayColors: true,
            boxPadding: 3,

            callbacks: {
              label(context) {
                const value = Number(context.parsed.y) || 0;

                return `${context.dataset.label}: ${value.toLocaleString()} hrs`;
              },
            },
          },
        },

        scales: {
          x: {
            grid: {
              color: gridColor,
            },

            ticks: {
              font: {
                size: 10,
              },
            },

            border: {
              display: false,
            },
          },

          y: {
            beginAtZero: true,

            grid: {
              color: gridColor,
            },

            ticks: {
              font: {
                size: 10,
              },

              callback: (value) => Number(value).toLocaleString(),
            },

            border: {
              display: false,
            },
          },
        },
      },
    });
  }

  function renderAdminMonthlyComparisonChart() {
    const state = getAdminChartState("monthly-prev-merged");
    const data = state.data;

    if (!data) {
      return;
    }

    const chartDiv = document.getElementById("chart-monthly-prev-merged");

    if (!chartDiv) {
      return;
    }

    const { managers, overall } = data;

    if (state.mode === "overall") {
      if (!overall) {
        return;
      }

      destroyChart("monthly-prev-merged");

      drawChart(
        "monthly-prev-merged",
        {
          prevYear: overall.prevYear || [],
          currentYear: overall.currentYear || [],
        },
        false,
        false,
      );

      return;
    }

    if (state.mode === "manager") {
      const manager = managers.find(
        (item) => item.managerId === state.managerId,
      );

      if (!manager) {
        destroyChart("monthly-prev-merged");

        showEmptyState(chartDiv, {
          title: "Select a manager",
          message: "Choose a manager to view their yearly comparison.",
        });

        return;
      }

      clearEmptyState(chartDiv);

      drawChart(
        "monthly-prev-merged",
        {
          prevYear: manager.prevYear || [],
          currentYear: manager.currentYear || [],
        },
        false,
        false,
      );

      return;
    }

    if (state.mode === "comparison") {
      destroyChart("monthly-prev-merged");

      clearEmptyState(chartDiv);

      const canvas = createChartCanvas(chartDiv, "monthly-prev-merged");

      if (!canvas) {
        return;
      }

      const ctx = canvas.getContext("2d");

      const datasets = [];

      managers.forEach((manager, index) => {
        datasets.push(
          ...createAdminYearComparisonDatasets(manager, index, ctx),
        );
      });

      if (!datasets.length) {
        destroyChart("monthly-prev-merged");

        showEmptyState(chartDiv, {
          title: "No manager data available",
          message: "There are no manager datasets to compare.",
        });

        return;
      }

      drawMonthlyComparisonChart(
        ctx,
        "monthly-prev-merged",
        { datasets },
        false,
      );
    }
  }

  function createAdminMonthlyDataset(manager, index, ctx) {
    const colors = [
      "#0ea5e9",
      "#8b5cf6",
      "#10b981",
      "#f59e0b",
      "#ec4899",
      "#ef4444",
      "#64748b",
      "#14b8a6",
    ];

    const color = colors[index % colors.length];

    const rgb = color
      .match(/\w\w/g)
      .slice(0, 3)
      .map((value) => parseInt(value, 16));

    const gradient = createGradient(
      ctx,
      `rgba(${rgb.join(", ")}, 0.30)`,
      `rgba(${rgb.join(", ")}, 0.02)`,
    );

    return {
      label: manager.managerName,
      data: manager.data || [],

      borderColor: color,
      backgroundColor: gradient,

      pointBackgroundColor: color,
      pointBorderColor: "#ffffff",
      pointBorderWidth: 2,

      pointRadius: 3,
      pointHoverRadius: 6,

      borderWidth: 2,
      tension: 0.35,
      fill: true,
    };
  }

  function createAdminYearComparisonDatasets(manager, index, ctx) {
    const colors = [
      {
        previous: "#0ea5e9",
        current: "#38bdf8",
      },
      {
        previous: "#8b5cf6",
        current: "#a78bfa",
      },
      {
        previous: "#10b981",
        current: "#34d399",
      },
      {
        previous: "#f59e0b",
        current: "#fbbf24",
      },
      {
        previous: "#ec4899",
        current: "#f472b6",
      },
      {
        previous: "#ef4444",
        current: "#f87171",
      },
      {
        previous: "#64748b",
        current: "#94a3b8",
      },
      {
        previous: "#14b8a6",
        current: "#2dd4bf",
      },
    ];

    const palette = colors[index % colors.length];

    const previous = fillMonthlyData(manager.prevYear || []);
    const current = fillMonthlyData(manager.currentYear || []);

    const previousPeak = getPeakIndex(previous);
    const currentPeak = getPeakIndex(current);

    function makeDataset(label, values, color, peakIndex) {
      const rgba = color
        .match(/\w\w/g)
        .slice(0, 3)
        .map((value) => parseInt(value, 16));

      return {
        label,
        data: values,

        backgroundColor: values.map((value, i) =>
          i === peakIndex
            ? color
            : createGradient(
                ctx,
                `rgba(${rgba.join(", ")}, 0.9)`,
                `rgba(${rgba.join(", ")}, 0.5)`,
              ),
        ),

        borderColor: color,

        borderWidth: values.map((value, i) => (i === peakIndex ? 2 : 1)),

        borderRadius: 6,
        borderSkipped: false,

        barPercentage: 0.8,
        categoryPercentage: 0.75,

        hoverBackgroundColor: color,
        hoverBorderColor: color,
        hoverBorderWidth: 1,
      };
    }

    return [
      makeDataset(
        `${manager.managerName} — Previous Year`,
        previous,
        palette.previous,
        previousPeak,
      ),

      makeDataset(
        `${manager.managerName} — Current Year`,
        current,
        palette.current,
        currentPeak,
      ),
    ];
  }

  //daily-overview page admin chart
  function loadAdminDailyOverviewChart(startDate, endDate) {
    if (!startDate || !endDate) {
      return;
    }

    const cacheKey = `adminDailyOverview_${startDate}_${endDate}`;

    loadAdminChartData(
      "daily_overview",
      "getAdminDailyOverviewChartRange",
      cacheKey,
      [startDate, endDate],
    );
  }

  function renderAdminDailyOverviewChart() {
    const state = getAdminChartState("daily_overview");
    const data = state.data;

    if (!data) {
      return;
    }

    const chartDiv = document.getElementById("chart-daily_overview");

    if (!chartDiv) {
      return;
    }

    const { labels = [], managers = [], overall = [] } = data;

    destroyChart("daily_overview");

    if (!labels.length) {
      showEmptyState(chartDiv, {
        title: "No activity data available",
        message:
          "Recorded client hours will appear here when managers have activity within the selected date range.",
      });

      return;
    }

    let datasets = [];

    if (state.mode === "overall") {
      datasets = [
        {
          label: "Combined Hours",
          data: overall,
          backgroundColor: "rgba(59, 130, 246, 0.75)",
          borderColor: "#3b82f6",
          borderWidth: 1,
          borderRadius: 5,
        },
      ];
    } else if (state.mode === "manager") {
      const manager = managers.find(
        (item) => item.managerId === state.managerId,
      );

      if (!manager) {
        showEmptyState(chartDiv, {
          title: "Select a manager",
          message: "Choose a manager to view their client hours.",
        });

        return;
      }

      datasets = [
        {
          label: manager.managerName,
          data: manager.data || [],
          backgroundColor: "rgba(59, 130, 246, 0.75)",
          borderColor: "#3b82f6",
          borderWidth: 1,
          borderRadius: 5,
        },
      ];
    } else if (state.mode === "comparison") {
      const colors = [
        "#0ea5e9",
        "#8b5cf6",
        "#10b981",
        "#f59e0b",
        "#ec4899",
        "#ef4444",
        "#64748b",
        "#14b8a6",
      ];

      datasets = managers.map((manager, index) => {
        const color = colors[index % colors.length];

        return {
          label: manager.managerName,
          data: manager.data || [],
          backgroundColor: color,
          borderColor: color,
          borderWidth: 1,
          borderRadius: 4,
        };
      });
    }

    if (!datasets.length) {
      showEmptyState(chartDiv, {
        title: "No manager data available",
        message: "There are no manager datasets to display.",
      });

      return;
    }

    // Don't render a chart made entirely of zero values.
    const hasHours = datasets.some((dataset) =>
      dataset.data.some((value) => Number(value) > 0),
    );

    if (!hasHours) {
      showEmptyState(chartDiv, {
        title: "No hours recorded",
        message: "No client hours were recorded in the selected date range.",
      });

      return;
    }

    clearEmptyState(chartDiv);

    drawChart(
      "daily_overview",
      {
        labels,
        datasets,
      },
      false,
      false,
    );
  }

  //monthly-overview page admin chart

  function loadAdminCurrentMonthLogChart(month, year) {
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return AppUtils.showError("Please select a valid month.");
    }

    if (!Number.isInteger(year) || year < 2024) {
      return AppUtils.showError("Please select a valid year.");
    }

    const cacheKey = `adminCurrentMonthLog_${year}_${month}`;

    loadAdminChartData(
      "current_month_log",
      "getAdminCurrentMonthLogChartData",
      cacheKey,
      [month, year],
    );
  }

  function renderAdminCurrentMonthLogChart() {
    const state = getAdminChartState("current_month_log");
    const data = state.data;

    if (!data || !Array.isArray(data.labels)) {
      return;
    }

    let datasets = [];

    if (state.mode === "overall") {
      datasets = [
        {
          label: "Overall Hours",
          data: data.overall,
        },
      ];
    } else if (state.mode === "manager") {
      const manager = data.managers.find(
        (item) => item.managerId === state.managerId,
      );

      if (!manager) {
        return;
      }

      datasets = [
        {
          label: manager.managerName,
          data: manager.data,
        },
      ];
    } else if (state.mode === "comparison") {
      datasets = data.managers.map((manager) => ({
        label: manager.managerName,
        data: manager.data,
      }));
    }

    drawChart(
      "current_month_log",
      {
        labels: data.labels,
        datasets,
      },
      false,
      false,
    );
  }

  function drawAdminCurrentMonthLogChart(
    ctx,
    type,
    data,
    animated = false,
    onComplete,
  ) {
    if (
      !data ||
      !Array.isArray(data.labels) ||
      !Array.isArray(data.datasets) ||
      !data.labels.length ||
      !data.datasets.length
    ) {
      return;
    }

    const colors = [
      "#8b5cf6",
      "#3b82f6",
      "#22c55e",
      "#f59e0b",
      "#ec4899",
      "#06b6d4",
      "#ef4444",
      "#a855f7",
    ];

    const datasets = data.datasets.map((dataset, index) => {
      const color = colors[index % colors.length];

      return {
        label: dataset.label,
        data: dataset.data,
        borderColor: color,
        backgroundColor: color,
        borderWidth: 2,
        tension: 0.4,
        fill: false,
        pointRadius: 2,
        pointHoverRadius: 5,
        pointBackgroundColor: "#ffffff",
        pointBorderColor: color,
        pointBorderWidth: 2,
      };
    });

    chartInstances[type] = new Chart(ctx, {
      type: "line",

      data: {
        labels: data.labels,
        datasets,
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,

        animation: animated ? undefined : false,

        scales: {
          x: {
            ticks: {
              font: { size: 10 },
            },
            border: {
              display: false,
            },
            grid: {
              color: gridColor,
            },
          },

          y: {
            beginAtZero: true,
            ticks: {
              font: { size: 10 },
            },
            border: {
              display: false,
            },
            grid: {
              color: gridColor,
            },
          },
        },

        plugins: {
          legend: {
            display: datasets.length > 1,
            position: "top",
          },

          tooltip: {
            enabled: true,
            mode: "index",
            axis: "x",
            intersect: false,

            backgroundColor: "rgba(255, 255, 255, 0.95)",

            titleColor: "#111827",
            bodyColor: "#374151",

            borderColor: "#e5e7eb",
            borderWidth: 1,

            padding: 8,
            cornerRadius: 6,

            titleFont: {
              size: 11,
              weight: "600",
            },

            bodyFont: {
              size: 11,
            },

            displayColors: true,
            boxPadding: 3,

            callbacks: {
              label(context) {
                const value = Number(context.parsed.y) || 0;

                return `${context.dataset.label}: ${value.toLocaleString()} hrs`;
              },
            },
          },
        },

        interaction: {
          mode: "index",
          axis: "x",
          intersect: false,
        },
      },
    });

    if (typeof onComplete === "function") {
      onComplete();
    }
  }

  //yearly-overview page admin chart

  function loadAdminYearlyMonthlyHoursChart(year) {
    if (!Number.isInteger(year) || year < 2024) {
      return AppUtils.showError("Please select a valid year.");
    }

    const cacheKey = `adminYearlyMonthlyHours_${year}`;

    loadAdminChartData(
      "yearly_monthly_hours",
      "getAdminYearlyMonthlyHoursChartData",
      cacheKey,
      [year],
    );
  }

  function renderAdminYearlyMonthlyHoursChart() {
    const state = getAdminChartState("yearly_monthly_hours");
    const data = state.data;

    if (!data || !Array.isArray(data.labels)) {
      return;
    }

    if (!data.labels.length) {
      const chartDiv = document.getElementById("chart-yearly_monthly_hours");

      if (chartDiv) {
        showEmptyState(chartDiv);
      }
      return;
    }

    let datasets = [];

    if (state.mode === "overall") {
      datasets = [
        {
          label: "Overall Hours",
          data: data.overall,
        },
      ];
    } else if (state.mode === "manager") {
      const manager = data.managers.find(
        (item) => item.managerId === state.managerId,
      );

      if (!manager) {
        return;
      }

      datasets = [
        {
          label: manager.managerName,
          data: manager.data,
        },
      ];
    } else if (state.mode === "comparison") {
      datasets = data.managers.map((manager) => ({
        label: manager.managerName,
        data: manager.data,
      }));
    }

    drawChart(
      "yearly_monthly_hours",
      {
        labels: data.labels,
        datasets,
      },
      false,
      false,
    );
  }

  function drawAdminYearlyMonthlyHoursChart(
    ctx,
    type,
    data,
    animated = false,
    onComplete,
  ) {
    drawAdminCurrentMonthLogChart(ctx, type, data, animated, onComplete);
  }

  //growth-overview page admin chart

  function loadAdminMonthlyHoursByYearChart(years) {
    const selectedYears = [
      ...new Set((Array.isArray(years) ? years : []).map(Number)),
    ].sort((a, b) => a - b);

    if (
      !selectedYears.length ||
      selectedYears.some(
        (year) =>
          !Number.isInteger(year) ||
          year < 2024 ||
          year > new Date().getFullYear(),
      )
    ) {
      return AppUtils.showError("Please select valid years.");
    }

    const cacheKey = `adminMonthlyHoursByYear_${selectedYears.join("_")}`;

    loadAdminChartData(
      "monthly_hours_by_year",
      "getAdminMonthlyHoursByYears",
      cacheKey,
      [selectedYears],
    );
  }

  function renderAdminMonthlyHoursByYearChart() {
    const state = getAdminChartState("monthly_hours_by_year");
    const data = state.data;

    if (!data || !Array.isArray(data.years)) {
      return;
    }

    const chartData = {};

    if (state.mode === "overall") {
      data.years.forEach((year) => {
        chartData[year] = data.overall[year].map((hours, index) => [
          index,
          hours,
        ]);
      });
    } else if (state.mode === "manager") {
      const manager = data.managers.find(
        (item) => item.managerId === state.managerId,
      );

      if (!manager) {
        return;
      }

      data.years.forEach((year) => {
        chartData[year] = manager.data[year].map((hours, index) => [
          index,
          hours,
        ]);
      });
    } else if (state.mode === "comparison") {
      data.managers.forEach((manager) => {
        data.years.forEach((year) => {
          const key = `${manager.managerName} (${year})`;

          chartData[key] = manager.data[year].map((hours, index) => [
            index,
            hours,
          ]);
        });
      });
    }

    drawChart("monthly_hours_by_year", chartData, false, false);
  }

  //client-opportunities page admin chart
  function loadAdminHourlyChart() {
    loadAdminChartData("hourly", "getAdminHourlyChartData", "adminHourlyChart");
  }

  function renderAdminHourlyChart() {
    const state = getAdminChartState("hourly");
    const data = state.data;

    if (!data || !Array.isArray(data.labels)) {
      return;
    }

    const datasets = [];

    if (state.mode === "overall") {
      datasets.push({
        label: "Overall",
        data: data.labels.map((label) => Number(data.overall[label]) || 0),
      });
    } else if (state.mode === "manager") {
      const manager = data.managers.find(
        (item) => item.managerId === state.managerId,
      );

      if (!manager) {
        return;
      }

      datasets.push({
        label: manager.managerName,
        data: data.labels.map((label) => Number(manager.data[label]) || 0),
      });
    } else if (state.mode === "comparison") {
      data.managers.forEach((manager) => {
        datasets.push({
          label: manager.managerName,
          data: data.labels.map((label) => Number(manager.data[label]) || 0),
        });
      });
    }

    drawChart(
      "hourly",
      {
        labels: data.labels,
        datasets,
      },
      false,
      true,
    );
  }

  function drawAdminHourlyChart(ctx, type, data, animated = false, onComplete) {
    const datasets = (data.datasets || []).map((dataset, index) => ({
      label: dataset.label,
      data: dataset.data,

      backgroundColor: [
        "rgba(14, 165, 233, 0.8)",
        "rgba(16, 185, 129, 0.8)",
        "rgba(139, 92, 246, 0.8)",
        "rgba(245, 158, 11, 0.8)",
        "rgba(236, 72, 153, 0.8)",
      ][index % 5],

      borderColor: ["#0ea5e9", "#10b981", "#8b5cf6", "#f59e0b", "#ec4899"][
        index % 5
      ],

      borderWidth: 1,
      borderRadius: 6,
      borderSkipped: false,
    }));

    chartInstances[type] = new Chart(ctx, {
      type: "bar",

      data: {
        labels: data.labels || [],
        datasets,
      },

      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: animated ? undefined : false,

        interaction: {
          mode: "index",
          axis: "x",
          intersect: false,
        },

        plugins: {
          legend: {
            display: datasets.length > 1,
            position: "top",
          },

          title: {
            display: true,
            text: "Hourly History by Year",
            color: "#334155",
            font: {
              size: 18,
              weight: "600",
            },
            padding: {
              bottom: 16,
            },
          },

          tooltip: {
            enabled: true,
            mode: "index",
            axis: "x",
            intersect: false,

            backgroundColor: "rgba(255, 255, 255, 0.95)",

            titleColor: "#111827",
            bodyColor: "#374151",

            borderColor: "#e5e7eb",
            borderWidth: 1,

            padding: 8,
            cornerRadius: 6,

            titleFont: {
              size: 11,
              weight: "600",
            },

            bodyFont: {
              size: 11,
            },

            displayColors: true,
            boxPadding: 3,
            callbacks: {
              label: (context) => {
                const value = Number(context.parsed.y) || 0;
                return `${context.dataset.label}: ${value.toLocaleString()} hrs`;
              },
            },
          },
        },

        scales: {
          x: {
            grid: {
              color: gridColor,
            },
            ticks: {
              font: {
                size: 10,
              },
              autoSkip: true,
              maxRotation: 0,
            },
            border: {
              display: false,
            },
          },

          y: {
            beginAtZero: true,
            title: {
              display: true,
              text: "Hours",
            },
            grid: {
              color: gridColor,
            },
            ticks: {
              font: {
                size: 10,
              },
              callback: (value) => `${value} hrs`,
            },
            border: {
              display: false,
            },
          },
        },
      },
    });

    if (typeof onComplete === "function") {
      onComplete();
    }
  }

  //target-efficiency page admin chart
  function loadAdminMonthlyTargetChart() {
    return loadAdminChartData(
      "monthly_target_hours",
      "getAdminCurrentYearTargetChartData",
      "adminMonthlyTargetChart",
    );
  }

  function renderAdminMonthlyTargetChart() {
    const state = getAdminChartState("monthly_target_hours");
    const data = state.data;

    if (!data || !Array.isArray(data.labels)) {
      return;
    }

    let chartData = [];

    if (state.mode === "overall") {
      chartData = data.overall || [];
    } else if (state.mode === "manager") {
      const manager = data.managers.find(
        (item) => item.managerId === state.managerId,
      );

      if (!manager) {
        return;
      }

      chartData = manager.data || [];
    } else if (state.mode === "comparison") {
      const datasets = [];

      (data.managers || []).forEach((manager) => {
        datasets.push({
          label: `${manager.managerName} — Actual`,
          type: "bar",
          data: data.labels.map((month) => {
            const item = manager.data.find((row) => row.month === month);
            return Number(item?.actual) || 0;
          }),
        });

        datasets.push({
          label: `${manager.managerName} — Target`,
          type: "line",
          data: data.labels.map((month) => {
            const item = manager.data.find((row) => row.month === month);
            return Number(item?.target) || 0;
          }),
        });
      });

      drawChart(
        "monthly_target_hours",
        {
          labels: data.labels,
          datasets,
        },
        false,
        false,
      );

      return;
    }

    drawChart("monthly_target_hours", chartData, false, false);
  }

  return {
    loadChart,
    loadPrevYearCombinedChart,
    drawClientPaidOwedHistoryChart,
    drawMonthlyTargetChart,

    drawChart,
    resizeAllCharts,
    animateChart,
    showEmptyState,

    destroyAllCharts,

    loadMonthlyHoursByYearChart,
    loadDailyOverviewChart,
    loadCurrentMonthLogChart,
    loadYearlyMonthlyHoursChart,
    loadMonthlyTargetChart,

    // admin

    loadAdminMonthlyChart,
    loadAdminMonthlyComparisonChart,
    loadAdminDailyOverviewChart,
    loadAdminCurrentMonthLogChart,
    loadAdminYearlyMonthlyHoursChart,
    loadAdminMonthlyHoursByYearChart,
    loadAdminHourlyChart,
    loadAdminMonthlyTargetChart,
  };
})();

export { ChartModule };
