// Content-free structured logger (NFR-3, DATA_AND_SECURITY_MODEL §4).
// Forge logs are visible to the developer by default, so only allow-listed fields are ever written.
// Work-item text, quotes, conditions, account IDs and emails must never reach this module.

const ALLOWED_FIELDS = new Set([
  'evt', // event name, e.g. 'resolver.ok'
  'errno', // numeric database error number (e.g. 1054)
  'resolver', // resolver key
  'code', // error code from errors.js
  'errName', // class name of an unexpected error (e.g. TypeError) — never its message
  'errCode', // driver/platform error code of an unexpected error (e.g. SQL error code)
  'errKind', // letters-only leading words of a driver message, cut at the first quote (no identifiers/values)
  'ms', // duration in milliseconds
  'status', // upstream HTTP status
  'surface', // 'panel' | 'desk'
  'route', // desk route pattern (never the concrete issue key)
  'env', // environment type
  'metric', // client metric name
  'value', // numeric metric value
  'issueId', // numeric Jira issue id (not personal data, not content)
  'count',
  'outcome', // screening outcome code
  'mode', // 'ai' | 'rules'
  'reason', // job reason code
  'shape', // structural key names only (e.g. changelog item keys), never values
  'dbMs', // time spent in SQL statements
  'jiraMs', // time spent reading Jira
  'modelMs', // time spent in the LLM call
  'queueMs', // enqueue → processing start
  'rejected', // count of model quotes rejected by verification
  'dropped', // count of model items dropped by schema validation
  'sensitive', // 1 if a sensitive-data finding exists (code-level metric, no content)
  'tokensIn',
  'tokensOut',
  'costMicros', // AI cost of this call in micro-USD
  'aiStatus', // ok | not_enabled | over_budget | spend_cap_reached | unavailable | malformed_output
  'finish', // model finish reason enum (e.g. tool_calls, length)
]);

const NUMERIC_FIELDS = new Set(['errno', 'ms', 'status', 'value', 'count', 'dbMs', 'jiraMs', 'modelMs', 'queueMs', 'rejected', 'dropped', 'sensitive', 'tokensIn', 'tokensOut', 'costMicros']);
const SAFE_STRING = /^[A-Za-z0-9_.:\-/]{1,64}$/;

/** Keep only allow-listed fields with safe primitive values. Exported for tests. */
export function sanitise(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!ALLOWED_FIELDS.has(k)) continue;
    if (NUMERIC_FIELDS.has(k)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.round(v * 100) / 100;
      continue;
    }
    if (k === 'issueId') {
      if (/^\d{1,18}$/.test(String(v))) out[k] = String(v);
      continue;
    }
    if (typeof v === 'string' && SAFE_STRING.test(v)) out[k] = v;
  }
  return out;
}

function write(level, fields) {
  const line = JSON.stringify({ level, ...sanitise(fields) });
  // eslint-disable-next-line no-console -- the only sanctioned console use in the app
  (level === 'error' ? console.error : console.log)(line);
}

export const log = {
  info: (fields) => write('info', fields),
  warn: (fields) => write('warn', fields),
  error: (fields) => write('error', fields),
};

/** Content-free description of an unexpected error: class, platform code, DB errno, message kind. */
export function errorFacts(e) {
  const msg = typeof e?.message === 'string' ? e.message : '';
  // The database error number only: the driver's own field, or "Error 1054 …" at the very start of the
  // message. Never a number from elsewhere in the message (it could be part of a value).
  const errno = Number.isInteger(e?.errno) && e.errno >= 1000 && e.errno <= 9999 ? String(e.errno) : /^\s*Error\s+(1\d{3}|[2-9]\d{3})\b/.exec(msg)?.[1];
  // Words only: a token holding anything but letters and light punctuation (an email address, a number,
  // a code, a path) is dropped whole, so no part of an identifier reaches the log as letters.
  const kind = msg.split(/['"`]/)[0].split(/\s+/).filter((w) => /^[A-Za-z]+[:,.;]?$/.test(w)).map((w) => w.replace(/[^A-Za-z]/g, '')).slice(0, 5).join('_').slice(0, 60);
  return { errName: e?.name, errCode: typeof e?.code === 'string' ? e.code : undefined, errno: errno ? Number(errno) : undefined, errKind: kind || undefined };
}
