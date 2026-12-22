/**
 * Cohere service — send a prompt and receive generated text.
 *
 * Requires COHERE_API_KEY in the environment (.env).
 *
 * `callCohere()` is the single generic entry point: it builds the request,
 * calls the API, retries transient failures with exponential backoff, and
 * normalizes errors. Feature wrappers (`generateReportData`,
 * `generateReminderMessage`) only supply their prompt, defaults, and a
 * `parse` function that turns the raw response text into their result.
 */
const axios = require("axios");
require("../utils/env-loader").loadEnv();
const { parseReportJson } = require("../templates/render-report");
const { API_REQUEST_COHERE } = require("../utils/timeouts");
const {
  getCurrentDayOfWeek,
  getCurrentWeekAndSprint,
  log,
} = require("../utils/index");

const COHERE_API_URL = "https://api.cohere.com/v2/chat";
const DEFAULT_MODEL = "command-a-03-2025";
const DEFAULT_TEMPERATURE = 0.3;
const DEFAULT_MAX_TOKENS = 8192;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 4000;

// Cohere sometimes answers 422 NO_VALID_RESPONSE_GENERATED (or a 5xx / 429)
// when a single generation transiently fails. Those are worth retrying.
const RETRYABLE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_ERROR_TYPES = new Set(["NO_VALID_RESPONSE_GENERATED"]);

const JSON_SYSTEM_PROMPT = [
  "You are a senior project coordinator who produces structured daily report data.",
  "Reply with raw JSON only: no markdown, no code fences, no commentary.",
  "Always return a single valid JSON object matching the requested schema.",
].join(" ");

const REMINDER_SYSTEM_PROMPT = [
  "Act as a warm, approachable project manager writing a quick Slack/Teams nudge to remind the team to submit their {day_of_week} daily updates.",
  "Context: {project} | Sprint {sprint} | Week {week}",
  "Keep it strictly under 120 characters.",
  "Plain text only — no markdown, emojis can be used, no formatting.",
  "Make it wildly varied, human, and genuinely funny — different every time, like a real tired-but-funny PM.",
  "No templates, no corporate speak. Be creative, slightly chaotic, relatable. Weave context in naturally if space allows.",
].join(" ");

function getApiKey() {
  const key = process.env.COHERE_API_KEY || process.env.COHERE_APIKEY;
  if (!key) {
    throw new Error(
      "❌ COHERE_API_KEY is not set. Add it to your .env file (see .env.sample).",
    );
  }
  return key;
}

/** Build a short, human-readable message for a failed Cohere call. */
function describeCohereError(error) {
  const response = error?.response;
  if (!response) {
    const code = error?.code ? ` (${error.code})` : "";
    return `No response from Cohere${code}: ${error?.message || error}`;
  }

  const data = response.data || {};
  let parts = [
    `Cohere HTTP ${response.status}`,
    data.error_type ? ` [${data.error_type}]` : "",
    data.message ? `: ${data.message}` : "",
  ].join("");

  const headers = response.headers || {};
  if (data.error_type === "NO_VALID_RESPONSE_GENERATED") {
    parts +=
      " — the model produced no usable output for this prompt. Retrying usually resolves it.";
  }
  if (response.status === 429) {
    const remaining = headers["x-trial-endpoint-call-remaining"];
    const limit = headers["x-trial-endpoint-call-limit"];
    parts += ` — rate limited (trial key: ${remaining ?? "?"}/${limit ?? "?"} calls left).`;
  }
  if (!data.message) {
    const raw = typeof data === "string" ? data : JSON.stringify(data);
    if (raw && raw !== "{}") parts += ` — ${raw.slice(0, 300)}`;
  }

  return parts;
}

