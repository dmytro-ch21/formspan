-- N606: programs and recipes on a profile page. FALSE for rows that already
-- exist and for a client that does not send them: an athlete who saved before
-- these switches existed never saw them.
ALTER TABLE profile_page_settings
    ADD COLUMN programs BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN recipes  BOOLEAN NOT NULL DEFAULT FALSE;
