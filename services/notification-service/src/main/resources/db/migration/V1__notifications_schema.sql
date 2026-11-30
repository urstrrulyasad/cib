CREATE SCHEMA IF NOT EXISTS cib_notification;

CREATE TABLE IF NOT EXISTS cib_notification.notification_alerts (
  id VARCHAR(64) PRIMARY KEY,
  corporate_id VARCHAR(64) NOT NULL,
  target_role VARCHAR(32) NOT NULL,
  category VARCHAR(48) NOT NULL,
  severity VARCHAR(24) NOT NULL,
  title VARCHAR(180) NOT NULL,
  message TEXT NOT NULL,
  resource_type VARCHAR(64),
  resource_id VARCHAR(64),
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cib_notification.notification_preferences (
  corporate_id VARCHAR(64) NOT NULL,
  actor_id VARCHAR(64) NOT NULL,
  pending_approvals BOOLEAN NOT NULL DEFAULT TRUE,
  settlements BOOLEAN NOT NULL DEFAULT TRUE,
  high_risk_ai BOOLEAN NOT NULL DEFAULT TRUE,
  liquidity_breaches BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (corporate_id, actor_id)
);
