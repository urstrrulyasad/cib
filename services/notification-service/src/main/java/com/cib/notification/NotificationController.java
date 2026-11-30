package com.cib.notification;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.http.codec.ServerSentEvent;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Sinks;

@RestController
public class NotificationController {

  public record NotificationAlert(
      String id,
      String corporateId,
      String targetRole,
      String category,
      String severity,
      String title,
      String message,
      String resourceType,
      String resourceId,
      String createdAt
  ) {}

  private final JdbcTemplate jdbc;
  private final Sinks.Many<NotificationAlert> sink = Sinks.many().multicast().onBackpressureBuffer();

  public NotificationController(JdbcTemplate jdbc) {
    this.jdbc = jdbc;
  }

  @PostMapping("/internal/notifications/dispatch")
  public NotificationAlert dispatchAlert(@RequestBody NotificationAlert input) {
    NotificationAlert alert = new NotificationAlert(
        "ntf-" + UUID.randomUUID().toString().substring(0, 8),
        input.corporateId(),
        input.targetRole() == null ? "ALL" : input.targetRole(),
        input.category(),
        input.severity() == null ? "INFO" : input.severity(),
        input.title(),
        input.message(),
        input.resourceType(),
        input.resourceId(),
        Instant.now().toString()
    );
    jdbc.update("""
        INSERT INTO cib_notification.notification_alerts (
          id, corporate_id, target_role, category, severity, title, message, resource_type, resource_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::timestamptz)
        """,
        alert.id(), alert.corporateId(), alert.targetRole(), alert.category(), alert.severity(),
        alert.title(), alert.message(), alert.resourceType(), alert.resourceId(), alert.createdAt()
    );
    sink.tryEmitNext(alert);
    return alert;
  }

  @GetMapping(value = "/api/bff/v1/notifications/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
  public Flux<ServerSentEvent<NotificationAlert>> streamAlerts(@RequestHeader("X-Corporate-ID") String corporateId) {
    return sink.asFlux()
        .filter(alert -> corporateId.equals(alert.corporateId()))
        .map(alert -> ServerSentEvent.<NotificationAlert>builder()
            .id(alert.id())
            .event("alert")
            .data(alert)
            .build());
  }

  @GetMapping("/cib/v1/notifications")
  public Map<String, Object> listNotifications(@RequestHeader("X-Corporate-ID") String corporateId) {
    List<Map<String, Object>> alerts = jdbc.queryForList(
        "SELECT id, target_role, category, severity, title, message, resource_type, resource_id, read_at, created_at FROM cib_notification.notification_alerts WHERE corporate_id = ? ORDER BY created_at DESC LIMIT 100",
        corporateId
    );
    return Map.of("corporateId", corporateId, "notifications", alerts);
  }
}
