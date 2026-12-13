// Forge SQL schema for M2. Idempotent DDL only (CREATE ... IF NOT EXISTS), never destructive, as the
// Forge SQL guidance recommends. Timestamps are epoch milliseconds (BIGINT) to avoid time-zone drift.
// No raw Jira text is stored: screenings keep findings with offsets and short redacted excerpts.
import { migrationRunner } from '@forge/sql';

export const MIGRATIONS = [
  [
    'v001_work_items',
    `CREATE TABLE IF NOT EXISTS work_items (
      issue_id VARCHAR(20) PRIMARY KEY,
      issue_key VARCHAR(120) NOT NULL,
      project_key VARCHAR(100) NOT NULL,
      state VARCHAR(24) NOT NULL,
      outcome VARCHAR(24) NULL,
      screening_id CHAR(64) NULL,
      screened_fp CHAR(64) NULL,
      request_seq INT NOT NULL DEFAULT 0,
      processed_seq INT NOT NULL DEFAULT 0,
      lease_token VARCHAR(40) NULL,
      lease_until BIGINT NULL,
      attempts INT NOT NULL DEFAULT 0,
      last_error VARCHAR(40) NULL,
      last_event_at BIGINT NULL,
      manual_request_at BIGINT NULL,
      version INT NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      INDEX idx_work_items_state (state, updated_at)
    )`,
  ],
  [
    'v002_screenings',
    `CREATE TABLE IF NOT EXISTS screenings (
      screening_id CHAR(64) PRIMARY KEY,
      issue_id VARCHAR(20) NOT NULL,
      fp CHAR(64) NOT NULL,
      pipeline_version VARCHAR(60) NOT NULL,
      mode VARCHAR(8) NOT NULL,
      model VARCHAR(60) NULL,
      outcome VARCHAR(24) NOT NULL,
      result MEDIUMTEXT NOT NULL,
      quality MEDIUMTEXT NOT NULL,
      ai_status VARCHAR(40) NULL,
      tokens_in INT NULL,
      tokens_out INT NULL,
      model_ms INT NULL,
      total_ms INT NULL,
      queue_ms INT NULL,
      created_at BIGINT NOT NULL,
      INDEX idx_screenings_issue (issue_id, created_at)
    )`,
  ],
  [
    'v003_usage_daily',
    `CREATE TABLE IF NOT EXISTS usage_daily (
      day CHAR(10) PRIMARY KEY,
      llm_calls INT NOT NULL DEFAULT 0,
      fallbacks INT NOT NULL DEFAULT 0,
      screenings INT NOT NULL DEFAULT 0,
      tokens_in BIGINT NOT NULL DEFAULT 0,
      tokens_out BIGINT NOT NULL DEFAULT 0
    )`,
  ],
  [
    'v004_ai_spend',
    `CREATE TABLE IF NOT EXISTS ai_spend (
      scope VARCHAR(16) PRIMARY KEY,
      micros BIGINT NOT NULL DEFAULT 0,
      calls INT NOT NULL DEFAULT 0
    )`,
  ],
  // M3 REVIEW: append-only decision history (one row per decision; never updated or deleted),
  // assignment history, and the signed hash chain anchoring every decision (chain-core, Stage 1.5).
  [
    'v005_decisions',
    `CREATE TABLE IF NOT EXISTS decisions (
      issue_id VARCHAR(20) NOT NULL,
      seq INT NOT NULL,
      decision_id CHAR(64) NOT NULL,
      request_id VARCHAR(100) NOT NULL,
      kind VARCHAR(8) NOT NULL,
      decision VARCHAR(32) NOT NULL,
      rationale TEXT NULL,
      conditions MEDIUMTEXT NOT NULL,
      questions MEDIUMTEXT NOT NULL,
      decided_by VARCHAR(128) NULL,
      decided_at BIGINT NOT NULL,
      screening_id CHAR(64) NOT NULL,
      fp CHAR(64) NOT NULL,
      pipeline_version VARCHAR(60) NOT NULL,
      outcome VARCHAR(24) NULL,
      signal_set MEDIUMTEXT NOT NULL,
      detail MEDIUMTEXT NULL,
      PRIMARY KEY (issue_id, seq),
      UNIQUE KEY uq_decisions_id (decision_id),
      UNIQUE KEY uq_decisions_request (request_id)
    )`,
  ],
  [
    'v006_assignments',
    `CREATE TABLE IF NOT EXISTS assignments (
      issue_id VARCHAR(20) NOT NULL,
      seq INT NOT NULL,
      assignee VARCHAR(128) NULL,
      assigned_by VARCHAR(128) NOT NULL,
      assigned_at BIGINT NOT NULL,
      request_id VARCHAR(100) NOT NULL,
      PRIMARY KEY (issue_id, seq),
      UNIQUE KEY uq_assignments_request (request_id)
    )`,
  ],
  [
    'v007_chain',
    `CREATE TABLE IF NOT EXISTS chain (
      seq INT PRIMARY KEY,
      decision_id CHAR(64) NOT NULL,
      record MEDIUMTEXT NOT NULL,
      record_hash CHAR(64) NOT NULL,
      created_at BIGINT NOT NULL,
      UNIQUE KEY uq_chain_decision (decision_id)
    )`,
  ],
  // M4 ENFORCE. Admin settings are an append-only log: the latest row per setting is the current
  // value, and every change IS its own audit event (one INSERT, nothing to half-apply).
  [
    'v008_settings_events',
    `CREATE TABLE IF NOT EXISTS settings_events (
      setting VARCHAR(40) NOT NULL,
      seq INT NOT NULL,
      value VARCHAR(40) NOT NULL,
      changed_by VARCHAR(128) NOT NULL,
      changed_at BIGINT NOT NULL,
      request_id VARCHAR(100) NOT NULL,
      note VARCHAR(300) NULL,
      PRIMARY KEY (setting, seq),
      UNIQUE KEY uq_settings_request (request_id)
    )`,
  ],
  // Gate evaluations (validator runs). Content-free: ids, codes, a short content reference.
  [
    'v009_gate_events',
    `CREATE TABLE IF NOT EXISTS gate_events (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      at BIGINT NOT NULL,
      issue_id VARCHAR(20) NULL,
      project_key VARCHAR(100) NULL,
      from_status VARCHAR(20) NULL,
      to_status VARCHAR(20) NULL,
      mode VARCHAR(10) NOT NULL,
      verdict VARCHAR(12) NOT NULL,
      reason VARCHAR(40) NOT NULL,
      policy_version VARCHAR(10) NOT NULL,
      decision_seq INT NULL,
      content_ref CHAR(16) NULL,
      ms INT NULL,
      INDEX idx_gate_events_at (at),
      INDEX idx_gate_events_issue (issue_id, at)
    )`,
  ],
  // M5 RECORD & RECOVERY. Ed25519 key registry (public keys only; private keys live in encrypted
  // environment variables), signed key successions, signed checkpoints, a ledger event log
  // (exports / verifications / restores) and single-use recovery sessions.
  [
    'v010_record_keys',
    `CREATE TABLE IF NOT EXISTS record_keys (
      kid VARCHAR(20) PRIMARY KEY,
      alg VARCHAR(10) NOT NULL,
      public_key VARCHAR(200) NOT NULL,
      registered_at VARCHAR(30) NOT NULL,
      self_sig VARCHAR(200) NOT NULL
    )`,
  ],
  [
    'v011_key_successions',
    `CREATE TABLE IF NOT EXISTS key_successions (
      from_kid VARCHAR(20) NOT NULL,
      to_kid VARCHAR(20) NOT NULL,
      at VARCHAR(30) NOT NULL,
      to_sig VARCHAR(200) NOT NULL,
      from_sig VARCHAR(200) NULL,
      PRIMARY KEY (from_kid, to_kid)
    )`,
  ],
  [
    'v012_checkpoints',
    `CREATE TABLE IF NOT EXISTS checkpoints (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      seq INT NOT NULL,
      hash CHAR(64) NOT NULL,
      kid VARCHAR(20) NOT NULL,
      at VARCHAR(30) NOT NULL,
      purpose VARCHAR(16) NOT NULL,
      sig VARCHAR(200) NOT NULL,
      UNIQUE KEY uq_checkpoints (seq, purpose, kid)
    )`,
  ],
  [
    'v013_ledger_events',
    `CREATE TABLE IF NOT EXISTS ledger_events (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      at BIGINT NOT NULL,
      type VARCHAR(16) NOT NULL,
      actor VARCHAR(128) NULL,
      outcome VARCHAR(24) NOT NULL,
      head_seq INT NULL,
      digest CHAR(64) NULL,
      summary MEDIUMTEXT NULL,
      INDEX idx_ledger_events_type (type, at)
    )`,
  ],
  [
    'v014_recovery_sessions',
    `CREATE TABLE IF NOT EXISTS recovery_sessions (
      token_hash CHAR(64) PRIMARY KEY,
      actor VARCHAR(128) NOT NULL,
      digest CHAR(64) NOT NULL,
      created_at BIGINT NOT NULL,
      expires_at BIGINT NOT NULL,
      used_at BIGINT NULL
    )`,
  ],
  // Chunked archive transfers (Custom UI requests are limited to 500 KB, responses to 5 MB).
  // Chunks are immutable (INSERT IGNORE) and bound to the admin who created the transfer.
  [
    'v015_transfer_chunks',
    `CREATE TABLE IF NOT EXISTS transfer_chunks (
      transfer_id CHAR(32) NOT NULL,
      idx INT NOT NULL,
      kind VARCHAR(10) NOT NULL,
      actor VARCHAR(128) NOT NULL,
      data MEDIUMTEXT NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (transfer_id, idx),
      INDEX idx_transfer_created (created_at)
    )`,
  ],
  // Stage A: migration of screened work items to a newer text extraction (TEXT_VERSION), one row per
  // work item and target version (services/screening.js `migrateTextExtraction`). States:
  //   probe_retry  reading the work item failed; probed again at next_at (bounded attempts)
  //   confirmed    the current extraction reads it to the same fingerprint (nothing unseen);
  //                an updated screening is still owed (background, AI-assisted when AI is on)
  //   recheck      the fingerprint moved (content the older extraction did not read); a background
  //                re-check is owed now, and protected transitions stay blocked until it is done
  //   ai_pending   re-checked rule-based while AI is on; an AI-assisted check is still owed
  //   ai_failed    the AI kept returning invalid output (`ai_failures`, bounded): the labelled
  //                rule-based result is stored, any approval is re-judged against it, Settings
  //                reports it. No budget, spend limit or outage ever leads here: those only back off.
  //   done         screened with the current extraction, as thoroughly as configured, and any
  //                approval re-judged against that screening
  // `fp` is the fingerprint of the current extraction last seen for the work item. `confirmed_fp`
  // is EVIDENCE, written once by the probe and never overwritten: the current extraction reads the
  // text the stored result (and any approval) covered, to exactly this fingerprint. No content.
  [
    'v016_text_migration',
    `CREATE TABLE IF NOT EXISTS text_migration (
      issue_id VARCHAR(20) NOT NULL,
      text_version VARCHAR(8) NOT NULL,
      state VARCHAR(16) NOT NULL,
      fp CHAR(64) NULL,
      confirmed_fp CHAR(64) NULL,
      attempts INT NOT NULL DEFAULT 0,
      ai_failures INT NOT NULL DEFAULT 0,
      next_at BIGINT NOT NULL DEFAULT 0,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (issue_id, text_version),
      INDEX idx_text_migration_due (text_version, state, next_at)
    )`,
  ],
  // Stage A: circuit breaker for BACKGROUND AI calls. After a background call fails (AI unavailable),
  // background checks make no AI call (and reserve nothing) until `until_at`, with a growing back-off,
  // so an outage cannot burn the migration's spend share on calls that return nothing.
  [
    'v017_ai_breaker',
    `CREATE TABLE IF NOT EXISTS ai_breaker (
      scope VARCHAR(16) PRIMARY KEY,
      failures INT NOT NULL DEFAULT 0,
      until_at BIGINT NOT NULL DEFAULT 0,
      updated_at BIGINT NOT NULL
    )`,
  ],
];

/** Apply pending migrations. Called only from the migration queue consumer (never per request). */
export async function applyMigrations() {
  let runner = migrationRunner;
  for (const [name, ddl] of MIGRATIONS) runner = runner.enqueue(name, ddl);
  return runner.run(); // returns the names applied in this run (verified in the Stage 1.5 spike)
}
