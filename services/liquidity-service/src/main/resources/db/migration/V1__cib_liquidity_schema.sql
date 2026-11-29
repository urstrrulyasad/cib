CREATE SCHEMA IF NOT EXISTS cib_liquidity;

CREATE TABLE IF NOT EXISTS cib_liquidity.sweep_rules (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  name VARCHAR(160) NOT NULL,
  rule_type VARCHAR(32) NOT NULL,
  source_account_id VARCHAR(64) NOT NULL,
  target_account_id VARCHAR(64) NOT NULL,
  threshold_amount NUMERIC(19, 2) NOT NULL,
  currency VARCHAR(3) NOT NULL,
  frequency VARCHAR(24) NOT NULL,
  cutoff_window VARCHAR(32) NOT NULL DEFAULT '17:00 GST',
  status VARCHAR(32) NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  maker_id VARCHAR(64) NOT NULL,
  version BIGINT NOT NULL DEFAULT 1,
  last_executed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sweep_rules_corp
  ON cib_liquidity.sweep_rules (corporate_id, status);

CREATE TABLE IF NOT EXISTS cib_liquidity.sweep_executions (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  rule_id VARCHAR(64),
  source_account_id VARCHAR(64) NOT NULL,
  target_account_id VARCHAR(64) NOT NULL,
  source_amount NUMERIC(19, 2) NOT NULL,
  source_currency VARCHAR(3) NOT NULL,
  target_amount NUMERIC(19, 2) NOT NULL,
  target_currency VARCHAR(3) NOT NULL,
  fx_rate_applied NUMERIC(19, 6) NOT NULL,
  fx_spread_bps INT NOT NULL DEFAULT 0,
  ai_recommended BOOLEAN NOT NULL DEFAULT FALSE,
  intercompany_tracked BOOLEAN NOT NULL DEFAULT FALSE,
  rationale TEXT NOT NULL,
  status VARCHAR(32) NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  maker_id VARCHAR(64) NOT NULL,
  approval_request_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sweep_exec_corp
  ON cib_liquidity.sweep_executions (corporate_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS cib_liquidity.notional_pools (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  pool_name VARCHAR(160) NOT NULL,
  base_currency VARCHAR(3) NOT NULL,
  credit_rate_bps INT NOT NULL,
  debit_rate_bps INT NOT NULL,
  offset_benefit_bps INT NOT NULL,
  status VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cib_liquidity.notional_pool_participants (
  id VARCHAR(64) PRIMARY KEY,
  pool_id VARCHAR(64) NOT NULL REFERENCES cib_liquidity.notional_pools(id),
  corporate_id UUID NOT NULL,
  account_id VARCHAR(64) NOT NULL,
  entity_label VARCHAR(160) NOT NULL,
  currency VARCHAR(3) NOT NULL,
  simulated_balance NUMERIC(19, 2) NOT NULL
);

CREATE TABLE IF NOT EXISTS cib_liquidity.intercompany_loans (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  sweep_execution_id VARCHAR(64) NOT NULL,
  lender_account_id VARCHAR(64) NOT NULL,
  borrower_account_id VARCHAR(64) NOT NULL,
  principal_amount NUMERIC(19, 2) NOT NULL,
  currency VARCHAR(3) NOT NULL,
  interest_rate_bps INT NOT NULL,
  status VARCHAR(24) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cib_liquidity.fx_conversion_deals (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id UUID NOT NULL,
  deal_type VARCHAR(16) NOT NULL,
  source_account_id VARCHAR(64) NOT NULL,
  target_account_id VARCHAR(64) NOT NULL,
  sell_amount NUMERIC(19, 2) NOT NULL,
  sell_currency VARCHAR(3) NOT NULL,
  buy_amount NUMERIC(19, 2) NOT NULL,
  buy_currency VARCHAR(3) NOT NULL,
  locked_rate NUMERIC(19, 6) NOT NULL,
  spread_bps INT NOT NULL,
  value_date DATE NOT NULL,
  status VARCHAR(32) NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  maker_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
