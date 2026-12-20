const path = require("path");
const fs = require("fs");
require("../utils/env-loader").loadEnv();

const company = process.env.COMPANY || "Company";
const author = process.env.FROM_NAME || "Khiem Nguyen";

// ── Human Resources config from .env ─────────────────────────────────────────
// Format: Name:Role:MaxEffort:Billable (fixed people, Billable = Yes or No)
const hrFixedPeople = (process.env.HR_FIXED_PEOPLE || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map((entry) => {
    const parts = entry.split(":").map((s) => s.trim());
    const [name, role, maxEffort, billable] = parts;
    const effort = Math.max(1, Math.min(100, parseInt(maxEffort, 10) || 100));
    const isBillable = billable === "Yes";
    return { name, role, maxEffort: effort, billable: isBillable };
  });

// Format: Name:Role:MaxEffort[:Billable] (conditional people, Billable = Yes or No, optional)
const hrConditionalPeople = (process.env.HR_CONDITIONAL_PEOPLE || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map((entry) => {
    const parts = entry.split(":").map((s) => s.trim());
    const [name, role, maxEffort, billable] = parts;
    const effort = Math.max(1, Math.min(100, parseInt(maxEffort, 10) || 10));
    const isBillable = billable === "Yes";
    return { name, role, maxEffort: effort, billable: isBillable };
  });

function buildStep4Text() {
  let text = "";
  for (const p of hrFixedPeople) {
    const billableLabel = p.billable ? "true" : "false";
    text += `    • ${p.name} — ${p.role}, billable = ${billableLabel}, maxEffort = ${p.maxEffort}%\n`;
  }
  text += "- Conditional people (only appear if found in the log):\n";
  for (const p of hrConditionalPeople) {
    const billableLabel = p.billable ? "true" : "false";
    text += `    • If "${p.name}" exists, Role is always "${p.role}", billable = ${billableLabel}, maxEffort = ${p.maxEffort}%\n`;
  }
  return text;
}

function buildPrompt(_reportDate, dailyReportText) {
  const template = fs.readFileSync(path.join(__dirname, "prompt.txt"), "utf8");
  // Single-pass substitution with a function replacer: scraped chat text may
  // contain `$&`, `$1`, `$$` (prices, regex, shell snippets) which String.replace
  // would otherwise expand, and inserted text is never re-scanned for placeholders.
  const values = {
    COMPANY: company,
    AUTHOR: author,
    STEP4_HR_TABLE: buildStep4Text(),
    DEFAULT_HR_ROLE: (process.env.DEFAULT_HR_ROLE || "Team Member").trim() || "Team Member",
    DAILY_REPORT: dailyReportText,
  };
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
  );
}

module.exports = { buildPrompt };
