-- New-product schema shell only; no legacy data, corporate tables or application grants.
REVOKE ALL ON SCHEMA cib_corporate FROM PUBLIC;
COMMENT ON SCHEMA cib_corporate IS 'CIB schema foundation: corporate-admin-service; no business model installed';
