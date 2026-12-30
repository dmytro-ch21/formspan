UPDATE feature_flags SET enabled = FALSE, updated_at = now() WHERE key = 'profile_pages';
