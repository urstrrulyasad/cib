package com.cib.trade;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/cib/v1/trade")
public class TradeFinanceController {

  private final TradeFinanceDomainService service;
  private final JdbcTemplate jdbc;

  public TradeFinanceController(TradeFinanceDomainService service, JdbcTemplate jdbc) {
    this.service = service;
    this.jdbc = jdbc;
  }

  @GetMapping("/facilities")
  public Map<String, Object> getFacility(@RequestHeader("X-Corporate-Id") String corporateId) {
    List<Map<String, Object>> facilities = jdbc.queryForList(
        "SELECT id, corporate_id, total_limit_usd, default_margin_pct, updated_at FROM cib_trade.trade_facilities WHERE corporate_id = ?::uuid",
        corporateId);
    BigDecimal utilizedUsd = jdbc.queryForObject(
        "SELECT COALESCE(SUM(amount_usd_eq), 0) FROM cib_trade.trade_instruments WHERE corporate_id = ?::uuid AND status IN ('PENDING_APPROVAL', 'ISSUED')",
        BigDecimal.class, corporateId);
    return Map.of("facilities", facilities, "utilizedUsd", utilizedUsd == null ? BigDecimal.ZERO : utilizedUsd);
  }

  @PostMapping("/instruments")
  public Map<String, Object> createDraftInstrument(
      @RequestHeader("X-Corporate-Id") String corporateId,
      @RequestHeader(value = "X-Actor-Id", defaultValue = "usr-maker-1") String actorId,
      @RequestBody Map<String, Object> body) {
    String id = "trd-" + UUID.randomUUID().toString().substring(0, 8);
    String type = String.valueOf(body.getOrDefault("instrumentType", "LC"));
    String ref = type + "-" + LocalDate.now().getYear() + "-" + id.substring(4, 8).toUpperCase();
    return service.createDraft(new TradeFinanceDomainService.IssueInstrumentCommand(
        id,
        UUID.fromString(corporateId),
        type,
        String.valueOf(body.getOrDefault("subType", "LC".equals(type) ? "DOCUMENTARY_LC" : "PERFORMANCE_GUARANTEE")),
        String.valueOf(body.getOrDefault("lcDirection", "IMPORT")),
        ref,
        String.valueOf(body.get("beneficiaryName")),
        String.valueOf(body.get("advisingBank")),
        new BigDecimal(String.valueOf(body.get("amount"))),
        String.valueOf(body.getOrDefault("currency", "USD")),
        new BigDecimal(String.valueOf(body.getOrDefault("amountUsdEq", body.get("amount")))),
        String.valueOf(body.getOrDefault("incoterms", "CIF")),
        LocalDate.parse(String.valueOf(body.getOrDefault("expiryDate", LocalDate.now().plusMonths(6).toString()))),
        String.valueOf(body.getOrDefault("goodsOrContractSummary", "")),
        body.get("marginAccountId") == null ? null : String.valueOf(body.get("marginAccountId")),
        new BigDecimal(String.valueOf(body.getOrDefault("marginPct", "10"))),
        actorId));
  }

  @PostMapping("/instruments/{id}/submit")
  public Map<String, Object> submitInstrument(
      @RequestHeader("X-Corporate-Id") String corporateId,
      @PathVariable("id") String id) {
    return service.submitForApproval(UUID.fromString(corporateId), id);
  }

  @PostMapping("/instruments/{id}/amendments")
  public Map<String, Object> amendInstrument(
      @RequestHeader("X-Corporate-Id") String corporateId,
      @RequestHeader(value = "X-Actor-Id", defaultValue = "usr-maker-1") String actorId,
      @PathVariable("id") String instrumentId,
      @RequestBody Map<String, Object> body) {
    String amendId = "trda-" + UUID.randomUUID().toString().substring(0, 8);
    return service.proposeAmendment(new TradeFinanceDomainService.AmendInstrumentCommand(
        amendId,
        UUID.fromString(corporateId),
        instrumentId,
        new BigDecimal(String.valueOf(body.get("proposedAmount"))),
        LocalDate.parse(String.valueOf(body.get("proposedExpiryDate"))),
        String.valueOf(body.getOrDefault("proposedIncoterms", "CIF")),
        String.valueOf(body.getOrDefault("proposedGoodsSummary", "")),
        String.valueOf(body.getOrDefault("reason", "Commercial amendment")),
        actorId));
  }

  @PostMapping("/instruments/{id}/claims")
  public Map<String, Object> lodgeClaim(
      @RequestHeader("X-Corporate-Id") String corporateId,
      @RequestHeader(value = "X-Actor-Id", defaultValue = "usr-maker-1") String actorId,
      @PathVariable("id") String instrumentId,
      @RequestBody Map<String, Object> body) {
    String claimId = "trdc-" + UUID.randomUUID().toString().substring(0, 8);
    String claimRef = "CLM-" + claimId.substring(5).toUpperCase();
    return service.lodgeClaim(new TradeFinanceDomainService.LodgeClaimCommand(
        claimId,
        UUID.fromString(corporateId),
        instrumentId,
        claimRef,
        new BigDecimal(String.valueOf(body.get("claimAmount"))),
        String.valueOf(body.getOrDefault("currency", "USD")),
        String.valueOf(body.getOrDefault("claimantNote", "Beneficiary presentation under guarantee/LC")),
        actorId));
  }

  @PostMapping("/instruments/{id}/expire")
  public Map<String, Object> expireInstrument(
      @RequestHeader("X-Corporate-Id") String corporateId,
      @PathVariable("id") String id) {
    return service.closeInstrument(UUID.fromString(corporateId), id, "EXPIRED");
  }

  @PostMapping("/instruments/{id}/settle")
  public Map<String, Object> settleInstrument(
      @RequestHeader("X-Corporate-Id") String corporateId,
      @PathVariable("id") String id) {
    return service.closeInstrument(UUID.fromString(corporateId), id, "SETTLED");
  }
}
