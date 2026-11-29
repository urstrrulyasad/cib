CREATE SCHEMA IF NOT EXISTS cib_payroll;

CREATE TABLE IF NOT EXISTS cib_payroll.payroll_batches (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  batch_reference VARCHAR(64) NOT NULL,
  pay_period VARCHAR(16) NOT NULL,
  from_account_id VARCHAR(64) NOT NULL,
  currency CHAR(3) NOT NULL,
  total_amount NUMERIC(18, 2) NOT NULL CHECK (total_amount > 0),
  employee_count INTEGER NOT NULL CHECK (employee_count > 0),
  sif_file_name VARCHAR(120) NOT NULL,
  sif_checksum CHAR(64) NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  status VARCHAR(24) NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'SENT_TO_CBA', 'SETTLED', 'REJECTED')),
  maker_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cib_payroll.payroll_items (
  id VARCHAR(64) PRIMARY KEY,
  batch_id VARCHAR(64) NOT NULL REFERENCES cib_payroll.payroll_batches(id),
  employee_id VARCHAR(48) NOT NULL,
  employee_name VARCHAR(120) NOT NULL,
  iban VARCHAR(34) NOT NULL,
  bank_code VARCHAR(16) NOT NULL,
  net_pay NUMERIC(18, 2) NOT NULL CHECK (net_pay > 0),
  status VARCHAR(24) NOT NULL DEFAULT 'VALIDATED'
);
