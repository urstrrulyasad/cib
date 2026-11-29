package com.cib.bff.controller;

import com.cib.platform.web.CorrelationContextWebFilter;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.reactor.circuitbreaker.operator.CircuitBreakerOperator;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.server.ResponseStatusException;
import reactor.core.publisher.Mono;

/**
 * REQ-P1-002: Reactive BFF Aggregation via Mono.zip fan-out with Resilience4j circuit breaking.
 */
@RestController
@RequestMapping("/api/bff/v1")
public class TreasuryOverviewController {

  private static final ParameterizedTypeReference<Map<String, Object>> MAP_TYPE =
      new ParameterizedTypeReference<>() {};

  private final WebClient accountsClient;
  private final WebClient approvalsClient;
  private final WebClient paymentsClient;
  private final WebClient liquidityClient;
  private final CircuitBreaker fanOutBreaker;

  public TreasuryOverviewController(
      WebClient accountsClient,
      WebClient approvalsClient,
      WebClient paymentsClient,
      WebClient liquidityClient,
      CircuitBreaker bffFanOutBreaker) {
    this.accountsClient = accountsClient;
    this.approvalsClient = approvalsClient;
    this.paymentsClient = paymentsClient;
    this.liquidityClient = liquidityClient;
    this.fanOutBreaker = bffFanOutBreaker;
  }

  @GetMapping("/treasury/overview")
  public Mono<Map<String, Object>> getTreasuryOverview(
      @RequestHeader("X-Corporate-ID") String corporateId,
      @RequestHeader(value = CorrelationContextWebFilter.CORRELATION_HEADER, required = false) String correlationId) {

    long startedNs = System.nanoTime();
    Mono<Map<String, Object>> accountsMono = fetchUpstream(accountsClient, "/internal/accounts/summary", corporateId, correlationId);
    Mono<Map<String, Object>> approvalsMono = fetchUpstream(approvalsClient, "/internal/approvals/pending", corporateId, correlationId);
    Mono<Map<String, Object>> paymentsMono = fetchUpstream(paymentsClient, "/internal/payments/recent", corporateId, correlationId);
    Mono<Map<String, Object>> fxMono = fetchUpstream(liquidityClient, "/internal/fx/rates", corporateId, correlationId);

    return Mono.zip(accountsMono, approvalsMono, paymentsMono, fxMono)
        .map(tuple -> Map.<String, Object>of(
            "corporateId", corporateId,
            "accountsSummary", tuple.getT1(),
            "pendingApprovals", tuple.getT2(),
            "recentPayments", tuple.getT3(),
            "fxRates", tuple.getT4(),
            "upstreamServices", List.of("accounts", "approvals", "payments", "liquidity"),
            "fanOutDurationMs", (System.nanoTime() - startedNs) / 1_000_000L
        ))
        .onErrorMap(ex -> new ResponseStatusException(
            HttpStatus.SERVICE_UNAVAILABLE,
            "Treasury downstream service temporarily unavailable"));
  }

  private Mono<Map<String, Object>> fetchUpstream(
      WebClient client,
      String path,
      String corporateId,
      String correlationId) {
    return client.get()
        .uri(path)
        .header("X-Corporate-ID", corporateId)
        .header(CorrelationContextWebFilter.CORRELATION_HEADER, correlationId != null ? correlationId : "")
        .retrieve()
        .bodyToMono(MAP_TYPE)
        .timeout(Duration.ofSeconds(3))
        .transformDeferred(CircuitBreakerOperator.of(fanOutBreaker));
  }
}
