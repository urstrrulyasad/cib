CREATE SCHEMA IF NOT EXISTS cib_identity;

CREATE TABLE cib_identity.users (
    id              UUID PRIMARY KEY,
    corporate_id    UUID NOT NULL,
    email           VARCHAR(254) NOT NULL UNIQUE,
    display_name    VARCHAR(120) NOT NULL,
    password_hash   TEXT,
    auth_epoch      BIGINT NOT NULL DEFAULT 1,
    failed_attempts INT NOT NULL DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    status          VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cib_identity.mfa_factors (
    id               UUID PRIMARY KEY,
    user_id          UUID NOT NULL REFERENCES cib_identity.users(id),
    factor_type      VARCHAR(24) NOT NULL, -- TOTP | WEBAUTHN
    encrypted_secret TEXT NOT NULL,        -- AES-256-GCM envelope ciphertext
    iv_b64           VARCHAR(32) NOT NULL,
    last_used_step   BIGINT NOT NULL DEFAULT -1,
    verified         BOOLEAN NOT NULL DEFAULT FALSE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cib_identity.oauth_clients (
    client_id       VARCHAR(64) PRIMARY KEY,
    client_name     VARCHAR(120) NOT NULL,
    redirect_uris   TEXT NOT NULL,
    require_pkce    BOOLEAN NOT NULL DEFAULT TRUE,
    confidential    BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cib_identity.authorization_codes (
    code_hash       VARCHAR(128) PRIMARY KEY,
    client_id       VARCHAR(64) NOT NULL REFERENCES cib_identity.oauth_clients(client_id),
    user_id         UUID NOT NULL REFERENCES cib_identity.users(id),
    code_challenge  VARCHAR(128) NOT NULL,
    challenge_method VARCHAR(12) NOT NULL DEFAULT 'S256',
    oidc_nonce      VARCHAR(128) NOT NULL,
    mfa_verified    BOOLEAN NOT NULL DEFAULT FALSE,
    consumed        BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at      TIMESTAMPTZ NOT NULL
);

CREATE TABLE cib_identity.sessions (
    id              UUID PRIMARY KEY,
    user_id         UUID NOT NULL REFERENCES cib_identity.users(id),
    corporate_id    UUID NOT NULL,
    family_id       UUID NOT NULL,
    auth_epoch      BIGINT NOT NULL,
    acr             VARCHAR(64) NOT NULL,
    amr             TEXT NOT NULL,
    device_label    VARCHAR(120) NOT NULL,
    revoked         BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cib_identity.refresh_tokens (
    token_hash      VARCHAR(128) PRIMARY KEY,
    family_id       UUID NOT NULL,
    session_id      UUID NOT NULL REFERENCES cib_identity.sessions(id),
    redeemed        BOOLEAN NOT NULL DEFAULT FALSE,
    revoked         BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cib_identity.step_up_challenges (
    id              UUID PRIMARY KEY,
    session_id      UUID NOT NULL REFERENCES cib_identity.sessions(id),
    purpose         VARCHAR(64) NOT NULL,
    verified        BOOLEAN NOT NULL DEFAULT FALSE,
    consumed        BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cib_identity.signing_keys (
    kid             VARCHAR(64) PRIMARY KEY,
    algorithm       VARCHAR(24) NOT NULL,
    public_jwk      JSONB NOT NULL,
    status          VARCHAR(24) NOT NULL, -- STAGED | ACTIVE_SIGNING | VERIFY_ONLY | RETIRED | COMPROMISED
    rotated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cib_identity.security_events (
    id              UUID PRIMARY KEY,
    user_id         UUID,
    corporate_id    UUID,
    event_type      VARCHAR(64) NOT NULL,
    outcome         VARCHAR(24) NOT NULL,
    correlation_id  VARCHAR(64) NOT NULL,
    detail          VARCHAR(256) NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
