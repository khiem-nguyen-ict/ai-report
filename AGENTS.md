# AGENTS.md

Guidance for coding agents working in this repository.

---

## 📍 Quick Direction Map

| Goal | Entry Point | Key Files |
|------|-------------|-----------|
| **Run full pipeline** | `./run.sh` or `node index.js` | `index.js` → `src/services/ms-team.js` → `src/utils/sanitize.js` → `src/templates/prompt-template.js` → `src/services/cohere.js` → `src/templates/render-report.js` → `src/services/zimbra-send-mail.js` (+ optional `renderTeamReport` Teams delivery via `MS_TEAM_REPORT_TO_GROUP`) |
| **Notify-only (Teams reminder)** | `./run.sh --notify` or `node index.js --notify` | `index.js` → `src/services/ms-team.js:sendReminder()` |
| **Run offline tests** | `npm test` | `src/tests/test-sanitize.js`, `test-render-report.js`, `test-prompt-template.js` |
| **Test Cohere API** | `node src/tests/cohere-test.js` | `src/tests/cohere-test.js` → `src/services/cohere.js` |
| **Modify report template** | Edit template files | `src/templates/prompt.txt`, `render-report.js`, `brand.css`, `artifact-template.html`, `prompt-template.js` |
| **Adjust sanitization rules** | Edit `.env` or code | `SANITIZATION_MODE`, `SENSITIVE_KEYWORDS`, `SANITIZATION_ALLOWLIST` in `.env`; `src/utils/sanitize.js` for logic |

---

## Project Overview

- **Name:** `ai-report` (Node.js/CommonJS)
- **Purpose:** Scrape daily messages from Microsoft Teams, sanitize sensitive data, generate an HTML daily report with Cohere, then send the report via Zimbra webmail. Optional macOS KakaoTalk posting can follow in `run.sh`.
- **Main entrypoint:** `index.js`
- **Primary run script:** `run.sh`

---

## Pipeline (Default Mode)

`index.js` orchestrates:

1. **Scrape Teams:** `src/services/ms-team.js` opens Teams in Playwright persistent profile `teams-profile/`, collects last-day messages from `MS_TEAM_GROUP_NAME` (and optionally `ADDITIONAL_MS_TEAM_GROUP_NAMES`, comma-separated list), writes `app-data/messages.json` and `app-data/messages.txt`.
2. **Date/title:** `src/utils/index.js` derives report date from `messages.json` and builds email/report title using week/sprint config from `.env`.
3. **Sanitize:** `src/utils/sanitize.js` redacts sensitive data from `messages.txt` and writes audit report to `app-data/sanitization-report.json`.
4. **Prompt build:** `src/templates/prompt-template.js` combines `prompt.txt` (JSON-schema request, no CSS/HTML), env-driven HR config, and sanitized log.
5. **AI generation (structured JSON):** `src/services/cohere.js` exports `generateReportData(prompt) → Object` (parsed report JSON via `parseReportJson`). Cohere uses the REST API, no browser. On parse failure the raw response is saved to `app-data/llm_raw_response_cohere.txt` and the pipeline aborts.
6. **Render + validate HTML:** `src/templates/render-report.js` normalizes the JSON and renders the branded HTML locally from `brand.css` + `artifact-template.html` (all content HTML-escaped) to `app-data/report_YYYY-MM-DD.html`; `index.js` aborts if the output is not a valid HTML document.
7. **Send mail:** `src/services/zimbra-send-mail.js` sends report through Zimbra webmail via Playwright using session dir `.zimbra-session/`. Email delivery is skipped when `ZIMBRA_URL` is unset or blank; the pipeline still completes without sending.
8. **(Optional) Teams report delivery:** If `MS_TEAM_REPORT_TO_GROUP` is set, `src/services/ms-team.js:renderTeamReport()` sends a formatted plain-text report summary to that Teams group via Playwright. Failures are logged as warnings and do not abort the pipeline.

**Notify-only mode:** `node index.js --notify` (or `./run.sh --notify`) only sends a Cohere-generated PM reminder to Teams and skips report generation/mail/KakaoTalk steps.

---

## Key Directories/Files

