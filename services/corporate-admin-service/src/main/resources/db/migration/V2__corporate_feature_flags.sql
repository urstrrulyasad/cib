CREATE TABLE IF NOT EXISTS cib_corporate.corporate_feature_flags (
    corporate_id          UUID NOT NULL REFERENCES cib_corporate.corporates(id),
    feature_key           VARCHAR(64) NOT NULL,
    menu_key              VARCHAR(32) NOT NULL,
    category              VARCHAR(32) NOT NULL,
    display_name          VARCHAR(120) NOT NULL,
    description           VARCHAR(255) NOT NULL,
    parent_feature_key    VARCHAR(64),
    enabled               BOOLEAN NOT NULL DEFAULT TRUE,
    core_required         BOOLEAN NOT NULL DEFAULT FALSE,
    updated_by_subject_id UUID,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (corporate_id, feature_key)
);

CREATE INDEX IF NOT EXISTS idx_corp_feature_flags_menu
    ON cib_corporate.corporate_feature_flags (corporate_id, menu_key, enabled);
