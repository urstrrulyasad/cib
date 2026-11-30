package com.cib.integration;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/cib/v1/outbox")
public class OutboxRelayController {

  private final JdbcTemplate jdbc;

  public OutboxRelayController(JdbcTemplate jdbc) {
    this.jdbc = jdbc;
  }

  @GetMapping("/events")
  public Map<String, Object> listEvents(@RequestHeader("X-Corporate-ID") String corporateId) {
    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT id, aggregate_type, aggregate_id, event_type, event_version, status, retry_count, last_error, replayed_at, created_at FROM cib_integration.outbox_events WHERE corporate_id = ? ORDER BY created_at DESC LIMIT 120",
        corporateId
    );
    return Map.of("corporateId", corporateId, "events", rows);
  }

  @PostMapping("/events/{id}/simulate-dlq")
  @Transactional
  public ResponseEntity<Map<String, Object>> moveToDeadLetter(
      @RequestHeader("X-Corporate-ID") String corporateId,
      @PathVariable String id,
      @RequestBody(required = false) Map<String, String> body) {
    String reason = body != null && body.get("reason") != null
        ? body.get("reason")
        : "Simulated downstream consumer timeout";
    int updated = jdbc.update(
        "UPDATE cib_integration.outbox_events SET status = 'DEAD_LETTER', retry_count = retry_count + 1, last_error = ? WHERE corporate_id = ? AND id = ?",
        reason, corporateId, id
    );
    if (updated == 0) {
      return ResponseEntity.notFound().build();
    }
    jdbc.update(
        "INSERT INTO cib_integration.dead_letter_events (event_id, corporate_id, failure_reason) VALUES (?, ?, ?) ON CONFLICT (event_id) DO UPDATE SET failure_reason = EXCLUDED.failure_reason, failed_at = NOW()",
        id, corporateId, reason
    );
    return ResponseEntity.ok(Map.of("id", id, "status", "DEAD_LETTER", "lastError", reason));
  }

  @PostMapping("/events/{id}/replay")
  @Transactional
  public ResponseEntity<Map<String, Object>> replayDeadLetter(
      @RequestHeader("X-Corporate-ID") String corporateId,
      @PathVariable String id) {
    String now = Instant.now().toString();
    jdbc.update(
        "INSERT INTO cib_integration.idempotent_consumers (consumer_name, event_id) VALUES ('dlq-replay-relay', ?) ON CONFLICT DO NOTHING",
        id
    );
    int updated = jdbc.update(
        "UPDATE cib_integration.outbox_events SET status = 'PUBLISHED', last_error = NULL, replayed_at = ?::timestamptz WHERE corporate_id = ? AND id = ?",
        now, corporateId, id
    );
    if (updated == 0) {
      return ResponseEntity.notFound().build();
    }
    jdbc.update(
        "UPDATE cib_integration.dead_letter_events SET replayed_at = ?::timestamptz WHERE corporate_id = ? AND event_id = ?",
        now, corporateId, id
    );
    return ResponseEntity.ok(Map.of("id", id, "status", "PUBLISHED", "replayedAt", now));
  }
}
