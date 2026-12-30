-- N600: an athlete's request to delete their account. The row lives for the
-- 30 days in which they can change their mind, then until their sign-in
-- identity is confirmed gone.
CREATE TABLE account_deletions (
    user_id         text PRIMARY KEY,
    requested_at    timestamptz NOT NULL DEFAULT now(),
    due_at          timestamptz NOT NULL,
    -- Set once the data is erased; from then on it cannot be cancelled.
    data_erased_at  timestamptz,
    last_attempt_at timestamptz
);
