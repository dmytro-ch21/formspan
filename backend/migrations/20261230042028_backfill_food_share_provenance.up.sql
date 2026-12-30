-- N587 (#1304): food accepted before N532 carries no provenance, so "Shared
-- with you" could not list it. The accepted share row still says who sent it,
-- when, and which copy it made.
--
-- Only fills rows that have none, and only the recipient's own copy. A share
-- the recipient has since cleared has no row left to read, and stays unmarked.
UPDATE nutrition_foods f
SET shared_by_user_id = s.from_user_id,
    shared_at = s.accepted_at
FROM shares s
WHERE s.status = 'accepted'
  AND s.resource_type IN ('nutrition_entry', 'nutrition_food', 'nutrition_day')
  AND s.copied_resource_id = f.id::text
  AND s.to_user_id = f.user_id
  AND f.shared_at IS NULL;
