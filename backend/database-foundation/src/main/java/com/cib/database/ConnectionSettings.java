package com.cib.database;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.Properties;
import java.util.regex.Pattern;

/** Local greenfield targets only. Deliberately not a record: never generate a credential toString. */
final class ConnectionSettings {
    private static final Pattern LOCAL_URL = Pattern.compile(
            "jdbc:postgresql://(127\\.0\\.0\\.1|\\[::1\\]):([0-9]{1,5})/(cib_[a-z0-9_]{1,48})");
    private final String url;
    private final String database;
    private final String user;
    private final String password;

    private ConnectionSettings(String url, String database, String user, String password) {
        this.url = url;
        this.database = database;
        this.user = user;
        this.password = password;
    }

    static ConnectionSettings read(Map<String, String> environment, SchemaCatalog.Schema schema) {
        if (!"local".equals(environment.get("CIB_MIGRATION_ENVIRONMENT"))
                || !"true".equals(environment.get("CIB_MIGRATION_NEW_DATABASE"))) {
            throw new FoundationException("explicit_local_new_database_required");
        }
        if (!"true".equals(environment.get("REDGATE_DISABLE_TELEMETRY"))) {
            throw new FoundationException("telemetry_must_be_disabled");
        }
        String url = environment.getOrDefault("CIB_MIGRATION_JDBC_URL", "");
        var match = LOCAL_URL.matcher(url);
        if (!match.matches() || Integer.parseInt(match.group(2)) < 1
                || Integer.parseInt(match.group(2)) > 65535) {
            throw new FoundationException("loopback_postgresql_url_required");
        }
        String user = environment.get("CIB_MIGRATION_USER");
        if (!schema.migrator().equals(user)) {
            throw new FoundationException("dedicated_schema_migrator_required");
        }
        String password = environment.get("CIB_MIGRATION_PASSWORD");
        String passwordFile = environment.get("CIB_MIGRATION_PASSWORD_FILE");
        if (password != null && passwordFile != null) {
            throw new FoundationException("choose_one_password_source");
        }
        if (passwordFile != null) {
            try {
                Path path = Path.of(passwordFile);
                if (!path.isAbsolute() || !Files.isRegularFile(path)) {
                    throw new FoundationException("absolute_password_file_required");
                }
                try (var input = Files.newInputStream(path)) {
                    byte[] bytes = input.readNBytes(8193);
                    if (bytes.length > 8192) throw new FoundationException("password_size_exceeded");
                    password = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes))
                            .toString().replaceFirst("\\r?\\n$", "");
                }
            } catch (IOException | java.nio.file.InvalidPathException exception) {
                throw new FoundationException("password_file_unreadable");
            }
        }
        if (password == null || password.isBlank() || password.length() > 8192
                || password.indexOf('\0') >= 0) {
            throw new FoundationException("password_required");
        }
        return new ConnectionSettings(url, match.group(3), user, password);
    }

    String url() { return url; }
    String database() { return database; }
    String user() { return user; }

    Properties connectionProperties() {
        var properties = new Properties();
        properties.setProperty("user", user);
        properties.setProperty("password", password);
        properties.setProperty("ApplicationName", "cib-database-foundation");
        properties.setProperty("connectTimeout", "5");
        properties.setProperty("socketTimeout", "40");
        properties.setProperty("loginTimeout", "5");
        properties.setProperty("sslmode", "disable"); // Numeric loopback only; not a remote deployment mode.
        properties.setProperty("logServerErrorDetail", "false");
        properties.setProperty("currentSchema", "pg_catalog");
        properties.setProperty("readOnlyMode", "always");
        properties.setProperty("options", "-c statement_timeout=30000 -c lock_timeout=5000");
        return properties;
    }
}
