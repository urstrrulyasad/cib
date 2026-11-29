package com.cib.payroll;

import com.cib.approval.starter.annotation.RequiresApproval;
import com.cib.approval.starter.crypto.CanonicalPayloadHasher;
import com.cib.approval.starter.spi.ApprovalDecisionEvent;
import com.cib.approval.starter.spi.ApprovalDecisionHandler;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@SpringBootApplication
@RestController
@RequestMapping("/cib/v1/payroll/batches")
public class PayrollBatchApplication implements ApprovalDecisionHandler {

  private final JdbcTemplate jdbc;
  private final CanonicalPayloadHasher hasher;

  public PayrollBatchApplication(JdbcTemplate jdbc, CanonicalPayloadHasher hasher) {
    this.jdbc = jdbc;
    this.hasher = hasher;
  }

  public static void main(String[] args) {
    SpringApplication.run(PayrollBatchApplication.class, args);
  }

  @Override
  public String supportedDomain() {
    return "PAYROLL_BATCH";
  }

  @Override
  public String loadLocalPayloadHash(String corporateId, String entityId) {
    List<String> rows = jdbc.queryForList(
        "SELECT payload_hash FROM cib_payroll.payroll_batches WHERE corporate_id = ?::uuid AND id = ?",
        String.class, corporateId, entityId);
    return rows.isEmpty() ? null : rows.getFirst();
  }

  @Override
  @Transactional
  public void onApproved(ApprovalDecisionEvent event) {
    jdbc.update(
        "UPDATE cib_payroll.payroll_batches SET status = 'SETTLED' WHERE corporate_id = ?::uuid AND id = ?",
        event.corporateId(), event.entityId());
    jdbc.update("UPDATE cib_payroll.payroll_items SET status = 'SETTLED' WHERE batch_id = ?", event.entityId());
  }

  @Override
  @Transactional
  public void onRejected(ApprovalDecisionEvent event) {
    jdbc.update(
        "UPDATE cib_payroll.payroll_batches SET status = 'REJECTED' WHERE corporate_id = ?::uuid AND id = ?",
        event.corporateId(), event.entityId());
    jdbc.update("UPDATE cib_payroll.payroll_items SET status = 'REJECTED' WHERE batch_id = ?", event.entityId());
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  @Transactional
  @RequiresApproval(domain = "PAYROLL_BATCH", action = "EXECUTE_PAYROLL")
  public Map<String, Object> submitBatch(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @RequestHeader("X-Actor-Id") String actorId,
      @RequestBody Map<String, Object> body) {
    @SuppressWarnings("unchecked")
    List<Map<String, Object>> rows = (List<Map<String, Object>>) body.get("items");
    if (rows == null || rows.isEmpty()) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Payroll batch requires at least one validated row");
    }

    BigDecimal total = BigDecimal.ZERO;
    for (int i = 0; i < rows.size(); i++) {
      Map<String, Object> row = rows.get(i);
      String iban = String.valueOf(row.getOrDefault("iban", "")).trim();
      BigDecimal netPay = new BigDecimal(String.valueOf(row.getOrDefault("netPay", "0")));
      if (iban.length() < 8 || netPay.compareTo(BigDecimal.ZERO) <= 0) {
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Row " + (i + 1) + " failed WPS IBAN or netPay validation");
      }
      total = total.add(netPay);
    }

    String batchId = "payr-" + UUID.randomUUID().toString().substring(0, 8);
    String sifChecksum = hasher.sha256(rows);
    String payloadHash = hasher.sha256(Map.of("id", batchId, "corporateId", corporateId.toString(), "total", total, "sifChecksum", sifChecksum));

    jdbc.update(
        "INSERT INTO cib_payroll.payroll_batches (id, corporate_id, batch_reference, pay_period, from_account_id, currency, total_amount, employee_count, sif_file_name, sif_checksum, payload_hash, status, maker_id) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?)",
        batchId, corporateId, String.valueOf(body.getOrDefault("batchReference", batchId.toUpperCase())),
        String.valueOf(body.getOrDefault("payPeriod", "2026-11")), String.valueOf(body.get("fromAccountId")),
        String.valueOf(body.getOrDefault("currency", "AED")), total, rows.size(),
        batchId + "_WPS.SIF", sifChecksum, payloadHash, actorId);

    for (Map<String, Object> row : rows) {
      jdbc.update(
          "INSERT INTO cib_payroll.payroll_items (id, batch_id, employee_id, employee_name, iban, bank_code, net_pay) VALUES (?, ?, ?, ?, ?, ?, ?)",
          "pi-" + UUID.randomUUID().toString().substring(0, 8), batchId,
          String.valueOf(row.get("employeeId")), String.valueOf(row.get("employeeName")),
          String.valueOf(row.get("iban")), String.valueOf(row.getOrDefault("bankCode", "CIBAEAD")),
          new BigDecimal(String.valueOf(row.get("netPay"))));
    }

    return Map.of("id", batchId, "totalAmount", total, "employeeCount", rows.size(), "status", "PENDING_APPROVAL", "sifChecksum", sifChecksum);
  }
}
