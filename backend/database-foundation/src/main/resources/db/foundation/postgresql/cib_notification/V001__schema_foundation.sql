-- New-product schema shell only; no contact details, message data or application grants.
REVOKE ALL ON SCHEMA cib_notification FROM PUBLIC;
COMMENT ON SCHEMA cib_notification IS 'CIB schema foundation: notification-service; no business model installed';