```
ai-report/
├── index.js                    # Pipeline orchestration, CLI flags (--notify)
├── run.sh                      # Loads .env, runs Node pipeline, then kakao-talk.sh
├── package.json                # npm scripts: test, start
├── .env                        # Local config (gitignored) — copy from .env.sample
├── .env.sample                 # Template with all supported variables
├── .gitignore                  # Excludes: user-data/, teams-profile/, app-data/, .zimbra-session/, .env*, .DS_Store, .kilo/
├── src/
│   ├── services/
│   │   ├── ms-team.js          # Teams login/session, group navigation, message scraping, reminder sending
│   │   ├── cohere.js           # Cohere v2 Chat API call, retry + JSON parsing, returns parsed report JSON
│   │   ├── zimbra-send-mail.js     # Zimbra Classic webmail automation
│   │   └── kakao-talk.sh       # macOS-only KakaoTalk automation (cliclick, AppleScript)
│   ├── templates/
│   │   ├── prompt-template.js  # Builds final prompt from parts
│   │   ├── prompt.txt          # Base prompt template (requests report JSON)
│   │   ├── render-report.js    # JSON parse/normalize + local branded HTML rendering
│   │   ├── brand.css           # Fixed report styling
│   │   └── artifact-template.html # HTML wrapper with {{PLACEHOLDERS}} filled by render-report.js
│   ├── utils/
│   │   ├── index.js            # Browser lock cleanup, date/week/sprint/report-title helpers
│   │   ├── env-loader.js       # Loads .env or ENV_FILE via dotenv
│   │   ├── sanitize.js         # Regex + Shannon-entropy sanitization, modes/allowlist/keywords, audit report
│   └── tests/
│       ├── test-sanitize.js    # Sanitization unit tests (npm test)
│       ├── test-render-report.js # Renderer/JSON-parsing unit tests (npm test)
│       ├── test-prompt-template.js # Prompt builder unit tests (npm test)
│       ├── cohere-test.js      # Cohere report JSON integration test (requires COHERE_API_KEY)
│       ├── test-reminder.js    # Cohere reminder integration test (requires COHERE_API_KEY)
│       └── test-mail.js        # Mail send test
├── docs/
│   └── sanitization-spec.md    # Detailed sanitization design/spec
├── app-data/                   # Runtime artifacts (gitignored): messages.json, messages.txt, prompt_sent.txt, report_*.html, sanitization-report.json
├── teams-profile/              # Persistent Teams browser profile (gitignored, sensitive)
├── user-data/                  # Legacy AI browser profiles (unused; gitignored)
└── .zimbra-session/            # Persistent Zimbra session (gitignored, sensitive)
```

---

## Configuration (`.env`)

Copy from `.env.sample`. Important variables:

- **Teams/scraping:** `MS_TEAM_GROUP_NAME` (required), `ADDITIONAL_MS_TEAM_GROUP_NAMES` (comma-separated, optional), `MAX_CHAT_SCROLL_UP`, `FORCE_HARD_RELOAD`.
- **Teams report delivery:** `MS_TEAM_REPORT_TO_GROUP` — optional MS Teams group to receive the formatted daily report summary (plain text). Unset or blank skips this step.
- **Report identity/schedule:** `COMPANY`, `CLIENT`, `PROJECT`, `FROM_NAME`, `PROJECT_START_DATE` (`yyyy/mm/dd` or `YYYY-MM-DD`, required for sprint/week calc), `PROJECT_END_DATE` (optional end date for the report header "Project Period" and progress bar; defaults to `N/A`), `DISPLAY_DATE_FORMAT` (default `DD/MM/YYYY`, display-only via `YYYY`/`YY`/`MM`/`DD` tokens), `START_SPRINT`, `START_WEEK`, `NUMBER_OF_WEEKS_PER_SPRINT`.
- **Cohere (only engine):** `COHERE_API_KEY` (required; `COHERE_APIKEY` alias also accepted), optional `COHERE_MODEL` (default `command-a-03-2025`).
- **Email/Zimbra:** `ZIMBRA_URL` (no default; unset or blank skips email delivery and the pipeline completes without sending), `EMAIL_USER`, `EMAIL_PASS`, `TO_RECIPIENTS`, `CC_RECIPIENTS`.
- **HR/prompt:** `HR_FIXED_PEOPLE` (`Name:Role:MaxEffort:Billable` entries), `HR_CONDITIONAL_PEOPLE` (`Name:Role:MaxEffort[:Billable]` entries, Billable optional), `DEFAULT_HR_ROLE` (default `Team Member`).
- **Sanitization:** `SANITIZATION_MODE` (`strict|balanced|lenient`, default `balanced`), `SENSITIVE_KEYWORDS`, `SANITIZATION_ALLOWLIST`.
- **KakaoTalk:** `KAKAO_TALK_GROUP_NAME` (used by `kakao-talk.sh`).
- **Misc/CLI:** `ENV_FILE` (or `./run.sh --env-file <path>` / `-e <path>`), `PLAYWRIGHT_SLOWMO` (default `300`).

> **Do not commit** `.env`, browser profiles/session dirs, or generated `app-data` contents containing real messages/reports.

---

## Development Commands

| Command | Description |
|---------|-------------|
| `npm install` | Install dependencies |
| `./run.sh` | Full pipeline (loads `.env`, runs Node, then KakaoTalk) |
| `node index.js` | Full pipeline (Node only, no KakaoTalk) |
| `./run.sh --notify` | Notify-only: sends Teams reminder, exits |
| `node index.js --notify` | Notify-only (Node only) |
| `npm test` | Run offline unit tests: sanitization, report renderer, prompt builder |
| `node src/tests/cohere-test.js` | Test Cohere `generateReportData()` (requires `COHERE_API_KEY`, makes a real call) |
| `node src/tests/test-reminder.js` | Test Cohere `generateReminderMessage()` (requires `COHERE_API_KEY`, makes a real call) |
| `node src/tests/test-mail.js` | Quick mail send test |

