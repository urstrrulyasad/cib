package com.cib.accounts;

import com.cib.approval.starter.annotation.RequiresApproval;
import com.cib.approval.starter.crypto.CanonicalPayloadHasher;
import com.cib.approval.starter.spi.ApprovalDecisionEvent;
import com.cib.approval.starter.spi.ApprovalDecisionHandler;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
public class AccountLedgerService implements ApprovalDecisionHandler {

  private static final DateTimeFormatter ISO_DATE = DateTimeFormatter.ISO_INSTANT;
  private static final DateTimeFormatter MT940_DATE =
      DateTimeFormatter.ofPattern("yyMMdd").withZone(ZoneOffset.UTC);

  private final JdbcTemplate jdbc;
  private final CanonicalPayloadHasher hasher;

  public AccountLedgerService(JdbcTemplate jdbc, CanonicalPayloadHasher hasher) {
    this.jdbc = jdbc;
    this.hasher = hasher;
  }

  public record CreateVamCommand(
      String id,
      UUID corporateId,
      String masterAccountId,
      String parentVirtualId,
      String name,
      String businessUnit,
      String autoReconcileTag,
      BigDecimal amount,
      String currency) {}

  public record CloseVamCommand(
      String id,
      UUID corporateId,
      BigDecimal amount,
      String currency) {}

  public record ReserveFundsCommand(
      UUID corporateId,
      String idempotencyKey,
      String accountId,
      String virtualAccountId,
      BigDecimal amount,
      String currency) {}

  @Override
  public String supportedDomain() {
    return "VAM_STRUCTURE";
  }

  @Override
  public String loadLocalPayloadHash(String corporateId, String entityId) {
    List<String> rows = jdbc.queryForList(
        "SELECT payload_hash FROM cib_accounts.virtual_accounts WHERE corporate_id = ?::uuid AND id = ?",
        String.class, corporateId, entityId);
    return rows.isEmpty() ? null : rows.getFirst();
  }

  @Override
  @Transactional
  public void onApproved(ApprovalDecisionEvent event) {
    if ("CLOSE_VAM".equals(event.action())) {
      jdbc.update(
          "UPDATE cib_accounts.virtual_accounts SET status = 'CLOSED', allocated_balance = 0, version = version + 1 "
              + "WHERE corporate_id = ? AND id = ?",
          event.corporateId(), event.entityId());
      return;
    }
    jdbc.update(
        "UPDATE cib_accounts.virtual_accounts SET status = 'ACTIVE', version = version + 1 "
            + "WHERE corporate_id = ? AND id = ? AND status = 'PENDING_APPROVAL'",
        event.corporateId(), event.entityId());
  }

  @Override
  @Transactional
  public void onRejected(ApprovalDecisionEvent event) {
    if ("CLOSE_VAM".equals(event.action())) {
      jdbc.update(
          "UPDATE cib_accounts.virtual_accounts SET status = 'ACTIVE', version = version + 1 "
              + "WHERE corporate_id = ? AND id = ? AND status = 'CLOSE_PENDING'",
          event.corporateId(), event.entityId());
      return;
    }
    jdbc.update(
        "UPDATE cib_accounts.virtual_accounts SET status = 'CLOSED', version = version + 1 "
            + "WHERE corporate_id = ? AND id = ? AND status = 'PENDING_APPROVAL'",
        event.corporateId(), event.entityId());
  }

  @Transactional
  @RequiresApproval(domain = "VAM_STRUCTURE", action = "ACTIVATE_VAM")
  public Map<String, Object> provisionFundedVam(CreateVamCommand cmd) {
    return insertVamWithInvariant(cmd, "PENDING_APPROVAL");
  }

  @Transactional
  public Map<String, Object> provisionZeroBalanceVam(CreateVamCommand cmd) {
    return insertVamWithInvariant(cmd, "ACTIVE");
  }

  @Transactional
  @RequiresApproval(domain = "VAM_STRUCTURE", action = "CLOSE_VAM")
  public Map<String, Object> requestCloseFundedVam(CloseVamCommand cmd) {
    int updated = jdbc.update(
        "UPDATE cib_accounts.virtual_accounts SET status = 'CLOSE_PENDING', version = version + 1 "
            + "WHERE corporate_id = ? AND id = ? AND status = 'ACTIVE'",
        cmd.corporateId(), cmd.id());
    if (updated == 0) {
      throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Active virtual account not found");
    }
    return Map.of("id", cmd.id(), "status", "CLOSE_PENDING");
  }

