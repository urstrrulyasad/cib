package com.cib.beneficiary;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/cib/v1/beneficiaries")
public class BeneficiaryController {

  private final JdbcTemplate jdbc;
  private final BeneficiaryDomainService service;

  public BeneficiaryController(JdbcTemplate jdbc, BeneficiaryDomainService service) {
    this.jdbc = jdbc;
    this.service = service;
  }

  @GetMapping
  public List<Map<String, Object>> list(@RequestHeader("X-Corporate-Id") UUID corporateId) {
    return jdbc.queryForList(
        "SELECT b.id, b.short_code, b.name, b.category, b.country, b.sanctions_status, b.status, "
            + "a.iban, a.bic, a.bank_name, a.currency "
            + "FROM cib_beneficiary.beneficiaries b "
            + "JOIN cib_beneficiary.beneficiary_bank_accounts a ON a.beneficiary_id = b.id "
            + "WHERE b.corporate_id = ? ORDER BY b.created_at DESC",
        corporateId);
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> register(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @RequestHeader("X-Actor-Id") String actorId,
      @RequestBody Map<String, Object> body) {
    String id = "ben-" + UUID.randomUUID().toString().substring(0, 8);
    return service.registerBeneficiary(new BeneficiaryDomainService.RegisterBeneficiaryCommand(
        id, corporateId, String.valueOf(body.getOrDefault("shortCode", id.toUpperCase())),
        String.valueOf(body.get("name")), String.valueOf(body.getOrDefault("category", "VENDOR")),
        String.valueOf(body.get("country")), String.valueOf(body.get("iban")),
        String.valueOf(body.get("bic")), String.valueOf(body.getOrDefault("bankName", "Correspondent Bank")),
        String.valueOf(body.getOrDefault("currency", "USD")), actorId));
  }

  @PostMapping("/{id}/status")
  @ResponseStatus(HttpStatus.ACCEPTED)
  public Map<String, Object> updateStatus(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @RequestHeader("X-Actor-Id") String actorId,
      @PathVariable String id,
      @RequestBody Map<String, Object> body) {
    String action = "SUSPEND".equals(body.get("action")) ? "SUSPEND_BENEFICIARY" : "ACTIVATE_BENEFICIARY";
    return service.stageStatusMutation(new BeneficiaryDomainService.UpdateStatusCommand(id, corporateId, action, actorId));
  }
}
