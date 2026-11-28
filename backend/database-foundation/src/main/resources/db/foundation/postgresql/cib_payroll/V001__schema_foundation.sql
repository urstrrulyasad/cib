-- New-product schema shell only; no employee or payroll data and no application grants.
REVOKE ALL ON SCHEMA cib_payroll FROM PUBLIC;
COMMENT ON SCHEMA cib_payroll IS 'CIB schema foundation: payroll-service; no business model installed';