  private Map<String, Object> insertVamWithInvariant(CreateVamCommand cmd, String status) {
    List<Map<String, Object>> masters = jdbc.queryForList(
        "SELECT id, currency, country, available_balance FROM cib_accounts.physical_accounts "
            + "WHERE id = ? AND corporate_id = ? FOR UPDATE",
        cmd.masterAccountId(), cmd.corporateId());
    if (masters.isEmpty()) {
      throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Master physical account not found");
    }
    Map<String, Object> master = masters.getFirst();
    BigDecimal available = (BigDecimal) master.get("available_balance");

    BigDecimal allocatedSoFar = jdbc.queryForObject(
        "SELECT COALESCE(SUM(allocated_balance), 0) FROM cib_accounts.virtual_accounts "
            + "WHERE master_account_id = ? AND status IN ('ACTIVE', 'PENDING_APPROVAL')",
        BigDecimal.class, cmd.masterAccountId());
    if (allocatedSoFar == null) allocatedSoFar = BigDecimal.ZERO;

    if (allocatedSoFar.add(cmd.amount()).compareTo(available) > 0) {
      throw new ResponseStatusException(
          HttpStatus.CONFLICT,
          "Virtual account allocation invariant breached: total VAM allocations cannot exceed master available liquidity");
    }

    String virtualIban = master.get("country") + "91CIBV" + Math.abs(cmd.id().hashCode() % 100000000);
    String payloadHash = hasher.sha256Hex(cmd);
    jdbc.update(
        "INSERT INTO cib_accounts.virtual_accounts "
            + "(id, corporate_id, master_account_id, parent_virtual_id, virtual_iban, name, business_unit, "
            + "currency, allocated_balance, auto_reconcile_tag, status, payload_hash) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        cmd.id(), cmd.corporateId(), cmd.masterAccountId(), cmd.parentVirtualId(), virtualIban,
        cmd.name(), cmd.businessUnit(), String.valueOf(master.get("currency")),
        cmd.amount(), cmd.autoReconcileTag(), status, payloadHash);

    return Map.of("id", cmd.id(), "virtualIban", virtualIban, "status", status);
  }

  /**
   * REQ-P5-004: Atomic hold placement serialized via SELECT ... FOR UPDATE.
   */
  @Transactional
  public Map<String, Object> reserveAtomicHold(ReserveFundsCommand cmd) {
    List<Map<String, Object>> existing = jdbc.queryForList(
        "SELECT id, status FROM cib_accounts.account_reservations WHERE corporate_id = ? AND idempotency_key = ?",
        cmd.corporateId(), cmd.idempotencyKey());
    if (!existing.isEmpty()) {
      return existing.getFirst();
    }

    List<Map<String, Object>> rows = jdbc.queryForList(
        "SELECT id, available_balance, hold_amount, version FROM cib_accounts.physical_accounts "
            + "WHERE id = ? AND corporate_id = ? FOR UPDATE",
        cmd.accountId(), cmd.corporateId());
    if (rows.isEmpty()) {
      throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Account not found");
    }
    BigDecimal available = (BigDecimal) rows.getFirst().get("available_balance");
    if (available.compareTo(cmd.amount()) < 0) {
      throw new ResponseStatusException(HttpStatus.CONFLICT, "Insufficient available liquidity for atomic hold");
    }

    if (cmd.virtualAccountId() != null) {
      BigDecimal vamBal = jdbc.queryForObject(
          "SELECT allocated_balance FROM cib_accounts.virtual_accounts "
              + "WHERE id = ? AND corporate_id = ? AND status = 'ACTIVE' FOR UPDATE",
          BigDecimal.class, cmd.virtualAccountId(), cmd.corporateId());
      if (vamBal == null || vamBal.compareTo(cmd.amount()) < 0) {
        throw new ResponseStatusException(HttpStatus.CONFLICT, "Insufficient allocated virtual IBAN balance");
      }
      jdbc.update(
          "UPDATE cib_accounts.virtual_accounts SET allocated_balance = allocated_balance - ?, version = version + 1 WHERE id = ?",
          cmd.amount(), cmd.virtualAccountId());
    }

    jdbc.update(
        "UPDATE cib_accounts.physical_accounts SET available_balance = available_balance - ?, "
            + "hold_amount = hold_amount + ?, version = version + 1, updated_at = NOW() WHERE id = ?",
        cmd.amount(), cmd.amount(), cmd.accountId());

    UUID reservationId = UUID.randomUUID();
    jdbc.update(
        "INSERT INTO cib_accounts.account_reservations "
            + "(id, corporate_id, idempotency_key, account_id, virtual_account_id, amount, currency, status) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, 'HELD')",
        reservationId, cmd.corporateId(), cmd.idempotencyKey(), cmd.accountId(),
        cmd.virtualAccountId(), cmd.amount(), cmd.currency());

    return Map.of("reservationId", reservationId.toString(), "status", "HELD");
  }

