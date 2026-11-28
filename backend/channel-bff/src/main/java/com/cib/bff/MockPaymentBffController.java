package com.cib.bff;

import com.cib.bff.upstream.JsonUpstreamClient;
import java.net.URI;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/** Mock-only routes; destination and paths are not supplied by the caller. */
@Profile("mock & !production")
@RestController
@RequestMapping("/api/mock/v1")
public class MockPaymentBffController {
    private static final Logger LOG = LoggerFactory.getLogger(MockPaymentBffController.class);
    private static final Set<Integer> STATUSES = Set.of(200, 201, 400, 404, 409, 413, 429);
    private final URI origin;
    private final JsonUpstreamClient upstream;

    public MockPaymentBffController(@Value("${cib.mock-base-url}") String url, JsonUpstreamClient upstream) {
        this.origin = JsonUpstreamClient.origin(url);
        this.upstream = upstream;
    }

    @GetMapping(value = "/catalog", produces = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<String> catalog() { return forward("/api/mock/v1/catalog", null, null); }

    @PostMapping(value = "/payments", consumes = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<String> submit(@RequestHeader("Idempotency-Key") String key, @RequestBody String body) {
        if (!key.matches("[a-zA-Z0-9_-]{1,100}")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid demo idempotency key");
        }
        return forward("/api/mock/v1/payments", body, key);
    }

    @GetMapping(value = "/payments/{id}", produces = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<String> payment(@PathVariable UUID id) {
        return forward("/api/mock/v1/payments/" + id, null, null);
    }

    @PostMapping(value = "/payments/{id}/decision", consumes = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<String> decide(@PathVariable UUID id, @RequestBody String body) {
        return forward("/api/mock/v1/payments/" + id + "/decision", body, null);
    }

    private ResponseEntity<String> forward(String path, String body, String key) {
        LOG.atDebug().addKeyValue("event", "mock_request_forwarded")
                .addKeyValue("method", body == null ? "GET" : "POST")
                .log("Forwarding to fixed simulation upstream");
        return upstream.exchange(origin.resolve(path), body, key, STATUSES);
    }
}