const path = require("path");
require("../utils/env-loader").loadEnv();

const { chromium } = require("playwright");
const fs = require("fs");
const {
  cleanupStaleBrowserFiles,
  log,
} = require("../utils/index");
const {
  APP_LOAD_TEAMS_MESSAGE_PANE,
  APP_LOAD_TEAMS_SHELL,
  DELAY_EXTRA,
  DELAY_FAST,
  DELAY_MEDIUM,
  DELAY_LONG,
  DELAY_NORMAL,
  PERSONAL_ACCOUNT_WAIT_MS,
  PAGE_LOAD_TEAMS,
  TENANT_PICKER_WAIT_MS,
  UI_ACTION_DEFAULT,
  UI_ACTION_PICKER_HINT,
} = require("../utils/timeouts");
const { generateReminderMessage } = require("./cohere");
const { normalizeReportData } = require("../templates/render-report");

const PROFILE_DIR = "./teams-profile";
const IS_DEMO_MODE = process.argv.includes("--demo");
const MS_TEAM_GROUP_NAME = process.env.MS_TEAM_GROUP_NAME;

if (!IS_DEMO_MODE && !MS_TEAM_GROUP_NAME) {
  console.error("❌ MS_TEAM_GROUP_NAME is not set in environment. Set it in .env and re-run.");
  process.exit(1);
}
const ADDITIONAL_MS_TEAM_GROUP_NAMES = String(
  process.env.ADDITIONAL_MS_TEAM_GROUP_NAMES || "",
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
/** Maximum number of scroll ups to lazy-load more messages for the same day (enough for ~1 day of chat). */
const MAX_CHAT_SCROLL_UP = parseInt(process.env.MAX_CHAT_SCROLL_UP, 5) || 5;

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Chat button on the rail (Teams work + personal, UI changes data-tid depending on version). */
function chatNavLocator(page) {
  return page
    .locator('[data-tid="app-bar-chat"]')
    .or(page.locator('[data-tid="app-bar-item-chat"]'))
    .or(page.getByRole("button", { name: /^Chat$/i }))
    .or(page.getByRole("tab", { name: /^Chat$/i }))
    .or(page.locator('[aria-label="Chat"][role="button"]'))
    .or(page.locator('button[aria-label="Chat"]'));
}

/** Sidebar + app are ready (after login / reload). */
async function waitForTeamsShell(page) {
  await chatNavLocator(page).first().waitFor({
    state: "visible",
    timeout: APP_LOAD_TEAMS_SHELL,
  });
}

/**
 * Work/School vs Personal selection screen: do not click (DOM changes often)
 * — send Enter key to select Microsoft's default focused element.
 */
async function choosePersonalMicrosoftAccountIfShown(page, waitMs = PERSONAL_ACCOUNT_WAIT_MS) {
  const emailInput = page.locator('input#i0116, input[name="loginfmt"]');
  const pickerHint = page.getByText(
    /Work or school account|Personal Microsoft account|Tài khoản cơ quan|Tài khoản Microsoft cá nhân/i,
  );

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (!/login\.microsoftonline\.com/i.test(page.url())) {
      await page.waitForTimeout(DELAY_FAST);
      continue;
    }
    if (await emailInput.isVisible().catch(() => false)) {
      return false;
    }
    try {
      await pickerHint.first().waitFor({ state: "visible", timeout: UI_ACTION_PICKER_HINT });
    } catch {
      await page.waitForTimeout(DELAY_FAST);
      continue;
    }
    if (await emailInput.isVisible().catch(() => false)) {
      return false;
    }
    await page.waitForTimeout(DELAY_FAST);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(DELAY_NORMAL);
    return true;
  }
  return false;
}

/**
 * Tenant selection menu (Fluent): automatically click Personal if found
 * `role="menuitem"` containing `[data-tid="personal-tenant"]`.
 */
async function clickPersonalTenantMenuIfShown(page, waitMs = TENANT_PICKER_WAIT_MS) {
  const personalItem = page
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('[data-tid="personal-tenant"]') })
    .first();

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (await personalItem.isVisible().catch(() => false)) {
      await personalItem.click({ timeout: UI_ACTION_DEFAULT });
      await page.waitForTimeout(DELAY_NORMAL);
      log("✅ Selected Personal tenant (Fluent menu).");
      return true;
    }
    await page.waitForTimeout(DELAY_FAST);
  }
  return false;
}

