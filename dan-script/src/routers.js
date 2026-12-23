import { clientDirectoryPage } from "./pages/client-directory-page.js";
import { reportsDataExportPage } from "./pages/reports-data-export-page.js";
import { reportsMonthlyReportPage } from "./pages/reports-monthly-report-page.js";
import { reportsAnnualReportPage } from "./pages/reports-annual-report-page.js";
import { settingsConfigurationPage } from "./pages/config-page.js";
import { clientActivityPage } from "./pages/client-activity-page.js";
import { billingOwedHoursPage } from "./pages/billing-owed-hours-page.js";
import { billingPaidHoursPage } from "./pages/billing-paid-hours-page.js";
import { dailyOverviewPage } from "./pages/daily-overview-page.js";
import { growthComparisonOverviewPage } from "./pages/growth-comparison-overview-page.js";
import { HomePage } from "./pages/home-page.js";
import { monthlyOverviewPage } from "./pages/monthly-overview-page.js";
import { performanceTargetPage } from "./pages/performance-target-page.js";
import { yearlyOverviewPage } from "./pages/yearly-overview-page.js";
import { ChartModule } from "./components/charts.js";
import { PageLoaderModule } from "./page-loader.js";
import { DataTableModule } from "./components/data-table.js";
import { AppUI } from "./app-ui.js";
import { AppShellModule } from "./app-shell.js";
import { AppUtils } from "./utils/utils.js";
import { integrationsConfigurationPage } from "./pages/integration-page.js";
import { clientRankingsPage } from "./pages/client-ranking-page.js";
import { clientOpportunitiesPage } from "./pages/client-opportunities-page.js";
import { projectRankingsPage } from "./pages/project-rankings-page.js";
import { projectDirectoryPage } from "./pages/project-directory-page.js";
import { billingOverviewPage } from "./pages/billing-overview-page.js";
import { billingInvoiceStatusPage } from "./pages/billing-invoice-status-page.js";
import { performanceOverviewPage } from "./pages/performance-overview.js";
import { performanceProductivityPage } from "./pages/performance-productivity-page.js";
import { clientDetailsPage } from "./pages/client-details-page.js";
import { manageUsersPage } from "./pages/manage-users-page.js";
import { AppPopoverModule } from "./components/app-popover.js";
import { ClientRecordsPage } from "./pages/client-records-page.js";
import { Select2Module } from "./components/select2.js";
import { reportsOrganizationPage } from "./pages/reports-organization-page.js";
import { GcbAuthModule } from "./auth/auth.js";

