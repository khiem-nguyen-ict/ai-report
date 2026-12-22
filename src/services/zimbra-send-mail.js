/**
 * zimbra-send-mail.js
 * Send email via Zimbra Classic Webmail using Playwright.
 * - First time: Manual login required, session will be saved.
 * - Subsequent times: Automatically uses saved session, no re-login needed.
 */

const path = require("path");
require("../utils/env-loader").loadEnv();
const { log } = require("../utils/index");

const fs = require("fs");
const readline = require("readline");
const { chromium } = require("playwright");
const { exec } = require("child_process");

const {
  APP_LOAD_ZIMBRA_TOOLBAR,
  DELAY_EXTRA,
  DELAY_FAST,
  DELAY_LONG,
  DELAY_MEDIUM,
  DELAY_NORMAL,
  LOGIN_AUTO_FILL,
  LOGIN_CHECK,
  LOGIN_MANUAL,
  PAGE_LOAD_ZIMBRA,
  UI_ACTION_SEND,
} = require("../utils/timeouts");

// ─────────────────────────────────────────────
//  CONFIGURATION
// ─────────────────────────────────────────────
const CONFIG = {
  fromName: process.env.FROM_NAME || "Khiem Nguyen Thanh",
  sessionDir: path.resolve(__dirname, "../../.zimbra-session"), // store cookies/session
  emailUser: process.env.EMAIL_USER || "",
  emailPass: process.env.EMAIL_PASS || "",
};

function loadHtmlBody(target) {
  if (!target) {
    throw new Error("HTML file path not provided.");
  }
  if (!fs.existsSync(target)) {
    throw new Error(`File not found: ${target}`);
  }
  const html = fs.readFileSync(target, "utf-8");
  return { html, filePath: path.resolve(target) };
}

// Returns true when the cookie's domain applies to the configured Zimbra host:
// the exact host, any subdomain of it, or the host itself via a leading-dot cookie.
// e.g. zimbraHostname "example.com" matches cookie domains "example.com" and
// "mail.example.com".
function matchesZimbraDomain(cookieDomain, zimbraHostname) {
  const dotHost = "." + zimbraHostname;
  return cookieDomain === zimbraHostname || cookieDomain.endsWith(dotHost);
}

// ─────────────────────────────────────────────
//  CHECK IF LOGGED IN
// ─────────────────────────────────────────────
async function isLoggedIn(page, zimbraHostname) {
  log("[isLoggedIn] Checking login status...");
  log("[isLoggedIn] Current URL:", page.url());
  log("[isLoggedIn] Current title:", await page.title());

  try {
    // First check: are we on the login page?
    const onLoginPage = await page.evaluate(() => {
      return (
        document.title === "Zimbra Web Client Sign In" ||
        window.location.href.includes("loginOp") ||
        window.location.href.includes("/login")
      );
    });
    log("[isLoggedIn] On login page?", onLoginPage);

    // Get all cookies for debugging
    const cookies = await page.context().cookies();
    const zimbraCookies = cookies.filter((c) =>
      matchesZimbraDomain(c.domain, zimbraHostname),
    );
    log(
      "[isLoggedIn] Zimbra cookies count:",
      zimbraCookies.length,
    );
    for (const c of zimbraCookies) {
      log(
        "[isLoggedIn] Cookie:",
        c.name,
        "expires:",
        c.expires ? new Date(c.expires * 1000).toISOString() : "session",
      );
    }

    if (onLoginPage) {
      log("[isLoggedIn] Login page detected - returning false");
      return false;
    }

    await page.waitForFunction(
      () => {
        if (document.title === "Zimbra Web Client Sign In") return false;
        if (window.location.href.includes("loginOp")) return false;
        return (
          document.querySelector(
            "div[id^='zb__App'], #ztb__App, div.ZmAppToolBar",
          ) !== null
        );
      },
      { timeout: LOGIN_CHECK, polling: 500 },
    );
    log("[isLoggedIn] App elements found - returning true");
    return true;
  } catch (e) {
    log("[isLoggedIn] Error/timeout - returning false:", e.message);
    return false;
  }
}

