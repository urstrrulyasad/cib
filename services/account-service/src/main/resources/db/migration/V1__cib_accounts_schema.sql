CREATE SCHEMA IF NOT EXISTS cib_accounts;

CREATE TABLE IF NOT EXISTS cib_accounts.physical_accounts (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  account_number VARCHAR(48) NOT NULL,
  iban VARCHAR(42) NOT NULL UNIQUE,
  bic VARCHAR(16) NOT NULL,
  name VARCHAR(160) NOT NULL,
  bank_name VARCHAR(140) NOT NULL,
  country CHAR(2) NOT NULL,
  currency CHAR(3) NOT NULL,
  account_type VARCHAR(32) NOT NULL,
  ledger_balance NUMERIC(20, 4) NOT NULL DEFAULT 0,
  available_balance NUMERIC(20, 4) NOT NULL DEFAULT 0,
  hold_amount NUMERIC(20, 4) NOT NULL DEFAULT 0,
  version INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_non_negative_available CHECK (available_balance >= 0),
  CONSTRAINT chk_non_negative_hold CHECK (hold_amount >= 0),
  CONSTRAINT chk_ledger_consistency CHECK (ledger_balance = available_balance + hold_amount)
);

CREATE INDEX IF NOT EXISTS idx_physical_accounts_corp
  ON cib_accounts.physical_accounts (corporate_id, currency);

CREATE TABLE IF NOT EXISTS cib_accounts.virtual_accounts (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  master_account_id VARCHAR(64) NOT NULL REFERENCES cib_accounts.physical_accounts(id),
  parent_virtual_id VARCHAR(64) REFERENCES cib_accounts.virtual_accounts(id),
  virtual_iban VARCHAR(42) NOT NULL UNIQUE,
  name VARCHAR(160) NOT NULL,
  business_unit VARCHAR(120) NOT NULL,
  currency CHAR(3) NOT NULL,
  allocated_balance NUMERIC(20, 4) NOT NULL DEFAULT 0,
  auto_reconcile_tag VARCHAR(64) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  payload_hash CHAR(64),
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_vam_non_negative CHECK (allocated_balance >= 0),
  CONSTRAINT chk_vam_status CHECK (status IN ('ACTIVE', 'PENDING_APPROVAL', 'CLOSE_PENDING', 'CLOSED'))
);

CREATE TABLE IF NOT EXISTS cib_accounts.account_reservations (
  id UUID PRIMARY KEY,
  corporate_id UUID NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  account_id VARCHAR(64) NOT NULL REFERENCES cib_accounts.physical_accounts(id),
  virtual_account_id VARCHAR(64) REFERENCES cib_accounts.virtual_accounts(id),
  amount NUMERIC(20, 4) NOT NULL,
  currency CHAR(3) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'HELD',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_reservation_idem UNIQUE (corporate_id, idempotency_key),
  CONSTRAINT chk_res_amount CHECK (amount > 0),
  CONSTRAINT chk_res_status CHECK (status IN ('HELD', 'COMMITTED', 'RELEASED'))
);

CREATE TABLE IF NOT EXISTS cib_accounts.receivable_invoices (
  id UUID PRIMARY KEY,
  corporate_id UUID NOT NULL,
  virtual_account_id VARCHAR(64) NOT NULL REFERENCES cib_accounts.virtual_accounts(id),
  invoice_number VARCHAR(64) NOT NULL,
  customer_name VARCHAR(160) NOT NULL,
  expected_amount NUMERIC(20, 4) NOT NULL,
  paid_amount NUMERIC(20, 4) NOT NULL DEFAULT 0,
  currency CHAR(3) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN',
  matched_entry_id UUID,
  reconciled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_corp_invoice UNIQUE (corporate_id, invoice_number),
  CONSTRAINT chk_inv_status CHECK (status IN ('OPEN', 'PARTIAL', 'RECONCILED'))
);

CREATE TABLE IF NOT EXISTS cib_accounts.ledger_entries (
  id UUID PRIMARY KEY,
  entry_group_id UUID NOT NULL,
  corporate_id UUID NOT NULL,
  account_id VARCHAR(64) NOT NULL REFERENCES cib_accounts.physical_accounts(id),
  virtual_account_id VARCHAR(64) REFERENCES cib_accounts.virtual_accounts(id),
  direction VARCHAR(8) NOT NULL,
  amount NUMERIC(20, 4) NOT NULL,
  currency CHAR(3) NOT NULL,
  balance_after NUMERIC(20, 4) NOT NULL,
  reference VARCHAR(80) NOT NULL,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_ledger_dir CHECK (direction IN ('DEBIT', 'CREDIT')),
  CONSTRAINT chk_ledger_amt CHECK (amount > 0)
);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_statement
  ON cib_accounts.ledger_entries (corporate_id, account_id, created_at DESC);
