import { AppUtils } from "../utils/utils";

const RequestManager = (() => {
  const STORAGE_KEY = "gcb_request_manager_v1";

  const MAX_HISTORY = 50;
  const HOURS_BATCH_DELAY = 400;
  const STATUS_BATCH_DELAY = 400;

  const handlers = new Map();
  const listeners = new Set();

  const STATUS_REQUEST_TYPES = new Set([
    "update-client-record-status",
    "update-admin-client-record-status",
  ]);

  let processing = false;
  let processTimer = null;

  let state = {
    queue: [],
    history: [],
  };

  let activeStorageKey = null;

  function getAccountStorageKey(googleSub) {
    if (!googleSub) {
      throw new Error(
        "Request Manager requires an authenticated Google account.",
      );
    }

    return `gcb_${encodeURIComponent(googleSub)}_${STORAGE_KEY}`;
  }

  function loadState(storageKey) {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));

      if (!saved || !Array.isArray(saved.queue)) {
        return { queue: [], history: [] };
      }

      const queue = saved.queue.map((request) => {
        if (request.status === "running") {
          return {
            ...request,
            status: "interrupted",
            message:
              "The browser session ended while this request was running. Verify its result before resubmitting.",
          };
        }

        return request;
      });

      return {
        queue,
        history: Array.isArray(saved.history) ? saved.history : [],
      };
    } catch (error) {
      console.warn("[RequestManager] Unable to load requests:", error);

      return {
        queue: [],
        history: [],
      };
    }
  }

  function initializeForAccount(googleSub) {
    const storageKey = getAccountStorageKey(googleSub);

    if (activeStorageKey === storageKey) {
      return getState();
    }

    if (activeStorageKey && processing) {
      throw new Error(
        "Cannot switch Request Manager accounts while a request is processing. Reload the application first.",
      );
    }

    if (processTimer) {
      clearTimeout(processTimer);
      processTimer = null;
    }

    activeStorageKey = storageKey;
    state = loadState(storageKey);

    // Handlers may have registered before authentication.
    // Start processing only after the account queue is loaded.
    scheduleProcessQueue(0);

    return getState();
  }

  function persist() {
    if (!activeStorageKey) {
      return;
    }

    try {
      localStorage.setItem(activeStorageKey, JSON.stringify(state));
    } catch (error) {
      console.warn("[RequestManager] Unable to persist requests:", error);
    }
  }

  function notify() {
    persist();

    const snapshot = getState();

    listeners.forEach((listener) => {
      try {
        listener(snapshot);
      } catch (error) {
        console.error("[RequestManager] Listener failed:", error);
      }
    });
  }

  function getState() {
    return {
      queue: state.queue.map((item) => ({
        ...item,
        payload: item.payload
          ? {
              ...item.payload,

              ...(Array.isArray(item.payload.records)
                ? {
                    records: item.payload.records.map((record) => ({
                      ...record,
                    })),
                  }
                : {}),

              ...(Array.isArray(item.payload.operations)
                ? {
                    operations: item.payload.operations.map((operation) => ({
                      ...operation,
                    })),
                  }
                : {}),
            }
          : item.payload,
      })),
      history: state.history.map((item) => ({ ...item })),
    };
  }

  function normalizeText(value) {
    return String(value ?? "")
      .trim()
      .toLowerCase();
  }

  function normalizeHoursPayload(payload) {
    if (!payload || typeof payload !== "object") {
      throw new Error("Invalid hours request payload.");
    }

    const client = String(payload.client ?? "").trim();

    if (!client) {
      throw new Error("Client is required.");
    }

    // Backward compatibility with the original single-entry payload.
    const sourceRecords = Array.isArray(payload.records)
      ? payload.records
      : [payload];

    const records = sourceRecords.map((record) => ({
      type: String(record.type ?? "").trim(),
      task: String(record.task ?? "").trim(),
      hour: Number(record.hour ?? record.hours),
    }));

    if (
      !records.length ||
      records.some(
        (record) =>
          !record.type ||
          !record.task ||
          !Number.isFinite(record.hour) ||
          record.hour <= 0,
      )
    ) {
      throw new Error("One or more hour entries are invalid.");
    }

    return { client, records };
  }

  function normalizeStatusPayload(payload) {
    if (!payload || typeof payload !== "object") {
      throw new Error("Invalid status request payload.");
    }

    const clientName = String(payload.clientName ?? "").trim();
    const spreadsheetId = String(payload.spreadsheetId ?? "").trim();
    const sheetId = Number(payload.sheetId);

    if (!clientName || !spreadsheetId || !Number.isInteger(sheetId)) {
      throw new Error("Client and source sheet are required.");
    }

    if (!Array.isArray(payload.operations) || payload.operations.length === 0) {
      throw new Error("At least one status operation is required.");
    }

    const operations = payload.operations.map((operation) => {
      const normalized = {
        ...operation,
        clientName,
        spreadsheetId,
        sheetId,
        rowIndex: Number(operation.rowIndex),
        statusColumnIndex: Number(operation.statusColumnIndex),
        newStatus: String(operation.newStatus ?? "")
          .trim()
          .toUpperCase(),
      };

      if (
        !Number.isInteger(normalized.rowIndex) ||
        normalized.rowIndex < 3 ||
        normalized.statusColumnIndex !== 9 ||
        ![
          "INVOICED",
          "PAID",
          "UNPAID",
          "OUTSTANDING",
          "DISPUTED",
          "UNTRACKED",
        ].includes(normalized.newStatus) ||
        !normalized.expectedType ||
        normalized.expectedTask === null ||
        normalized.expectedHours === null ||
        normalized.expectedDate === null ||
        normalized.originalStatus === null
      ) {
        throw new Error("A status operation contains invalid data.");
      }

      return normalized;
    });

    return {
      managerId: String(payload.managerId ?? "").trim(),
      managerName: String(payload.managerName ?? "").trim(),
      clientName,
      spreadsheetId,
      sheetId,
      operations,
    };
  }

  function mergeStatusPayload(existingPayload, incomingPayload) {
    const existing = normalizeStatusPayload(existingPayload);
    const incoming = normalizeStatusPayload(incomingPayload);

    if (
      normalizeText(existing.clientName) !==
        normalizeText(incoming.clientName) ||
      normalizeText(existing.managerId) !== normalizeText(incoming.managerId) ||
      existing.spreadsheetId !== incoming.spreadsheetId ||
      existing.sheetId !== incoming.sheetId
    ) {
      return null;
    }

    const operations = existing.operations.map((operation) => ({
      ...operation,
    }));

    incoming.operations.forEach((incomingOperation) => {
      const match = operations.find(
        (operation) =>
          operation.rowIndex === incomingOperation.rowIndex &&
          operation.statusColumnIndex === incomingOperation.statusColumnIndex,
      );

      if (match) {
        // Preserve the original snapshot used for server validation.
        // Only the intended final status changes.
        match.newStatus = incomingOperation.newStatus;
      } else {
        operations.push({ ...incomingOperation });
      }
    });

    return {
      managerId: existing.managerId,
      managerName: existing.managerName,
      clientName: existing.clientName,
      spreadsheetId: existing.spreadsheetId,
      sheetId: existing.sheetId,
      operations,
    };
  }

  function mergeHoursPayload(existingPayload, incomingPayload) {
    const existing = normalizeHoursPayload(existingPayload);
    const incoming = normalizeHoursPayload(incomingPayload);

    if (normalizeText(existing.client) !== normalizeText(incoming.client)) {
      return null;
    }

    const records = existing.records.map((record) => ({ ...record }));

    incoming.records.forEach((incomingRecord) => {
      const match = records.find(
        (record) =>
          normalizeText(record.type) === normalizeText(incomingRecord.type) &&
          normalizeText(record.task) === normalizeText(incomingRecord.task) &&
          record.hour + incomingRecord.hour <= 24,
      );

      if (match) {
        match.hour += incomingRecord.hour;
      } else {
        records.push({ ...incomingRecord });
      }
    });

    return {
      client: existing.client,
      records,
    };
  }

  function scheduleProcessQueue(delay = 0) {
    if (!activeStorageKey) {
      return;
    }

    if (processTimer !== null) {
      clearTimeout(processTimer);
    }

    processTimer = setTimeout(() => {
      processTimer = null;
      processQueue();
    }, delay);
  }

  function registerHandler(type, handler) {
    if (typeof handler !== "function") {
      throw new TypeError(`Handler for "${type}" must be a function.`);
    }

    handlers.set(type, handler);
    processQueue();
  }

  function subscribe(listener) {
    listeners.add(listener);
    listener(getState());

    return () => listeners.delete(listener);
  }

  function enqueue(type, payload, title) {
    if (!activeStorageKey) {
      throw new Error(
        "Request Manager is not initialized for an authenticated account.",
      );
    }
    
    if (!handlers.has(type)) {
      throw new Error(`No request handler registered for "${type}".`);
    }

    if (type === "record-hours") {
      const normalizedPayload = normalizeHoursPayload(payload);
      const normalizedClient = normalizeText(normalizedPayload.client);

      // Only merge into a compatible request that is still pending.
      const existing = state.queue.find(
        (request) =>
          request.type === "record-hours" &&
          ["pending", "paused"].includes(request.status) &&
          normalizeText(request.payload?.client) === normalizedClient,
      );

      if (existing) {
        existing.payload = mergeHoursPayload(
          existing.payload,
          normalizedPayload,
        );

        const entryCount = existing.payload.records.length;

        existing.title = `Record hours — ${existing.payload.client} (${entryCount} entries)`;
        existing.message = "Additional hours added to this pending request";
        existing.updatedAt = Date.now();

        notify();
        scheduleProcessQueue(HOURS_BATCH_DELAY);

        return existing.id;
      }

      payload = normalizedPayload;
    }

    if (STATUS_REQUEST_TYPES.has(type)) {
      const normalizedPayload = normalizeStatusPayload(payload);

      const existing = state.queue.find(
        (request) =>
          request.type === type &&
          ["pending", "paused"].includes(request.status) &&
          normalizeText(request.payload?.managerId) ===
            normalizeText(normalizedPayload.managerId) &&
          normalizeText(request.payload?.clientName) ===
            normalizeText(normalizedPayload.clientName) &&
          request.payload?.spreadsheetId === normalizedPayload.spreadsheetId &&
          Number(request.payload?.sheetId) === normalizedPayload.sheetId,
      );

      if (existing) {
        existing.payload = mergeStatusPayload(
          existing.payload,
          normalizedPayload,
        );

        existing.title =
          `Update statuses — ${existing.payload.clientName} ` +
          `(${existing.payload.operations.length} operations)`;

        existing.message =
          "Additional status changes added to this pending request";

        existing.updatedAt = Date.now();

        notify();
        scheduleProcessQueue(STATUS_BATCH_DELAY);

        return existing.id;
      }

      payload = normalizedPayload;
    }

    const request = {
      id: crypto.randomUUID(),
      type,
      title:
        title ||
        (type === "record-hours" ? `Record hours — ${payload.client}` : type),
      payload,
      status: "pending",
      message: "Waiting to start",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    state.queue.push(request);
    notify();

    // Give consecutive hour submissions a chance to merge.
    // Other request types retain immediate processing.
    scheduleProcessQueue(
      type === "record-hours"
        ? HOURS_BATCH_DELAY
        : STATUS_REQUEST_TYPES.has(type)
          ? STATUS_BATCH_DELAY
          : 0,
    );

    return request.id;
  }

  function updateRequest(id, updates) {
    const request = state.queue.find((item) => item.id === id);

    if (!request) {
      return;
    }

    Object.assign(request, updates, { updatedAt: Date.now() });
    notify();
  }

  async function processQueue() {
    if (!activeStorageKey) {
      return;
    }

    if (processing) {
      return;
    }

    processing = true;

    try {
      while (true) {
        const request = state.queue.find((item) => item.status === "pending");

        if (!request) {
          break;
        }

        const handler = handlers.get(request.type);

        if (!handler) {
          break;
        }

        if (
          request.type === "record-hours" ||
          STATUS_REQUEST_TYPES.has(request.type)
        ) {
          const batchDelay =
            request.type === "record-hours"
              ? HOURS_BATCH_DELAY
              : STATUS_BATCH_DELAY;

          const remainingDelay = batchDelay - (Date.now() - request.updatedAt);

          if (remainingDelay > 0) {
            scheduleProcessQueue(remainingDelay);
            break;
          }
        }

        updateRequest(request.id, {
          status: "running",
          message: "Processing request",
        });

        try {
          const result = await handler(request.payload, {
            requestId: request.id,
            updateProgress: (message) => {
              updateRequest(request.id, {
                message: String(message || "Processing request"),
              });
            },
          });

          if (result?.cancelled === true) {
            finishRequest(request, "cancelled", "Cancelled by user", result);
            continue;
          }

          if (STATUS_REQUEST_TYPES.has(request.type) && result?.success === false) {
            finishRequest(
              request,
              result.succeeded > 0 ? "completed" : "failed",
              result.succeeded > 0
                ? `${result.succeeded} updated; ${result.failed} failed.`
                : `All ${result.failed} status updates failed.`,
              result,
            );

            continue;
          }

          if (
            [
              "formula-clone",
              "formula-injection",
              "admin-combined-backup",
            ].includes(request.type) &&
            result?.success === false
          ) {
            finishRequest(
              request,
              "failed",
              result.message ||
                `Deployment completed with errors: ${Number(result.failed || 0)} destination(s) failed.`,
              result,
            );
            continue;
          }

          finishRequest(request, "completed", "Completed successfully", result);
        } catch (error) {
          finishRequest(
            request,
            "failed",
            error?.message || "Request failed",
            error?.results ? { results: error.results } : null,
          );
        }
      }
    } finally {
      processing = false;
    }
  }

  function finishRequest(request, status, message, result = null) {
    const index = state.queue.findIndex((item) => item.id === request.id);

    if (index === -1) {
      return;
    }

    const [finished] = state.queue.splice(index, 1);

    state.history.unshift({
      ...finished,
      status,
      message,
      result: result ?? null,
      updatedAt: Date.now(),
    });

    state.history = state.history.slice(0, MAX_HISTORY);

    notify();

    // Play an error sound when a request fails.
    if (status === "failed") {
      AppUtils.playErrorRequest();
      return;
    }

    // Check whether any active requests remain.
    const hasActiveRequests = state.queue.some((item) =>
      ["pending", "running"].includes(item.status),
    );

    // Notify when the last active request finishes successfully.
    if (status === "completed" && !hasActiveRequests) {
      AppUtils.playSuccessRequest();
    }
  }

  function retryRequest(id) {
    let request = state.queue.find((item) => item.id === id);

    if (request && isNonRetryableRequest(request)) {
      return false;
    }

    if (request && !handlers.has(request.type)) {
      return false;
    }

    if (request) {
      if (!["interrupted", "failed"].includes(request.status)) {
        return false;
      }
    } else {
      const historyIndex = state.history.findIndex((item) => item.id === id);

      if (historyIndex === -1) {
        return false;
      }

      const historyRequest = state.history[historyIndex];

      if (
        isNonRetryableRequest(historyRequest) ||
        !["interrupted", "failed"].includes(historyRequest.status) ||
        !handlers.has(historyRequest.type)
      ) {
        return false;
      }

      request = {
        ...historyRequest,
        status: "pending",
        message: "Retry requested. Checking previously applied entries.",
        updatedAt: Date.now(),
      };

      state.history.splice(historyIndex, 1);
      state.queue.push(request);
      notify();
    }

    if (!handlers.has(request.type)) {
      return false;
    }

    updateRequest(request.id, {
      status: "pending",
      message: "Retry requested. Checking previously applied entries.",
    });

    processQueue();

    return true;
  }

  function isNonRetryableRequest(request) {
    return /\bHOURS_CONFLICT\s*:/i.test(String(request?.message || ""));
  }

  function getRetryableRequests() {
    return [...state.queue, ...state.history].filter(
      (request) =>
        ["interrupted", "failed"].includes(request.status) &&
        handlers.has(request.type) &&
        !isNonRetryableRequest(request),
    );
  }

  function retryRequests(ids) {
    const idsToRetry = [...new Set(ids)];
    let retriedCount = 0;

    idsToRetry.forEach((id) => {
      if (retryRequest(id)) {
        retriedCount++;
      }
    });

    return retriedCount;
  }

  function dismissRequest(id) {
    const index = state.queue.findIndex((item) => item.id === id);

    if (index === -1) {
      return false;
    }

    const request = state.queue[index];

    if (request.status === "running" || request.status === "pending") {
      return false;
    }

    state.queue.splice(index, 1);
    notify();

    return true;
  }

  function cancelRequest(id) {
    const index = state.queue.findIndex((item) => item.id === id);

    if (index === -1) {
      return false;
    }

    const request = state.queue[index];

    // Only pending requests can be cancelled.
    if (!["pending", "paused"].includes(request.status)) {
      return false;
    }

    state.queue.splice(index, 1);

    state.history.unshift({
      ...request,
      status: "cancelled",
      message: "Cancelled by user",
      updatedAt: Date.now(),
    });

    state.history = state.history.slice(0, MAX_HISTORY);

    // Keep the scheduled timer if another request is still pending.
    const hasPendingRequests = state.queue.some((item) =>
      ["pending", "paused"].includes(item.status),
    );

    if (!hasPendingRequests && processTimer !== null) {
      clearTimeout(processTimer);
      processTimer = null;
    } else if (hasPendingRequests && processTimer === null && !processing) {
      scheduleProcessQueue();
    }

    notify();

    return true;
  }

  function pauseRequest(id) {
    const request = state.queue.find((item) => item.id === id);

    // Only requests that have not started can be paused.
    if (!request || request.status !== "pending") {
      return false;
    }

    updateRequest(id, {
      status: "paused",
      message: "Paused by user",
    });

    return true;
  }

  function resumeRequest(id) {
    const request = state.queue.find((item) => item.id === id);

    if (!request || request.status !== "paused") {
      return false;
    }

    updateRequest(id, {
      status: "pending",
      message: "Resumed. Waiting to start",
    });

    scheduleProcessQueue();

    return true;
  }

  function updatePendingRequests(ids, action) {
    const idsToUpdate = new Set(ids);
    let updatedCount = 0;

    state.queue.forEach((request) => {
      if (!idsToUpdate.has(request.id)) {
        return;
      }

      if (action === "pause" && request.status === "pending") {
        request.status = "paused";
        request.message = "Paused by user";
        request.updatedAt = Date.now();
        updatedCount++;
      } else if (action === "resume" && request.status === "paused") {
        request.status = "pending";
        request.message = "Resumed. Waiting to start";
        request.updatedAt = Date.now();
        updatedCount++;
      }
    });

    if (updatedCount > 0) {
      notify();

      if (action === "resume") {
        scheduleProcessQueue();
      }
    }

    return updatedCount;
  }

  function pauseRequests(ids) {
    return updatePendingRequests(ids, "pause");
  }

  function resumeRequests(ids) {
    return updatePendingRequests(ids, "resume");
  }

  function archiveHistory() {
    state.history = [];
    notify();
  }

  function archiveHistoryByIds(ids) {
    const idsToRemove = new Set(ids);

    if (!idsToRemove.size) {
      return;
    }

    state.history = state.history.filter(
      (request) => !idsToRemove.has(request.id),
    );

    notify();
  }

  function dismissHistoryItem(id) {
    const index = state.history.findIndex((item) => item.id === id);

    if (index === -1) {
      return false;
    }

    state.history.splice(index, 1);
    notify();

    return true;
  }

  function movePendingRequest(id, direction) {
    const allowedDirections = ["top", "up", "down", "bottom"];

    if (!allowedDirections.includes(direction)) {
      return false;
    }

    // Only pending requests can be reordered.
    const pendingRequests = state.queue.filter(
      (request) => request.status === "pending",
    );

    const currentIndex = pendingRequests.findIndex(
      (request) => request.id === id,
    );

    if (currentIndex === -1) {
      return false;
    }

    let targetIndex = currentIndex;

    switch (direction) {
      case "top":
        targetIndex = 0;
        break;

      case "up":
        targetIndex = Math.max(0, currentIndex - 1);
        break;

      case "down":
        targetIndex = Math.min(pendingRequests.length - 1, currentIndex + 1);
        break;

      case "bottom":
        targetIndex = pendingRequests.length - 1;
        break;
    }

    if (targetIndex === currentIndex) {
      return false;
    }

    // Reorder only the pending requests.
    const [movedRequest] = pendingRequests.splice(currentIndex, 1);
    pendingRequests.splice(targetIndex, 0, movedRequest);

    // Replace pending queue slots without moving paused or running entries.
    let pendingIndex = 0;

    state.queue = state.queue.map((request) =>
      request.status === "pending" ? pendingRequests[pendingIndex++] : request,
    );

    // Persist and refresh the widget.
    notify();

    // Respect the existing queue processor and hour-batching safeguards.
    scheduleProcessQueue(0);

    return true;
  }

  function getProjectedHours() {
    const byClient = {};
    let total = 0;

    state.queue.forEach((request) => {
      if (
        request.type !== "record-hours" ||
        !["pending", "paused", "running"].includes(request.status)
      ) {
        return;
      }

      let records;

      try {
        records = normalizeHoursPayload(request.payload).records;
      } catch {
        return;
      }

      const client = String(request.payload?.client || "").trim();

      if (!client) {
        return;
      }

      records.forEach((record) => {
        byClient[client] = (byClient[client] || 0) + record.hour;
        total += record.hour;
      });
    });

    return { total, byClient };
  }

  function getRequestClientName(request) {
    if (
      !["create-client-sheet", "create-external-sheet"].includes(request?.type)
    ) {
      return "";
    }

    return String(
      request.payload?.clientName || request.payload?.name || "",
    ).trim();
  }

  function getActiveTodayHoursChanges(clientName) {
    const normalizedClient = normalizeText(clientName);

    if (!normalizedClient) {
      return [];
    }

    const activeStatuses = ["pending", "paused", "running", "interrupted"];

    return state.queue
      .filter(
        (request) =>
          request.type === "edit-today-hours" &&
          activeStatuses.includes(request.status) &&
          normalizeText(request.payload?.client) === normalizedClient,
      )
      .flatMap((request) =>
        (request.payload?.records || []).map((record) => ({
          ...record,
          requestId: request.id,
          requestStatus: request.status,
        })),
      );
  }

  return {
    initializeForAccount,
    registerHandler,
    subscribe,
    enqueue,
    getState,
    getProjectedHours,
    getRequestClientName,
    getActiveTodayHoursChanges,
    retryRequest,
    getRetryableRequests,
    retryRequests,
    dismissRequest,
    cancelRequest,
    pauseRequest,
    resumeRequest,
    pauseRequests,
    resumeRequests,
    archiveHistory,
    archiveHistoryByIds,
    dismissHistoryItem,
    movePendingRequest,
  };
})();

export { RequestManager };
