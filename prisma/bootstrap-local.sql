\set ON_ERROR_STOP on

-- Developer-only bootstrap. Never run this through npm install or application startup.
-- Refuse every pre-existing proposed name before changing any role or database.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('stitchtrack_mvp_dev_owner', 'stitchtrack_mvp_test_owner')
  ) OR EXISTS (
    SELECT 1 FROM pg_database
    WHERE datname IN ('stitchtrack_mvp_dev', 'stitchtrack_mvp_test')
  ) THEN
    RAISE EXCEPTION 'Bootstrap refused: a proposed name already exists. Choose fresh names; do not reuse or modify existing roles/databases.';
  END IF;
END;
$$;

CREATE ROLE stitchtrack_mvp_dev_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\password stitchtrack_mvp_dev_owner
CREATE ROLE stitchtrack_mvp_test_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\password stitchtrack_mvp_test_owner

-- CREATE DATABASE must run outside a transaction.
CREATE DATABASE stitchtrack_mvp_dev OWNER stitchtrack_mvp_dev_owner TEMPLATE template0 ENCODING 'UTF8';
CREATE DATABASE stitchtrack_mvp_test OWNER stitchtrack_mvp_test_owner TEMPLATE template0 ENCODING 'UTF8';

REVOKE ALL ON DATABASE stitchtrack_mvp_dev FROM PUBLIC;
REVOKE ALL ON DATABASE stitchtrack_mvp_test FROM PUBLIC;
REVOKE ALL ON DATABASE stitchtrack_mvp_dev FROM stitchtrack_mvp_test_owner;
REVOKE ALL ON DATABASE stitchtrack_mvp_test FROM stitchtrack_mvp_dev_owner;

\connect stitchtrack_mvp_dev
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO stitchtrack_mvp_dev_owner;

\connect stitchtrack_mvp_test
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO stitchtrack_mvp_test_owner;
