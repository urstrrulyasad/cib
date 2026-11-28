package com.cib.database;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.logging.Level;
import java.util.logging.Logger;
import org.springframework.jdbc.datasource.AbstractDataSource;

/** Check every connection before Flyway receives it; a preflight failure never runs migration SQL. */
final class GuardedDataSource extends AbstractDataSource {
    // Keep a strong reference: the JDBC driver's JUL logger must not leak server diagnostics.
    private static final Logger DRIVER_LOG = Logger.getLogger("org.postgresql");
    static {
        DRIVER_LOG.setLevel(Level.OFF);
        DRIVER_LOG.setUseParentHandlers(false);
    }
    private final ConnectionSettings settings;
    private final SchemaCatalog.Schema schema;
    private final boolean readOnly;

    GuardedDataSource(ConnectionSettings settings, SchemaCatalog.Schema schema, boolean readOnly) {
        this.settings = settings;
        this.schema = schema;
        this.readOnly = readOnly;
    }

    @Override
    public Connection getConnection() throws SQLException {
        Connection connection = DriverManager.getConnection(settings.url(), settings.connectionProperties());
        try {
            connection.setReadOnly(readOnly);
            verify(connection);
            return connection;
        } catch (SQLException | RuntimeException failure) {
            try {
                connection.close();
            } catch (SQLException closeFailure) {
                failure.addSuppressed(closeFailure);
            }
            throw failure;
        }
    }

    @Override
    public Connection getConnection(String username, String password) {
        throw new FoundationException("credential_override_not_allowed");
    }

    private void verify(Connection connection) throws SQLException {
        if (!"PostgreSQL".equals(connection.getMetaData().getDatabaseProductName())) {
            throw new FoundationException("postgresql_required");
        }
        try (var statement = connection.prepareStatement("""
                SELECT current_database(), current_user, session_user,
                       r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication
                         OR r.rolbypassrls OR r.rolinherit OR NOT r.rolcanlogin AS unsafe_role,
                       EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid) AS membership,
                       d.datdba = r.oid AS database_owner,
                       pg_catalog.has_database_privilege(current_user, d.oid, 'CREATE') AS can_create,
                       pg_catalog.has_database_privilege(current_user, d.oid, 'TEMPORARY') AS can_temp,
                       COALESCE(pg_catalog.host(pg_catalog.inet_server_addr()) IN ('127.0.0.1', '::1'), false)
                FROM pg_catalog.pg_roles r
                JOIN pg_catalog.pg_database d ON d.datname = current_database()
                WHERE r.rolname = current_user
                """)) {
            statement.setQueryTimeout(5);
            try (var result = statement.executeQuery()) {
                if (!result.next() || !settings.database().equals(result.getString(1))
                        || !settings.user().equals(result.getString(2))
                        || !settings.user().equals(result.getString(3))
                        || result.getBoolean(4) || result.getBoolean(5) || result.getBoolean(6)
                        || result.getBoolean(7) || result.getBoolean(8) || !result.getBoolean(9)) {
                    throw new FoundationException("database_or_role_policy_failed");
                }
            }
        }
        try (var statement = connection.prepareStatement("""
                SELECT n.nspowner = r.oid AS owned,
                       EXISTS (SELECT 1 FROM pg_catalog.aclexplode(
                           COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))) a
                           WHERE a.grantee <> n.nspowner) AS shared,
                       EXISTS (SELECT 1 FROM pg_catalog.pg_default_acl d,
                           LATERAL pg_catalog.aclexplode(d.defaclacl) a
                           WHERE d.defaclrole = r.oid AND d.defaclnamespace IN (0, n.oid)
                             AND a.grantee <> r.oid) AS shared_defaults
                FROM pg_catalog.pg_namespace n
                JOIN pg_catalog.pg_roles r ON r.rolname = current_user
                WHERE n.nspname = ?
                """)) {
            statement.setQueryTimeout(5);
            statement.setString(1, schema.name());
            try (var result = statement.executeQuery()) {
                if (!result.next() || !result.getBoolean(1) || result.getBoolean(2) || result.getBoolean(3)) {
                    throw new FoundationException("isolated_owned_schema_required");
                }
            }
        }
        rejectIfPresent(connection, """
                SELECT 1 FROM pg_catalog.pg_namespace n
                WHERE n.nspname <> ? AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
                  AND (pg_catalog.has_schema_privilege(current_user, n.oid, 'CREATE')
                    OR pg_catalog.has_schema_privilege(current_user, n.oid, 'USAGE'))
                LIMIT 1
                """, "cross_schema_access_not_allowed");

        // This release owns schema shells, not business tables. Only Flyway's own table/indexes
        // may already exist. Future domain migrations require an explicit ownership handover.
        rejectIfPresent(connection, """
                SELECT 1 FROM pg_catalog.pg_class c
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = ? AND NOT (
                    c.relname = 'flyway_schema_history' AND c.relkind = 'r'
                    OR c.relkind = 'i' AND EXISTS (
                        SELECT 1 FROM pg_catalog.pg_index i
                        JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
                        WHERE i.indexrelid = c.oid AND t.relnamespace = n.oid
                          AND t.relname = 'flyway_schema_history' AND t.relkind = 'r'))
                LIMIT 1
                """, "business_or_unmanaged_objects_present");
        rejectIfPresent(connection, """
                SELECT 1 FROM pg_catalog.pg_class c
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                JOIN pg_catalog.pg_roles r ON r.rolname = current_user
                WHERE n.nspname = ? AND c.relname = 'flyway_schema_history'
                  AND (c.relowner <> r.oid OR c.relrowsecurity OR c.relforcerowsecurity
                    OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(
                        COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
                        WHERE a.grantee <> c.relowner))
                LIMIT 1
                """, "history_table_policy_failed");
        rejectIfPresent(connection, """
                SELECT 1 FROM pg_catalog.pg_namespace n
                WHERE n.nspname = ? AND (
                    EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.pronamespace = n.oid)
                    OR EXISTS (SELECT 1 FROM pg_catalog.pg_type t
                               WHERE t.typnamespace = n.oid AND t.typrelid = 0 AND t.typelem = 0)
                    OR EXISTS (SELECT 1 FROM pg_catalog.pg_extension e WHERE e.extnamespace = n.oid)
                    OR EXISTS (SELECT 1 FROM pg_catalog.pg_trigger g
                               JOIN pg_catalog.pg_class c ON c.oid = g.tgrelid
                               WHERE c.relnamespace = n.oid AND NOT g.tgisinternal)
                    OR EXISTS (SELECT 1 FROM pg_catalog.pg_rewrite w
                               JOIN pg_catalog.pg_class c ON c.oid = w.ev_class
                               WHERE c.relnamespace = n.oid))
                LIMIT 1
                """, "non_foundation_objects_present");
        verifyHistory(connection);
    }

