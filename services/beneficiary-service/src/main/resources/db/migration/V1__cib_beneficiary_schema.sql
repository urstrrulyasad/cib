CREATE SCHEMA IF NOT EXISTS cib_beneficiary;

CREATE TABLE IF NOT EXISTS cib_beneficiary.beneficiaries (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  short_code VARCHAR(32) NOT NULL,
  name VARCHAR(160) NOT NULL,
  category VARCHAR(24) NOT NULL CHECK (category IN ('VENDOR', 'SUBSIDIARY', 'UTILITY', 'TAX_AUTHORITY')),
  country CHAR(2) NOT NULL,
  sanctions_status VARCHAR(16) NOT NULL CHECK (sanctions_status IN ('CLEAR', 'REVIEW', 'HIT')),
  status VARCHAR(24) NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'REJECTED')),
  payload_hash CHAR(64) NOT NULL,
  maker_id VARCHAR(64) NOT NULL,
  version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (corporate_id, short_code)
);

CREATE TABLE IF NOT EXISTS cib_beneficiary.beneficiary_bank_accounts (
  id VARCHAR(64) PRIMARY KEY,
  beneficiary_id VARCHAR(64) NOT NULL REFERENCES cib_beneficiary.beneficiaries(id),
  corporate_id UUID NOT NULL,
  iban VARCHAR(34) NOT NULL,
  bic VARCHAR(11) NOT NULL,
  bank_name VARCHAR(120) NOT NULL,
  currency CHAR(3) NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (corporate_id, iban)
);
