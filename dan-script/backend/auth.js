const GCB_SESSION_LIFETIME_MS = 24 * 60 * 60 * 1000;
const GCB_SESSION_PROPERTY_PREFIX = "GCB_SESSION_RECORD_";

function handleGcbOAuthCallback(e) {
  const startedAt = Date.now();
  // const state = String(e?.parameter?.state || "").trim();
  // let authStage = "INITIALIZATION";

  // authStage = "VALIDATE_OAUTH_STATE";

  // if (!validateGcbOAuthState_(state)) {

  const state = String(e?.parameter?.state || "").trim();
  let authStage = "INITIALIZATION";
  let oauthState = null;

  authStage = "VALIDATE_OAUTH_STATE";

  oauthState = consumeGcbOAuthState_(state);

  if (!oauthState) {
    logGcbAuthEvent_({
      operation: "LOGIN",
      status: "FAILED",
      startedAt,
      message: "OAuth state validation failed.",
    });

    return buildGcbAuthResultPage({
      type: "error",
      title: "Authentication failed",
      message: "The OAuth request could not be verified.",
    });
  }

  const code = String(e?.parameter?.code || "").trim();

  if (!code) {
    logGcbAuthEvent_({
      operation: "LOGIN",
      status: "FAILED",
      startedAt,
      message: "OAuth authorization code was missing.",
    });
    return buildGcbAuthResultPage({
      type: "error",
      title: "Authentication failed",
      message: "The Google authorization code is missing.",
    });
  }

  try {
    // =====================================================
    // CHECK APPS SCRIPT SERVICE AUTHORIZATION
    // =====================================================

    authStage = "CHECK_APPS_SCRIPT_AUTHORIZATION";

    const authorizationInfo = ScriptApp.getAuthorizationInfo(
      ScriptApp.AuthMode.FULL,
    );

    if (
      authorizationInfo.getAuthorizationStatus() ===
      ScriptApp.AuthorizationStatus.REQUIRED
    ) {
      console.warn("[GCB Auth] Apps Script authorization is required.");

      return buildGcbReauthorizationPage_();
    }

    authStage = "EXCHANGE_GOOGLE_CODE";

    const identity = authenticateGcbGoogleCode_(code);

    authStage = "LOOKUP_AUTHORIZED_USER";

    const authorizedUser = getAuthorizedUserByGoogleIdentity_(
      identity.email,
      identity.sub,
    );

    if (!authorizedUser) {
      logGcbAuthEvent_({
        operation: "LOGIN",
        status: "DENIED",
        email: identity.email,
        startedAt,
        message: "Google identity is not authorized for GCB access.",
      });

      return buildGcbAuthResultPage({
        type: "error",
        title: "Access denied",
        message:
          "Your Google account is not authorized to access Go Crayons GS.",
        note: "Please contact your GCB administrator if you believe you should have access.",
      });
    }

    if (!authorizedUser.enabled) {
      logGcbAuthEvent_({
        operation: "LOGIN",
        status: "DENIED",
        email: authorizedUser.email,
        startedAt,
        message: "GCB account is disabled.",
      });

      return buildGcbAuthResultPage({
        type: "error",
        title: "Account disabled",
        message: "Your GCB account is currently disabled.",
        note: "Please contact your GCB administrator for assistance.",
      });
    }

    authStage = "CREATE_GCB_SESSION";

    const gcbSession = createGcbSession_(authorizedUser);

    authStage = "CREATE_SESSION_HANDOFF";

    const handoffTicket = createGcbSessionHandoff_(gcbSession);

    if (oauthState.popupMode && oauthState.loginAttemptKey) {
      authStage = "PUBLISH_LOGIN_RESULT";

      publishGcbOAuthLoginResult_(oauthState.loginAttemptKey, handoffTicket);
    }

    authStage = "WRITE_LOGIN_SUCCESS_LOG";
    
    logGcbAuthEvent_({
      operation: "LOGIN",
      status: "SUCCESS",
      email: authorizedUser.email,
      startedAt,
      message: "GCB session created successfully.",
    });

    const githubUrl = "https://gcbops.github.io/gcb/";

    const redirectUrl = `${githubUrl}?gcb_auth_ticket=${encodeURIComponent(
      handoffTicket,
    )}`;

    // console.log(
    //   "[GCB Auth] Redirect URL:",
    //   redirectUrl,
    // );

    // return buildGcbAuthResultPage({
    //   type: "success",
    //   title: "Authentication successful",
    //   message:
    //     "Your Google account has been verified. Continue to Go Crayons GS to open the dashboard.",
    //   buttonText: "Continue to Go Crayons GS",
    //   buttonUrl: redirectUrl,
    //   note: "You can close this tab after continuing.",
    // });

    console.log("[GCB Auth] OAuth state diagnostics:", {
      popupMode: oauthState.popupMode,
      openerOrigin: oauthState.openerOrigin,
      hasHandoffTicket: !!handoffTicket,
      ...oauthState.diagnostic,
    });

    return buildGcbAuthResultPage({
      type: "success",
      title: "Authentication successful",

      message: oauthState.popupMode
        ? "Your Google account has been verified. You can now return to your original Go Crayons GS tab."
        : "Your Google account has been verified. Continue to Go Crayons GS to open the dashboard.",

      buttonText: oauthState.popupMode ? "" : "Continue to Go Crayons GS",

      buttonUrl: oauthState.popupMode ? "" : redirectUrl,

      note: oauthState.popupMode
        ? "If this window does not close automatically, please close it manually and return to your original Go Crayons GS tab."
        : "You can close this window after continuing.",

      popupMode: oauthState.popupMode,
      openerOrigin: oauthState.openerOrigin,
      handoffTicket,
    });
  } catch (error) {
    
    const errorMessage = String(error?.message || error || "Unknown error");

    const isMissingAppsScriptPermission =
      /You do not have permission to call/.test(errorMessage) &&
      /Required permissions:/.test(errorMessage);

    if (isMissingAppsScriptPermission) {
      console.warn("[GCB Auth] Missing Apps Script permission detected.");

      try {
        return buildGcbReauthorizationPage_();
      } catch (reauthorizationError) {
        console.error(
          "[GCB Auth] Could not build authorization recovery page:",
          reauthorizationError?.message,
        );
      }
    }

    const errorDetails = [
      `Stage: ${authStage}`,
      `Error: ${errorMessage}`,
      `Name: ${error?.name || "Error"}`,
    ].join(" | ");

    console.error("[GCB Auth] OAuth callback failed.", {
      stage: authStage,
      message: errorMessage,
      name: error?.name,
      stack: error?.stack,
    });

    logGcbAuthEvent_({
      operation: "LOGIN",
      status: "FAILED",
      startedAt,
      message: `OAuth callback failed during ${authStage}.`,
      error: errorDetails,
    });

    return buildGcbAuthResultPage({
      type: "error",
      title: "Authentication failed",
      message:
        "We couldn't complete sign-in. Please try again. If the problem persists, contact your GCB administrator.",
    });
  }
}

// function buildGcbAuthResultPage({
//   type = "error",
//   title = "Authentication failed",
//   message = "",
//   buttonText = "",
//   buttonUrl = "",
//   note = "",
// } = {}) {

