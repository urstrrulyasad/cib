-- New-product schema shell only; no outbox, broker configuration or application grants.
REVOKE ALL ON SCHEMA cib_integration FROM PUBLIC;
COMMENT ON SCHEMA cib_integration IS 'CIB schema foundation: integration-outbox-service; no business model installed';