> **No lint/build/typecheck scripts** are defined in `package.json`.

---

## Code Conventions

- **Module system:** CommonJS (`"type": "commonjs"` in `package.json`). Use `require`/`module.exports` exclusively.
- **Error handling:** Services log concise reasons; never dump full request/response bodies. Pipeline exits with `process.exit(1)` on failure (see `index.js:49,118-123,132-137`).
- **Async/await:** All service entry points are `async` functions returning `Promise`.
- **Environment access:** Always via `process.env` (loaded by `src/utils/env-loader.js` and `run.sh`; supports `ENV_FILE`).
- **File paths:** Use `path.join(__dirname, ...)` for repo-relative paths.
- **Logging:** Prefix with emoji for quick scanning: `🚀` start, `✅` success, `❌` error, `📧` email, `🔍` debug.
- **No hardcoded secrets:** All credentials via `.env` only.
- **No lazy imports:** All `require()` calls must be at the top of the file. Do not place `require()` inside function bodies, conditionals, or blocks. Move every import to the module's top-level import block so dependencies are clear and easy to manage.
- **Browser automation:** Uses Playwright with persistent profiles. First runs may require manual login/CAPTCHA/2FA.
- **HTML output contract:** Generated report must be a complete HTML document; `index.js` validates with `<!DOCTYPE html>` or `<html>` tag check.
- **Exports:** `ms-team.js` exports `{ run, sendReminder, renderTeamReport }`.

---

## ⚠️ DO NOT TOUCH (Protected Paths & Behaviors)

| Path/Pattern | Reason |
|--------------|--------|
| `.env` | Contains secrets; gitignored |
| `.env*` (except `.env.sample`) | Local overrides; gitignored |
| `teams-profile/` | Persistent Teams session (cookies, auth); gitignored, sensitive |
| `user-data/` | Legacy AI browser profiles (unused); gitignored |
| `.zimbra-session/` | Persistent Zimbra session; gitignored, sensitive |
| `app-data/` | Runtime output (messages, reports, screenshots); gitignored |
| `node_modules/` | Dependencies; gitignored |
| `.DS_Store` | macOS metadata; gitignored |
| `.kilo/` | Kilo config; gitignored |
| `src/services/kakao-talk.sh` | macOS-specific; requires `cliclick` + AppleScript permissions; runs only in `run.sh` |
| `docs/sanitization-spec.md` | Source of truth for sanitization behavior; update tests if changing logic |
| `src/templates/brand.css` | Fixed branding; changing affects all reports |
| `src/templates/artifact-template.html` | HTML wrapper; must remain valid HTML structure |
| `package.json` `"type": "commonjs"` | Do not change to ESM |

---

## Implementation Notes & Gotchas

- **Browser automation is stateful and interactive:** First runs may require manual login/CAPTCHA/2FA for Teams or Zimbra. Persistent profiles live in repo-local directories noted above.
- **Output contract:** Generated report must be a complete HTML document; `index.js` fails fast if not.
- **Sanitization is a safety gate:** Changes here affect what leaves the machine—preserve redaction behavior, audit reporting, and configurable modes/keywords/allowlists; add/update tests in `src/tests/test-sanitize.js`.
- **KakaoTalk step is macOS-specific** and runs after Node pipeline in `run.sh` (skipped in notify-only mode).
- **Generated/sensitive artifacts:** Avoid editing or committing files under `app-data/`, `teams-profile/`, `user-data/`, `.zimbra-session/`, and `.env`.
- **Intermittent missing Teams messages:** If the virtualized message list drops messages between scrolls, set `FORCE_HARD_RELOAD=true` in `.env`. This runs `hardReloadTeams()` (CDP-based "Empty Cache and Hard Reload": `Network.clearBrowserCache` + `Network.setCacheDisabled`, then `page.reload`) after `waitForTeamsShell()` succeeds, preserving the persistent login session. The hard reload is skipped in notify-only mode (`node index.js --notify` / `./run.sh --notify`) since only a Teams reminder is sent. The initial post-scroll wait was increased from 550ms to 2000ms and a baseline batch is captured at the thread bottom before scrolling up, to guard against unmounted virtualized nodes.

---

## When Making Changes

- Read relevant service/template/util files before editing; behavior is split across small modules.
- Prefer minimal, targeted fixes that preserve the existing pipeline contract and env-driven configuration.
- If you change prompt/template/branding, ensure output remains valid, self-contained HTML compatible with downstream validation and email sending.
- If you change sanitization, run `npm test` and consider edge cases from `docs/sanitization-spec.md`.
- Do not introduce secrets, hardcode credentials, or log sensitive scraped content unnecessarily.