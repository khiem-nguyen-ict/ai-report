const assert = require("node:assert");

// Pin the default display format so .env cannot change test results.
process.env.DISPLAY_DATE_FORMAT = "DD/MM/YYYY";

const {
  renderReportHtml,
  normalizeReportData,
  extractJsonFromText,
  parseReportJson,
  escapeHtml,
} = require("../templates/render-report");

const { formatDisplayDate, getReportTitle, log } = require("../utils");

// Pin the default HR role so .env cannot change test results.
// Must run after the require above: env-loader populates DEFAULT_HR_ROLE
// from .env at module load time, so deleting before require is ineffective.
delete process.env.DEFAULT_HR_ROLE;

function test(name, fn) {
  try {
    fn();
    log(`✅ ${name}`);
  } catch (err) {
    console.error(`❌ ${name}`);
    console.error(err.message);
    process.exitCode = 1;
  }
}

const sample = {
  overallStatus: "Yellow",
  summary: "Sprint review prep.",
  issues: "GPU shortage",
  actions: ["Order more GPUs"],
  taskGroups: [
    {
      category: "Infra",
      items: [
        {
          description: "Set up CI",
          status: "On-Going",
          expectedDate: "2026-11-20",
        },
      ],
    },
  ],
  humanResources: [
    { name: "Alice", role: "Engineer", billable: true, effort: 80 },
  ],
};

const meta = {
  emailSubject: "Daily Report",
  reportTitle: "Project X",
  company: "Acme",
  client: "Globex",
  author: "Khiem",
  reportDate: "2026-11-11",
};

// ── escapeHtml ──────────────────────────────────────────────────────────────
test("escapeHtml escapes & < > \" '", () => {
  assert.strictEqual(
    escapeHtml(`<a href="x">Tom & 'Jerry'</a>`),
    "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;",
  );
});

test("escapeHtml handles null/undefined", () => {
  assert.strictEqual(escapeHtml(null), "");
  assert.strictEqual(escapeHtml(undefined), "");
});

// ── extractJsonFromText / parseReportJson ───────────────────────────────────
test("extractJsonFromText strips ```json fences", () => {
  assert.strictEqual(extractJsonFromText('```json\n{"a":1}\n```'), '{"a":1}');
});

test("extractJsonFromText extracts object surrounded by prose", () => {
  assert.strictEqual(
    extractJsonFromText('Here you go: {"a":1} hope it helps'),
    '{"a":1}',
  );
});

test("extractJsonFromText returns empty string for non-string input", () => {
  assert.strictEqual(extractJsonFromText(null), "");
  assert.strictEqual(extractJsonFromText(42), "");
});

test("parseReportJson parses fenced JSON", () => {
  const parsed = parseReportJson("```json\n" + JSON.stringify(sample) + "\n```");
  assert.strictEqual(parsed.overallStatus, "Yellow");
});

test("parseReportJson throws when there is no JSON object", () => {
  assert.throws(() => parseReportJson("no json here"), /JSON/);
});

test("parseReportJson attaches rawJsonText on invalid JSON", () => {
  try {
    parseReportJson("{ not valid json }");
    assert.fail("expected parseReportJson to throw");
  } catch (err) {
    assert.ok(/Invalid JSON/.test(err.message));
    assert.strictEqual(err.rawJsonText, "{ not valid json }");
  }
});

// ── normalizeReportData ─────────────────────────────────────────────────────
test("normalizeReportData coerces effort string and clamps to 0-100", () => {
  const n = normalizeReportData({
    humanResources: [
      { name: "A", effort: "80" },
      { name: "B", effort: 250 },
      { name: "C", effort: -5 },
      { name: "D", effort: "abc" },
    ],
  });
  assert.deepStrictEqual(
    n.humanResources.map((p) => p.effort),
    [80, 100, 0, 0],
  );
});

test("normalizeReportData defaults unknown status to Green and normalizes case", () => {
  assert.strictEqual(normalizeReportData({ overallStatus: "purple" }).overallStatus, "Green");
  assert.strictEqual(normalizeReportData({ overallStatus: "RED" }).overallStatus, "Red");
});

