package com.cib.liquidity;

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
@RequestMapping("/cib/v1/liquidity")
public class LiquidityController {

  private final LiquidityDomainService service;
  private final JdbcTemplate jdbc;

  public LiquidityController(LiquidityDomainService service, JdbcTemplate jdbc) {
    this.service = service;
    this.jdbc = jdbc;
  }

  @GetMapping("/rules")
  public Map<String, Object> listRules(@RequestHeader("X-Corporate-Id") String corporateId) {
    List<Map<String, Object>> rules = jdbc.queryForList(
        "SELECT id, name, rule_type, source_account_id, target_account_id, threshold_amount, currency, frequency, cutoff_window, status, last_executed_at "
            + "FROM cib_liquidity.sweep_rules WHERE corporate_id = ?::uuid ORDER BY created_at DESC",
        corporateId);
    return Map.of("rules", rules);
  }

  @PostMapping("/rules")
  public Map<String, Object> createRule(
      @RequestHeader("X-Corporate-Id") String corporateId,
      @RequestHeader(value = "X-Actor-Id", defaultValue = "usr-maker-1") String actorId,
      @RequestBody Map<String, Object> body) {
    String id = "swr-" + UUID.randomUUID().toString().substring(0, 8);
    return service.createSweepRule(new LiquidityDomainService.CreateSweepRuleCommand(
        id,
        UUID.fromString(corporateId),
        String.valueOf(body.getOrDefault("name", "Automated Concentration Sweep")),
        String.valueOf(body.getOrDefault("ruleType", "TARGET_THRESHOLD")),
        String.valueOf(body.get("sourceAccountId")),
        String.valueOf(body.get("targetAccountId")),
        new BigDecimal(String.valueOf(body.getOrDefault("thresholdAmount", "0"))),
        String.valueOf(body.getOrDefault("currency", "AED")),
        String.valueOf(body.getOrDefault("frequency", "END_OF_DAY")),
        String.valueOf(body.getOrDefault("cutoffWindow", "17:00 GST")),
        actorId));
  }

  @PostMapping("/sweeps")
  public Map<String, Object> submitSweep(
      @RequestHeader("X-Corporate-Id") String corporateId,
      @RequestHeader(value = "X-Actor-Id", defaultValue = "usr-maker-1") String actorId,
      @RequestBody Map<String, Object> body) {
    String id = "swp-" + UUID.randomUUID().toString().substring(0, 8);
    return service.submitSweepExecution(new LiquidityDomainService.ExecuteSweepCommand(
        id,
        UUID.fromString(corporateId),
        body.get("ruleId") == null ? null : String.valueOf(body.get("ruleId")),
        String.valueOf(body.get("sourceAccountId")),
        String.valueOf(body.get("targetAccountId")),
        new BigDecimal(String.valueOf(body.get("sourceAmount"))),
        String.valueOf(body.getOrDefault("sourceCurrency", "AED")),
        new BigDecimal(String.valueOf(body.getOrDefault("targetAmount", body.get("sourceAmount")))),
        String.valueOf(body.getOrDefault("targetCurrency", "AED")),
        new BigDecimal(String.valueOf(body.getOrDefault("fxRateApplied", "1.0"))),
        Integer.parseInt(String.valueOf(body.getOrDefault("fxSpreadBps", "0"))),
        Boolean.parseBoolean(String.valueOf(body.getOrDefault("aiRecommended", "false"))),
        Boolean.parseBoolean(String.valueOf(body.getOrDefault("intercompanyTracked", "false"))),
        String.valueOf(body.getOrDefault("rationale", "Treasury concentration sweep")),
        actorId));
  }

  @PostMapping("/fx/deals")
  public Map<String, Object> bookFxDeal(
      @RequestHeader("X-Corporate-Id") String corporateId,
      @RequestHeader(value = "X-Actor-Id", defaultValue = "usr-maker-1") String actorId,
      @RequestBody Map<String, Object> body) {
    String id = "fxd-" + UUID.randomUUID().toString().substring(0, 8);
    return service.bookFxConversionDeal(new LiquidityDomainService.BookFxDealCommand(
        id,
        UUID.fromString(corporateId),
        String.valueOf(body.getOrDefault("dealType", "SPOT")),
        String.valueOf(body.get("sourceAccountId")),
        String.valueOf(body.get("targetAccountId")),
        new BigDecimal(String.valueOf(body.get("sellAmount"))),
        String.valueOf(body.get("sellCurrency")),
        new BigDecimal(String.valueOf(body.get("buyAmount"))),
        String.valueOf(body.get("buyCurrency")),
        new BigDecimal(String.valueOf(body.get("lockedRate"))),
        Integer.parseInt(String.valueOf(body.getOrDefault("spreadBps", "5"))),
        LocalDate.parse(String.valueOf(body.getOrDefault("valueDate", LocalDate.now().toString()))),
        actorId));
  }

  @PostMapping("/notional-pools/{id}/simulate")
  public Map<String, Object> simulatePool(
      @PathVariable("id") String poolId,
      @RequestBody Map<String, Object> body) {
    @SuppressWarnings("unchecked")
    List<Number> rawBalances = (List<Number>) body.getOrDefault("balances", List.of());
    List<BigDecimal> balances = rawBalances.stream().map(n -> new BigDecimal(n.toString())).toList();
    return service.simulateNotionalPool(
        poolId,
        String.valueOf(body.getOrDefault("baseCurrency", "USD")),
        Integer.parseInt(String.valueOf(body.getOrDefault("creditRateBps", "325"))),
        Integer.parseInt(String.valueOf(body.getOrDefault("debitRateBps", "675"))),
        balances);
  }
}
