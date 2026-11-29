package com.cib.trade;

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
import org.springframework.context.annotation.Bean;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
public class TradeFinanceDomainService {

  private final JdbcTemplate jdbc;
  private final CanonicalPayloadHasher hasher;

  public TradeFinanceDomainService(JdbcTemplate jdbc, CanonicalPayloadHasher hasher) {
    this.jdbc = jdbc;
    this.hasher = hasher;
  }

  public record IssueInstrumentCommand(
      String id,
      UUID corporateId,
      String instrumentType,
      String subType,
      String lcDirection,
      String referenceCode,
      String beneficiaryName,
      String advisingBank,
      BigDecimal amount,
      String currency,
      BigDecimal amountUsdEq,
      String incoterms,
      LocalDate expiryDate,
      String goodsSummary,
      String marginAccountId,
      BigDecimal marginPct,
      String makerId) {}

  public record AmendInstrumentCommand(
      String amendmentId,
      UUID corporateId,
      String instrumentId,
      BigDecimal proposedAmount,
      LocalDate proposedExpiryDate,
      String proposedIncoterms,
      String proposedGoodsSummary,
      String reason,
      String makerId) {}

  public record LodgeClaimCommand(
      String claimId,
      UUID corporateId,
      String instrumentId,
      String claimReference,
      BigDecimal claimAmount,
      String currency,
      String claimantNote,
      String makerId) {}

  @Bean
  public ApprovalDecisionHandler lcApprovalHandler() {
    return new ApprovalDecisionHandler() {
      @Override
      public String supportedDomain() {
        return "TRADE_LC";
      }

      @Override
      public String loadLocalPayloadHash(String corporateId, String entityId) {
        return loadPayloadHash(corporateId, entityId);
      }

      @Override
      public void onApproved(ApprovalDecisionEvent event) {
        handleApproved(event);
      }

      @Override
      public void onRejected(ApprovalDecisionEvent event) {
        handleRejected(event);
      }
    };
  }

  @Bean
  public ApprovalDecisionHandler bgApprovalHandler() {
    return new ApprovalDecisionHandler() {
      @Override
      public String supportedDomain() {
        return "TRADE_BG";
      }

      @Override
      public String loadLocalPayloadHash(String corporateId, String entityId) {
        return loadPayloadHash(corporateId, entityId);
      }

      @Override
      public void onApproved(ApprovalDecisionEvent event) {
        handleApproved(event);
      }

      @Override
      public void onRejected(ApprovalDecisionEvent event) {
        handleRejected(event);
      }
    };
  }

  public String loadPayloadHash(String corporateId, String entityId) {
    List<String> rows = jdbc.queryForList(
        "SELECT payload_hash FROM cib_trade.trade_instruments WHERE corporate_id = ?::uuid AND id = ?",
        String.class, corporateId, entityId);
    if (!rows.isEmpty()) return rows.getFirst();

    List<String> amendRows = jdbc.queryForList(
        "SELECT payload_hash FROM cib_trade.trade_amendments WHERE corporate_id = ?::uuid AND id = ?",
        String.class, corporateId, entityId);
    if (!amendRows.isEmpty()) return amendRows.getFirst();

    List<String> claimRows = jdbc.queryForList(
        "SELECT payload_hash FROM cib_trade.trade_claims WHERE corporate_id = ?::uuid AND id = ?",
        String.class, corporateId, entityId);
    return claimRows.isEmpty() ? null : claimRows.getFirst();
  }

  @Transactional
  public void handleApproved(ApprovalDecisionEvent event) {
    if (event.action().startsWith("AMEND_")) {
      Map<String, Object> amend = jdbc.queryForMap(
          "SELECT instrument_id, proposed_amount, proposed_expiry_date, proposed_incoterms, proposed_goods_summary "
              + "FROM cib_trade.trade_amendments WHERE corporate_id = ?::uuid AND id = ?",
          event.corporateId(), event.entityId());
      jdbc.update(
          "UPDATE cib_trade.trade_instruments SET amount = ?, expiry_date = ?, incoterms = ?, goods_summary = ?, version = version + 1, updated_at = now() "
              + "WHERE corporate_id = ?::uuid AND id = ?",
          amend.get("proposed_amount"), amend.get("proposed_expiry_date"),
          amend.get("proposed_incoterms"), amend.get("proposed_goods_summary"),
          event.corporateId(), amend.get("instrument_id"));
      jdbc.update(
          "UPDATE cib_trade.trade_amendments SET status = 'APPLIED' WHERE corporate_id = ?::uuid AND id = ?",
          event.corporateId(), event.entityId());
      return;
    }

    if ("SETTLE_TRADE_CLAIM".equals(event.action())) {
      jdbc.update(
          "UPDATE cib_trade.trade_claims SET status = 'SETTLED' WHERE corporate_id = ?::uuid AND id = ?",
          event.corporateId(), event.entityId());
      return;
    }

    jdbc.update(
        "UPDATE cib_trade.trade_instruments SET status = 'ISSUED', version = version + 1, updated_at = now() "
            + "WHERE corporate_id = ?::uuid AND id = ? AND status = 'PENDING_APPROVAL'",
        event.corporateId(), event.entityId());
  }

