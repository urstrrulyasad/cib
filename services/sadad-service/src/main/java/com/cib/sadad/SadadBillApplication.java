package com.cib.sadad;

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

@SpringBootApplication
@RestController
@RequestMapping("/cib/v1/bills/pay")
public class SadadBillApplication implements ApprovalDecisionHandler {

  private final JdbcTemplate jdbc;
  private final CanonicalPayloadHasher hasher;

  public SadadBillApplication(JdbcTemplate jdbc, CanonicalPayloadHasher hasher) {
    this.jdbc = jdbc;
    this.hasher = hasher;
  }

  public static void main(String[] args) {
    SpringApplication.run(SadadBillApplication.class, args);
  }

  @Override
  public String supportedDomain() {
    return "BILL_PAYMENT";
  }

  @Override
  public String loadLocalPayloadHash(String corporateId, String entityId) {
    List<String> rows = jdbc.queryForList(
        "SELECT payload_hash FROM cib_sadad.bill_payments WHERE corporate_id = ?::uuid AND id = ?",
        String.class, corporateId, entityId);
    return rows.isEmpty() ? null : rows.getFirst();
  }

  @Override
  @Transactional
  public void onApproved(ApprovalDecisionEvent event) {
    jdbc.update(
        "UPDATE cib_sadad.bill_payments SET status = 'SETTLED' WHERE corporate_id = ?::uuid AND id = ?",
        event.corporateId(), event.entityId());
  }

  @Override
  @Transactional
  public void onRejected(ApprovalDecisionEvent event) {
    jdbc.update(
        "UPDATE cib_sadad.bill_payments SET status = 'REJECTED' WHERE corporate_id = ?::uuid AND id = ?",
        event.corporateId(), event.entityId());
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  @Transactional
  @RequiresApproval(domain = "BILL_PAYMENT", action = "EXECUTE_BILL_PAYMENT")
  public Map<String, Object> payBill(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @RequestHeader("X-Actor-Id") String actorId,
      @RequestBody Map<String, Object> body) {
    String id = "bill-" + UUID.randomUUID().toString().substring(0, 8);
    BigDecimal amount = new BigDecimal(String.valueOf(body.get("amount")));
    String billerCode = String.valueOf(body.get("billerCode"));
    String subscriber = String.valueOf(body.get("subscriberAccount"));
    String fromAccountId = String.valueOf(body.get("fromAccountId"));
    String currency = String.valueOf(body.getOrDefault("currency", "AED"));
    String hash = hasher.sha256(Map.of("id", id, "corporateId", corporateId.toString(), "billerCode", billerCode, "subscriber", subscriber, "amount", amount));

    jdbc.update(
        "INSERT INTO cib_sadad.bill_payments (id, corporate_id, biller_code, subscriber_account, from_account_id, amount, currency, payload_hash, status, maker_id) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?)",
        id, corporateId, billerCode, subscriber, fromAccountId, amount, currency, hash, actorId);

    return Map.of("id", id, "billerCode", billerCode, "amount", amount, "status", "PENDING_APPROVAL");
  }
}
