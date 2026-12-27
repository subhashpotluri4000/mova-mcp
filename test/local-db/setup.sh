#!/bin/sh
# Builds the two local test databases again from scratch. Needs Postgres on 127.0.0.1:55432 with a "postgres" user.
# Only ever for that local server: it deletes and recreates mova_test and mova_guard.
set -e
cd "$(dirname "$0")"
sql() { psql -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 55432 -U postgres "$@"; }
export PGOPTIONS='-c client_min_messages=warning'
sql -d postgres -c 'drop database if exists mova_test' -c 'drop database if exists mova_guard' \
  -c 'drop role if exists authenticator' -c 'drop role if exists anon' -c 'drop role if exists authenticated'
sql -d postgres -c 'create database mova_test'
sql -d mova_test -f schema.sql -f seed.sql -f writes.sql
sql -d mova_test -1 -f ../../database/ai-app-guard.sql
# The guard tests change data, so they get their own copy.
sql -d postgres -c 'create database mova_guard template mova_test'
# The tool tests ask hundreds of questions a minute. The real limit is tested in mova_guard.
sql -d mova_test -c 'create or replace function public.mcp_take_turn() returns integer language sql as $$ select 0 $$'
