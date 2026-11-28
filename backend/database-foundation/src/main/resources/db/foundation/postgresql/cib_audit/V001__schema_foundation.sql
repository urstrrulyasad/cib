-- New-product schema shell only; not a durable or immutable audit implementation.
REVOKE ALL ON SCHEMA cib_audit FROM PUBLIC;
COMMENT ON SCHEMA cib_audit IS 'CIB schema foundation: audit-service; no business model installed';
