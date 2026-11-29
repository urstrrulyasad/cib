package com.cib.liquidity;

import com.cib.approval.starter.annotation.RequiresApproval;
import com.cib.approval.starter.crypto.CanonicalPayloadHasher;
import com.cib.approval.starter.spi.ApprovalDecisionEvent;
import com.cib.approval.starter.spi.ApprovalDecisionHandler;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
public class LiquidityDomainService implements ApprovalDecisionHandler {

  private final JdbcTemplate jdbc;
  private final CanonicalPayloadHasher hasher;

  public LiquidityDomainService(JdbcTemplate jdbc, CanonicalPayloadHasher hasher) {
    this.jdbc = jdbc;
    this.hasher = hasher;
  }

  public record CreateSweepRuleCommand(
      String id,
      UUID corporateId,
      String name,
      String ruleType,
      String sourceAccountId,
      String targetAccountId,
      BigDecimal thresholdAmount,
      String currency,
      String frequency,
      String cutoffWindow,
      String makerId) {}

  public record ExecuteSweepCommand(
      String id,
      UUID corporateId,
      String ruleId,
      String sourceAccountId,
      String targetAccountId,
      BigDecimal sourceAmount,
      String sourceCurrency,
      BigDecimal targetAmount,
      String targetCurrency,
      BigDecimal fxRateApplied,
      int fxSpreadBps,
      boolean aiRecommended,
      boolean intercompanyTracked,
      String rationale,
      String makerId) {}

  public record BookFxDealCommand(
      String id,
      UUID corporateId,
      String dealType,
      String sourceAccountId,
      String targetAccountId,
      BigDecimal sellAmount,
      String sellCurrency,
      BigDecimal buyAmount,
      String buyCurrency,
      BigDecimal lockedRate,
      int spreadBps,
      LocalDate valueDate,
      String makerId) {}

  @Override
  public String supportedDomain() {
    return "LIQUIDITY_SWEEP";
  }

  @Override
  public String loadLocalPayloadHash(String corporateId, String entityId) {
    List<String> execRows = jdbc.queryForList(
        "SELECT payload_hash FROM cib_liquidity.sweep_executions WHERE corporate_id = ?::uuid AND id = ?",
        String.class, corporateId, entityId);
    if (!execRows.isEmpty()) return execRows.getFirst();

    List<String> ruleRows = jdbc.queryForList(
        "SELECT payload_hash FROM cib_liquidity.sweep_rules WHERE corporate_id = ?::uuid AND id = ?",
        String.class, corporateId, entityId);
    if (!ruleRows.isEmpty()) return ruleRows.getFirst();

    List<String> fxRows = jdbc.queryForList(
        "SELECT payload_hash FROM cib_liquidity.fx_conversion_deals WHERE corporate_id = ?::uuid AND id = ?",
        String.class, corporateId, entityId);
    return fxRows.isEmpty() ? null : fxRows.getFirst();
  }

  @Override
  @Transactional
  public void onApproved(ApprovalDecisionEvent event) {
    if ("CREATE_SWEEP_RULE".equals(event.action())) {
      jdbc.update(
          "UPDATE cib_liquidity.sweep_rules SET status = 'ACTIVE', version = version + 1, updated_at = now() "
              + "WHERE corporate_id = ?::uuid AND id = ?",
          event.corporateId(), event.entityId());
      return;
    }
    if ("EXECUTE_FX_DEAL".equals(event.action())) {
      jdbc.update(
          "UPDATE cib_liquidity.fx_conversion_deals SET status = 'EXECUTED' "
              + "WHERE corporate_id = ?::uuid AND id = ?",
          event.corporateId(), event.entityId());
      return;
    }

    int updated = jdbc.update(
        "UPDATE cib_liquidity.sweep_executions SET status = 'EXECUTED' "
            + "WHERE corporate_id = ?::uuid AND id = ? AND status = 'PENDING_APPROVAL'",
        event.corporateId(), event.entityId());
    if (updated > 0) {
      Map<String, Object> row = jdbc.queryForMap(
          "SELECT rule_id, source_account_id, target_account_id, source_amount, source_currency, intercompany_tracked "
              + "FROM cib_liquidity.sweep_executions WHERE id = ?",
          event.entityId());
      if (row.get("rule_id") != null) {
        jdbc.update(
            "UPDATE cib_liquidity.sweep_rules SET last_executed_at = now(), updated_at = now() WHERE id = ?",
            row.get("rule_id"));
      }
      if (Boolean.TRUE.equals(row.get("intercompany_tracked"))) {
        jdbc.update(
            "INSERT INTO cib_liquidity.intercompany_loans "
                + "(id, corporate_id, sweep_execution_id, lender_account_id, borrower_account_id, principal_amount, currency, interest_rate_bps, status) "
                + "VALUES (?, ?::uuid, ?, ?, ?, ?, ?, 425, 'OPEN')",
            "icl-" + UUID.randomUUID().toString().substring(0, 8),
            event.corporateId(),
            event.entityId(),
            row.get("source_account_id"),
            row.get("target_account_id"),
            row.get("source_amount"),
            row.get("source_currency"));
      }
    }
  }

