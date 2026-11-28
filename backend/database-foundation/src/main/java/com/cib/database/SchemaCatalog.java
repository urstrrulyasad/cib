package com.cib.database;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;

/** Immutable ownership metadata; no schema names or SQL locations are accepted from callers. */
final class SchemaCatalog {
    private SchemaCatalog() {}

    record Schema(String service, String name) {
        String location() { return "db/foundation/postgresql/" + name; }
        String migration() { return location() + "/V001__schema_foundation.sql"; }
        String migrator() { return name + "_migrator"; }
    }

    static List<Schema> load() {
        String[] lines = resource("schema-catalog.csv").lines().toArray(String[]::new);
        if (lines.length < 2 || !"service,schema".equals(lines[0])) {
            throw new FoundationException("catalog_invalid");
        }
        var schemas = new ArrayList<Schema>();
        var names = new HashSet<String>();
        var services = new HashSet<String>();
        for (int index = 1; index < lines.length; index++) {
            String[] columns = lines[index].split(",", -1);
            if (columns.length != 2 || !columns[0].matches("[a-z]+(?:-[a-z]+)*-service")
                    || !columns[1].matches("cib_[a-z_]{1,40}")
                    || !services.add(columns[0]) || !names.add(columns[1])) {
                throw new FoundationException("catalog_invalid");
            }
            Schema schema = new Schema(columns[0], columns[1]);
            if (resource(schema.migration()).isBlank()) {
                throw new FoundationException("migration_empty");
            }
            schemas.add(schema);
        }
        return List.copyOf(schemas);
    }

    static Schema select(List<Schema> schemas, String service) {
        return schemas.stream().filter(schema -> schema.service().equals(service)).findFirst()
                .orElseThrow(() -> new FoundationException("service_not_in_catalog"));
    }

    static String sha256(Schema schema) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(resource(schema.migration()).getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 unavailable");
        }
    }

    private static String resource(String name) {
        try (var input = SchemaCatalog.class.getClassLoader().getResourceAsStream(name)) {
            if (input == null) throw new FoundationException("required_resource_missing");
            byte[] bytes = input.readNBytes(65537);
            if (bytes.length > 65536) throw new FoundationException("resource_size_exceeded");
            return new String(bytes, StandardCharsets.UTF_8);
        } catch (IOException exception) {
            throw new FoundationException("resource_read_failed");
        }
    }
}
