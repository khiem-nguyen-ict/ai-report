/**
 * Timeout constants used across the ai-report pipeline.
 *
 * All values are in milliseconds. Constants are grouped by category
 * for clarity and to avoid scattered magic numbers throughout the codebase.
 *
 * Categories:
 *   PAGE LOAD / NAVIGATION   - page.goto / reload timeouts
 *   UI ACTION                - click / waitFor / default page timeout
 *   APP LOAD                 - shell / pane / toolbar readiness
 *   LOGIN                    - login detection and completion waits
 *   API REQUEST              - external API call timeouts
 *   DELAY                    - short sleep/throttle intervals
 *   CUSTOM DEADLINE LOOPS    - manual deadline-based polling loops
 */

// PAGE LOAD / NAVIGATION
const PAGE_LOAD_DEFAULT = 30_000;       // index.js page.goto
const PAGE_LOAD_TEAMS = 60_000;         // ms-team page.goto/reload
const PAGE_LOAD_ZIMBRA = 300_000;       // zimbra page.goto, 5 minutes

// UI ACTION
const UI_ACTION_DEFAULT = 60_000;       // ms-team default click/list, also page default timeout
const UI_ACTION_SEND = 5_000;           // zimbra Send button click
const UI_ACTION_PICKER_HINT = 2_500;    // ms-team tenant-picker hint waitFor

// APP LOAD
const APP_LOAD_TEAMS_SHELL = 30_000;    // ms-team Teams shell readiness, 30s
const APP_LOAD_TEAMS_MESSAGE_PANE = 25_000;   // ms-team message pane
const APP_LOAD_ZIMBRA_TOOLBAR = 60_000;   // zimbra app toolbar

// LOGIN
const LOGIN_CHECK = 6_000;              // zimbra login-page detection
const LOGIN_AUTO_FILL = 60_000;         // zimbra auto-fill login completion
const LOGIN_MANUAL = 180_000;           // zimbra manual login completion, 3 minutes

// API REQUEST
const API_REQUEST_COHERE = 300_000;     // Cohere API, 5 minutes

// DELAY - generic buckets reused across sleeps/throttles.
const DELAY_FAST = 500;
const DELAY_NORMAL = 1_000;
const DELAY_MEDIUM = 1_500;
const DELAY_LONG = 3_000;
const DELAY_EXTRA = 6_000;

// CUSTOM DEADLINE LOOPS
const PERSONAL_ACCOUNT_WAIT_MS = 18_000;   // ms-team custom deadline loop
const TENANT_PICKER_WAIT_MS = 25_000;      // ms-team custom deadline loop

module.exports = {
  PAGE_LOAD_DEFAULT,
  PAGE_LOAD_TEAMS,
  PAGE_LOAD_ZIMBRA,
  UI_ACTION_DEFAULT,
  UI_ACTION_SEND,
  UI_ACTION_PICKER_HINT,
  APP_LOAD_TEAMS_SHELL,
  APP_LOAD_TEAMS_MESSAGE_PANE,
  APP_LOAD_ZIMBRA_TOOLBAR,
  LOGIN_CHECK,
  LOGIN_AUTO_FILL,
  LOGIN_MANUAL,
  API_REQUEST_COHERE,
  DELAY_FAST,
  DELAY_NORMAL,
  DELAY_MEDIUM,
  DELAY_LONG,
  DELAY_EXTRA,
  PERSONAL_ACCOUNT_WAIT_MS,
  TENANT_PICKER_WAIT_MS,
};