function buildGcbAuthResultPage({
  type = "error",
  title = "Authentication failed",
  message = "",
  buttonText = "",
  buttonUrl = "",
  note = "",
  popupMode = false,
  openerOrigin = "",
  handoffTicket = "",
} = {}) {
  const isSuccess = type === "success";

  const icon = isSuccess ? "✓" : "!";

  const iconClass = isSuccess ? "gcb-auth-icon-success" : "gcb-auth-icon-error";

  // const buttonHtml =
  //   buttonUrl && buttonText
  //     ? `
  //       <a
  //         id="gcb-auth-button"
  //         class="gcb-auth-button"
  //         href="${escapeHtml(buttonUrl)}"
  //         target="_blank"
  //         rel="noopener noreferrer"
  //       >
  //         ${escapeHtml(buttonText)}
  //       </a>
  //     `
  //     : "";

  const buttonHtml =
    buttonUrl && buttonText && !(isSuccess && popupMode)
      ? `
      <a
        id="gcb-auth-button"
        class="gcb-auth-button"
        href="${escapeHtml(buttonUrl)}"
        target="_blank"
        rel="noopener noreferrer"
      >
        ${escapeHtml(buttonText)}
      </a>
    `
      : "";

  const noteHtml = note
    ? `
        <div class="gcb-auth-note">
          ${escapeHtml(note)}
        </div>
      `
    : "";

    const openerOriginValid = isValidGcbOAuthOpenerOrigin_(openerOrigin);

    // Always run on successful authentication, even when popupMode is false.
    const popupDiagnosticScript = isSuccess
      ? `
    <script>
      console.log("[GCB Auth] Authentication result:", {
        popupMode: ${JSON.stringify(popupMode)},
        handoffTicketAvailable: ${JSON.stringify(!!handoffTicket)}
      });
    </script>
  `
      : "";

    const popupHandoffScript =
      isSuccess && popupMode === true && openerOriginValid && handoffTicket
        ? `
      <script>
        (function () {
          console.log(
            "[GCB Auth Popup] Authentication successful. Closing popup."
          );

          setTimeout(function () {
            try {
              window.close();
            } catch (error) {
              console.warn(
                "[GCB Auth Popup] Automatic close was blocked.",
                error
              );
            }
          }, 800);
        })();
      </script>
    `
        : "";

  return HtmlService.createHtmlOutput(
    `
    <!DOCTYPE html>
    <html lang="en">

    <head>
      <base target="${popupMode ? "_self" : "_blank"}">

      <meta charset="UTF-8">

      <meta
        name="viewport"
        content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,shrink-to-fit=no"
      >

      <title>Go Crayons GS</title>

      <style>
        html,
        body {
          margin: 0;
          padding: 0;

          width: 100%;
          min-height: 100%;
        }

        body {
          min-height: 100vh;

          display: flex;
          align-items: center;
          justify-content: center;

          padding: 24px;

          box-sizing: border-box;

          font-family:
            -apple-system,
            BlinkMacSystemFont,
            "Segoe UI",
            Roboto,
            Arial,
            sans-serif;

          background:
            linear-gradient(
              180deg,
              #f8fafc 0%,
              #f1f5f9 100%
            );

          color: #212529;
        }

        .gcb-auth-wrapper {
          width: 100%;
          max-width: 440px;
        }

        .gcb-auth-brand {
          margin-bottom: 18px;

          text-align: center;
        }

        .gcb-auth-brand-name {
          margin: 0;

          color: #008B8B;

          font-size: 18px;
          font-weight: 700;

          letter-spacing: -0.2px;
        }

        .gcb-auth-brand-subtitle {
          margin-top: 4px;

          color: #98a2b3;

          font-size: 12px;
        }

        .gcb-auth-result {
          width: 100%;

          padding: 36px 32px 32px;

          box-sizing: border-box;

          text-align: center;

          background: #ffffff;

          border: 1px solid rgba(0, 0, 0, 0.06);

          border-radius: 16px;

          box-shadow:
            0 18px 45px rgba(16, 24, 40, 0.08);
        }

        .gcb-auth-icon {
          width: 52px;
          height: 52px;

          margin: 0 auto 20px;

          display: flex;
          align-items: center;
          justify-content: center;

          border-radius: 50%;

          font-size: 24px;
          font-weight: 700;
        }

        .gcb-auth-icon-success {
          background: #ecfdf3;
          color: #12b76a;
        }

        .gcb-auth-icon-error {
          background: #fef3f2;
          color: #d92d20;
        }

        .gcb-auth-result h1 {
          margin: 0 0 10px;

          color: #101828;

          font-size: 22px;
          font-weight: 700;

          line-height: 1.3;
        }

        .gcb-auth-message {
          margin: 0 auto 24px;

          max-width: 360px;

          color: #667085;

          font-size: 14px;
          line-height: 1.65;
        }

        .gcb-auth-button {
          display: flex;
          align-items: center;
          justify-content: center;

          width: 100%;
          min-height: 48px;

          padding: 0 20px;

          box-sizing: border-box;

          border: 0;
          border-radius: 10px;

          background: #008B8B;
          color: #ffffff;

          font-size: 14px;
          font-weight: 600;

          text-decoration: none;

          cursor: pointer;

          transition:
            background-color 0.15s ease,
            box-shadow 0.15s ease,
            transform 0.15s ease;
        }

        .gcb-auth-button:hover {
          background: #007A7A;

          color: #ffffff;

          box-shadow:
            0 5px 14px rgba(0, 139, 139, 0.20);

          transform: translateY(-1px);
        }

        .gcb-auth-button:active {
          transform: translateY(0);
        }

        .gcb-auth-note {
          margin-top: 18px;
          padding: 12px 14px;

          color: #667085;
          background: #f8fafc;

          border: 1px solid #eaecf0;
          border-radius: 8px;

          font-size: 12px;
          line-height: 1.6;
        }

        .gcb-auth-footer {
          margin-top: 18px;

          text-align: center;

          color: #98a2b3;

          font-size: 11px;
        }

        @media (max-width: 480px) {
          body {
            padding: 16px;
          }

          .gcb-auth-result {
            padding: 30px 22px 26px;
          }

          .gcb-auth-result h1 {
            font-size: 20px;
          }
        }
      </style>
    </head>

    <body>
      <div class="gcb-auth-wrapper">

        <div class="gcb-auth-brand">
          <div class="gcb-auth-brand-name">
            Go Crayons GS
          </div>

          <div class="gcb-auth-brand-subtitle">
            GCB Operations Dashboard
          </div>
        </div>

        <div class="gcb-auth-result">

          <div class="gcb-auth-icon ${iconClass}">
            ${icon}
          </div>

          <h1>
            ${escapeHtml(title)}
          </h1>

          <p class="gcb-auth-message">
            ${escapeHtml(message)}
          </p>

          ${buttonHtml}

          ${noteHtml}

        </div>

        <div class="gcb-auth-footer">
          Go Crayons GS &middot; Secure Authentication
        </div>

      </div>
    ${popupDiagnosticScript}
    ${popupHandoffScript}
    </body>

    </html>
  `,
  )
    .setTitle("Go Crayons GS")
    .addMetaTag(
      "viewport",
      "width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,shrink-to-fit=no",
    )
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function buildGcbReauthorizationPage_() {
  const authInfo = ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL);

  const authorizationUrl = authInfo.getAuthorizationUrl();

  if (!authorizationUrl) {
    return buildGcbAuthResultPage({
      type: "error",
      title: "Authentication failed",
      message:
        "We couldn't generate an authorization link. Please contact your GCB administrator.",
    });
  }

  const escapeHtml = (value) =>
    String(value)
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

  const safeAuthorizationUrl = escapeHtml(authorizationUrl);
  const loginUrl = "https://gcbops.github.io/gcb/";

  return HtmlService.createHtmlOutput(
    `
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <base target="_top">
        <meta name="viewport" content="width=device-width, initial-scale=1">

        <title>GCB - Authorization Required</title>

        <style>
          :root {
            /* Match these to your dashboard's --gc-* tokens */
            --gc-main-color: #0d9488;
            --gc-main-dark: #0f766e;
            --gc-main-subtle: #effaf8;
            --gc-main-border: #ccece7;
            --gc-border-color: #dce3eb;
            --gc-text: #334155;
            --gc-muted: #64748b;
            --gc-faint: #94a3b8;
            --gc-bg: #f8fafc;
            --gc-warning-bg: #fff7e6;
            --gc-warning-border: #fde4b0;
            --gc-warning-text: #a66b00;
          }

          * { box-sizing: border-box; }

          body {
            margin: 0;
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 24px;
            background: var(--gc-bg);
            color: var(--gc-text);
            font-family: system-ui, -apple-system, "Segoe UI", Roboto,
              "Helvetica Neue", Arial, sans-serif;
            -webkit-font-smoothing: antialiased;
          }

          .container {
            width: 100%;
            max-width: 440px;
            padding: 36px 30px 28px;
            background: #fff;
            border: 1px solid var(--gc-border-color);
            border-radius: 12px;
            text-align: center;
            box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08);
          }

          .icon {
            width: 54px;
            height: 54px;
            margin: 0 auto 20px;
            display: grid;
            place-items: center;
            border: 1px solid var(--gc-warning-border);
            border-radius: 50%;
            background: var(--gc-warning-bg);
            color: var(--gc-warning-text);
            font-size: 24px;
            font-weight: 700;
          }

          h2 {
            margin: 0 0 12px;
            color: #1e293b;
            font-size: 1.3rem;
            font-weight: 700;
            letter-spacing: -0.01em;
          }

          p {
            margin: 0 0 18px;
            color: var(--gc-muted);
            font-size: 0.88rem;
            line-height: 1.65;
          }

          .notice {
            margin: 20px 0 22px;
            padding: 12px 14px;
            border: 1px solid var(--gc-main-border);
            border-left: 3px solid var(--gc-main-color);
            border-radius: 8px;
            background: var(--gc-main-subtle);
            color: var(--gc-main-dark);
            font-size: 0.78rem;
            line-height: 1.6;
            text-align: left;
          }

          .button {
            display: block;
            width: 100%;
            padding: 12px 18px;
            margin-top: 10px;
            border: 1px solid var(--gc-main-color);
            border-radius: 10px;
            background: var(--gc-main-color);
            color: #fff;
            font-size: 0.88rem;
            font-weight: 600;
            text-decoration: none;
            transition:
              background-color 0.18s ease,
              border-color 0.18s ease,
              box-shadow 0.18s ease,
              transform 0.18s ease;
          }

          .button:hover {
            background: var(--gc-main-dark);
            border-color: var(--gc-main-dark);
            box-shadow: 0 4px 12px rgba(13, 148, 136, 0.25);
            transform: translateY(-1px);
          }

          .button:active {
            transform: none;
            box-shadow: none;
          }

          .button:focus-visible {
            outline: 0;
            box-shadow: 0 0 0 3px rgba(13, 148, 136, 0.25);
          }

          .button.secondary {
            background: #fff;
            border-color: var(--gc-border-color);
            color: var(--gc-text);
          }

          .button.secondary:hover {
            background: var(--gc-main-subtle);
            border-color: var(--gc-main-color);
            color: var(--gc-main-dark);
            box-shadow: none;
          }

          .footer {
            margin-top: 26px;
            padding-top: 16px;
            border-top: 1px solid #eef2f6;
            color: var(--gc-faint);
            font-size: 0.72rem;
          }

          @media (prefers-reduced-motion: reduce) {
            .button { transition: none; }
            .button:hover { transform: none; }
          }
        </style>
      </head>

      <body>
        <main class="container">
          <div class="icon" aria-hidden="true">!</div>

          <h2>Authorization Required</h2>

          <p>
            GCB needs additional Google permissions to continue.
            The deployment owner's authorization must be renewed
            before sign-in can proceed.
          </p>

          <div class="notice">
            <strong>Important:</strong> Only the Google account
            that deploys the GCB web app should authorize these
            permissions. Authorizing another account will not
            resolve this issue.
          </div>

          <a
            class="button"
            href="${safeAuthorizationUrl}"
            target="_blank"
            rel="noopener noreferrer"
          >
            Authorize GCB
          </a>

          <a
            class="button secondary"
            href="${loginUrl}"
            target="_top"
          >
            Return to GCB sign-in
          </a>

          <div class="footer">
            Go Crayons GS · GCB Operations Dashboard
          </div>
        </main>
      </body>
    </html>
  `,
  ).setTitle("GCB - Authorization Required");
}

