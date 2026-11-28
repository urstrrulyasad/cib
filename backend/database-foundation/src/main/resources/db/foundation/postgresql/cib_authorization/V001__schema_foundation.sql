-- Authorization owns future limits too; no speculative matrix, limits or snapshot tables.
REVOKE ALL ON SCHEMA cib_authorization FROM PUBLIC;
COMMENT ON SCHEMA cib_authorization IS 'CIB schema foundation: authorization-service including limits; no business model installed';
