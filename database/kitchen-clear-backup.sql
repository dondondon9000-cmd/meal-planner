-- Staged migration. Not applied to production. Backup rows remain private.
CREATE TABLE IF NOT EXISTS household_kitchen_clear_backup (
 id text PRIMARY KEY,
 household_key text NOT NULL,
 pantry jsonb NOT NULL,
 entries jsonb NOT NULL,
 household_revision bigint NOT NULL,
 draft_revision bigint NOT NULL,
 scope text NOT NULL CHECK(scope IN ('placed_only','all_inventory')),
 source_digest text NOT NULL,
 result_digest text NOT NULL,
 removed_count integer NOT NULL CHECK(removed_count>0),
 removed_locations jsonb NOT NULL,
 restored_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS kitchen_clear_latest ON household_kitchen_clear_backup(household_key,created_at DESC,id DESC);

-- Shared reservation prevents unlimited password guessing across instances.
CREATE TABLE IF NOT EXISTS household_kitchen_stepup_limit (
 household_key text PRIMARY KEY,
 window_start timestamptz NOT NULL,
 attempts integer NOT NULL CHECK(attempts BETWEEN 1 AND 5)
);

-- A clear or restore invalidates automatic rebasing of old device-only draft edits.
ALTER TABLE household_pantry_draft ADD COLUMN IF NOT EXISTS clear_epoch bigint NOT NULL DEFAULT 0;
