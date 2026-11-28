-- New-product schema shell only; no account data or application grants.
REVOKE ALL ON SCHEMA cib_accounts FROM PUBLIC;
COMMENT ON SCHEMA cib_accounts IS 'CIB schema foundation: account-service; no business model installed';
