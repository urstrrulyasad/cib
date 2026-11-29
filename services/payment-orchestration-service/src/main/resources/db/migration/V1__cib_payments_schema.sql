CREATE SCHEMA IF NOT EXISTS cib_payments;

CREATE TABLE IF NOT EXISTS cib_payments.payment_orders (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  idempotency_key VARCHAR(100) NOT NULL,
  request_digest CHAR(64) NOT NULL,
  from_account_id VARCHAR(64) NOT NULL,
  from_virtual_account_id VARCHAR(64),
  beneficiary_id VARCHAR(64),
  to_country CHAR(2) NOT NULL,
  payment_type VARCHAR(32) NOT NULL,
  amount NUMERIC(18, 2) NOT NULL CHECK (amount > 0),
  fee_amount NUMERIC(18, 2) NOT NULL DEFAULT 0,
  charge_bearer VARCHAR(8) NOT NULL DEFAULT 'OUR',
  currency CHAR(3) NOT NULL,
  quote_id VARCHAR(64),
  beneficiary_name VARCHAR(160) NOT NULL,
  beneficiary_iban VARCHAR(34) NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  status VARCHAR(24) NOT NULL CHECK (
    status IN ('DRAFT', 'AI_SCREENED', 'PENDING_APPROVAL', 'APPROVED', 'SENT_TO_CBA', 'SETTLED', 'REJECTED', 'FAILED', 'EXPIRED')
  ),
  cba_dispatch_ref VARCHAR(80),
  maker_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (corporate_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS cib_payments.payment_state_transitions (
  id VARCHAR(64) PRIMARY KEY,
  payment_id VARCHAR(64) NOT NULL REFERENCES cib_payments.payment_orders(id),
  from_state VARCHAR(24),
  to_state VARCHAR(24) NOT NULL,
  note TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