test("normalizeReportData defaults empty summary/issues and wraps string actions", () => {
  const n = normalizeReportData({ summary: "", issues: "  ", actions: "Do X" });
  assert.strictEqual(n.summary, "No summary provided.");
  assert.strictEqual(n.issues, "None");
  assert.deepStrictEqual(n.actions, ["Do X"]);
});

test("normalizeReportData filters empty groups/items and normalizes task status", () => {
  const n = normalizeReportData({
    taskGroups: [
      { category: "", items: [{ description: "x" }] },
      { category: "Empty", items: [] },
      { category: "Blank item", items: [{ description: "  " }] },
      {
        category: "Ok",
        items: [
          { description: "t1", status: "done", expectedDate: "" },
          { description: "t2", status: "whatever", expectedDate: "soon" },
        ],
      },
    ],
  });
  assert.strictEqual(n.taskGroups.length, 1);
  assert.strictEqual(n.taskGroups[0].items[0].status, "Done");
  assert.strictEqual(n.taskGroups[0].items[0].expectedDate, null);
  assert.strictEqual(n.taskGroups[0].items[1].status, "On-Going");
  assert.strictEqual(n.taskGroups[0].items[1].expectedDate, "soon");
});

test("normalizeReportData defaults role and handles billable variants", () => {
  const n = normalizeReportData({
    humanResources: [
      { name: "A", billable: "Yes" },
      { name: "B", billable: false },
      { name: "", role: "ignored" },
    ],
  });
  assert.strictEqual(n.humanResources.length, 2);
  assert.strictEqual(n.humanResources[0].role, "Team Member");
  assert.strictEqual(n.humanResources[0].billable, true);
  assert.strictEqual(n.humanResources[1].billable, false);
});

test("normalizeReportData honors DEFAULT_HR_ROLE override", () => {
  const prev = process.env.DEFAULT_HR_ROLE;
  process.env.DEFAULT_HR_ROLE = "X";
  try {
    const n = normalizeReportData({ humanResources: [{ name: "A" }] });
    assert.strictEqual(n.humanResources[0].role, "X");
  } finally {
    if (prev === undefined) delete process.env.DEFAULT_HR_ROLE;
    else process.env.DEFAULT_HR_ROLE = prev;
  }
});

test("normalizeReportData tolerates non-object input", () => {
  for (const bad of [null, undefined, [], "str", 5]) {
    const n = normalizeReportData(bad);
    assert.strictEqual(n.overallStatus, "Green");
    assert.deepStrictEqual(n.taskGroups, []);
    assert.deepStrictEqual(n.humanResources, []);
  }
});

// ── renderReportHtml ────────────────────────────────────────────────────────
test("renderReportHtml produces a complete HTML doc with no leftover placeholders", () => {
  const html = renderReportHtml(sample, meta);
  assert.ok(/^<!DOCTYPE html/i.test(html.trim()));
  assert.ok(/<html[\s>]/i.test(html));
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(html), "leftover placeholder found");
});

test("renderReportHtml injects brand CSS and replaces the stub comment", () => {
  const html = renderReportHtml(sample, meta);
  assert.ok(html.includes("#279dd8"));
  assert.ok(!html.includes("PASTE THE FULL CSS"));
});

test("renderReportHtml avoids static inline styles in favor of brand CSS classes", () => {
  const html = renderReportHtml(sample, meta);
  const body = html.slice(html.indexOf("<body>"));
  const inlineStyles = body.match(/style="[^"]*"/g) || [];
  assert.ok(
    inlineStyles.every((attr) => /^style="width:\d+%"$/.test(attr)),
    `unexpected static inline styles found: ${inlineStyles.join(", ")}`,
  );
  assert.ok(html.includes("border-left: 4px solid #ffcc16;"));
  assert.ok(html.includes('<td class="text-center">1</td>'));
  assert.ok(html.includes('<td class="text-center"><span class="billable">&#10003;</span></td>'));
});

test("renderReportHtml renders badge, task, effort bar and footer", () => {
  const html = renderReportHtml(sample, meta);
  assert.ok(html.includes("badge-yellow"));
  assert.ok(html.includes("Set up CI <b>(On-Going). Expected: 20/11/2026</b>"));
  assert.ok(html.includes('style="width:80%"'));
  assert.ok(html.includes("billable"));
  assert.ok(/Prepared by <strong>Khiem<\/strong>/.test(html));
  assert.ok(html.includes("11/11/2026"));
  assert.ok(html.includes("Acme"));
  assert.ok(html.includes("Globex"));
});