function getAuthorizedUserByGoogleIdentity_(googleEmail, googleSub) {
  const normalizedEmail = String(googleEmail || "")
    .trim()
    .toLowerCase();

  const normalizedSub = String(googleSub || "").trim();

  if (!normalizedEmail || !normalizedSub) {
    return null;
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(10000)) {
    throw new Error(
      "Authorization registry is busy. Please try signing in again.",
    );
  }

  try {
    const sheet = getAuthorizedUsersSheet_();
    const values = sheet.getDataRange().getValues();

    if (values.length < 2) {
      return null;
    }

    const headers = values[0];

    const emailIndex = headers.indexOf("Email");
    const subIndex = headers.indexOf("Google Sub");
    const enabledIndex = headers.indexOf("Enabled");
    const roleIndex = headers.indexOf("Role");
    const capabilitiesIndex = headers.indexOf("Capabilities");
    const notesIndex = headers.indexOf("Notes");

    if (
      emailIndex === -1 ||
      subIndex === -1 ||
      enabledIndex === -1 ||
      roleIndex === -1 ||
      capabilitiesIndex === -1
    ) {
      throw new Error("AUTHORIZED_USERS is missing required columns.");
    }

    const seenEmails = new Set();
    const seenSubs = new Set();
    let matchedRow = -1;

    // Validate uniqueness throughout the registry.
    for (let i = 1; i < values.length; i++) {
      const row = values[i];

      const rowEmail = String(row[emailIndex] || "")
        .trim()
        .toLowerCase();

      const rowSub = String(row[subIndex] || "").trim();

      if (rowEmail) {
        if (seenEmails.has(rowEmail)) {
          throw new Error(`Duplicate email in AUTHORIZED_USERS: ${rowEmail}`);
        }

        seenEmails.add(rowEmail);
      }

      if (rowSub) {
        if (seenSubs.has(rowSub)) {
          throw new Error("Duplicate Google Sub found in AUTHORIZED_USERS.");
        }

        seenSubs.add(rowSub);
      }

      if (rowEmail === normalizedEmail) {
        matchedRow = i;
      }
    }

    if (matchedRow === -1) {
      return null;
    }

    const row = values[matchedRow];
    const rowSub = String(row[subIndex] || "").trim();

    // Never replace an existing Google identity binding.
    if (rowSub && rowSub !== normalizedSub) {
      return null;
    }

    // A Google identity must not already belong to another account.
    const boundRow = values.findIndex(
      (candidate, index) =>
        index !== matchedRow &&
        String(candidate[subIndex] || "").trim() === normalizedSub,
    );

    if (boundRow !== -1) {
      throw new Error(
        "This Google identity is already bound to another account.",
      );
    }

    const enabled =
      String(row[enabledIndex] || "")
        .trim()
        .toLowerCase() === "true";

    // Only enabled accounts may establish their initial identity binding.
    if (!rowSub) {
      if (!enabled) {
        return {
          email: normalizedEmail,
          googleSub: normalizedSub,
          enabled: false,
          role: String(row[roleIndex] || "").trim(),
          capabilities: String(row[capabilitiesIndex] || "").trim(),
          notes: notesIndex !== -1 ? String(row[notesIndex] || "").trim() : "",
        };
      }

      sheet.getRange(matchedRow + 1, subIndex + 1).setValue(normalizedSub);
    }

    return {
      email: normalizedEmail,
      googleSub: normalizedSub,
      enabled,
      role: String(row[roleIndex] || "").trim(),
      capabilities: String(row[capabilitiesIndex] || "").trim(),
      notes: notesIndex !== -1 ? String(row[notesIndex] || "").trim() : "",
    };
  } finally {
    lock.releaseLock();
  }
}

function getAuthorizedUserByGoogleSub_(googleSub) {
  const sheet = getAuthorizedUsersSheet_();

  if (!sheet) {
    throw new Error("AUTHORIZED_USERS sheet was not found.");
  }

  const values = sheet.getDataRange().getValues();

  if (values.length < 2) {
    return null;
  }

  const headers = values[0];

  const emailIndex = headers.indexOf("Email");
  const subIndex = headers.indexOf("Google Sub");
  const enabledIndex = headers.indexOf("Enabled");
  const roleIndex = headers.indexOf("Role");
  const capabilitiesIndex = headers.indexOf("Capabilities");
  const notesIndex = headers.indexOf("Notes");

  if (
    emailIndex === -1 ||
    subIndex === -1 ||
    enabledIndex === -1 ||
    roleIndex === -1 ||
    capabilitiesIndex === -1
  ) {
    throw new Error("AUTHORIZED_USERS is missing required columns.");
  }

  for (let i = 1; i < values.length; i++) {
    const row = values[i];

    const rowSub = String(row[subIndex] || "").trim();

    if (!rowSub || rowSub !== googleSub) {
      continue;
    }

    return {
      email: String(row[emailIndex] || "").trim(),
      googleSub: rowSub,
      enabled:
        String(row[enabledIndex] || "")
          .trim()
          .toLowerCase() === "true",
      role: String(row[roleIndex] || "").trim(),
      capabilities: String(row[capabilitiesIndex] || "").trim(),
      notes: String(row[notesIndex] || "").trim(),
    };
  }

  return null;
}

function getAuthorizedUsersSheet_() {
  const spreadsheetId = PropertiesService.getScriptProperties().getProperty(
    "MANAGER_REGISTRY_SPREADSHEET_ID",
  );

  if (!spreadsheetId) {
    throw new Error("MANAGER_REGISTRY_SPREADSHEET_ID is not configured.");
  }

  const spreadsheet = openSpreadsheetById(spreadsheetId);
  const sheet = spreadsheet.getSheetByName("AUTHORIZED_USERS");

  if (!sheet) {
    throw new Error(
      'Sheet "AUTHORIZED_USERS" was not found in the central registry.',
    );
  }

  return sheet;
}

