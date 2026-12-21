# AI Report Generator

**AI Report Generator** — an automated daily status reporting engine built for Project Managers. Scrape Microsoft Teams conversations, let Cohere AI summarize them into a polished branded HTML report, and deliver it straight to stakeholders via email. PMs love it because it turns noisy chat threads into clean, decision-ready updates with zero manual copy-pasting: no missed action items, no weekend admin, and a consistent audit trail for every project week.

## How it works

```mermaid
flowchart LR
    A[Microsoft Teams<br/>scrape messages] --> B[Sanitize<br/>redact PII / secrets / keywords]
    B --> C[Build Prompt<br/>JSON-schema request]
    C --> D[Cohere LLM<br/>generate report JSON]
    D --> E[Render HTML<br/>branded report + validation]
    E --> F[Send Email<br/>Zimbra Classic webmail]
    E -.-> H[Send Report Summary<br/>to Teams group (optional)]
    F -.-> G[KakaoTalk<br/>optional macOS group message]

    classDef scrape fill:#e1f5fe,stroke:#01579b,stroke-width:2px
    classDef sanitize fill:#fff3e0,stroke:#e65100,stroke-width:2px
    classDef prompt fill:#f5f5f5,stroke:#424242,stroke-width:2px
    classDef llm fill:#e8f5e9,stroke:#1b5e20,stroke-width:2px
    classDef render fill:#f3e5f5,stroke:#4a148c,stroke-width:2px
    classDef email fill:#ffebee,stroke:#b71c1c,stroke-width:2px
    classDef teams fill:#e8f5e9,stroke:#1b5e20,stroke-width:2px,stroke-dasharray: 5 5
    classDef kakao fill:#e0f7fa,stroke:#006064,stroke-width:2px,stroke-dasharray: 5 5

    class A scrape
    class B sanitize
    class C prompt
    class D llm
    class E render
    class F email
    class G kakao
    class H teams

    style G stroke-dasharray: 5 5
    linkStyle 5 stroke:#006064,stroke-dasharray: 5 5
    linkStyle 6 stroke:#1b5e20,stroke-dasharray: 5 5
```

> **Pipeline:** `MS Teams → Sanitize → Build Prompt → Cohere LLM → Render HTML → Send Email`  
> `--notify` mode skips report generation and sends a Cohere-generated PM reminder to Teams only. Optional Teams report summary delivery (`MS_TEAM_REPORT_TO_GROUP`) happens after render; KakaoTalk is macOS-only and optional (runs after the Node pipeline via `run.sh`).

> For day-to-day operations, see [AGENTS.md](./AGENTS.md) — the detailed operations guide covering the directory map, commands table, code conventions, protected paths, and troubleshooting.

## Features

- **Microsoft Teams Integration**: Automatically logs into Teams (saves session for future runs) and scrapes messages from specified groups
- **AI Processing**: Sends scraped messages to the Cohere API for report generation
- **Report Generation**: Creates professional HTML reports with organization branding
- **Email Delivery**: Sends generated reports via Zimbra Classic webmail using Playwright
- **Persistent Sessions**: Maintains login sessions to avoid repeated authentication
- **Configurable**: Environment-driven configuration via `.env` (or custom files via `--env-file` / `ENV_FILE`)
- **Cohere-Generated Reminders**: AI-generated PM-style reminders for MS Teams `--notify` mode
- **KakaoTalk Automation**: Optional KakaoTalk group message sending via `cliclick` (macOS only)
- **Teams Report Summary**: Optional delivery of a formatted plain-text report summary to a Teams group (`MS_TEAM_REPORT_TO_GROUP`)
- **Data Sanitization**: Redacts sensitive information before sending data to LLM APIs, including PII, secrets, credentials, account information, and project-sensitive keywords

## Pipeline