test("renderReportHtml renders Client meta row right after Company", () => {
  const html = renderReportHtml(sample, meta);
  const companyIdx = html.indexOf(">Company:<");
  const clientIdx = html.indexOf(">Client:<");
  const projectIdx = html.indexOf(">Project:<");
  assert.ok(companyIdx !== -1 && clientIdx !== -1 && projectIdx !== -1);
  assert.ok(companyIdx < clientIdx, "Client must come after Company");
  assert.ok(clientIdx < projectIdx, "Client must come before Project");
});

test("renderReportHtml falls back to a dash when client is empty", () => {
  const html = renderReportHtml(sample, { ...meta, client: "  " });
  assert.ok(html.includes(">Client:<"));
  assert.ok(html.includes("&nbsp;-"));
});

test("renderReportHtml escapes untrusted content (XSS)", () => {
  const evil = {
    ...sample,
    summary: "<script>alert(1)</script>",
    taskGroups: [
      {
        category: "<img src=x onerror=1>",
        items: [{ description: "<b>bold</b>", status: "Done" }],
      },
    ],
    humanResources: [{ name: "<i>Eve</i>", role: "r", billable: false, effort: 10 }],
  };
  const html = renderReportHtml(evil, {
    ...meta,
    emailSubject: "<x>",
    client: "<script>alert(2)</script>",
  });
  assert.ok(!html.includes("<script>alert(1)"));
  assert.ok(!html.includes("<script>alert(2)"));
  assert.ok(html.includes("&lt;script&gt;alert(2)&lt;/script&gt;"));
  assert.ok(!html.includes("<img src=x"));
  assert.ok(!html.includes("<i>Eve</i>"));
  assert.ok(html.includes("&lt;script&gt;"));
});

test("renderReportHtml renders fallbacks for empty data", () => {
  const html = renderReportHtml({}, meta);
  assert.ok(html.includes("No tasks reported"));
  assert.ok(html.includes("No human resources reported"));
  assert.ok(html.includes("<li>None</li>"));
  assert.ok(html.includes("badge-green"));
});

test("renderReportHtml does not mangle `$` sequences in content", () => {
  const data = {
    ...sample,
    summary: "Cost was $& and $1 and $$ total",
  };
  const html = renderReportHtml(data, meta);
  assert.ok(html.includes("Cost was $&amp; and $1 and $$ total"));
});

test("renderReportHtml does not re-expand placeholders found in content", () => {
  const data = {
    ...sample,
    summary: "literal {{HR_ROWS}} and {{TASK_PROGRESS}} text",
  };
  const html = renderReportHtml(data, meta);
  assert.ok(html.includes("literal {{HR_ROWS}} and {{TASK_PROGRESS}} text"));
  // HR table must still render exactly one Alice row
  assert.strictEqual(html.split("Alice").length - 1, 1);
});

// ── Progress bar ────────────────────────────────────────────────────────────
test("renderReportHtml renders progress bar with computed percent", () => {
  const prevStart = process.env.PROJECT_START_DATE;
  const prevEnd = process.env.PROJECT_END_DATE;
  process.env.PROJECT_START_DATE = "2026-01-01";
  process.env.PROJECT_END_DATE = "2026-01-10";
  try {
    const html = renderReportHtml(sample, {
      ...meta,
      reportDate: "2026-01-06",
    });
    assert.ok(html.includes('style="width:56%"'));
    assert.ok(html.includes("01/01/2026 → 06/01/2026"));
    assert.ok(html.includes("→ 10/01/2026"));
    assert.ok(html.includes("progress-bar"));
  } finally {
    if (prevStart === undefined) delete process.env.PROJECT_START_DATE;
    else process.env.PROJECT_START_DATE = prevStart;
    if (prevEnd === undefined) delete process.env.PROJECT_END_DATE;
    else process.env.PROJECT_END_DATE = prevEnd;
  }
});