function getSessionCapabilities(session) {
  if (!session) {
    return [];
  }

  if (session.capabilities === "*") {
    return ["*"];
  }

  return String(session.capabilities || "")
    .split(",")
    .map((capability) => capability.trim())
    .filter(Boolean);
}

function getCurrentGcbUser(sessionId, signature) {
  const session = requireAuthenticatedUser(sessionId, signature);

  return {
    googleSub: session.googleSub,
    email: session.email,
    role: session.role,
    capabilities: getSessionCapabilities(session),
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
  };
}

function createGcbSession_(authorizedUser) {
  if (!authorizedUser?.googleSub || !authorizedUser?.email) {
    throw new Error("A valid authorized user is required.");
  }

  const props = PropertiesService.getScriptProperties();
  const sessionSecret = props.getProperty("GCB_SESSION_SECRET");

  if (!sessionSecret) {
    throw new Error("GCB_SESSION_SECRET is not configured.");
  }

  // Remove a limited number of expired records before creating a session.
  cleanupExpiredGcbSessions_(20);

  const createdAt = Date.now();

  const sessionPayload = {
    sessionId: Utilities.getUuid() + "-" + Utilities.getUuid(),
    googleSub: authorizedUser.googleSub,
    email: authorizedUser.email,
    role: authorizedUser.role,
    capabilities: authorizedUser.capabilities,
    createdAt,
    expiresAt: createdAt + GCB_SESSION_LIFETIME_MS,
  };

  const signature = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(
      JSON.stringify(sessionPayload),
      sessionSecret,
    ),
  );

  const session = {
    ...sessionPayload,
    signature,
  };

  props.setProperty(
    `${GCB_SESSION_PROPERTY_PREFIX}${session.sessionId}`,
    JSON.stringify(session),
  );

  return session;
}

/**
 * Permanently revokes all active sessions belonging to a Google identity.
 *
 * Uses the existing session property prefix.
 */
function revokeGcbSessionsForGoogleSub_(googleSub) {
  const normalizedSub = String(googleSub || "").trim();

  if (!normalizedSub) {
    return 0;
  }

  const props = PropertiesService.getScriptProperties();
  const properties = props.getProperties();

  let revokedCount = 0;

  Object.entries(properties).forEach(([key, value]) => {
    if (!key.startsWith(GCB_SESSION_PROPERTY_PREFIX)) {
      return;
    }

    try {
      const session = JSON.parse(value);

      if (
        session &&
        String(session.googleSub || "").trim() === normalizedSub
      ) {
        props.deleteProperty(key);
        revokedCount++;
      }
    } catch (error) {
      // Ignore malformed session records.
    }
  });

  return revokedCount;
}

function validateGcbSession_(sessionId, signature) {
  if (
    typeof sessionId !== "string" ||
    !sessionId ||
    typeof signature !== "string" ||
    !signature
  ) {
    return null;
  }

  const props = PropertiesService.getScriptProperties();
  const propertyKey = `${GCB_SESSION_PROPERTY_PREFIX}${sessionId}`;
  const storedSession = props.getProperty(propertyKey);

  if (!storedSession) {
    return null;
  }

  let session;

  try {
    session = JSON.parse(storedSession);
  } catch (error) {
    console.warn("[Auth] Invalid stored session record.");
    props.deleteProperty(propertyKey);
    return null;
  }

  if (
    !session ||
    session.sessionId !== sessionId ||
    typeof session.googleSub !== "string" ||
    !session.googleSub ||
    typeof session.email !== "string" ||
    !session.email ||
    typeof session.signature !== "string" ||
    !session.signature ||
    !Number.isFinite(session.createdAt) ||
    !Number.isFinite(session.expiresAt)
  ) {
    return null;
  }

  const now = Date.now();

  if (
    session.createdAt > now ||
    session.expiresAt !== session.createdAt + GCB_SESSION_LIFETIME_MS ||
    now >= session.expiresAt
  ) {
    props.deleteProperty(propertyKey);
    return null;
  }

  const sessionSecret = props.getProperty("GCB_SESSION_SECRET");

  if (!sessionSecret) {
    throw new Error("GCB_SESSION_SECRET is not configured.");
  }

  const sessionPayload = {
    sessionId: session.sessionId,
    googleSub: session.googleSub,
    email: session.email,
    role: session.role,
    capabilities: session.capabilities,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
  };

  const expectedSignature = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(
      JSON.stringify(sessionPayload),
      sessionSecret,
    ),
  );

  if (
    signature !== expectedSignature ||
    session.signature !== expectedSignature
  ) {
    console.warn("[Auth] Session signature validation failed.");
    return null;
  }

  const authorizedUser = getAuthorizedUserByGoogleSub_(session.googleSub);

  if (!authorizedUser || !authorizedUser.enabled) {
    return null;
  }

  return {
    sessionId: session.sessionId,
    googleSub: session.googleSub,
    email: authorizedUser.email,
    role: authorizedUser.role,
    capabilities: authorizedUser.capabilities,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
  };
}

// function isValidGcbOAuthOpenerOrigin_(origin) {
//   const value = String(origin || "").trim();

//   if (!value) {
//     return false;
//   }

//   try {
//     const url = new URL(value);

//     if (url.protocol !== "https:" || url.origin !== value) {
//       return false;
//     }

//     const hostname = url.hostname.toLowerCase();

//     return (
//       hostname === "script.google.com" ||
//       hostname.endsWith("-script.googleusercontent.com")
//     );
//   } catch (error) {
//     return false;
//   }
// }

function isValidGcbOAuthOpenerOrigin_(origin) {
  const value = String(origin || "").trim();

  if (!value) {
    return false;
  }

  // Accept only the exact HTTPS origins used by the GCB iframe.
  // No paths, query strings, ports, or trailing slashes.
  const validOriginPattern =
    /^https:\/\/(?:script\.google\.com|[a-z0-9-]+-script\.googleusercontent\.com)$/i;

  return validOriginPattern.test(value);
}

function cleanupExpiredGcbSessions_(maxDeletes = 20) {
  const props = PropertiesService.getScriptProperties();
  const allProperties = props.getProperties();
  const now = Date.now();

  let deleted = 0;

  for (const [key, value] of Object.entries(allProperties)) {
    if (deleted >= maxDeletes || !key.startsWith(GCB_SESSION_PROPERTY_PREFIX)) {
      continue;
    }

    let session;

    try {
      session = JSON.parse(value);
    } catch (error) {
      props.deleteProperty(key);
      deleted++;
      continue;
    }

    if (
      !session ||
      !Number.isFinite(session.createdAt) ||
      !Number.isFinite(session.expiresAt) ||
      session.createdAt > now ||
      session.expiresAt !== session.createdAt + GCB_SESSION_LIFETIME_MS ||
      now >= session.expiresAt
    ) {
      props.deleteProperty(key);
      deleted++;
    }
  }

  return deleted;
}

// function createGcbOAuthState_() {
//   const state = Utilities.getUuid() + "-" + Utilities.getUuid();

//   const cacheKey = `gcb_oauth_state_${state}`;

//   CacheService.getScriptCache().put(
//     cacheKey,
//     JSON.stringify({
//       state,
//       createdAt: Date.now(),
//     }),
//     600, // 10 minutes
//   );

//   return state;
// }

function createGcbOAuthState_(openerOrigin = "", loginAttemptKey = "") {
  const state = Utilities.getUuid() + "-" + Utilities.getUuid();

  const originValid = isValidGcbOAuthOpenerOrigin_(openerOrigin);
  const popupMode = originValid;

  // Only popup login attempts need a polling key.
  const normalizedAttemptKey = String(loginAttemptKey || "").trim();
  const validAttemptKey = /^[A-Za-z0-9_-]{43}$/.test(normalizedAttemptKey);

  if (popupMode && !validAttemptKey) {
    throw new Error(
      "A valid login-attempt key is required for popup authentication.",
    );
  }

  const cacheKey = `gcb_oauth_state_${state}`;

  const stateData = {
    state,
    createdAt: Date.now(),
    popupMode,
    openerOrigin: popupMode ? openerOrigin : "",
    loginAttemptKey: popupMode ? normalizedAttemptKey : "",
  };

  CacheService.getScriptCache().put(cacheKey, JSON.stringify(stateData), 600);

  return state;
}

// function createGcbLoginUrl() {
//   const props = PropertiesService.getScriptProperties();

//   const clientId = props.getProperty("GCB_OAUTH_CLIENT_ID");

//   if (!clientId) {
//     throw new Error("GCB_OAUTH_CLIENT_ID is not configured.");
//   }