/**
 * Perform Chromium's "Empty Cache and Hard Reload" via CDP without
 * clearing cookies or the persistent login profile. This forces Teams
 * to refetch resources from the server while preserving session state,
 * recovering from stale HTTP cache / partially desynchronized local
 * storage state that can leave virtualized message nodes unmounted.
 *
 * @param {import("playwright").BrowserContext} context
 * @param {import("playwright").Page} page
 */
async function hardReloadTeams(context, page) {
  const cdp = await context.newCDPSession(page);
  try {
    // Clear Chromium's HTTP disk cache
    await cdp.send("Network.clearBrowserCache");
    // Disable HTTP cache for the reload so Teams refetches fresh resources
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await page.reload({
      waitUntil: "domcontentloaded",
      timeout: PAGE_LOAD_TEAMS,
    });
  } finally {
    // Restore normal caching and detach the CDP session
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => { });
    await cdp.detach().catch(() => { });
  }
  // Let the Teams SPA rehydrate after the reload
  await page.waitForTimeout(DELAY_EXTRA);
}

/** Returns true if a saved Teams profile directory exists and is non-empty. */
function profileExists() {
  try {
    return fs.existsSync(PROFILE_DIR) && fs.readdirSync(PROFILE_DIR).length > 0;
  } catch {
    return false;
  }
}

/** Delete the saved Teams profile directory (browser context must be closed first). */
function deleteSavedProfile() {
  try {
    if (fs.existsSync(PROFILE_DIR)) {
      fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
      log(`🗑️  Deleted saved Teams profile: ${PROFILE_DIR}`);
    }
  } catch (e) {
    console.warn(`⚠️  Failed to delete saved Teams profile: ${e.message}`);
  }
}

/**
 * Launch Teams browser, navigate, and wait for shell/login.
 * @param {boolean} headless
 * @param {boolean} forceSkipHardReload
 * @param {number} slowMo
 * @returns {Promise<{ context, page }>}
 */
async function launchTeamsBrowser(headless, forceSkipHardReload, slowMo) {
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless,
    slowMo,
    viewport: { width: 1240, height: 800 },
    args: ["--no-sandbox"],
  });

  const page = context.pages()[0] || (await context.newPage());

  // Set default timeout to 60 seconds for all actions
  page.setDefaultTimeout(UI_ACTION_DEFAULT);
  page.setDefaultNavigationTimeout(PAGE_LOAD_TEAMS);

  log("🚀 Opening Teams...");
  // Teams keeps WebSocket → networkidle is unreliable; wait for DOM then Chat rail.
  await page.goto("https://teams.microsoft.com", {
    waitUntil: "domcontentloaded",
    timeout: PAGE_LOAD_TEAMS,
  });
  await page.waitForTimeout(DELAY_LONG);

  // Fluent tenant list (Personal / Work) — click Personal if visible.
  let pickedPersonalTenant = await clickPersonalTenantMenuIfShown(page);
  // login.microsoftonline.com Work/School vs Personal — press Enter if shown.
  await choosePersonalMicrosoftAccountIfShown(page);
  if (!pickedPersonalTenant) {
    pickedPersonalTenant = await clickPersonalTenantMenuIfShown(page, 12_000);
  }

  // Check if login is required
  const needLogin = await page
    .locator('input[type="email"], [data-tid="signin-button"]')
    .isVisible()
    .catch(() => false);

  if (needLogin) {
    if (headless) {
      // Cannot interact with stdin in headless mode; invalidate profile and retry interactively.
      log("⚠️  Login required while headless; closing context and retrying headless=false...");
      await context.close().catch(() => { });
      throw new Error("Login required in headless mode");
    }
    log("⚠️  First-time login required in browser...");
    log("👉 After logging in, press Enter here to continue.");
    // No timeout - wait for Enter press as long as needed
    await new Promise((r) => process.stdin.once("data", r));
    log("✅ Session saved! From next time, login will be automatic.");
  } else {
    log("✅ Already logged in, no need to login again!");
  }
  const freshLogin = needLogin;

  try {
    await waitForTeamsShell(page);
  } catch (e) {
    console.error(
      "❌ Chat button not found (Teams shell). Current URL:",
      page.url(),
    );
    await page
      .screenshot({
        path: path.join(__dirname, "../../app-data/teams-shell-timeout.png"),
        fullPage: true,
      })
      .catch(() => { });
    await context.close().catch(() => { });
    throw e;
  }

  // Optional cache-bypassed hard reload to recover from stale cached state
  // without invalidating the saved login session (cookies/IndexedDB preserved).
  // Enabled via FORCE_HARD_RELOAD=true. Skipped in notify-only mode.
  if (!forceSkipHardReload && !freshLogin && process.env.FORCE_HARD_RELOAD === "true") {
    log(
      "🧹 FORCE_HARD_RELOAD=true: clearing browser cache and hard reloading Teams...",
    );
    await hardReloadTeams(context, page);
    // Verify the Teams UI shell reloads cleanly before proceeding
    await waitForTeamsShell(page);
  }
  return { context, page };
}

