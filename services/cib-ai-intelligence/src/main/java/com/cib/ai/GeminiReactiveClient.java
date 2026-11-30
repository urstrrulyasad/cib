package com.cib.ai;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.server.ResponseStatusException;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

/**
 * Server-side non-blocking reactive Gemini API client (REQ-P9-010, REQ-P9-011).
 * Reads GEMINI_API_KEY exclusively from environment configuration and propagates
 * upstream failures transparently without fabricated heuristic outputs.
 */
@Component
public class GeminiReactiveClient {

  private final WebClient webClient;
  private final String model;
  private final String apiKey;
  private final Duration timeout;

  public GeminiReactiveClient(
      WebClient.Builder webClientBuilder,
      @Value("${cib.ai.gemini-base-url}") String baseUrl,
      @Value("${cib.ai.model:gemini-4-hydrogen}") String model,
      @Value("${cib.ai.gemini-api-key:}") String apiKey,
      @Value("${cib.ai.request-timeout-seconds:25}") long timeoutSeconds) {
    this.webClient =
        webClientBuilder
            .baseUrl(baseUrl)
            .defaultHeader("User-Agent", "aistudio-build")
            .build();
    this.model = model;
    this.apiKey = apiKey != null ? apiKey.trim() : "";
    this.timeout = Duration.ofSeconds(Math.max(5, timeoutSeconds));
  }

  private void assertApiKeyConfigured() {
    if (this.apiKey.isEmpty()) {
      throw new ResponseStatusException(
          HttpStatus.SERVICE_UNAVAILABLE,
          "GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets.");
    }
  }

  public Mono<Map<String, Object>> generateContent(Map<String, Object> requestBody) {
    assertApiKeyConfigured();
    return webClient
        .post()
        .uri("/models/{model}:generateContent", model)
        .header("x-goog-api-key", apiKey)
        .contentType(MediaType.APPLICATION_JSON)
        .bodyValue(requestBody)
        .retrieve()
        .onStatus(
            status -> status.value() == 429,
            resp -> Mono.error(new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Gemini API quota exceeded")))
        .onStatus(
            status -> status.isError(),
            resp -> Mono.error(new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Gemini upstream unavailable")))
        .bodyToMono(new ParameterizedTypeReference<Map<String, Object>>() {})
        .timeout(timeout);
  }

  public Flux<Map<String, Object>> streamGenerateContent(Map<String, Object> requestBody) {
    assertApiKeyConfigured();
    return webClient
        .post()
        .uri(uriBuilder -> uriBuilder.path("/models/{model}:streamGenerateContent").queryParam("alt", "sse").build(model))
        .header("x-goog-api-key", apiKey)
        .contentType(MediaType.APPLICATION_JSON)
        .accept(MediaType.TEXT_EVENT_STREAM)
        .bodyValue(requestBody)
        .retrieve()
        .onStatus(
            status -> status.value() == 429,
            resp -> Mono.error(new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Gemini API quota exceeded")))
        .onStatus(
            status -> status.isError(),
            resp -> Mono.error(new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Gemini SSE stream unavailable")))
        .bodyToFlux(new ParameterizedTypeReference<Map<String, Object>>() {})
        .timeout(timeout);
  }

  public List<Map<String, Object>> copilotToolDeclarations() {
    return List.of(
        Map.of(
            "name", "get_corporate_accounts",
            "description", "Fetch entitled physical and virtual balances scoped strictly to caller corporateId"),
        Map.of(
            "name", "get_pending_approvals",
            "description", "Fetch pending maker-checker approvals and risk dossiers for caller corporateId"),
        Map.of(
            "name", "get_fx_rates",
            "description", "Fetch current corporate FX rates and spreads"),
        Map.of(
            "name", "get_trade_finance_positions",
            "description", "Fetch corporate trade credit facility, active LCs/BGs, margin holds, and claims"),
        Map.of(
            "name", "draft_treasury_proposal",
            "description", "Draft a non-executing payment or sweep proposal for maker review; never executes funds"));
  }
}