//   const redirectUri =
//     "https://script.google.com/macros/s/AKfycbwdipuZqlldoU7utdQ6gAK0XLsog96TMCg02MUYvNz8ix6LWsOt-cqX5R5YCvsQ4OnT/exec";

//   const state = createGcbOAuthState_();

//   const params = {
//     client_id: clientId,
//     redirect_uri: redirectUri,
//     response_type: "code",
//     scope: "openid email profile",
//     state,
//     prompt: "select_account",
//   };

//   const query = Object.entries(params)
//     .map(
//       ([key, value]) =>
//         `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
//     )
//     .join("&");

//   const url = `https://accounts.google.com/o/oauth2/v2/auth?${query}`;

//   // Logger.log("[GCB Auth] Login URL: %s", url);

//   return url;
// }

function consumeGcbOAuthState_(state) {
  if (!state) {
    return null;
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(5000)) {
    return null;
  }

  try {
    const cache = CacheService.getScriptCache();
    const cacheKey = `gcb_oauth_state_${state}`;
    const cachedState = cache.get(cacheKey);

    if (!cachedState) {
      return null;
    }

    console.log("[GCB OAuth] State retrieval:", {
      stateProvided: !!state,
      cacheEntryFound: !!cachedState,
    });

    Logger.log(
      "[GCB OAuth] State retrieval: " +
        JSON.stringify({
          stateProvided: !!state,
          cacheEntryFound: !!cachedState,
        }),
    );

    let data;

    try {
      data = JSON.parse(cachedState);
    } catch (error) {
      cache.remove(cacheKey);
      return null;
    }

    if (!data || data.state !== state || !Number.isFinite(data.createdAt)) {
      cache.remove(cacheKey);
      return null;
    }

    const STATE_LIFETIME = 10 * 60 * 1000;
    const age = Date.now() - data.createdAt;

    if (age < 0 || age > STATE_LIFETIME) {
      cache.remove(cacheKey);
      return null;
    }

    // Consume before returning metadata.
    cache.remove(cacheKey);

    const storedOriginValid = isValidGcbOAuthOpenerOrigin_(data.openerOrigin);

    const popupMode = data.popupMode === true && storedOriginValid;

    const loginAttemptKey = popupMode
      ? String(data.loginAttemptKey || "").trim()
      : "";

    if (popupMode && !/^[A-Za-z0-9_-]{43}$/.test(loginAttemptKey)) {
      return null;
    }

    return {
      popupMode,
      openerOrigin: popupMode ? data.openerOrigin : "",
      loginAttemptKey,
    };
  } finally {
    lock.releaseLock();
  }
}

// function createGcbLoginUrl(openerOrigin = "") {
//   const props = PropertiesService.getScriptProperties();

//   const clientId = props.getProperty("GCB_OAUTH_CLIENT_ID");

//   if (!clientId) {
//     throw new Error("GCB_OAUTH_CLIENT_ID is not configured.");
//   }

//   const redirectUri =
//     "https://script.google.com/macros/s/AKfycbwdipuZqlldoU7utdQ6gAK0XLsog96TMCg02MUYvNz8ix6LWsOt-cqX5R5YCvsQ4OnT/exec";

//   const state = createGcbOAuthState_(openerOrigin);

//   const params = {
//     client_id: clientId,
//     redirect_uri: redirectUri,
//     response_type: "code",
//     scope: "openid email profile",
//     state,
//     prompt: "select_account",
//   };

//   const query = Object.entries(params)
//     .map(
//       ([key, value]) =>
//         `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
//     )
//     .join("&");

//   return `https://accounts.google.com/o/oauth2/v2/auth?${query}`;
// }

function createGcbLoginUrl(openerOrigin = "", loginAttemptKey = "") {
  const props = PropertiesService.getScriptProperties();
  const clientId = props.getProperty("GCB_OAUTH_CLIENT_ID");

  if (!clientId) {
    throw new Error("GCB_OAUTH_CLIENT_ID is not configured.");
  }

  const redirectUri =
    "https://script.google.com/macros/s/AKfycbwdipuZqlldoU7utdQ6gAK0XLsog96TMCg02MUYvNz8ix6LWsOt-cqX5R5YCvsQ4OnT/exec";

  const state = createGcbOAuthState_(openerOrigin, loginAttemptKey);

  const params = {
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  };

  const query = Object.entries(params)
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
    )
    .join("&");

  return `https://accounts.google.com/o/oauth2/v2/auth?${query}`;
}

function createGcbSessionHandoff_(session) {
  if (!session?.sessionId || !session?.signature) {
    throw new Error("A valid GCB session is required for handoff.");
  }

  const ticket = Utilities.getUuid() + "-" + Utilities.getUuid();

  const cacheKey = `gcb_handoff_${ticket}`;

  const handoff = {
    ticket,
    sessionId: session.sessionId,
    signature: session.signature,
    createdAt: Date.now(),
  };

  CacheService.getScriptCache().put(cacheKey, JSON.stringify(handoff), 120);

  return ticket;
}

function requireAuthenticatedUser(sessionId, signature) {
  const session = validateGcbSession_(sessionId, signature);

  if (!session) {
    throw new Error("Authentication required.");
  }

  return session;
}

function requireRole(sessionId, signature, requiredRole) {
  const session = requireAuthenticatedUser(sessionId, signature);

  if (!requiredRole || session.role !== requiredRole) {
    throw new Error("Insufficient permissions.");
  }

  return session;
}

function requireCapability(sessionId, signature, requiredCapability) {
  const session = requireAuthenticatedUser(sessionId, signature);

  if (!requiredCapability) {
    throw new Error("Capability is required.");
  }

  const capabilities = getSessionCapabilities(session);

  if (capabilities.includes("*") || capabilities.includes(requiredCapability)) {
    return session;
  }

  throw new Error("Insufficient permissions.");
}

function requireAnyCapability(sessionId, signature, requiredCapabilities) {
  const session = requireAuthenticatedUser(sessionId, signature);

  if (
    !Array.isArray(requiredCapabilities) ||
    requiredCapabilities.length === 0
  ) {
    throw new Error("At least one capability is required.");
  }

  const capabilities = getSessionCapabilities(session);

  if (capabilities.includes("*")) {
    return session;
  }

  const hasCapability = requiredCapabilities.some((capability) =>
    capabilities.includes(capability),
  );

  if (!hasCapability) {
    throw new Error("Insufficient permissions.");
  }

  return session;
}

function requireAllCapabilities(sessionId, signature, requiredCapabilities) {
  const session = requireAuthenticatedUser(sessionId, signature);

  if (
    !Array.isArray(requiredCapabilities) ||
    requiredCapabilities.length === 0
  ) {
    throw new Error("At least one capability is required.");
  }

  const capabilities = getSessionCapabilities(session);

  if (capabilities.includes("*")) {
    return session;
  }

  const hasAllCapabilities = requiredCapabilities.every((capability) =>
    capabilities.includes(capability),
  );

  if (!hasAllCapabilities) {
    throw new Error("Insufficient permissions.");
  }

  return session;
}

// function validateGcbOAuthState_(state) {
//   if (!state) {
//     return false;
//   }

//   const lock = LockService.getScriptLock();

//   if (!lock.tryLock(5000)) {
//     return false;
//   }

//   try {
//     const cache = CacheService.getScriptCache();

//     const cacheKey = `gcb_oauth_state_${state}`;

//     const cachedState = cache.get(cacheKey);

//     if (!cachedState) {
//       return false;
//     }

//     let data;

//     try {
//       data = JSON.parse(cachedState);
//     } catch (error) {
//       cache.remove(cacheKey);
//       return false;
//     }

//     if (!data || data.state !== state || !Number.isFinite(data.createdAt)) {
//       cache.remove(cacheKey);
//       return false;
//     }

//     const STATE_LIFETIME = 10 * 60 * 1000;
//     const age = Date.now() - data.createdAt;

//     if (age < 0 || age > STATE_LIFETIME) {
//       cache.remove(cacheKey);
//       return false;
//     }

//     // Consume the state so it cannot be reused.
//     cache.remove(cacheKey);

//     return true;
//   } finally {
//     lock.releaseLock();
//   }
// }

function validateGcbOAuthState_(state) {
  return consumeGcbOAuthState_(state) !== null;
}

