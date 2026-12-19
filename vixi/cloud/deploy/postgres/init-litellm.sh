#!/bin/sh
# First start only (empty data directory): a separate database and role for LiteLLM, so the model
# proxy can never read the accounts tables and the accounts role never owns LiteLLM's.
set -eu
: "${LITELLM_DB_PASSWORD:?LITELLM_DB_PASSWORD is required}"
psql -v ON_ERROR_STOP=1 -v pw="$LITELLM_DB_PASSWORD" --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
CREATE ROLE litellm LOGIN PASSWORD :'pw';
CREATE DATABASE litellm OWNER litellm;
REVOKE ALL ON DATABASE litellm FROM PUBLIC;
REVOKE ALL ON DATABASE vixi FROM PUBLIC;
SQL
