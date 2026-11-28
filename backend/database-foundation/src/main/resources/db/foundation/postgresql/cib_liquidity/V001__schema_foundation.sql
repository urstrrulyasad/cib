-- New-product schema shell only; no liquidity transactions or application grants.
REVOKE ALL ON SCHEMA cib_liquidity FROM PUBLIC;
COMMENT ON SCHEMA cib_liquidity IS 'CIB schema foundation: liquidity-service; no business model installed';
