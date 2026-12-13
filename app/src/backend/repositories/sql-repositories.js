// SQL repositories. Every state transition is ONE conditional statement (INSERT IGNORE or
// UPDATE ... WHERE <precondition>) whose affectedRows tells the caller whether it won. Forge SQL
// does not document multi-statement transactions, so correctness never relies on them.
import sql from '@forge/sql';

const affected = (r) => r?.rows?.affectedRows ?? 0;
const run = (text, ...params) => sql.prepare(text).bindParams(...params).execute();
const one = async (text, ...params) => (await run(text, ...params)).rows?.[0] ?? null;
const many = async (text, ...params) => (await run(text, ...params)).rows ?? [];
const placeholders = (n) => Array.from({ length: n }, () => '?').join(', ');
// ---- full reads, in pages ---------------------------------------------------------------------
// Forge SQL limits each query to 16 MiB of memory, a 4 MiB response and 5 s for a SELECT
// (developer.atlassian.com/platform/forge/limits-sql). Whole-table reads of the chain or the decisions
// break those limits, and a fixed LIMIT silently cut the history short (it was 5,000).
//
// Measured on TiDB v8.5.1 with tidb_mem_quota_query = 16 MiB (test/sql/memory-quota.sql-integration.mjs):
//  - reading rows costs TiDB memory in proportion to their size: ~18.5 KB records were cancelled from
//    ~300–400 rows per query, also when only LENGTH(record) was selected under ORDER BY … LIMIT
//    (the projection runs above the limit, on full rows);
//  - selecting only the primary key of 1,024 rows costs ~35 KB, whatever the row size;
//  - an aggregate grouped by a NON-unique bucket (seq DIV 16) is computed in the storage coprocessor:
//    ~25–300 KB for 1,000–2,000 rows of any size. (Grouping by the primary key itself is optimised away
//    into a full-row read, so buckets are never the bare key.)
// So each page is chosen in three cheap steps, and only then read:
//  1. the next WINDOW keys after the cursor (keys only);
//  2. per-bucket COUNT / MIN / MAX key / SUM of stored bytes / SUM of worst-case response bytes, for
//     the rows of that window (aggregate in the coprocessor);
//  3. as many whole buckets as fit the budgets (stored bytes, response bytes, rows), at least one; a
//     bucket that does not fit alone is read row by row, and a single row that does not fit the
//     response limit is an explicit error naming it (never skipped).
// The buckets of one window are used up page by page before the next window is planned. If a size
// query is ever refused (e.g. an engine that does not push the aggregate down), the window is halved
// and the step retried, down to one bucket; if a page read is refused although its estimate fitted, it
// is retried as one bucket, then that bucket row by row. Reads are keyset ranges (index range scans,
// never OFFSET), so concurrent appends cannot cause gaps or duplicates; `upTo` bounds a read to a head
// captured before it started.
export const PAGE = Object.freeze({ window: 1024, bucket: 16, maxRows: 2000, storedBytes: 1024 * 1024, responseBytes: 3 * 1024 * 1024, keysOnly: 5000 });
/** A row larger than one Forge SQL response can carry: reported, never skipped. */
export class RowTooLargeError extends Error {
  constructor(table, key, cause) {
    super(`a ${table} row is larger than one database response can carry (${JSON.stringify(key)})`, cause ? { cause } : undefined);
    this.code = 'ROW_TOO_LARGE';
    this.table = table;
    this.key = key;
  }
}
// Worst-case response bytes from stored bytes: TEXT that may hold raw control characters becomes up
// to 6 bytes per stored byte in a JSON response (\u0001); stored JSON (already escaped) at most 2.
const SIZES = {
  chain: { stored: 'LENGTH(record)', wire: '2 * LENGTH(record) + 64' },
  decisions: {
    stored: "LENGTH(COALESCE(rationale, '')) + LENGTH(conditions) + LENGTH(questions) + LENGTH(signal_set) + LENGTH(COALESCE(detail, '')) + 600",
    wire: "6 * LENGTH(COALESCE(rationale, '')) + 2 * (LENGTH(conditions) + LENGTH(questions) + LENGTH(signal_set) + LENGTH(COALESCE(detail, ''))) + 800",
  },
};
/**
 * The plan for one table. `keys` are its primary-key columns in order: ['seq'] or ['issue_id', 'seq'];
 * the last key is numeric. Key tuples are compared with the same order the database uses (ASCII
 * digits and letters only: issue ids are numeric strings, so binary and JS string order agree).
 */
