-- Fixture structural migration for the "e2e-alpha" module: proves `runMigrations` applies a
-- manifest-declared migration file exactly once, tracked alongside core's own migrations in the
-- shared `schema_migrations` table.
CREATE TABLE IF NOT EXISTS e2e_alpha_marker (
  id int PRIMARY KEY
);