  @Transactional
  public void handleRejected(ApprovalDecisionEvent event) {
    if (event.action().startsWith("AMEND_")) {
      jdbc.update(
          "UPDATE cib_trade.trade_amendments SET status = 'REJECTED' WHERE corporate_id = ?::uuid AND id = ?",
          event.corporateId(), event.entityId());
      return;
    }
    if ("SETTLE_TRADE_CLAIM".equals(event.action())) {
      jdbc.update(
          "UPDATE cib_trade.trade_claims SET status = 'REJECTED' WHERE corporate_id = ?::uuid AND id = ?",
          event.corporateId(), event.entityId());
      return;
    }
    jdbc.update(
        "UPDATE cib_trade.trade_instruments SET status = 'REJECTED', margin_hold_amount = 0, version = version + 1, updated_at = now() "
            + "WHERE corporate_id = ?::uuid AND id = ? AND status = 'PENDING_APPROVAL'",
        event.corporateId(), event.entityId());
  }

  @Transactional
  public Map<String, Object> createDraft(IssueInstrumentCommand cmd) {
    String payloadHash = computeInstrumentHash(cmd);
    jdbc.update(
        "INSERT INTO cib_trade.trade_instruments "
            + "(id, corporate_id, instrument_type, sub_type, lc_direction, reference_code, beneficiary_name, advising_bank, amount, currency, amount_usd_eq, incoterms, expiry_date, goods_summary, margin_account_id, margin_requirement_pct, margin_hold_amount, status, payload_hash, maker_id) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'DRAFT', ?, ?)",
        cmd.id(), cmd.corporateId(), cmd.instrumentType(), cmd.subType(), cmd.lcDirection(),
        cmd.referenceCode(), cmd.beneficiaryName(), cmd.advisingBank(), cmd.amount(),
        cmd.currency(), cmd.amountUsdEq(), cmd.incoterms(), cmd.expiryDate(), cmd.goodsSummary(),
        cmd.marginAccountId(), cmd.marginPct(), payloadHash, cmd.makerId());
    return Map.of("id", cmd.id(), "referenceCode", cmd.referenceCode(), "status", "DRAFT");
  }

  @Transactional
  @RequiresApproval(domain = "TRADE_LC", action = "ISSUE_LC")
  public Map<String, Object> submitForApproval(UUID corporateId, String instrumentId) {
    Map<String, Object> row = jdbc.queryForMap(
        "SELECT id, amount, amount_usd_eq, margin_requirement_pct, status FROM cib_trade.trade_instruments WHERE corporate_id = ?::uuid AND id = ?",
        corporateId.toString(), instrumentId);
    if (!"DRAFT".equals(row.get("status"))) {
      throw new ResponseStatusException(HttpStatus.CONFLICT, "Only DRAFT instruments can be submitted for approval");
    }
    BigDecimal limitUsd = jdbc.queryForObject(
        "SELECT total_limit_usd FROM cib_trade.trade_facilities WHERE corporate_id = ?::uuid",
        BigDecimal.class, corporateId.toString());
    BigDecimal utilizedUsd = jdbc.queryForObject(
        "SELECT COALESCE(SUM(amount_usd_eq), 0) FROM cib_trade.trade_instruments WHERE corporate_id = ?::uuid AND status IN ('PENDING_APPROVAL', 'ISSUED')",
        BigDecimal.class, corporateId.toString());
    BigDecimal requestedUsd = (BigDecimal) row.get("amount_usd_eq");
    if (limitUsd != null && utilizedUsd != null && utilizedUsd.add(requestedUsd).compareTo(limitUsd) > 0) {
      throw new ResponseStatusException(HttpStatus.CONFLICT, "Trade credit facility limit exceeded");
    }
    BigDecimal amount = (BigDecimal) row.get("amount");
    BigDecimal marginPct = (BigDecimal) row.get("margin_requirement_pct");
    BigDecimal marginHold = amount.multiply(marginPct).divide(BigDecimal.valueOf(100), 2, RoundingMode.HALF_UP);

    jdbc.update(
        "UPDATE cib_trade.trade_instruments SET status = 'PENDING_APPROVAL', margin_hold_amount = ?, version = version + 1, updated_at = now() "
            + "WHERE corporate_id = ?::uuid AND id = ?",
        marginHold, corporateId.toString(), instrumentId);
    return Map.of("id", instrumentId, "status", "PENDING_APPROVAL", "marginHoldAmount", marginHold);
  }

