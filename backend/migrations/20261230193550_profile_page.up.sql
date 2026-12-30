-- N604: what an athlete's friends see on their profile page. No row means the
-- defaults below; weight is health data and starts off.
CREATE TABLE profile_page_settings (
    user_id    TEXT PRIMARY KEY,
    belt       BOOLEAN NOT NULL DEFAULT TRUE,
    badges     BOOLEAN NOT NULL DEFAULT TRUE,
    records    BOOLEAN NOT NULL DEFAULT TRUE,
    training   BOOLEAN NOT NULL DEFAULT TRUE,
    weight     BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Off until the phone can show an athlete these switches (N605): defaults that
-- are on must not expose anything to somebody who cannot yet turn them off.
INSERT INTO feature_flags (key, enabled, description)
VALUES ('profile_pages', FALSE, 'Friends can see the sections of each other''s profile pages')
ON CONFLICT (key) DO NOTHING;
