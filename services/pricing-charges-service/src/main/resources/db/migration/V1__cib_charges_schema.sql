CREATE SCHEMA IF NOT EXISTS cib_charges;

CREATE TABLE IF NOT EXISTS cib_charges.fee_schedules (
  id VARCHAR(64) PRIMARY KEY,
  rail VARCHAR(32) NOT NULL,
  corridor CHAR(2),
  flat_fee NUMERIC(18, 2) NOT NULL DEFAULT 0,
  bps_fee INTEGER NOT NULL DEFAULT 0,
  correspondent_our_fee NUMERIC(18, 2) NOT NULL DEFAULT 25.00,
  active BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS cib_charges.locked_quotes (
  quote_id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  rail VARCHAR(32) NOT NULL,
  charge_bearer VARCHAR(8) NOT NULL CHECK (charge_bearer IN ('OUR', 'SHA', 'BEN')),
  source_currency CHAR(3) NOT NULL,
  settlement_currency CHAR(3) NOT NULL,
  fx_rate NUMERIC(18, 6) NOT NULL,
  total_fee NUMERIC(18, 2) NOT NULL,
  total_debit_amount NUMERIC(18, 2) NOT NULL,
  beneficiary_receives_amount NUMERIC(18, 2) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
