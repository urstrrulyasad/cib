package com.cib.platform.web;

import java.util.concurrent.atomic.AtomicLong;
import org.springframework.core.Ordered;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.core.io.buffer.DataBufferUtils;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.http.server.reactive.ServerHttpRequestDecorator;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

/**
 * REQ-P1-006: Bounded Ingress Payloads.
 * Enforces byte caps on streaming Netty DataBuffers BEFORE JSON deserialization runs:
 * - Standard commands: 4096 bytes
 * - Bulk / Copilot / AI Screening: 65536 bytes
 * - Multipart AI invoice parsing: 5 MB (5242880 bytes)
 */
public class BoundedPayloadWebFilter implements WebFilter, Ordered {

  private static final long STANDARD_COMMAND_LIMIT = 4096L;
  private static final long BULK_OR_COPILOT_LIMIT = 65_536L;
  private static final long AI_INVOICE_MULTIPART_LIMIT = 5L * 1024L * 1024L;

  @Override
  public int getOrder() {
    return Ordered.HIGHEST_PRECEDENCE + 10;
  }

  @Override
  public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
    HttpMethod method = exchange.getRequest().getMethod();
    if (method == HttpMethod.GET || method == HttpMethod.HEAD || method == HttpMethod.OPTIONS) {
      return chain.filter(exchange);
    }

    long maxBytes = resolveLimitForPath(exchange.getRequest().getPath().value());
    long contentLength = exchange.getRequest().getHeaders().getContentLength();
    if (contentLength > maxBytes) {
      return Mono.error(new ResponseStatusException(
          HttpStatus.CONTENT_TOO_LARGE,
          "Request payload exceeds route byte cap (" + maxBytes + " bytes)"));
    }

    AtomicLong seenBytes = new AtomicLong(0);
    ServerHttpRequest boundedRequest = new ServerHttpRequestDecorator(exchange.getRequest()) {
      @Override
      public Flux<DataBuffer> getBody() {
        return super.getBody().map(buffer -> {
          long total = seenBytes.addAndGet(buffer.readableByteCount());
          if (total > maxBytes) {
            DataBufferUtils.release(buffer);
            throw new ResponseStatusException(
                HttpStatus.CONTENT_TOO_LARGE,
                "Request payload stream exceeds route byte cap (" + maxBytes + " bytes)");
          }
          return buffer;
        });
      }
    };

    return chain.filter(exchange.mutate().request(boundedRequest).build());
  }

  public static long resolveLimitForPath(String path) {
    if (path.startsWith("/api/cib/v1/ai/parse-payment")) {
      return AI_INVOICE_MULTIPART_LIMIT;
    }
    if (path.startsWith("/api/cib/v1/ai/") || path.contains("/bulk") || path.contains("/payroll")) {
      return BULK_OR_COPILOT_LIMIT;
    }
    return STANDARD_COMMAND_LIMIT;
  }
}
