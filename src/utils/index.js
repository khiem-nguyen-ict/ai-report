const fs = require("fs");
const path = require("path");
require("./env-loader").loadEnv();

/** Write a log line to the console. */
function log(...args) {
  console.log(...args);
}

// Clean up stale browser lock files to avoid ProcessSingleton errors
function cleanupStaleBrowserFiles(dir) {
  const lockFiles = ["SingletonLock", "SingletonSocket", "SingletonCookie"];
  for (const file of lockFiles) {
    const filePath = path.join(dir, file);
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        log(`🗑️  Removed stale file: ${file}`);
      }
    } catch (err) {
      console.warn(`⚠️  Could not remove ${file}: ${err.message}`);
    }
  }
}

function extractLastDateFromMessages(
  messagesPath = path.join(__dirname, "../../app-data/messages.json"),
) {
  const messages = JSON.parse(fs.readFileSync(messagesPath, "utf-8"));
  let latest = null;
  for (const m of messages) {
    for (const s of [m.rawDate, m.time]) {
      if (!s) continue;
      const d = new Date(s);
      if (!isNaN(d.getTime()) && (!latest || d > latest)) latest = d;
    }
  }
  if (!latest) latest = new Date();
  const yyyy = latest.getFullYear();
  const mm = String(latest.getMonth() + 1).padStart(2, "0");
  const dd = String(latest.getDate()).padStart(2, "0");
  return `${yyyy}/${mm}/${dd}`;
}

function getCurrentWeekAndSprint(inputDate = new Date()) {
  const startDateStr = process.env.PROJECT_START_DATE;
  log(
    "📅 Calculating week and sprint based on PROJECT_START_DATE:",
    startDateStr,
  );
  const weeksPerSprint =
    parseInt(process.env.NUMBER_OF_WEEKS_PER_SPRINT, 10) || 2;
  const startSprint = parseInt(process.env.START_SPRINT, 10) || 0;
  log(
    "⚙️  Configuration - weeksPerSprint:",
    weeksPerSprint,
    "startSprint:",
    startSprint,
  );
  const startWeek = parseInt(process.env.START_WEEK, 10) || 1;
  log("⚙️  Configuration - startWeek:", startWeek);

  if (!startDateStr) {
    throw new Error("PROJECT_START_DATE is not defined in .env");
  }

  const startDate = new Date(startDateStr);
  const currentDate = new Date(inputDate);
  log(
    "📅 Current date for calculation:",
    currentDate.toISOString().split("T")[0],
  );

  if (isNaN(startDate.getTime())) {
    throw new Error("Invalid PROJECT_START_DATE format. Use yyyy/mm/dd");
  }

  // Normalize to UTC midnight to avoid timezone issues
  const startUtc = Date.UTC(
    startDate.getFullYear(),
    startDate.getMonth(),
    startDate.getDate(),
  );
  const currentUtc = Date.UTC(
    currentDate.getFullYear(),
    currentDate.getMonth(),
    currentDate.getDate(),
  );

  const diffMs = currentUtc - startUtc;

  if (diffMs < 0) {
    return { week: 0, sprint: 0 };
  }

  const diffDays = Math.floor(diffMs / (24 * 60 * 60 * 1000));
  const week = Math.floor(diffDays / 7) + startWeek;
  log("Number of days is ", diffDays);
  log("Number of weeks is ", Math.floor(diffDays / 7));
  log("Date diffs = ", diffMs, "ms");

  const sprint = Math.floor((week - startWeek) / weeksPerSprint) + startSprint;

  return { week, sprint };
}

const DEFAULT_DISPLAY_DATE_FORMAT = "DD/MM/YYYY";
const DISPLAY_DATE_TOKEN_PATTERN = /YYYY|YY|MM|DD/;

/** Resolve the configured display format, falling back to the default. */
function resolveDisplayDateFormat(format) {
  const value = String(format ?? process.env.DISPLAY_DATE_FORMAT ?? "").trim();
  if (!DISPLAY_DATE_TOKEN_PATTERN.test(value)) {
    return DEFAULT_DISPLAY_DATE_FORMAT;
  }
  return value;
}

/**
 * Format a date for display using YYYY/YY/MM/DD tokens.
 * Non-date input is returned unchanged, so LLM free text such as "soon"
 * passes through safely.
 */
function formatDisplayDate(input, format) {
  if (input == null || input === "") return "";
  let date;
  if (input instanceof Date) {
    date = Number.isNaN(input.getTime()) ? null : input;
  } else {
    const raw = String(input).trim();
    if (!raw) return "";
    // Parse bare dates as local midnight so ISO date-only strings do not
    // shift a day in timezones behind UTC.
    const dateOnly = raw.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
    if (dateOnly) {
      const year = Number(dateOnly[1]);
      const month = Number(dateOnly[2]);
      const day = Number(dateOnly[3]);
      const parsed = new Date(year, month - 1, day);
      date =
        parsed.getFullYear() === year &&
        parsed.getMonth() === month - 1 &&
        parsed.getDate() === day
          ? parsed
          : null;
    } else {
      date = new Date(raw);
      if (Number.isNaN(date.getTime())) date = null;
    }
  }
  if (!date) return String(input);

  const fmt = resolveDisplayDateFormat(format);
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return fmt
    .replace(/YYYY/g, year)
    .replace(/YY/g, year.slice(-2))
    .replace(/MM/g, month)
    .replace(/DD/g, day);
}

/** Current local weekday name, e.g. "Thursday". */
function getCurrentDayOfWeek() {
  return new Date().toLocaleDateString("en-US", { weekday: "long" });
}

function getReportTitle(date = new Date()) {
  const r = getCurrentWeekAndSprint(date);
  return `[${process.env.COMPANY}][${process.env.CLIENT}] ${process.env.PROJECT} - Daily Report on ${formatDisplayDate(date)} - Week #${r.week}, Sprint #${r.sprint}`;
}

module.exports = {
  cleanupStaleBrowserFiles,
  extractLastDateFromMessages,
  formatDisplayDate,
  getCurrentWeekAndSprint,
  getReportTitle,
  getCurrentDayOfWeek,
  log,
};
