package com.cib.platform.web;

import org.springframework.core.Ordered;
import org.springframework.http.HttpHeaders;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Mono;

/**
 * REQ-P1-009: Emits strict institutional security headers on API and web responses.
 */
public class SecurityHeadersWebFilter implements WebFilter, Ordered {

  @Override
  public int getOrder() {
    return Ordered.HIGHEST_PRECEDENCE + 20;
  }

  @Override
  public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
    HttpHeaders headers = exchange.getResponse().getHeaders();
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");

    String path = exchange.getRequest().getPath().value();
    if (path.startsWith("/api/")) {
      headers.set("Cache-Control", "no-store");
      headers.set("X-Frame-Options", "DENY");
      headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    } else {
      headers.set("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'self'");
    }

    return chain.filter(exchange);
  }
}
