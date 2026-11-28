-- New-product schema shell only; no real rail implementation or application grants.
REVOKE ALL ON SCHEMA cib_sadad FROM PUBLIC;
COMMENT ON SCHEMA cib_sadad IS 'CIB schema foundation: sadad-service; no business model installed';