const RouterModule = (() => {
  let currentPage = "home";
  let previousPage = null;
  let currentModule = null;
  let pageToken = 0;

  let initialized = false;
  let initializing = null;

  let lastNavigation = {
    page: null,
    time: 0,
  };

  const PAGE_NAVIGATION_DEBOUNCE = 1000;

  /*
   * Navigation requested before the router finished
   * initializing.
   */
  let pendingPage = null;

  const GITHUB_ORIGIN = "https://gcbops.github.io";

  const isGitHubEmbedded = window.GCB_IS_GITHUB_EMBEDDED === true;

  const isDirectGas = !isGitHubEmbedded;

  const routes = {
    home: HomePage,

    dailyOverview: dailyOverviewPage,
    monthlyOverview: monthlyOverviewPage,
    yearlyOverview: yearlyOverviewPage,
    growthComparisonOverview: growthComparisonOverviewPage,

    clientDirectory: clientDirectoryPage,
    clientActivity: clientActivityPage,
    clientRecords: ClientRecordsPage,
    clientRankings: clientRankingsPage,
    clientOpportunities: clientOpportunitiesPage,
    clientDetails: clientDetailsPage,

    projectRankings: projectRankingsPage,
    projectDirectory: projectDirectoryPage,

    billingOverview: billingOverviewPage,
    billingPaidHours: billingPaidHoursPage,
    billingOwedHours: billingOwedHoursPage,
    billingInvoiceStatus: billingInvoiceStatusPage,

    performanceProductivity: performanceProductivityPage,
    performanceOverview: performanceOverviewPage,
    performanceTarget: performanceTargetPage,

    reportsDataExport: reportsDataExportPage,
    reportsMonthlyReport: reportsMonthlyReportPage,
    reportsAnnualReport: reportsAnnualReportPage,
    reportsOrganizationReport: reportsOrganizationPage,

    settingsConfiguration: settingsConfigurationPage,
    integrationsConfiguration: integrationsConfigurationPage,
    manageUsers: manageUsersPage,
  };

  let lastWelcomeMessageIndex = -1;

  const WELCOME_MESSAGES = [
    "Welcome back! Ready to make today productive?",
    "Great to have you back. Let's get things moving!",
    "You're all set! Here's to another productive day.",
    "Welcome back to your workspace. Let's make things happen!",
    "Good to see you again! Your GCB workspace is ready.",
    "You're signed in and ready to go. Have a great day!",
    "Welcome aboard! Let's keep the momentum going.",
    "Back in action! Your workspace is waiting for you.",
    "Glad you're here. Let's make today count!",
    "Welcome back! Time to turn plans into progress.",
    "Your workspace is ready. Let's get things done!",
    "Good to have you back! Wishing you a productive day.",
    "Another day, another opportunity to make progress. Welcome back!",
    "Everything is ready. Let's have a great day!",
    "Welcome back! Let's keep building something great.",
  ];

  const getPageToken = () => pageToken;

  function isValidRoute(pageName) {
    return typeof pageName === "string" && !!routes[pageName];
  }

  function getInitialPage() {
    const templatePage = window.GCB_INITIAL_PAGE;
    const savedPage = AppUtils.cacheGet("currentPageGC");

    /*
     * ------------------------------------------------
     * Direct Apps Script deployment
     * ------------------------------------------------
     *
     * Apps Script cannot update the outer /exec URL,
     * so restore the last page from localStorage.
     */
    if (isDirectGas) {
      if (isValidRoute(savedPage)) {
        return savedPage;
      }

      if (isValidRoute(templatePage)) {
        return templatePage;
      }
      return "home";
    }

    /*
     * ------------------------------------------------
     * GitHub embedded deployment
     * ------------------------------------------------
     *
     * Keep the existing GitHub behavior.
     */
    if (isValidRoute(templatePage)) {
      return templatePage;
    }

    if (isValidRoute(savedPage)) {
      return savedPage;
    }

    return "home";
  }

  function setCurrentPage(pageName) {
    currentPage = pageName;

    AppUtils.cacheSet("currentPageGC", pageName);
  }

  function getCurrentPage() {
    return currentPage;
  }

  function pushHistory(pageName, params = {}) {
    if (isDirectGas) {
      return;
    }

    try {
      window.top.postMessage(
        {
          type: "GCB_NAVIGATION",
          page: pageName,
          client: params.client || null,
        },
        GITHUB_ORIGIN,
      );
    } catch (error) {
      console.error("[Router] GitHub navigation postMessage failed:", error);
    }
  }

  function handlePopState(event) {
    if (isDirectGas) {
      // const page = event.state?.gcbPage;

      // if (isValidRoute(page)) {
      //   go(page, false);
      // }

      return;
    }

    /*
     * GitHub owns browser history when embedded.
     */
  }

  function showWelcomeMessage() {
    if (!GcbAuthModule.consumeFreshLogin()) {
      return;
    }

    let randomIndex;

    do {
      randomIndex = Math.floor(Math.random() * WELCOME_MESSAGES.length);
    } while (
      WELCOME_MESSAGES.length > 1 &&
      randomIndex === lastWelcomeMessageIndex
    );

    lastWelcomeMessageIndex = randomIndex;

    AppUtils.showDashboardToast(
      WELCOME_MESSAGES[randomIndex],
      "success",
      8000,
      "top-center",
    );
  }

  /**
   * Initialize router and application shell.
   */
  async function init() {
    if (initialized) {
      return true;
    }

    if (initializing) {
      return initializing;
    }

    initializing = (async () => {
      try {
        /*
         * ------------------------------------------------
         * 1. Initialize application shell
         * ------------------------------------------------
         */
        const shellReady = await AppShellModule.init();

        if (!shellReady) {
          throw new Error("AppShellModule failed to initialize.");
        }

        /*
         * ------------------------------------------------
         * 2. Initialize shared UI
         * ------------------------------------------------
         */
        AppPopoverModule.init();
        AppUI.init();

        window.addEventListener("popstate", handlePopState);

        /*
         * ------------------------------------------------
         * 3. Restore previous page
         * ------------------------------------------------
         */
        const restoredPage = getInitialPage();

        /*
         * Explicit navigation requests take priority.
         */
        const initialPage = isValidRoute(pendingPage)
          ? pendingPage
          : restoredPage;

        pendingPage = null;

        /*
         * ------------------------------------------------
         * 4. Router is now ready
         * ------------------------------------------------
         */
        initialized = true;

        /*
         * ------------------------------------------------
         * 5. Load initial page
         * ------------------------------------------------
         */
        go(initialPage, false);

        return true;
      } catch (error) {
        console.error("[RouterModule] Initialization failed:", error);

        initialized = false;

        AppUtils.showError(
          `Application initialization failed: ${error?.message || error}`,
        );

        return false;
      } finally {
        initializing = null;
      }
    })();

    return initializing;
  }

  /**
   * Navigate to a page.
   */
  function go(pageName, updateHistory = true, params = {}) {
    /*
     * ------------------------------------------------
     * Router is not ready yet.
     * ------------------------------------------------
     */
    if (!initialized) {
      if (pageName === "home") {
        return;
      }

      if (isValidRoute(pageName)) {
        pendingPage = pageName;
      }

      return;
    }

    /*
     * ------------------------------------------------
     * Resolve route
     * ------------------------------------------------
     */
    const resolvedPageName = isValidRoute(pageName) ? pageName : "home";

    const page = routes[resolvedPageName];

    if (!page) {
      console.error(`[RouterModule] Route "${resolvedPageName}" not found.`);

      return;
    }

    if (updateHistory) {
      pushHistory(resolvedPageName, params);
    }

    /*
     * Don't reload the same page unnecessarily.
     */
    if (resolvedPageName === currentPage && currentModule) {
      if (!updateHistory) {
        return;
      }
    }

    const now = Date.now();

    /*
     * Same page clicked again.
     *
     * If RouterModule.go() was triggered recently,
     * ignore the repeated click for 1 second.
     */
    if (
      lastNavigation.page === page &&
      now - lastNavigation.time < PAGE_NAVIGATION_DEBOUNCE
    ) {
      return;
    }

    /*
     * Record navigation before calling RouterModule.go().
     */
    lastNavigation = {
      page,
      time: now,
    };

    /*
     * ------------------------------------------------
     * Invalidate previous async callbacks
     * ------------------------------------------------
     */
    pageToken++;

    const token = pageToken;

    /*
     * ------------------------------------------------
     * Cleanup BEFORE replacing page DOM
     * ------------------------------------------------
     */
    AppUtils.clearDashboardToasts();
    AppUtils.closeAllDrawers();
    AppUtils.closeModal();
    DataTableModule.destroyAll();
    ChartModule.destroyAllCharts();
    Select2Module.destroyAll();

    currentModule?.destroy?.();
    currentModule = null;

    /*
     * ------------------------------------------------
     * Store previous and current page
     * ------------------------------------------------
     */
    if (resolvedPageName !== currentPage) {
      previousPage = currentPage;
    }

    setCurrentPage(resolvedPageName);

    /*
     * ------------------------------------------------
     * Load page
     * ------------------------------------------------
     */
    window.scrollTo({
      top: 0,
      behavior: "instant",
    });

    PageLoaderModule.loadPage(resolvedPageName, () => {
      if (token !== pageToken) {
        return;
      }

      page.init?.(token);

      currentModule = page;

      AppUI.activateNavigation(resolvedPageName);
      AppUI.initPageSelect2();

      requestAnimationFrame(() => {
        AppUI.playSkeletonReveal();

        showWelcomeMessage();

        // AppUI.playStaggerReveal();
      });
    });
  }

  /**
   * Return to the previously visited page.
   */
  function returnLastPage() {
    if (!isValidRoute(previousPage)) {
      returnHomePage();
      return;
    }

    const targetPage = previousPage;

    go(targetPage);
  }

  /**
   * Return directly to the homepage.
   */
  function returnHomePage() {
    go("home");
  }

  return {
    go,
    init,
    setCurrentPage,
    getCurrentPage,
    getPageToken,
    returnLastPage,
    returnHomePage,
  };
})();

export { RouterModule };