// ─────────────────────────────────────────────
//  AUTO-FILL LOGIN FORM
// ─────────────────────────────────────────────
async function autoFillLoginForm(page) {
  // Check if credentials are configured
  if (!CONFIG.emailUser || !CONFIG.emailPass) {
    log("[AUTO-FILL] Email credentials not configured in .env");
    log(
      "[AUTO-FILL] Please set EMAIL_USER and EMAIL_PASS in .env file",
    );
    return false;
  }

  log("[AUTO-FILL] Attempting to auto-fill login form...");

  try {
    // Wait a bit for the login form to fully load
    await page.waitForTimeout(DELAY_NORMAL);

    // Check for Zimbra Classic login form
    const isClassicLogin = await page.evaluate(() => {
      // Zimbra Classic: typically has name="username" or "email" input
      const usernameInput = document.querySelector(
        'input[name="username"], input[name="email"], input[id*="username"], input[id*="email"]',
      );
      const passwordInput = document.querySelector(
        'input[name="password"], input[type="password"]',
      );
      return !!usernameInput && !!passwordInput;
    });

    // Check for modern Zimbra login form
    const isModernLogin = await page.evaluate(() => {
      // Modern Zimbra: typically has name="username" or "user" input
      const usernameInput = document.querySelector(
        'input[name="username"], input[name="user"], input[id*="username"], input[type="email"], input[type="text"]',
      );
      const passwordInput = document.querySelector('input[type="password"]');
      return !!usernameInput && !!passwordInput;
    });

    if (!isClassicLogin && !isModernLogin) {
      log(
        "[AUTO-FILL] Login form not found or credentials not configured",
      );
      return false;
    }

    // Find and fill username/email field - Zimbra Classic
    const usernameSelectors = [
      'input[name="username"]',
      'input[name="email"]',
      'input[id*="username"]',
      'input[id*="email"]',
      'input[type="email"]',
      'input[type="text"]',
    ];

    let usernameFilled = false;
    for (const selector of usernameSelectors) {
      const input = page.locator(selector).first();
      if ((await input.count()) > 0 && (await input.isVisible())) {
        await input.fill(CONFIG.emailUser);
        log(`[AUTO-FILL] Filled username/email: ${CONFIG.emailUser}`);
        usernameFilled = true;
        break;
      }
    }

    if (!usernameFilled) {
      log("[AUTO-FILL] Could not find username/email field");
      return false;
    }

    // Find and fill password field
    const passwordSelectors = [
      'input[name="password"]',
      'input[type="password"]',
    ];

    let passwordFilled = false;
    for (const selector of passwordSelectors) {
      const input = page.locator(selector).first();
      if ((await input.count()) > 0 && (await input.isVisible())) {
        await input.fill(CONFIG.emailPass);
        log("[AUTO-FILL] Filled password field");
        passwordFilled = true;
        break;
      }
    }

    if (!passwordFilled) {
      log("[AUTO-FILL] Could not find password field");
      return false;
    }

    // Look for and check "Remember me" or "Save user" checkbox
    // These selectors are specifically for Zimbra's "Save user" / "Remember me" functionality
    const rememberMeSelectors = [
      // Most specific - Zimbra's save user checkbox
      'input[name="saveUser"]',
      'input[name="zremember"]',
      'input[id*="saveUser"]',
      'input[id*="remember"]',
      // Common remember me patterns
      'input[name="remember"]',
      'input[name="rememberMe"]',
      'input[name="remember_me"]',
      // Checkbox in label with text
      'input[type="checkbox"] + label',
      'label > input[type="checkbox"]',
    ];

    let checkboxChecked = false;
    for (const selector of rememberMeSelectors) {
      const element = page.locator(selector).first();
      if ((await element.count()) > 0 && (await element.isVisible())) {
        // Check if it's a checkbox or a label wrapping a checkbox
        const isCheckboxAndChecked = await element.evaluate((el) => {
          // If it's directly a checkbox
          if (el.type === "checkbox") {
            return { isCheckbox: true, checked: el.checked };
          }
          // If it's a label, check if it contains a checkbox
          if (el.tagName === "LABEL") {
            const checkbox = el.querySelector('input[type="checkbox"]');
            if (checkbox) {
              return { isCheckbox: true, checked: checkbox.checked };
            }
          }
          return { isCheckbox: false, checked: false };
        });

        if (isCheckboxAndChecked.isCheckbox && !isCheckboxAndChecked.checked) {
          // If it's a label, click the label to toggle the checkbox
          // If it's a checkbox, click it directly
          await element.click({ force: true });
          log(
            "[AUTO-FILL] Checked 'Save user' / 'Remember me' checkbox",
          );
          checkboxChecked = true;
        } else if (
          isCheckboxAndChecked.isCheckbox &&
          isCheckboxAndChecked.checked
        ) {
          log(
            "[AUTO-FILL] 'Save user' / 'Remember me' already checked",
          );
          checkboxChecked = true;
        }
        if (checkboxChecked) break;
      }
    }

    // Fallback: Try to find checkbox by looking at label text
    if (!checkboxChecked) {
      const labelSelectors = [
        'label:has-text("Save user")',
        'label:has-text("Remember me")',
        'label:has-text("Remember")',
        'span:has-text("Save user")',
        'span:has-text("Remember me")',
      ];

      for (const labelSelector of labelSelectors) {
        const label = page.locator(labelSelector).first();
        if ((await label.count()) > 0 && (await label.isVisible())) {
          // Click the label to toggle the associated checkbox
          await label.click({ force: true });
          log("[AUTO-FILL] Checked checkbox via label text");
          checkboxChecked = true;
          break;
        }
      }
    }

    if (!checkboxChecked) {
      log(
        "[AUTO-FILL] Warning: Could not find 'Save user' / 'Remember me' checkbox",
      );
    }

    // Submit the login form
    const submitSelectors = [
      'input[type="submit"]',
      'button[type="submit"]',
      'button:has-text("Sign In")',
      'button:has-text("Login")',
      'input[value="Sign In"]',
      'input[value="Login"]',
      'a:has-text("Sign In")',
      'div[role="button"]:has-text("Sign In")',
      'div:has-text("Sign In")',
      'td:has-text("Sign In")',
    ];

    let submitted = false;
    for (const selector of submitSelectors) {
      const btn = page.locator(selector).first();
      if ((await btn.count()) > 0 && (await btn.isVisible())) {
        await btn.click();
        log(
          `[AUTO-FILL] Clicked submit button (selector: ${selector})`,
        );
        submitted = true;
        break;
      }
    }

    if (!submitted) {
      // Try pressing Enter in password field
      await page.keyboard.press("Enter");
      log("[AUTO-FILL] Pressed Enter to submit form");
    }

    // Wait for navigation to complete
    await page.waitForTimeout(DELAY_LONG);

    log("[AUTO-FILL] Login form submitted successfully");
    return true;
  } catch (error) {
    console.error("[AUTO-FILL] Error during auto-fill:", error.message);
    return false;
  }
}

