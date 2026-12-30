-- N588 (#1317): turn the year recap on. GET /v1/recaps/{year} still answers 404
-- until that year is over, so nothing shows before 1 January.
--
-- A migration runs everywhere it is applied, not only on staging. To turn the
-- recap off again, set enabled = FALSE on this row.
INSERT INTO feature_flags (key, enabled, description) VALUES
    ('year_recap', TRUE, 'The year recap: GET /v1/recaps/{year} and the story it drives on the phone.')
ON CONFLICT (key) DO UPDATE SET enabled = TRUE, updated_at = now();