function authenticateGcbGoogleCode_(code) {
  if (!code) {
    throw new Error("Google authorization code is missing.");
  }

  const props = PropertiesService.getScriptProperties();

  const clientId = props.getProperty("GCB_OAUTH_CLIENT_ID");

  const clientSecret = props.getProperty("GCB_OAUTH_CLIENT_SECRET");

  const redirectUri =
    "https://script.google.com/macros/s/AKfycbwdipuZqlldoU7utdQ6gAK0XLsog96TMCg02MUYvNz8ix6LWsOt-cqX5R5YCvsQ4OnT/exec";

  if (!clientId || !clientSecret) {
    throw new Error("GCB OAuth client credentials are missing.");
  }

  const response = UrlFetchApp.fetch("https://oauth2.googleapis.com/token", {
    method: "post",
    payload: {
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    },
    muteHttpExceptions: true,
  });

  const status = response.getResponseCode();

  const body = response.getContentText();

  Logger.log("[GCB Auth] Token response status: %s", status);

  if (status < 200 || status >= 300) {
    let oauthError = {};

    try {
      oauthError = JSON.parse(body);
    } catch (error) {
      // Keep the response details unavailable.
    }

    throw new Error(
      `OAuth token exchange failed. ` +
        `HTTP ${status}. ` +
        `Google error: ${oauthError.error || "unknown"}. ` +
        `Description: ${oauthError.error_description || "Not provided"}.`,
    );
  }

  let tokenData;

  try {
    tokenData = JSON.parse(body);
  } catch (error) {
    throw new Error("Google returned an invalid token response.");
  }

  const idToken = tokenData.id_token;

  if (!idToken) {
    throw new Error("Google did not return an ID token.");
  }

  const verifyResponse = UrlFetchApp.fetch(
    "https://oauth2.googleapis.com/tokeninfo",
    {
      method: "get",
      payload: {
        id_token: idToken,
      },
      muteHttpExceptions: true,
    },
  );

  const verifyStatus = verifyResponse.getResponseCode();

  const verifyBody = verifyResponse.getContentText();

  Logger.log("[GCB Auth] Identity verification status: %s", verifyStatus);

  if (verifyStatus < 200 || verifyStatus >= 300) {
    throw new Error("Google ID token verification failed.");
  }

  let identity;

  try {
    identity = JSON.parse(verifyBody);
  } catch (error) {
    throw new Error("Google returned an invalid identity response.");
  }

  if (identity.aud !== clientId) {
    throw new Error(
      "Google ID token audience does not match the GCB OAuth client.",
    );
  }

  if (
    identity.iss !== "https://accounts.google.com" &&
    identity.iss !== "accounts.google.com"
  ) {
    throw new Error("Google ID token issuer is invalid.");
  }

  const expiresAt = Number(identity.exp);

  if (!Number.isFinite(expiresAt)) {
    throw new Error("Google ID token expiration is missing.");
  }

  if (expiresAt <= Math.floor(Date.now() / 1000)) {
    throw new Error("Google ID token has expired.");
  }

  if (!identity.sub) {
    throw new Error("Google ID token subject is missing.");
  }

  if (!identity.email) {
    throw new Error("Google ID token email is missing.");
  }

  if (String(identity.email_verified).toLowerCase() !== "true") {
    throw new Error("Google email verification is required.");
  }

  return identity;
}

function exchangeGcbSessionHandoff(ticket) {
  const normalizedTicket = String(ticket || "").trim();

  if (!normalizedTicket) {
    throw new Error("Authentication handoff ticket is required.");
  }

  let handoff;

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(5000)) {
    throw new Error("Authentication service is busy. Please try again.");
  }

  try {
    const cache = CacheService.getScriptCache();
    const cacheKey = `gcb_handoff_${normalizedTicket}`;
    const cached = cache.get(cacheKey);

    if (!cached) {
      throw new Error("Authentication handoff ticket is invalid or expired.");
    }

    try {
      handoff = JSON.parse(cached);
    } catch (error) {
      cache.remove(cacheKey);
      throw new Error("Authentication handoff data is invalid.");
    }

    if (
      !handoff ||
      handoff.ticket !== normalizedTicket ||
      typeof handoff.sessionId !== "string" ||
      !handoff.sessionId ||
      typeof handoff.signature !== "string" ||
      !handoff.signature
    ) {
      cache.remove(cacheKey);
      throw new Error("Authentication handoff ticket is invalid.");
    }

    const HANDOFF_LIFETIME = 2 * 60 * 1000;
    const age = Date.now() - handoff.createdAt;

    if (
      !Number.isFinite(handoff.createdAt) ||
      age < 0 ||
      age > HANDOFF_LIFETIME
    ) {
      cache.remove(cacheKey);
      throw new Error("Authentication handoff ticket has expired.");
    }

    // Consume the ticket while holding the lock.
    cache.remove(cacheKey);
  } finally {
    lock.releaseLock();
  }

  // Validate the session after releasing the lock.
  const session = requireAuthenticatedUser(
    handoff.sessionId,
    handoff.signature,
  );

  return {
    sessionId: session.sessionId,
    signature: handoff.signature,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
  };
}

/**
 * Creates a non-reversible cache key for a login-attempt secret.
 * The original secret is never used directly as a cache key.
 */
function getGcbOAuthLoginAttemptHash_(loginAttemptKey) {
  const key = String(loginAttemptKey || "").trim();

  // 32 random bytes encoded as unpadded base64url = 43 characters.
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) {
    throw new Error("Invalid authentication attempt.");
  }

  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    key,
    Utilities.Charset.UTF_8,
  );

  return Utilities.base64EncodeWebSafe(digest).replace(/=+$/, "");
}

/**
 * Publishes the one-time handoff ticket for the original login tab.
 * Called by the OAuth callback after creating the GCB session.
 */
function publishGcbOAuthLoginResult_(
  loginAttemptKey,
  handoffTicket,
) {
  const attemptHash =
    getGcbOAuthLoginAttemptHash_(loginAttemptKey);

  const ticket = String(handoffTicket || "").trim();

  if (!ticket) {
    throw new Error("Authentication handoff ticket is required.");
  }

  const cache = CacheService.getScriptCache();
  const cacheKey = `gcb_oauth_login_result_${attemptHash}`;
  const lock = LockService.getScriptLock();

  if (!lock.tryLock(5000)) {
    throw new Error("Authentication service is busy.");
  }

  try {
    // Never overwrite an existing result for the same attempt.
    if (cache.get(cacheKey)) {
      throw new Error("Authentication result already exists.");
    }

    cache.put(
      cacheKey,
      JSON.stringify({
        ticket,
        createdAt: Date.now(),
      }),
      120,
    );
  } finally {
    lock.releaseLock();
  }

  return true;
}

/**
 * Retrieves and consumes the completed OAuth result.
 * The ticket is returned only once.
 */
function getGcbOAuthLoginResult(loginAttemptKey) {
  const attemptHash =
    getGcbOAuthLoginAttemptHash_(loginAttemptKey);

  const cache = CacheService.getScriptCache();
  const resultKey = `gcb_oauth_login_result_${attemptHash}`;
  const pollKey = `gcb_oauth_login_poll_${attemptHash}`;

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(5000)) {
    throw new Error("Authentication service is busy. Please try again.");
  }

  try {
    // Limit polling to approximately one request per second per attempt.
    const lastPoll = Number(cache.get(pollKey) || 0);
    const now = Date.now();

    if (lastPoll && now - lastPoll < 1000) {
      return { status: "pending" };
    }

    cache.put(pollKey, String(now), 120);

    const cached = cache.get(resultKey);

    if (!cached) {
      return { status: "pending" };
    }

    let result;

    try {
      result = JSON.parse(cached);
    } catch (error) {
      cache.remove(resultKey);
      throw new Error("Authentication result is invalid.");
    }

    if (
      !result ||
      typeof result.ticket !== "string" ||
      !result.ticket ||
      !Number.isFinite(result.createdAt) ||
      now - result.createdAt < 0 ||
      now - result.createdAt > 120000
    ) {
      cache.remove(resultKey);
      throw new Error("Authentication result is invalid or expired.");
    }

    // Consume before returning the ticket.
    cache.remove(resultKey);

    return {
      status: "success",
      ticket: result.ticket,
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Hashes a login-attempt key before using it as a cache-key component.
 * The original key is never written to the result cache key.
 */
function hashGcbLoginAttemptKey_(loginAttemptKey) {
  const key = String(loginAttemptKey || "").trim();

  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) {
    throw new Error("Invalid login-attempt key.");
  }

  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    key,
    Utilities.Charset.UTF_8,
  );

  return Utilities.base64EncodeWebSafe(digest).replace(/=+$/, "");
}

/**
 * Publishes the existing one-time handoff ticket for the original tab.
 */
