-- N605: the phone can now show an athlete their switches, and friends see
-- nothing of anyone's until they have saved them.
UPDATE feature_flags SET enabled = TRUE, updated_at = now() WHERE key = 'profile_pages';
