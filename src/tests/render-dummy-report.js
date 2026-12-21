const fs = require("fs");
const path = require("path");
const { renderReportHtml } = require("../templates/render-report");

const FIXTURE_PATH = path.join(__dirname, "fixtures", "dummy-report-data.json");
const OUTPUT_DIR = path.join(__dirname, "../../app-data/pages");
const OUTPUT_PATH = path.join(OUTPUT_DIR, "dummy-report.html");

async function main() {
  const reportData = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8"));

  const meta = {
    emailSubject: "[CI] Daily Report Dummy",
    reportTitle: "Project X - Daily Report (CI dummy)",
    company: process.env.COMPANY ?? "Acme",
    client: process.env.CLIENT ?? "Globex",
    author: process.env.FROM_NAME ?? "CI Pipeline",
    reportDate: process.env.REPORT_DATE ?? "2026-06-15",
  };

  const html = renderReportHtml(reportData, meta);

  if (
    !/<!DOCTYPE html/i.test(html.trim()) &&
    !/<html[\s>]/i.test(html)
  ) {
    throw new Error("Rendered output is not a complete HTML document.");
  }

  if (/\{\{[A-Z_]+\}\}/.test(html)) {
    throw new Error("Rendered output contains leftover placeholders.");
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, html, "utf8");

  console.log("✅  Wrote dummy report to", OUTPUT_PATH);
}

main().catch((err) => {
  console.log("❌  ", err.message);
  process.exit(1);
});
