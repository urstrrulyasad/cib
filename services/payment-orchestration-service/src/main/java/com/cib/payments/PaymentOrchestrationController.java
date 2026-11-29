package com.cib.payments;

import com.cib.approval.starter.annotation.RequiresApproval;
import com.cib.approval.starter.crypto.CanonicalPayloadHasher;
import com.cib.approval.starter.spi.ApprovalDecisionEvent;
import com.cib.approval.starter.spi.ApprovalDecisionHandler;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/cib/v1/payments")
public class PaymentOrchestrationController implements ApprovalDecisionHandler {

  private static final Pattern IDEMPOTENCY_PATTERN = Pattern.compile("^[a-zA-Z0-9_-]{1,100}$");

  private final JdbcTemplate jdbc;
  private final CanonicalPayloadHasher hasher;

  public PaymentOrchestrationController(JdbcTemplate jdbc, CanonicalPayloadHasher hasher) {
    this.jdbc = jdbc;
    this.hasher = hasher;
  }

  @Override
  public String supportedDomain() {
    return "PAYMENT";
  }

  @Override
  public String loadLocalPayloadHash(String corporateId, String entityId) {
    List<String> rows = jdbc.queryForList(
        "SELECT payload_hash FROM cib_payments.payment_orders WHERE corporate_id = ?::uuid AND id = ?",
        String.class, corporateId, entityId);
    return rows.isEmpty() ? null : rows.getFirst();
  }

  @Override
  @Transactional
  public void onApproved(ApprovalDecisionEvent event) {
    String cbaRef = "CBA-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase();
    jdbc.update(
        "UPDATE cib_payments.payment_orders SET status = 'SENT_TO_CBA', cba_dispatch_ref = ?, updated_at = now() "
            + "WHERE corporate_id = ?::uuid AND id = ?",
        cbaRef, event.corporateId(), event.entityId());
    recordTransition(event.entityId(), "APPROVED", "SENT_TO_CBA", "Dispatched to clearing rail " + cbaRef);
  }

  @Override
  @Transactional
  public void onRejected(ApprovalDecisionEvent event) {
    jdbc.update(
        "UPDATE cib_payments.payment_orders SET status = 'REJECTED', updated_at = now() "
            + "WHERE corporate_id = ?::uuid AND id = ?",
        event.corporateId(), event.entityId());
    recordTransition(event.entityId(), "PENDING_APPROVAL", "REJECTED", "Approval rejected; holds released");
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  @Transactional
  @RequiresApproval(domain = "PAYMENT", action = "EXECUTE_PAYMENT")
  public Map<String, Object> initiatePayment(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @RequestHeader("X-Actor-Id") String actorId,
      @RequestHeader("Idempotency-Key") String idempotencyKey,
      @RequestBody Map<String, Object> body) {
    if (!IDEMPOTENCY_PATTERN.matcher(idempotencyKey).matches()) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid Idempotency-Key header");
    }

    String requestDigest = hasher.sha256(body);
    List<Map<String, Object>> existing = jdbc.queryForList(
        "SELECT id, request_digest, status FROM cib_payments.payment_orders WHERE corporate_id = ? AND idempotency_key = ?",
        corporateId, idempotencyKey);
    if (!existing.isEmpty()) {
      String priorDigest = String.valueOf(existing.getFirst().get("request_digest"));
      if (!priorDigest.equals(requestDigest)) {
        throw new ResponseStatusException(HttpStatus.CONFLICT, "Idempotency key reused with mutated payload");
      }
      return existing.getFirst();
    }

    String paymentId = "pay-" + UUID.randomUUID().toString().substring(0, 8);
    BigDecimal amount = new BigDecimal(String.valueOf(body.get("amount")));
    String payloadHash = hasher.sha256(Map.of(
        "id", paymentId, "corporateId", corporateId.toString(),
        "fromAccountId", String.valueOf(body.get("fromAccountId")),
        "beneficiaryIban", String.valueOf(body.get("beneficiaryIban")),
        "amount", amount, "toCountry", String.valueOf(body.get("toCountry"))));

    jdbc.update(
        "INSERT INTO cib_payments.payment_orders "
            + "(id, corporate_id, idempotency_key, request_digest, from_account_id, to_country, payment_type, amount, currency, beneficiary_name, beneficiary_iban, payload_hash, status, maker_id) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?)",
        paymentId, corporateId, idempotencyKey, requestDigest,
        String.valueOf(body.get("fromAccountId")), String.valueOf(body.get("toCountry")),
        String.valueOf(body.getOrDefault("type", "DEMO_CROSS_BORDER")), amount,
        String.valueOf(body.getOrDefault("currency", "AED")),
        String.valueOf(body.get("beneficiaryName")), String.valueOf(body.get("beneficiaryIban")),
        payloadHash, actorId);

    recordTransition(paymentId, "AI_SCREENED", "PENDING_APPROVAL", "Funds reserved and queued in Approval Engine");
    return Map.of("id", paymentId, "status", "PENDING_APPROVAL", "payloadHash", payloadHash);
  }

  @PostMapping("/{id}/clearing-callback")
  @Transactional
  public Map<String, Object> clearingCallback(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @PathVariable String id,
      @RequestBody Map<String, Object> body) {
    String outcome = "SETTLED".equals(body.get("outcome")) ? "SETTLED" : "FAILED";
    int updated = jdbc.update(
        "UPDATE cib_payments.payment_orders SET status = ?, updated_at = now() "
            + "WHERE corporate_id = ? AND id = ? AND status = 'SENT_TO_CBA'",
        outcome, corporateId, id);
    if (updated == 0) {
      throw new ResponseStatusException(HttpStatus.CONFLICT, "Payment is not awaiting CBA clearing settlement");
    }
    recordTransition(id, "SENT_TO_CBA", outcome, "Core bank clearing callback applied");
    return Map.of("id", id, "status", outcome);
  }

  private void recordTransition(String paymentId, String fromState, String toState, String note) {
    jdbc.update(
        "INSERT INTO cib_payments.payment_state_transitions (id, payment_id, from_state, to_state, note) VALUES (?, ?, ?, ?, ?)",
        "pst-" + UUID.randomUUID().toString().substring(0, 8), paymentId, fromState, toState, note);
  }
}
