-- P5 (Projection-queue retention) — dead-letter quarantine for the outbox.
--
-- DP-05-d (LOCKED): forward-only numbered migrations. NEVER add DROP / ALTER to
-- 0001_init.sql / 0002_messages.sql / 0003_message_cursor.sql; this is the
-- additive follow-up migration.
--
-- Problem this fixes: a corrupt / unparseable `projection_queue` row used to
-- fail the WHOLE flush batch and remain at the head of the FIFO, blocking ALL
-- projection for that DB on every subsequent flush — forever, with no
-- observability. A permanently-unprojectable row can never drain, so blocking
-- on it starves the entire outbox.
--
-- Fix: `flush()` moves the single corrupt row OUT of the hot path into this
-- dead-letter table (in one transaction) and proceeds with the rest of the
-- batch. The corrupt payload is preserved here for diagnostics (we never lose
-- local event-ledger data — projection-queue-contract.md), and the row count
-- becomes the observability counter surfaced through the retention audit
-- (`audit_purge_log` class `projection_queue_dead`).
--
-- Same columns as `projection_queue` plus the quarantine metadata. NO UNIQUE on
-- idempotency_key: a re-enqueue of a logically-identical item must be allowed to
-- land in the live queue again, and multiple dead copies must not collide here.
--
-- NOTE: at runtime the migration runner applies the inline
-- PROJECTION_DEAD_SCHEMA_SQL const in migrations/index.ts (the package ships TS
-- source, not bundled .sql); this file is the canonical, reviewable DDL and
-- MUST be kept byte-identical to that const (same convention 0001_init.sql /
-- 0002_messages.sql / 0003_message_cursor.sql follow).

CREATE TABLE projection_queue_dead (
  item_id          TEXT PRIMARY KEY,
  item_kind        TEXT    NOT NULL,
  agent_run_id     TEXT    NOT NULL,
  seq              INTEGER NOT NULL,
  idempotency_key  TEXT    NOT NULL,
  payload_json     TEXT    NOT NULL,
  enqueued_at      TEXT    NOT NULL,
  dead_reason      TEXT    NOT NULL,
  dead_at          TEXT    NOT NULL
);
CREATE INDEX idx_projection_queue_dead_at ON projection_queue_dead(dead_at);
