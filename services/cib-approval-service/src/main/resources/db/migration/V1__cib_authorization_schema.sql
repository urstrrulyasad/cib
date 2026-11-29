CREATE SCHEMA IF NOT EXISTS cib_authorization;

CREATE TABLE IF NOT EXISTS cib_authorization.approval_policies (
  id UUID PRIMARY KEY,
  corporate_id UUID NOT NULL,
  name VARCHAR(160) NOT NULL,
  domain VARCHAR(48) NOT NULL,
  action_type VARCHAR(64),
  currency VARCHAR(3),
  min_amount NUMERIC(20, 4) NOT NULL DEFAULT 0,
  max_amount NUMERIC(20, 4),
  source_account_id VARCHAR(64),
  stages_json JSONB NOT NULL,
  sla_minutes INT NOT NULL DEFAULT 1440,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_approval_policies_lookup
  ON cib_authorization.approval_policies (corporate_id, domain, active, min_amount);

CREATE TABLE IF NOT EXISTS cib_authorization.approval_requests (
  id UUID PRIMARY KEY,
  corporate_id UUID NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  domain VARCHAR(48) NOT NULL,
  action_type VARCHAR(64) NOT NULL,
  entity_id VARCHAR(128) NOT NULL,
  summary TEXT NOT NULL,
  amount NUMERIC(20, 4) NOT NULL,
  currency VARCHAR(3) NOT NULL,
  amount_usd_eq NUMERIC(20, 4) NOT NULL,
  source_account_id VARCHAR(64),
  payload_hash CHAR(64) NOT NULL,
  policy_id UUID NOT NULL,
  policy_name VARCHAR(160) NOT NULL,
  policy_snapshot_json JSONB NOT NULL,
  ai_risk_dossier_json JSONB,
  current_stage_order INT NOT NULL DEFAULT 1,
  status VARCHAR(24) NOT NULL DEFAULT 'IN_REVIEW',
  maker_subject_id UUID NOT NULL,
  maker_name VARCHAR(160) NOT NULL,
  decision_signature VARCHAR(128),
  sla_expires_at TIMESTAMPTZ NOT NULL,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_approval_idempotency UNIQUE (corporate_id, idempotency_key),
  CONSTRAINT chk_approval_status CHECK (status IN ('IN_REVIEW', 'APPROVED', 'REJECTED', 'EXPIRED'))
);

CREATE TABLE IF NOT EXISTS cib_authorization.approval_stages (
  id UUID PRIMARY KEY,
  request_id UUID NOT NULL REFERENCES cib_authorization.approval_requests(id) ON DELETE CASCADE,
  stage_order INT NOT NULL,
  stage_name VARCHAR(120) NOT NULL,
  required_role VARCHAR(32) NOT NULL,
  min_quorum INT NOT NULL DEFAULT 1,
  approved_count INT NOT NULL DEFAULT 0,
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT uq_request_stage UNIQUE (request_id, stage_order)
);

CREATE TABLE IF NOT EXISTS cib_authorization.approval_decisions (
  id UUID PRIMARY KEY,
  request_id UUID NOT NULL REFERENCES cib_authorization.approval_requests(id) ON DELETE CASCADE,
  corporate_id UUID NOT NULL,
  stage_order INT NOT NULL,
  maker_subject_id UUID NOT NULL,
  actor_subject_id UUID NOT NULL,
  actor_name VARCHAR(160) NOT NULL,
  actor_role VARCHAR(32) NOT NULL,
  delegated_from_subject_id UUID,
  action VARCHAR(16) NOT NULL,
  comment TEXT NOT NULL,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_maker_not_checker CHECK (actor_subject_id <> maker_subject_id),
  CONSTRAINT chk_decision_action CHECK (action IN ('APPROVE', 'REJECT')),
  CONSTRAINT uq_one_decision_per_actor UNIQUE (request_id, actor_subject_id)
);

CREATE TABLE IF NOT EXISTS cib_authorization.approval_delegations (
  id UUID PRIMARY KEY,
  corporate_id UUID NOT NULL,
  delegator_subject_id UUID NOT NULL,
  delegate_subject_id UUID NOT NULL,
  domain VARCHAR(48) NOT NULL DEFAULT 'ALL',
  max_amount_usd NUMERIC(20, 4) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_no_self_delegation CHECK (delegator_subject_id <> delegate_subject_id)
);

CREATE TABLE IF NOT EXISTS cib_authorization.approval_outbox (
  id UUID PRIMARY KEY,
  corporate_id UUID NOT NULL,
  aggregate_id UUID NOT NULL,
  domain VARCHAR(48) NOT NULL,
  entity_id VARCHAR(128) NOT NULL,
  outcome VARCHAR(24) NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  signature VARCHAR(128) NOT NULL,
  payload_json JSONB NOT NULL,
  correlation_id VARCHAR(64) NOT NULL,
  published BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