test("renderReportHtml renders no progress bar when end date is missing", () => {
  const prevEnd = process.env.PROJECT_END_DATE;
  delete process.env.PROJECT_END_DATE;
  try {
    const html = renderReportHtml(sample, {
      ...meta,
      reportDate: "2026-01-06",
    });
    // No end date => progress effort bar is omitted entirely (not rendered as 0%)
    assert.ok(!html.includes('<div class="effort-bar">\n  <div class="bar-track">'));
    assert.ok(html.includes("→ N/A"));
  } finally {
    if (prevEnd !== undefined) process.env.PROJECT_END_DATE = prevEnd;
  }
});

test("renderReportHtml renders dashes when start date is missing", () => {
  const prevStart = process.env.PROJECT_START_DATE;
  const prevEnd = process.env.PROJECT_END_DATE;
  delete process.env.PROJECT_START_DATE;
  delete process.env.PROJECT_END_DATE;
  try {
    const html = renderReportHtml(sample, meta);
    assert.ok(html.includes("div class=\"progress-bar\""));
    assert.ok(html.includes("- → 11/11/2026"));
    assert.ok(html.includes("→ N/A"));
  } finally {
    if (prevStart !== undefined) process.env.PROJECT_START_DATE = prevStart;
    if (prevEnd !== undefined) process.env.PROJECT_END_DATE = prevEnd;
  }
});

// ── Display format ──────────────────────────────────────────────────────────
test("renderReportHtml honors DISPLAY_DATE_FORMAT override", () => {
  process.env.DISPLAY_DATE_FORMAT = "MM/DD/YYYY";
  try {
    const html = renderReportHtml(sample, { ...meta, reportDate: "2026-12-03" });
    assert.ok(html.includes("12/03/2026")); // header/footer report date
    assert.ok(html.includes("11/20/2026")); // task expected date
  } finally {
    process.env.DISPLAY_DATE_FORMAT = "DD/MM/YYYY";
  }
});

test("renderReportHtml passes non-date expected dates through unchanged", () => {
  const html = renderReportHtml(
    {
      ...sample,
      taskGroups: [
        {
          category: "Infra",
          items: [
            { description: "Ship soon", status: "On-Going", expectedDate: "soon" },
            { description: "TBD", status: "On-Going", expectedDate: "N/A" },
          ],
        },
      ],
    },
    meta,
  );
  assert.ok(html.includes("<b>(On-Going). Expected: soon</b>"));
  assert.ok(html.includes("<b>(On-Going). Expected: N/A</b>"));
});

// ── Shared date formatter (utils) ───────────────────────────────────────────

test("formatDisplayDate applies configured tokens", () => {
  assert.strictEqual(formatDisplayDate("2026-11-20"), "20/11/2026");
  assert.strictEqual(formatDisplayDate("2026-11-20", "DD-MM-YYYY"), "20-11-2026");
  assert.strictEqual(
    formatDisplayDate("2026-11-20", "YYYY.MM.DD"),
    "2026.11.20",
  );
  assert.strictEqual(formatDisplayDate("2026-11-20", "DD/MM/YY"), "20/11/26");
  assert.strictEqual(formatDisplayDate(new Date(2026, 10, 20)), "20/11/2026");
});

test("formatDisplayDate ignores invalid formats and non-date input", () => {
  process.env.DISPLAY_DATE_FORMAT = "not-a-format";
  try {
    assert.strictEqual(formatDisplayDate("2026-11-20"), "20/11/2026");
  } finally {
    process.env.DISPLAY_DATE_FORMAT = "DD/MM/YYYY";
  }
  assert.strictEqual(formatDisplayDate("soon"), "soon");
  assert.strictEqual(formatDisplayDate(""), "");
});

test("getReportTitle formats the report date in the email subject", () => {
  const keys = [
    "COMPANY",
    "CLIENT",
    "PROJECT",
    "PROJECT_START_DATE",
    "DISPLAY_DATE_FORMAT",
  ];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.COMPANY = "Acme";
  process.env.CLIENT = "Globex";
  process.env.PROJECT = "Project X";
  process.env.PROJECT_START_DATE = "2026-01-01";
  process.env.DISPLAY_DATE_FORMAT = "DD/MM/YYYY";
  try {
    const title = getReportTitle("2026-11-11");
    assert.ok(title.includes("Daily Report on 11/11/2026"));
  } finally {
    for (const key of keys) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  }
});