/** True when the failure is transient and the same request can be replayed. */
function isRetryableError(error) {
  if (error?.isRetryable === true) return true;
  const response = error?.response;
  if (!response) return true; // network / socket / timeout / parse failure
  if (RETRYABLE_STATUS_CODES.has(response.status)) return true;
  if (response.status === 422) {
    const type = response.data?.error_type;
    return !type || RETRYABLE_ERROR_TYPES.has(type);
  }
  return false;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Join the text parts of a Cohere v2 chat response into a single string. */
function extractResponseText(data) {
  return data?.message?.content?.map((part) => part?.text || "").join("") ?? "";
}

/** Synthetic 502 so an empty model response is retried like other 5xx errors. */
function emptyResponseError(data) {
  const error = new Error(
    `❌ Cohere returned an empty response: ${JSON.stringify(data)}`,
  );
  error.response = { status: 502, data };
  return error;
}

/** Build a `messages` array, omitting the system message when none is given. */
function buildMessages(systemPrompt, userContent) {
  return [
    ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
    { role: "user", content: userContent },
  ];
}

/**
 * Call the Cohere Chat API and return the generated text, transformed by
 * `parse`. This is the one place that owns request construction, retry with
 * exponential backoff + jitter, and error normalization — callers never
 * re-implement any of it.
 *
 * `parse` runs inside the retry loop, so a transformation failure (e.g.
 * invalid JSON) retries the request just like a transient API failure.
 *
 * @param {object} options
 * @param {Array<{role: string, content: string}>} options.messages
 *        Chat messages to send (required, non-empty).
 * @param {string} [options.model] Model name (default: COHERE_MODEL env or command-a-03-2025).
 * @param {number} [options.temperature] (default: 0.3)
 * @param {number} [options.maxTokens] (default: 8192)
 * @param {number} [options.maxRetries] Attempts after the first one (default: 3).
 * @param {number} [options.retryBaseDelayMs] Exponential backoff base (default: 4000).
 * @param {string} [options.label] What is being generated, for log lines (e.g. "report JSON").
 * @param {(text: string) => *} [options.parse] Maps raw response text to the result (default: identity).
 * @returns {Promise<*>} The value returned by `parse`.
 */
async function callCohere(options = {}) {
  const {
    messages,
    model = process.env.COHERE_MODEL || DEFAULT_MODEL,
    temperature = DEFAULT_TEMPERATURE,
    maxTokens = DEFAULT_MAX_TOKENS,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
    label = "",
    parse = (text) => text,
  } = options;

  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error("❌ callCohere() requires a non-empty messages array.");
  }

  const payload = { model, messages, temperature, max_tokens: maxTokens };
  const config = {
    timeout: API_REQUEST_COHERE,
    headers: {
      Authorization: `Bearer ${getApiKey()}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  };

  const attempts = Math.max(0, maxRetries) + 1;
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1) {
      // Exponential backoff with jitter: 4s, 8s, 16s … (+ up to 1s jitter).
      const delay = retryBaseDelayMs * 2 ** (attempt - 2);
      const wait = delay + Math.floor(Math.random() * 1000);
      console.warn(
        `⚠️  Attempt ${attempt}/${attempts} in ${Math.round(wait / 1000)}s…`,
      );
      await sleep(wait);
    }

    log(
      `🧠 Asking Cohere (${model})${label ? ` for ${label}` : ""}… [attempt ${attempt}/${attempts}]`,
    );

    try {
      const { data } = await axios.post(COHERE_API_URL, payload, config);

      const text = extractResponseText(data);
      if (!text) throw emptyResponseError(data);

      const result = parse(text);
      const length = typeof result === "string" ? result.length : text.length;
      log(
        `✅ Received ${length} characters${label ? ` of ${label}` : ""} from Cohere.`,
      );
      return result;
    } catch (error) {
      lastError = error;
      const retryable = isRetryableError(error);
      const message = describeCohereError(error);

      if (!retryable || attempt === attempts) {
        console.error(
          `❌ Cohere ${label ? `${label} ` : ""}request failed — ${message}`,
        );
      } else {
        console.warn(`⚠️  ${message}`);
      }

      if (!retryable) break;
    }
  }

  const err = new Error(describeCohereError(lastError));
  err.cause = lastError;
  err.rawResponse = lastError?.rawJsonText || lastError?.response?.data;
  throw err;
}

/**
 * Send a prompt to Cohere and return the parsed report JSON object.
 *
 * @param {string} prompt            The prompt text.
 * @param {object} [options]
 * @param {string} [options.model]   Model name (default: command-a-03-2025).
 * @param {number} [options.temperature]
 * @param {number} [options.maxTokens]
 * @param {string} [options.systemPrompt] Override the default system prompt.
 * @param {string} [options.preamble] Extra user text prepended before the prompt.
 * @param {number} [options.maxRetries] Attempts after the first one (default: 3).
 * @param {number} [options.retryBaseDelayMs] Exponential backoff base (default: 4000).
 * @returns {Promise<object>} Parsed report data.
 */
async function generateReportData(prompt, options = {}) {
  if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
    throw new Error("❌ A non-empty prompt string is required.");
  }

  const {
    systemPrompt = JSON_SYSTEM_PROMPT,
    preamble = "",
    ...callOptions
  } = options;

  const userMessage = preamble ? `${preamble}\n\n${prompt}` : prompt;

  return callCohere({
    ...callOptions,
    messages: buildMessages(systemPrompt, userMessage),
    label: "report JSON",
    parse: parseReportJson,
  });
}

/**
 * Generate a brief, friendly PM-style reminder message for the team to submit daily updates.
 * Returns plain text (not JSON).
 *
 * @param {object} [options]
 * @param {string} [options.model] Model name (default: command-a-03-2025).
 * @param {number} [options.temperature] Temperature for generation (default: 1).
 * @param {number} [options.maxTokens] Max tokens (default: 150).
 * @param {string} [options.systemPrompt] Override the default system prompt.
 * @param {number} [options.maxRetries] Attempts after the first one (default: 3).
 * @param {number} [options.retryBaseDelayMs] Exponential backoff base (default: 4000).
 * @returns {Promise<string>} Trimmed reminder message text.
 */
async function generateReminderMessage(options = {}) {
  const {
    systemPrompt = REMINDER_SYSTEM_PROMPT,
    temperature = 1,
    maxTokens = 150,
    ...callOptions
  } = options;

  let resolvedSystemPrompt = systemPrompt;
  if (resolvedSystemPrompt) {
    const { week, sprint } = getCurrentWeekAndSprint();
    resolvedSystemPrompt = resolvedSystemPrompt
      .replaceAll("{day_of_week}", getCurrentDayOfWeek())
      .replaceAll("{project}", process.env.PROJECT || "this project")
      .replaceAll("{sprint}", String(sprint))
      .replaceAll("{week}", String(week));
  }

  return callCohere({
    ...callOptions,
    temperature,
    maxTokens,
    messages: buildMessages(resolvedSystemPrompt, "Write the reminder now."),
    label: "reminder message",
    parse: (text) => text.trim(),
  });
}

module.exports = { generateReportData, generateReminderMessage, callCohere };
