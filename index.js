/**
 * Pipeline:
 *  1. Scrape today's messages from MS Teams  (ms-team.js)
 *  2. Extract the last date from app-data/messages.json
 *  3. Sanitize the message log
 *  4. Build data prompt (JSON-request, no CSS/HTML embedding)
 *  5. Generate structured report JSON via Cohere AI engine
 *  6. Render final branded HTML locally and validate before sending
 *  7. (Optional) Send formatted report summary to a Teams group via renderTeamReport (MS_TEAM_REPORT_TO_GROUP)
 */
const isDemoFlag = process.argv.includes("--demo");
if (isDemoFlag) {
  process.env.DEMO_MODE = "true";
}

require("./src/utils/env-loader").loadEnv();
const { PAGE_LOAD_DEFAULT } = require("./src/utils/timeouts");
const path = require("path");
const fs = require("fs");
const readline = require("readline");
const { chromium } = require("playwright");
const { run: runTeams, sendReminder, renderTeamReport } = require("./src/services/ms-team");
const {
  extractLastDateFromMessages,
  getReportTitle,
  log,
} = require("./src/utils/index");
const { sanitizeText, writeReport } = require("./src/utils/sanitize");
const { buildPrompt } = require("./src/templates/prompt-template");
const { renderReportHtml } = require("./src/templates/render-report");
const { generateReportData } = require("./src/services/cohere");
const { run: runZimbra } = require("./src/services/zimbra-send-mail");

if (process.env.DEMO_MODE === "true") {
  process.env.COMPANY = process.env.COMPANY || "Demo Company";
  process.env.CLIENT = process.env.CLIENT || "Demo Client";
  process.env.PROJECT = process.env.PROJECT || "Demo Project";
  process.env.FROM_NAME = process.env.FROM_NAME || "Demo PM";
  process.env.PROJECT_START_DATE = process.env.PROJECT_START_DATE || "2026/01/01";
}

const isDemoMode = process.env.DEMO_MODE === "true";

// ── Email delivery fallback ──────────────────────────────────────────────

// All two params must be present (non-empty) for the Zimbra mail flow.
// EMAIL_USER/EMAIL_PASS are no longer stored; Zimbra login is manual and
// the session persists in .zimbra-session/.
function canSendEmail() {
  return ["ZIMBRA_URL", "FROM_NAME"].every(
    (key) => (process.env[key] || "").trim() !== "",
  );
}

async function openReportInBrowser(reportFilename) {
  const browser = await chromium.launch({ headless: false });
  const page = await browser.newPage();
  await page.goto(`file://${path.resolve(reportFilename)}`, {
    waitUntil: "load",
    timeout: PAGE_LOAD_DEFAULT,
  });
  log(`👁️ Report opened in browser: ${reportFilename}`);

  // Keep the window open for the user; only block when stdin is interactive.
  if (process.stdin.isTTY) {
    await new Promise((resolve) => {
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      rl.question("Press Enter to close the browser: ", () => {
        rl.close();
        resolve();
      });
    });
  }
  await browser.close();
}

// ── Demo mode: load committed fixture messages into app-data ─────────────

async function setupDemoMessages() {
  const appDataDir = path.join(__dirname, "app-data");
  fs.mkdirSync(appDataDir, { recursive: true });
  const srcJson = path.join(
    __dirname,
    "src/tests/fixtures/demo-messages.json",
  );
  const srcTxt = path.join(
    __dirname,
    "src/tests/fixtures/demo-messages.txt",
  );
  fs.copyFileSync(srcJson, path.join(appDataDir, "messages.json"));
  fs.copyFileSync(srcTxt, path.join(appDataDir, "messages.txt"));
  log("📦 Demo mode: loaded committed fixture messages into app-data/");
}


// ── Main pipeline ─────────────────────────────────────────────────────────