1. **Scrape Messages**: Extract messages for the latest calendar day from Microsoft Teams using Playwright (persistent `teams-profile/`)
2. **Extract Date**: Derive report date from `app-data/messages.json` and build the email/report title using week/sprint config
3. **Sanitize Data**: Redact sensitive information (PII, secrets, credentials, keywords) from scraped messages; writes audit report to `app-data/sanitization-report.json`
4. **Build Prompt**: Create a JSON-schema request prompt (no CSS/HTML) from `prompt.txt`, env-driven HR config, and sanitized log
5. **AI Generation**: Generate structured report JSON via Cohere (`src/services/cohere.js`, `generateReportData(prompt) → Object`)
6. **Render + Validate HTML**: Render branded HTML locally from `brand.css` + `artifact-template.html`; `index.js` aborts if output is not a valid HTML document
7. **(Optional) Teams Report Summary**: Send formatted plain-text report summary to a Teams group (`MS_TEAM_REPORT_TO_GROUP`) via `renderTeamReport` in `ms-team.js`; failures are warnings, not fatal
8. **Email Report**: Send the HTML report through Zimbra Classic webmail via Playwright using `.zimbra-session/`

### Cohere

Cohere is the only AI engine supported by this project. It uses a direct REST API call rather than browser automation, so it needs no login, no manual CAPTCHA handling, and no Playwright window — which makes it the most reliable option for unattended/cron runs.