async function openMSTeamWebBrowser(forceSkipHardReload = false) {
  // Clean up stale browser lock files before launching
  cleanupStaleBrowserFiles(PROFILE_DIR);

  const slowMo = Number(process.env.PLAYWRIGHT_SLOWMO || "300");
  const reuseProfile = profileExists();
  const headless = reuseProfile ? true : false;
  log(
    `🔍 Teams profile ${reuseProfile ? "exists (reuse)" : "not found"}; launching browser headless=${headless}...`,
  );

  let context;
  let page;
  try {
    ({ context, page } = await launchTeamsBrowser(headless, forceSkipHardReload, slowMo));
  } catch (e) {
    if (!reuseProfile) {
      throw e;
    }
    // Saved profile exists but launch/login failed. First try a headed retry WITHOUT
    // deleting the profile, so a transient timeout/redirect doesn't wipe the session.
    log(`⚠️  Teams launch/login failed with saved profile: ${e.message}`);
    context && (await context.close().catch(() => { }));
    log("🔁 Retrying with headless=false (keeping saved profile)...");
    try {
      ({ context, page } = await launchTeamsBrowser(false, forceSkipHardReload, slowMo));
    } catch (e2) {
      // Only invalidate the profile if the headed retry also fails to reach the shell.
      log(`❌ Headed retry also failed: ${e2.message}`);
      context && (await context.close().catch(() => { }));
      deleteSavedProfile();
      log("🔁 Retrying with a fresh profile (headless=false) for manual login...");
      ({ context, page } = await launchTeamsBrowser(false, forceSkipHardReload, slowMo));
    }
  }
  return { context, page };
}

/**
 * Collect chat log from the specified group chat, print to terminal and save to files.
 */
async function run() {
  const { context, page } = await openMSTeamWebBrowser();

  // --- Chat → open correct group by name ---
  await openGroupChat(page, MS_TEAM_GROUP_NAME);
  await page.waitForTimeout(DELAY_LONG);

  // --- Scroll thread to load history, collect messages and keep only the latest day ---
  log(`✅ Collected messages from additional group: ${MS_TEAM_GROUP_NAME}`);
  const result = await scrollThreadAndCollectLastDayMessages(page);
  let messages = result.messages;
  const referenceLatestDate = result.latestDate;

  // --- Scrape additional groups (comma-separated ADDITIONAL_MS_TEAM_GROUP_NAMES) ---
  for (const groupName of ADDITIONAL_MS_TEAM_GROUP_NAMES) {
    try {
      // --- Chat → open additional correct group by name ---
      await openGroupChat(page, groupName);
      await page.waitForTimeout(DELAY_LONG);

      // --- Scroll thread to load history, collect messages ---
      const additionalResult = await scrollThreadAndCollectLastDayMessages(page);
      // Filter additional group messages to match the reference group's latest date
      const filteredAdditional = filterMessagesByDate(
        additionalResult.messages,
        referenceLatestDate,
      );
      messages = messages.concat(filteredAdditional);
      log(`✅ Collected messages from additional group: ${groupName}`);
    } catch (err) {
      console.warn(`⚠️  Failed to collect messages from additional group "${groupName}": ${err.message}. Continuing with remaining groups.`);
    }
  }

  // Print to terminal
  log(`\n✅ ${messages.length} messages from the last day:\n`);
  messages.forEach((m) => {
    log(`👤 ${m.author}  🕐 ${m.time}`);
    log(`   ${m.text.replace(/\n/g, "\n   ")}`);
    log("─".repeat(60));
  });

  // Save files
  const outDir = path.join(__dirname, "../../app-data");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "messages.json"),
    JSON.stringify(messages, null, 2),
  );
  fs.writeFileSync(
    path.join(outDir, "messages.txt"),
    messages
      .map((m) => `[${m.time}] ${m.author}:\n${m.text}`)
      .join("\n\n---\n\n"),
  );
  log("\n📁 Saved app-data/messages.json + app-data/messages.txt");

  await context.close();
}