  @Override
  @Transactional
  public void onRejected(ApprovalDecisionEvent event) {
    if ("CREATE_SWEEP_RULE".equals(event.action())) {
      jdbc.update(
          "UPDATE cib_liquidity.sweep_rules SET status = 'REJECTED', version = version + 1, updated_at = now() "
              + "WHERE corporate_id = ?::uuid AND id = ?",
          event.corporateId(), event.entityId());
      return;
    }
    if ("EXECUTE_FX_DEAL".equals(event.action())) {
      jdbc.update(
          "UPDATE cib_liquidity.fx_conversion_deals SET status = 'REJECTED' "
              + "WHERE corporate_id = ?::uuid AND id = ?",
          event.corporateId(), event.entityId());
      return;
    }
    jdbc.update(
        "UPDATE cib_liquidity.sweep_executions SET status = 'REJECTED' "
            + "WHERE corporate_id = ?::uuid AND id = ? AND status = 'PENDING_APPROVAL'",
        event.corporateId(), event.entityId());
  }

  @Transactional
  @RequiresApproval(domain = "LIQUIDITY_SWEEP", action = "CREATE_SWEEP_RULE")
  public Map<String, Object> createSweepRule(CreateSweepRuleCommand cmd) {
    if (cmd.sourceAccountId().equals(cmd.targetAccountId())) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Source and target accounts must be distinct");
    }
    BigDecimal floor = "ZERO_BALANCE".equals(cmd.ruleType())
        ? BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP)
        : cmd.thresholdAmount().max(BigDecimal.ZERO).setScale(2, RoundingMode.HALF_UP);

    String payloadHash = hasher.sha256(Map.of(
        "id", cmd.id(),
        "corporateId", cmd.corporateId().toString(),
        "ruleType", cmd.ruleType(),
        "sourceAccountId", cmd.sourceAccountId(),
        "targetAccountId", cmd.targetAccountId(),
        "thresholdAmount", floor.toPlainString()));

    jdbc.update(
        "INSERT INTO cib_liquidity.sweep_rules "
            + "(id, corporate_id, name, rule_type, source_account_id, target_account_id, threshold_amount, currency, frequency, cutoff_window, status, payload_hash, maker_id) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)",
        cmd.id(), cmd.corporateId(), cmd.name().trim(), cmd.ruleType(),
        cmd.sourceAccountId(), cmd.targetAccountId(), floor, cmd.currency(),
        cmd.frequency(), cmd.cutoffWindow(), payloadHash, cmd.makerId());

    return Map.of("id", cmd.id(), "status", "PENDING_APPROVAL", "thresholdAmount", floor, "payloadHash", payloadHash);
  }

  @Transactional
  @RequiresApproval(domain = "LIQUIDITY_SWEEP", action = "EXECUTE_SWEEP")
  public Map<String, Object> submitSweepExecution(ExecuteSweepCommand cmd) {
    if (cmd.sourceAmount().compareTo(BigDecimal.ZERO) <= 0) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Positive surplus required for sweep execution");
    }
    String payloadHash = hasher.sha256(Map.of(
        "id", cmd.id(),
        "corporateId", cmd.corporateId().toString(),
        "ruleId", cmd.ruleId() == null ? "" : cmd.ruleId(),
        "sourceAccountId", cmd.sourceAccountId(),
        "targetAccountId", cmd.targetAccountId(),
        "sourceAmount", cmd.sourceAmount().setScale(2, RoundingMode.HALF_UP).toPlainString(),
        "fxRateApplied", cmd.fxRateApplied().setScale(6, RoundingMode.HALF_UP).toPlainString()));

    jdbc.update(
        "INSERT INTO cib_liquidity.sweep_executions "
            + "(id, corporate_id, rule_id, source_account_id, target_account_id, source_amount, source_currency, target_amount, target_currency, fx_rate_applied, fx_spread_bps, ai_recommended, intercompany_tracked, rationale, status, payload_hash, maker_id) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)",
        cmd.id(), cmd.corporateId(), cmd.ruleId(), cmd.sourceAccountId(), cmd.targetAccountId(),
        cmd.sourceAmount(), cmd.sourceCurrency(), cmd.targetAmount(), cmd.targetCurrency(),
        cmd.fxRateApplied(), cmd.fxSpreadBps(), cmd.aiRecommended(), cmd.intercompanyTracked(),
        cmd.rationale(), payloadHash, cmd.makerId());

    return Map.of("id", cmd.id(), "status", "PENDING_APPROVAL", "payloadHash", payloadHash);
  }

  @Transactional
  @RequiresApproval(domain = "LIQUIDITY_SWEEP", action = "EXECUTE_FX_DEAL")
  public Map<String, Object> bookFxConversionDeal(BookFxDealCommand cmd) {
    String payloadHash = hasher.sha256(Map.of(
        "id", cmd.id(),
        "corporateId", cmd.corporateId().toString(),
        "dealType", cmd.dealType(),
        "sellAmount", cmd.sellAmount().setScale(2, RoundingMode.HALF_UP).toPlainString(),
        "buyAmount", cmd.buyAmount().setScale(2, RoundingMode.HALF_UP).toPlainString(),
        "lockedRate", cmd.lockedRate().setScale(6, RoundingMode.HALF_UP).toPlainString()));

    jdbc.update(
        "INSERT INTO cib_liquidity.fx_conversion_deals "
            + "(id, corporate_id, deal_type, source_account_id, target_account_id, sell_amount, sell_currency, buy_amount, buy_currency, locked_rate, spread_bps, value_date, status, payload_hash, maker_id) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)",
        cmd.id(), cmd.corporateId(), cmd.dealType(), cmd.sourceAccountId(), cmd.targetAccountId(),
        cmd.sellAmount(), cmd.sellCurrency(), cmd.buyAmount(), cmd.buyCurrency(),
        cmd.lockedRate(), cmd.spreadBps(), cmd.valueDate(), payloadHash, cmd.makerId());

    return Map.of("id", cmd.id(), "status", "PENDING_APPROVAL", "payloadHash", payloadHash);
  }

  public Map<String, Object> simulateNotionalPool(
      String poolId,
      String baseCurrency,
      int creditRateBps,
      int debitRateBps,
      List<BigDecimal> participantBaseBalances) {
    BigDecimal grossPositive = BigDecimal.ZERO;
    BigDecimal grossNegative = BigDecimal.ZERO;
    for (BigDecimal bal : participantBaseBalances) {
      if (bal.compareTo(BigDecimal.ZERO) >= 0) {
        grossPositive = grossPositive.add(bal);
      } else {
        grossNegative = grossNegative.add(bal.abs());
      }
    }
    BigDecimal netPoolBalance = grossPositive.subtract(grossNegative).setScale(2, RoundingMode.HALF_UP);
    BigDecimal matchedOffset = grossPositive.min(grossNegative).setScale(2, RoundingMode.HALF_UP);
    BigDecimal spreadSavedBps = BigDecimal.valueOf(Math.max(0, debitRateBps - creditRateBps));
    BigDecimal annualSavings = matchedOffset
        .multiply(spreadSavedBps)
        .divide(BigDecimal.valueOf(10_000), 2, RoundingMode.HALF_UP);

    return Map.of(
        "poolId", poolId,
        "baseCurrency", baseCurrency,
        "grossPositive", grossPositive.setScale(2, RoundingMode.HALF_UP),
        "grossNegative", grossNegative.setScale(2, RoundingMode.HALF_UP),
        "netPoolPosition", netPoolBalance,
        "matchedOffsetBalance", matchedOffset,
        "annualInterestSavings", annualSavings);
  }
}
