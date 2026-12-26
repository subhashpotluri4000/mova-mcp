# MOVA MCP

Lets an AI app such as Claude read [MOVA](https://mova-one-omega.vercel.app) projects and tasks as the person who signed in, with exactly the access they have in MOVA. MOVA is a project tracker for software teams and their clients.

**Status:** Phase 2 of 6. All ten reading tools run locally. Sign-in through the AI app, drafted changes with approval, the audit log and the live deploy come later.

## Tools

| Tool | What it answers |
| --- | --- |
| `whoami` | Your name, role and projects |
| `list_projects` | Your projects, with total, open and overdue task counts |
| `search_tasks` | Tasks by project, words, stage, status, priority, tag, assignee or due date |
| `whats_overdue` | Open tasks past their due date, oldest first |
| `project_summary` | One project at a glance, with its latest activity |
| `get_task` | One task with its history |
| `sprint_summary` | Tasks done, hours estimated and logged, and tasks at risk with the reason (team only) |
| `time_report` | Hours by person and task between two dates (team only; admins also see the billable split) |
| `read_chat` | A project's updates channel, or its internal channel (team only). Direct messages are never offered |
| `my_notifications` | Your unread notifications |

Two ready-made prompts, `standup` and `sprint_review`, and two resources, `mova://project/{key}` and `mova://task/{key}`, use the same tools and limits.

## How access works

1. Every request needs a valid MOVA sign-in token. Missing, expired, forged or changed tokens are refused before any tool runs.
2. The database is queried with that same token, so MOVA's row security decides what comes back. The server has no master key and refuses to start a request with one.
3. Row security hides whole tasks, not single fields. For clients, the server also leaves out internal descriptions, status, priority, tag and assignee, and shows MOVA's four client stages instead. Team members other than the project lead appear as "Project team", as in MOVA.
4. Task text is returned as marked, quoted data, because it can contain anything, including text aimed at an AI.

## Run it

Needs Node 20.12 or newer.

```
npm ci
copy .env.example .env.local     (then fill in the demo accounts)
npm run dev                      starts http://127.0.0.1:3000/api/mcp
npm run check                    compares every tool with MOVA's own data (read only)
npm run token -- dev             prints a one-hour token (dev or client)
```

On Windows, `START-MOVA-MCP.bat` and `CHECK.bat` do the same with a double-click.

To look around by hand: `npx @modelcontextprotocol/inspector`, then connect to the address above with the header `Authorization: Bearer <token>`.

## Tests

`npm run lint` and `npm run typecheck` look for mistakes in the code. `npm test` runs the sign-in tests. The access tests need a local Postgres on port 55432 with a `mova_test` database loaded from `test/local-db/schema.sql` and `seed.sql`, and the path to [PostgREST](https://github.com/PostgREST/postgrest/releases) in `TEST_POSTGREST`. Without it they show as skipped.

`demo/` holds the fictional data for MOVA's Demo Project, with a script that takes it out again. Neither runs by itself.
