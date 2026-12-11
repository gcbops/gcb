import CustomCarousel from "../components/carousel.js";
import { ChartModule } from "../components/charts.js";
import { ClientActivityTrends } from "../clients/client-activity-trends.js";
import { ClientDataService } from "../clients/client-data-service.js";
import { HourSummary } from "../hours/hour-summary.js";
import { ActivityToday } from "../tables/activity-today.js";
import { TableClientSelector } from "../tables/client-selector.js";
import { DataTableModule } from "../components/data-table.js";
import { AppUtils } from "../utils/utils.js";
import { performanceTargetPage } from "./performance-target-page.js";
import { ProfilePopoverModule } from "../clients/profile-popover.js";

const clientActivityPage = (() => {
  let bound = false;

  const mobileQuery = window.matchMedia("(max-width: 767px)");

  let carouselInstance = null;

  function handleHoursRecorded(event) {
    const formData = event.detail;

    if (!formData?.client) {
      return;
    }

    const client = String(formData.client).trim();

    if (!client) {
      return;
    }

    // Invalidate feature-specific caches.
    ActivityToday.clearClientCaches(client);
    AppUtils.resetCacheKeys(ActivityToday.resetableCacheKeyForUpdatingHours);
    ActivityToday.resetYearlyChartCaches();

    // Refresh the table only when it exists.
    const activityTable = DataTableModule.getInstance("#table");

    if (activityTable) {
      ActivityToday.refreshActivityTable(activityTable);
    }

    // Refresh confirmed hours after either recording or editing.
    HourSummary.loadTodayChargedHours();
  }

  function getActivityProfilePopoverOptions(client) {
    return {
      profileButton: false,
      showDetails: true,

      actions: `
      <button
        type="button"
        class="app-profile-popover-action btn-transition btn btn-outline-link"
        data-profile-client-action="add-hours"
        data-client-name="${AppUtils.escapeHtml(client.name)}"
      >
        <i class="pe-7s-magic-wand"></i>
        <span>Add Hours</span>
      </button>

      <button
        type="button"
        class="app-profile-popover-action btn-transition btn btn-outline-link"
        data-profile-client-action="view-asana"
        data-client-name="${AppUtils.escapeHtml(client.name)}"
        data-asana-url="${AppUtils.escapeHtml(client.asanaUrl || "")}"
      >
        <i class="pe-7s-note2"></i>
        <span>View Asana</span>
      </button>
    `,
    };
  }

  function handleCarousel() {
    if (mobileQuery.matches) {
      if (carouselInstance) {
        carouselInstance.destroy();
        carouselInstance = null;
      }

      return;
    }

    if (!carouselInstance) {
      carouselInstance = CustomCarousel.init("#infoCarousel");
    }
  }

  function init() {
    if (bound) {
      return;
    }

    bound = true;

    document.addEventListener("gcb:hours-recorded", handleHoursRecorded);

    // console.log("[ActivityToday] Page initialization started.");
    DataTableModule.showInitialState("#table", {
      icon: "pe-7s-clock",
      title: "Activity Today",
      message: "Today's client activities will appear here once available.",
    });

    ActivityToday.refreshSourceData((success) => {
      // console.log("[ActivityToday] Initial source refresh result:", success);

      if (!success) {
        console.warn(
          "[ActivityToday] Source refresh failed. Attempting normal table rendering.",
        );
      }

      ClientDataService.renderClientDataByStatus(
        "Client Tracker - Today",
        "Activity Today",
        "Activity Today",
      );
    });

    TableClientSelector.init();

    ProfilePopoverModule.init();
    ProfilePopoverModule.setProfileBuilder(getActivityProfilePopoverOptions);
    
    HourSummary.loadTodayChargedHours();
    
    ChartModule.loadChart("daily", false, false, false, false, {
      showAxes: false,
      showGrid: false,
      showPoints: false,
      showTooltip: false,
      showLegend: false,
      showLabel: false,
    });
    
    ClientDataService.renderActiveClients();

    ClientActivityTrends.init();
    
    handleCarousel();
    
    performanceTargetPage.loadTargetProgress();

    mobileQuery.addEventListener("change", handleCarousel);
  }

  function destroy() {
    if (!bound) {
      return;
    }

    document.removeEventListener("gcb:hours-recorded", handleHoursRecorded);

    mobileQuery.removeEventListener("change", handleCarousel);

    TableClientSelector.destroy?.();
    CustomCarousel.destroyAll();
    ActivityToday.destroy?.();

    carouselInstance = null;
    bound = false;
  }

  return {
    init,
    destroy,
  };
})();

export { clientActivityPage };
