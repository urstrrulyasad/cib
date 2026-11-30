package com.cib.reporting;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;

@RestController
@RequestMapping("/cib/v1/reports")
public class ReportingController {

  private final JdbcTemplate jdbc;
  private final RestClient restClient;
  private final String accountsUrl;
  private final String auditUrl;

  public ReportingController(
      JdbcTemplate jdbc,
      RestClient.Builder builder,
      @Value("${cib.upstreams.accounts-base-url}") String accountsUrl,
      @Value("${cib.upstreams.audit-base-url}") String auditUrl) {
    this.jdbc = jdbc;
    this.restClient = builder.build();
    this.accountsUrl = accountsUrl;
    this.auditUrl = auditUrl;
  }

  @GetMapping("/consolidated")
  public Map<String, Object> consolidatedCashReport(
      @RequestHeader("X-Corporate-ID") String corporateId,
      @RequestHeader("X-Actor-ID") String actorId,
      @RequestHeader(value = "X-Correlation-ID", required = false) String correlationId) {
    Map<?, ?> accountData = restClient.get()
        .uri(accountsUrl + "/cib/v1/accounts")
        .header("X-Corporate-ID", corporateId)
        .header("X-Actor-ID", actorId)
        .retrieve()
        .body(Map.class);

    recordRun(corporateId, actorId, "CONSOLIDATED_CASH_POSITION", "JSON", 1, correlationId);
    return Map.of(
        "corporateId", corporateId,
        "generatedAt", Instant.now().toString(),
        "entitledPosition", accountData == null ? Map.of() : accountData
    );
  }

  @GetMapping("/compliance/export")
  public ResponseEntity<String> exportComplianceCsv(
      @RequestHeader("X-Corporate-ID") String corporateId,
      @RequestHeader("X-Actor-ID") String actorId,
      @RequestHeader(value = "X-Correlation-ID", required = false) String correlationId,
      @RequestParam(defaultValue = "csv") String format) {
    Map<?, ?> auditData = restClient.get()
        .uri(auditUrl + "/cib/v1/audit/events?limit=250")
        .header("X-Corporate-ID", corporateId)
        .retrieve()
        .body(Map.class);

    @SuppressWarnings("unchecked")
    List<Map<String, Object>> events = auditData != null && auditData.get("events") instanceof List<?> list
        ? (List<Map<String, Object>>) list
        : List.of();

    StringBuilder csv = new StringBuilder("event_id,chain_index,actor_name,action,resource_type,resource_id,correlation_id,event_hash,occurred_at\n");
    for (Map<String, Object> row : events) {
      csv.append(safeCsv(row.get("event_id"))).append(',')
          .append(safeCsv(row.get("chain_index"))).append(',')
          .append(safeCsv(row.get("actor_name"))).append(',')
          .append(safeCsv(row.get("action"))).append(',')
          .append(safeCsv(row.get("resource_type"))).append(',')
          .append(safeCsv(row.get("resource_id"))).append(',')
          .append(safeCsv(row.get("correlation_id"))).append(',')
          .append(safeCsv(row.get("event_hash"))).append(',')
          .append(safeCsv(row.get("occurred_at"))).append('\n');
    }

    recordRun(corporateId, actorId, "COMPLIANCE_AUDIT_EXPORT", format.toUpperCase(), events.size(), correlationId);
    return ResponseEntity.ok()
        .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"cib-compliance-" + corporateId + ".csv\"")
        .contentType(MediaType.parseMediaType("text/csv; charset=utf-8"))
        .body(csv.toString());
  }

  private void recordRun(String corporateId, String actorId, String reportType, String format, int count, String correlationId) {
    String corr = (correlationId == null || correlationId.isBlank()) ? UUID.randomUUID().toString() : correlationId;
    jdbc.update(
        "INSERT INTO cib_reporting.report_runs (id, corporate_id, actor_subject_id, report_type, format, record_count, correlation_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
        "rpt-" + UUID.randomUUID().toString().substring(0, 8),
        corporateId,
        actorId,
        reportType,
        format,
        count,
        corr
    );
  }

  private String safeCsv(Object val) {
    String s = val == null ? "" : String.valueOf(val);
    return "\"" + s.replace("\"", "\"\"") + "\"";
  }
}
