package com.cib.mock;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/** Isolated, loopback-only demo; never represents a banking/payment/approval service. */
@Profile("mock & !production")
@RestController
@RequestMapping("/api/mock/v1")
public class MockPaymentController {
    private static final Logger LOG = LoggerFactory.getLogger(MockPaymentController.class);
    private static final List<Market> MARKETS = List.of(
            new Market("AE", "United Arab Emirates", "Gulf", "AED"),
            new Market("SA", "Saudi Arabia", "Gulf", "SAR"),
            new Market("BH", "Bahrain", "Gulf", "BHD"),
            new Market("KW", "Kuwait", "Gulf", "KWD"),
            new Market("OM", "Oman", "Gulf", "OMR"),
            new Market("QA", "Qatar", "Gulf", "QAR"),
            new Market("IN", "India", "India", "INR"),
            new Market("SG", "Singapore", "Asia sample", "SGD"),
            new Market("MY", "Malaysia", "Asia sample", "MYR"),
            new Market("HK", "Hong Kong", "Asia sample", "HKD"));
    private final Map<UUID, Payment> payments = new java.util.HashMap<>();
    private final Map<String, UUID> idempotency = new java.util.HashMap<>();

    @GetMapping("/catalog")
    public Catalog catalog() {
        return new Catalog("IN_HOUSE_SIMULATION_ONLY", MARKETS,
                List.of("DEMO_DOMESTIC", "DEMO_CROSS_BORDER"),
                "Illustrative markets and generic flows, not live country rails or regulatory coverage");
    }

    @PostMapping("/payments")
    public synchronized ResponseEntity<Payment> submit(@RequestHeader("Idempotency-Key") String key,
                                                        @RequestBody Submit request) {
        if (!key.matches("[a-zA-Z0-9_-]{1,100}")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid idempotency key");
        }
        String from = normalized(request.fromCountry());
        String to = normalized(request.toCountry());
        Market source = market(from);
        market(to);
        if (request.type() == null || !List.of("DEMO_DOMESTIC", "DEMO_CROSS_BORDER").contains(request.type())
                || (from.equals(to) != request.type().equals("DEMO_DOMESTIC"))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Type must match domestic/cross-border countries");
        }
        if (request.amount() == null || request.amount().signum() <= 0
                || request.amount().scale() > 2 || request.amount().compareTo(new BigDecimal("1000000")) > 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid demo amount");
        }
        String maker = text(request.maker(), "maker");
        String beneficiary = text(request.beneficiaryAlias(), "beneficiaryAlias");
        String currency = normalized(request.currency());
        if (!source.currency().equals(currency)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Use source sample currency");
        }
        UUID previous = idempotency.get(key);
        if (previous != null) {
            Payment payment = payments.get(previous);
            if (!payment.fromCountry().equals(from) || !payment.toCountry().equals(to)
                    || !payment.type().equals(request.type()) || !payment.currency().equals(currency)
                    || payment.amount().compareTo(request.amount()) != 0
                    || !payment.maker().equals(maker) || !payment.beneficiaryAlias().equals(beneficiary)) {
                LOG.atWarn().addKeyValue("event", "mock_submission_conflict")
                        .log("Idempotency conflict; request data omitted");
                throw new ResponseStatusException(HttpStatus.CONFLICT, "Idempotency key already used for different demo data");
            }
            LOG.atInfo().addKeyValue("event", "mock_submission_replayed")
                    .addKeyValue("status", payment.status()).log("Existing simulation returned");
            return ResponseEntity.ok(payment);
        }
        if (payments.size() >= 1000) {
            LOG.atWarn().addKeyValue("event", "mock_capacity_reached")
                    .log("Simulation capacity reached; existing records remain available");
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Demo capacity reached; restart to clear");
        }
        UUID id = UUID.randomUUID();
        Payment payment = new Payment(id, "IN_HOUSE_SIMULATION_ONLY", "AWAITING_DEMO_CHECKER", from, to,
                request.type(), request.amount(), currency, beneficiary, maker, null, Instant.now());
        payments.put(id, payment);
        idempotency.put(key, id);
        LOG.atInfo().addKeyValue("event", "mock_submission_created")
                .addKeyValue("status", payment.status()).log("New simulation recorded; no funds moved");
        return ResponseEntity.status(HttpStatus.CREATED).body(payment);
    }

    @GetMapping("/payments/{id}")
    public synchronized Payment find(@PathVariable UUID id) {
        Payment payment = payments.get(id);
        if (payment == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Demo payment not found");
        }
        return payment;
    }

    @PostMapping("/payments/{id}/decision")
    public synchronized Payment decide(@PathVariable UUID id, @RequestBody Decision decision) {
        Payment payment = find(id);
        String checker = text(decision.checker(), "checker");
        if (payment.maker().equalsIgnoreCase(checker)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Demo maker and checker must differ");
        }
        if (decision.action() == null || !List.of("APPROVE", "REJECT").contains(decision.action())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Action must be APPROVE or REJECT");
        }
        String targetStatus = decision.action().equals("APPROVE")
                ? "SIMULATED_COMPLETE_NO_FUNDS_MOVED" : "SIMULATED_REJECTED";
        if (!payment.status().equals("AWAITING_DEMO_CHECKER")) {
            if (payment.status().equals(targetStatus) && checker.equalsIgnoreCase(payment.checker())) {
                LOG.atInfo().addKeyValue("event", "mock_decision_replayed")
                        .addKeyValue("status", targetStatus).log("Existing simulation decision returned");
                return payment; // Retrying a decision after a lost response must not apply it twice.
            }
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Demo decision already recorded");
        }
        Payment updated = new Payment(payment.id(), payment.environment(),
                targetStatus,
                payment.fromCountry(), payment.toCountry(), payment.type(), payment.amount(), payment.currency(),
                payment.beneficiaryAlias(), payment.maker(), checker, Instant.now());
        payments.put(id, updated);
        LOG.atInfo().addKeyValue("event", "mock_decision_recorded")
                .addKeyValue("status", targetStatus).log("Simulation decision recorded; no funds moved");
        return updated;
    }

    private static Market market(String code) {
        return MARKETS.stream().filter(m -> m.code().equals(code)).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.BAD_REQUEST, "Unknown demo market"));
    }

    private static String normalized(String input) {
        if (input == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Missing demo field");
        }
        return input.trim().toUpperCase(java.util.Locale.ROOT);
    }

    private static String text(String input, String field) {
        if (input == null || input.isBlank() || input.length() > 80 || !input.matches("[a-zA-Z0-9 _-]+")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid " + field + " (demo aliases only)");
        }
        return input.trim();
    }

    public record Market(String code, String name, String region, String currency) {}
    public record Catalog(String environment, List<Market> markets, List<String> types, String notice) {}
    public record Submit(String fromCountry, String toCountry, String type, BigDecimal amount,
                         String currency, String beneficiaryAlias, String maker) {}
    public record Decision(String checker, String action) {}
    public record Payment(UUID id, String environment, String status, String fromCountry, String toCountry,
                          String type, BigDecimal amount, String currency, String beneficiaryAlias,
                          String maker, String checker, Instant updatedAt) {}
}