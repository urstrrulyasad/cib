CREATE SCHEMA IF NOT EXISTS cib_cba;

CREATE TABLE IF NOT EXISTS cib_cba.cba_postings (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id VARCHAR(64) NOT NULL,
  payment_id VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  message_standard VARCHAR(24) NOT NULL,
  dispatch_ref VARCHAR(64) NOT NULL,
  amount NUMERIC(19, 4) NOT NULL,
  currency CHAR(3) NOT NULL,
  iso20022_xml TEXT NOT NULL,
  reconciliation_status VARCHAR(24) NOT NULL,
  reconciled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cba_corp_idem
  ON cib_cba.cba_postings (corporate_id, idempotency_key);