/** Click Chat on app bar then select conversation/group matching name. */
async function openGroupChat(page, name) {
  await chatNavLocator(page).first().click({ timeout: UI_ACTION_DEFAULT });
  await page.waitForTimeout(DELAY_MEDIUM);

  const re = new RegExp(escapeRegex(name), "i");
  const byListItem = page
    .locator('[data-tid="chat-list-item"]')
    .filter({ hasText: re });
  const byTree = page.getByRole("treeitem", { name: re });

  const groupItem = byListItem.first().or(byTree.first());
  try {
    await groupItem.waitFor({ state: "visible", timeout: UI_ACTION_DEFAULT });
  } catch (error) {
    console.warn(
      `⚠️  openGroupChat: no visible chat/group matching "${name}" within ${UI_ACTION_DEFAULT}ms.`,
    );
    throw error;
  }
  await groupItem.scrollIntoViewIfNeeded();
  await groupItem.click({ timeout: UI_ACTION_DEFAULT });
}

/** Message list (Fluent UI / new Teams): scroll runway + each bubble `chat-pane-message`. */
function messageListLocator(page) {
  return page
    .locator("#chat-pane-list, [data-tid='message-pane-list-runway']")
    .first();
}

async function waitForMessagePane(page) {
  try {
    await messageListLocator(page).waitFor({
      state: "visible",
      timeout: APP_LOAD_TEAMS_MESSAGE_PANE,
    });
    await page
      .locator('[data-tid="chat-pane-message"]')
      .first()
      .waitFor({ state: "visible", timeout: UI_ACTION_DEFAULT });
  } catch {
    await page.locator('[data-tid="messageThread"]').first().waitFor({
      state: "visible",
      timeout: APP_LOAD_TEAMS_SHELL,
    });
  }
}