async function main(notifyOnly = false) {
  if (notifyOnly) {
    log(
      "🚀 Running in notify-only mode. Only sending reminder to MS Teams.",
    );
    await sendReminder();
    return;
  }

  if (isDemoMode) {
    await setupDemoMessages();
  } else {
    await runTeams();
  }
  const reportDate = extractLastDateFromMessages(
    path.join(__dirname, "app-data/messages.json"),
  );
  const reportFilename = path.join(
    __dirname,
    `app-data/report_${reportDate.replace(/\//g, "-")}.html`,
  );
  const emailSubject = getReportTitle(reportDate);
  log("📧 Email subject:", emailSubject);

  const dailyReportText = fs.readFileSync(
    path.join(__dirname, "app-data/messages.txt"),
    "utf-8",
  );
  if (!dailyReportText.trim()) {
    console.info("No message log on MS Team found. Exit!");
    process.exit(1);
  }

  const { sanitizedText, report } = sanitizeText(dailyReportText);
  writeReport(report);

  const prompt = buildPrompt(reportDate, sanitizedText);
  fs.writeFileSync(
    path.join(__dirname, "app-data/prompt_sent.txt"),
    prompt,
    "utf-8",
  );

  // Generate structured report JSON via the Cohere AI engine, then render
  // final branded HTML locally. On parse failure, save raw response
  // for debugging and abort before sending.
  let reportData;

  if (isDemoMode) {
    reportData = JSON.parse(
      fs.readFileSync(
        path.join(__dirname, "src/tests/fixtures/demo-report-data.json"),
        "utf-8",
      ),
    );
    log("📦 Using committed demo report data fixture.");
  } else {
    try {
      reportData = await generateReportData(prompt);
    } catch (error) {
      const raw =
        error?.rawResponse ??
        error?.rawJsonText ??
        error?.response?.data ??
        error?.cause?.rawResponse ??
        "";
      if (raw) {
        const debugPath = path.join(
          __dirname,
          `app-data/llm_raw_response_cohere.txt`,
        );
        try {
          const payload =
            typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
          fs.writeFileSync(debugPath, payload, "utf-8");
          console.error(`   Raw response saved to: ${debugPath}`);
        } catch (_) {}
      }
      const snippet =
        typeof raw === "string" ? raw.slice(0, 500) : JSON.stringify(raw).slice(0, 500);
      if (snippet) console.error(`   Raw response snippet: ${snippet}`);
      throw new Error(
        `Failed to obtain/parse report JSON from Cohere: ${error?.message || error}`,
      );
    }
  }

  // Persist the generated report JSON for later reuse.
  fs.writeFileSync(
    path.join(__dirname, "app-data/daily-report.json"),
    JSON.stringify(reportData, null, 2),
    "utf-8",
  );
  log(`💾 Report JSON saved: app-data/daily-report.json`);

  const html = renderReportHtml(reportData, {
    emailSubject,
    reportTitle: process.env.PROJECT || emailSubject,
    company: process.env.COMPANY,
    client: process.env.CLIENT,
    author: process.env.FROM_NAME,
    reportDate,
  });
  fs.mkdirSync(path.dirname(reportFilename), { recursive: true });
  fs.writeFileSync(reportFilename, html, "utf-8");

  // Read the generated report file and verify it is valid HTML content.
  const reportContent = fs.readFileSync(reportFilename, "utf-8").trim();
  const htmlStart = reportContent.slice(0, 200);
  const isHtml =
    /^<!DOCTYPE\s+html/i.test(reportContent) ||
    /^<html[\s>]/i.test(reportContent) ||
    /<html[\s>]/i.test(reportContent);
  if (!isHtml) {
    console.error("❌ Generated report is not valid HTML content.");
    console.error(`   File: ${reportFilename}`);
    console.error(`   First 200 chars: ${htmlStart}`);
    process.exit(1);
  }
  log(`✅ Report validated as HTML: ${reportFilename}`);

  if (isDemoMode) {
    log(`📄 Demo report generated: ${reportFilename}`);
    return;
  }

  // Optional: send formatted report summary to a Teams group via Playwright.
  if (process.env.MS_TEAM_REPORT_TO_GROUP) {
    try {
      await renderTeamReport(process.env.MS_TEAM_REPORT_TO_GROUP);
    } catch (error) {
      console.warn(`⚠️  Failed to send report to Teams group "${process.env.MS_TEAM_REPORT_TO_GROUP}": ${error.message}`);
    }
  }


  if (canSendEmail()) {
    await runZimbra(emailSubject, reportFilename);
  } else {
    log(
      "ℹ️ Opening the report in the browser instead of emailing.",
    );
    await openReportInBrowser(reportFilename);
  }
}

const notifyOnly = process.argv.includes("--notify");

main(notifyOnly).catch((error) => {
  // Services already log a concise reason; never dump the full request/response.
  console.error(`❌ Pipeline failed: ${error?.message || error}`);
  if (error?.cause) console.error(`   Cause: ${error.cause.message || error.cause}`);
  process.exit(1);
});