// ─────────────────────────────────────────────
//  WAIT FOR LOGIN (show login URL, wait for user action)
// ─────────────────────────────────────────────
async function waitForLogin(page) {
  // Check if login form is present and try to auto-fill
  const loginFormPresent = await page.evaluate(() => {
    const usernameInput = document.querySelector(
      'input[name="username"], input[name="email"], input[type="email"], input[type="text"]',
    );
    const passwordInput = document.querySelector(
      'input[name="password"], input[type="password"]',
    );
    return !!usernameInput && !!passwordInput;
  });

  if (loginFormPresent) {
    log("[WAIT-FOR-LOGIN] Login form detected");
    const autoFilled = await autoFillLoginForm(page);
    if (autoFilled) {
      // Wait for login to complete after auto-fill
      await page.waitForFunction(
        () =>
          !window.location.href.includes("loginOp") &&
          !window.location.href.includes("/login") &&
          document.title !== "Zimbra Web Client Sign In",
        { timeout: LOGIN_AUTO_FILL, polling: 1000 },
      );
    } else {
      // Fallback to manual login
      log(
        "[WAIT-FOR-LOGIN] Auto-fill failed, waiting for manual login...",
      );
      await page.waitForFunction(
        () =>
          !window.location.href.includes("loginOp") &&
          !window.location.href.includes("/login") &&
          document.title !== "Zimbra Web Client Sign In",
        { timeout: LOGIN_MANUAL, polling: 1000 },
      );
    }
  } else {
    // Wait for URL to change from login page
    await page.waitForFunction(
      () =>
        !window.location.href.includes("loginOp") &&
        !window.location.href.includes("/login") &&
        document.title !== "Zimbra Web Client Sign In",
      { timeout: LOGIN_MANUAL, polling: 1000 },
    );
  }

  // Wait for "Loading..." to disappear and toolbar to appear
  await page.waitForFunction(
    () => {
      const loading = document.querySelector(".ZLoadingMsg, #skin_loading_div");
      if (loading && loading.offsetParent !== null) return false; // still loading
      // Check if toolbar or Compose button has appeared
      return (
        document.querySelector(
          "div[id^='zb__App'], #ztb__App, div.ZmAppToolBar",
        ) !== null
      );
    },
    { timeout: APP_LOAD_ZIMBRA_TOOLBAR, polling: 500 },
  );
  await page.waitForTimeout(DELAY_MEDIUM);
}

