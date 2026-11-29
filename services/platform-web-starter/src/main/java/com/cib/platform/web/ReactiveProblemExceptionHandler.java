package com.cib.platform.web;

import java.net.URI;
import java.util.Map;
import org.springframework.boot.webflux.error.ErrorWebExceptionHandler;
import org.springframework.core.annotation.Order;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;
import tools.jackson.databind.ObjectMapper;

/**
 * REQ-P1-008: RFC 7807 Problem Details exception handler for reactive WebFlux pipelines.
 * Never leaks stack traces, SQL states, or internal upstream hostnames.
 */
@Order(-2)
public class ReactiveProblemExceptionHandler implements ErrorWebExceptionHandler {

  private static final MediaType PROBLEM_JSON = MediaType.parseMediaType("application/problem+json");
  private final ObjectMapper objectMapper;

  public ReactiveProblemExceptionHandler(ObjectMapper objectMapper) {
    this.objectMapper = objectMapper;
  }

  @Override
  public Mono<Void> handle(ServerWebExchange exchange, Throwable ex) {
    HttpStatusCode status = HttpStatus.INTERNAL_SERVER_ERROR;
    String detail = "Unexpected platform error; inspect correlationId reference";

    if (ex instanceof ResponseStatusException rse) {
      status = rse.getStatusCode();
      if (rse.getReason() != null && !rse.getReason().isBlank()) {
        detail = rse.getReason();
      } else {
        detail = HttpStatus.resolve(status.value()) != null
            ? HttpStatus.resolve(status.value()).getReasonPhrase()
            : "Request failed";
      }
    }

    String correlationId = String.valueOf(
        exchange.getAttributes().getOrDefault(CorrelationContextWebFilter.CONTEXT_KEY, "unknown"));

    ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
    problem.setType(URI.create("about:blank"));
    problem.setProperties(Map.of("correlationId", correlationId));

    exchange.getResponse().setStatusCode(status);
    exchange.getResponse().getHeaders().setContentType(PROBLEM_JSON);
    exchange.getResponse().getHeaders().set(CorrelationContextWebFilter.CORRELATION_HEADER, correlationId);

    byte[] payload;
    try {
      payload = objectMapper.writeValueAsBytes(problem);
    } catch (Exception serializationErr) {
      payload = ("{\"type\":\"about:blank\",\"status\":" + status.value()
          + ",\"detail\":\"Error\",\"correlationId\":\"" + correlationId + "\"}").getBytes();
    }

    DataBuffer buffer = exchange.getResponse().bufferFactory().wrap(payload);
    return exchange.getResponse().writeWith(Mono.just(buffer));
  }
}
