CREATE SCHEMA IF NOT EXISTS cib_trade;

CREATE TABLE IF NOT EXISTS cib_trade.trade_facilities (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL UNIQUE,
  total_limit_usd NUMERIC(19, 2) NOT NULL CHECK (total_limit_usd >= 0),
  default_margin_pct NUMERIC(5, 2) NOT NULL DEFAULT 10.00,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cib_trade.trade_instruments (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  instrument_type VARCHAR(8) NOT NULL CHECK (instrument_type IN ('LC', 'BG')),
  sub_type VARCHAR(40) NOT NULL,
  lc_direction VARCHAR(16),
  reference_code VARCHAR(64) NOT NULL UNIQUE,
  beneficiary_name VARCHAR(200) NOT NULL,
  advising_bank VARCHAR(200) NOT NULL,
  amount NUMERIC(19, 2) NOT NULL CHECK (amount > 0),
  currency CHAR(3) NOT NULL,
  amount_usd_eq NUMERIC(19, 2) NOT NULL CHECK (amount_usd_eq > 0),
  incoterms VARCHAR(64) NOT NULL,
  expiry_date DATE NOT NULL,
  goods_summary TEXT NOT NULL,
  margin_account_id VARCHAR(64),
  margin_requirement_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  margin_hold_amount NUMERIC(19, 2) NOT NULL DEFAULT 0,
  ai_discrepancy_status VARCHAR(24) NOT NULL DEFAULT 'UNSCREENED',
  ai_discrepancy_notes TEXT,
  status VARCHAR(32) NOT NULL CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'ISSUED', 'SETTLED', 'EXPIRED', 'REJECTED')),
  payload_hash CHAR(64) NOT NULL,
  maker_id VARCHAR(64) NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_trade_instruments_corp ON cib_trade.trade_instruments (corporate_id, status);

CREATE TABLE IF NOT EXISTS cib_trade.trade_documents (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  instrument_id VARCHAR(64) NOT NULL REFERENCES cib_trade.trade_instruments(id) ON DELETE CASCADE,
  document_type VARCHAR(40) NOT NULL,
  document_number VARCHAR(80) NOT NULL,
  shipment_date DATE,
  port_of_loading VARCHAR(120),
  port_of_discharge VARCHAR(120),
  stated_amount NUMERIC(19, 2) NOT NULL DEFAULT 0,
  currency CHAR(3) NOT NULL,
  summary_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cib_trade.trade_amendments (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  instrument_id VARCHAR(64) NOT NULL REFERENCES cib_trade.trade_instruments(id) ON DELETE CASCADE,
  proposed_amount NUMERIC(19, 2) NOT NULL CHECK (proposed_amount > 0),
  proposed_expiry_date DATE NOT NULL,
  proposed_incoterms VARCHAR(64) NOT NULL,
  proposed_goods_summary TEXT NOT NULL,
  reason TEXT NOT NULL,
  status VARCHAR(32) NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'APPLIED', 'REJECTED')),
  payload_hash CHAR(64) NOT NULL,
  maker_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cib_trade.trade_claims (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  instrument_id VARCHAR(64) NOT NULL REFERENCES cib_trade.trade_instruments(id) ON DELETE CASCADE,
  claim_reference VARCHAR(64) NOT NULL UNIQUE,
  claim_amount NUMERIC(19, 2) NOT NULL CHECK (claim_amount > 0),
  currency CHAR(3) NOT NULL,
  claimant_note TEXT NOT NULL,
  status VARCHAR(32) NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'SETTLED', 'REJECTED')),
  payload_hash CHAR(64) NOT NULL,
  maker_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
