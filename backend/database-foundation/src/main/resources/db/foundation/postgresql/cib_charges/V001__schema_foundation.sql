-- New-product schema shell only; no pricing policies, charges data or application grants.
REVOKE ALL ON SCHEMA cib_charges FROM PUBLIC;
COMMENT ON SCHEMA cib_charges IS 'CIB schema foundation: pricing-charges-service; no business model installed';
