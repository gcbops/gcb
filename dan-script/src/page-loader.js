import { AppUI } from "./app-ui.js";
import { AuthorizationUIModule } from "./auth/authorization-ui.js";
import { AppUtils } from "./utils/utils.js";

const PageLoaderModule = (() => {
  const DEFAULT_PAGE_META = {
    title: "GCB Operations Dashboard",
    desc: "A central view of client activity, project performance, tracked hours, and operational progress.",
    icon: "pe-7s-graph2 icon-gradient bg-malibu-beach",
  };

  // Available gradient backgrounds from Architect-UI / DashboardPack
  const gradientBgs = [
    "bg-happy-green",
    "bg-premium-dark",
    "bg-love-kiss",
    "bg-grow-early",
    "bg-strong-bliss",
    "bg-warm-flame",
    "bg-tempting-azure",
    "bg-sunny-morning",
    "bg-mean-fruit",
    "bg-night-fade",
    "bg-heavy-rain",
    "bg-amy-crisp",
    "bg-malibu-beach",
    "bg-deep-blue",
    "bg-mixed-hopes",
    "bg-happy-itmeo",
    "bg-happy-fisher",
    "bg-arielle-smile",
    "bg-ripe-malin",
    "bg-vicious-stance",
    "bg-midnight-bloom",
    "bg-night-sky",
    "bg-slick-carbon",
    "bg-royal",
    "bg-asteroid",
  ];

  // Helper to pick a gradient (cycle through list)
  function getGradientBg(index) {
    return gradientBgs[index % gradientBgs.length];
  }

  const pageMeta = {
    clientDirectory: {
      title: "Client Portfolio",
      desc: "Explore client accounts, associated projects, and overall client activity.",
      icon: "pe-7s-users icon-gradient " + getGradientBg(0),
    },
    clientRecords: {
      title: "Work & Billing Records",
      desc: "Review tracked work records and monitor paid, unpaid, invoiced, and other billing statuses.",
      icon: "pe-7s-note2 icon-gradient " + getGradientBg(9),
    },
    clientActivity: {
      title: "Activity Insights",
      desc: "Review recent work activity, completed tasks, and recorded hours.",
      icon: "pe-7s-hourglass icon-gradient " + getGradientBg(1),
    },
    clientRankings: {
      title: "Client Performance",
      desc: "Compare client activity, tracked hours, collections, and performance indicators.",
      icon: "pe-7s-medal icon-gradient " + getGradientBg(2),
    },
    clientDetails: {
      title: "Account Overview",
      desc: "Explore client information, associated projects, activity, and work records.",
      icon: "pe-7s-id icon-gradient " + getGradientBg(0),
    },
    clientOpportunities: {
      title: "Growth Opportunities",
      desc: "Identify potential upsells, legacy accounts, and hourly service opportunities.",
      icon: "pe-7s-target icon-gradient " + getGradientBg(3),
    },
    dailyOverview: {
      title: "Daily Performance",
      desc: "Review daily work activity, recorded hours, and performance indicators.",
      icon: "pe-7s-graph3 icon-gradient " + getGradientBg(4),
    },
    growthComparisonOverview: {
      title: "Growth & Trends",
      desc: "Compare performance over time and identify changes in productivity and tracked hours.",
      icon: "pe-7s-graph3 icon-gradient " + getGradientBg(5),
    },
    monthlyOverview: {
      title: "Monthly Performance",
      desc: "Analyze monthly activity, tracked hours, and performance trends.",
      icon: "pe-7s-graph3 icon-gradient " + getGradientBg(6),
    },
    yearlyOverview: {
      title: "Annual Performance",
      desc: "Explore yearly activity, performance trends, and progress over time.",
      icon: "pe-7s-graph3 icon-gradient " + getGradientBg(7),
    },
    projectDirectory: {
      title: "Project Portfolio",
      desc: "Explore projects, review their details, and monitor project activity.",
      icon: "pe-7s-portfolio icon-gradient " + getGradientBg(8),
    },
    projectRankings: {
      title: "Project Performance",
      desc: "Compare project activity, tracked hours, and performance rankings.",
      icon: "pe-7s-graph2 icon-gradient " + getGradientBg(9),
    },
    billingOverview: {
      title: "Billing & Hours",
      desc: "Review tracked hours, billing statuses, and monthly billing activity.",
      icon: "pe-7s-graph icon-gradient " + getGradientBg(20),
    },
    billingPaidHours: {
      title: "Paid Work Summary",
      desc: "Review paid hours, related records, and the clients and projects with paid work.",
      icon: "pe-7s-cash icon-gradient " + getGradientBg(10),
    },
    billingOwedHours: {
      title: "Outstanding Work Summary",
      desc: "Review unpaid and invoiced hours, related records, and outstanding work.",
      icon: "pe-7s-cash icon-gradient " + getGradientBg(11),
    },
    billingInvoiceStatus: {
      title: "Invoice Tracking",
      desc: "Monitor invoiced hours, related records, and billing entries awaiting status updates.",
      icon: "pe-7s-note icon-gradient " + getGradientBg(12),
    },
    performanceOverview: {
      title: "Performance Insights",
      desc: "Review yearly hours, performance targets, completed tasks, and progress.",
      icon: "pe-7s-graph1 icon-gradient " + getGradientBg(13),
    },
    performanceTarget: {
      title: "Goals & Progress",
      desc: "Monitor daily, monthly, and annual targets alongside actual performance.",
      icon: "pe-7s-target icon-gradient " + getGradientBg(14),
    },
    performanceProductivity: {
      title: "Work Productivity",
      desc: "Analyze completed tasks, hours per task, and estimated productivity value.",
      icon: "pe-7s-graph3 icon-gradient " + getGradientBg(14),
    },
    reportsDataExport: {
      title: "Reporting Workspace",
      desc: "Access report history, generate PDF reports, and export billing records.",
      icon: "pe-7s-download icon-gradient " + getGradientBg(15),
    },
    reportsOrganizationReport: {
      title: "Organization Reporting",
      desc: "Generate consolidated reports and review organization-wide reporting history.",
      icon: "pe-7s-download icon-gradient " + getGradientBg(11),
    },
    reportsMonthlyReport: {
      title: "Monthly Reporting",
      desc: "Generate, access, and manage monthly productivity reports.",
      icon: "pe-7s-download icon-gradient " + getGradientBg(16),
    },
    reportsAnnualReport: {
      title: "Annual Reporting",
      desc: "Generate, access, and manage annual productivity reports.",
      icon: "pe-7s-download icon-gradient " + getGradientBg(17),
    },
    settingsConfiguration: {
      title: "Platform Preferences",
      desc: "Configure system settings and customize platform behavior.",
      icon: "pe-7s-config icon-gradient " + getGradientBg(18),
    },
    integrationsConfiguration: {
      title: "Connected Services",
      desc: "Configure and verify external services connected to the platform.",
      icon: "pe-7s-config icon-gradient " + getGradientBg(19),
    },
    manageUsers: {
      title: "Access Management",
      desc: "Manage user accounts, access roles, capabilities, and account status.",
      icon: "pe-7s-users icon-gradient " + getGradientBg(20),
    },
  };

  function loadPage(pageName, done) {
    const meta = pageMeta[pageName] || DEFAULT_PAGE_META;

    /*
     * ------------------------------------------------
     * Page title
     * ------------------------------------------------
     *
     * app-page-title is now loaded only once
     * on the homepage.
     *
     * We only update its contents here.
     */
    updatePageHeader(meta);

    /*
     * ------------------------------------------------
     * Page content container
     * ------------------------------------------------
     */

    const pageContainer = document.getElementById("app-main-inner-container");

    if (!pageContainer) {
      AppUtils.showError("App main inner container not found.");

      return;
    }

    /*
     * ------------------------------------------------
     * Load subpage
     * ------------------------------------------------
     */

    const cacheKey = AppUtils.getHtmlCacheKey(`page_${pageName}`);

    AppUtils.cachedGScriptCall(
      cacheKey,
      "loadHtmlComponent",
      [pageName],
      (pageHtml) => {
        /*
         * Replace only the subpage content.
         *
         * This keeps app-page-title and the rest
         * of the shell untouched.
         */

        if (typeof pageHtml !== "string") {
          console.error("[Router] Invalid HTML response:", pageHtml);
          return;
        }

        pageContainer.innerHTML = pageHtml;

        AuthorizationUIModule.applyActionPermissions();

        // AppUI.setupStaggerCards();
        AppUI.setupSkeletonCards();

        if (typeof done === "function") {
          done();
        }
      },
      false,
    );
  }

  function updatePageHeader(meta) {
    const pageTitle = document.getElementById("pageTitle");

    if (pageTitle) {
      pageTitle.textContent = meta.title;
    }

    const pageTitleDesc = document.getElementById("pageTitleDesc");

    if (pageTitleDesc) {
      pageTitleDesc.textContent = meta.desc;
    }

    const pageTitleIcon = document.getElementById("pageTitleIcon");

    if (pageTitleIcon) {
      pageTitleIcon.className = meta.icon;
    }
  }

  return {
    loadPage,
  };
})();

export { PageLoaderModule };
