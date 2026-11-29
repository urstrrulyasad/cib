CREATE SCHEMA IF NOT EXISTS cib_sadad;

CREATE TABLE IF NOT EXISTS cib_sadad.billers (
  biller_code VARCHAR(32) PRIMARY KEY,
  biller_name VARCHAR(120) NOT NULL,
  category VARCHAR(32) NOT NULL,
  country CHAR(2) NOT NULL,
  currency CHAR(3) NOT NULL
);

CREATE TABLE IF NOT EXISTS cib_sadad.bill_payments (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  biller_code VARCHAR(32) NOT NULL REFERENCES cib_sadad.billers(biller_code),
  subscriber_account VARCHAR(64) NOT NULL,
  from_account_id VARCHAR(64) NOT NULL,
  amount NUMERIC(18, 2) NOT NULL CHECK (amount > 0),
  currency CHAR(3) NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  status VARCHAR(24) NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'SETTLED', 'REJECTED')),
  maker_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