async function fillComposeField(page, type, value) {
  let selector;

  switch (type) {
    case "to":
    case "cc":
    case "bcc":
      selector = `input[id$='_${type}_control']`;
      break;

    case "subject":
      selector = `input[id$='_subject_control']`;
      break;

    default:
      throw new Error(`Unsupported field type: ${type}`);
  }

  const field = page.locator(selector).first();

  if ((await field.count()) === 0) {
    throw new Error(`Could not find ${type.toUpperCase()} field`);
  }

  await field.waitFor({ state: "visible" });

  // 👉 Bubble fields (To/CC/BCC)
  if (["to", "cc", "bcc"].includes(type)) {
    await field.click({ force: true });
    await field.fill(""); // reset the field
    // Use fill() to set the entire value at once - more reliable than type()
    // especially for values with special characters like quotes and angle brackets
    await field.fill(value);
    await field.press("Tab"); // commit → create bubble
  }

  // 👉 Normal field (Subject)
  if (type === "subject") {
    await field.click();
    await field.fill(value);
  }

  log(`  ✍️  Filled ${type.toUpperCase()} field`);

  await page.waitForTimeout(DELAY_FAST);
}

// ─────────────────────────────────────────────
//  COMPOSE AND SEND EMAIL (Zimbra Classic) — fallback
// ─────────────────────

const isMac = process.platform === "darwin";
const MOD = isMac ? "Meta" : "Control";

