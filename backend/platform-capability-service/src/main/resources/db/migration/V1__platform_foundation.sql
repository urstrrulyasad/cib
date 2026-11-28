-- New-product schema only. Never apply this migration to the legacy Oracle schemas.
CREATE TABLE platform_capability (
    capability_code VARCHAR(80) PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    version INTEGER NOT NULL DEFAULT 0
);