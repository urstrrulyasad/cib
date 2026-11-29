package com.cib.accounts;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/cib/v1/accounts")
public class AccountController {

  private final AccountLedgerService service;
  private final JdbcTemplate jdbc;

  public AccountController(AccountLedgerService service, JdbcTemplate jdbc) {
    this.service = service;
    this.jdbc = jdbc;
  }

  @GetMapping
  public List<Map<String, Object>> listAccounts(@RequestHeader("X-Corporate-ID") UUID corporateId) {
    return jdbc.queryForList(
        "SELECT id, account_number, iban, bic, name, bank_name, country, currency, account_type, "
            + "ledger_balance, available_balance, hold_amount, version "
            + "FROM cib_accounts.physical_accounts WHERE corporate_id = ? ORDER BY name",
        corporateId);
  }

  @PostMapping("/virtual")
  public Map<String, Object> createVirtual(
      @RequestHeader("X-Corporate-ID") UUID corporateId,
      @RequestBody AccountLedgerService.CreateVamCommand body) {
    AccountLedgerService.CreateVamCommand scoped = new AccountLedgerService.CreateVamCommand(
        body.id() != null ? body.id() : "vam-" + UUID.randomUUID().toString().substring(0, 8),
        corporateId,
        body.masterAccountId(),
        body.parentVirtualId(),
        body.name(),
        body.businessUnit(),
        body.autoReconcileTag(),
        body.amount() != null ? body.amount() : BigDecimal.ZERO,
        body.currency());
    return scoped.amount().compareTo(BigDecimal.ZERO) > 0
        ? service.provisionFundedVam(scoped)
        : service.provisionZeroBalanceVam(scoped);
  }

  @PostMapping("/virtual/{id}/close")
  public Map<String, Object> closeVirtual(
      @RequestHeader("X-Corporate-ID") UUID corporateId,
      @PathVariable("id") String id,
      @RequestBody Map<String, Object> body) {
    BigDecimal amount = body.get("allocatedBalance") instanceof Number n
        ? BigDecimal.valueOf(n.doubleValue()) : BigDecimal.ZERO;
    return service.requestCloseFundedVam(
        new AccountLedgerService.CloseVamCommand(id, corporateId, amount, String.valueOf(body.getOrDefault("currency", "USD"))));
  }

  @PostMapping("/receivables/credit")
  public Map<String, Object> postReceivableCredit(
      @RequestHeader("X-Corporate-ID") UUID corporateId,
      @RequestBody Map<String, Object> body) {
    return service.postReceivableCredit(
        corporateId,
        String.valueOf(body.get("virtualAccountId")),
        new BigDecimal(String.valueOf(body.get("amount"))),
        String.valueOf(body.get("reference")),
        String.valueOf(body.getOrDefault("description", "Receivable credit posting")));
  }

  @GetMapping("/statements/export")
  public ResponseEntity<String> exportStatement(
      @RequestHeader("X-Corporate-ID") UUID corporateId,
      @RequestParam("accountId") String accountId,
      @RequestParam(value = "format", defaultValue = "camt053") String format) {
    Map<String, Object> account = jdbc.queryForMap(
        "SELECT id, iban, currency, ledger_balance FROM cib_accounts.physical_accounts WHERE corporate_id = ? AND id = ?",
        corporateId, accountId);
    List<Map<String, Object>> entries = jdbc.queryForList(
        "SELECT amount, currency, direction, reference, description, created_at FROM cib_accounts.ledger_entries "
            + "WHERE corporate_id = ? AND account_id = ? ORDER BY created_at DESC LIMIT 100",
        corporateId, accountId);

    if ("mt940".equalsIgnoreCase(format)) {
      return ResponseEntity.ok()
          .contentType(MediaType.TEXT_PLAIN)
          .body(service.formatMt940(account, entries));
    }
    return ResponseEntity.ok()
        .contentType(MediaType.APPLICATION_XML)
        .body(service.formatCamt053Xml(account, entries));
  }
}
