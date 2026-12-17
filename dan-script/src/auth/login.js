import { LoaderModule } from "../components/loader.js";

const GcbLoginModule = (() => {
  let initialized = false;

  function getElements() {
    return {
      screen: document.getElementById("gcb-login-screen"),
      button: document.getElementById("gcb-google-login-button"),
      buttonText: document.querySelector(".gcb-google-login-text"),
      spinner: document.querySelector(".gcb-login-spinner"),
      error: document.getElementById("gcb-login-error"),
    };
  }

  function show() {
    const { screen } = getElements();

    if (!screen) {
      console.error("[GCB Login] Login screen was not found.");

      return;
    }

    screen.classList.remove("d-none");
    LoaderModule.hide();
  }

  function hide() {
    const { screen } = getElements();

    if (!screen) {
      return;
    }

    screen.classList.add("d-none");
  }

  function setLoading(loading) {
    const { button, buttonText, spinner } = getElements();

    if (!button) {
      return;
    }

    button.disabled = loading;

    if (buttonText) {
      buttonText.textContent = loading
        ? "Connecting to Google..."
        : "Continue with Google";
    }

    spinner?.classList.toggle("d-none", !loading);
  }

  function showError(message) {
    const { error } = getElements();

    if (!error) {
      return;
    }

    error.textContent = message || "Unable to start Google sign-in.";

    error.classList.remove("d-none");
  }

  function clearError() {
    const { error } = getElements();

    if (!error) {
      return;
    }

    error.textContent = "";
    error.classList.add("d-none");
  }

  // function requestLoginUrl() {
  //   return new Promise((resolve, reject) => {
  //     google.script.run
  //       .withSuccessHandler(resolve)
  //       .withFailureHandler(reject)
  //       .createGcbLoginUrl();
  //   });
  // }

  // async function login() {
  //   clearError();
  //   setLoading(true);

  //   try {
  //     const loginUrl = await requestLoginUrl();

  //     // console.log("[GCB Login] Google login URL received:", loginUrl);

  //     if (!loginUrl) {
  //       throw new Error("Google login URL was not returned.");
  //     }

  //     /*
  //      * GAS is running inside the GitHub Pages iframe.
  //      *
  //      * Let the GitHub wrapper perform the
  //      * top-level navigation to Google.
  //      */
  //     if (window.parent !== window && window.GCB_IS_GITHUB_EMBEDDED === true) {
  //       // console.log("[GCB Login] Sending login request to GitHub wrapper.");

  //       // console.log("[GCB Login] window.top:", window.top);

  //       window.top.postMessage(
  //         {
  //           type: "GCB_LOGIN_REQUEST",
  //           url: loginUrl,
  //         },
  //         "https://gcbops.github.io",
  //       );

  //       // console.log("[GCB Login] Login request sent to GitHub wrapper.");

  //       return;
  //     }

  //     /*
  //      * Direct GAS access fallback.
  //      */
  //     setLoading(false);
  //     window.location.href = loginUrl;
  //   } catch (error) {
  //     console.error("[GCB Login] Failed to start login:", error);

  //     showError(error?.message || "Unable to start Google sign-in.");

  //     setLoading(false);
  //   }
  // }

  const GITHUB_ORIGIN = "https://gcbops.github.io";

  function requestLoginUrl(openerOrigin = "", loginAttemptKey = "") {
    return new Promise((resolve, reject) => {
      google.script.run
        .withSuccessHandler(resolve)
        .withFailureHandler(reject)
        .createGcbLoginUrl(openerOrigin, loginAttemptKey);
    });
  }

  function requestGcbOAuthLoginResult(loginAttemptKey) {
    return new Promise((resolve, reject) => {
      google.script.run
        .withSuccessHandler(resolve)
        .withFailureHandler(reject)
        .getGcbOAuthLoginResult(loginAttemptKey);
    });
  }

  async function login() {
    clearError();
    setLoading(true);

    const isEmbedded =
      window.parent !== window && window.GCB_IS_GITHUB_EMBEDDED === true;

    let popup = null;
    let loginAttemptKey = "";
    let polling = false;

    if (isEmbedded) {
      popup = window.open(
        "about:blank",
        "gcbGoogleAuth",
        "popup=yes,width=520,height=720,resizable=yes,scrollbars=yes",
      );
    }

    try {
      const popupAvailable = isEmbedded && popup && !popup.closed;

      // Generate a high-entropy key only for popup authentication.
      if (popupAvailable) {
        const randomBytes = new Uint8Array(32);

        if (!window.crypto?.getRandomValues) {
          throw new Error(
            "Secure browser authentication is unavailable. Please try another browser.",
          );
        }

        window.crypto.getRandomValues(randomBytes);

        loginAttemptKey = btoa(String.fromCharCode(...randomBytes))
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/, "");
      }

      const openerOrigin = popupAvailable ? window.location.origin : "";

      console.log("[GCB Login] Starting authentication:", {
        isEmbedded,
        popupCreated: !!popup,
        popupAvailable: !!popupAvailable,
        openerOrigin,
      });

      const loginUrl = await requestLoginUrl(openerOrigin, loginAttemptKey);

      if (!loginUrl) {
        throw new Error("Google login URL was not returned.");
      }

      // -----------------------------------------------------
      // POPUP AUTHENTICATION
      // -----------------------------------------------------

      if (popupAvailable && !popup.closed) {
        popup.location.replace(loginUrl);

        polling = true;

        const POLL_INTERVAL = 1500;
        const POLL_TIMEOUT = 110000;
        const startedAt = Date.now();

        const pollForResult = async () => {
          if (!polling) {return;}

          if (Date.now() - startedAt >= POLL_TIMEOUT) {
            polling = false;
            setLoading(false);

            showError("Authentication timed out. Please try signing in again.");

            if (!popup.closed) {
              popup.close();
            }

            return;
          }

          try {
            const result = await requestGcbOAuthLoginResult(loginAttemptKey);

            if (!polling) {return;}

            if (result?.status === "success" && result.ticket) {
              polling = false;

              console.log("[GCB Login] Sending authentication ticket:", {
                targetOrigin: GITHUB_ORIGIN,
                hasTicket: !!result.ticket,
                topAvailable: !!window.top,
              });
              
              // 1. Send the one-time ticket to the GitHub wrapper.
              window.top.postMessage(
                {
                  type: "GCB_AUTH_POPUP_SUCCESS",
                  ticket: result.ticket,
                },
                GITHUB_ORIGIN,
              );

              console.log(
                "[GCB Login] Authentication completed. Handoff sent to wrapper.",
              );

              // 2. Close the popup from the original tab.
              if (popup && !popup.closed) {
                try {
                  popup.close();

                  console.log(
                    "[GCB Login] Authentication popup close requested.",
                  );
                } catch (error) {
                  console.warn(
                    "[GCB Login] Unable to close authentication popup.",
                    error,
                  );
                }
              }

              setLoading(false);
              return;
            }

            if (result?.status === "invalid" || result?.status === "expired") {
              throw new Error(
                "The authentication handoff expired. Please try again.",
              );
            }
          } catch (error) {
            console.error("[GCB Login] Authentication polling failed:", error);

            polling = false;
            setLoading(false);

            showError(
              error?.message ||
                "Unable to verify authentication. Please try again.",
            );

            if (!popup.closed) {
              popup.close();
            }

            return;
          }

          if (polling) {
            setTimeout(pollForResult, POLL_INTERVAL);
          }
        };

        setTimeout(pollForResult, POLL_INTERVAL);

        return;
      }

      // -----------------------------------------------------
      // POPUP BLOCKED: EXISTING EMBEDDED FALLBACK
      // -----------------------------------------------------

      if (isEmbedded) {

        window.top.postMessage(
          {
            type: "GCB_LOGIN_REQUEST",
            url: loginUrl,
          },
          GITHUB_ORIGIN,
        );

        setLoading(false);
        return;
      }

      // -----------------------------------------------------
      // DIRECT GAS ACCESS
      // -----------------------------------------------------

      setLoading(false);
      window.location.href = loginUrl;
    } catch (error) {
      console.error("[GCB Login] Failed to start login:", error);

      if (popup && !popup.closed) {
        popup.close();
      }

      showError(error?.message || "Unable to start Google sign-in.");

      setLoading(false);
    }
  }

  function bindEvents() {
    const { button } = getElements();

    if (!button) {
      console.warn("[GCB Login] Login button was not found.");

      return;
    }

    button.addEventListener("click", login);
  }

  function bindHelpEvents() {
    const toggle = document.getElementById("gcb-login-help-toggle");
    const content = document.getElementById("gcb-login-help-content");

    if (!toggle || !content) {
      return;
    }

    toggle.addEventListener("click", () => {
      const isExpanded = toggle.getAttribute("aria-expanded") === "true";

      toggle.setAttribute("aria-expanded", String(!isExpanded));
      content.classList.toggle("d-none", isExpanded);

      const icon = toggle.querySelector("i");

      icon?.classList.toggle("fa-chevron-down", isExpanded);
      icon?.classList.toggle("fa-chevron-up", !isExpanded);
    });
  }

  function init() {
    if (initialized) {
      return;
    }

    initialized = true;

    bindEvents();
    bindHelpEvents();
  }

  return {
    init,
    show,
    hide,
  };
})();

export { GcbLoginModule };
