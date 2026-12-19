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
  let text = "STEP 4 — Human Resources. Return entries in `humanResources` with fields: name, role, billable (boolean), effort (0-100).\n";
  text += "1. Roster & Hard Caps (these are STRICT MAXIMUMS, NOT default or target values):\n";
  text += "- Fixed people (always included regardless of daily log):\n";
  for (const p of hrFixedPeople) {
    const billableLabel = p.billable ? "true" : "false";
    text += `    • ${p.name} — ${p.role}, billable = ${billableLabel}, maxEffort = ${p.maxEffort}%\n`;
  }
  text += "- Conditional people (only appear if found in the log):\n";
  for (const p of hrConditionalPeople) {
    const billableLabel = p.billable ? "true" : "false";
    text += `    • If "${p.name}" exists, Role is always "${p.role}", billable = ${billableLabel}, maxEffort = ${p.maxEffort}%\n`;
  }
  text += "- Billable rule: `billable = true` ONLY for people explicitly listed above with billable = true/Yes.";
  text += " Any person in the daily log who is NOT in either roster (fixed or conditional), OR is listed with billable = false/No, must have `billable = false`.";
  text += " Never default anyone to billable = true.\n";
  text += "2. Effort Scoring Rubric (evaluate ONLY from observable work evidence in the daily log — do NOT assume higher effort based on job title or seniority):\n";
  text += "- Casual chat only / no work-related content: 5% - 10%\n";
  text += "- Brief coordination, scheduling, or 1-2 short work replies (no formal daily report): 10% - 20%\n";
  text += "- Active technical discussion, reviewing, or partial task updates: 25% - 45%\n";
  text += "- Full daily report with moderate hands-on tasks: 50% - 75%\n";
  text += "- Full daily report with heavy, complex technical deliverables / multiple tasks completed: 80% - 100%\n";

  text += "Rules for Effort Calculation:\n";
  text += "- First, score the person using the Rubric above based solely on their work output in the log.\n";
  text += "- Second, cap the final integer at their `maxEffort` (`min(rubricScore, maxEffort)`).\n";
  text += "- Never assign `maxEffort` unless the person's actual daily log activity strictly meets the highest tier of the rubric.\n";
  text += "- Do NOT include any Effort Rationale or explanation field.";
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
    STEP4: buildStep4Text(),
    DAILY_REPORT: dailyReportText,
  };
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
  );
}

module.exports = { buildPrompt };
