import { AppUtils } from "../utils/utils.js";
import {
  setInvalidSessionHandler,
  setGetAuthArgsHandler,
  showInvalidSessionUI,
} from "./auth-error-handler.js";

const GcbAuthModule = (() => {
  const SESSION_ID_KEY = "gcb_session_id";
  const SESSION_SIGNATURE_KEY = "gcb_session_signature";
  const SESSION_TIME_KEY = "gcb_session_time";

  let initialized = false;
  let initializing = null;
  let currentCapabilities = [];
  let currentRole = "";

  const GOOGLE_SUB_KEY = "gcb_account_sub";

  let currentGoogleSub = "";
  let freshLoginCompleted = false;

  function getGoogleSub() {
    return currentGoogleSub;
  }

  function getSessionId() {
    return localStorage.getItem(SESSION_ID_KEY) || "";
  }

  function getSessionSignature() {
    return localStorage.getItem(SESSION_SIGNATURE_KEY) || "";
  }

  function hasSession() {
    // Presence is only a local hint.
    // The backend determines whether the session is valid.
    return Boolean(getSessionId() && getSessionSignature());
  }

  function saveSession(result) {
    if (
      !result?.sessionId ||
      !result?.signature ||
      !Number.isFinite(result.createdAt) ||
      !Number.isFinite(result.expiresAt)
    ) {
      throw new Error("Invalid GCB session response.");
    }

    localStorage.setItem(SESSION_ID_KEY, result.sessionId);
    localStorage.setItem(SESSION_SIGNATURE_KEY, result.signature);
    localStorage.setItem(SESSION_TIME_KEY, String(result.createdAt));
  }

  function clearSession() {
    localStorage.removeItem(SESSION_ID_KEY);
    localStorage.removeItem(SESSION_SIGNATURE_KEY);
    localStorage.removeItem(SESSION_TIME_KEY);
    localStorage.removeItem(GOOGLE_SUB_KEY);

    // Clean up sessions created before the localStorage migration.
    sessionStorage.removeItem(SESSION_ID_KEY);
    sessionStorage.removeItem(SESSION_SIGNATURE_KEY);

    clearAuthorizationState();
  }

  function exchangeTicket(ticket) {
    return new Promise((resolve, reject) => {
      google.script.run
        .withSuccessHandler((result) => {
          try {
            saveSession(result);
            resolve(true);
          } catch (error) {
            reject(error);
          }
        })
        .withFailureHandler((error) => {
          console.error(
            "[GCB Auth] Authentication handoff exchange failed:",
            error,
          );
          reject(error);
        })
        .exchangeGcbSessionHandoff(ticket);
    });
  }

  // function setAuthorizationState(user) {
  //   currentRole = String(user?.role || "");

  //   currentCapabilities = Array.isArray(user?.capabilities)
  //     ? [...user.capabilities]
  //     : [];
  // }

  function setAuthorizationState(user) {
    const googleSub = String(user?.googleSub || "").trim();

    if (!googleSub) {
      throw new Error("Authenticated Google identity is missing.");
    }

    currentGoogleSub = googleSub;

    localStorage.setItem(GOOGLE_SUB_KEY, googleSub);

    currentRole = String(user?.role || "");

    currentCapabilities = Array.isArray(user?.capabilities)
      ? [...user.capabilities]
      : [];
  }

  // function clearAuthorizationState() {
  //   currentRole = "";
  //   currentCapabilities = [];
  // }

  function clearAuthorizationState() {
    currentGoogleSub = "";
    currentRole = "";
    currentCapabilities = [];
  }

  function getRole() {
    return currentRole;
  }

  function getCapabilities() {
    return [...currentCapabilities];
  }

  function hasCapability(capability) {
    if (!capability) {
      return false;
    }

    return (
      currentCapabilities.includes("*") ||
      currentCapabilities.includes(capability)
    );
  }

  function hasAnyCapability(capabilities = []) {
    if (!Array.isArray(capabilities) || !capabilities.length) {
      return false;
    }

    return capabilities.some((capability) => hasCapability(capability));
  }

  function hasAllCapabilities(capabilities = []) {
    if (!Array.isArray(capabilities) || !capabilities.length) {
      return false;
    }

    return capabilities.every((capability) => hasCapability(capability));
  }
  
  async function init() {
    if (initialized) {
      return true;
    }

    if (initializing) {
      return initializing;
    }

    initializing = (async () => {
      const ticket = String(window.GCB_AUTH_TICKET || "").trim();

      try {
        /*
        * 1. Try an existing session first.
        *
        * This prevents exchanging a one-time ticket
        * that was already consumed on a previous load.
        */
        if (hasSession()) {
          try {
            await loadAuthorizationState();

            // Existing session is valid.
            // Complete wrapper cleanup if this was a handoff reload.
            if (ticket) {
              notifyHandoffComplete();
            }

            initialized = true;
            return true;
          } catch (error) {
            // Existing session is invalid or expired.
            // Clear it and continue with a fresh OAuth ticket.
            console.error(error);
            clearSession();
          }
        }

        /*
        * 2. No valid existing session.
        * A fresh OAuth ticket is required.
        */
        if (!ticket) {
          window.GCB_AUTH_TICKET = "";
          initialized = false;
          return false;
        }

        await exchangeTicket(ticket);

        /*
        * 3. Confirm that the exchange created a session.
        */
        if (!hasSession()) {
          throw new Error("No authenticated session after handoff.");
        }

        /*
        * 4. Validate the newly exchanged session
        * and load its authorization information.
        */
        await loadAuthorizationState();

        /*
         * 5. Mark this as a fresh login.
         *
         * Only set this after the handoff and
         * authorization validation succeed.
         */
        freshLoginCompleted = true;

        /*
         * 6. Only now tell the GitHub wrapper
         * that the handoff has completed.
         */
        notifyHandoffComplete();

        initialized = true;
        return true;
      } catch (error) {
        console.warn(
          "[GCB Auth] Session validation or initialization failed.",
          error?.message || error,
        );

        clearSession();
        window.GCB_AUTH_TICKET = "";

        initialized = false;
        return false;
      } finally {
        initializing = null;
      }
    })();

    return initializing;
  }

  function consumeFreshLogin() {
    if (!freshLoginCompleted) {
      return false;
    }

    freshLoginCompleted = false;
    return true;
  }

  async function getAuthArgs() {
    const authenticated = await init();

    if (!authenticated) {
      throw new Error("Authentication required.");
    }

    return [getSessionId(), getSessionSignature()];
  }

  async function loadAuthorizationState() {
    const sessionId = getSessionId();
    const signature = getSessionSignature();

    if (!sessionId || !signature) {
      throw new Error("Authentication required.");
    }

    return new Promise((resolve, reject) => {
      google.script.run
        .withSuccessHandler((user) => {
          try {
            if (
              !user ||
              !Number.isFinite(user.createdAt) ||
              !Number.isFinite(user.expiresAt) ||
              Date.now() >= user.expiresAt
            ) {
              throw new Error("The backend session is invalid or expired.");
            }

            // Synchronize frontend metadata with backend-issued timestamps.
            localStorage.setItem(SESSION_TIME_KEY, String(user.createdAt));

            setAuthorizationState(user);
            resolve(user);
          } catch (error) {
            reject(error);
          }
        })
        .withFailureHandler(reject)
        .getCurrentGcbUser(sessionId, signature);
    });
  }

  async function logout() {
    if (!hasSession()) {
      clearSession();
      return true;
    }

    const sessionId = getSessionId();
    const signature = getSessionSignature();

    try {
      await new Promise((resolve, reject) => {
        google.script.run
          .withSuccessHandler(() => {
            resolve();
          })
          .withFailureHandler((error) => {
            reject(error);
          })
          .logoutGcbSession(sessionId, signature);
      });
    } finally {
      AppUtils.clearAppCache();
      clearSession();
      window.GCB_AUTH_TICKET = "";
    }

    return true;
  }

  function handleInvalidSession() {
    clearSession();
    window.GCB_AUTH_TICKET = "";
    initialized = false;

    AppUtils.clearAppCache();

    showInvalidSessionUI();
  }

  function notifyHandoffComplete() {
    window.GCB_AUTH_TICKET = "";

    if (window.GCB_IS_GITHUB_EMBEDDED === true) {
      window.top.postMessage(
        {
          type: "GCB_AUTH_HANDOFF_COMPLETE",
        },
        "https://gcbops.github.io",
      );
    }
  }

  return {
    init,
    getSessionId,
    getSessionSignature,
    hasSession,
    clearSession,
    getAuthArgs,
    logout,
    handleInvalidSession,
    getGoogleSub,
    consumeFreshLogin,

    getRole,
    getCapabilities,
    hasCapability,
    hasAnyCapability,
    hasAllCapabilities,
  };
})();

setInvalidSessionHandler(() => {
  GcbAuthModule.handleInvalidSession();
});

setGetAuthArgsHandler(() => GcbAuthModule.getAuthArgs());

export { GcbAuthModule };
