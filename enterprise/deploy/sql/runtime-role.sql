-- Run by bank-approved migration/DB administrator AFTER Flyway migrations,
-- against a dedicated database. Create cib_runtime separately (NOINHERIT,
-- NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION), with credentials in
-- the secret manager. This script is not a substitute for DB privilege review.
REVOKE ALL ON SCHEMA cib_core FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA cib_core FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cib_core FROM PUBLIC;
GRANT USAGE ON SCHEMA cib_core TO cib_runtime;
GRANT SELECT ON ALL TABLES IN SCHEMA cib_core TO cib_runtime;
GRANT INSERT ON cib_core.payment_quote,cib_core.payment,cib_core.payment_journal,cib_core.payment_decision,cib_core.payment_event,cib_core.clearing_outbox TO cib_runtime;
GRANT UPDATE (available_minor,reserved_minor,ledger_minor,version) ON cib_core.account TO cib_runtime;
GRANT UPDATE (status,checker_id,updated_at,version) ON cib_core.payment TO cib_runtime;
GRANT UPDATE (state,completed_at,clearing_reference) ON cib_core.clearing_outbox TO cib_runtime;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA cib_core TO cib_runtime;
-- SELECT FOR UPDATE/SHARE requires UPDATE privilege on at least one column.
-- Grant one nonfinancial column only where the service needs row-level locks.
-- Maintain separate operator-only write permissions on membership/policy data.
-- Guard triggers reject changes to identifier columns; all configurable
-- non-key columns remain operator-only. Add database RLS and segregated
-- service roles before a live multi-tenant banking rollout.
GRANT UPDATE (id) ON cib_core.payment_quote TO cib_runtime;
GRANT UPDATE (id) ON cib_core.member,cib_core.corporate,cib_core.beneficiary TO cib_runtime;
GRANT UPDATE (member_id) ON cib_core.entitlement TO cib_runtime;
GRANT UPDATE (account_id) ON cib_core.approval_policy TO cib_runtime;
-- Governance decisions are mediated by the fixed function, not direct
-- UPDATE privilege on member, entitlement, beneficiary or approval_policy.
GRANT INSERT ON cib_core.governance_request TO cib_runtime;
GRANT UPDATE (status,decided_at) ON cib_core.governance_request TO cib_runtime;
GRANT EXECUTE ON FUNCTION cib_core.decide_governance(varchar,uuid,varchar,varchar) TO cib_runtime;
GRANT INSERT ON cib_core.payment_batch,cib_core.payment_batch_item TO cib_runtime;
