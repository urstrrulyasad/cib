-- DBA-reviewed, one-time provisioning only. Not in Flyway locations and never run by a build.
-- Run only against a NEW, EMPTY, DEDICATED local PostgreSQL database after execution approval.
-- Requires a DBA/superuser; refuses existing application schemas, objects and role collisions.
-- Roles are cluster-wide. No existing roles are adopted and no passwords are stored here.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

DO $foundation$
DECLARE
    schema_name text;
    role_name text;
    schemas constant text[] := ARRAY[
        'cib_identity', 'cib_corporate', 'cib_authorization', 'cib_beneficiary',
        'cib_accounts', 'cib_payments', 'cib_sadad', 'cib_payroll',
        'cib_liquidity', 'cib_trade', 'cib_charges', 'cib_reporting',
        'cib_notification', 'cib_cba', 'cib_audit', 'cib_integration'
    ];
BEGIN
    IF current_database() !~ '^cib_[a-z0-9_]{1,48}$'
       OR current_setting('cib.foundation_new_database', true) IS DISTINCT FROM 'confirmed'
       OR inet_server_addr() IS NULL
       OR host(inet_server_addr()) NOT IN ('127.0.0.1', '::1') THEN
        RAISE EXCEPTION 'Explicit confirmation and a dedicated loopback CIB database are required';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper) THEN
        RAISE EXCEPTION 'One-time provisioning requires DBA review and a superuser';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_namespace
               WHERE nspname !~ '^pg_' AND nspname NOT IN ('information_schema', 'public'))
       OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public')
       OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'public')
       OR EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
                  WHERE n.nspname = 'public')
       OR EXISTS (SELECT 1 FROM pg_extension WHERE extname <> 'plpgsql')
       OR EXISTS (SELECT 1 FROM pg_event_trigger)
       OR EXISTS (SELECT 1 FROM pg_foreign_server)
       OR EXISTS (SELECT 1 FROM pg_largeobject_metadata) THEN
        RAISE EXCEPTION 'Database is not an empty new-product target; nothing will be adopted';
    END IF;
    FOREACH schema_name IN ARRAY schemas LOOP
        role_name := schema_name || '_migrator';
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            RAISE EXCEPTION 'A foundation role already exists; use a dedicated cluster or reviewed ownership process';
        END IF;
    END LOOP;

    -- Dedicated database only: these ACL changes must never run in an existing application DB.
    EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    FOREACH schema_name IN ARRAY schemas LOOP
        role_name := schema_name || '_migrator';
        EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4', role_name);
        EXECUTE format('CREATE SCHEMA %I AUTHORIZATION %I', schema_name, role_name);
        EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC', schema_name);
        EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), role_name);
        EXECUTE format('ALTER ROLE %I IN DATABASE %I SET search_path = pg_catalog', role_name, current_database());
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON FUNCTIONS FROM PUBLIC', role_name);
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON TYPES FROM PUBLIC', role_name);
    END LOOP;
END;
$foundation$;
COMMIT;