    private void verifyHistory(Connection connection) throws SQLException {
        try (var statement = connection.prepareStatement("""
                SELECT 1 FROM pg_catalog.pg_class c
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = ? AND c.relname = 'flyway_schema_history' AND c.relkind = 'r'
                """)) {
            statement.setQueryTimeout(5);
            statement.setString(1, schema.name());
            try (var result = statement.executeQuery()) {
                if (!result.next()) return;
            }
        }
        // The identifier comes only from the validated bundled catalog, never a caller argument.
        // Reject BASELINE/SCHEMA markers and foreign history; Flyway still verifies the checksum.
        String sql = "SELECT installed_rank, version, type, script, checksum, success FROM \""
                + schema.name() + "\".\"flyway_schema_history\"";
        try (var statement = connection.prepareStatement(sql)) {
            statement.setQueryTimeout(5);
            statement.setMaxRows(2);
            try (var result = statement.executeQuery()) {
                int rows = 0;
                while (result.next()) {
                    if (++rows > 1 || result.getInt(1) != 1 || !"001".equals(result.getString(2))
                            || !"SQL".equals(result.getString(3))
                            || !"V001__schema_foundation.sql".equals(result.getString(4))
                            || result.getObject(5) == null || !result.getBoolean(6)) {
                        throw new FoundationException("foreign_or_baselined_history_not_allowed");
                    }
                }
            }
        }
    }

    private void rejectIfPresent(Connection connection, String sql, String code) throws SQLException {
        try (var statement = connection.prepareStatement(sql)) {
            statement.setQueryTimeout(5);
            statement.setString(1, schema.name());
            try (var result = statement.executeQuery()) {
                if (result.next()) throw new FoundationException(code);
            }
        }
    }
}