  @Transactional
  @RequiresApproval(domain = "TRADE_LC", action = "AMEND_LC")
  public Map<String, Object> proposeAmendment(AmendInstrumentCommand cmd) {
    String payloadHash = hasher.sha256(Map.of(
        "id", cmd.amendmentId(),
        "instrumentId", cmd.instrumentId(),
        "proposedAmount", cmd.proposedAmount().setScale(2, RoundingMode.HALF_UP).toPlainString(),
        "proposedExpiryDate", cmd.proposedExpiryDate().toString(),
        "proposedIncoterms", cmd.proposedIncoterms()));
    jdbc.update(
        "INSERT INTO cib_trade.trade_amendments "
            + "(id, corporate_id, instrument_id, proposed_amount, proposed_expiry_date, proposed_incoterms, proposed_goods_summary, reason, status, payload_hash, maker_id) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)",
        cmd.amendmentId(), cmd.corporateId(), cmd.instrumentId(), cmd.proposedAmount(),
        cmd.proposedExpiryDate(), cmd.proposedIncoterms(), cmd.proposedGoodsSummary(),
        cmd.reason(), payloadHash, cmd.makerId());
    return Map.of("id", cmd.amendmentId(), "status", "PENDING_APPROVAL", "payloadHash", payloadHash);
  }

  @Transactional
  @RequiresApproval(domain = "TRADE_BG", action = "SETTLE_TRADE_CLAIM")
  public Map<String, Object> lodgeClaim(LodgeClaimCommand cmd) {
    String payloadHash = hasher.sha256(Map.of(
        "id", cmd.claimId(),
        "instrumentId", cmd.instrumentId(),
        "claimReference", cmd.claimReference(),
        "claimAmount", cmd.claimAmount().setScale(2, RoundingMode.HALF_UP).toPlainString(),
        "currency", cmd.currency()));
    jdbc.update(
        "INSERT INTO cib_trade.trade_claims "
            + "(id, corporate_id, instrument_id, claim_reference, claim_amount, currency, claimant_note, status, payload_hash, maker_id) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)",
        cmd.claimId(), cmd.corporateId(), cmd.instrumentId(), cmd.claimReference(),
        cmd.claimAmount(), cmd.currency(), cmd.claimantNote(), payloadHash, cmd.makerId());
    return Map.of("id", cmd.claimId(), "status", "PENDING_APPROVAL", "payloadHash", payloadHash);
  }

  @Transactional
  public Map<String, Object> closeInstrument(UUID corporateId, String instrumentId, String terminalStatus) {
    if (!"EXPIRED".equals(terminalStatus) && !"SETTLED".equals(terminalStatus)) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Terminal status must be EXPIRED or SETTLED");
    }
    int updated = jdbc.update(
        "UPDATE cib_trade.trade_instruments SET status = ?, margin_hold_amount = 0, version = version + 1, updated_at = now() "
            + "WHERE corporate_id = ?::uuid AND id = ? AND status = 'ISSUED'",
        terminalStatus, corporateId.toString(), instrumentId);
    if (updated == 0) {
      throw new ResponseStatusException(HttpStatus.CONFLICT, "Instrument must be ISSUED to close or expire");
    }
    return Map.of("id", instrumentId, "status", terminalStatus, "marginHoldReleased", true);
  }

  private String computeInstrumentHash(IssueInstrumentCommand cmd) {
    return hasher.sha256(Map.of(
        "id", cmd.id(),
        "corporateId", cmd.corporateId().toString(),
        "instrumentType", cmd.instrumentType(),
        "referenceCode", cmd.referenceCode(),
        "beneficiaryName", cmd.beneficiaryName(),
        "amount", cmd.amount().setScale(2, RoundingMode.HALF_UP).toPlainString(),
        "currency", cmd.currency(),
        "expiryDate", cmd.expiryDate().toString()));
  }
}
