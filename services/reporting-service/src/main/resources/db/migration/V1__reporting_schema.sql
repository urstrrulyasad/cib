CREATE SCHEMA IF NOT EXISTS cib_reporting;

CREATE TABLE IF NOT EXISTS cib_reporting.report_runs (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id VARCHAR(64) NOT NULL,
  actor_subject_id VARCHAR(64) NOT NULL,
  report_type VARCHAR(64) NOT NULL,
  format VARCHAR(24) NOT NULL,
  record_count INT NOT NULL DEFAULT 0,
  correlation_id VARCHAR(96) NOT NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reporting_corp_gen
  ON cib_reporting.report_runs (corporate_id, generated_at DESC);
