package com.cib.bff.upstream;

import com.cib.platform.web.HttpPayloadLimits;
import com.cib.platform.web.RequestContextFilter;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Set;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

/** Fixed-origin JSON transport: no command retries, redirects or caller-controlled destinations. */
public final class JsonUpstreamClient {
    private static final Logger LOG = LoggerFactory.getLogger(JsonUpstreamClient.class);
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(3);
    private static final int RESPONSE_BYTES = 8192;
    private final HttpClient client;
    private final JsonMapper mapper;
    private final Semaphore inFlight = new Semaphore(32);

    public JsonUpstreamClient(HttpClient client, JsonMapper mapper) {
        this.client = client;
        this.mapper = mapper;
    }

    public static URI origin(String value) {
        URI uri = URI.create(value);
        if (!("http".equals(uri.getScheme()) || "https".equals(uri.getScheme()))
                || uri.getHost() == null || uri.getUserInfo() != null || uri.getRawQuery() != null
                || uri.getRawFragment() != null || uri.getPort() == 0 || uri.getPort() > 65535
                || !(uri.getRawPath().isEmpty() || "/".equals(uri.getRawPath()))) {
            throw new IllegalArgumentException("Upstream address must be an HTTP(S) origin");
        }
        return uri;
    }

    public ResponseEntity<String> exchange(URI endpoint, String body, String key, Set<Integer> allowedStatuses) {
        HttpRequest.Builder request = HttpRequest.newBuilder(endpoint).timeout(REQUEST_TIMEOUT)
                .header("Accept", "application/json, application/problem+json");
        if (body == null) {
            request.GET();
        } else {
            if (body.isBlank() || body.getBytes(StandardCharsets.UTF_8).length > HttpPayloadLimits.REQUEST_BYTES) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid demo payload size");
            }
            request.header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(body));
        }
        if (key != null) { request.header("Idempotency-Key", key); }
        String correlation = MDC.get(RequestContextFilter.MDC_KEY);
        if (correlation != null) { request.header(RequestContextFilter.HEADER, correlation); }
        // Reject overload instead of creating an unbounded queue of pending commands.
        if (!inFlight.tryAcquire()) {
            throw unavailable("concurrency_limit");
        }
        CompletableFuture<HttpResponse<byte[]>> future = null;
        try {
            future = client.sendAsync(request.build(),
                    HttpResponse.BodyHandlers.limiting(HttpResponse.BodyHandlers.ofByteArray(), RESPONSE_BYTES));
            // Includes the body, even when upstream sends headers but then stalls.
            HttpResponse<byte[]> response = future.get(REQUEST_TIMEOUT.toMillis(), TimeUnit.MILLISECONDS);
            int status = response.statusCode();
            if (!allowedStatuses.contains(status)) { throw unavailable("unexpected_status"); }
            MediaType contentType = MediaType.parseMediaType(response.headers()
                    .firstValue("Content-Type").orElse("application/octet-stream"));
            boolean problem = "application".equals(contentType.getType())
                    && "problem+json".equals(contentType.getSubtype());
            boolean json = "application".equals(contentType.getType()) && "json".equals(contentType.getSubtype());
            if ((!json && !problem) || (status < 400 && problem) || (status >= 400 && !problem)) {
                throw unavailable("unexpected_content_type");
            }
            var tree = mapper.readTree(response.body());
            if (tree == null || !tree.isObject()) { throw unavailable("invalid_json_object"); }
            return ResponseEntity.status(status)
                    .contentType(problem ? MediaType.APPLICATION_PROBLEM_JSON : MediaType.APPLICATION_JSON)
                    .body(new String(response.body(), StandardCharsets.UTF_8));
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw unavailable("interrupted");
        } catch (TimeoutException exception) {
            throw unavailable("response_deadline");
        } catch (ExecutionException exception) {
            throw unavailable("transport_or_body_limit");
        } catch (JacksonException | IllegalArgumentException exception) {
            throw unavailable("invalid_response");
        } catch (RejectedExecutionException | CancellationException exception) {
            throw unavailable("exchange_cancelled");
        } finally {
            try {
                if (future != null && !future.isDone()) {
                    future.cancel(true);
                }
            } finally {
                inFlight.release();
            }
        }
    }

    private static ResponseStatusException unavailable(String reason) {
        // Fixed reason codes only: never log request data, remote bodies or exception messages.
        LOG.atWarn().addKeyValue("event", "upstream_unavailable").addKeyValue("reason", reason)
                .log("Upstream exchange unavailable; command outcome may be unknown");
        return new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Upstream service unavailable");
    }
}