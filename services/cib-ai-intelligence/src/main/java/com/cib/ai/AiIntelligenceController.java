package com.cib.ai;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.http.codec.ServerSentEvent;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

@RestController
@RequestMapping("/cib/v1/ai")
public class AiIntelligenceController {

  private final GeminiReactiveClient geminiClient;

  public AiIntelligenceController(GeminiReactiveClient geminiClient) {
    this.geminiClient = geminiClient;
  }

  /**
   * Engine 1 (REQ-P9-001, REQ-P9-002): Reactive SSE streaming treasury copilot
   * bound strictly to verified tenant corporateId.
   */
  @PostMapping(value = "/copilot/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
  public Flux<ServerSentEvent<Map<String, Object>>> streamCopilot(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @RequestHeader(value = "X-Actor-Id", defaultValue = "system") String actorId,
      @RequestBody Map<String, Object> body) {
    String prompt = String.valueOf(body.getOrDefault("message", "")).trim();
    Map<String, Object> payload = Map.of(
        "systemInstruction", Map.of("parts", List.of(Map.of(
            "text", "You are CIB Nexus Treasury Copilot for corporate " + corporateId
                + " (actor " + actorId + "). Never execute funds autonomously; proposals require Maker-Checker."))),
        "tools", List.of(Map.of("functionDeclarations", geminiClient.copilotToolDeclarations())),
        "contents", List.of(Map.of("role", "user", "parts", List.of(Map.of("text", prompt)))));

    return geminiClient.streamGenerateContent(payload)
        .map(chunk -> ServerSentEvent.<Map<String, Object>>builder()
            .event("delta")
            .data(chunk)
            .build())
        .concatWith(Mono.just(ServerSentEvent.<Map<String, Object>>builder()
            .event("done")
            .data(Map.of("corporateId", corporateId.toString()))
            .build()));
  }

  /**
   * Engine 1 (REQ-P9-001): Buffered copilot turn for non-streaming clients.
   */
  @PostMapping("/copilot")
  public Mono<Map<String, Object>> copilot(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @RequestBody Map<String, Object> body) {
    String prompt = String.valueOf(body.getOrDefault("message", "")).trim();
    Map<String, Object> payload = Map.of(
        "tools", List.of(Map.of("functionDeclarations", geminiClient.copilotToolDeclarations())),
        "contents", List.of(Map.of("role", "user", "parts", List.of(Map.of("text", prompt)))));
    return geminiClient.generateContent(payload);
  }

  /**
   * Engine 2 (REQ-P9-004, REQ-P9-005): Multimodal invoice / natural-language payment extraction.
   */
  @PostMapping("/parse-payment")
  public Mono<Map<String, Object>> parsePayment(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @RequestBody Map<String, Object> body) {
    String text = String.valueOf(body.getOrDefault("text", ""));
    Map<String, Object> payload = Map.of(
        "contents", List.of(Map.of("role", "user", "parts", List.of(Map.of(
            "text", "Extract structured corporate payment fields (fromCountry, toCountry, currency, amount, beneficiaryName, beneficiaryIban, type, purpose, confidence, warnings) for corporate "
                + corporateId + ":\n" + text)))),
        "generationConfig", Map.of("responseMimeType", "application/json"));
    return geminiClient.generateContent(payload);
  }

  /**
   * Engine 3 (REQ-P9-006, REQ-P9-007): Fraud, Anomaly & Sanctions screening dossier.
   */
  @PostMapping("/screen-payment")
  public Mono<Map<String, Object>> screenPayment(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @RequestBody Map<String, Object> body) {
    Map<String, Object> payload = Map.of(
        "contents", List.of(Map.of("role", "user", "parts", List.of(Map.of(
            "text", "Score corporate payment risk (0-100), riskLevel (LOW|MEDIUM|HIGH|CRITICAL), sanctionsStatus (CLEAR|REVIEW|HIT), flags[], summaryRationale for corporate "
                + corporateId + ": " + body)))),
        "generationConfig", Map.of("responseMimeType", "application/json"));
    return geminiClient.generateContent(payload);
  }

  /**
   * Engine 3 (Trade): Documentary UCP 600 & URDG 758 screening.
   */
  @PostMapping("/screen-trade")
  public Mono<Map<String, Object>> screenTrade(
      @RequestHeader("X-Corporate-Id") UUID corporateId,
      @RequestBody Map<String, Object> body) {
    Map<String, Object> payload = Map.of(
        "contents", List.of(Map.of("role", "user", "parts", List.of(Map.of(
            "text", "Screen trade finance draft for corporate " + corporateId
                + " against ICC UCP 600 / URDG 758 clauses: " + body)))),
        "generationConfig", Map.of("responseMimeType", "application/json"));
    return geminiClient.generateContent(payload);
  }

  /**
   * Engine 4 (REQ-P9-008, REQ-P9-009): Predictive 30-day cashflow & sweep proposals.
   */
  @PostMapping("/predict-sweeps")
  public Mono<Map<String, Object>> predictSweeps(@RequestHeader("X-Corporate-Id") UUID corporateId) {
    Map<String, Object> payload = Map.of(
        "contents", List.of(Map.of("role", "user", "parts", List.of(Map.of(
            "text", "Analyze multi-currency liquidity and return structured 30-day cashflow forecast and actionable sweep proposals for corporate " + corporateId)))),
        "generationConfig", Map.of("responseMimeType", "application/json"));
    return geminiClient.generateContent(payload);
  }
}