function publishGcbOAuthLoginResult_(loginAttemptKey, ticket) {
  const keyHash = hashGcbLoginAttemptKey_(loginAttemptKey);
  const normalizedTicket = String(ticket || "").trim();

  if (!normalizedTicket) {
    throw new Error("A valid handoff ticket is required.");
  }

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(5000)) {
    throw new Error("Authentication service is busy.");
  }

  try {
    const cache = CacheService.getScriptCache();
    const cacheKey = `gcb_oauth_login_result_${keyHash}`;

    // Do not overwrite an existing result for the same attempt.
    if (cache.get(cacheKey)) {
      throw new Error("A login result already exists for this attempt.");
    }

    cache.put(
      cacheKey,
      JSON.stringify({
        ticket: normalizedTicket,
        createdAt: Date.now(),
      }),
      120,
    );
  } finally {
    lock.releaseLock();
  }
}

/**
 * Retrieves and consumes the result exactly once.
 * Called by the original iframe while waiting for popup authentication.
 */
function getGcbOAuthLoginResult(loginAttemptKey) {
  const keyHash = hashGcbLoginAttemptKey_(loginAttemptKey);
  const cacheKey = `gcb_oauth_login_result_${keyHash}`;

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(5000)) {
    return { status: "pending" };
  }

  try {
    const cache = CacheService.getScriptCache();
    const cached = cache.get(cacheKey);

    if (!cached) {
      return { status: "pending" };
    }

    let result;

    try {
      result = JSON.parse(cached);
    } catch (error) {
      cache.remove(cacheKey);
      return { status: "invalid" };
    }

    const age = Date.now() - Number(result?.createdAt);

    if (
      !result ||
      typeof result.ticket !== "string" ||
      !result.ticket ||
      !Number.isFinite(result.createdAt) ||
      age < 0 ||
      age > 120 * 1000
    ) {
      cache.remove(cacheKey);
      return { status: "expired" };
    }

    // Consume before returning the ticket.
    cache.remove(cacheKey);

    return {
      status: "success",
      ticket: result.ticket,
    };
  } finally {
    lock.releaseLock();
  }
}

