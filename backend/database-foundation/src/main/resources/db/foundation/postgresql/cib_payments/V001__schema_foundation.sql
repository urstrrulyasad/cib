-- No posting, balances, payment data or persistence for the in-memory mock simulator.
REVOKE ALL ON SCHEMA cib_payments FROM PUBLIC;
COMMENT ON SCHEMA cib_payments IS 'CIB schema foundation: payment-orchestration-service; no business model installed';