function keyset(keys) {
  const last = keys.at(-1);
  const after = (k) => (keys.length === 1
    ? { sql: `${last} > ?`, params: [k[0]] }
    : { sql: `(${keys[0]} > ? OR (${keys[0]} = ? AND ${last} > ?))`, params: [k[0], k[0], k[1]] });
  const upTo = (k) => (keys.length === 1
    ? { sql: `${last} <= ?`, params: [k[0]] }
    : { sql: `(${keys[0]} < ? OR (${keys[0]} = ? AND ${last} <= ?))`, params: [k[0], k[0], k[1]] });
  const eq = (k) => (keys.length === 1 ? { sql: `${last} = ?`, params: [k[0]] } : { sql: `${keys[0]} = ? AND ${last} = ?`, params: [k[0], k[1]] });
  const order = keys.map((c) => `${c} ASC`).join(', ');
  const tuple = (row) => keys.map((c) => (c === last ? Number(row[c]) : String(row[c])));
  return { after, upTo, eq, order, tuple };
}
const cmp = (a, b) => {
  for (let i = 0; i < a.length; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
};
/** Text of a database error, including Forge SQL's `suggestion` and `context` fields. */
const errorText = (e) => {
  let ctx = '';
  try {
    ctx = e?.context ? JSON.stringify(e.context) : '';
  } catch {
    ctx = '';
  }
  return `${e?.code ?? ''} ${e?.message ?? e ?? ''} ${e?.suggestion ?? ''} ${ctx}`;
};
/** The engine refused the query for its size (memory quota, response size or time), not a fault. */
const isRefusal = (e) => /memory|too large|size limit|exceed|time ?out|timed out|execution time|interrupted|\b(?:3024|8175|1317)\b/i.test(errorText(e));
async function halving(fn, size, min) {
  for (let n = size; ; n = Math.max(min, Math.floor(n / 2))) {
    try {
      return await fn(n);
    } catch (e) {
      // Only a refused (resource) query is retried smaller; a malformed statement is a bug, not a size.
      if (n <= min || e instanceof RowTooLargeError || /syntax/i.test(String(e?.message))) throw e;
    }
  }
}
/**
 * Every row of `table` (optionally only up to the key tuple `upTo`), in key order, read in pages that
 * stay within Forge SQL's memory and response limits whatever the rows hold.
 */
export async function pagedRead({ table, keys, select = '*', upTo = null, after = null }) {
  const K = keyset(keys);
  const size = SIZES[table];
  const last = keys.at(-1);
  const bucket = keys.length === 1 ? `${last} DIV ${PAGE.bucket}` : `${keys[0]}, ${last} DIV ${PAGE.bucket}`;
  const where = (parts) => {
    const p = parts.filter(Boolean);
    return { sql: p.length ? `WHERE ${p.map((x) => x.sql).join(' AND ')}` : '', params: p.flatMap((x) => x.params) };
  };
  const bound = upTo ? K.upTo(upTo) : null;
  const out = [];
  let cursor = after;
  let groups = []; // planned buckets after the cursor, in key order (from one window, used up page by page)
  let single = false; // a page of this window was refused: read its remaining buckets one at a time
  let refusedBucket = null; // a one-bucket page that was refused: read that bucket row by row
  /** Steps 1 and 2: the buckets of the next window of keys, with their sizes. */
  const plan = () => halving(async (windowSize) => {
    const w = where([cursor && K.after(cursor), bound]);
    const ks = await many(`SELECT ${keys.join(', ')} FROM ${table} ${w.sql} ORDER BY ${K.order} LIMIT ${windowSize}`, ...w.params);
    if (!ks.length) return [];
    const r = where([cursor && K.after(cursor), K.upTo(K.tuple(ks.at(-1)))]);
    const rows = await many(
      `SELECT ${keys.length === 2 ? `${keys[0]} AS k1, ` : ''}MIN(${last}) AS lo, MAX(${last}) AS hi, COUNT(*) AS n, SUM(${size.stored}) AS stored_bytes, SUM(${size.wire}) AS wire_bytes
       FROM ${table} ${r.sql} GROUP BY ${bucket}`,
      ...r.params,
    );
    const k = (g, c) => (keys.length === 2 ? [String(g.k1), Number(c)] : [Number(c)]);
    return rows.map((g) => ({ lo: k(g, g.lo), hi: k(g, g.hi), n: Number(g.n), stored: Number(g.stored_bytes), wire: Number(g.wire_bytes) })).sort((x, y) => cmp(x.lo, y.lo));
  }, PAGE.window, PAGE.bucket);
  /** A bucket that does not fit one page: its rows one at a time, each read by its exact key. */
  async function rowByRow(g) {
    for (let c = cursor; ;) {
      const next = where([c && K.after(c), K.upTo(g.hi)]);
      const [k] = await many(`SELECT ${keys.join(', ')} FROM ${table} ${next.sql} ORDER BY ${K.order} LIMIT 1`, ...next.params);
      if (!k) return;
      const key = K.tuple(k);
      const exact = where([K.eq(key)]);
      let row;
      try {
        [row] = await many(`SELECT ${select} FROM ${table} ${exact.sql}`, ...exact.params);
      } catch (e) {
        // Only a refusal makes the row "too large"; any other failure (a dropped connection) is itself.
        throw isRefusal(e) ? new RowTooLargeError(table, key, e) : e;
      }
      if (row) out.push(row); // (append-only tables: a key that was just listed still exists)
      c = key;
    }
  }
  for (;;) {
    if (!groups.length) {
      groups = await plan();
      single = false;
    }
    if (!groups.length) return out;
    // Step 3: whole buckets within the budgets (always at least one).
    let take = 0;
    let rows = 0;
    let stored = 0;
    let wire = 0;
    for (const g of groups) {
      if (take > 0 && (single || rows + g.n > PAGE.maxRows || stored + g.stored > PAGE.storedBytes || wire + g.wire > PAGE.responseBytes)) break;
      rows += g.n;
      stored += g.stored;
      wire += g.wire;
      take++;
    }
    const first = groups[0];
    if (take === 1 && (first === refusedBucket || (first.n > 1 && (first.stored > PAGE.storedBytes || first.wire > PAGE.responseBytes)))) {
      await rowByRow(first);
      cursor = first.hi;
      groups = groups.slice(1);
      continue;
    }
    const pageEnd = groups[take - 1].hi;
    const q = where([cursor && K.after(cursor), K.upTo(pageEnd)]);
    let page;
    try {
      page = await many(`SELECT ${select} FROM ${table} ${q.sql} ORDER BY ${K.order}`, ...q.params);
    } catch (e) {
      if (/syntax/i.test(String(e?.message))) throw e;
      // Refused although the estimate fitted (the engine counted more than estimated): retry smaller,
      // first one bucket per page for the rest of this window, then a refused bucket row by row.
      if (take > 1) single = true;
      else refusedBucket = first;
      continue;
    }
    out.push(...page);
    cursor = pageEnd;
    groups = groups.slice(take);
  }
}
/** Keys-only reads (tiny rows): plain keyset pages. */
async function pagedKeys({ table, keys, select }) {
  const K = keyset(keys);
  const out = [];
  for (let cursor = null; ;) {
    const w = cursor ? K.after(cursor) : null;
    const rows = await many(`SELECT ${select} FROM ${table} ${w ? `WHERE ${w.sql}` : ''} ORDER BY ${K.order} LIMIT ${PAGE.keysOnly}`, ...(w ? w.params : []));
    out.push(...rows);
    if (rows.length < PAGE.keysOnly) return out;
    cursor = K.tuple(rows.at(-1));
  }
}
/** Small, bounded rows (assignments, settings: < 1 KB each): plain keyset pages of 1,000. */
async function pagedSmall({ table, keys, select }) {
  const K = keyset(keys);
  const out = [];
  for (let cursor = null; ;) {
    const w = cursor ? K.after(cursor) : null;
    const rows = await many(`SELECT ${select} FROM ${table} ${w ? `WHERE ${w.sql}` : ''} ORDER BY ${K.order} LIMIT 1000`, ...(w ? w.params : []));
    out.push(...rows);
    if (rows.length < 1000) return out;
    cursor = K.tuple(rows.at(-1));
  }
}
/** Every signed record in chain order (no cap: see PAGE), optionally only those with afterSeq < seq ≤ upToSeq. */
const allChainRecords = async ({ upToSeq = null, afterSeq = null } = {}) => (await pagedRead({
  table: 'chain', keys: ['seq'], select: 'seq, record', upTo: upToSeq === null ? null : [Number(upToSeq)], after: afterSeq === null ? null : [Number(afterSeq)],
})).map((r) => JSON.parse(r.record));

export const SCREENING_STATES = Object.freeze({ QUEUED: 'QUEUED', SCREENING: 'SCREENING', SCREENED: 'SCREENED', FAILED: 'SCREENING_FAILED' });

export const workItems = {
  /** Record an event for an issue; returns the new request sequence. Creates the row if needed. */
  async recordEvent({ issueId, issueKey, projectKey, now, contentChange }) {
    const ins = await run(
      'INSERT IGNORE INTO work_items (issue_id, issue_key, project_key, state, request_seq, last_event_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
      issueId, issueKey, projectKey, SCREENING_STATES.QUEUED, now, now, now,
    );
    if (affected(ins) === 0) {
      await run(
        `UPDATE work_items SET request_seq = request_seq + 1, issue_key = ?, project_key = ?, last_event_at = ?, updated_at = ?,
           state = CASE WHEN ? = 1 AND state IN ('SCREENED', 'SCREENING_FAILED') THEN 'QUEUED' ELSE state END
         WHERE issue_id = ?`,
        issueKey, projectKey, now, now, contentChange ? 1 : 0, issueId,
      );
    }
    return (await one('SELECT request_seq FROM work_items WHERE issue_id = ?', issueId))?.request_seq ?? 1;
  },

  /** Manual re-check, rate-limited by a conditional update. Returns true if accepted. */
  async requestManual({ issueId, issueKey, projectKey, now, minIntervalMs }) {
    await run(
      'INSERT IGNORE INTO work_items (issue_id, issue_key, project_key, state, request_seq, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
      issueId, issueKey, projectKey, SCREENING_STATES.QUEUED, now, now,
    );
    const r = await run(
      `UPDATE work_items SET manual_request_at = ?, request_seq = request_seq + 1, updated_at = ?,
         state = CASE WHEN state IN ('SCREENED', 'SCREENING_FAILED') THEN 'QUEUED' ELSE state END,
         attempts = CASE WHEN state = 'SCREENING_FAILED' THEN 0 ELSE attempts END
       WHERE issue_id = ? AND (manual_request_at IS NULL OR manual_request_at < ?)`,
      now, now, issueId, now - minIntervalMs,
    );
    return affected(r) === 1;
  },

  /** Take an exclusive, expiring lease. Returns the row as claimed, or null if another worker holds it. */
  async claim({ issueId, token, now, leaseMs }) {
    const r = await run(
      `UPDATE work_items SET lease_token = ?, lease_until = ?, attempts = attempts + 1, updated_at = ?,
         state = CASE WHEN state IN ('QUEUED', 'SCREENING_FAILED') THEN 'SCREENING' ELSE state END
       WHERE issue_id = ? AND (lease_until IS NULL OR lease_until < ?)`,
      token, now + leaseMs, now, issueId, now,
    );
    if (affected(r) !== 1) return null;
    return one('SELECT * FROM work_items WHERE issue_id = ? AND lease_token = ?', issueId, token);
  },

  /** Publish a result only if we still hold the lease. Returns false if the lease was lost. */
  async finalize({ issueId, token, screeningId, fp, outcome, seqAtClaim, now }) {
    const r = await run(
      `UPDATE work_items SET outcome = ?, screening_id = ?, screened_fp = ?, processed_seq = GREATEST(processed_seq, ?),
         state = CASE WHEN request_seq > ? THEN 'QUEUED' ELSE 'SCREENED' END,
         lease_token = NULL, lease_until = NULL, attempts = 0, last_error = NULL, version = version + 1, updated_at = ?
       WHERE issue_id = ? AND lease_token = ?`,
      outcome, screeningId, fp, seqAtClaim, seqAtClaim, now, issueId, token,
    );
    return affected(r) === 1;
  },

  /** Release after a failure. terminal → SCREENING_FAILED (visible, never "clean"); otherwise stays queued for retry. */
  async fail({ issueId, token, code, terminal, now }) {
    const r = await run(
      `UPDATE work_items SET state = ?, last_error = ?, lease_token = NULL, lease_until = NULL, updated_at = ?
       WHERE issue_id = ? AND lease_token = ?`,
      terminal ? SCREENING_STATES.FAILED : SCREENING_STATES.QUEUED, code, now, issueId, token,
    );
    return affected(r) === 1;
  },

  async release({ issueId, token, now }) {
    await run('UPDATE work_items SET lease_token = NULL, lease_until = NULL, updated_at = ? WHERE issue_id = ? AND lease_token = ?', now, issueId, token);
  },

  get: (issueId) => one('SELECT * FROM work_items WHERE issue_id = ?', issueId),

  /** Work item + its current screening in ONE query (panel/workspace hot path). */
  async getView(issueId) {
    const r = await one(
      `SELECT w.*, s.screening_id AS s_id, s.outcome AS s_outcome, s.mode AS s_mode, s.model AS s_model, s.result AS s_result, s.quality AS s_quality,
              s.pipeline_version AS s_pipeline_version, s.ai_status AS s_ai_status, s.created_at AS s_created_at
       FROM work_items w LEFT JOIN screenings s ON s.screening_id = w.screening_id WHERE w.issue_id = ?`,
      issueId,
    );
    if (!r) return { row: null, screening: null };
    const screening = r.s_id
      ? { screening_id: r.s_id, outcome: r.s_outcome, mode: r.s_mode, model: r.s_model, result: JSON.parse(r.s_result), quality: JSON.parse(r.s_quality), pipeline_version: r.s_pipeline_version, ai_status: r.s_ai_status, created_at: r.s_created_at }
      : null;
    return { row: r, screening };
  },

  async listByOutcomes(outcomes, states, limit) {
    return many(
      `SELECT issue_id, issue_key, project_key, state, outcome, screening_id, updated_at FROM work_items
       WHERE (outcome IN (${placeholders(outcomes.length)}) AND state = 'SCREENED') OR state IN (${placeholders(states.length)})
       ORDER BY updated_at ASC LIMIT ${Number(limit) | 0}`,
      ...outcomes, ...states,
    );
  },

  /** Rows whose processing appears stuck: queued/screening, not updated recently, no live lease. */
  listStuck: ({ olderThan, now, limit }) =>
    many(
      `SELECT issue_id, issue_key, project_key, attempts FROM work_items
       WHERE state IN ('QUEUED', 'SCREENING') AND updated_at < ? AND (lease_until IS NULL OR lease_until < ?)
       ORDER BY updated_at ASC LIMIT ${Number(limit) | 0}`,
      olderThan, now,
    ),

  async markFailedIfStuck({ issueId, code, now }) {
    const r = await run(
      `UPDATE work_items SET state = 'SCREENING_FAILED', last_error = ?, updated_at = ?
       WHERE issue_id = ? AND state IN ('QUEUED', 'SCREENING') AND (lease_until IS NULL OR lease_until < ?)`,
      code, now, issueId, now,
    );
    return affected(r) === 1;
  },

  async touch({ issueId, now }) {
    await run('UPDATE work_items SET updated_at = ? WHERE issue_id = ?', now, issueId);
  },

  /** Queue a re-check only if the row is still SCREENED (idempotent; concurrent events win). */
  async queueIfScreened({ issueId, now }) {
    const r = await run("UPDATE work_items SET state = 'QUEUED', request_seq = request_seq + 1, updated_at = ? WHERE issue_id = ? AND state = 'SCREENED'", now, issueId);
    return affected(r) === 1;
  },

  countByState: () => many('SELECT state, COUNT(*) AS n FROM work_items GROUP BY state'),

  async remove(issueId) {
    await run('DELETE FROM work_items WHERE issue_id = ?', issueId);
  },
};

export const screenings = {
  async insert(s) {
    const r = await run(
      `INSERT IGNORE INTO screenings (screening_id, issue_id, fp, pipeline_version, mode, model, outcome, result, quality, ai_status, tokens_in, tokens_out, model_ms, total_ms, queue_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      s.screeningId, s.issueId, s.fp, s.pipelineVersion, s.mode, s.model ?? null, s.outcome, JSON.stringify(s.result), JSON.stringify(s.quality),
      s.aiStatus ?? null, s.tokensIn ?? null, s.tokensOut ?? null, s.modelMs ?? null, s.totalMs ?? null, s.queueMs ?? null, s.createdAt,
    );
    return affected(r) === 1;
  },
  async get(screeningId) {
    const row = await one('SELECT * FROM screenings WHERE screening_id = ?', screeningId);
    return row ? { ...row, result: JSON.parse(row.result), quality: JSON.parse(row.quality) } : null;
  },
  async getMany(ids) {
    if (!ids.length) return [];
    const rows = await many(`SELECT screening_id, outcome, mode, result FROM screenings WHERE screening_id IN (${placeholders(ids.length)})`, ...ids);
    return rows.map((r) => ({ ...r, result: JSON.parse(r.result) }));
  },
  async removeForIssue(issueId) {
    await run('DELETE FROM screenings WHERE issue_id = ?', issueId);
  },
  /** Was this exact text (fingerprint) screened by the current text extraction? */
  hasCurrentExtraction: async ({ issueId, fp, prefix }) => Boolean(await one('SELECT 1 AS ok FROM screenings WHERE issue_id = ? AND fp = ? AND pipeline_version LIKE ? LIMIT 1', issueId, fp, `${prefix}%`)),
};

export const usage = {
  /** Atomically reserve one AI call within the daily budget. */
  async reserveAiCall({ day, budget }) {
    await run('INSERT IGNORE INTO usage_daily (day) VALUES (?)', day);
    const r = await run('UPDATE usage_daily SET llm_calls = llm_calls + 1 WHERE day = ? AND llm_calls < ?', day, budget);
    return affected(r) === 1;
  },
  /** Give back one reserved call (a call that failed fast, without using the model). Never below 0. */
  async releaseAiCall({ day }) {
    await run('UPDATE usage_daily SET llm_calls = llm_calls - 1 WHERE day = ? AND llm_calls > 0', day);
  },
  async record({ day, fallback, tokensIn = 0, tokensOut = 0 }) {
    await run('INSERT IGNORE INTO usage_daily (day) VALUES (?)', day);
    await run('UPDATE usage_daily SET screenings = screenings + 1, fallbacks = fallbacks + ?, tokens_in = tokens_in + ?, tokens_out = tokens_out + ? WHERE day = ?', fallback ? 1 : 0, tokensIn, tokensOut, day);
  },
  get: (day) => one('SELECT * FROM usage_daily WHERE day = ?', day),
};

/**
 * Hard AI spend cap in micro-USD, enforced atomically (reserve worst case first, then settle).
 * Scope 'total' is every AI call; scope 'background' additionally counts background (migration)
 * calls against their own, smaller cap (services/screening.js).
 */
const SPEND_SCOPES = new Set(['total', 'background']);
const scopeOf = (s) => (SPEND_SCOPES.has(s) ? s : 'total');
export const spend = {
  async reserve({ micros, capMicros, scope = 'total' }) {
    await run('INSERT IGNORE INTO ai_spend (scope) VALUES (?)', scopeOf(scope));
    const r = await run('UPDATE ai_spend SET micros = micros + ?, calls = calls + 1 WHERE scope = ? AND micros + ? <= ?', micros, scopeOf(scope), micros, capMicros);
    return affected(r) === 1;
  },
  async adjust({ deltaMicros, scope = 'total' }) {
    if (deltaMicros) await run('UPDATE ai_spend SET micros = GREATEST(0, micros + ?) WHERE scope = ?', deltaMicros, scopeOf(scope));
  },
  get: (scope = 'total') => one('SELECT micros, calls FROM ai_spend WHERE scope = ?', scopeOf(scope)),
};

// ---------------------------------------------------------------------------------------------
// M3 REVIEW. Decisions and assignments are APPEND-ONLY: there is no UPDATE or DELETE path for them.
// Each write is one INSERT IGNORE keyed by (issue_id, seq) plus a unique request_id, so concurrent or
// repeated submissions resolve atomically: exactly one insert for a given position wins.

const parseDecision = (r) =>
  r && {
    ...r,
    seq: Number(r.seq),
    decided_at: Number(r.decided_at),
    conditions: JSON.parse(r.conditions ?? '[]'),
    questions: JSON.parse(r.questions ?? '[]'),
    signal_set: JSON.parse(r.signal_set ?? '{}'),
    detail: r.detail ? JSON.parse(r.detail) : null,
  };
const parseAssignment = (r) => r && { ...r, seq: Number(r.seq), assigned_at: Number(r.assigned_at) };

export const decisions = {
  async insert(d) {
    const r = await run(
      `INSERT IGNORE INTO decisions (issue_id, seq, decision_id, request_id, kind, decision, rationale, conditions, questions, decided_by, decided_at,
         screening_id, fp, pipeline_version, outcome, signal_set, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      d.issueId, d.seq, d.decisionId, d.requestId, d.kind, d.decision, d.rationale ?? null, JSON.stringify(d.conditions ?? []), JSON.stringify(d.questions ?? []),
      d.decidedBy ?? null, d.decidedAt, d.screeningId, d.fp, d.pipelineVersion, d.outcome ?? null, JSON.stringify(d.signalSet ?? {}), d.detail ? JSON.stringify(d.detail) : null,
    );
    return affected(r) === 1;
  },
  latest: async (issueId) => parseDecision(await one('SELECT * FROM decisions WHERE issue_id = ? ORDER BY seq DESC LIMIT 1', issueId)),
  list: async (issueId) => (await many('SELECT * FROM decisions WHERE issue_id = ? ORDER BY seq ASC', issueId)).map(parseDecision),
  byRequest: async (requestId) => parseDecision(await one('SELECT * FROM decisions WHERE request_id = ?', requestId)),
  /** Decisions without a chain record (partial failure between insert and anchoring). */
  unanchored: async (limit) =>
    (await many(`SELECT d.* FROM decisions d LEFT JOIN chain c ON c.decision_id = d.decision_id WHERE c.decision_id IS NULL ORDER BY d.decided_at ASC LIMIT ${Number(limit) | 0}`)).map(parseDecision),
};

export const assignments = {
  async insert(a) {
    const r = await run(
      'INSERT IGNORE INTO assignments (issue_id, seq, assignee, assigned_by, assigned_at, request_id) VALUES (?, ?, ?, ?, ?, ?)',
      a.issueId, a.seq, a.assignee ?? null, a.assignedBy, a.assignedAt, a.requestId,
    );
    return affected(r) === 1;
  },
  latest: async (issueId) => parseAssignment(await one('SELECT * FROM assignments WHERE issue_id = ? ORDER BY seq DESC LIMIT 1', issueId)),
  list: async (issueId) => (await many('SELECT * FROM assignments WHERE issue_id = ? ORDER BY seq ASC', issueId)).map(parseAssignment),
  byRequest: async (requestId) => parseAssignment(await one('SELECT * FROM assignments WHERE request_id = ?', requestId)),
};

export const chain = {
  head: () => one('SELECT seq, record_hash FROM chain ORDER BY seq DESC LIMIT 1'),
  async insert({ seq, decisionId, record, recordHash, createdAt }) {
    const r = await run('INSERT IGNORE INTO chain (seq, decision_id, record, record_hash, created_at) VALUES (?, ?, ?, ?, ?)', seq, decisionId, JSON.stringify(record), recordHash, createdAt);
    return affected(r) === 1;
  },
  byDecision: async (decisionId) => {
    const r = await one('SELECT seq, record FROM chain WHERE decision_id = ?', decisionId);
    return r ? { seq: Number(r.seq), record: JSON.parse(r.record) } : null;
  },
  /** The WHOLE chain, in order. (Was capped at 5,000 records, which made a longer valid history look
   *  truncated: verify, key attestation, export and restore all read it.) */
  all: allChainRecords,
  /**
   * The highest seq of a legacy (v2, HMAC) record after `afterSeq`, or null. One aggregate row, evaluated
   * in the storage layer (a filtered scan, no rows returned). Records are stored as JSON.stringify
   * output (no spaces), so the field is `"v":2,` or, if a restored record put it last, `"v":2}`; text
   * inside a record can never produce either (quotes in values are stored escaped as \").
   */
  lastLegacySeq: async ({ afterSeq = 0 } = {}) => {
    const r = await one(`SELECT MAX(seq) AS m FROM chain WHERE seq > ? AND (record LIKE '%"v":2,%' OR record LIKE '%"v":2}%')`, Number(afterSeq));
    return r?.m === null || r?.m === undefined ? null : Number(r.m);
  },
  /** Records for a set of decisions (one statement; used by the workspace history). */
  forDecisions: async (ids) => {
    const clean = ids.filter((x) => /^[0-9a-f]{64}$/.test(String(x))).slice(0, 200);
    if (!clean.length) return [];
    return (await many(`SELECT seq, decision_id, record FROM chain WHERE decision_id IN (${placeholders(clean.length)})`, ...clean)).map((r) => ({ seq: Number(r.seq), decisionId: r.decision_id, record: JSON.parse(r.record) }));
  },
};

/** Inbox candidates with their latest decision and assignment (grouped derived tables, one statement). */
export async function inboxCandidates({ projectKey = null, outcome = null, limit = 300 }) {
  const where = ["(w.outcome IN ('NEEDS_INFO', 'REVIEW_REQUIRED', 'DPIA_LIKELY') OR d.decision IS NOT NULL OR w.state IN ('QUEUED', 'SCREENING', 'SCREENING_FAILED'))"];
  const params = [];
  if (projectKey) {
    where.push('w.project_key = ?');
    params.push(projectKey);
  }
  if (outcome) {
    where.push('w.outcome = ?');
    params.push(outcome);
  }
  const rows = await many(
    `SELECT w.issue_id, w.issue_key, w.project_key, w.state, w.outcome, w.screening_id, w.screened_fp, w.updated_at, w.created_at,
            d.decision AS d_decision, d.fp AS d_fp, d.seq AS d_seq, d.decided_at AS d_at, d.detail AS d_detail,
            a.assignee AS a_assignee, a.seq AS a_seq
     FROM work_items w
     LEFT JOIN (SELECT issue_id, MAX(seq) AS max_seq FROM decisions GROUP BY issue_id) dm ON dm.issue_id = w.issue_id
     LEFT JOIN decisions d ON d.issue_id = dm.issue_id AND d.seq = dm.max_seq
     LEFT JOIN (SELECT issue_id, MAX(seq) AS max_seq FROM assignments GROUP BY issue_id) am ON am.issue_id = w.issue_id
     LEFT JOIN assignments a ON a.issue_id = am.issue_id AND a.seq = am.max_seq
     WHERE ${where.join(' AND ')}
     ORDER BY w.updated_at ASC LIMIT ${Number(limit) | 0}`,
    ...params,
  );
  return rows.map((r) => ({
    ...r,
    updated_at: Number(r.updated_at),
    latest: r.d_decision ? { decision: r.d_decision, fp: r.d_fp, seq: Number(r.d_seq), decided_at: Number(r.d_at), carried: r.d_detail ? JSON.parse(r.d_detail)?.carried ?? null : null } : null,
    assignee: r.a_assignee ?? null,
  }));
}

// ---- M4 ENFORCE ----------------------------------------------------------------------------------

/** Append-only admin settings. The latest row per setting is the value; each row is an audit event. */
export const settingsEvents = {
  latest: (setting) => one('SELECT setting, seq, value, changed_by, changed_at, note FROM settings_events WHERE setting = ? ORDER BY seq DESC LIMIT 1', setting),
  history: (setting, limit = 20) => many(`SELECT setting, seq, value, changed_by, changed_at, note FROM settings_events WHERE setting = ? ORDER BY seq DESC LIMIT ${Number(limit) | 0}`, setting),
  async insert({ setting, seq, value, changedBy, changedAt, requestId, note }) {
    const r = await run('INSERT IGNORE INTO settings_events (setting, seq, value, changed_by, changed_at, request_id, note) VALUES (?, ?, ?, ?, ?, ?, ?)', setting, seq, value, changedBy, changedAt, requestId, note ?? null);
    return affected(r) === 1;
  },
  byRequest: (requestId) => one('SELECT setting, seq, value, changed_by, changed_at, note FROM settings_events WHERE request_id = ?', requestId),
};

export const gateEvents = {
  async insert(e) {
    await run(
      `INSERT INTO gate_events (at, issue_id, project_key, from_status, to_status, mode, verdict, reason, policy_version, decision_seq, content_ref, ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      e.at, e.issueId ?? null, e.projectKey ?? null, e.from ?? null, e.to ?? null, e.mode, e.verdict, e.reason, e.policyVersion, e.decisionSeq ?? null, e.contentRef ?? null, e.ms ?? null,
    );
  },
  recent: (limit = 20) => many(`SELECT id, at, issue_id, project_key, from_status, to_status, mode, verdict, reason, policy_version, decision_seq, content_ref, ms FROM gate_events ORDER BY at DESC LIMIT ${Number(limit) | 0}`),
  forIssue: (issueId, limit = 10) => many(`SELECT id, at, issue_id, project_key, from_status, to_status, mode, verdict, reason, policy_version, decision_seq, content_ref, ms FROM gate_events WHERE issue_id = ? ORDER BY at DESC LIMIT ${Number(limit) | 0}`, issueId),
  summary: (since) => many('SELECT verdict, COUNT(*) AS n FROM gate_events WHERE at >= ? GROUP BY verdict', since),
};

const decisionCols = (p) =>
  ['issue_id', 'seq', 'decision_id', 'kind', 'decision', 'rationale', 'conditions', 'questions', 'decided_by', 'decided_at', 'screening_id', 'fp', 'pipeline_version', 'outcome', 'detail']
    .map((c) => `${p}.${c} AS ${p}_${c}`).join(', ');
const pickDecision = (r, p) =>
  r[`${p}_decision_id`]
    ? parseDecision(Object.fromEntries(['issue_id', 'seq', 'decision_id', 'kind', 'decision', 'rationale', 'conditions', 'questions', 'decided_by', 'decided_at', 'screening_id', 'fp', 'pipeline_version', 'outcome', 'detail'].map((c) => [c, r[`${p}_${c}`]])))
    : null;

/**
 * Everything the gate needs for one issue in ONE statement: the work item, the latest decision,
 * the latest human decision, both signed chain records, and the current gate mode.
 * Statement-level consistency: no interleaving write can produce a mixed snapshot.
 */
export async function gateSnapshot(issueId, now = Date.now()) {
  const r = await one(
    `SELECT w.issue_id AS w_issue_id, w.project_key AS w_project_key, w.state AS w_state, w.outcome AS w_outcome, w.screening_id AS w_screening_id, w.screened_fp AS w_screened_fp,
            ${decisionCols('d')}, ${decisionCols('h')},
            cd.record AS cd_record, ch.record AS ch_record,
            g.value AS g_mode, g.seq AS g_seq,
            (SELECT le.outcome FROM ledger_events le WHERE le.type = 'restore' ORDER BY le.at DESC, le.id DESC LIMIT 1) AS r_outcome,
            (SELECT COUNT(*) FROM recovery_sessions rs WHERE rs.used_at IS NULL AND rs.expires_at > ?) AS r_open
     FROM (SELECT 1 AS one) base
     LEFT JOIN work_items w ON w.issue_id = ?
     LEFT JOIN (SELECT MAX(seq) AS max_seq FROM decisions WHERE issue_id = ?) dm ON 1 = 1
     LEFT JOIN decisions d ON d.issue_id = ? AND d.seq = dm.max_seq
     LEFT JOIN (SELECT MAX(seq) AS max_seq FROM decisions WHERE issue_id = ? AND kind = 'human') hm ON 1 = 1
     LEFT JOIN decisions h ON h.issue_id = ? AND h.seq = hm.max_seq
     LEFT JOIN chain cd ON cd.decision_id = d.decision_id
     LEFT JOIN chain ch ON ch.decision_id = h.decision_id
     LEFT JOIN (SELECT MAX(seq) AS max_seq FROM settings_events WHERE setting = 'gate.mode') gm ON 1 = 1
     LEFT JOIN settings_events g ON g.setting = 'gate.mode' AND g.seq = gm.max_seq`,
    now, issueId, issueId, issueId, issueId, issueId,
  );
  if (!r) throw new Error('gate snapshot returned no row');
  const record = (x) => (x ? JSON.parse(x) : null);
  return {
    item: r.w_issue_id ? { issue_id: r.w_issue_id, project_key: r.w_project_key, state: r.w_state, outcome: r.w_outcome, screening_id: r.w_screening_id, screened_fp: r.w_screened_fp } : null,
    latest: pickDecision(r, 'd'),
    latestHuman: pickDecision(r, 'h'),
    latestRecord: record(r.cd_record),
    humanRecord: record(r.ch_record),
    mode: r.g_mode ?? null,
    modeSeq: r.g_seq === null || r.g_seq === undefined ? 0 : Number(r.g_seq),
    // M5: a restore that is being applied (in_progress), stopped part-way, or is being verified closes
    // the gate. A rejected confirm is logged as type restore_rejected, so it can never mask these.
    restore: r.r_outcome === 'failed_partial' || r.r_outcome === 'in_progress' ? 'incomplete' : Number(r.r_open ?? 0) > 0 ? 'in_progress' : null,
  };
}

/** Lightweight dependency probe for the health check (all gate tables reachable). */
export const gateTablesReachable = () => one('SELECT (SELECT COUNT(*) FROM settings_events) AS s, (SELECT COUNT(*) FROM gate_events WHERE at > 0 LIMIT 1) AS g, (SELECT COUNT(*) FROM chain) AS c');

// ---- M5 RECORD & RECOVERY ------------------------------------------------------------------------
const parseKey = (r) => r && { kid: r.kid, alg: r.alg, publicKey: r.public_key, registeredAt: r.registered_at, selfSig: r.self_sig };
const parseSuccession = (r) => r && { fromKid: r.from_kid, toKid: r.to_kid, at: r.at, toSig: r.to_sig, fromSig: r.from_sig ?? null };
const parseCheckpoint = (r) => r && { siteId: null, seq: Number(r.seq), hash: r.hash, kid: r.kid, at: r.at, purpose: r.purpose, sig: r.sig };

export const recordKeys = {
  all: async () => (await many('SELECT kid, alg, public_key, registered_at, self_sig FROM record_keys ORDER BY registered_at ASC')).map(parseKey),
  async insert(k) {
    const r = await run('INSERT IGNORE INTO record_keys (kid, alg, public_key, registered_at, self_sig) VALUES (?, ?, ?, ?, ?)', k.kid, k.alg, k.publicKey, k.registeredAt, k.selfSig);
    return affected(r) === 1;
  },
};

export const keySuccessions = {
  all: async () => (await many('SELECT from_kid, to_kid, at, to_sig, from_sig FROM key_successions')).map(parseSuccession),
  async insert(s) {
    const r = await run('INSERT IGNORE INTO key_successions (from_kid, to_kid, at, to_sig, from_sig) VALUES (?, ?, ?, ?, ?)', s.fromKid, s.toKid, s.at, s.toSig, s.fromSig ?? null);
    return affected(r) === 1;
  },
};

/** Trust material for the gate: registry + successions in one statement. */
export async function trustMaterial() {
  const rows = await many(
    `SELECT 'k' AS t, kid AS a, alg AS b, public_key AS c, registered_at AS d, self_sig AS e, NULL AS f FROM record_keys
     UNION ALL SELECT 's' AS t, from_kid, to_kid, at, to_sig, from_sig, NULL FROM key_successions`,
  );
  return {
    registry: rows.filter((r) => r.t === 'k').map((r) => ({ kid: r.a, alg: r.b, publicKey: r.c, registeredAt: r.d, selfSig: r.e })),
    successions: rows.filter((r) => r.t === 's').map((r) => ({ fromKid: r.a, toKid: r.b, at: r.c, toSig: r.d, fromSig: r.e ?? null })),
  };
}

export const checkpoints = {
  all: async () => (await many('SELECT seq, hash, kid, at, purpose, sig FROM checkpoints ORDER BY seq ASC, id ASC')).map(parseCheckpoint),
  async insert(c) {
    const r = await run('INSERT IGNORE INTO checkpoints (seq, hash, kid, at, purpose, sig) VALUES (?, ?, ?, ?, ?, ?)', c.seq, c.hash, c.kid, c.at, c.purpose, c.sig);
    return affected(r) === 1;
  },
};

export const ledgerEvents = {
  async insert(e) {
    await run('INSERT INTO ledger_events (at, type, actor, outcome, head_seq, digest, summary) VALUES (?, ?, ?, ?, ?, ?, ?)', e.at, e.type, e.actor ?? null, e.outcome, e.headSeq ?? null, e.digest ?? null, e.summary ? JSON.stringify(e.summary) : null);
  },
  latest: async (type) => {
    const r = await one('SELECT id, at, type, actor, outcome, head_seq, digest, summary FROM ledger_events WHERE type = ? ORDER BY at DESC, id DESC LIMIT 1', type);
    return r && { ...r, at: Number(r.at), head_seq: r.head_seq === null ? null : Number(r.head_seq), summary: r.summary ? JSON.parse(r.summary) : null };
  },
  recent: async (limit = 10) => (await many(`SELECT id, at, type, actor, outcome, head_seq, digest, summary FROM ledger_events ORDER BY at DESC, id DESC LIMIT ${Number(limit) | 0}`)).map((r) => ({ ...r, at: Number(r.at), head_seq: r.head_seq === null ? null : Number(r.head_seq), summary: r.summary ? JSON.parse(r.summary) : null })),
};

export const recoverySessions = {
  async insert(s) {
    await run('INSERT INTO recovery_sessions (token_hash, actor, digest, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', s.tokenHash, s.actor, s.digest, s.createdAt, s.expiresAt);
  },
  /** Atomically consume a session: succeeds once, for the same actor, before expiry. */
  async consume({ tokenHash, actor, now }) {
    const r = await run('UPDATE recovery_sessions SET used_at = ? WHERE token_hash = ? AND actor = ? AND used_at IS NULL AND expires_at > ?', now, tokenHash, actor, now);
    if (affected(r) !== 1) return null;
    return one('SELECT token_hash, actor, digest, created_at, expires_at, used_at FROM recovery_sessions WHERE token_hash = ?', tokenHash);
  },
  /** Invalidate all open sessions (a new verification supersedes older ones). */
  expireAll: (now) => run('UPDATE recovery_sessions SET expires_at = ? WHERE used_at IS NULL AND expires_at > ?', now, now),
  active: (now) => one('SELECT COUNT(*) AS n FROM recovery_sessions WHERE used_at IS NULL AND expires_at > ?', now).then((r) => Number(r?.n ?? 0) > 0),
};

/** Counts that decide whether the decision store is empty (restore is only allowed into an empty store). */
export const storeCounts = () => one('SELECT (SELECT COUNT(*) FROM decisions) AS decisions, (SELECT COUNT(*) FROM chain) AS chain, (SELECT COUNT(*) FROM assignments) AS assignments');

/** Full export reads (ordered). */
export const exportReads = {
  chain: allChainRecords,
  decisions: async () => (await pagedRead({ table: 'decisions', keys: ['issue_id', 'seq'] })).map(parseDecision),
  assignments: async () => (await pagedSmall({ table: 'assignments', keys: ['issue_id', 'seq'], select: '*' })).map(parseAssignment),
  settings: async () => pagedSmall({ table: 'settings_events', keys: ['setting', 'seq'], select: 'setting, seq, value, changed_by, changed_at, request_id, note' }),
};

/**
 * Restore writes: multi-row INSERT IGNORE batches (idempotent and resumable; a whole restore of
 * thousands of decisions fits one resolver invocation). Each returns how many rows were inserted.
 */
async function insertIgnoreBatch(table, cols, rows, valuesOf) {
  if (!rows.length) return 0;
  const tuple = `(${cols.map(() => '?').join(', ')})`;
  const r = await run(`INSERT IGNORE INTO ${table} (${cols.join(', ')}) VALUES ${rows.map(() => tuple).join(', ')}`, ...rows.flatMap(valuesOf));
  return affected(r);
}
/** What an earlier (partial) restore round already wrote: decision keys and chain positions. */
export const restoreReads = {
  async present() {
    const [d, c] = await Promise.all([pagedKeys({ table: 'decisions', keys: ['issue_id', 'seq'], select: 'issue_id, seq' }), pagedKeys({ table: 'chain', keys: ['seq'], select: 'seq' })]);
    return { decisions: new Set(d.map((r) => `${r.issue_id}#${Number(r.seq)}`)), chain: new Set(c.map((r) => Number(r.seq))) };
  },
};
export const restoreWrites = {
  chainRecords: (records) => insertIgnoreBatch('chain', ['seq', 'decision_id', 'record', 'record_hash', 'created_at'], records, (r) => [r.seq, r.decisionId, JSON.stringify(r), r.hash, Date.parse(r.decidedAt) || 0]),
  decisions: (rows) =>
    insertIgnoreBatch(
      'decisions',
      ['issue_id', 'seq', 'decision_id', 'request_id', 'kind', 'decision', 'rationale', 'conditions', 'questions', 'decided_by', 'decided_at', 'screening_id', 'fp', 'pipeline_version', 'outcome', 'signal_set', 'detail'],
      rows,
      (d) => [
        d.issue_id, d.seq, d.decision_id, d.request_id, d.kind, d.decision, d.rationale ?? null, JSON.stringify(d.conditions ?? []), JSON.stringify(d.questions ?? []),
        d.decided_by ?? null, d.decided_at, d.screening_id, d.fp, d.pipeline_version, d.outcome ?? null, JSON.stringify(d.signal_set ?? {}), d.detail ? JSON.stringify(d.detail) : null,
      ],
    ),
  assignments: (rows) => insertIgnoreBatch('assignments', ['issue_id', 'seq', 'assignee', 'assigned_by', 'assigned_at', 'request_id'], rows, (a) => [a.issue_id, a.seq, a.assignee ?? null, a.assigned_by, a.assigned_at, a.request_id]),
  settings: (rows) => insertIgnoreBatch('settings_events', ['setting', 'seq', 'value', 'changed_by', 'changed_at', 'request_id', 'note'], rows, (x) => [x.setting, x.seq, x.value, x.changed_by, x.changed_at, x.request_id, x.note ?? null]),
};

/** Circuit breaker for background AI calls (schema v017). One row per scope. */
export const aiBreaker = {
  get: async (scope) => {
    const r = await one('SELECT failures, until_at FROM ai_breaker WHERE scope = ?', scope);
    return r ? { failures: Number(r.failures), untilAt: Number(r.until_at) } : { failures: 0, untilAt: 0 };
  },
  async set({ scope, failures, untilAt, now }) {
    await run('INSERT INTO ai_breaker (scope, failures, until_at, updated_at) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE failures = VALUES(failures), until_at = VALUES(until_at), updated_at = VALUES(updated_at)', scope, failures, untilAt, now);
  },
};

/** Text-extraction migration state per work item (schema v016; services/screening.js). */
const MIGRATION_COLUMNS = 'issue_id, text_version, state, fp, confirmed_fp, attempts, ai_failures, next_at, updated_at';
const parseMigration = (r) => r && { issue_id: String(r.issue_id), text_version: r.text_version, state: r.state, fp: r.fp ?? null, confirmed_fp: r.confirmed_fp ?? null, attempts: Number(r.attempts), ai_failures: Number(r.ai_failures ?? 0), next_at: Number(r.next_at), updated_at: Number(r.updated_at) };
export const textMigration = {
  /**
   * Screened work items whose result came from an older extraction and that still need probing (no
   * row yet, or a probe retry that is due); work items with decisions first, then oldest first.
   */
  probeCandidates: async ({ currentPrefix, textVersion, projects = [], now, limit }) =>
    many(
      `SELECT w.issue_id, w.issue_key, w.project_key, w.screened_fp, m.attempts AS m_attempts FROM work_items w
       JOIN screenings s ON s.screening_id = w.screening_id
       LEFT JOIN text_migration m ON m.issue_id = w.issue_id AND m.text_version = ?
       LEFT JOIN (SELECT DISTINCT issue_id FROM decisions) d ON d.issue_id = w.issue_id
       WHERE w.state = 'SCREENED' AND s.pipeline_version NOT LIKE ?
         AND (m.issue_id IS NULL OR (m.state = 'probe_retry' AND m.next_at <= ?))${projects.length ? ` AND w.project_key IN (${placeholders(projects.length)})` : ''}
       ORDER BY CASE WHEN d.issue_id IS NULL THEN 1 ELSE 0 END ASC, w.updated_at ASC LIMIT ${Number(limit) | 0}`,
      textVersion, `${currentPrefix}%`, now, ...projects,
    ).then((rows) => rows.map((r) => ({ issue_id: String(r.issue_id), issue_key: r.issue_key, project_key: r.project_key, screened_fp: r.screened_fp, attempts: Number(r.m_attempts ?? 0) }))),
  /** Owed background work in the given states that is due, oldest first (only idle work items). */
  due: async ({ textVersion, states, now, limit }) =>
    (await many(
      `SELECT m.issue_id, m.text_version, m.state, m.fp, m.confirmed_fp, m.attempts, m.ai_failures, m.next_at, m.updated_at FROM text_migration m
       JOIN work_items w ON w.issue_id = m.issue_id AND w.state = 'SCREENED'
       WHERE m.text_version = ? AND m.state IN (${placeholders(states.length)}) AND m.next_at <= ?
       ORDER BY m.next_at ASC LIMIT ${Number(limit) | 0}`,
      textVersion, ...states, now,
    )).map(parseMigration),
  get: async ({ issueId, textVersion }) => parseMigration(await one(`SELECT ${MIGRATION_COLUMNS} FROM text_migration WHERE issue_id = ? AND text_version = ?`, issueId, textVersion)),
  /** Rows per state (Settings). */
  counts: async ({ textVersion }) => Object.fromEntries((await many('SELECT state, COUNT(*) AS n FROM text_migration WHERE text_version = ? GROUP BY state', textVersion)).map((r) => [r.state, Number(r.n)])),
  /** Insert or replace the row (one statement). `confirmed_fp` is kept once set (evidence). */
  async put({ issueId, textVersion, state, fp = null, confirmedFp = null, attempts = 0, nextAt = 0, now }) {
    await run(
      `INSERT INTO text_migration (issue_id, text_version, state, fp, confirmed_fp, attempts, next_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE state = VALUES(state), fp = VALUES(fp), confirmed_fp = COALESCE(confirmed_fp, VALUES(confirmed_fp)), attempts = VALUES(attempts), next_at = VALUES(next_at), updated_at = VALUES(updated_at)`,
      issueId, textVersion, state, fp, confirmedFp, attempts, nextAt, now,
    );
  },
  /** Update an EXISTING row only (work items that were never part of a migration get no row).
   *  `confirmed_fp` is only ever set (when still empty), never changed. */
  async update({ issueId, textVersion, state, fp, confirmedFp = null, attempts, aiFailures = 0, nextAt, now }) {
    const r = await run('UPDATE text_migration SET state = ?, fp = ?, confirmed_fp = COALESCE(confirmed_fp, ?), attempts = ?, ai_failures = ?, next_at = ?, updated_at = ? WHERE issue_id = ? AND text_version = ?', state, fp, confirmedFp, attempts, aiFailures, nextAt, now, issueId, textVersion);
    return affected(r) === 1;
  },
  async removeForIssue(issueId) {
    await run('DELETE FROM text_migration WHERE issue_id = ?', issueId);
  },
};

/** Retention: delete gate events older than `before` (bounded batch). */
export const purgeGateEvents = async (before, limit = 1000) => affected(await run(`DELETE FROM gate_events WHERE at < ? LIMIT ${Number(limit) | 0}`, before));

export const transfers = {
  async put({ transferId, idx, kind, actor, data, createdAt }) {
    const r = await run('INSERT IGNORE INTO transfer_chunks (transfer_id, idx, kind, actor, data, created_at) VALUES (?, ?, ?, ?, ?, ?)', transferId, idx, kind, actor, data, createdAt);
    return affected(r) === 1;
  },
  get: (transferId, idx) => one('SELECT transfer_id, idx, kind, actor, data, created_at FROM transfer_chunks WHERE transfer_id = ? AND idx = ?', transferId, idx),
  meta: (transferId) => one('SELECT COUNT(*) AS n, MIN(actor) AS actor, MAX(actor) AS actor2, MIN(kind) AS kind, MIN(created_at) AS created_at FROM transfer_chunks WHERE transfer_id = ?', transferId),
  all: async (transferId) => many('SELECT idx, data FROM transfer_chunks WHERE transfer_id = ? ORDER BY idx ASC', transferId),
  purge: async (before) => affected(await run('DELETE FROM transfer_chunks WHERE created_at < ? LIMIT 2000', before)),
};

/** The public register: decisions newest first with their anchor (record version and key id). */
export const registerRows = async (limit = 500) =>
  (await many(
    `SELECT d.issue_id, d.seq, d.kind, d.decision, d.decided_by, d.decided_at, d.fp, d.outcome, d.decision_id, c.seq AS chain_seq, c.record AS chain_record
     FROM decisions d LEFT JOIN chain c ON c.decision_id = d.decision_id
     ORDER BY d.decided_at DESC, d.issue_id ASC, d.seq DESC LIMIT ${Number(limit) | 0}`,
  )).map((r) => {
    const rec = r.chain_record ? JSON.parse(r.chain_record) : null;
    return { issue_id: String(r.issue_id), seq: Number(r.seq), kind: r.kind, decision: r.decision, decided_by: r.decided_by, decided_at: Number(r.decided_at), fp: r.fp, outcome: r.outcome, decision_id: r.decision_id, chainSeq: r.chain_seq === null ? null : Number(r.chain_seq), recordVersion: rec?.v ?? null, kid: rec?.kid ?? null };
  });