async function composeAndSend(
  page,
  browser,
  recipients,
  cc_recipients,
  emailSubject,
  resolvedHtmlFilePath,
) {
  // Click "New Message" button
  // Zimbra Classic uses various selectors depending on version
  const newMsgSelectors = [
    "div[id$='__NEW_MENU']",
    "td[id$='__COMPOSE']",
    "div[id$='__COMPOSE']",
    "div.ZToolbarButton:has-text('New Message')",
    "td.ZToolbarButton:has-text('New Message')",
  ];
  
  let clicked = false;
  for (const sel of newMsgSelectors) {
    const btn = page.locator(sel).first();
    if ((await btn.count()) > 0) {
      await btn.click();
      clicked = true;
      log(`  🖱️  Clicked Compose (selector: ${sel})`);
      break;
    }
  }
  if (!clicked) throw new Error("Could not find New Message/Compose button");

  await page.waitForTimeout(DELAY_LONG);

  await fillComposeField(page, "to", recipients);
  if (cc_recipients.trim()) {
    await fillComposeField(page, "cc", cc_recipients);
  }
  await fillComposeField(page, "subject", emailSubject);

  // Open HTML file in new tab → Cmd+A → Cmd+C → paste into editor
  const htmlFileUrl = `file://${resolvedHtmlFilePath}`;

  // Step 1: Open HTML file in new tab
  const htmlPage = await browser.newPage();
  await htmlPage.bringToFront();
  await htmlPage.goto(htmlFileUrl, { waitUntil: "networkidle" });
  await htmlPage.waitForTimeout(DELAY_NORMAL);
  log("  📄 Opened HTML file in a new tab");

  // Step 2: Select All then Copy
  await htmlPage.keyboard.press(`${MOD}+a`);
  // verify
  let hasSelection = false;
  let selection = null;
  for (let i = 1; i <= 5 && !hasSelection; i++) {
    await htmlPage.waitForTimeout(DELAY_FAST);
    hasSelection = await htmlPage.evaluate(() => {
      selection = window.getSelection();
      return selection && selection.toString().length > 0;
    });
  }

  if (!hasSelection) {
    log("\n❌ Unable to select text to copy.\n");
    await htmlPage.close();
    await browser.close();
    process.exit(1);
  }

  await htmlPage.keyboard.press(`${MOD}+c`);
  await htmlPage.waitForTimeout(DELAY_LONG);
  log(`  📋 Executed ${MOD}+A + ${MOD}+C on HTML content`);

  // Step 3: Close HTML tab
  await htmlPage.close();

  // Step 4: Click into editor iframe then Select All + Paste
  const editorFrame = page
    .frameLocator("iframe[id^='ZmHtmlEditor'], iframe[class*='ZmHtmlEditor']")
    .first();
  const editorBody = editorFrame.locator("body");

  if ((await editorBody.count()) > 0) {
    await editorBody.click();
    await page.waitForTimeout(DELAY_NORMAL);
    await editorBody.press(`${MOD}+a`); // Clear old content
    await page.waitForTimeout(DELAY_MEDIUM);
    await editorBody.press(`${MOD}+v`); // Paste from clipboard
    await page.waitForTimeout(DELAY_NORMAL);
    log("  ✍️  Pasted content into Zimbra editor");
    await editorBody.press(`${MOD}+ArrowUp`);
  } else {
    throw new Error("Could not find email body editor (iframe)");
  }
  await page.waitForTimeout(DELAY_EXTRA); // Wait for to have a look first, and the pasting can works well!!

  // Click Send button
  const sendSelectors = [
    "td[id^='zb__COMPOSE'][id$='__SEND_MENU_title']",
    "td[id$='__SEND_MENU_title']",
    "div[id$='__SEND_MENU']",
    "td[id$='__SEND_MENU']",
    "div[id^='zb__COMPOSE'][id$='_SEND']",
    "td[id^='zb__COMPOSE'][id$='_SEND']",
  ];
  let sent = false;
  for (const sel of sendSelectors) {
    try {
      const btn = page.locator(sel).first();

      if ((await btn.count()) > 0 && (await btn.isVisible())) {
        log("\n📨 Email ready in browser.");
        log("👉 Please review before sending.\n");

        // 🔥 CONFIRM HERE (popup)
        const confirmed = await promptSendConfirmation();

        if (!confirmed) {
          log("\n❌ Email send cancelled by user.\n");
          await htmlPage.close();
          await browser.close();
          process.exit(1);
        }

        log("\n✅ Proceeding to send email...\n");

        await btn.click({ timeout: UI_ACTION_SEND });
        sent = true;

        log(`🚀 Clicked Send (selector: ${sel})`);
        break;
      }
    } catch {
      continue;
    }
  }

  if (!sent) {
    // Log visible buttons in compose area for debugging
    const allBtns = await page
      .locator("button, div[role=button], td[role=button]")
      .all();
    const visible = [];
    for (const b of allBtns) {
      if (await b.isVisible()) {
        const txt = ((await b.textContent()) || "").trim();
        if (txt) visible.push(txt);
      }
    }
    log("  🔍 Visible buttons:", visible.slice(0, 15));
    throw new Error("Could not find Send button");
  }

  // Wait for compose window to close
  await page.waitForTimeout(DELAY_LONG);
}

// ─────────────────────────────────────────────
//  MAIN
// ─────────────────────────────────────────────

function promptSendConfirmation() {
  return new Promise((resolve) => {
    const isWindows = process.platform === "win32";
    const isMac = process.platform === "darwin";

    if (isWindows) {
      // Use PowerShell message box on Windows
      const psScript = `
        Add-Type -AssemblyName PresentationFramework
        $result = [System.Windows.MessageBox]::Show(
          'Send email now?',
          'Confirm Send',
          'YesNo',
          'Question'
        )
        exit $result
      `;
      exec(`powershell -Command "${psScript.replace(/\n/g, '; ')}"`, (error, stdout) => {
        if (error) {
          log("⚠️ Dialog failed, falling back to terminal prompt");
          return fallbackPrompt(resolve);
        }
        // Yes = 6, No = 7
        resolve(stdout.trim() === "6" || stdout.trim().toLowerCase() === "yes");
      });
    } else if (isMac) {
      // Use osascript on macOS
      exec(
        `osascript -e 'button returned of (display dialog "Send email now?" buttons {"No","Yes"} default button "Yes")'`,
        (error, stdout) => {
          if (error) {
            log("⚠️ Dialog failed, falling back to terminal prompt");
            return fallbackPrompt(resolve);
          }
          const result = stdout.toString().trim();
          resolve(result === "Yes");
        },
      );
    } else {
      // Linux/other: fallback to terminal prompt
      fallbackPrompt(resolve);
    }
  });
}

