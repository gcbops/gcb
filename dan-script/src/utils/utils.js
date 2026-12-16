import {
  getAuthArgs as getGcbAuthArgs,
  handleInvalidSessionError,
} from "../auth/auth-error-handler.js";
import { AuthorizationUIModule } from "../auth/authorization-ui.js";
import { Select2Module } from "../components/select2.js";
import { RouterModule } from "../routers.js";

const AppUtils = (() => {
  // ---- CACHE ----

  const APP_CACHE_PREFIX = "gcb_";
  const ACCOUNT_SUB_KEY = "gcb_account_sub";
  const CACHE_EXPIRY = {
    MINUTE: 60 * 1000,
    FIVE_MINUTES: 5 * 60 * 1000,
    THIRTY_MINUTES: 30 * 60 * 1000,
    HOUR: 60 * 60 * 1000,
    DAY: 24 * 60 * 60 * 1000,
    WEEK: 7 * 24 * 60 * 60 * 1000,
  };

  const SOUND_BASE_URL = "https://raw.githubusercontent.com/gcbops/gcb/main/";

  const SOUND_FILES = {
    activityNotif: "slick-notification.ogg",
    error: "freesound_community-warning-sound.mp3",
    errorRequest: "universfield-warning-notification.mp3",
    successRequest: "freesound_community-success_bell.mp3",
  };

  const soundCache = {};

  let keyPressIndicatorTimer = null;
  const modalClosePromises = new WeakMap();

  const APP_CONFIG = {
    HTML_VERSIONING: true,
  };

  let htmlVersion = null;

  function getHtmlVersion() {
    if (!APP_CONFIG.HTML_VERSIONING) {
      return "";
    }

    if (!htmlVersion) {
      const randomPart = Math.random().toString(36).substring(2, 8);

      htmlVersion = `${Date.now()}_${randomPart}`;
    }

    return htmlVersion;
  }

  function getHtmlCacheKey(cacheKey) {
    const version = getHtmlVersion();

    return version ? `${cacheKey}_${version}` : cacheKey;
  }

  function getStorageKey(key) {
    const googleSub = localStorage.getItem(ACCOUNT_SUB_KEY);

    if (!googleSub || !key) {
      return null;
    }

    return `${APP_CACHE_PREFIX}${encodeURIComponent(googleSub)}_cache_${key}`;
  }

  function getCacheTimeKey(key) {
    const storageKey = getStorageKey(key);

    return storageKey ? `${storageKey}_time` : null;
  }

  /**
   * Save data to app cache.
   */
  function cacheSet(key, data, expiry = CACHE_EXPIRY.DAY) {
    if (!key) {
      return;
    }

    const storageKey = getStorageKey(key);
    const timeKey = getCacheTimeKey(key);

    if (!storageKey || !timeKey) {
      return;
    }

    try {
      localStorage.setItem(storageKey, JSON.stringify(data));

      localStorage.setItem(timeKey, String(Date.now()));
    } catch (e) {
      console.error("Cache set failed:", key, e);
    }
  }

  /**
   * Get data from app cache.
   *
   * Returns:
   *   data -> valid cached data
   *   null -> missing, expired, or invalid cache
   */
  function cacheGet(key, expiry = CACHE_EXPIRY.DAY) {
    if (!key) {
      return null;
    }

    const storageKey = getStorageKey(key);
    const timeKey = getCacheTimeKey(key);

    if (!storageKey || !timeKey) {
      return null;
    }

    const cached = localStorage.getItem(storageKey);
    const time = Number(localStorage.getItem(timeKey) || 0);

    if (!cached || !time) {
      return null;
    }

    if (Date.now() - time > expiry) {
      return null;
    }

    try {
      return JSON.parse(cached);
    } catch (e) {
      console.warn(`Invalid cache data for "${key}"`, e);

      return null;
    }
  }

  /**
   * Check whether a cache item is expired.
   */
  function cacheExpired(key, expiry = CACHE_EXPIRY.DAY) {
    if (!key) {
      return true;
    }

    const timeKey = getCacheTimeKey(key);

    if (!timeKey) {
      return true;
    }

    const time = Number(localStorage.getItem(timeKey) || 0);

    if (!time) {
      return true;
    }

    return Date.now() - time > expiry;
  }

  /**
   * Remove one cache item.
   */
  function cacheClear(key) {
    if (!key) {
      return;
    }

    const storageKey = getStorageKey(key);
    const timeKey = getCacheTimeKey(key);

    if (!storageKey || !timeKey) {
      return;
    }

    try {
      localStorage.removeItem(storageKey);
      localStorage.removeItem(timeKey);
    } catch (e) {
      console.error("Cache clear failed:", key, e);
    }
  }

  /**
   * Clear all cache entries matching a cache-key prefix.
   *
   * Removes both the data key and its timestamp key.
   *
   * Example:
   *   cacheClearByPrefix("clientDirectoryPage")
   *
   * Removes:
   *   gcb_clientDirectoryPage_...
   *   gcb_clientDirectoryPage_..._time
   */
  function cacheClearByPrefix(prefix) {
    if (!prefix) {
      return;
    }

    const storagePrefix = getStorageKey(prefix);

    if (!storagePrefix) {
      return;
    }

    const keysToRemove = [];

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);

      if (key && key.startsWith(storagePrefix)) {
        keysToRemove.push(key);
      }
    }

    keysToRemove.forEach((key) => {
      localStorage.removeItem(key);
    });
  }

  /**
   * Refresh the timestamp of selected cache keys.
   *
   * This forces the cache to be treated as fresh without
   * changing the cached data.
   */
  function resetCacheKeys(keys = []) {
    if (!Array.isArray(keys)) {
      return;
    }

    keys.forEach((key) => {
      if (!key) {
        return;
      }

      const storageKey = getStorageKey(key);
      const timeKey = getCacheTimeKey(key);

      if (!storageKey || !timeKey) {
        return;
      }

      if (localStorage.getItem(storageKey)) {
        localStorage.setItem(timeKey, String(Date.now()));
      }
    });
  }

  /**
   * Clear all cache belonging to this app.
   *
   * Only keys beginning with "gcb_" are removed.
   */
  function clearAppCache() {
    const googleSub = localStorage.getItem(ACCOUNT_SUB_KEY);

    if (!googleSub) {
      return;
    }

    const accountCachePrefix = `${APP_CACHE_PREFIX}${encodeURIComponent(googleSub)}_cache_`;

    const keysToRemove = [];

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);

      if (key && key.startsWith(accountCachePrefix)) {
        keysToRemove.push(key);
      }
    }

    keysToRemove.forEach((key) => {
      localStorage.removeItem(key);
    });
  }

  // ---- SAFERUN ----
  function safeRun(fn, delay = 0) {
    return new Promise((resolve) => {
      setTimeout(() => {
        try {
          fn();
        } catch (err) {
          showError(err);
        }

        resolve();
      }, delay);
    });
  }

  // ---- GOOGLE SCRIPT CALL ----
  function gScriptRun({
    gscriptFunc,
    args = [],
    onSuccess = null,
    onError = null,
    onFinally = null,
    staleCheck = true,
    log = false,
  } = {}) {
    if (!gscriptFunc) {
      showError("No Google Apps Script function provided.");
      onFinally?.();
      return;
    }

    const requestToken =
      staleCheck && typeof RouterModule?.getPageToken === "function"
        ? RouterModule.getPageToken()
        : null;

    const isStale = () => {
      if (!staleCheck || requestToken === null) {
        return false;
      }

      return requestToken !== RouterModule.getPageToken();
    };

    let finalized = false;

    const finalize = () => {
      if (finalized) {
        return;
      }

      finalized = true;

      if (typeof onFinally === "function") {
        try {
          onFinally();
        } catch (error) {
          console.error("[GScript] onFinally callback failed:", error);
        }
      }
    };

    if (log) {
      console.log(`[GScript] Calling "${gscriptFunc}" with args:`, args);
    }

    try {
      safeRun(() => {
        const runner = google.script.run
          .withSuccessHandler((response) => {
            try {
              if (isStale()) {
                if (log) {
                  console.log(
                    `[GScript] Ignored stale response: ${gscriptFunc}`,
                  );
                }

                return;
              }

              if (typeof onSuccess === "function") {
                onSuccess(response);
              }
            } finally {
              finalize();
            }
          })
          .withFailureHandler((error) => {
            try {
              if (isStale()) {
                if (log) {
                  console.log(`[GScript] Ignored stale error: ${gscriptFunc}`);
                }

                return;
              }

              if (handleInvalidSessionError(error)) {
                if (typeof onError === "function") {
                  onError(error);
                }

                return;
              }

              if (log) {
                console.error(`[GScript] "${gscriptFunc}" failed:`, error);
              }

              if (typeof onError === "function") {
                onError(error);
              } else {
                showError(error);
              }
            } finally {
              finalize();
            }
          });

        if (typeof runner[gscriptFunc] !== "function") {
          throw new Error(
            `Google Apps Script function "${gscriptFunc}" is unavailable. ` +
              `Check its server-side declaration and deployed version.`,
          );
        }

        runner[gscriptFunc](...args);
      }, 0);
    } catch (error) {
      try {
        if (log) {
          console.error(`[GScript] "${gscriptFunc}" threw an error:`, error);
        }

        if (typeof onError === "function") {
          onError(error);
        } else {
          showError(error);
        }
      } finally {
        finalize();
      }
    }
  }

  // ---- GOOGLE SCRIPT CALL W/ CACHE ----
  function cachedGScriptCall(
    cacheKey,
    gFuncName,
    args = [],
    callback,
    log = false,
    reset = false,
    expiry = CACHE_EXPIRY.DAY,
    onFreshData = null,
    onError = null,
  ) {
    const cached = cacheGet(cacheKey, expiry);

    if (cached !== null) {
      if (log) {
        console.log(`[Cache] Found data for key "${cacheKey}":`, cached);
      }

      if (typeof callback === "function") {
        callback(cached);
      }
    }

    /*
     * Only call Apps Script when:
     * - there is no cache
     * - cache has expired
     * - reset was requested
     */
    let shouldFetch = cached === null || cacheExpired(cacheKey, expiry);

    if (reset) {
      shouldFetch = true;
    }

    if (log) {
      console.log(`[Cache] Should fetch "${cacheKey}"?`, shouldFetch);
    }

    if (!shouldFetch) {
      return;
    }

    if (log) {
      console.log(
        `[Cache] Calling Google Script function "${gFuncName}" with args:`,
        args,
      );
    }

    gScriptRun({
      gscriptFunc: gFuncName,
      args,

      staleCheck: true,
      log: false,

      onSuccess: (data) => {
        cacheSet(cacheKey, data, expiry);

        if (typeof callback === "function") {
          callback(data);
        }

        if (typeof onFreshData === "function") {
          onFreshData(data);
        }
      },

      onError: (err) => {
        if (log) {
          console.log(
            `[Cache] Google Script call failed for "${gFuncName}":`,
            err,
          );
        }

        if (typeof onError === "function") {
          onError(err);
          return;
        }

        showError(err);
      },
    });
  }

  // ---- EXTRA UTILS ----

  function escapeHtml(value) {
    if (value === null || value === undefined) {
      return "";
    }

    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function showError(err) {
    const fields = ["message", "error", "details"];
    let msg = "";

    if (typeof err === "string") {
      msg = err.trim();
    } else if (err) {
      for (const field of fields) {
        let value = err[field];

        if (field === "message" && value && typeof value.message === "string") {
          value = value.message;
        }

        if (typeof value === "string" && value.trim()) {
          msg = value.trim();
          break;
        }
      }

      if (!msg && typeof err.toString === "function") {
        const stringValue = err.toString().trim();

        if (stringValue && stringValue !== "[object Object]") {
          msg = stringValue;
        }
      }
    }

    if (!msg) {
      msg = "Something went wrong!";
    }

    console.error("Error:", msg, err);

    /*
     * Don't call showDashboardToast() here if Toastr itself
     * is unavailable, otherwise we can create a recursive
     * showError() -> showDashboardToast() -> showError() loop.
     */
    if (typeof toastr !== "undefined") {
      showDashboardToast(msg, "error");
    }
  }

  function playSound(key, { volume = 1 } = {}) {
    try {
      const file = SOUND_FILES[key];

      if (!file) {
        console.warn(`Unknown sound key: "${key}"`);
        return;
      }

      if (!soundCache[key]) {
        soundCache[key] = new Audio(SOUND_BASE_URL + file);
        soundCache[key].preload = "auto";
      }

      const audio = soundCache[key];

      audio.volume = Math.min(Math.max(volume, 0), 1);
      audio.currentTime = 0;

      const playPromise = audio.play();

      if (playPromise?.catch) {
        playPromise.catch(() => {
          // Browser may block audio until user interaction.
        });
      }
    } catch (err) {
      console.warn(`Sound "${key}" could not be played:`, err);
    }
  }

  function playActivityNotif() {
    playSound("activityNotif");
  }

  function playError() {
    playSound("error", { volume: 0.8 });
  }

  function playErrorRequest() {
    playSound("errorRequest");
  }

  function playSuccessRequest() {
    playSound("successRequest");
  }

  function getInitials(name) {
    if (typeof name !== "string") {
      return "";
    }

    return name
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase())
      .join("")
      .slice(0, 3);
  }

  function formatHours(value) {
    const number = Number(value);

    if (!Number.isFinite(number)) {
      return "0.0";
    }

    return number.toLocaleString(undefined, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  }

  function formatPercent(value) {
    if (value === null || value === undefined || value === "") {
      return "0%";
    }

    if (typeof value === "string" && value.includes("%")) {
      return value;
    }

    const number = Number(value);

    if (!Number.isFinite(number)) {
      return "0%";
    }

    const percent = Math.abs(number) <= 1 ? number * 100 : number;

    return `${percent.toFixed(2)}%`;
  }

  function parsePercent(value) {
    if (typeof value === "string") {
      value = value.replace("%", "").trim();
    }

    const number = Number(value);

    if (!Number.isFinite(number)) {
      return 0;
    }

    return Math.abs(number) <= 1 ? number * 100 : number;
  }

  function checkScreen() {
    const width = window.innerWidth;

    const isMobile = width < 768;
    const isTablet = width >= 768 && width < 992;
    const isDesktop = width >= 992;

    const isTouch = window.matchMedia("(pointer: coarse)").matches;

    const hasHover = window.matchMedia("(hover: hover)").matches;

    return {
      width,

      isMobile,
      isTablet,
      isDesktop,

      isTouch,
      hasHover,
    };
  }

  // ---- OTHER UTILS ----

  // function showDashboardToast(msg, type = "success") {
  //   if (typeof toastr === "undefined") {
  //     console.warn("Toastr not found:", msg);
  //     return;
  //   }

  //   const toastType = typeof toastr[type] === "function" ? type : "info";

  //   toastr.options = {
  //     closeButton: true,
  //     progressBar: true,
  //     positionClass: "toast-bottom-right",
  //     timeOut: 4000,
  //   };

  //   toastr[toastType](msg);
  // }

  function showDashboardToast(
    msg,
    type = "success",
    duration = 4000,
    position = "bottom-center",
    debug = false,
  ) {
    const log = (...args) => debug && console.log("[DashboardToast]", ...args);
    const warn = (...args) =>
      debug && console.warn("[DashboardToast]", ...args);

    const message = String(msg || "").trim();

    log("showDashboardToast() called", {
      message,
      type,
      duration,
      position,
      debug,
    });

    if (debug) {
      console.trace("[DashboardToast] Call stack");
    }

    if (!message) {
      warn("Empty or invalid message. Toast was not created.", {
        originalMessage: msg,
        type,
        duration,
        position,
      });

      return null;
    }

    const toastId = `dashboard-toast-${Date.now()}`;

    const typeConfig = {
      success: {
        title: "Success",
        icon: "fa-check-circle",
        backgroundColor: "bg-gc",
        textColor: "text-gc",
      },
      error: {
        title: "Error",
        icon: "fa-times-circle",
        backgroundColor: "bg-danger",
        textColor: "text-danger",
      },
      warning: {
        title: "Warning",
        icon: "fa-exclamation-triangle",
        backgroundColor: "bg-warning",
        textColor: "text-warning",
      },
      info: {
        title: "Info",
        icon: "fa-info-circle",
        backgroundColor: "bg-info",
        textColor: "text-info",
      },
    };

    const config = typeConfig[type] || typeConfig.info;

    if (!typeConfig[type]) {
      warn("Unknown toast type. Falling back to info.", {
        requestedType: type,
        fallbackType: "info",
      });
    }

    const positionMap = {
      "top-left": "top-0 start-0",
      "top-center": "top-0 start-50 translate-middle-x",
      "top-right": "top-0 end-0",
      "bottom-left": "bottom-0 start-0",
      "bottom-center": "bottom-0 start-50 translate-middle-x",
      "bottom-right": "bottom-0 end-0",
    };

    const positionClass = positionMap[position] || positionMap["bottom-center"];

    if (!positionMap[position]) {
      warn("Unknown toast position. Falling back to bottom-center.", {
        requestedPosition: position,
        fallbackPosition: "bottom-center",
      });
    }

    let container = document.getElementById("dashboard-toast-container");

    if (!container) {
      container = document.createElement("div");

      container.id = "dashboard-toast-container";

      container.setAttribute("aria-live", "polite");
      container.setAttribute("aria-atomic", "true");

      document.body.appendChild(container);

      log("Created toast container.");
    }

    container.className = `position-fixed ${positionClass} p-3`;
    container.style.zIndex = "1090";

    const toast = document.createElement("div");

    toast.id = toastId;
    toast.className = "toast";

    toast.setAttribute("role", "alert");
    toast.setAttribute("aria-live", "assertive");
    toast.setAttribute("aria-atomic", "true");

    toast.innerHTML = `
    <div class="toast-header">
      <i class="fa ${config.icon} me-2 ${config.textColor}"></i>

      <strong class="me-auto ${config.textColor}">
        ${AppUtils.escapeHtml(config.title)}
      </strong>

      <button
        type="button"
        class="btn-close"
        aria-label="Close"
      ></button>
    </div>

    <div class="toast-body ${config.backgroundColor}">
      ${AppUtils.escapeHtml(message)}
    </div>
  `;

    container.appendChild(toast);

    log("Toast created", {
      toastId,
      type,
      position,
      duration,
      activeToastCount: container.children.length,
    });

    const removeToast = (reason = "auto") => {
      log("Removing toast", {
        toastId,
        reason,
      });

      toast.classList.remove("show");

      window.setTimeout(() => {
        toast.remove();

        log("Toast removed from DOM", {
          toastId,
          reason,
          remainingToastCount: container.children.length,
        });

        if (!container.children.length) {
          container.remove();

          log("Removed empty toast container.");
        }
      }, 150);
    };

    const closeButton = toast.querySelector(".btn-close");

    if (closeButton) {
      closeButton.addEventListener("click", () => removeToast("manual"));
    }

    toast.classList.add("show");

    log("Toast shown", {
      toastId,
      type,
      position,
      duration,
    });

    if (duration > 0) {
      window.setTimeout(() => removeToast("auto"), duration);
    } else {
      log("Toast will remain open until manually closed.", {
        toastId,
        duration,
      });
    }

    if (type === "error") {
      console.error("Error:", msg);
      playError();
    }

    return toastId;
  }

  function clearDashboardToasts() {
    const container = document.getElementById("dashboard-toast-container");

    if (container) {
      container.remove();
    }
  }

  function showFeedback(message, options = {}) {
    const {
      target,
      type = "info",
      baseClass = "app-feedback",
      typeClassPrefix = "is-",
      className = "",
      duration = 0,
      role = "status",
      ariaLive = "polite",
      preserveClasses = false,
    } = options;

    // Resolve target element.
    const element =
      typeof target === "string"
        ? document.querySelector(target)
        : target instanceof HTMLElement
          ? target
          : null;

    if (!element) {
      return null;
    }

    // Clear previous auto-hide timer.
    if (element._feedbackTimer) {
      clearTimeout(element._feedbackTimer);
      element._feedbackTimer = null;
    }

    // Clear previous type classes when using the same prefix.
    if (!preserveClasses) {
      Array.from(element.classList).forEach((classItem) => {
        if (classItem.startsWith(typeClassPrefix) || classItem === baseClass) {
          element.classList.remove(classItem);
        }
      });
    }

    // Empty message hides the feedback.
    const text = String(message ?? "").trim();

    if (!text) {
      element.hidden = true;
      element.textContent = "";
      return element;
    }

    // Apply classes.
    element.classList.add(baseClass);

    if (type) {
      element.classList.add(`${typeClassPrefix}${type}`);
    }

    if (className) {
      className
        .split(/\s+/)
        .filter(Boolean)
        .forEach((classItem) => element.classList.add(classItem));
    }

    // Update content and accessibility.
    element.textContent = text;
    element.hidden = false;
    element.setAttribute("role", role);
    element.setAttribute("aria-live", ariaLive);

    // Optional auto-hide.
    if (Number(duration) > 0) {
      element._feedbackTimer = setTimeout(() => {
        element.hidden = true;
        element.textContent = "";
        element._feedbackTimer = null;
      }, Number(duration));
    }

    return element;
  }

  function openDrawer(drawerSelector, options = {}) {
    const { contentClass = "", onOpen = null, onClose = null } = options;
    const $drawer = $(drawerSelector);
    if (!$drawer.length) {
      return;
    }
    const $content = $drawer.find(".drawer-content");

    if ($content.find("select.js-select2, select.js-select2-dynamic").length) {
      Select2Module.init($content);
    }

    $drawer
      .off("click.AppUtilsDrawerClose")
      .off("click.AppUtilsDrawerMinimize");
    $drawer.removeClass("drawer-minimized").addClass("drawer-open");

    // Set initial minimize icon to angle-down
    $drawer
      .find(".drawer-minimize i")
      .removeClass("pe-7s-angle-up")
      .addClass("pe-7s-angle-down");

    if (contentClass) {
      $content.addClass(contentClass);
    }
    if (typeof onOpen === "function") {
      onOpen($drawer, $content);
    }

    $drawer.on("click.AppUtilsDrawerClose", ".drawer-close", function (e) {
      e.preventDefault();
      closeDrawer($drawer, $content, onClose);
    });

    $drawer.on(
      "click.AppUtilsDrawerMinimize",
      ".drawer-minimize",
      function (e) {
        e.preventDefault();
        const $btn = $(this);
        const isMinimized = $drawer
          .toggleClass("drawer-minimized")
          .hasClass("drawer-minimized");
        const $icon = $btn.find("i");

        if (isMinimized) {
          $icon.removeClass("pe-7s-angle-down").addClass("pe-7s-angle-up");
        } else {
          $icon.removeClass("pe-7s-angle-up").addClass("pe-7s-angle-down");
        }
      },
    );
  }

  function closeDrawer($drawer, $content = null, onClose = null) {
    const $drawerElement = $drawer instanceof jQuery ? $drawer : $($drawer);
    if (!$drawerElement.length) {
      return;
    }
    const $contentElement = $content
      ? $content instanceof jQuery
        ? $content
        : $($content)
      : $drawerElement.find(".drawer-content");

    $drawerElement
      .off("click.AppUtilsDrawerClose")
      .off("click.AppUtilsDrawerMinimize");
    if (!$drawerElement.hasClass("drawer-open")) {
      return;
    }

    $drawerElement.removeClass("drawer-open drawer-minimized");

    // Reset icon to angle-down when closing
    $drawerElement
      .find(".drawer-minimize i")
      .removeClass("pe-7s-angle-up")
      .addClass("pe-7s-angle-down");

    /*
     * Destroy Select2 instances before Bootstrap
     * hides and clears the modal content.
     */
    Select2Module.destroy($drawerElement);

    /*
     * Reset / empty all form elements inside the drawer.
     */
    resetDrawerForms($drawerElement);

    if (typeof onClose === "function") {
      onClose($drawerElement, $contentElement);
    }
  }

  /*
   * Helper: reset all form controls inside a drawer.
   */
  function resetDrawerForms($drawerElement) {
    if (!$drawerElement || !$drawerElement.length) {
      return;
    }

    const $forms = $drawerElement.find("form");

    if ($forms.length) {
      // Native reset for standard forms
      $forms.each(function () {
        if (typeof this.reset === "function") {
          this.reset();
        }
      });
    }

    // Explicitly clear values (covers cases where reset() is not enough)
    $drawerElement
      .find(
        "input[type='text'], input[type='email'], input[type='number'], input[type='search'], input[type='url'], input[type='tel'], input[type='password'], input[type='date'], input[type='time'], input[type='datetime-local']",
      )
      .val("")
      .trigger("change");

    $drawerElement.find("textarea").val("").trigger("change");

    // Single selects: reset to first option
    $drawerElement.find("select:not([multiple])").each(function () {
      const $select = $(this);
      if ($select.find("option").length) {
        $select.prop("selectedIndex", 0);
      } else {
        $select.val("");
      }
      $select.trigger("change");
    });

    // Multiple selects: clear all
    $drawerElement.find("select[multiple]").val([]).trigger("change");

    // Checkboxes and radios
    $drawerElement
      .find("input[type='checkbox'], input[type='radio']")
      .prop("checked", false)
      .trigger("change");

    // Select2: clear and refresh
    $drawerElement.find("select.select2-hidden-accessible").each(function () {
      const $select = $(this);
      if ($select.hasClass("select2-hidden-accessible")) {
        $select.val(null).trigger("change");
      }
    });

    // If you use a custom Select2 init, you may also want:
    // $drawerElement.find(".select2").select2("val", "");
  }

  function toggleDrawer(drawerSelector, options = {}) {
    const $drawer =
      drawerSelector instanceof jQuery ? drawerSelector : $(drawerSelector);

    if (!$drawer.length) {
      return;
    }

    if ($drawer.hasClass("drawer-open")) {
      closeDrawer($drawer, null, options.onClose);
    } else {
      openDrawer($drawer, options);
    }
  }

  function closeAllDrawers() {
    $(".drawer-open").each(function () {
      closeDrawer($(this));
    });
  }

  async function submitForm({
    gscriptFunc,
    data = {},
    onSuccess,
    onError,
    $btn,
    loadingText = "Saving",
  }) {
    if (!gscriptFunc) {
      showError("No Google Apps Script function provided");
      return;
    }

    let authArgs;

    try {
      authArgs = await getGcbAuthArgs();
    } catch (error) {
      if (handleInvalidSessionError(error)) {
        return;
      }

      showError(error?.message || "Authentication required.");
      return;
    }

    const $button = $btn?.length ? $btn : null;

    let loading = null;

    if ($button) {
      loading = setButtonLoading($button[0], loadingText);
    }

    const restoreButton = () => {
      if (loading) {
        loading.restore();
      }
    };

    gScriptRun({
      gscriptFunc,
      args: [...authArgs, data],

      onSuccess: (result) => {
        if (loading) {
          loading.setSuccess("Saved");
        }

        if (typeof onSuccess === "function") {
          onSuccess(result);
        }
      },

      onError: (err) => {
        restoreButton();

        if (typeof onError === "function") {
          onError(err);
        } else {
          showError(err);
        }
      },
    });
  }

  function setButtonLoading(btn, loadingText = "Loading", isSync = false) {
    const $button = $(btn);

    if (!$button) {
      return false;
    }

    if (!$button.data("original-text")) {
      $button.data("original-text", $button.html());
    }

    // Detect and swap outline -> solid variant
    const outlineMatch = $button[0].className.match(/\bbtn-outline-(\w+)\b/);
    if (outlineMatch) {
      const originalOutlineClass = outlineMatch[0]; // e.g. "btn-outline-primary"
      const solidClass = "btn-" + outlineMatch[1]; // e.g. "btn-primary"

      $button.data("original-outline-class", originalOutlineClass);
      $button.removeClass(originalOutlineClass).addClass(solidClass);
    }

    const getLoadingHtml = (text) => `
    ${text}
      <svg class="cog-icon ms-2" viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
        <path d="M19.14 12.94c.04-.31.06-.63.06-.94 0-.31-.02-.63-.06-.94l2.03-1.58a.49.49 0 00.12-.61l-1.92-3.32a.488.488 0 00-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 00-.48-.41h-3.84a.484.484 0 00-.48.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.488.488 0 00-.59.22L2.09 8.83a.488.488 0 00.12.61l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.488.488 0 00-.12.61l1.92 3.32c.12.21.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.27.41.48.41h3.84c.24 0 .44-.17.48-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.488.488 0 00-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/>
      </svg>
    `;

    const getSuccessHtml = (text) => `
      ${text}
      <svg class="check-icon ms-2" viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
        <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/>
      </svg>
    `;

    const setText = (text) => {
      $button.prop("disabled", true).html(getLoadingHtml(text));
    };

    const setSuccess = (text = "Done", delayMs = 2000) => {
      $button.prop("disabled", false).html(getSuccessHtml(text));

      setTimeout(() => {
        restore();
      }, delayMs);
    };

    const restore = () => {
      $button.find("i").removeClass("fa-spin");
      $button.prop("disabled", false).html($button.data("original-text"));
      $button.removeData("original-text");

      // Restore outline class if it was swapped
      const originalOutlineClass = $button.data("original-outline-class");

      if (originalOutlineClass) {
        const solidClass = originalOutlineClass.replace("btn-outline-", "btn-");

        $button.removeClass(solidClass).addClass(originalOutlineClass);

        $button.removeData("original-outline-class");
      }

      /*
       * Unlock the modal if this operation locked it.
       */
      const $modal = $(".modal");

      if ($modal.length && $modal.attr("data-modal-locked") === "true") {
        AppUtils.unlockModal(`#${$modal.attr("id")}`);
      }
    };

    if (isSync) {
      $button.prop("disabled", true);
      $button.find("i").addClass("fa-spin");
    } else {
      setText(loadingText);
    }

    return {
      setText,
      setSuccess,
      restore,
    };
  }

  /*
   * ----------------------------------------------------------
   * OPTIONAL CUSTOM ACTIONS
   * ----------------------------------------------------------
   */
  // footerActions: {
  //   main: [
  //     {
  //       label: "Clone",
  //       icon: "pe-7s-copy",
  //       className: "btn-info",

  //       onClick: ($modal, $btn) => {
  //         cloneProjects($btn);
  //       },
  //     },
  //   ],

  //   review: [
  //     {
  //       label: "Save Draft",
  //       icon: "pe-7s-diskette",
  //       onClick: ($modal, $btn) => {
  //         saveFormulaDraft($modal, $btn);
  //       },
  //     },

  //     {
  //       label: "Clone",
  //       icon: "pe-7s-copy",
  //       onClick: ($modal, $btn) => {
  //         cloneProjects($btn);
  //       },
  //     },
  //   ],
  // },

  function openModal(modalSelector, options = {}) {
    const {
      size = "",
      placement = "center",
      dialogClass = "",
      contentClass = "",
      header = "",
      body = "",
      footer = "",
      footerActions = {},
      closable = true,
      scrollable = false,
      centered = false,
      review = null,
      onOpen = null,
      onClose = null,
    } = options;

    const $modal = $(modalSelector);
    const $opener = $(document.activeElement);

    if (!$modal.length) {
      return;
    }

    const modalEl = $modal[0];

    $modal.removeAttr("data-modal-locked").attr({
      "data-bs-backdrop": "static",
      "data-bs-keyboard": "true",
    });

    $modal
      .find(".modal-header .btn-close, .btn-modal-back, .btn-modal-back-target")
      .prop("disabled", false)
      .removeAttr("aria-disabled")
      .removeClass("disabled");

    if (!modalEl.id) {
      console.error(
        "AppUtils.openModal: Modal element must have an ID.",
        modalEl,
      );
      return;
    }

    // Wait for an active closing transition before reopening this modal.
    const pendingClose = modalClosePromises.get(modalEl);

    if (pendingClose) {

      pendingClose.then(() => {
        openModal(modalSelector, options);
      });

      return;
    }

    const $dialog = $modal.find(".modal-dialog");
    const $content = $modal.find(".modal-content");

    /*
     * ------------------------------------------------------------
     * Footer action helpers
     * ------------------------------------------------------------
     */

    /*
     * Normalize:
     *
     * footerActions: {
     *   main: [...],
     *   review: [...]
     * }
     *
     * Each step can also technically receive a single object.
     */
    const normalizeActions = (actions) => {
      if (!actions) {
        return [];
      }

      return Array.isArray(actions) ? actions : [actions];
    };

    /*
     * Build custom footer actions.
     *
     * 0 actions
     *   -> nothing
     *
     * 1 action
     *   -> normal button
     *
     * 2+ actions
     *   -> More dropdown
     */
    const buildFooterActions = (step) => {
      const actions = normalizeActions(footerActions[step]);

      if (!actions.length) {
        return "";
      }

      /*
       * ----------------------------------------------------------
       * Single action
       * ----------------------------------------------------------
       */
      if (actions.length === 1) {
        const action = actions[0];

        const {
          label = "Action",
          icon = "",
          className = "btn-gc",
          disabled = false,
        } = action;

        return `
        <button
          type="button"
          class="btn ${className} btn-custom-footer-action"
          data-footer-action-step="${step}"
          data-footer-action-index="0"
          ${disabled ? "disabled" : ""}
        >
          ${icon ? `<i class="${icon} me-1"></i>` : ""}
          ${label}
        </button>
      `;
      }

      /*
       * ----------------------------------------------------------
       * Multiple actions
       * ----------------------------------------------------------
       */
      const menuItems = actions
        .map((action, index) => {
          const {
            label = `Action ${index + 1}`,
            icon = "",
            dividerBefore = false,
            disabled = false,
          } = action;

          return `
          ${dividerBefore ? `<div class="dropdown-divider"></div>` : ""}

          <button
            type="button"
            class="dropdown-item btn-custom-footer-action"
            data-footer-action-step="${step}"
            data-footer-action-index="${index}"
            ${disabled ? "disabled" : ""}
          >
            ${icon ? `<i class="${icon} me-2"></i>` : ""}
            ${label}
          </button>
        `;
        })
        .join("");

      return `
      <div class="dropdown">
        <button
          type="button"
          class="btn btn-primary dropdown-toggle"
          data-bs-toggle="dropdown"
          aria-expanded="false"
        >
          <i class="pe-7s-menu me-1"></i>
          More
        </button>

        <div class="dropdown-menu">
          ${menuItems}
        </div>
      </div>
    `;
    };

    /*
     * Reset modal classes.
     */
    $modal.removeClass(
      [
        "modal-top",
        "modal-bottom",
        "modal-center",
        "modal-top-start",
        "modal-top-end",
        "modal-bottom-start",
        "modal-bottom-end",
      ].join(" "),
    );

    /*
     * Reset dialog classes.
     */
    $dialog.attr("class", "modal-dialog");

    if (size) {
      $dialog.addClass(`modal-${size}`);
    }

    if (scrollable) {
      $dialog.addClass("modal-dialog-scrollable");
    }

    if (centered || placement === "center") {
      $dialog.addClass("modal-dialog-centered");
    }

    if (dialogClass) {
      $dialog.addClass(dialogClass);
    }

    switch (placement) {
      case "top":
        $modal.addClass("modal-top");
        break;

      case "bottom":
        $modal.addClass("modal-bottom");
        break;

      case "top-start":
        $modal.addClass("modal-top-start");
        break;

      case "top-end":
        $modal.addClass("modal-top-end");
        break;

      case "bottom-start":
        $modal.addClass("modal-bottom-start");
        break;

      case "bottom-end":
        $modal.addClass("modal-bottom-end");
        break;

      case "center":
      default:
        $modal.addClass("modal-center");
        break;
    }

    /*
     * Reset modal content classes.
     */
    $content.attr("class", "modal-content");

    if (contentClass) {
      $content.addClass(contentClass);
    }

    /*
     * Build footer action elements.
     */
    const mainFooterActions = buildFooterActions("main");
    const reviewFooterActions = buildFooterActions("review");

    /*
     * Insert footer actions into the supplied footer HTML.
     *
     * Place these markers inside your footer:
     *
     *   <!-- APP-MODAL-MAIN-ACTIONS -->
     *
     *   <!-- APP-MODAL-REVIEW-ACTIONS -->
     */
    const processedFooter = footer
      .replace("<!-- APP-MODAL-MAIN-ACTIONS -->", mainFooterActions)
      .replace("<!-- APP-MODAL-REVIEW-ACTIONS -->", reviewFooterActions);

    $content.html(`
      ${
        header
          ? `
        <div class="modal-header">
          ${header}

          ${
            closable
              ? `
            <button
              type="button"
              class="btn-close"
              data-bs-dismiss="modal"
              aria-label="Close">
            </button>
          `
              : ""
          }
        </div>
      `
          : ""
      }

      <div class="modal-body text-center">
        ${body}
      </div>

      ${
        processedFooter
          ? `
        <div class="modal-footer justify-content-center">
          ${processedFooter}
        </div>
      `
          : ""
      }
    `);

    AuthorizationUIModule.applyActionPermissions();

    /*
     * Clean up previous AppUtils handlers.
     */
    $modal.off(".AppUtilsModal");

    /*
     * ------------------------------------------------------------
     * Custom footer action callbacks
     * ------------------------------------------------------------
     */
    $modal.on(
      "click.AppUtilsModal",
      ".btn-custom-footer-action",
      function (event) {
        event.preventDefault();

        const $btn = $(this);

        const step = $btn.attr("data-footer-action-step");

        const index = Number($btn.attr("data-footer-action-index"));

        const actions = normalizeActions(footerActions[step]);

        const action = actions[index];

        if (!action) {
          return;
        }

        if (typeof action.onClick === "function") {
          action.onClick($modal, $btn);
        }
      },
    );

    /*
     * ------------------------------------------------------------
     * Centralized modal review workflow
     * ------------------------------------------------------------
     */

    let reviewedData = null;
    let reviewSubmitting = false;

    if (review?.enabled) {
      const selectors = {
        main: "#main-modal-body, #main-modal-footer",
        review: "#review-modal-body, #review-modal-footer",
        trigger: ".btn-review",
        back: ".btn-modal-back",
        proceed: ".btn-proceed",
        ...(review.selectors || {}),
      };

      const $reviewButtons = () => $modal.find(selectors.proceed);

      const showStep = (step) => {
        const isReview = step === "review";

        const $main = $modal.find(selectors.main);
        const $review = $modal.find(selectors.review);

        $main.toggleClass("d-none", isReview).toggle(!isReview);

        $review.toggleClass("d-none", !isReview).toggle(isReview);
      };

      /*
       * Release the submission guard.
       *
       * Used only when the operation was not accepted.
       */
      const releaseSubmission = () => {
        reviewSubmitting = false;

        $reviewButtons()
          .prop("disabled", false)
          .removeAttr("aria-disabled")
          .removeClass("disabled");

        unlockModal(`#${modalEl.id}`);
      };

      /*
       * Main form -> Review.
       */
      $modal.on("click.AppUtilsModal", selectors.trigger, function (event) {
        event.preventDefault();

        if (reviewSubmitting) {
          return;
        }

        if (typeof review.getData !== "function") {
          console.error(
            "AppUtils.openModal: review.getData must be a function.",
          );
          return;
        }

        const data = review.getData($modal);

        // Returning null or false prevents proceeding to review.
        if (data === null || data === false) {
          return;
        }

        reviewedData = data;

        if (typeof review.onReview === "function") {
          review.onReview($modal, reviewedData);
        }

        showStep("review");
      });

      /*
       * Review -> Main form.
       */
      $modal.on("click.AppUtilsModal", selectors.back, function (event) {
        event.preventDefault();

        if (reviewSubmitting) {
          return;
        }

        const previousData = reviewedData;

        reviewedData = null;

        if (typeof review.onBack === "function") {
          review.onBack($modal, previousData);
        }

        showStep("main");
      });

      /*
       * Confirm and proceed.
       */
      $modal.on("click.AppUtilsModal", selectors.proceed, function (event) {
        event.preventDefault();

        // Prevent duplicate submissions.
        if (reviewSubmitting) {
          return;
        }

        if (reviewedData === null) {
          console.warn(
            "AppUtils.openModal: Review must be completed before proceeding.",
          );

          showStep("main");
          return;
        }

        if (typeof review.onProceed !== "function") {
          console.error(
            "AppUtils.openModal: review.onProceed must be a function.",
          );
          return;
        }

        reviewSubmitting = true;

        const $btn = $(this);

        $reviewButtons()
          .prop("disabled", true)
          .attr("aria-disabled", "true")
          .addClass("disabled");

        /*
         * Lock the modal against accidental dismissal.
         */
        lockModal(`#${modalEl.id}`);

        let result;

        try {
          result = review.onProceed($modal, reviewedData, $btn, {
            release: releaseSubmission,
          });
        } catch (error) {
          console.error("AppUtils.openModal: Review submission failed.", error);

          releaseSubmission();
          return;
        }

        /*
         * Support synchronous and asynchronous callbacks.
         *
         * false = operation rejected; release the guard.
         * undefined / true = accepted; keep the modal locked.
         */
        if (result && typeof result.then === "function") {
          result
            .then((accepted) => {
              if (accepted === false) {
                releaseSubmission();
              }
            })
            .catch((error) => {
              console.error(
                "AppUtils.openModal: Review submission failed.",
                error,
              );

              releaseSubmission();
            });
        } else if (result === false) {
          releaseSubmission();
        }
      });

      $modal.find(selectors.main).show();
      $modal.find(selectors.review).hide();

      showStep("main");
    }

    /*
     * Initialize modal interactions immediately.
     *
     * Do not wait for shown.bs.modal.
     * DashboardPack's Bootstrap bundle handles the actual
     * modal transition separately.
     */
    if (typeof onOpen === "function") {
      onOpen($modal, $dialog, $content);
    }

    if ($modal.find("select.js-select2, select.js-select2-dynamic").length) {
      Select2Module.init($modal);
    }

    /*
     * Modal closed.
     */
    $modal.one("hidden.bs.modal", function () {
      if (typeof onClose === "function") {
        onClose($modal, $dialog, $content);
      }

      /*
       * Focus the opener if it still exists.
       */
      if (
        $opener &&
        $opener.length &&
        $opener[0] &&
        document.body.contains($opener[0])
      ) {
        $opener.trigger("focus");
      } else {
        document.body.focus();
      }

      /*
       * Clear dynamic modal content after Bootstrap
       * has completely finished hiding the modal.
       */
      $content.empty();
    });

    /*
     * DashboardPack bundles Bootstrap internally but does not
     * expose window.bootstrap.
     *
     * Use Bootstrap's native data API.
     */
    const $trigger = $(`
      <button
        type="button"
        class="d-none"
        data-bs-toggle="modal"
        data-bs-target="#${modalEl.id}">
      </button>
    `);

    $("body").append($trigger);

    /*
     * Let DashboardPack's Bootstrap instance open the modal.
     */
    $trigger.trigger("click");

    /*
     * The temporary trigger is no longer needed.
     */
    $trigger.remove();
  }

  function closeModal(modalSelector = "#app-modal") {
    const $modal = $(modalSelector);

    if (!$modal.length) {
      return Promise.resolve();
    }

    const modalEl = $modal[0];

    // Reuse an existing close operation.
    const existingClose = modalClosePromises.get(modalEl);

    if (existingClose) {
      return existingClose;
    }

    // Nothing is currently open.
    if (!$modal.hasClass("show")) {
      return Promise.resolve();
    }

    // Destroy Select2 instances before hiding.
    Select2Module.destroy($modal);

    // Remove the review submission lock.
    unlockModal(modalSelector);

    // Remove focus from elements inside the modal.
    const focusedInside = modalEl.querySelector(":focus");

    if (focusedInside) {
      focusedInside.blur();
    }

    // Restore focus to the document.
    document.activeElement?.blur();

    let resolveClose;

    const closePromise = new Promise((resolve) => {
      resolveClose = resolve;
    });

    // Register the close operation BEFORE triggering Bootstrap.
    modalClosePromises.set(modalEl, closePromise);

    // Wait until Bootstrap completes the closing transition.
    modalEl.addEventListener(
      "hide.bs.modal",
      () => {},
      { once: true },
    );

    modalEl.addEventListener(
      "hidden.bs.modal",
      () => {
        modalClosePromises.delete(modalEl);
        resolveClose();
      },
      { once: true },
    );

    // Close through Bootstrap's existing jQuery data API.
    const $closeTrigger = $(`
    <button
      type="button"
      class="d-none"
      data-bs-dismiss="modal">
    </button>
  `);

    $modal.append($closeTrigger);
    $closeTrigger.trigger("click");
    $closeTrigger.remove();

    return closePromise;
  }

  function lockModal(modalSelector) {
    const $modal = $(modalSelector);

    if (!$modal.length) {
      return;
    }

    $modal.attr({
      "data-bs-backdrop": "static",
      "data-bs-keyboard": "false",
      "data-modal-locked": "true",
    });

    $modal
      .find(".modal-header .btn-close, .btn-modal-back")
      .prop("disabled", true)
      .attr("aria-disabled", "true")
      .addClass("disabled");
  }

  function unlockModal(modalSelector) {
    const $modal = $(modalSelector);

    if (!$modal.length) {
      return;
    }

    $modal.attr({
      "data-bs-backdrop": "static",
      "data-bs-keyboard": "true",
    });

    $modal.removeAttr("data-modal-locked");

    $modal
      .find(".modal-header .btn-close, .btn-modal-back")
      .prop("disabled", false)
      .removeAttr("aria-disabled")
      .removeClass("disabled");
  }

  function openConfirmationModal({
    ns,
    title,
    message,
    onProceed,
    onBack,
    customActions = [],
    showBackButton = true,
    showProceedButton = true,
    showCloseButton = true,
  }) {
    const eventNs = ns
      ? `.AppUtilsConfirmation${ns.startsWith(".") ? ns : `.${ns}`}`
      : ".AppUtilsConfirmation";

    const transitionNs = ".AppUtilsConfirmationTransition";

    const $appModal = $("#app-modal");

    /*
     * Normalize customActions so a single object can also be passed.
     */
    const actions = Array.isArray(customActions)
      ? customActions
      : customActions
        ? [customActions]
        : [];

    /*
     * Build the custom action UI.
     *
     * 1 action  = normal button
     * 2+ actions = More dropdown
     */
    const buildCustomActions = () => {
      if (!actions.length) {
        return "";
      }

      /*
       * Single custom action.
       */
      if (actions.length === 1) {
        const action = actions[0];

        const {
          label = "Action",
          icon = "",
          className = "btn-gc",
          disabled = false,
        } = action;

        return `
        <button
          type="button"
          class="btn ${className} btn-custom-action"
          data-custom-action-index="0"
          ${disabled ? "disabled" : ""}
        >
          ${icon ? `<i class="${icon} me-1"></i>` : ""}
          ${label}
        </button>
      `;
      }

      /*
       * Multiple custom actions.
       *
       * Use Bootstrap's native data API so we don't need
       * window.bootstrap / bootstrap.Dropdown.
       */
      const menuItems = actions
        .map((action, index) => {
          const {
            label = `Action ${index + 1}`,
            icon = "",
            dividerBefore = false,
            disabled = false,
          } = action;

          return `
          ${dividerBefore ? `<div class="dropdown-divider"></div>` : ""}

          <button
            type="button"
            class="dropdown-item btn-custom-action"
            data-custom-action-index="${index}"
            ${disabled ? "disabled" : ""}
          >
            ${icon ? `<i class="${icon} me-2"></i>` : ""}
            ${label}
          </button>
        `;
        })
        .join("");

      return `
      <div class="dropdown">
        <button
          type="button"
          class="btn btn-gc dropdown-toggle"
          data-bs-toggle="dropdown"
          aria-expanded="false"
        >
          <i class="pe-7s-menu me-1"></i>
          More
        </button>

        <div class="dropdown-menu">
          ${menuItems}
        </div>
      </div>
    `;
    };

    const openModal = () => {
      AppUtils.openModal("#app-modal", {
        size: "md",
        placement: "center",

        closable: showCloseButton,

        header: "<div></div>",

        body: `
          <div id="review-modal-body">
            <h5 class="modal-title mb-2">
              <strong>${title}</strong>
            </h5>

            <p>${message}</p>
          </div>
        `,

        footer: `
          <div
            id="review-modal-footer"
            class="d-flex gap-2 flex-wrap justify-content-center"
          >

            ${
              showBackButton
                ? `
                <button
                  type="button"
                  class="btn btn-secondary btn-modal-back"
                >
                  Cancel
                </button>
              `
                : ""
            }

            ${
              showProceedButton
                ? `
                  <button
                    type="button"
                    class="btn btn-gc btn-proceed"
                  >
                    Proceed
                  </button>
                `
                : ""
            }

            ${buildCustomActions()}
          </div>
        `,
      });

      /*
       * Clean up previous confirmation handlers.
       */
      $appModal.off(".AppUtilsConfirmation");

      /*
       * Cancel / Back.
       */
      if (showBackButton) {
        $appModal.on(`click${eventNs}`, ".btn-modal-back", function (event) {
          event.preventDefault();

          $appModal.off(".AppUtilsConfirmation");

          if (typeof onBack === "function") {
            onBack($appModal);
          } else {
            AppUtils.closeModal("#app-modal");
          }
        });
      }

      /*
       * Proceed.
       *
       * Each confirmation can only execute once.
       */
      if (showProceedButton) {
        let proceeded = false;

        $appModal.on(`click${eventNs}`, ".btn-proceed", function (event) {
          event.preventDefault();

          if (proceeded) {
            return;
          }

          if (typeof onProceed !== "function") {
            return;
          }

          proceeded = true;

          const $btn = $(this);

          // Prevent this confirmation from executing again.
          $appModal.off(eventNs, ".btn-proceed");

          onProceed($appModal, $btn);
        });
      }

      /*
       * Custom actions.
       *
       * Works for both:
       *
       * 1 custom action:
       *   [ Clone ]
       *
       * Multiple:
       *   [ More ▼ ]
       */
      $appModal.on(`click${eventNs}`, ".btn-custom-action", function (event) {
        event.preventDefault();

        const index = Number($(this).attr("data-custom-action-index"));

        const action = actions[index];

        if (!action) {
          return;
        }

        const $btn = $(this);

        if (typeof action.onClick === "function") {
          action.onClick($appModal, $btn);
        }
      });
    };

    /*
     * If #app-modal is currently open, wait until Bootstrap
     * has completely finished hiding it before opening again.
     */
    if ($appModal.hasClass("show")) {
      $appModal
        .off(`hidden.bs.modal${transitionNs}`)
        .one(`hidden.bs.modal${transitionNs}`, () => {
          openModal();
        });

      AppUtils.closeModal("#app-modal");
      return;
    }

    openModal();
  }

  const confirmAction = (ns, title, message, actionCallback) => {
    AppUtils.openConfirmationModal({
      ns: ns,
      title: title,
      message: message,
      onProceed: ($modal) => {
        actionCallback();
        AppUtils.closeModal("#app-modal");
      },
    });
  };

  //   sample use case:
  //   customActions: [
  //   {
  //     label: "Clone",
  //     icon: "pe-7s-copy",
  //     onClick: cloneProjects,
  //   },
  //   {
  //     label: "Archive",
  //     icon: "pe-7s-box2",
  //     onClick: archiveProjects,
  //   },
  //   {
  //     label: "Delete",
  //     icon: "pe-7s-trash",
  //     dividerBefore: true,
  //     onClick: deleteProjects,
  //   },
  // ],

  // AppUtils.openConfirmationModal({
  //   ns: "syncProject",

  //   title: "Update Project List?",

  //   message:
  //     "This will refresh the overall project list.",

  //   customActions: [
  //     {
  //       label: "Clone",
  //       icon: "pe-7s-copy",
  //       onClick: ($modal, $btn) => {
  //         cloneProjects($btn);
  //       },
  //     },
  //     {
  //       label: "Archive",
  //       icon: "pe-7s-box2",
  //       onClick: ($modal, $btn) => {
  //         archiveProjects($btn);
  //       },
  //     },
  //   ],

  //   onProceed: ($modal, $btn) => {
  //     syncClientProjectsFromMain($btn);
  //   },
  // });

  function showDataMobileLoader(
    message = "Loading data...",
    el = ".admin-managers-mobile",
  ) {
    const $mobile = $(el);

    if (!$mobile.length) {
      return;
    }

    $mobile.html(`
    <div class="mobile-data-loader text-center py-4">
      <div class="dt-loading-content">
        <div class="bar-loader">
          <span></span>
          <span></span>
          <span></span>
        </div>

        <div class="dt-loading-text">
          ${message}
        </div>

        <small class="text-muted mt-1">
          Please wait while we load the data.
        </small>
      </div>
    </div>
  `);
  }

  function hideDataMobileLoader(el = ".admin-managers-mobile") {
    const $mobile = $(el);

    if (!$mobile.length) {
      return;
    }

    $mobile.find(".mobile-data-loader").remove();
  }

  function emptyDataMobileLoader(
    message = "No data found.",
    el = ".admin-managers-mobile",
  ) {
    const $mobile = $(el);

    if (!$mobile.length) {
      return;
    }

    $mobile.html(`
    <div class="mobile-data-loader text-center py-4">
      <div class="fw-bold text-muted">
        ${message}
      </div>
    </div>
  `);
  }

  function errorDataMobileLoader(
    message = "Unable to load data.",
    el = ".admin-managers-mobile",
    description = "Please try again.",
  ) {
    const $mobile = $(el);

    if (!$mobile.length) {
      return;
    }

    $mobile.html(`
    <div class="mobile-manager-admin-card text-center py-4">
      <div class="d-flex flex-column align-items-center justify-content-center">
        <i class="fa fa-exclamation-circle text-danger mb-3"
           aria-hidden="true"></i>

        <div class="fw-bold text-muted">
          ${message}
        </div>

        <small class="text-muted mt-1">
          ${description}
        </small>
      </div>
    </div>
  `);
  }

  function showScreenLoader(options = {}) {
    const {
      id = "default",
      message = "Loading...",
      vertical = "center",
      horizontal = "center",
      overlay = true,
      blur = 2,
      backdrop = "rgba(255, 255, 255, 0.45)",
      breakpoint = "all",
      zIndex = 9999,
      offset = 24,
    } = options;

    const loaderId = String(id);

    const validVertical = ["top", "center", "bottom"];
    const validHorizontal = ["left", "center", "right"];
    const validBreakpoints = ["all", "mobile", "tablet", "desktop"];

    const v = validVertical.includes(vertical) ? vertical : "center";
    const h = validHorizontal.includes(horizontal) ? horizontal : "center";
    const bp = validBreakpoints.includes(breakpoint) ? breakpoint : "all";

    let $loader = $(".gcb-screen-loader").filter(function () {
      return $(this).attr("data-loader-id") === loaderId;
    });

    if (!$loader.length) {
      $loader = $(`
        <div
          class="gcb-screen-loader"
          role="status"
          aria-live="polite"
        >
          <div class="gcb-screen-loader-content">
            <div class="dt-loading-content">
              <div class="bar-loader">
                <span></span>
                <span></span>
                <span></span>
              </div>
              <div class="dt-loading-text"></div>
            </div>
          </div>
        </div>
      `);

      $("body").append($loader);
    }

    $loader
      .attr("data-loader-id", loaderId)
      .removeClass(
        "screen-loader-v-top screen-loader-v-center screen-loader-v-bottom " +
          "screen-loader-h-left screen-loader-h-center screen-loader-h-right " +
          "screen-loader-mobile screen-loader-tablet screen-loader-desktop",
      )
      .addClass(`screen-loader-v-${v} screen-loader-h-${h}`)
      .addClass(bp !== "all" ? `screen-loader-${bp}` : "");

    $loader.css({
      position: "fixed",
      inset: 0,
      zIndex,
      display: "flex",
      padding: `${offset}px`,
      pointerEvents: overlay ? "auto" : "none",
      background: overlay ? backdrop : "transparent",
      backdropFilter: overlay && blur > 0 ? `blur(${blur}px)` : "none",
      webkitBackdropFilter: overlay && blur > 0 ? `blur(${blur}px)` : "none",
    });

    $loader.find(".dt-loading-text").text(message);
  }

  function hideScreenLoader(id = "default") {
    const loaderId = String(id);

    $(".gcb-screen-loader")
      .filter(function () {
        return $(this).attr("data-loader-id") === loaderId;
      })
      .remove();
  }

  function showKeyPressIndicator(key, options = {}) {
    const { position = "bottom-center", duration = 650 } = options;

    const positions = {
      "top-center": {
        top: "24px",
        left: "50%",
        transform: "translateX(-50%)",
      },
      "bottom-center": {
        bottom: "30px",
        left: "50%",
        transform: "translateX(-50%)",
      },
      center: {
        top: "50%",
        left: "50%",
        transform: "translate(-50%, -50%)",
      },
      "top-left": {
        top: "24px",
        left: "24px",
      },
      "top-right": {
        top: "24px",
        right: "24px",
      },
      "bottom-left": {
        bottom: "24px",
        left: "24px",
      },
      "bottom-right": {
        bottom: "24px",
        right: "24px",
      },
      "left-center": {
        top: "50%",
        left: "24px",
        transform: "translateY(-50%)",
      },
      "right-center": {
        top: "50%",
        right: "24px",
        transform: "translateY(-50%)",
      },
    };

    let $indicator = $("#gcb-keypress-indicator");

    if (!$indicator.length) {
      $indicator = $(`
      <div id="gcb-keypress-indicator" aria-hidden="true">
        <span class="keypress-key"></span>
      </div>
    `);

      $("body").append($indicator);
    }

    clearTimeout(keyPressIndicatorTimer);

    const style = positions[position] || positions["bottom-center"];

    $indicator.css({
      position: "fixed",
      zIndex: 99999,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      pointerEvents: "none",
      opacity: 0,
      scale: "0.85",
      transition: "opacity 150ms ease, scale 150ms ease",
      ...style,
    });

    const displayKey = key || "Search";

    $indicator.find(".keypress-key").text(displayKey);

    $indicator.find(".keypress-key").css({
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      minWidth: "64px",
      minHeight: "56px",
      maxWidth: "75vw",
      padding: "14px 24px",
      borderRadius: "14px",
      background: "rgba(30, 34, 42, 0.94)",
      color: "#fff",
      fontSize: "22px",
      fontWeight: 600,
      fontFamily: "inherit",
      boxShadow: "0 8px 30px rgba(0,0,0,0.22)",
      border: "1px solid rgba(255,255,255,0.12)",
      textTransform: "none",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
    });

    requestAnimationFrame(() => {
      $indicator.css({
        opacity: 1,
        scale: "1",
      });
    });

    keyPressIndicatorTimer = setTimeout(() => {
      $indicator.css({
        opacity: 0,
        scale: "0.85",
      });
    }, duration);
  }

  function initQuickSearch(options = {}) {
    const {
      tableId,
      mobileContainerId,
      namespace = "gcbQuickSearch",
      debug = false,
      position = "center",
      duration = 1000,
      mobileSearchSelector = ".mobile-stack-controls input[type='search'], .mobile-stack-controls input",
    } = options;

    if (!tableId || !mobileContainerId) {
      console.warn("[QuickSearch] tableId and mobileContainerId are required.");
      return;
    }

    const log = (...args) => debug && console.log(`[${namespace}]`, ...args);

    const tableSelector = tableId.startsWith("#") ? tableId : `#${tableId}`;

    const containerSelector = mobileContainerId.startsWith("#")
      ? mobileContainerId
      : `#${mobileContainerId}`;

    const tableElementId = tableSelector.slice(1);
    const wrapperSelector = `#${tableElementId}_wrapper`;

    const desktopSearchSelectors = [
      `${wrapperSelector} .dt-search input`,
      `${wrapperSelector} .dataTables_filter input`,
    ];

    const searchSelectors = [...desktopSearchSelectors, mobileSearchSelector];

    const safeNamespace = namespace.replace(/[^a-zA-Z0-9_-]/g, "");

    const eventName = `keydown.${safeNamespace}`;
    const eventNamespace = `.${safeNamespace}`;

    const isPageAvailable = () => {
      return $(tableSelector).length > 0 && $(containerSelector).length > 0;
    };

    const isEditableElement = (element) => {
      return $(element).is(
        "input, textarea, select, [contenteditable='true'], " +
          "[contenteditable=''], [role='textbox']",
      );
    };

    const isSearchInput = (element) => {
      return searchSelectors.some((selector) => $(element).is(selector));
    };

    const isOverlayOpen = () => {
      return (
        $(
          ".modal.show, " +
            ".offcanvas.show, " +
            ".drawer.show, " +
            ".drawer.open",
        ).length > 0
      );
    };

    const getVisibleSearchInput = () => {
      for (const selector of searchSelectors) {
        const $input = $(selector).filter(":visible").first();

        if ($input.length) {
          return $input;
        }
      }

      return $();
    };

    log("Initializing quick search...");

    $(document)
      .off(eventNamespace)
      .on(eventName, function (event) {
        log("Keydown detected:", event.key);

        if (!isPageAvailable()) {
          return;
        }

        if (
          event.ctrlKey ||
          event.altKey ||
          event.metaKey ||
          event.isComposing
        ) {
          return;
        }

        // Preserve normal typing in other form fields.
        // Our own DataTables search input is handled here.
        if (isEditableElement(event.target) && !isSearchInput(event.target)) {
          return;
        }

        if (isOverlayOpen()) {
          return;
        }

        const isPrintableKey =
          event.key.length === 1 &&
          /^[\p{L}\p{N}\p{P}\p{S}\s]$/u.test(event.key);

        const isBackspace = event.key === "Backspace";
        const isEscape = event.key === "Escape";

        if (!isPrintableKey && !isBackspace && !isEscape) {
          return;
        }

        const $search = getVisibleSearchInput();

        if (!$search.length) {
          log("No visible search input found.");
          return;
        }

        event.preventDefault();
        event.stopPropagation();

        const currentValue = String($search.val() || "");
        let nextValue = currentValue;

        if (isPrintableKey) {
          nextValue += event.key;
        } else if (isBackspace) {
          nextValue = currentValue.slice(0, -1);
        } else if (isEscape) {
          nextValue = "";
        }

        // Update DataTables without focusing its search input.
        $search.val(nextValue).trigger("input");

        AppUtils.showKeyPressIndicator(nextValue || "Search cleared", {
          position,
          duration,
        });

        log("Search updated:", nextValue);
      });

    log("Quick search listener attached:", namespace);
  }

  function destroyQuickSearch(namespace = "gcbQuickSearch") {
    const safeNamespace = namespace.replace(/[^a-zA-Z0-9_-]/g, "");

    $(document).off(`.${safeNamespace}`);
  }

  return {
    CACHE_EXPIRY,

    // cache
    getStorageKey,
    cacheSet,
    cacheGet,
    cacheClear,
    clearAppCache,
    resetCacheKeys,
    cacheClearByPrefix,

    // gscript
    gScriptRun,
    cachedGScriptCall,

    // html
    getHtmlVersion,
    getHtmlCacheKey,

    // utils
    escapeHtml,
    showError,
    playActivityNotif,
    playErrorRequest,
    playSuccessRequest,
    getInitials,
    formatHours,
    formatPercent,
    parsePercent,
    checkScreen,

    showDashboardToast,
    clearDashboardToasts,
    showFeedback,
    submitForm,
    setButtonLoading,

    // drawer and modal helpers
    openDrawer,
    closeDrawer,
    toggleDrawer,
    closeAllDrawers,
    openModal,
    closeModal,
    lockModal,
    unlockModal,
    openConfirmationModal,
    confirmAction,

    showDataMobileLoader,
    hideDataMobileLoader,
    emptyDataMobileLoader,
    errorDataMobileLoader,

    showScreenLoader,
    hideScreenLoader,

    showKeyPressIndicator,
    initQuickSearch,
    destroyQuickSearch,
  };
}
)();

export { AppUtils };