function logoutGcbSession(sessionId, signature) {
  const startedAt = Date.now();

  const session = requireAuthenticatedUser(sessionId, signature);

  try {
    PropertiesService.getScriptProperties().deleteProperty(
      `${GCB_SESSION_PROPERTY_PREFIX}${session.sessionId}`,
    );

    logGcbAuthEvent_({
      operation: "LOGOUT",
      status: "SUCCESS",
      email: session.email,
      startedAt,
      message: "GCB session invalidated successfully.",
    });

    return true;
  } catch (error) {
    logGcbAuthEvent_({
      operation: "LOGOUT",
      status: "FAILED",
      email: session.email,
      startedAt,
      message: "Failed to invalidate GCB session.",
      error: error?.message || "Unknown logout error",
    });

    throw error;
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function logGcbAuthEvent_({
  operation,
  status,
  email = "",
  startedAt = Date.now(),
  message = "",
  error = "",
} = {}) {
  try {
    const completedAt = Date.now();

    recordGcbOperationLog_({
      category: "AUTH",
      operation,
      status,
      trigger: "OAUTH",

      startedAt,
      completedAt,
      durationMs: Math.max(0, completedAt - startedAt),

      target: email || "Unknown user",
      message,
      error: String(error || "").slice(0, 500),
    });
  } catch (logError) {
    console.error(
      "[GCB Auth] Failed to record authentication event:",
      logError?.message || "Unknown logging error",
    );
  }
}

/**
 * Authorize Google Slides access.
 *
 * Run manually once after adding this function.
 */
function authorizeSlidesAccess() {
  const startedAt = Date.now();
  let presentation = null;

  try {
    Logger.log("[AUTH][SLIDES] Starting authorization...");

    presentation = SlidesApp.create(
      "__GCB_SLIDES_AUTH_TEST__" + Date.now(),
    );

    Logger.log("[AUTH][SLIDES] Slides authorization successful.");
    Logger.log("[AUTH][SLIDES] Test presentation created.");
    Logger.log("[AUTH][SLIDES] Presentation ID: " + presentation.getId());

    return {
      success: true,
      service: "Google Slides",
      presentationId: presentation.getId(),
    };

  } catch (error) {
    Logger.log(
      "[AUTH][SLIDES][ERROR] " +
        String(error?.message || error),
    );

    throw error;

  } finally {
    if (presentation) {
      try {
        DriveApp.getFileById(presentation.getId()).setTrashed(true);
        Logger.log("[AUTH][SLIDES] Temporary presentation moved to Trash.");

      } catch (cleanupError) {
        Logger.log(
          "[AUTH][SLIDES][CLEANUP ERROR] " +
            String(cleanupError?.message || cleanupError),
        );
      }
    }

    Logger.log(
      `[AUTH][SLIDES] Finished in ${Date.now() - startedAt}ms.`,
    );
  }
}

/**
 * Re-authorize and verify Google Drive access.
 */
function authorizeDrive() {
  const startedAt = Date.now();
  const properties = PropertiesService.getScriptProperties();

  let testCopy = null;

  try {
    Logger.log("[AUTH][DRIVE] Starting authorization...");

    const backupFolderId = properties.getProperty("ADMIN_COMBINED_BACKUP_FOLDER_ID");
    const templateId = properties.getProperty("EXTERNAL_SHEET_TEMPLATE_ID");

    if (!backupFolderId) {
      throw new Error("ADMIN_COMBINED_BACKUP_FOLDER_ID is not configured.");
    }

    if (!templateId) {
      throw new Error("EXTERNAL_SHEET_TEMPLATE_ID is not configured.");
    }

    const folder = DriveApp.getFolderById(backupFolderId);
    const template = DriveApp.getFileById(templateId);

    Logger.log("[AUTH][DRIVE] Drive access successful.");
    Logger.log("[AUTH][DRIVE] Backup folder: " + folder.getName());
    Logger.log("[AUTH][DRIVE] Template: " + template.getName());

    // Verify the ability to create a copy.
    testCopy = template.makeCopy(
      "__GCB_DRIVE_AUTH_TEST__" + Date.now(),
      folder,
    );

    Logger.log("[AUTH][DRIVE] makeCopy authorization successful.");
    Logger.log("[AUTH][DRIVE] Test copy ID: " + testCopy.getId());

    return {
      success: true,
      service: "Google Drive",
      folderName: folder.getName(),
      templateName: template.getName(),
    };

  } catch (error) {
    Logger.log(
      "[AUTH][DRIVE][ERROR] " +
        String(error?.message || error),
    );

    throw error;

  } finally {
    if (testCopy) {
      try {
        testCopy.setTrashed(true);
        Logger.log("[AUTH][DRIVE] Temporary test copy moved to Trash.");

      } catch (cleanupError) {
        Logger.log(
          "[AUTH][DRIVE][CLEANUP ERROR] " +
            String(cleanupError?.message || cleanupError),
        );
      }
    }

    Logger.log(
      `[AUTH][DRIVE] Finished in ${Date.now() - startedAt}ms.`,
    );
  }
}

/**
 * Authorize external HTTP requests.
 */
function authorizeExternalRequests() {
  const startedAt = Date.now();

  try {
    Logger.log("[AUTH][URLFETCH] Starting authorization...");

    const response = UrlFetchApp.fetch("https://www.google.com", {
      muteHttpExceptions: true,
      followRedirects: true,
    });

    const status = response.getResponseCode();

    Logger.log("[AUTH][URLFETCH] External request authorization successful.");
    Logger.log("[AUTH][URLFETCH] HTTP status: " + status);

    return {
      success: true,
      service: "UrlFetchApp",
      httpStatus: status,
    };

  } catch (error) {
    Logger.log(
      "[AUTH][URLFETCH][ERROR] " +
        String(error?.message || error),
    );

    throw error;

  } finally {
    Logger.log(
      `[AUTH][URLFETCH] Finished in ${Date.now() - startedAt}ms.`,
    );
  }
}

/**
 * Authorize MailApp access without sending an email.
 */
function authorizeEmailAccess() {
  const startedAt = Date.now();

  try {
    Logger.log("[AUTH][EMAIL] Starting authorization...");

    const remainingQuota = MailApp.getRemainingDailyQuota();

    Logger.log("[AUTH][EMAIL] MailApp authorization successful.");
    Logger.log(
      "[AUTH][EMAIL] Remaining daily recipient quota: " +
        remainingQuota,
    );

    return {
      success: true,
      service: "MailApp",
      remainingDailyQuota: remainingQuota,
    };

  } catch (error) {
    Logger.log(
      "[AUTH][EMAIL][ERROR] " +
        String(error?.message || error),
    );

    throw error;

  } finally {
    Logger.log(
      `[AUTH][EMAIL] Finished in ${Date.now() - startedAt}ms.`,
    );
  }
}

/**
 * Authorize and verify Google Sheets access.
 *
 * Run manually once from the Apps Script editor
 * using the account that deploys the web app.
 */
function authorizeSpreadsheetAccess() {
  const startedAt = Date.now();
  let testSpreadsheet = null;

  try {
    Logger.log("[AUTH][SPREADSHEETS] Starting authorization...");

    // Create a temporary spreadsheet to trigger the required scope.
    testSpreadsheet = SpreadsheetApp.create(
      "__GCB_SPREADSHEETS_AUTH_TEST__" + Date.now(),
    );

    Logger.log("[AUTH][SPREADSHEETS] Test spreadsheet created.");
    Logger.log(
      "[AUTH][SPREADSHEETS] Spreadsheet ID: " +
        testSpreadsheet.getId(),
    );

    // Explicitly verify the operation that failed in the OAuth callback.
    const spreadsheet = SpreadsheetApp.openById(
      testSpreadsheet.getId(),
    );

    const sheets = spreadsheet.getSheets();

    Logger.log("[AUTH][SPREADSHEETS] openById authorization successful.");
    Logger.log("[AUTH][SPREADSHEETS] Spreadsheet name: " + spreadsheet.getName());
    Logger.log("[AUTH][SPREADSHEETS] Sheet count: " + sheets.length);

    Logger.log("[AUTH][SPREADSHEETS] Authorization successful.");

    return {
      success: true,
      service: "Google Sheets",
      spreadsheetId: spreadsheet.getId(),
      spreadsheetName: spreadsheet.getName(),
      sheetCount: sheets.length,
    };

  } catch (error) {
    Logger.log(
      "[AUTH][SPREADSHEETS][ERROR] " +
        String(error?.message || error),
    );

    throw error;

  } finally {
    if (testSpreadsheet) {
      try {
        DriveApp.getFileById(testSpreadsheet.getId()).setTrashed(true);

        Logger.log(
          "[AUTH][SPREADSHEETS] Temporary spreadsheet moved to Trash.",
        );

      } catch (cleanupError) {
        Logger.log(
          "[AUTH][SPREADSHEETS][CLEANUP ERROR] " +
            String(cleanupError?.message || cleanupError),
        );
      }
    }

    Logger.log(
      `[AUTH][SPREADSHEETS] Finished in ${Date.now() - startedAt}ms.`,
    );
  }
}


/**
 * Authorize and verify Apps Script Trigger Management.
 *
 * Tests:
 * 1. ScriptApp.getProjectTriggers()
 * 2. ScriptApp.newTrigger()
 * 3. ScriptApp.deleteTrigger()
 *
 * Creates a temporary trigger and immediately deletes it.
 * No permanent test trigger should remain.
 *
 * Run manually once from the Apps Script editor
 * using the account that owns the scheduled triggers.
 */
// function authorizeTriggerManagement() {
//   const startedAt = Date.now();

//   let testTrigger = null;

//   try {
//     Logger.log("[AUTH][TRIGGERS] Starting authorization...");

//     // 1. Verify permission to inspect project triggers.
//     const existingTriggers = ScriptApp.getProjectTriggers();

//     Logger.log(
//       "[AUTH][TRIGGERS] getProjectTriggers successful. Existing triggers: " +
//         existingTriggers.length,
//     );

//     // 2. Verify trigger creation permission.
//     // Use an existing handler instead of creating a separate test function.
//     testTrigger = ScriptApp.newTrigger("dailyNotification")
//       .timeBased()
//       .after(60 * 60 * 1000)
//       .create();

//     const testTriggerId = testTrigger.getUniqueId();

//     Logger.log("[AUTH][TRIGGERS] Temporary trigger created.");
//     Logger.log(
//       "[AUTH][TRIGGERS] Test trigger ID: " + testTriggerId,
//     );

//     // 3. Verify that the newly created trigger is visible.
//     const updatedTriggers = ScriptApp.getProjectTriggers();

//     const found = updatedTriggers.some(
//       (trigger) => trigger.getUniqueId() === testTriggerId,
//     );

//     if (!found) {
//       throw new Error(
//         "Temporary trigger was created but could not be found in project triggers.",
//       );
//     }

//     Logger.log("[AUTH][TRIGGERS] Trigger inspection successful.");

//     // 4. Verify permission to delete triggers.
//     ScriptApp.deleteTrigger(testTrigger);

//     testTrigger = null;

//     Logger.log(
//       "[AUTH][TRIGGERS] Temporary trigger deleted successfully.",
//     );

//     // 5. Verify that the temporary trigger no longer exists.
//     const remainingTriggers = ScriptApp.getProjectTriggers();

//     const testTriggerRemaining = remainingTriggers.some(
//       (trigger) => trigger.getUniqueId() === testTriggerId,
//     );

//     if (testTriggerRemaining) {
//       throw new Error(
//         "The temporary authorization trigger still exists.",
//       );
//     }

//     Logger.log(
//       "[AUTH][TRIGGERS] All trigger management permissions verified.",
//     );

//     return {
//       success: true,
//       service: "Apps Script Trigger Management",
//       permissions: {
//         getProjectTriggers: true,
//         createTrigger: true,
//         deleteTrigger: true,
//       },
//       existingTriggerCount: remainingTriggers.length,
//     };

//   } catch (error) {
//     Logger.log(
//       "[AUTH][TRIGGERS][ERROR] " +
//         String(error?.message || error),
//     );

//     throw error;

//   } finally {
//     // Safety cleanup if execution fails after trigger creation.
//     if (testTrigger) {
//       try {
//         ScriptApp.deleteTrigger(testTrigger);

//         Logger.log(
//           "[AUTH][TRIGGERS] Temporary trigger removed during cleanup.",
//         );

//       } catch (cleanupError) {
//         Logger.log(
//           "[AUTH][TRIGGERS][CLEANUP ERROR] " +
//             String(cleanupError?.message || cleanupError),
//         );
//       }
//     }

//     Logger.log(
//       `[AUTH][TRIGGERS] Finished in ${Date.now() - startedAt}ms.`,
//     );
//   }
// }


/**
 * Authorize and verify Apps Script Trigger Management.
 *
 * Requests authorization when required.
 * Does not create or delete any triggers.
 *
 * Run manually using the account that owns
 * the scheduled GCB triggers.
 */
function authorizeTriggerManagement() {
  const startedAt = Date.now();

  try {
    Logger.log("[AUTH][TRIGGERS] Starting authorization...");

    // 1. Check whether full authorization is required.
    const authInfo = ScriptApp.getAuthorizationInfo(
      ScriptApp.AuthMode.FULL
    );

    const authStatus = authInfo.getAuthorizationStatus();

    if (
      authStatus !== ScriptApp.AuthorizationStatus.NOT_REQUIRED
    ) {
      const authorizationUrl = authInfo.getAuthorizationUrl();

      Logger.log(
        "[AUTH][TRIGGERS] Authorization required."
      );

      Logger.log(
        "[AUTH][TRIGGERS] Authorization URL: " +
        authorizationUrl
      );

      return {
        success: false,
        authorizationRequired: true,
        authorizationUrl: authorizationUrl,
      };
    }

    // 2. Verify trigger inspection.
    const triggers = ScriptApp.getProjectTriggers();

    Logger.log(
      "[AUTH][TRIGGERS] Trigger inspection successful. Count: " +
      triggers.length
    );

    // 3. Verify trigger creation API availability.
    const createAvailable =
      typeof ScriptApp.newTrigger === "function";

    // 4. Verify trigger deletion API availability.
    const deleteAvailable =
      typeof ScriptApp.deleteTrigger === "function";

    const result = {
      success:
        createAvailable &&
        deleteAvailable,
      authorizationRequired: false,
      service: "Apps Script Trigger Management",
      permissions: {
        getProjectTriggers: true,
        createTriggerAvailable: createAvailable,
        deleteTriggerAvailable: deleteAvailable,
      },
      existingTriggerCount: triggers.length,
    };

    Logger.log(
      "[AUTH][TRIGGERS] Result:\n" +
      JSON.stringify(result, null, 2)
    );

    return result;

  } catch (error) {
    Logger.log(
      "[AUTH][TRIGGERS][ERROR] " +
      String(error?.message || error)
    );

    throw error;

  } finally {
    Logger.log(
      "[AUTH][TRIGGERS] Finished in " +
      (Date.now() - startedAt) +
      "ms."
    );
  }
}