function fallbackPrompt(resolve) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  rl.question("Send email now? (y/N): ", (answer) => {
    rl.close();
    resolve(answer.toLowerCase() === "y" || answer.toLowerCase() === "yes");
  });
}

async function run(emailSubject, reportFile) {
  // Resolve ZIMBRA_URL at call time (no default). Blank/unset skips sending.
  const zimbraUrl = (process.env.ZIMBRA_URL || "").trim();
  if (!zimbraUrl) {
    console.warn("⚠️ ZIMBRA_URL is not set; skipping email send.");
    return;
  }

  // Parse and validate the URL. Only unset/blank skips; anything set must be
  // a valid http(s) URL or the pipeline fails fast.
  let zimbraOrigin, zimbraHostname;
  try {
    const parsed = new URL(zimbraUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Unsupported protocol "${parsed.protocol}"`);
    }
    zimbraOrigin = parsed.origin;
    zimbraHostname = parsed.hostname;
  } catch (err) {
    throw new Error(
      `Invalid ZIMBRA_URL: expected a valid http:// or https:// URL (${err.message}).`,
    );
  }

  // Validate TO_RECIPIENTS at runtime (not import time)
  const toRecipients = process.env.TO_RECIPIENTS || "";
  if (!toRecipients.trim()) {
    console.error("❌ TO_RECIPIENTS not configured in .env");
    console.error(
      `   Example: "John Doe" <john.doe@example.com>; "Jane Smith" <jane.smith@example.com>`,
    );
    process.exit(1);
  }
  const ccRecipients = process.env.CC_RECIPIENTS || "";

  log("=== Zimbra Classic Sender (Playwright) ===\n");

  let htmlBody, resolvedFilePath;
  try {
    const result = loadHtmlBody(reportFile);
    htmlBody = result.html;
    resolvedFilePath = result.filePath;
  } catch (err) {
    console.error("❌ Error reading HTML file:", err.message);
    process.exit(1);
  }

  // Use persistent context to save session
  const browser = await chromium.launchPersistentContext(CONFIG.sessionDir, {
    headless: false,
    slowMo: 80,
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 800 },
    permissions: ["clipboard-read", "clipboard-write"],
    args: [
      `--unsafely-treat-insecure-origin-as-secure=${zimbraOrigin}`,
      // Required for navigator.clipboard.write() to work in automated contexts
      "--enable-features=ClipboardAPI",
      "--enable-blink-features=ClipboardAPI",
    ],
  });

  const page = browser.pages()[0] || (await browser.newPage());

  try {
    // Navigate to webmail
    log(`🌐 Opening: ${zimbraUrl}`);
    await page.goto(zimbraUrl, {
      waitUntil: "domcontentloaded",
      timeout: PAGE_LOAD_ZIMBRA, // 5 minutes
    });
    await page.waitForTimeout(DELAY_LONG);

    // Explicitly grant clipboard permissions for this origin.
    // The permissions passed at launchPersistentContext() are global defaults,
    // but some Chromium builds require a per-origin grant after navigation.
    await browser.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: zimbraOrigin,
    });

    // Check login status
    const loggedIn = await isLoggedIn(page, zimbraHostname);
    if (!loggedIn) {
      await waitForLogin(page);
    } else {
      log("✅ Using existing session — no login required.\n");
    }

    // Start sending email
    log(
      `\n📧 Starting to send to '${toRecipients}', and cc '${ccRecipients}' ...\n`,
    );

    try {
      await composeAndSend(
        page,
        browser,
        toRecipients,
        ccRecipients,
        emailSubject,
        resolvedFilePath,
      );
      log(`  ✅ Email sent successfully!\n`);
    } catch (err) {
      console.error(`  ❌ Failed to send email: ${err.message}\n`);
      await page.screenshot({
        path: path.join(__dirname, "../../app-data/error-screenshot.png"),
      });
      log("  📸 Screenshot saved: error-screenshot.png");
    }
  } finally {
    await browser.close();
  }
}

module.exports = { run };
