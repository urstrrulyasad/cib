-- New-product schema shell only; no cross-schema reporting joins or application grants.
REVOKE ALL ON SCHEMA cib_reporting FROM PUBLIC;
COMMENT ON SCHEMA cib_reporting IS 'CIB schema foundation: reporting-service; no business model installed';
