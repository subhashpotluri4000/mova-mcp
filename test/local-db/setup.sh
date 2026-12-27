#!/bin/sh
# Builds the three local test databases again from scratch. Needs Postgres on 127.0.0.1:55432 with a "postgres" user.
# Only ever for that local server: it deletes and recreates mova_test, mova_guard and mova_approvals.
set -e
cd "$(dirname "$0")"
sql() { psql -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 55432 -U postgres "$@"; }
export PGOPTIONS='-c client_min_messages=warning'
sql -d postgres -c 'drop database if exists mova_test' -c 'drop database if exists mova_guard' \
  -c 'drop database if exists mova_approvals' \
  -c 'drop role if exists authenticator' -c 'drop role if exists anon' -c 'drop role if exists authenticated' -c 'drop role if exists service_role'
sql -d postgres -c 'create database mova_test'
sql -d mova_test -f schema.sql -f seed.sql -f writes.sql
sql -d mova_test -1 -f ../../database/ai-app-guard.sql
sql -d mova_test -1 -f ../../database/approvals.sql
# The guard and approval tests change data, so each gets its own copy.
sql -d postgres -c 'create database mova_guard template mova_test' -c 'create database mova_approvals template mova_test'
# These tests ask hundreds of questions a minute. The real limit is tested in mova_guard.
for db in mova_test mova_approvals; do
  sql -d $db -c 'create or replace function public.mcp_take_turn() returns integer language sql as $$ select 0 $$'
done
sql -d mova_approvals -c "insert into public.mcp_actions (user_id, project_id, kind, payload, created_at, expires_at)
  select id, '10000000-0000-4000-8000-000000000001', 'chat_message', '{\"channel\": \"updates\", \"body\": \"An old draft\"}',
    now() - interval '25 hours', now() - interval '1 hour' from public.profiles where email = 'dev@test.local'"
