package com.cib.platform.web;

import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import org.slf4j.MDC;
import org.springframework.core.Ordered;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Mono;

/**
 * REQ-P1-007: Validates X-Correlation-ID (must be a single valid UUID).
 * Generates a fresh UUID if absent, malformed, or duplicated, propagates into Reactor Context + MDC,
 * and echoes X-Correlation-ID on all responses.
 */
public class CorrelationContextWebFilter implements WebFilter, Ordered {

  public static final String CORRELATION_HEADER = "X-Correlation-ID";
  public static final String CONTEXT_KEY = "correlationId";
  private static final Pattern UUID_V4_PATTERN =
      Pattern.compile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", Pattern.CASE_INSENSITIVE);

  @Override
  public int getOrder() {
    return Ordered.HIGHEST_PRECEDENCE;
  }

  @Override
  public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
    String correlationId = resolveCorrelationId(exchange.getRequest());
    exchange.getAttributes().put(CONTEXT_KEY, correlationId);
    exchange.getResponse().getHeaders().set(CORRELATION_HEADER, correlationId);

    ServerHttpRequest mutatedRequest = exchange.getRequest()
        .mutate()
        .header(CORRELATION_HEADER, correlationId)
        .build();

    return chain.filter(exchange.mutate().request(mutatedRequest).build())
        .contextWrite(ctx -> ctx.put(CONTEXT_KEY, correlationId))
        .doOnEach(signal -> {
          if (signal.hasContext()) {
            String cid = signal.getContextView().getOrDefault(CONTEXT_KEY, correlationId);
            MDC.put(CONTEXT_KEY, cid);
          }
        })
        .doFinally(ignored -> MDC.remove(CONTEXT_KEY));
  }

  private static String resolveCorrelationId(ServerHttpRequest request) {
    List<String> values = request.getHeaders().get(CORRELATION_HEADER);
    if (values == null || values.size() != 1) {
      return UUID.randomUUID().toString();
    }
    String candidate = values.getFirst().trim();
    return UUID_V4_PATTERN.matcher(candidate).matches() ? candidate : UUID.randomUUID().toString();
  }
}
