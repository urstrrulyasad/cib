package com.cib.beneficiary;

import com.cib.approval.starter.annotation.RequiresApproval;
import com.cib.approval.starter.crypto.CanonicalPayloadHasher;
import com.cib.approval.starter.spi.ApprovalDecisionEvent;
import com.cib.approval.starter.spi.ApprovalDecisionHandler;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
public class BeneficiaryDomainService implements ApprovalDecisionHandler {

  private static final Pattern IBAN_PATTERN = Pattern.compile("^[A-Z0-9]{8,34}$");
  private static final Pattern BIC_PATTERN = Pattern.compile("^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$");

  private final JdbcTemplate jdbc;
  private final CanonicalPayloadHasher hasher;

  public BeneficiaryDomainService(JdbcTemplate jdbc, CanonicalPayloadHasher hasher) {
    this.jdbc = jdbc;
    this.hasher = hasher;
  }

  public record RegisterBeneficiaryCommand(
      String id,
      UUID corporateId,
      String shortCode,
      String name,
      String category,
      String country,
      String iban,
      String bic,
      String bankName,
      String currency,
      String makerId) {}

  public record UpdateStatusCommand(String id, UUID corporateId, String action, String makerId) {}

  @Override
  public String supportedDomain() {
    return "BENEFICIARY";
  }

  @Override
  public String loadLocalPayloadHash(String corporateId, String entityId) {
    List<String> rows = jdbc.queryForList(
        "SELECT payload_hash FROM cib_beneficiary.beneficiaries WHERE corporate_id = ?::uuid AND id = ?",
        String.class, corporateId, entityId);
    return rows.isEmpty() ? null : rows.getFirst();
  }

  @Override
  @Transactional
  public void onApproved(ApprovalDecisionEvent event) {
    String targetStatus = "SUSPEND_BENEFICIARY".equals(event.action()) ? "SUSPENDED" : "ACTIVE";
    jdbc.update(
        "UPDATE cib_beneficiary.beneficiaries SET status = ?, version = version + 1, updated_at = now() "
            + "WHERE corporate_id = ?::uuid AND id = ?",
        targetStatus, event.corporateId(), event.entityId());
  }

  @Override
  @Transactional
  public void onRejected(ApprovalDecisionEvent event) {
    if ("SUSPEND_BENEFICIARY".equals(event.action())) {
      return;
    }
    jdbc.update(
        "UPDATE cib_beneficiary.beneficiaries SET status = 'REJECTED', version = version + 1, updated_at = now() "
            + "WHERE corporate_id = ?::uuid AND id = ? AND status = 'PENDING_APPROVAL'",
        event.corporateId(), event.entityId());
  }

  @Transactional
  @RequiresApproval(domain = "BENEFICIARY", action = "ACTIVATE_BENEFICIARY")
  public Map<String, Object> registerBeneficiary(RegisterBeneficiaryCommand cmd) {
    String iban = cmd.iban().trim().toUpperCase();
    String bic = cmd.bic().trim().toUpperCase();
    if (!IBAN_PATTERN.matcher(iban).matches() || !BIC_PATTERN.matcher(bic).matches()) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid IBAN or SWIFT BIC coordinate");
    }

    String sanctionsStatus = cmd.name().toUpperCase().contains("SANCTION") ? "HIT" : "CLEAR";
    if ("HIT".equals(sanctionsStatus)) {
      throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "Beneficiary blocked by sanctions screening");
    }

    String payloadHash = hasher.sha256(Map.of(
        "id", cmd.id(),
        "corporateId", cmd.corporateId().toString(),
        "iban", iban,
        "bic", bic,
        "name", cmd.name().trim(),
        "country", cmd.country().trim().toUpperCase()));

    jdbc.update(
        "INSERT INTO cib_beneficiary.beneficiaries "
            + "(id, corporate_id, short_code, name, category, country, sanctions_status, status, payload_hash, maker_id) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)",
        cmd.id(), cmd.corporateId(), cmd.shortCode().trim().toUpperCase(), cmd.name().trim(),
        cmd.category(), cmd.country().trim().toUpperCase(), sanctionsStatus, payloadHash, cmd.makerId());

    jdbc.update(
        "INSERT INTO cib_beneficiary.beneficiary_bank_accounts "
            + "(id, beneficiary_id, corporate_id, iban, bic, bank_name, currency) VALUES (?, ?, ?, ?, ?, ?, ?)",
        "bba-" + UUID.randomUUID().toString().substring(0, 8), cmd.id(), cmd.corporateId(),
        iban, bic, cmd.bankName().trim(), cmd.currency().trim().toUpperCase());

    return Map.of("id", cmd.id(), "status", "PENDING_APPROVAL", "payloadHash", payloadHash);
  }

  @Transactional
  @RequiresApproval(domain = "BENEFICIARY", action = "SUSPEND_BENEFICIARY")
  public Map<String, Object> stageStatusMutation(UpdateStatusCommand cmd) {
    return Map.of("id", cmd.id(), "requestedAction", cmd.action(), "status", "PENDING_APPROVAL");
  }
}
