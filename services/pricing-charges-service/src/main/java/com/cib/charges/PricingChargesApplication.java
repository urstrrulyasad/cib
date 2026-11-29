package com.cib.charges;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@SpringBootApplication
@RestController
@RequestMapping("/cib/v1/payments/quote")
public class PricingChargesApplication {

  private final JdbcTemplate jdbc;

  public PricingChargesApplication(JdbcTemplate jdbc) {
    this.jdbc = jdbc;
  }

  public static void main(String[] args) {
    SpringApplication.run(PricingChargesApplication.class, args);
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  public Map<String, Object> lockQuote(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @RequestBody Map<String, Object> body) {
    BigDecimal principal = new BigDecimal(String.valueOf(body.get("amount")));
    if (principal.compareTo(BigDecimal.ZERO) <= 0) {
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Quote amount must be positive");
    }
    String rail = String.valueOf(body.getOrDefault("type", "DEMO_CROSS_BORDER"));
    String chargeBearer = String.valueOf(body.getOrDefault("chargeBearer", "OUR")).toUpperCase();
    String sourceCcy = String.valueOf(body.getOrDefault("sourceCurrency", "AED")).toUpperCase();
    String targetCcy = String.valueOf(body.getOrDefault("settlementCurrency", "INR")).toUpperCase();

    BigDecimal railFee = "DEMO_DOMESTIC".equals(rail) ? BigDecimal.valueOf(5) : BigDecimal.valueOf(35);
    BigDecimal corrFee = "OUR".equals(chargeBearer) && "DEMO_CROSS_BORDER".equals(rail)
        ? BigDecimal.valueOf(25)
        : BigDecimal.ZERO;
    BigDecimal totalFee = railFee.add(corrFee).setScale(2, RoundingMode.HALF_UP);
    BigDecimal fxRate = sourceCcy.equals(targetCcy) ? BigDecimal.ONE : BigDecimal.valueOf(22.85);
    BigDecimal totalDebit = "BEN".equals(chargeBearer) ? principal : principal.add(totalFee);
    BigDecimal netPrincipal = "BEN".equals(chargeBearer) ? principal.subtract(totalFee).max(BigDecimal.ZERO) : principal;
    BigDecimal receives = netPrincipal.multiply(fxRate).setScale(2, RoundingMode.HALF_UP);

    String quoteId = "qt-" + UUID.randomUUID().toString().substring(0, 8);
    Instant expiresAt = Instant.now().plusSeconds(600);

    jdbc.update(
        "INSERT INTO cib_charges.locked_quotes "
            + "(quote_id, corporate_id, rail, charge_bearer, source_currency, settlement_currency, fx_rate, total_fee, total_debit_amount, beneficiary_receives_amount, expires_at) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        quoteId, corporateId, rail, chargeBearer, sourceCcy, targetCcy, fxRate,
        totalFee, totalDebit, receives, Timestamp.from(expiresAt));

    return Map.of(
        "quoteId", quoteId,
        "rail", rail,
        "chargeBearer", chargeBearer,
        "railFee", railFee,
        "correspondentFee", corrFee,
        "totalFee", totalFee,
        "fxRate", fxRate,
        "totalDebitAmount", totalDebit,
        "beneficiaryReceivesAmount", receives,
        "expiresAt", expiresAt.toString());
  }
}
