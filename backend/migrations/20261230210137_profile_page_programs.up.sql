-- N606: programs and recipes on a profile page. FALSE for rows that already
-- exist and for a client that does not send them: an athlete who saved before
-- these switches existed never saw them.
ALTER TABLE profile_page_settings
    ADD COLUMN programs BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN recipes  BOOLEAN NOT NULL DEFAULT FALSE;

-- Who a workout came from, as nutrition_foods records it: one somebody sent is
-- not the recipient's to publish on their page.
ALTER TABLE workouts
    ADD COLUMN shared_by_user_id TEXT,
    ADD COLUMN shared_at TIMESTAMPTZ;
ALTER TABLE workouts
    ADD CONSTRAINT workouts_share_provenance_paired
    CHECK ((shared_by_user_id IS NULL) = (shared_at IS NULL));

-- Copies already received, while their share rows still say so.
UPDATE workouts w SET shared_by_user_id = s.from_user_id, shared_at = s.accepted_at
FROM shares s
WHERE s.resource_type = 'workout' AND s.status = 'accepted'
  AND s.copied_resource_id = w.id AND s.to_user_id = w.owner_user_id;
