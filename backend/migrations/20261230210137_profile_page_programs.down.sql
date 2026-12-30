ALTER TABLE profile_page_settings DROP COLUMN IF EXISTS programs, DROP COLUMN IF EXISTS recipes;
ALTER TABLE workouts
    DROP CONSTRAINT IF EXISTS workouts_share_provenance_paired,
    DROP COLUMN IF EXISTS shared_by_user_id,
    DROP COLUMN IF EXISTS shared_at;