/** Read all messages currently in DOM (no date filtering). Supports Fluent + legacy messageThread. */
async function extractMessagesFromDom(page) {
  return page.evaluate(() => {
    const results = [];

    /** Prefer `<time datetime>`, then `title` (Teams often attaches full ISO here). */
    function pickTimeRaw(msgEl, wrap) {
      const ordered = [];
      const add = (root) => {
        if (!root?.querySelectorAll) return;
        root.querySelectorAll("time").forEach((t) => {
          if (!ordered.includes(t)) ordered.push(t);
        });
      };
      add(msgEl);
      add(msgEl?.parentElement);
      add(wrap);
      const el = ordered.find((t) => t.getAttribute("datetime")) || ordered[0];
      if (!el) return { timeStr: "", rawDate: "" };
      const datetime = el.getAttribute("datetime");
      const title = el.getAttribute("title");
      const text = el.textContent?.trim() || "";
      const rawDate = datetime || title || text;
      return { timeStr: datetime || title || text, rawDate };
    }

    const fluentRoot =
      document.querySelector("#chat-pane-list") ||
      document.querySelector('[data-tid="message-pane-list-runway"]');

    if (fluentRoot) {
      const bubbleText = (msgEl) => {
        const body = msgEl.querySelector("[data-message-content]");
        if (body) {
          const t = body.innerText?.trim();
          if (t) return t;
        }
        const clone = msgEl.cloneNode(true);
        clone
          .querySelectorAll?.('[data-tid="message-author-name"]')
          .forEach((n) => n.remove());
        clone.querySelectorAll?.("time").forEach((n) => n.remove());
        const t = clone.innerText?.replace(/\s+\n/g, "\n").trim();
        return t || "";
      };

      const leafBubblesIn = (root) =>
        Array.from(
          root.querySelectorAll('[data-tid="chat-pane-message"]'),
        ).filter((el) => !el.querySelector('[data-tid="chat-pane-message"]'));

      const covered = new Set();

      // For each chat row: meeting card + rich text usually attached to one `message-wrapper`.
      fluentRoot
        .querySelectorAll('[data-testid="message-wrapper"]')
        .forEach((wrap) => {
          if (!fluentRoot.contains(wrap)) return;
          const author = wrap
            .querySelector('[data-tid="message-author-name"]')
            ?.innerText?.trim();
          if (!author) return;

          const bubbles = leafBubblesIn(wrap);
          if (bubbles.length) {
            bubbles.forEach((msgEl) => {
              covered.add(msgEl);
              const text = bubbleText(msgEl);
              if (!text) return;
              const { timeStr, rawDate } = pickTimeRaw(msgEl, wrap);
              results.push({
                author,
                time: timeStr,
                rawDate: rawDate || timeStr,
                text,
              });
            });
            return;
          }

          const clone = wrap.cloneNode(true);
          clone
            .querySelectorAll('[data-tid="message-author-name"]')
            .forEach((n) => n.remove());
          clone.querySelectorAll("time").forEach((n) => n.remove());
          const text = clone.innerText?.replace(/\s+\n/g, "\n").trim();
          if (!text) return;
          const { timeStr, rawDate } = pickTimeRaw(null, wrap);
          results.push({
            author,
            time: timeStr,
            rawDate: rawDate || timeStr,
            text,
          });
        });

      // Bubble not in wrapper (rare) — still include.
      leafBubblesIn(fluentRoot).forEach((msgEl) => {
        if (covered.has(msgEl)) return;
        const wrap = msgEl.closest('[data-testid="message-wrapper"]');
        const author =
          wrap
            ?.querySelector('[data-tid="message-author-name"]')
            ?.innerText?.trim() || "";
        if (!author) return;
        const text = bubbleText(msgEl);
        if (!text) return;
        const { timeStr, rawDate } = pickTimeRaw(msgEl, wrap);
        results.push({
          author,
          time: timeStr,
          rawDate: rawDate || timeStr,
          text,
        });
      });

      return results;
    }

    const thread = document.querySelector('[data-tid="messageThread"]');
    if (!thread) return results;

    thread.querySelectorAll('[role="listitem"]').forEach((el) => {
      const author = el
        .querySelector(
          '[data-tid="message-author-name"], [class*="authorName"]',
        )
        ?.innerText?.trim();
      const timeEl = el.querySelector("time");
      const body = el.querySelector(
        '[data-tid="message-body-content"], [class*="messageBody"]',
      );
      if (!body || !author) return;
      const text = body.innerText?.trim();
      if (!text) return;
      const raw =
        timeEl?.getAttribute("datetime") ||
        timeEl?.getAttribute("title") ||
        timeEl?.innerText ||
        "";
      results.push({
        author,
        time: timeEl?.getAttribute("datetime") || timeEl?.innerText || "",
        rawDate: raw,
        text,
      });
    });

    return results;
  });
}

function startOfLocalDay(d) {
  const x = new Date(d);
  if (isNaN(x.getTime())) return null;
  x.setHours(0, 0, 0, 0);
  return x.getTime();
}

function dayStartFromMessage(m) {
  for (const s of [m.rawDate, m.time]) {
    if (!s) continue;
    const t = startOfLocalDay(s);
    if (t != null) return t;
  }
  return null;
}

/** Keep only messages from the *latest calendar day* in the set (based on rawDate/time parse). */
function filterMessagesLastCalendarDay(messages) {
  const dayStarts = messages
    .map((m) => dayStartFromMessage(m))
    .filter((t) => t != null);
  if (!dayStarts.length) return messages;

  const lastDayStart = Math.max(...dayStarts);
  return messages.filter((m) => {
    const ds = dayStartFromMessage(m);
    return ds != null && ds === lastDayStart;
  });
}

/** Move runway + a few parents with overflow to top (enough for Teams, no deep scroll). */
async function scrollChatPaneTowardStart(page) {
  await page.evaluate(() => {
    const base =
      document.querySelector("#chat-pane-list") ||
      document.querySelector('[data-tid="message-pane-list-runway"]') ||
      document.querySelector('[data-tid="messageThread"]');
    if (!base) return;
    let n = base;
    for (let i = 0; i < 4 && n; i++) {
      if (n.scrollHeight > n.clientHeight + 2) n.scrollTop = 0;
      n = n.parentElement;
    }
    base.scrollTop = 0;
  });
}

/**
 * Collect messages then filter *latest calendar day*.
 * Scroll up at most MAX_CHAT_SCROLL_UP times (chat usually already at bottom of thread).
 * @returns {{ messages: Array, latestDate: number|null }} Object with filtered messages and the latest date timestamp
 */