  /**
   * REQ-P5-003: Incoming VAM credit auto-attribution and open invoice reconciliation.
   */
  @Transactional
  public Map<String, Object> postReceivableCredit(
      UUID corporateId,
      String virtualAccountId,
      BigDecimal amount,
      String reference,
      String description) {
    List<Map<String, Object>> vams = jdbc.queryForList(
        "SELECT id, master_account_id, currency, allocated_balance FROM cib_accounts.virtual_accounts "
            + "WHERE id = ? AND corporate_id = ? AND status = 'ACTIVE' FOR UPDATE",
        virtualAccountId, corporateId);
    if (vams.isEmpty()) {
      throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Active virtual IBAN not found");
    }
    Map<String, Object> vam = vams.getFirst();
    String masterId = String.valueOf(vam.get("master_account_id"));
    String currency = String.valueOf(vam.get("currency"));

    BigDecimal newLedger = jdbc.queryForObject(
        "UPDATE cib_accounts.physical_accounts SET ledger_balance = ledger_balance + ?, "
            + "available_balance = available_balance + ?, version = version + 1, updated_at = NOW() "
            + "WHERE id = ? RETURNING ledger_balance",
        BigDecimal.class, amount, amount, masterId);

    jdbc.update(
        "UPDATE cib_accounts.virtual_accounts SET allocated_balance = allocated_balance + ?, version = version + 1 WHERE id = ?",
        amount, virtualAccountId);

    UUID entryId = UUID.randomUUID();
    jdbc.update(
        "INSERT INTO cib_accounts.ledger_entries "
            + "(id, entry_group_id, corporate_id, account_id, virtual_account_id, direction, amount, currency, balance_after, reference, description) "
            + "VALUES (?, ?, ?, ?, ?, 'CREDIT', ?, ?, ?, ?, ?)",
        entryId, UUID.randomUUID(), corporateId, masterId, virtualAccountId, amount, currency,
        newLedger != null ? newLedger : amount, reference, description);

    int reconciled = jdbc.update(
        "UPDATE cib_accounts.receivable_invoices SET paid_amount = paid_amount + ?, "
            + "status = CASE WHEN paid_amount + ? >= expected_amount THEN 'RECONCILED' ELSE 'PARTIAL' END, "
            + "matched_entry_id = ?, reconciled_at = NOW() "
            + "WHERE corporate_id = ? AND virtual_account_id = ? AND invoice_number = ? AND status <> 'RECONCILED'",
        amount, amount, entryId, corporateId, virtualAccountId, reference);

    return Map.of("entryId", entryId.toString(), "reconciledInvoices", reconciled);
  }

  /**
   * REQ-P5-005: ISO 20022 camt.053 & SWIFT MT940 structured account statements.
   */
  public String formatCamt053Xml(Map<String, Object> account, List<Map<String, Object>> entries) {
    StringBuilder sb = new StringBuilder();
    sb.append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    sb.append("<Document xmlns=\"urn:iso:std:iso:20022:tech:xsd:camt.053.001.08\">\n  <BkToCstmrStmt>\n");
    sb.append("    <GrpHdr><MsgId>CIB-").append(UUID.randomUUID().toString().substring(0, 8))
        .append("</MsgId><CreDtTm>").append(ISO_DATE.format(Instant.now())).append("</CreDtTm></GrpHdr>\n");
    sb.append("    <Stmt>\n      <Id>STMT-").append(escapeXml(account.get("id"))).append("</Id>\n");
    sb.append("      <Acct><Id><IBAN>").append(escapeXml(account.get("iban")))
        .append("</IBAN></Id><Ccy>").append(escapeXml(account.get("currency"))).append("</Ccy></Acct>\n");
    for (Map<String, Object> e : entries) {
      String cdtDbt = "CREDIT".equals(String.valueOf(e.get("direction"))) ? "CRDT" : "DBIT";
      sb.append("      <Ntry><Amt Ccy=\"").append(escapeXml(e.get("currency"))).append("\">")
          .append(escapeXml(e.get("amount"))).append("</Amt><CdtDbtInd>").append(cdtDbt)
          .append("</CdtDbtInd><NtryRef>").append(escapeXml(e.get("reference")))
          .append("</NtryRef><AddtlNtryInf>").append(escapeXml(e.get("description")))
          .append("</AddtlNtryInf></Ntry>\n");
    }
    sb.append("    </Stmt>\n  </BkToCstmrStmt>\n</Document>");
    return sb.toString();
  }

  public String formatMt940(Map<String, Object> account, List<Map<String, Object>> entries) {
    String ccy = String.valueOf(account.get("currency"));
    StringBuilder sb = new StringBuilder();
    sb.append(":20:CIBMT940").append(MT940_DATE.format(Instant.now())).append("\n");
    sb.append(":25:").append(account.get("iban")).append("\n");
    sb.append(":28C:00001/001\n");
    for (Map<String, Object> e : entries) {
      String dir = "CREDIT".equals(String.valueOf(e.get("direction"))) ? "C" : "D";
      Instant ts = e.get("created_at") instanceof Timestamp t ? t.toInstant() : Instant.now();
      sb.append(":61:").append(MT940_DATE.format(ts)).append(dir).append(e.get("amount"))
          .append("NTRF").append(e.get("reference")).append("\n");
      sb.append(":86:").append(e.get("description")).append("\n");
    }
    sb.append(":62F:C").append(MT940_DATE.format(Instant.now())).append(ccy)
        .append(account.get("ledger_balance")).append("\n-");
    return sb.toString();
  }

  private static String escapeXml(Object raw) {
    String s = raw == null ? "" : String.valueOf(raw);
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        .replace("\"", "&quot;").replace("'", "&apos;");
  }
}
