-- New-product schema shell only; no legacy data, identity tables or application grants.
REVOKE ALL ON SCHEMA cib_identity FROM PUBLIC;
COMMENT ON SCHEMA cib_identity IS 'CIB schema foundation: identity-service; no business model installed';
