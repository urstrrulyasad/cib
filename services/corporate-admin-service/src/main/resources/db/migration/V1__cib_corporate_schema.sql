CREATE SCHEMA IF NOT EXISTS cib_corporate;

CREATE TABLE cib_corporate.corporates (
    id                  UUID PRIMARY KEY,
    parent_corporate_id UUID REFERENCES cib_corporate.corporates(id),
    entity_tier         VARCHAR(24) NOT NULL DEFAULT 'HOLDING', -- HOLDING | SUBSIDIARY
    corporate_code      VARCHAR(32) NOT NULL UNIQUE,
    legal_name          VARCHAR(160) NOT NULL,
    base_currency       CHAR(3) NOT NULL,
    country_code        CHAR(2) NOT NULL,
    cif_reference       VARCHAR(64) NOT NULL UNIQUE,
    status              VARCHAR(24) NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | SUSPENDED
    version             BIGINT NOT NULL DEFAULT 1,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cib_corporate.departments (
    id                   UUID PRIMARY KEY,
    corporate_id         UUID NOT NULL REFERENCES cib_corporate.corporates(id),
    parent_department_id UUID REFERENCES cib_corporate.departments(id),
    code                 VARCHAR(32) NOT NULL,
    name                 VARCHAR(120) NOT NULL,
    cost_center          VARCHAR(32) NOT NULL,
    status               VARCHAR(24) NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | INACTIVE
    version              BIGINT NOT NULL DEFAULT 1,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_dept_code_per_corp UNIQUE (corporate_id, code),
    CONSTRAINT chk_dept_no_self_parent CHECK (parent_department_id IS NULL OR parent_department_id <> id)
);

CREATE TABLE cib_corporate.corporate_members (
    id                 UUID PRIMARY KEY,
    corporate_id       UUID NOT NULL REFERENCES cib_corporate.corporates(id),
    subject_id         UUID NOT NULL,
    department_id      UUID REFERENCES cib_corporate.departments(id),
    email              VARCHAR(254) NOT NULL,
    display_name       VARCHAR(120) NOT NULL,
    job_title          VARCHAR(120) NOT NULL,
    role_code          VARCHAR(32) NOT NULL, -- CORP_ADMIN | TREASURER | MAKER | CHECKER | AUDITOR | VIEWER
    approval_limit_usd NUMERIC(19, 2) NOT NULL DEFAULT 0,
    status             VARCHAR(24) NOT NULL DEFAULT 'PENDING_APPROVAL', -- ACTIVE | PENDING_APPROVAL | SUSPENDED
    version            BIGINT NOT NULL DEFAULT 1,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_member_subject_corp UNIQUE (corporate_id, subject_id),
    CONSTRAINT chk_member_limit_non_neg CHECK (approval_limit_usd >= 0)
);

CREATE TABLE cib_corporate.account_links (
    id               UUID PRIMARY KEY,
    corporate_id     UUID NOT NULL REFERENCES cib_corporate.corporates(id),
    member_id        UUID NOT NULL REFERENCES cib_corporate.corporate_members(id),
    account_id       VARCHAR(64) NOT NULL,
    account_kind     VARCHAR(16) NOT NULL, -- PHYSICAL | VIRTUAL
    permissions_json JSONB NOT NULL,
    status           VARCHAR(24) NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | REVOKED
    version          BIGINT NOT NULL DEFAULT 1,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_account_link_member UNIQUE (corporate_id, member_id, account_id)
);

CREATE TABLE cib_corporate.pending_admin_mutations (
    id                  UUID PRIMARY KEY,
    corporate_id        UUID NOT NULL REFERENCES cib_corporate.corporates(id),
    mutation_type       VARCHAR(32) NOT NULL, -- ONBOARD_MEMBER | UPDATE_MEMBER | UPDATE_ACCOUNT_LINK | SUSPEND_CORPORATE
    target_id           VARCHAR(64) NOT NULL,
    payload_json        JSONB NOT NULL,
    payload_hash        VARCHAR(128) NOT NULL,
    approval_request_id VARCHAR(64) NOT NULL,
    maker_subject_id    UUID NOT NULL,
    status              VARCHAR(24) NOT NULL DEFAULT 'PENDING_APPROVAL', -- PENDING_APPROVAL | APPLIED | REJECTED
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_at          TIMESTAMPTZ
);

CREATE TABLE cib_corporate.entitlement_snapshots (
    corporate_id     UUID NOT NULL,
    member_id        UUID NOT NULL,
    snapshot_version BIGINT NOT NULL DEFAULT 1,
    revoked          BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (corporate_id, member_id)
);

CREATE TABLE cib_corporate.outbox_events (
    id             UUID PRIMARY KEY,
    corporate_id   UUID NOT NULL,
    aggregate_type VARCHAR(48) NOT NULL,
    aggregate_id   VARCHAR(64) NOT NULL,
    event_type     VARCHAR(64) NOT NULL, -- CorporateUpdated | EntitlementChanged
    event_version  INT NOT NULL DEFAULT 1,
    payload_json   JSONB NOT NULL,
    correlation_id VARCHAR(64) NOT NULL,
    published      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
