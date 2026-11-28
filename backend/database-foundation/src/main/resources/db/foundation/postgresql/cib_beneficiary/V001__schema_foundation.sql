-- New-product schema shell only; no beneficiary data or application grants.
REVOKE ALL ON SCHEMA cib_beneficiary FROM PUBLIC;
COMMENT ON SCHEMA cib_beneficiary IS 'CIB schema foundation: beneficiary-service; no business model installed';
