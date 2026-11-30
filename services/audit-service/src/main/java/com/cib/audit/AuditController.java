package com.cib.audit;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class AuditController {

  private static final String GENESIS_HASH = "0".repeat(64);
  private static final Set<String> SENSITIVE_KEYS = Set.of(
      "password", "passphrase", "secret", "token", "accesstoken",
      "refreshtoken", "authorization", "apikey", "totp", "otp", "privatekey"
  );

  private final JdbcTemplate jdbc;

  public AuditController(JdbcTemplate jdbc) {
    this.jdbc = jdbc;
  }

  public record AppendAuditCommand(
      String corporateId,
      String actorSubjectId,
      String actorName,
      String action,
      String resourceType,
      String resourceId,
      String correlationId,
      Map<String, Object> beforePayload,
      Map<String, Object> afterPayload,
      String summary
  ) {}

  @PostMapping("/internal/audit/events")
  @Transactional
  public ResponseEntity<Map<String, Object>> appendEvent(@RequestBody AppendAuditCommand cmd) {
    if (cmd.corporateId() == null || cmd.corporateId().isBlank()) {
      return ResponseEntity.badRequest().body(Map.of("detail", "corporateId is required"));
    }

    List<Map<String, Object>> tail = jdbc.queryForList(
        "SELECT chain_index, event_hash FROM cib_audit.audit_events WHERE corporate_id = ? ORDER BY chain_index DESC LIMIT 1",
        cmd.corporateId()
    );

    long nextIndex = tail.isEmpty() ? 1L : ((Number) tail.getFirst().get("chain_index")).longValue() + 1L;
    String prevHash = tail.isEmpty() ? GENESIS_HASH : String.valueOf(tail.getFirst().get("event_hash"));

    Map<String, Object> beforeRedacted = redactMap(cmd.beforePayload());
    Map<String, Object> afterRedacted = redactMap(cmd.afterPayload());
    String eventId = "aud-" + UUID.randomUUID().toString().substring(0, 8);
    String occurredAt = Instant.now().toString();
    String eventHash = sha256(String.join("|",
        prevHash,
        String.valueOf(nextIndex),
        cmd.corporateId(),
        eventId,
        cmd.action(),
        cmd.resourceType(),
        cmd.resourceId(),
        cmd.correlationId(),
        cmd.summary(),
        occurredAt
    ));

    jdbc.update("""
        INSERT INTO cib_audit.audit_events (
          event_id, corporate_id, actor_subject_id, actor_name, action,
          resource_type, resource_id, correlation_id, before_redacted, after_redacted,
          summary, chain_index, prev_event_hash, event_hash, occurred_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?, ?, ?, ?, ?::timestamptz)
        """,
        eventId, cmd.corporateId(), cmd.actorSubjectId(), cmd.actorName(), cmd.action(),
        cmd.resourceType(), cmd.resourceId(), cmd.correlationId(),
        toJsonObject(beforeRedacted), toJsonObject(afterRedacted),
        cmd.summary(), nextIndex, prevHash, eventHash, occurredAt
    );

    return ResponseEntity.status(201).body(Map.of(
        "eventId", eventId,
        "chainIndex", nextIndex,
        "prevEventHash", prevHash,
        "eventHash", eventHash,
        "occurredAt", occurredAt
    ));
  }

  @GetMapping("/cib/v1/audit/events")
  public Map<String, Object> listEvents(
      @RequestHeader("X-Corporate-ID") String corporateId,
      @RequestParam(defaultValue = "100") int limit) {
    int capped = Math.max(1, Math.min(limit, 500));
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT event_id, actor_subject_id, actor_name, action, resource_type, resource_id, correlation_id, before_redacted, after_redacted, summary, chain_index, prev_event_hash, event_hash, occurred_at FROM cib_audit.audit_events WHERE corporate_id = ? ORDER BY chain_index DESC LIMIT ?",
        corporateId, capped
    );
    return Map.of("corporateId", corporateId, "events", rows);
  }

  @PostMapping(value = "/cib/v1/audit/verify-chain", produces = MediaType.APPLICATION_JSON_VALUE)
  public Map<String, Object> verifyChain(@RequestHeader("X-Corporate-ID") String corporateId) {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT event_id, action, resource_type, resource_id, correlation_id, summary, chain_index, prev_event_hash, event_hash, occurred_at FROM cib_audit.audit_events WHERE corporate_id = ? ORDER BY chain_index ASC",
        corporateId
    );
    String expectedPrev = GENESIS_HASH;
    for (Map<String, Object> row : rows) {
      String actualPrev = String.valueOf(row.get("prev_event_hash"));
      if (!expectedPrev.equals(actualPrev)) {
        return Map.of("valid", false, "brokenEventId", row.get("event_id"), "checkedCount", rows.size());
      }
      expectedPrev = String.valueOf(row.get("event_hash"));
    }
    return Map.of("valid", true, "checkedCount", rows.size(), "headHash", expectedPrev);
  }

  private Map<String, Object> redactMap(Map<String, Object> input) {
    if (input == null || input.isEmpty()) return Map.of();
    Map<String, Object> out = new LinkedHashMap<>();
    input.forEach((k, v) -> {
      String normalized = k.toLowerCase().replace("_", "");
      out.put(k, SENSITIVE_KEYS.contains(normalized) ? "[REDACTED]" : v);
    });
    return out;
  }

  private String toJsonObject(Map<String, Object> map) {
    if (map.isEmpty()) return "{}";
    StringBuilder sb = new StringBuilder("{");
    int idx = 0;
    for (var entry : map.entrySet()) {
      if (idx++ > 0) sb.append(',');
      sb.append('"').append(entry.getKey().replace("\"", "\\\"")).append("\":");
      Object val = entry.getValue();
      if (val instanceof Number || val instanceof Boolean) {
        sb.append(val);
      } else {
        sb.append('"').append(String.valueOf(val).replace("\"", "\\\"")).append('"');
      }
    }
    return sb.append('}').toString();
  }

  private String sha256(String value) {
    try {
      MessageDigest md = MessageDigest.getInstance("SHA-256");
      return HexFormat.of().formatHex(md.digest(value.getBytes(StandardCharsets.UTF_8)));
    } catch (Exception ex) {
      throw new IllegalStateException("SHA-256 unavailable", ex);
    }
  }
}
