// A stand-in for '@forge/sql' backed by a real TiDB/MySQL server (Forge SQL runs on TiDB), so the
// REAL repositories (src/backend/repositories/sql-repositories.js) can be executed against real SQL.
// Same shape as @forge/sql: sql.prepare(text).bindParams(...).execute() → { rows }, where rows is the
// result rows for SELECT and { affectedRows, insertId } for writes.
// Used only by test/sql/*.sql-integration.mjs (see there for how to run). Never used by the app.
import { createRequire } from 'node:module';

const require = createRequire(process.env.A25_MYSQL2_FROM ?? import.meta.url);
const mysql = require('mysql2/promise');
const url = process.env.A25_TIDB_URL ?? 'mysql://root@127.0.0.1:4000/a25_it';
const pool = mysql.createPool({ uri: url, connectionLimit: 4, multipleStatements: false, dateStrings: true, supportBigNumbers: true, bigNumberStrings: false });
// Forge SQL's per-query memory (16 MiB) and SELECT timeout (5 s), as TiDB session limits on every
// connection, so a query Forge would cancel is cancelled here too.
pool.pool.on('connection', (c) => {
  c.query('SET SESSION max_execution_time = 5000');
});
export const LIMITS = Object.freeze({ requestBytes: 1024 * 1024, responseBytes: 4 * 1024 * 1024, queryMemoryBytes: 16 * 1024 * 1024, selectTimeoutMs: 5000 });
export const stats = { maxResponseBytes: 0, selects: [], refused: 0 }; // refused: statements cancelled by the memory quota
// The memory quota (tidb_mem_quota_query) set on a statement's connection before it runs: Forge's
// 16 MiB by default; withQueryMemoryQuota lowers it for a headroom test.
let quota = LIMITS.queryMemoryBytes;
/** Fault injection for tests: `inject(text)` may return an Error to throw instead of running the statement. */
export const faults = { inject: null };
export async function withQueryMemoryQuota(bytes, fn) {
  const before = quota;
  quota = bytes;
  try {
    return await fn();
  } finally {
    quota = before;
  }
}
export const PREPARED = process.env.A25_SQL_PREPARED === '1';
class Statement {
  constructor(text) {
    this.text = text;
    this.params = [];
  }
  bindParams(...params) {
    this.params = params;
    return this;
  }
  async execute() {
    // Forge SQL's documented per-query limits (developer.atlassian.com/platform/forge/limits-sql):
    // request 1 MiB, response 4 MiB. Enforced here so the integration tests fail where Forge would.
    const reqBytes = Buffer.byteLength(this.text) + Buffer.byteLength(JSON.stringify(this.params));
    if (reqBytes > LIMITS.requestBytes) throw Object.assign(new Error(`Forge SQL request size limit exceeded (${reqBytes} bytes)`), { code: 'REQUEST_TOO_LARGE' });
    // A25_SQL_PREPARED=1: server-side prepared statements (binary protocol), as a driver may use them;
    // otherwise the text protocol with client-side interpolation.
    const fault = faults.inject?.(this.text);
    if (fault) throw fault;
    const conn = await pool.getConnection();
    let res;
    try {
      if (conn.connection.a25Quota !== quota) {
        await conn.query(`SET SESSION tidb_mem_quota_query = ${Number(quota)}`);
        conn.connection.a25Quota = quota;
      }
      [res] = PREPARED ? await conn.execute(this.text, this.params) : await conn.query(this.text, this.params);
    } catch (e) {
      if (/memory limit/i.test(String(e?.message))) stats.refused++;
      throw e;
    } finally {
      conn.release();
    }
    if (/^\s*SELECT/i.test(this.text)) stats.selects.push(this.text.replace(/\s+/g, ' ').slice(0, 120));
    if (Array.isArray(res)) {
      const resBytes = Buffer.byteLength(JSON.stringify(res));
      stats.maxResponseBytes = Math.max(stats.maxResponseBytes, resBytes);
      if (resBytes > LIMITS.responseBytes) throw Object.assign(new Error(`Forge SQL response size limit exceeded (${resBytes} bytes)`), { code: 'RESPONSE_TOO_LARGE' });
      return { rows: res };
    }
    return { rows: { affectedRows: res.affectedRows, insertId: res.insertId } };
  }
}

const sql = { prepare: (text) => new Statement(text) };
export default sql;
export { sql };
export const migrationRunner = null; // migrations are applied directly by the integration test
export const end = () => pool.end();
