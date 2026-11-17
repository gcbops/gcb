import { AppUtils } from "./utils";

const PagedDataLoader = (() => {
  const instances = {};

  function create({
    cacheKey,
    gFuncName,
    args = [],
    batchSize = 500,
    expiry = AppUtils.CACHE_EXPIRY.DAY,
    log = false,
  } = {}) {
    if (!cacheKey || !gFuncName) {
      throw new Error("cacheKey and gFuncName are required.");
    }

    // Reuse an existing loader for this dataset.
    if (instances[cacheKey]) {
      return instances[cacheKey];
    }

    const META_KEY = `${cacheKey}_meta`;

    let state = {
      initialized: false,
      totalRecords: null,
      loadedCount: 0,
      nextOffset: 0,
      hasMore: true,
      isLoading: false,
      batchSize,
    };

    let inFlight = null;

    const debug = (...values) => {
      if (log) {console.log(`[PagedDataLoader:${cacheKey}]`, ...values);}
    };

    function getBatchKey(offset) {
      return `${cacheKey}_batch_${offset}`;
    }

    function getState() {
      return { ...state };
    }

    function getBatch(offset) {
      return AppUtils.cacheGet(getBatchKey(offset), expiry);
    }

    function clearCache() {
      const prefix = `${AppUtils.getStorageKey(cacheKey)}_batch_`;
      const keys = [];

      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);

        if (key && key.startsWith(prefix)) {
          keys.push(key);
        }
      }

      keys.forEach((key) => {
        localStorage.removeItem(key);
      });

      AppUtils.cacheClear(META_KEY);
    }

    function resetState() {
      state = {
        initialized: false,
        totalRecords: null,
        loadedCount: 0,
        nextOffset: 0,
        hasMore: true,
        isLoading: false,
        batchSize,
      };

      inFlight = null;
    }

    function reset() {
      debug("Resetting dataset");

      clearCache();
      resetState();

      return getState();
    }

    function getData() {
      if (!state.initialized) {return [];}

      const result = [];

      let offset = 0;

      while (offset < state.nextOffset) {
        const batch = getBatch(offset);

        if (!Array.isArray(batch) || !batch.length) {
          break;
        }

        result.push(...batch);
        offset += batch.length;
      }

      return result;
    }

    function saveMetadata() {
      AppUtils.cacheSet(
        META_KEY,
        {
          totalRecords: state.totalRecords,
          loadedCount: state.loadedCount,
          nextOffset: state.nextOffset,
          hasMore: state.hasMore,
          batchSize,
        },
        expiry,
      );
    }

    function restoreCache() {
      const meta = AppUtils.cacheGet(META_KEY, expiry);

      if (
        !meta ||
        meta.batchSize !== batchSize ||
        !Number.isFinite(meta.nextOffset) ||
        meta.nextOffset < 0
      ) {
        return false;
      }

      let offset = 0;
      let loadedCount = 0;

      while (offset < meta.nextOffset) {
        const batch = getBatch(offset);

        if (!Array.isArray(batch) || !batch.length) {
          return false;
        }

        loadedCount += batch.length;
        offset += batch.length;
      }

      if (offset !== meta.nextOffset || loadedCount !== meta.loadedCount) {
        return false;
      }

      state = {
        initialized: true,
        totalRecords: meta.totalRecords,
        loadedCount,
        nextOffset: offset,
        hasMore: Boolean(meta.hasMore),
        isLoading: false,
        batchSize,
      };

      debug("Restored cached dataset", getState());

      return true;
    }

    function requestBatch(offset) {
      if (inFlight) {
        return inFlight;
      }

      state.isLoading = true;

      debug("Fetching batch", {
        offset,
        limit: batchSize,
      });

      inFlight = new Promise((resolve, reject) => {
        AppUtils.gScriptRun({
          gscriptFunc: gFuncName,

          // Existing function arguments followed by offset and limit.
          args: [...args, offset, batchSize],

          // Allow a completed request to populate cache even
          // if the user navigates away from the current page.
          staleCheck: false,

          onSuccess: (response) => {
            try {
              if (
                !response ||
                !Array.isArray(response.data) ||
                !Number.isFinite(Number(response.totalRecords))
              ) {
                throw new Error("Invalid paginated response from Apps Script.");
              }

              const data = response.data;
              const totalRecords = Number(response.totalRecords);

              AppUtils.cacheSet(getBatchKey(offset), data, expiry);

              state.totalRecords = totalRecords;
              state.loadedCount = offset + data.length;
              state.nextOffset = state.loadedCount;

              state.hasMore =
                data.length > 0 &&
                (typeof response.hasMore === "boolean"
                  ? response.hasMore
                  : state.nextOffset < totalRecords);

              state.initialized = true;
              state.isLoading = false;

              saveMetadata();

              debug("Batch loaded", getState());

              resolve({
                batch: data,
                data: getData(),
                ...getState(),
              });
            } catch (error) {
              state.isLoading = false;
              reject(error);
            } finally {
              inFlight = null;
            }
          },

          onError: (error) => {
            state.isLoading = false;
            inFlight = null;

            debug("Batch request failed", error);

            reject(error);
          },
        });
      });

      return inFlight;
    }

    async function loadInitial({ forceReset = false } = {}) {
      if (inFlight) {
        return inFlight;
      }

      if (forceReset) {
        reset();
      }

      if (!forceReset && restoreCache()) {
        return {
          batch: [],
          data: getData(),
          ...getState(),
        };
      }

      // Remove incomplete or expired batches.
      clearCache();
      resetState();

      return requestBatch(0);
    }

    async function loadNext() {
      if (inFlight) {
        return inFlight;
      }

      if (!state.initialized) {
        await loadInitial();
      }

      if (!state.hasMore) {
        return {
          batch: [],
          data: getData(),
          ...getState(),
        };
      }

      return requestBatch(state.nextOffset);
    }

    async function ensureRange(start, end) {
      start = Math.max(0, Number(start) || 0);
      end = Math.max(start, Number(end) || 0);

      if (!state.initialized) {
        await loadInitial();
      }

      while (state.loadedCount < end && state.hasMore) {
        await loadNext();
      }

      return getData().slice(start, end);
    }

    const loader = {
      loadInitial,
      loadNext,
      ensureRange,
      getData,
      getState,
      hasMore: () => state.hasMore,
      reset,
    };

    instances[cacheKey] = loader;

    return loader;
  }

  return {
    create,
  };
})();


export { PagedDataLoader };