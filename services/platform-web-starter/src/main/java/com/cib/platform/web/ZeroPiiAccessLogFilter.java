package com.cib.platform.web;

import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.http.HttpStatusCode;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Mono;

/**
 * REQ-P1-010: Zero-PII Diagnostic Access Logging.
 * Emits structured JSON log records containing only event, method, routeTemplate, status, durationMs, and correlationId.
 * Request bodies, query strings, IBANs, amounts, tokens, and user aliases are strictly excluded.
 */
public class ZeroPiiAccessLogFilter implements WebFilter, Ordered {

  private static final Logger log = LoggerFactory.getLogger(ZeroPiiAccessLogFilter.class);
  private static final Pattern UUID_SEGMENT =
      Pattern.compile("/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", Pattern.CASE_INSENSITIVE);
  private static final Pattern PREFIXED_ID_SEGMENT =
      Pattern.compile("/(apr|pay|swp|trd|vam|acc|pol|aud)-[a-zA-Z0-9_-]+");

  @Override
  public int getOrder() {
    return Ordered.HIGHEST_PRECEDENCE + 5;
  }

  @Override
  public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
    long startNanos = System.nanoTime();
    String method = exchange.getRequest().getMethod().name();
    String routeTemplate = sanitizeRouteTemplate(exchange.getRequest().getPath().value());

    return chain.filter(exchange).doFinally(ignored -> {
      long durationMs = (System.nanoTime() - startNanos) / 1_000_000L;
      HttpStatusCode status = exchange.getResponse().getStatusCode();
      int statusCode = status != null ? status.value() : 200;
      String correlationId = String.valueOf(
          exchange.getAttributes().getOrDefault(CorrelationContextWebFilter.CONTEXT_KEY, "unknown"));

      log.info(
          "{\"event\":\"http_request\",\"method\":\"{}\",\"routeTemplate\":\"{}\",\"status\":{},\"durationMs\":{},\"correlationId\":\"{}\"}",
          method, routeTemplate, statusCode, durationMs, correlationId);
    });
  }

  private static String sanitizeRouteTemplate(String rawPath) {
    String noUuid = UUID_SEGMENT.matcher(rawPath).replaceAll("/{id}");
    return PREFIXED_ID_SEGMENT.matcher(noUuid).replaceAll("/{id}");
  }
}
