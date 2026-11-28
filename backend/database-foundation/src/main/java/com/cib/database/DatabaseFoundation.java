package com.cib.database;

import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;

/** Standalone command; no Spring application context, HTTP listener or startup migration hook. */
public final class DatabaseFoundation {
    private static final Logger LOG = LoggerFactory.getLogger(DatabaseFoundation.class);

    private DatabaseFoundation() {}

    public static void main(String[] args) {
        MDC.put("operationId", UUID.randomUUID().toString());
        int exitCode;
        try {
            exitCode = run(args);
        } catch (FoundationException exception) {
            LOG.atError().addKeyValue("event", "foundation_rejected")
                    .addKeyValue("reason", exception.getMessage()).log("Database foundation command rejected");
            exitCode = 2;
        } catch (Exception exception) {
            // Flyway/JDBC failures can contain URLs, SQL and credentials. Never log their messages.
            LOG.atError().addKeyValue("event", "foundation_failed")
                    .addKeyValue("reason", "operation_failed")
                    .log("Command failed; do not clean or repair history to bypass the failure");
            exitCode = 1;
        } finally {
            MDC.clear();
        }
        System.exit(exitCode);
    }

    private static int run(String[] args) {
        String command = args.length == 0 ? "catalog" : args[0];
        if ("help".equals(command) && args.length == 1) {
            LOG.info("Commands: catalog | plan SERVICE | validate SERVICE --confirm-local-database | migrate SERVICE --confirm-local-database");
            return 0;
        }
        boolean offline = "catalog".equals(command) || "plan".equals(command);
        boolean online = "validate".equals(command) || "migrate".equals(command);
        if ((!offline && !online) || ("catalog".equals(command) && args.length > 1)
                || ("plan".equals(command) && args.length != 2)
                || (online && (args.length != 3 || !"--confirm-local-database".equals(args[2])))) {
            throw new FoundationException("invalid_command_or_missing_confirmation");
        }
        var catalog = SchemaCatalog.load();
        if ("catalog".equals(command)) {
            for (var schema : catalog) describe(schema);
            return 0;
        }
        var schema = SchemaCatalog.select(catalog, args[1]);
        if (offline) {
            describe(schema);
            LOG.atInfo().addKeyValue("event", "offline_plan_complete")
                    .log("Resource inventory only; no SQL parsed or executed and no database contacted");
            return 0;
        }
        var settings = ConnectionSettings.read(System.getenv(), schema);
        var flyway = Flyway.configure()
                .dataSource(new GuardedDataSource(settings, schema, "validate".equals(command)))
                .defaultSchema(schema.name()).schemas(schema.name())
                .locations("classpath:" + schema.location())
                .table("flyway_schema_history").target("1")
                .createSchemas(false).cleanDisabled(true).baselineOnMigrate(false)
                .outOfOrder(false).validateOnMigrate(true).validateMigrationNaming(true)
                .failOnMissingLocations(true).ignoreMigrationPatterns(new String[0])
                .encoding("UTF-8").executeInTransaction(true)
                .placeholderReplacement(false).skipDefaultCallbacks(true)
                .group(true).mixed(false).connectRetries(0).lockRetryCount(3)
                .loggers("slf4j").load();
        LOG.atInfo().addKeyValue("event", "foundation_command_started")
                .addKeyValue("command", command).addKeyValue("schema", schema.name())
                .log("Explicit local schema operation requested");
        if ("validate".equals(command)) {
            if (!flyway.validateWithResult().validationSuccessful) {
                throw new FoundationException("migration_validation_failed");
            }
            LOG.atInfo().addKeyValue("event", "foundation_validated")
                    .addKeyValue("schema", schema.name()).log("Applied migration history validated");
        } else {
            var result = flyway.migrate();
            if (!result.success) throw new FoundationException("migration_failed");
            LOG.atInfo().addKeyValue("event", "foundation_migrated")
                    .addKeyValue("schema", schema.name()).addKeyValue("migrations", result.migrationsExecuted)
                    .log("Local schema foundation operation complete");
        }
        return 0;
    }

    private static void describe(SchemaCatalog.Schema schema) {
        LOG.atInfo().addKeyValue("event", "schema_catalog_entry")
                .addKeyValue("service", schema.service()).addKeyValue("schema", schema.name())
                .addKeyValue("migration", schema.migration()).addKeyValue("sha256", SchemaCatalog.sha256(schema))
                .log("New-product schema shell only; no business tables");
    }
}
