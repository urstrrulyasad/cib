-- New-product schema shell only; no trade documents, transactions or application grants.
REVOKE ALL ON SCHEMA cib_trade FROM PUBLIC;
COMMENT ON SCHEMA cib_trade IS 'CIB schema foundation: trade-finance-service; no business model installed';
