import { AppUtils } from "../utils/utils.js";
import { DataTableModule } from "../components/data-table.js";
import { ChartModule } from "../components/charts.js";
import { ValidationModule } from "../utils/validations.js";
import {
  getAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { AuthorizationUIModule } from "../auth/authorization-ui.js";
import { TableModule } from "../tables/tables.js";

const clientOpportunitiesPage = (() => {
  let bound = false;

  const PAGE_ID = "#client-opportunities-page";

  const UPSELL_TABLE_ID = "#opportunitiesUpsellTable";

  const UPSELL_RECORDS_CACHE_KEY = "upsellRecords";
  const UPSELL_SUMMARY_CACHE_KEY = "upsellSummary";

  const MODAL_ID = "#app-modal";

  const UPSELL_MODAL_NS = ".clientOpportunitiesUpsell";

  const HOURLY_MODAL_NS = ".clientOpportunitiesHourly";

  const LEGACY_TABLE_ID = "#opportunitiesLegacyTable";

  const UPSELL_TABLE_TITLE = "Upsell Opportunities";
  const LEGACY_TABLE_TITLE = "Legacy Clients";

  const UPSELL_MOBILE_ID = "#opportunities-upsell-mobile";
  const LEGACY_MOBILE_ID = "#opportunities-legacy-mobile";

  const UPSELL_CACHE_PREFIX = "opportunitiesUpsell_";
  const LEGACY_CACHE_PREFIX = "opportunitiesLegacy_";

  const TABLE_CACHE_EXPIRY = 5 * 60 * 1000;

  let upsellInitialLoad = true;
  let upsellRequestVersion = 0;
  let upsellLatestDraw = -1;
  let upsellLatestCacheIdentity = null;
  let forceUpsellRefresh = false;

  let legacyInitialLoad = true;
  let legacyRequestVersion = 0;
  let legacyLatestDraw = -1;
  let legacyLatestCacheIdentity = null;
  let forceLegacyRefresh = false;

  let isAdmin = false;

  function init() {
    if (bound) {
      return;
    }

    bound = true;

    isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    bindActions();
    loadData();
  }

  function destroy() {
    if (!bound) {
      return;
    }

    bound = false;

    const $page = $(PAGE_ID);

    $page.off(".clientOpportunities");

    $(MODAL_ID).off(UPSELL_MODAL_NS);
    $(MODAL_ID).off(HOURLY_MODAL_NS);

    // Invalidate pending table requests.
    upsellRequestVersion++;
    legacyRequestVersion++;

    // Destroy mobile stack controllers.
    TableModule.destroyMobileStackControls(UPSELL_TABLE_ID);
    TableModule.destroyMobileStackControls(LEGACY_TABLE_ID);

    // Destroy DataTables.
    DataTableModule.destroy(UPSELL_TABLE_ID);
    DataTableModule.destroy(LEGACY_TABLE_ID);
  }
  
  function bindActions() {
    const $page = $(PAGE_ID);

    if (!$page.length) {
      return;
    }

    // Upsell sheet
    $page
      .off(
        "click.clientOpportunities",
        "#viewSheet-opportunities-upsell, #viewSheet-opportunities-upsell-mobile",
      )
      .on(
        "click.clientOpportunities",
        "#viewSheet-opportunities-upsell, #viewSheet-opportunities-upsell-mobile",
        () => {
          openSheet("Upsells", "Unable to open the Upsells sheet.");
        },
      );

    // Hourly sheet
    $page
      .off(
        "click.clientOpportunities",
        "#viewSheet-opportunities-hourly, #viewSheet-opportunities-hourly-mobile",
      )
      .on(
        "click.clientOpportunities",
        "#viewSheet-opportunities-hourly, #viewSheet-opportunities-hourly-mobile",
        () => {
          openSheet("Hourly History", "Unable to open the Hourly History sheet.");
        },
      );

    // Legacy clients sheet
    $page
      .off("click.clientOpportunities", "#viewSheet-opportunities-legacy")
      .on("click.clientOpportunities", "#viewSheet-opportunities-legacy", () => {
        openSheet("Legacy Clients", "Unable to open the Legacy Clients sheet.");
      });

    // Add upsell
    $page
      .off(
        "click.clientOpportunities",
        "#add-opportunity-upsell, #add-opportunity-upsell-mobile",
      )
      .on(
        "click.clientOpportunities",
        "#add-opportunity-upsell, #add-opportunity-upsell-mobile",
        () => {
          openUpsellModal();
        },
      );

    // Add hourly monthly total
    $page
      .off(
        "click.clientOpportunities",
        "#add-opportunity-hourly, #add-opportunity-hourly-mobile",
      )
      .on(
        "click.clientOpportunities",
        "#add-opportunity-hourly, #add-opportunity-hourly-mobile",
        () => {
          openHourlyModal();
        },
      );
  }

  async function openSheet(sheetName, errorMessage) {
    if (isAdmin) {return;}
    
    const buttonId =
      sheetName === "Upsells"
        ? "#viewSheet-opportunities-upsell"
        : sheetName === "Hourly History"
          ? "#viewSheet-opportunities-hourly"
          : sheetName === "Legacy Clients"
            ? "#viewSheet-opportunities-legacy"
            : null;

    const btn = document.querySelector(buttonId);

    if (!btn) {
      return;
    }

    const loading = AppUtils.setButtonLoading(btn, "Redirecting");

    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: "getClientSheetUrl",

        args: [sessionId, signature, sheetName],

        onSuccess: (url) => {
          loading.restore();

          if (url && String(url).startsWith("http")) {
            window.open(url, "_blank");
            return;
          }

          AppUtils.showError(errorMessage);
        },

        onError: (err) => {
          loading.restore();

          AppUtils.showError(err);
        },
      });
    } catch (error) {
      loading.restore();

      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Unable to open the sheet.");
    }
  }

  function loadData() {
    loadUpsellSummary();
    loadUpsellRecords();
    loadLegacyClients();
    loadHourlyChart();
    loadTotalHourlyHours();
  }

  // ----------------------------------------------------------
  // Upsell summary
  // ----------------------------------------------------------

  async function loadUpsellSummary(forceRefresh = false) {
    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        getOpportunitiesCacheKey(UPSELL_SUMMARY_CACHE_KEY),
        isAdmin ? "getAdminUpsellSummary" : "getUpsellSummary",
        [sessionId, signature],
        (summary) => {
          renderUpsellSummary(summary);
        },
        false,
        forceRefresh,
      );
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Unable to load upsell summary.");
    }
  }

  function renderUpsellSummary(summary) {
    const total = Number(summary?.total) || 0;

    $("#opportunities-upsell-hours").text(AppUtils.formatHours(total));

    updateTotalTrackedHours();
  }

  function updateTotalTrackedHours() {
    const upsell =
      Number($("#opportunities-upsell-hours").text().replace(/,/g, "")) || 0;

    const hourly =
      Number($("#opportunities-hourly-hours").text().replace(/,/g, "")) || 0;

    $("#opportunities-total-tracked-hours").text(
      AppUtils.formatHours(upsell + hourly),
    );
  }

  // ----------------------------------------------------------
  // Upsell records
  // ----------------------------------------------------------

  async function loadUpsellRecords(forceRefresh = false) {
    if (forceRefresh) {
      forceUpsellRefresh = true;
    }

    if (DataTableModule.getInstance(UPSELL_TABLE_ID)) {
      DataTableModule.getInstance(UPSELL_TABLE_ID).ajax.reload(null, false);
      return;
    }

    initUpsellTable();
  }

  function initUpsellTable() {
    upsellInitialLoad = true;
    upsellLatestDraw = -1;
    upsellLatestCacheIdentity = null;

    upsellRequestVersion++;

    const requestVersion = upsellRequestVersion;

    TableModule.destroyMobileStackControls(UPSELL_TABLE_ID);
    DataTableModule.destroy(UPSELL_TABLE_ID);

    DataTableModule.showLoader(UPSELL_TABLE_ID);

    const serverFunction = isAdmin
      ? "getAdminUpsellRecordsDataTable"
      : "getUpsellRecordsDataTable";

    DataTableModule.init({
      title: UPSELL_TABLE_TITLE,
      tableId: UPSELL_TABLE_ID,
      debug: false,
      options: {
        serverSide: true,
        processing: true,
        searching: true,
        searchDelay: 350,
        orderMulti: false,
        deferRender: true,
        scrollCollapse: true,
        order: [[2, "desc"]],

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info"],
          bottomEnd: ["search", "paging"],
        },

        columns: [
          {
            data: 0,
            render: (data, type, row) => {
              const clientName = String(data ?? "");

              if (type !== "display") {
                return clientName;
              }

              const managerName = isAdmin ? row?.[3] : "";

              return `
            ${AppUtils.escapeHtml(clientName)}
            ${
              managerName
                ? `<div class="mt-1">
                     <span class="badge bg-light text-muted border fw-normal w-fit">
                       ${AppUtils.escapeHtml(String(managerName))}
                     </span>
                   </div>`
                : ""
            }
          `;
            },
          },
          {
            data: 1,
            className: "text-center",
          },
          {
            data: 2,
            className: "text-center",
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: serverFunction,
            args: [context.sessionId, context.signature, context.request],
            staleCheck: true,
            onSuccess: done,
            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: TABLE_CACHE_EXPIRY,
          backgroundRefresh: true,

          getKey: async (dtRequest) => {
            const [sessionId, signature] = await getAuthArgs();

            if (!bound || requestVersion !== upsellRequestVersion) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            const cacheIdentity = DataTableModule.createCacheIdentity(
              UPSELL_CACHE_PREFIX,
              [sessionId, signature, isAdmin ? "admin" : "manager"],
              {
                start: request.start,
                length: request.length,
                search: request.search,
                orderColumn: request.orderColumn,
                orderDirection: request.orderDirection,
              },
            );

            if (request.draw >= upsellLatestDraw) {
              upsellLatestDraw = request.draw;
              upsellLatestCacheIdentity = cacheIdentity;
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
            bound &&
            context.requestVersion === upsellRequestVersion &&
            context.request.draw === upsellLatestDraw &&
            context.cacheIdentity === upsellLatestCacheIdentity,

          shouldBypassCache: () => {
            const shouldBypass = forceUpsellRefresh;
            forceUpsellRefresh = false;
            return shouldBypass;
          },

          onCacheMiss: () => {
            if (upsellInitialLoad) {
              showOpportunitiesTableLoaders(UPSELL_TABLE_ID, UPSELL_MOBILE_ID);
            }
          },

          onCachedData: (response) => {
            hideOpportunitiesTableLoaders(UPSELL_TABLE_ID, UPSELL_MOBILE_ID);

            if (upsellInitialLoad) {
              upsellInitialLoad = false;
            }
          },

          onFreshData: (response) => {
            hideOpportunitiesTableLoaders(UPSELL_TABLE_ID, UPSELL_MOBILE_ID);

            if (upsellInitialLoad) {
              upsellInitialLoad = false;
            }
          },

          onError: (error) => {
            hideOpportunitiesTableLoaders(UPSELL_TABLE_ID, UPSELL_MOBILE_ID);

            console.error("Upsell table request failed:", error);

            if (upsellInitialLoad) {
              upsellInitialLoad = false;

              TableModule.showRegularTableError(
                UPSELL_TABLE_ID,
                "Unable to load upsell records.",
              );

              AppUtils.errorDataMobileLoader(
                "Unable to load upsell records.",
                UPSELL_MOBILE_ID,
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
          icon: "pe-7s-graph",
          title: "No upsell records found",
          message: "No upsell records match your search.",
        },

        initialState: {
          icon: "pe-7s-graph",
          title: "Upsell records",
          message: "Client upsell records will appear here once available.",
        },
      },
    });

    TableModule.initMobileStackControls({
      tableId: UPSELL_TABLE_ID,
      containerId: UPSELL_MOBILE_ID,

      searchable: true,
      sortable: true,
      pagination: true,

      pageSizes: [10, 20, 50],

      defaultSortColumn: 2,
      defaultSortDirection: "desc",

      sortColumns: [
        { label: "Client Name", column: 0 },
        { label: "Upsell Hours", column: 1 },
        { label: "Orasan Date", column: 2 },
      ],

      onRender: (rows) => {
        renderUpsellMobile(rows);
      },
    });
  }

  // ----------------------------------------------------------
  // Add Upsell modal
  // ----------------------------------------------------------

  function openUpsellModal() {
    if (isAdmin) {return;}
    AppUtils.openModal(MODAL_ID, {
      size: "lg",
      placement: "center",

      header: `
      <strong>Add Upsell Opportunity</strong>
    `,

      body: `
      <div id="upsell-form-body">
        <form id="upsellOpportunityForm">

          <div class="position-relative form-group">
            <label for="opportunity-clientName">Client Name</label>
            <input
              type="text"
              id="opportunity-clientName"
              class="form-control"
              required
            >
          </div>

          <div class="position-relative form-group">
            <label for="opportunity-screenshot">Screenshot</label>
            <input
              type="text"
              id="opportunity-screenshot"
              class="form-control"
            >
          </div>

          <div class="position-relative form-group">
            <label for="opportunity-upsellHours">Upsell Hours</label>
            <input
              type="number"
              id="opportunity-upsellHours"
              class="form-control"
              step="0.5"
              required
            >
          </div>

          <div class="position-relative form-group">
            <label for="opportunity-totalHours">Orasan Hours</label>
            <input
              type="number"
              id="opportunity-totalHours"
              class="form-control"
              step="0.5"
            >
          </div>

          <div class="position-relative form-group">
            <label for="opportunity-orasanDate">Orasan Date</label>
            <input
              type="text"
              id="opportunity-orasanDate"
              class="form-control"
            >
          </div>

          <div class="position-relative form-group">
            <label for="opportunity-reportedDate">Reported Date</label>
            <input
              type="text"
              id="opportunity-reportedDate"
              class="form-control"
              required
            >
          </div>

        </form>
      </div>

      <div id="upsell-review-body" class="d-none">
        <p class="mb-3">
          Please review the upsell entry before submitting.
        </p>

        <div class="mb-2">
          <strong>Client:</strong>
          <span id="upsell-review-client"></span>
        </div>

        <div class="mb-2">
          <strong>Upsell Hours:</strong>
          <span id="upsell-review-hours"></span>
        </div>

        <div class="mb-2">
          <strong>Orasan Hours:</strong>
          <span id="upsell-review-total-hours"></span>
        </div>

        <div class="mb-2">
          <strong>Orasan Date:</strong>
          <span id="upsell-review-orasan-date"></span>
        </div>

        <div class="mb-2">
          <strong>Reported Date:</strong>
          <span id="upsell-review-reported-date"></span>
        </div>

        <div class="mb-2">
          <strong>Screenshot:</strong>
          <span id="upsell-review-screenshot"></span>
        </div>
      </div>
    `,

      footer: `
      <!-- APP-MODAL-MAIN-ACTIONS -->
      <div id="upsell-form-footer">
        <button
          type="button"
          class="btn btn-secondary btn-cancel"
        >
          Cancel
        </button>

        <button
          type="button"
          class="btn btn-primary btn-review"
        >
          Review Upsell
        </button>
      </div>

      <!-- APP-MODAL-REVIEW-ACTIONS -->
      <div id="upsell-review-footer" class="d-none">
        <button
          type="button"
          class="btn btn-secondary btn-modal-back"
        >
          Back
        </button>

        <button
          type="button"
          class="btn btn-success btn-proceed"
        >
          Proceed
        </button>
      </div>
    `,

      review: {
        enabled: true,

        selectors: {
          main: "#upsell-form-body, #upsell-form-footer",
          review: "#upsell-review-body, #upsell-review-footer",
          trigger: ".btn-review",
          back: ".btn-modal-back",
          proceed: ".btn-proceed",
        },

        getData($modal) {
          return getUpsellFormData($modal);
        },

        onReview($modal, data) {
          $modal.find("#upsell-review-client").text(data.clientName);

          $modal.find("#upsell-review-hours").text(`${data.upsellHours} hrs`);

          $modal
            .find("#upsell-review-total-hours")
            .text(
              data.totalHours === ""
                ? "Not provided"
                : `${data.totalHours} hrs`,
            );

          $modal
            .find("#upsell-review-orasan-date")
            .text(data.orasanDate || "Not provided");

          $modal.find("#upsell-review-reported-date").text(data.reportedDate);

          $modal
            .find("#upsell-review-screenshot")
            .text(data.screenshot || "Not provided");
        },

        onProceed($modal, data, $button, controls) {
          return submitUpsellToServer($modal, data, $button, controls);
        },
      },

      onOpen($modal) {
        $modal
          .off(UPSELL_MODAL_NS)
          .on(`click${UPSELL_MODAL_NS}`, ".btn-cancel", () => {
            AppUtils.closeModal(MODAL_ID);
          });
      },

      onClose($modal) {
        $modal.off(UPSELL_MODAL_NS);
      },
    });
  }

  function getUpsellFormData($modal) {
    const $form = $modal.find("#upsellOpportunityForm");

    if (!$form.length) {
      return null;
    }

    const clientNameResult = ValidationModule.requiredString(
      $form.find("#opportunity-clientName").val(),
      "Client name",
      { maxLength: 100 },
    );

    if (!clientNameResult.valid) {
      AppUtils.showError(clientNameResult.message);
      return null;
    }

    const screenshot = String(
      $form.find("#opportunity-screenshot").val() || "",
    ).trim();

    const upsellHoursResult = ValidationModule.number(
      $form.find("#opportunity-upsellHours").val(),
      "Upsell hours",
      { min: Number.EPSILON },
    );

    if (!upsellHoursResult.valid) {
      AppUtils.showError(upsellHoursResult.message);
      return null;
    }

    const totalHoursRaw = String(
      $form.find("#opportunity-totalHours").val() || "",
    ).trim();

    let totalHours = "";

    if (totalHoursRaw) {
      const result = ValidationModule.number(totalHoursRaw, "Orasan hours", {
        min: Number.EPSILON,
      });

      if (!result.valid) {
        AppUtils.showError(result.message);
        return null;
      }

      totalHours = result.value;
    }

    const orasanDate = String(
      $form.find("#opportunity-orasanDate").val() || "",
    ).trim();

    const reportedDateResult = ValidationModule.requiredString(
      $form.find("#opportunity-reportedDate").val(),
      "Reported date",
      { maxLength: 100 },
    );

    if (!reportedDateResult.valid) {
      AppUtils.showError(reportedDateResult.message);
      return null;
    }

    return {
      clientName: clientNameResult.value,
      screenshot,
      upsellHours: upsellHoursResult.value,
      totalHours,
      orasanDate,
      reportedDate: reportedDateResult.value,
    };
  }

  function submitUpsellToServer($modal, data, $submitBtn, controls = {}) {
    if (isAdmin) {return;}
    AppUtils.submitForm({
      gscriptFunc: "addUpsellEntry",
      data,
      $btn: $submitBtn,
      loadingText: "Saving upsell",

      onSuccess: () => {
        handleUpsellSaveSuccess();
      },

      onError: (error) => {
        console.error("addUpsellEntry failed:", error);

        controls.release?.();

        const message = "Failed to save upsell opportunity.";

        AppUtils.showFeedback(message, {
          target: "#upsell-feedback",
          type: "error",
        });

        console.error("[ClientOpportunities] Error:", error?.message || message);
      },
    });
  }

  function handleUpsellSaveSuccess() {
    AppUtils.showFeedback("Record added successfully!", {
      target: "#upsell-feedback",
      type: "success",
    });

    AppUtils.closeModal(MODAL_ID);

    AppUtils.resetCacheKeys([
      UPSELL_RECORDS_CACHE_KEY,
      UPSELL_SUMMARY_CACHE_KEY,
    ]);

    loadUpsellSummary(true);
    loadUpsellRecords(true);
  }

  function renderUpsellMobile(records = []) {
    renderMobileStack(
      UPSELL_MOBILE_ID,
      records,
      (row) => {
        const clientName = row?.[0] ?? "Unnamed Client";
        const managerName = isAdmin ? row?.[3] : "";

        return `
        <div class="table-details-mobile-stack-card">
          <div class="table-details-mobile-stack-heading">
            <div class="table-details-mobile-stack-identity">
              <strong>${AppUtils.escapeHtml(String(clientName))}</strong>

              ${
                managerName
                  ? `<span class="badge bg-light text-muted border fw-normal w-fit mt-1">
                       ${AppUtils.escapeHtml(String(managerName))}
                     </span>`
                  : ""
              }
            </div>
          </div>

          <div class="table-details-mobile-stack-metrics">
            ${mobileCardField("Upsell Hours", row?.[1])}
            ${mobileCardField("Orasan Date", row?.[2])}
          </div>
        </div>
      `;
      },
      "No upsell records yet.",
    );
  }

  // ----------------------------------------------------------
  // Legacy Clients records
  // ----------------------------------------------------------

  async function loadLegacyClients(forceRefresh = false) {
    loadLegacySummary(forceRefresh);

    if (forceRefresh) {
      forceLegacyRefresh = true;
    }

    if (DataTableModule.getInstance(LEGACY_TABLE_ID)) {
      DataTableModule.getInstance(LEGACY_TABLE_ID).ajax.reload(null, false);
      return;
    }

    initLegacyTable();
  }

  async function loadLegacySummary(forceRefresh = false) {
    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.cachedGScriptCall(
        getOpportunitiesCacheKey("legacySummary"),
        isAdmin ? "getAdminLegacyClientsSummary" : "getLegacyClientsSummary",
        [sessionId, signature],
        (summary) => {
          renderLegacySummary(summary);
        },
        false,
        forceRefresh,
      );
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(
        error?.message || "Unable to load legacy client summary.",
      );
    }
  }

  function initLegacyTable() {
    legacyInitialLoad = true;
    legacyLatestDraw = -1;
    legacyLatestCacheIdentity = null;

    legacyRequestVersion++;

    const requestVersion = legacyRequestVersion;

    TableModule.destroyMobileStackControls(LEGACY_TABLE_ID);
    DataTableModule.destroy(LEGACY_TABLE_ID);

    const serverFunction = isAdmin
      ? "getAdminLegacyClientsDataTable"
      : "getLegacyClientsDataTable";

    DataTableModule.init({
      title: LEGACY_TABLE_TITLE,
      tableId: LEGACY_TABLE_ID,
      debug: false,
      options: {
        serverSide: true,
        processing: true,
        searching: true,
        searchDelay: 350,
        orderMulti: false,
        deferRender: true,
        scrollCollapse: true,
        order: [[0, "asc"]],

        paging: true,
        pageLength: 10,

        layout: {
          topStart: null,
          topEnd: null,
          bottomStart: ["info"],
          bottomEnd: ["search", "paging"],
        },

        columns: [
          {
            data: 0,
            render: (data, type, row) => {
              const clientName = String(data ?? "");

              if (type !== "display") {
                return clientName;
              }

              const managerName = isAdmin ? row?.[2] : "";

              return `
            ${AppUtils.escapeHtml(clientName)}
            ${
              managerName
                ? `<div class="mt-1">
                     <span class="badge bg-light text-muted border fw-normal w-fit">
                       ${AppUtils.escapeHtml(String(managerName))}
                     </span>
                   </div>`
                : ""
            }
          `;
            },
          },
          {
            data: 1,
          },
        ],

        ajax: (request, done, settings, context, fail) => {
          AppUtils.gScriptRun({
            gscriptFunc: serverFunction,
            args: [context.sessionId, context.signature, context.request],
            staleCheck: true,
            onSuccess: done,
            onError: fail,
          });
        },

        batchCache: {
          enabled: true,
          expiry: TABLE_CACHE_EXPIRY,
          backgroundRefresh: true,

          getKey: async (dtRequest) => {
            const [sessionId, signature] = await getAuthArgs();

            if (!bound || requestVersion !== legacyRequestVersion) {
              return null;
            }

            const request = DataTableModule.normalizeRequest(dtRequest);

            const cacheIdentity = DataTableModule.createCacheIdentity(
              LEGACY_CACHE_PREFIX,
              [sessionId, signature, isAdmin ? "admin" : "manager"],
              {
                start: request.start,
                length: request.length,
                search: request.search,
                orderColumn: request.orderColumn,
                orderDirection: request.orderDirection,
              },
            );

            if (request.draw >= legacyLatestDraw) {
              legacyLatestDraw = request.draw;
              legacyLatestCacheIdentity = cacheIdentity;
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
            bound &&
            context.requestVersion === legacyRequestVersion &&
            context.request.draw === legacyLatestDraw &&
            context.cacheIdentity === legacyLatestCacheIdentity,

          shouldBypassCache: () => {
            const shouldBypass = forceLegacyRefresh;
            forceLegacyRefresh = false;
            return shouldBypass;
          },

          onCacheMiss: () => {
            if (legacyInitialLoad) {
              showOpportunitiesTableLoaders(LEGACY_TABLE_ID, LEGACY_MOBILE_ID);
            }
          },

          onCachedData: () => {
            hideOpportunitiesTableLoaders(LEGACY_TABLE_ID, LEGACY_MOBILE_ID);
            legacyInitialLoad = false;
          },

          onFreshData: () => {
            hideOpportunitiesTableLoaders(LEGACY_TABLE_ID, LEGACY_MOBILE_ID);

            legacyInitialLoad = false;
          },

          onError: (error) => {
            hideOpportunitiesTableLoaders(LEGACY_TABLE_ID, LEGACY_MOBILE_ID);

            console.error("Legacy Clients table request failed:", error);

            if (legacyInitialLoad) {
              legacyInitialLoad = false;

              TableModule.showRegularTableError(
                LEGACY_TABLE_ID,
                "Unable to load legacy clients.",
              );

              AppUtils.errorDataMobileLoader(
                "Unable to load legacy clients.",
                LEGACY_MOBILE_ID,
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
          icon: "pe-7s-users",
          title: "No legacy clients found",
          message: "No legacy clients match your search.",
        },

        initialState: {
          icon: "pe-7s-users",
          title: "Legacy clients",
          message: "Legacy client records will appear here once available.",
        },
      },
    });

    TableModule.initMobileStackControls({
      tableId: LEGACY_TABLE_ID,
      containerId: LEGACY_MOBILE_ID,

      searchable: true,
      sortable: true,
      pagination: true,
      pageSizes: [10, 20, 50],

      defaultSortColumn: 0,
      defaultSortDirection: "asc",

      sortColumns: [
        { label: "Client Name", column: 0 },
        { label: "Client Type", column: 1 },
      ],

      onRender: (rows) => {
        renderLegacyMobile(rows);
      },
    });
  }

  function renderLegacySummary(data) {
    $("#opportunities-legacy-clients").text(data.total ?? 0);

    $("#opportunities-fixed-clients").text(data.fixed ?? 0);

    $("#opportunities-manual-clients").text(data.manual ?? 0);

    $("#opportunities-hourly-clients").text(data.hourly ?? 0);
  }

  function renderLegacyMobile(clients = []) {
    renderMobileStack(
      LEGACY_MOBILE_ID,
      clients,
      (row) => {
        const clientName = row?.[0] ?? "Unnamed Client";
        const clientType = row?.[1] ?? "—";
        const managerName = isAdmin ? row?.[2] : "";

        return `
        <div class="table-details-mobile-stack-card">
          <div class="table-details-mobile-stack-heading">
            <div class="table-details-mobile-stack-identity">
              <strong>
                ${AppUtils.escapeHtml(String(clientName))}
              </strong>

              ${
                managerName
                  ? `<span class="badge bg-light text-muted border fw-normal w-fit mt-1">
                       ${AppUtils.escapeHtml(String(managerName))}
                     </span>`
                  : ""
              }
            </div>
          </div>

          <div class="table-details-mobile-stack-metrics">
            ${mobileCardField("Client Type", clientType)}
          </div>
        </div>
      `;
      },
      "No legacy clients found.",
    );
  }

  // ----------------------------------------------------------
  // Hourly
  // ----------------------------------------------------------

  function loadHourlyChart(forceRefresh = false) {
    if (isAdmin) {
      ChartModule.loadAdminHourlyChart();
      return;
    }

    ChartModule.loadChart("hourly", false, false, forceRefresh, false);
  }

  async function loadTotalHourlyHours() {
    try {
      const [sessionId, signature] = await getAuthArgs();

      AppUtils.gScriptRun({
        gscriptFunc: isAdmin
          ? "getAdminTotalHourlyHours"
          : "getDirectCellValueSafe",

        args: isAdmin
          ? [sessionId, signature]
          : [sessionId, signature, "Hourly History", "B8"],

        onSuccess: (value) => {
          $("#opportunities-hourly-hours").text(
            AppUtils.formatHours(Number(value) || 0),
          );

          updateTotalTrackedHours();
        },

        onError: (error) => {
          const message = "Unable to load hourly totals.";

          AppUtils.showFeedback(message, {
            target: "#hourly-feedback",
            type: "error",
          });

          console.error(
            "[ClientOpportunities] Error:",
            error?.message || message,
          );
        },
      });
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      AppUtils.showError(error?.message || "Unable to load hourly totals.");
    }
  }

  function getOpportunitiesCacheKey(cacheKey) {
    return isAdmin ? `${cacheKey}_admin` : cacheKey;
  }

  // ----------------------------------------------------------
  // Add hourly monthly total modal
  // ----------------------------------------------------------

  function openHourlyModal() {
    if (isAdmin) {return;}
    AppUtils.openModal(MODAL_ID, {
      size: "md",
      placement: "center",

      header: `
      <strong>Add Current Month Total</strong>
    `,

      body: `
      <div id="hourly-form-body">
        <form id="addOpportunityHourlyForm">

          <div class="position-relative form-group">
            <label for="opportunity-hourly-value">
              Current Month Total
            </label>

            <input
              type="number"
              step="0.01"
              id="opportunity-hourly-value"
              class="form-control"
              placeholder="Enter Current Month Total"
              required
            >
          </div>

        </form>
      </div>

      <div id="hourly-review-body" class="d-none">
        <p class="mb-2">
          Please review the current month total before submitting.
        </p>

        <div class="fw-semibold fs-5">
          <span id="hourly-review-value"></span> hrs
        </div>
      </div>
    `,

      footer: `
      <!-- APP-MODAL-MAIN-ACTIONS -->
      <div id="hourly-form-footer">
        <button
          type="button"
          class="btn btn-secondary btn-cancel"
        >
          Cancel
        </button>

        <button
          type="button"
          class="btn btn-primary btn-review"
        >
          Review Total
        </button>
      </div>

      <!-- APP-MODAL-REVIEW-ACTIONS -->
      <div id="hourly-review-footer" class="d-none">
        <button
          type="button"
          class="btn btn-secondary btn-modal-back"
        >
          Back
        </button>

        <button
          type="button"
          class="btn btn-success btn-proceed"
        >
          Proceed
        </button>
      </div>
    `,

      review: {
        enabled: true,

        selectors: {
          main: "#hourly-form-body, #hourly-form-footer",
          review: "#hourly-review-body, #hourly-review-footer",
          trigger: ".btn-review",
          back: ".btn-modal-back",
          proceed: ".btn-proceed",
        },

        getData($modal) {
          const $input = $modal.find("#opportunity-hourly-value");

          const result = ValidationModule.number(
            $input.val(),
            "Current month total",
            { min: Number.EPSILON },
          );

          if (!result.valid) {
            AppUtils.showError(result.message);
            return null;
          }

          return {
            value: result.value,
          };
        },

        onReview($modal, data) {
          $modal.find("#hourly-review-value").text(data.value.toFixed(2));
        },

        onProceed($modal, data, $button, controls) {
          return submitHourlyTotalToServer(
            $modal,
            data.value,
            $button,
            controls,
          );
        },
      },

      onOpen($modal) {
        $modal
          .off(HOURLY_MODAL_NS)
          .on(`click${HOURLY_MODAL_NS}`, ".btn-cancel", () => {
            AppUtils.closeModal(MODAL_ID);
          });
      },

      onClose($modal) {
        $modal.off(HOURLY_MODAL_NS);
      },
    });
  }

  function submitHourlyTotalToServer($modal, value, $submitBtn, controls = {}) {
    if (isAdmin) {return;}
    AppUtils.submitForm({
      gscriptFunc: "addCurrMthTotalHrly",
      data: value,
      $btn: $submitBtn,
      loadingText: "Saving",

      onSuccess: () => {
        AppUtils.showFeedback("Successfully added total!", {
          target: "#hourly-feedback",
          type: "success",
        });

        AppUtils.closeModal(MODAL_ID);

        loadHourlyChart(true);
        loadTotalHourlyHours();
      },

      onError: (error) => {
        controls.release?.();

        const message = "Failed to save current month total.";

        AppUtils.showFeedback(message, {
          target: "#hourly-feedback",
          type: "error",
        });

        console.error(
          "[ClientOpportunities] Error:",
          error?.message || message,
        );
      },
    });
  }

  function renderMobileStack(containerId, data, renderCard, emptyMessage) {
    const $container = $(containerId);

    if (!$container.length) {
      return;
    }

    if (!Array.isArray(data) || !data.length) {
      $container.html(`
      <div class="admin-client-empty">
        <i class="fa fa-folder-open"></i>
        <strong>${AppUtils.escapeHtml(emptyMessage || "No records found.")}</strong>
        <span>There are currently no records available.</span>
      </div>
    `);

      return;
    }

    $container.html(data.map(renderCard).join(""));
  }

  function mobileCardField(label, value) {
    return `
    <div>
      <span>${AppUtils.escapeHtml(label)}</span>
      <strong>${AppUtils.escapeHtml(String(value ?? "—"))}</strong>
    </div>
  `;
  }

  function showOpportunitiesTableLoaders(tableId, mobileId) {
    DataTableModule.showLoaderDelayed(tableId, {
      delay: 3000,
      message: "",
      mobileContainerId: mobileId,
    });
  }

  function hideOpportunitiesTableLoaders(tableId, mobileId) {
    DataTableModule.clearLoaderDelay(tableId, mobileId);
  }

  return {
    init,
    destroy,
  };
})();

export { clientOpportunitiesPage };
