-- New-product schema shell only; no real bank credentials, adapter data or application grants.
REVOKE ALL ON SCHEMA cib_cba FROM PUBLIC;
COMMENT ON SCHEMA cib_cba IS 'CIB schema foundation: core-banking-adapter-service; no business model installed';