async function scrollThreadAndCollectLastDayMessages(page) {
  await waitForMessagePane(page);
  await page.keyboard.press("End");
  await page.waitForTimeout(DELAY_EXTRA);

  const seen = new Set();
  const merged = [];

  const mergeBatch = async () => {
    const batch = await extractMessagesFromDom(page);
    for (const m of batch) {
      const key = `${m.author}\0${m.rawDate}\0${m.text}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(m);
      }
    }
  };

  // Baseline batch at the bottom of the thread: captures the latest messages
  // in the current viewport before scrolling up unmounts virtualized nodes.
  await mergeBatch();

  // Scroll to top first to ensure the first message is fully rendered in DOM
  await scrollChatPaneTowardStart(page);
  // Increased from 550ms: Teams needs time to mount newly fetched message nodes
  // after the initial scroll before the first extraction.
  await page.waitForTimeout(DELAY_LONG);

  await mergeBatch();

  for (let pass = 0; pass < MAX_CHAT_SCROLL_UP; pass++) {
    await scrollChatPaneTowardStart(page);
    await page.waitForTimeout(DELAY_LONG);
    await mergeBatch();
  }

  const messages = filterMessagesLastCalendarDay(merged);

  // Get the latest date timestamp from filtered messages
  const dayStarts = messages
    .map((m) => dayStartFromMessage(m))
    .filter((t) => t != null);
  const latestDate = dayStarts.length > 0 ? Math.max(...dayStarts) : null;

  return { messages, latestDate };
}

/**
 * Filter messages to only include those from a specific date (by day start timestamp).
 * @param {Array} messages - Array of message objects
 * @param {number} targetDayStart - The day start timestamp to filter by
 * @returns {Array} Filtered messages
 */
function filterMessagesByDate(messages, targetDayStart) {
  if (targetDayStart == null) return messages;
  return messages.filter((m) => {
    const ds = dayStartFromMessage(m);
    return ds != null && ds === targetDayStart;
  });
}

async function sendToGroup(text, groupName) {
  const { context, page } = await openMSTeamWebBrowser(true);

  // --- Chat → open correct group by name ---
  await openGroupChat(page, groupName);
  await page.waitForTimeout(DELAY_LONG);

  // Send the reminder message
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  log(`✅ Sent reminder message: "${text}"`);
  // Wait a bit to ensure message is sent before closing
  await page.waitForTimeout(DELAY_EXTRA);
  // Close the browser context after sending the reminder
  await context.close();
}

/**
 * Send reminder message to the group chat to remind the team with a Cohere-generated message.
 */
async function sendReminder() {
  let message;
  try {
    message = await generateReminderMessage();
  } catch (error) {
    console.warn(`⚠️  Cohere reminder generation failed: ${error.message}. Using fallback.`);
    message = "👋 Daily update reminder — please share your progress!";
  }

  sendToGroup(message, MS_TEAM_GROUP_NAME);
}

/**
 * Read app-data/daily-report.json, build a plain-text Teams/Slack summary and
 * send it to the given group chat via Playwright. Throws if the report JSON is
 * missing or invalid so the caller can warn-and-continue.
 * @param {string} groupName
 */
async function renderTeamReport(groupName) {
  const reportPath = path.join(__dirname, "../../app-data/daily-report.json");
  let raw;
  try {
    raw = fs.readFileSync(reportPath, "utf-8");
  } catch (error) {
    throw new Error(`daily-report.json not found: ${error.message}`);
  }
  let reportData;
  try {
    reportData = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid JSON in daily-report.json: ${error.message}`);
  }

  const normalized = normalizeReportData(reportData);
  const statusEmoji = { Green: "🟢", Yellow: "🟡", Orange: "🟠", Red: "🔴" };
  const statusEmojiChar = statusEmoji[normalized.overallStatus] || "🟢";

  const parts = [];
  parts.push(`Status: ${statusEmojiChar} ${normalized.overallStatus}`);
  parts.push(`Summary: ${normalized.summary}`);
  parts.push(`Issues: ${normalized.issues}`);

  const summary = parts.join(" - ");

  await sendToGroup(summary, groupName);
}

module.exports = { run, sendReminder, renderTeamReport };

if (require.main === module) {
  run().catch(console.error);
}
