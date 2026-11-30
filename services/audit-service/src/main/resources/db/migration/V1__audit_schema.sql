CREATE SCHEMA IF NOT EXISTS cib_audit;

CREATE TABLE IF NOT EXISTS cib_audit.audit_events (
  event_id VARCHAR(64) PRIMARY KEY,
  corporate_id VARCHAR(64) NOT NULL,
  actor_subject_id VARCHAR(64) NOT NULL,
  actor_name VARCHAR(160) NOT NULL,
  action VARCHAR(96) NOT NULL,
  resource_type VARCHAR(64) NOT NULL,
  resource_id VARCHAR(64) NOT NULL,
  correlation_id VARCHAR(96) NOT NULL,
  before_redacted JSONB,
  after_redacted JSONB,
  summary TEXT NOT NULL,
  chain_index BIGINT NOT NULL,
  prev_event_hash CHAR(64) NOT NULL,
  event_hash CHAR(64) NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_corp_chain_idx
  ON cib_audit.audit_events (corporate_id, chain_index);
CREATE INDEX IF NOT EXISTS idx_audit_corp_occurred
  ON cib_audit.audit_events (corporate_id, occurred_at DESC);
