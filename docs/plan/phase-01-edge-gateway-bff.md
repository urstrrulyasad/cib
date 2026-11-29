# Phase 1 — Edge Gateway, Reactive Channel BFF & Platform Web Standards

**Services**: `cib-api-gateway` (WebFlux), `cib-channel-bff` (WebFlux), `platform-web-starter`  
**Concurrency**: Spring Boot 4.0.x + Project Reactor (Netty non-blocking event loop)

---

## 1. Functional Requirements

- **REQ-P1-001 (Single Edge Entry)**: All browser and mobile client traffic enters strictly through `cib-api-gateway` and `cib-channel-bff`. Internal domain microservices bind to private cluster/VPC networks only and reject unauthenticated external ingress.
- **REQ-P1-002 (Reactive BFF Aggregation)**: `cib-channel-bff` uses non-blocking `WebClient` with bounded connection pools, strict per-call timeouts (connect 1s, read/total 3s–5s; 30s for AI streaming), circuit breakers (Resilience4j), and `Mono.zip` fan-out to aggregate Treasury Hub views in a single client round-trip.
- **REQ-P1-003 (Opaque Session / Token Relay)**: The BFF implements the OAuth2 confidential client role (Backend-for-Frontend pattern). Refresh tokens and client private keys stay server-side; browsers hold only `HttpOnly; Secure; SameSite=Lax` host-only session cookies or short-lived memory-scoped tokens.
- **REQ-P1-004 (Fixed Origin Allowlisting)**: Upstream service URLs are injected via immutable startup config (`CIB_*_BASE_URL`). Callers can never supply target URLs, hosts, or redirect destinations (zero SSRF surface).
- **REQ-P1-005 (Platform Capabilities Endpoint)**: `GET /api/platform/capabilities` reports active product modules, enabled authentication/approval/AI capabilities, and environment banner metadata without leaking internal topology.

---

## 2. Non-Functional & Security Requirements

- **REQ-P1-006 (Bounded Ingress Payloads)**: Enforce configurable byte caps before JSON deserialization—`4096` bytes for standard commands, `65536` bytes for bulk payroll headers, and `5 MB` max multipart cap for invoice/trade document uploads to the AI parser. Oversized payloads return HTTP `413 Payload Too Large`.
- **REQ-P1-007 (Correlation ID Discipline)**: `RequestContextFilter` inspects `X-Correlation-ID`; if absent, duplicated, or not a valid UUID v4, it generates a fresh UUID, populates SLF4J MDC, and echoes `X-Correlation-ID` on all responses.
- **REQ-P1-008 (RFC 7807 Problem Details)**: All `4xx`/`5xx` responses emit `application/problem+json` containing `type`, `title`, `status`, `detail`, and `correlationId`. Stack traces, SQL errors, and upstream hostnames are never returned to clients.
- **REQ-P1-009 (Security Headers)**: Emit `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` on API responses, `Referrer-Policy: no-referrer`, and strict Content-Security-Policy on web responses.
- **REQ-P1-010 (Zero-PII Diagnostic Logging)**: Structured JSON logs record `event`, `method`, `routeTemplate`, `status`, `durationMs`, and `correlationId`. Request bodies, query parameters, IBANs, amounts, tokens, and user aliases are strictly excluded.

---

## 3. Acceptance Criteria

1. Concurrent fan-out requests to `/api/bff/v1/treasury/overview` complete under 250ms p95 under 500 concurrent virtual users.
2. Downstream timeouts or malformed JSON return sanitized `503 Service Unavailable` Problem Details with matching `X-Correlation-ID`.
3. Requests exceeding body byte caps fail with `413` before Jackson/deserialization runs.
