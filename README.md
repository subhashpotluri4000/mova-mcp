# MOVA MCP

Lets an AI app such as Claude read [MOVA](https://mova-one-omega.vercel.app) projects and tasks as the person who signed in, with exactly the access they have in MOVA. MOVA is a project tracker for software teams and their clients.

**Status:** Phase 1 of 6. Four reading tools run locally. Sign-in through the AI app, drafted changes with approval, the audit log and the live deploy come later.

## Tools

| Tool | What it answers |
| --- | --- |
| `whoami` | Your name, role and projects |
| `list_projects` | Your projects, with total, open and overdue task counts |
| `search_tasks` | Tasks by project, words, stage, status, priority, tag, assignee or due date |
| `whats_overdue` | Open tasks past their due date, oldest first |

## How access works

1. Every request needs a valid MOVA sign-in token. Missing, expired, forged or changed tokens are refused before any tool runs.
2. The database is queried with that same token, so MOVA's row security decides what comes back. The server has no master key and refuses to start a request with one.
3. Row security hides whole tasks, not single fields. For clients, the server also leaves out internal descriptions, status, priority, tag and assignee, and shows MOVA's four client stages instead.
4. Task text is returned as marked, quoted data, because it can contain anything, including text aimed at an AI.

## Run it

Needs Node 20.12 or newer.

```
npm ci
copy .env.example .env.local     (then fill in the demo accounts)
npm run dev                      starts http://127.0.0.1:3000/api/mcp
npm run check                    runs the Phase 1 checklist against the running server
npm run token -- dev             prints a one-hour token (dev or client)
```

On Windows, `START-MOVA-MCP.bat` and `CHECK-PHASE-1.bat` do the same with a double-click.

To look around by hand: `npx @modelcontextprotocol/inspector`, then connect to the address above with the header `Authorization: Bearer <token>`.

## Tests

`npm run lint` and `npm run typecheck` look for mistakes in the code. `npm test` runs the sign-in tests. The access tests need a local Postgres on port 55432 with a `mova_test` database loaded from `test/local-db/schema.sql` and `seed.sql`, and the path to [PostgREST](https://github.com/PostgREST/postgrest/releases) in `TEST_POSTGREST`. Without it they show as skipped.