- Get a key at [dashboard.cohere.com](https://dashboard.cohere.com); a trial key is created automatically with the account.
- Set `COHERE_API_KEY` (and optionally `COHERE_MODEL`, default `command-a-03-2025`).
- The service posts to the Cohere v2 Chat API with a system prompt that demands raw JSON only (no markdown fences), then parses the response into report data.
- Retries transient failures (408, 425, 429, 422 `NO_VALID_RESPONSE_GENERATED`, 5xx) with exponential backoff (up to 4 attempts).
- Standalone test: `node src/tests/cohere-test.js` (makes one billable API call).

#### Cohere free/trial API limitations

The free trial key is meant for evaluation, not production:

- **1,000 API calls per month**, shared across all endpoints. One pipeline run makes one Chat call, so a daily schedule stays well within this.
- **20 requests per minute** for Chat models (Command A, Command R+, Command R, Command R7B). Exceeding a limit returns `429 Too Many Requests`; `cohere.js` automatically retries `429` responses with exponential backoff (up to 4 total attempts by default) and fails if the limit persists.
- **Trial keys are not permitted for production or commercial use.** If this pipeline is used commercially, a production key is required.
- Trial access to newer variants (Command A Reasoning, Translate, Vision) is also capped at 1,000 calls/month, and those models have no self-serve production rate limit — they are contact-sales only.
- For production keys, Command A and Command R-family models are rate limited at 500 requests/min and billed per token (Command A: $1.00/1M input, $2.00/1M output). Check [cohere.com/pricing](https://cohere.com/pricing) for current figures.

Raise `max_tokens` or lower the report size in the prompt if a long day of messages gets truncated mid-document.

## Data Sanitization

The sanitization layer acts as a security gate between Teams data and LLM APIs. It detects and redacts sensitive information using a hybrid approach: **regex pattern matching** for known formats and **Shannon entropy analysis** for arbitrary-format secrets (the same algorithm used by `gitleaks`, `truffleHog`, and `detect-secrets`).

### Detected Sensitive Information Categories

#### Structured PII
- **Email addresses** — standard RFC 5322-like patterns
- **Phone numbers** — US formats (`(123) 456-7890`, `123-456-7890`) and international prefixes
- **Social Security Numbers (SSN)** — `DDD-DD-DDDD` format
- **Credit card numbers** — 13–16 digit sequences with common separators
  - **Visa** — 13/16/19 digits starting with `4`, validated with Luhn algorithm
  - **MasterCard** — 16 digits starting with `51`–`55`, validated with Luhn algorithm
  - **American Express** — 15 digits starting with `34` or `37`, validated with Luhn algorithm
  - **Discover** — 16 digits starting with `6011` or `65`, validated with Luhn algorithm

#### Account Information
- **Usernames / Logins** — `username=`, `user:`, `login=` assignments
- **User IDs** — `user_id`, `userid`, `uid` assignments
- **Account IDs** — `account_id`, `account_number`, `client_id`, `tenant_id`, `org_id`, `member_id`, `customer_id`
- **Session Tokens** — `session`, `sessionid`, `session_id`, `jsessionid`, `phpsessid`
- **CSRF / XSRF Tokens** — `csrf`, `xsrf`, `csrf_token`, `xsrf_token`
- **Bearer Tokens** — `bearer`, `authorization` prefixes
- **OAuth / Service Accounts** — `client_id`, `client_secret`, `app_id`, `app_secret`, `service_account`
- **Credential Pairs** — Simultaneous `user` + `password` patterns in the same vicinity

#### Secrets & Credentials
- **API Keys / Tokens**
  - AWS Access Key IDs (`AKIA…`, `AGPA…`, etc.)
  - AWS Secret Access Keys (40-character base64 strings)
  - GitHub Personal Access Tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`)
  - Google API Keys (`AIza…`)
  - Slack Tokens (`xoxp-`, `xoxb-`, `xoxa-`, `xoxr-`, `xoxs-`)
  - Stripe Keys (`sk_live_`, `sk_test_`, `pk_live_`, `pk_test_`, `rk_live_`, `rk_test_`)
  - Twilio Account SID (`AC...`) and Auth Tokens
  - Mailgun API Keys (`key-...`)
  - Heroku API Keys
  - Square Access Tokens (`sq0atp-`, `sq0csp-`)
  - JSON Web Tokens (JWT) — three Base64URL segments delimited by dots
- **Private Keys** — PEM blocks (`-----BEGIN ... PRIVATE KEY-----`)
- **Database Connection Strings** — `mongodb://`, `mysql://`, `postgresql://`, `mssql://`, `oracle://`, `redis://`, `amqp://`
- **Password Assignments** — Explicit `password=`, `pass:`, `pwd:` patterns
- **Generic Secrets** — High-entropy strings adjacent to keywords like `api_key`, `token`, `secret`, `access_key`
- **Arbitrary-Format Secrets** — Any high-entropy string (detected via Shannon entropy) without known prefixes, e.g., `sk38vksnvw452jf...`

#### Project-Sensitive Keywords
- Configurable list of proprietary terms (e.g., `"Project Titan"`, `"Q3 Roadmap"`)
- Case-insensitive matching with word-boundary awareness

### Handling Strategies

| Category | Strategy | Example Replacement |
|----------|----------|---------------------|
| Secrets / API Keys / JWTs | Full Redaction | `[REDACTED_API_KEY]` |
| Account Information | Full Redaction | `[REDACTED_USERNAME]`, `[REDACTED_ACCOUNT_ID]` |
| PII (Email, Phone, SSN) | Full Redaction | `[REDACTED_EMAIL]` |
| Credit Cards (Visa, MasterCard, Amex, Discover) | Full Redaction | `[REDACTED_VISA]`, `[REDACTED_MASTERCARD]` |
| Project Keywords | Full Redaction | `[REDACTED_KEYWORD]` |
| Credential Pairs | Full Redaction | `[REDACTED_CREDENTIAL_PAIR]` |

### Configuration

| Variable | Description | Default |
|----------|-------------|---------|
| `SANITIZATION_MODE` | Detection strictness: `strict` (0.90 threshold), `balanced` (0.75), or `lenient` (0.50; also enables standalone high-entropy secret detection) | `balanced` |
| `SENSITIVE_KEYWORDS` | Comma-separated list of project-sensitive keywords to redact | _(empty)_ |
| `SANITIZATION_ALLOWLIST` | Comma-separated list of strings to never redact | _(empty)_ |

### Audit & Observability

After each run, a sanitization report is written to `app-data/sanitization-report.json` containing:
- Timestamp and detection mode
- List of all redacted findings with type, original value, replacement, confidence, and position
- Original and sanitized text lengths

This enables manual review and continuous improvement of detection rules.

## Setup

1. Clone the repository
2. Install dependencies:
    ```bash
    npm install
    ```
3. Install `cliclick` for KakaoTalk automation (macOS only):
    ```bash
    brew install cliclick
    ```
4. Copy `.env.sample` to `.env` and fill in required values:
    ```env
    # Project Info
    COMPANY=Your Company
    CLIENT=Your Client
    PROJECT=Your Project Name
    PROJECT_START_DATE=2026/01/01
    PROJECT_END_DATE=2026/12/31
    DISPLAY_DATE_FORMAT=DD/MM/YYYY
    START_SPRINT=1
    START_WEEK=1
    NUMBER_OF_WEEKS_PER_SPRINT=2

    # Human Resources configuration
    HR_FIXED_PEOPLE=Name:Role:MaxEffort:Billable,Name:Role:MaxEffort:Billable
    HR_CONDITIONAL_PEOPLE=Name:Role:MaxEffort[:Billable],Name:Role:MaxEffort[:Billable]

    # Data Sanitization
    SANITIZATION_MODE=balanced
    SENSITIVE_KEYWORDS=Project Titan,Acme Client
    SANITIZATION_ALLOWLIST=support@tmasolutions.com

    # Cohere
    COHERE_API_KEY=your-cohere-trial-key
    COHERE_MODEL=command-a-03-2025

    # MS Teams
    MS_TEAM_GROUP_NAME=Your Team Group Name
    ADDITIONAL_MS_TEAM_GROUP_NAMES=Group1,Group2,Group3 (comma-separated, optional)
    # Optional MS Teams group to receive formatted daily report summary (plain text)
    MS_TEAM_REPORT_TO_GROUP=

    # Email configuration (Zimbra)
    ZIMBRA_URL=https://webmail.example.com
    FROM_NAME=Your Name
    EMAIL_USER=your-email@example.com
    EMAIL_PASS=your-app-password
    TO_RECIPIENTS="Name" <email@example.com>; "Name" <email2@example.com>
    CC_RECIPIENTS="Name" <email@example.com>

    # KakaoTalk
    KAKAO_TALK_GROUP_NAME=
    ```
5. First-time setup: Run the application and complete any manual login steps when prompted
    ```bash
    npm start
    ```
    or
    ```bash
    node index.js
    ```

## Usage

### Via shell script (recommended)

```bash
./run.sh
```

This script:
- Loads `.env` safely (supports quoted values)
- Runs `index.js`
- Launches the KakaoTalk automation script (`src/services/kakao-talk.sh`)

Notify-only mode (send a Cohere-generated PM reminder to MS Teams without generating a report):
```bash
./run.sh --notify
```

Specify a custom environment file (default is `.env`):
```bash
./run.sh --env-file .env-other-project
./run.sh -e .env-production
./run.sh --env-file=.env-staging --notify
```

Alternatively, set the `ENV_FILE` environment variable (works with direct `node index.js` too):
```bash
ENV_FILE=.env-other-project ./run.sh
ENV_FILE=.env-other-project node index.js
ENV_FILE=.env-other-project node index.js --notify
```

### Direct Node.js

Run the report generation pipeline:
```bash
npm start
```

Or directly:
```bash
node index.js
```

Notify mode:
```bash
node index.js --notify
```

### Multiple Environment Files

You can run the pipeline against different project configurations by providing a separate `.env` file for each project. `.env` is always the default.

Create project-specific files from `.env.sample`, e.g. `.env-other-project`, `.env-production`, `.env-staging`, each with different values for `MS_TEAM_GROUP_NAME`, `COMPANY`, etc.

Then run:
```bash
# Default project (.env)
./run.sh

# Project 2
./run.sh --env-file .env-other-project
./run.sh -e .env-production

# Custom env file with notify-only
./run.sh --env-file .env-staging --notify

# Via environment variable (also works with direct node index.js)
ENV_FILE=.env-other-project ./run.sh
```

**Rules:**
- If both `ENV_FILE` env var and `--env-file`/`-e` flag are given, the flag wins (`run.sh`).
- In `run.sh`, relative `--env-file` / `ENV_FILE` paths resolve against `run.sh`'s directory and a missing env file aborts immediately. When running `node index.js` directly with `ENV_FILE`, `src/utils/env-loader.js` resolves relative paths against `process.cwd()` and treats a missing file as a no-op (falling back to `process.env`).
- `ENV_FILE` is exported by `run.sh` so it's available to `index.js` and `kakao-talk.sh`.
- `npm run start -- --env-file .env-other-project` works, but `./run.sh --env-file .env-other-project` is the recommended CLI interface.

The application will:
1. Launch a Playwright browser for MS Teams and prompt for manual login if needed (first run only)
2. Scrape latest-day messages from Teams
3. Sanitize sensitive data from messages
4. Generate structured report JSON via the Cohere REST API and render branded HTML locally
5. (Optional) Send formatted report summary to a Teams group if `MS_TEAM_REPORT_TO_GROUP` is set
6. Open Zimbra webmail in Playwright, ask for confirmation, and send the report via email
7. Close browsers and exit

## Configuration

### Environment Variables

| Variable | Description | Required |
|----------|-------------|----------|
| `ENV_FILE` | Path to a custom `.env` file to load instead of the default `.env` | No |
| `MS_TEAM_GROUP_NAME` | Primary Microsoft Teams group to scrape | Yes |
| `ADDITIONAL_MS_TEAM_GROUP_NAMES` | Additional Teams groups to scrape (comma-separated, optional) | No |
| `COHERE_API_KEY` | Cohere API key, required for Cohere (`COHERE_APIKEY` alias also accepted; trial key: 1,000 calls/month, 20 req/min) | Yes |
| `COHERE_MODEL` | Cohere model name (default: `command-a-03-2025`) | No |
| `MAX_CHAT_SCROLL_UP` | Maximum scroll ups to load messages (default: 5) | No |
| `PLAYWRIGHT_SLOWMO` | Slow down Playwright actions (ms, default: 300) | No |
| `FORCE_HARD_RELOAD` | Set to `"true"` to clear Chromium's browser cache and perform a cache-bypassed reload of Teams after the shell appears. Preserves the saved login session (cookies/IndexedDB); only clears stale cached resources that can cause intermittent missing messages in the virtualized message list. | No |
| `ZIMBRA_URL` | Zimbra Classic webmail URL. Optional; email send is skipped when unset or blank, and the pipeline completes without sending. | No |
| `FROM_NAME` | Sender display name | Yes |
| `EMAIL_USER` | Email username for auto-filling Zimbra login | No |
| `EMAIL_PASS` | Email password/app password for auto-filling Zimbra login | No |
| `TO_RECIPIENTS` | Recipient email address(es) | Yes |
| `CC_RECIPIENTS` | CC recipient email address(es) | No |
| `COMPANY` | Company name used in report branding | No |
| `CLIENT` | Client name used in report branding | No |
| `PROJECT` | Project name used in report title | No |
| `PROJECT_START_DATE` | Project start date (`yyyy/mm/dd` or `YYYY-MM-DD`) for sprint/week calculation and progress bar | Yes |
| `PROJECT_END_DATE` | Project end date (`yyyy/mm/dd` or `YYYY-MM-DD`) used for the report header "Project Period" and progress bar (defaults to `N/A` when unset) | No |
| `DISPLAY_DATE_FORMAT` | Display format for dates in the report header, footer, project period, progress bar, task expected dates, and email subject using `YYYY`/`YY`/`MM`/`DD` tokens (default: `DD/MM/YYYY`); display only, does not affect parsing of `PROJECT_START_DATE`/`PROJECT_END_DATE` | No |
| `START_SPRINT` | Starting sprint number | No |
| `START_WEEK` | Starting week number | No |
| `NUMBER_OF_WEEKS_PER_SPRINT` | Weeks per sprint | No |
| `HR_FIXED_PEOPLE` | Fixed HR people, format: `Name:Role:MaxEffort:Billable` (comma-separated, Billable = Yes or No) | No |
| `HR_CONDITIONAL_PEOPLE` | Conditional HR people, format: `Name:Role:MaxEffort[:Billable]` (comma-separated, Billable = Yes or No, optional) | No |
| `DEFAULT_HR_ROLE` | Default HR role used for anyone not in the fixed/conditional roster, and when a person's role is missing from report data (default: `Team Member`) | No |
| `SANITIZATION_MODE` | Sanitization strictness: `strict`, `balanced`, or `lenient` (default: `balanced`) | No |
| `SENSITIVE_KEYWORDS` | Comma-separated project-sensitive keywords to redact | No |
| `SANITIZATION_ALLOWLIST` | Comma-separated strings to never redact | No |
| `KAKAO_TALK_GROUP_NAME` | Target KakaoTalk group name (macOS `kakao-talk.sh` only) | No |
| `MS_TEAM_REPORT_TO_GROUP` | Optional MS Teams group to receive the formatted daily report summary (plain text). Unset or blank skips this step. | No |
| `DEBUG` | Set to `"true"` or `"1"` to enable verbose debug logging in `zimbra-send-mail.js` | No |

## Dependencies

- **Playwright**: Browser automation for MS Teams and Zimbra webmail
- **Dotenv**: Environment variable loading
- **Axios**: HTTP client, used by the Cohere service
- **cliclick**: Command-line mouse click tool for KakaoTalk automation (macOS only)

## How It Works

### Microsoft Teams Scraping (`ms-team.js`)
- Uses Playwright with persistent browser context to maintain login sessions
- Navigates to Teams, handles login if required
- Scrapes messages from specified group(s) for the latest calendar day
- Saves messages as both JSON and text files

### Data Sanitization (`src/utils/sanitize.js`)
- Runs immediately after Teams scraping and before prompt construction
- Uses hybrid detection: **regex patterns** for known secret formats + **Shannon entropy** for arbitrary-format secrets
- Redacts 30+ sensitive data types including PII, account information, API keys, tokens, credentials, and project keywords
- Writes an audit report to `app-data/sanitization-report.json` for review
- Supports configurable modes (`strict`, `balanced`, `lenient`) and allowlists

### Prompt Building (`src/templates/prompt-template.js`)
- Reads static prompt text from `prompt.txt` with `{{PLACEHOLDER}}` tokens
- Injects dynamic values: company name, author, HR config (from `.env`)
- Creates a JSON-schema request prompt (no CSS/HTML) for AI report generation

### AI Processing (`src/services/cohere.js`)
- Cohere posts to the v2 Chat REST API via Axios with a system prompt that demands raw JSON only
- `generateReportData(prompt)` returns structured report JSON
- Retries transient failures (408, 425, 429, 422 `NO_VALID_RESPONSE_GENERATED`, 5xx) with exponential backoff
- HTML is rendered locally afterward by `src/templates/render-report.js`

### Cohere Service (`src/services/cohere.js`)
- `generateReportData(prompt, options?)` returns parsed report JSON
- Options: `model`, `temperature` (0.3), `maxTokens` (8192), `systemPrompt`, `preamble`, `maxRetries`, `retryBaseDelayMs`
- Retries transient failures (408, 425, 429, 422 `NO_VALID_RESPONSE_GENERATED`, 5xx) with exponential backoff
- Throws on a missing key, an empty prompt, an empty response, or a failed request
- See [Cohere free API limitations](#cohere-freetrial-api-limitations) before relying on a trial key

### Email Delivery (`src/services/zimbra-send-mail.js`)
- Sends the generated HTML report through Zimbra Classic webmail using Playwright
- Uses a persistent browser session stored in `.zimbra-session/`; manual login only on first run
- Prompts the user to confirm before actually sending (macOS dialog, falls back to terminal prompt)
- Recipients and CC are read from `TO_RECIPIENTS` / `CC_RECIPIENTS` in `.env`
- Email delivery is skipped entirely when `ZIMBRA_URL` is unset or blank; the pipeline still completes without sending

## Testing

Run the offline unit test suite (sanitization, HTML renderer, prompt builder):
```bash
npm test
```

Available test files:
- `src/tests/test-sanitize.js` — sanitization unit tests
- `src/tests/test-render-report.js` — renderer / JSON-parsing unit tests
- `src/tests/test-prompt-template.js` — prompt builder unit tests

Integration tests (require live credentials/API keys; not run by `npm test`):
- `node src/tests/cohere-test.js` — Cohere `generateReportData()` (requires `COHERE_API_KEY`, makes one billable API call)
- `node src/tests/test-reminder.js` — Cohere `generateReminderMessage()` (requires `COHERE_API_KEY`, makes one billable API call)
- `node src/tests/test-mail.js` — Mail send test

## Notes

- First-time execution requires manual login to Teams and Zimbra webmail
- Subsequent runs use saved browser sessions (`teams-profile/` and `.zimbra-session/`) for automatic login
- The system generates reports from the latest calendar day's messages present in the Teams chat
- Generated reports are saved in `app-data/` with date-based filenames (`report_YYYY-MM-DD.html`)
- Sanitization reports are saved in `app-data/sanitization-report.json` for audit purposes

## Troubleshooting

- If login prompts appear, follow console instructions to complete them manually
- Check console output for detailed progress information
- Screenshots are saved to `app-data/` when certain errors occur (e.g., missing download buttons)
- Ensure Playwright browsers are installed: `npx playwright install`
- Review `app-data/sanitization-report.json` to verify redactions and tune allowlists/keywords
- `COHERE_API_KEY is not set` means the key is missing from `.env`; `429 Too Many Requests` means the trial limits (1,000 calls/month, 20 requests/min) were hit — check the [Cohere dashboard](https://dashboard.cohere.com) usage

### Intermittent Missing Messages (Teams Web)

If the Teams scraper intermittently drops messages within a thread (e.g., messages `a`, `b`, `c` exist but only `a` and `c` render), this is typically caused by stale Chromium HTTP cache / partially desynchronized local storage state in the persistent `teams-profile/`, or the virtualized message list being read before newly fetched nodes mount.

**Workaround (one-off or permanent):** Set `FORCE_HARD_RELOAD=true` in `.env`. On the next run, after the Teams shell appears, Chromium's disk cache is cleared and the page is reloaded with cache bypassed via CDP (`Network.clearBrowserCache` + `Network.setCacheDisabled`). The saved login session (cookies/IndexedDB) is preserved — no interactive re-login is required.

If the issue is intermittent and you prefer fast normal runs, leave `FORCE_HARD_RELOAD=false` (default) and enable it only when you observe missing messages.

## License

[MIT License](./LICENSE)

## Author

**Khiem Nguyen Thanh** — Software Engineering SME · Team Lead / Architect · Mentor with 22+ years of experience, based in Turku, Finland.

Full-stack engineer and technical lead specialising in scalable software architecture, AI/ML integration into production systems, healthcare IT (FHIR), and DevOps/CI/CD — across healthcare, fintech, telecom, mobile, and embedded/IoT domains.

- **GitHub:** [@khiem-nguyen-ict](https://github.com/khiem-nguyen-ict)
- **LinkedIn:** [linkedin.com/in/khiem-nguyen-ict](https://www.linkedin.com/in/khiem-nguyen-ict/)
- **Email:** [nguyenthanhkhiemvn@gmail.com](mailto:nguyenthanhkhiemvn@gmail.com)
- **Location:** Turku, Finland
