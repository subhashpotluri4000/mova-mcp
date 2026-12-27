# MOVA MCP

Lets an AI app such as Claude read and draft changes in [MOVA](https://mova-one-omega.vercel.app) projects and tasks as the person who signed in, with exactly the access they have in MOVA. MOVA is a project tracker for software teams and their clients.

**Status:** Phase 4 of 6. Built and tested on a local copy of MOVA's database; not live yet.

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

Five more tools only save a draft. Nothing changes until the person approves it on the Approvals page.

| Tool | What it drafts | For |
| --- | --- | --- |
| `propose_create_task` | A new task | Team |
| `propose_update_task` | A new status, assignee, priority, due date or sprint | Team |
| `propose_log_time` | A time entry | Team |
| `propose_chat_message` | A message to a project channel | Whoever can post there |
| `propose_client_decision` | An approval, or a request for changes | Clients |

`my_proposals` shows what happened to them.

Two ready-made prompts, `standup` and `sprint_review`, and two resources, `mova://project/{key}` and `mova://task/{key}`, use the same tools and limits.

## How access works

An AI app connects to `/api/mcp`, is told to sign in through MOVA's Supabase project (OAuth 2.1), and opens `/oauth/consent` on this site. The person signs in there and presses Allow or Deny. `/apps` lists connected apps and disconnects them.

1. Every request needs a valid MOVA sign-in token. Missing, expired, forged or changed tokens are refused before any tool runs.
2. The database is queried with that same token, so MOVA's row security decides what comes back. The server has no master key and refuses to start a request with one.
3. Row security hides whole tasks, not single fields. For clients, the server also leaves out internal descriptions, status, priority, tag and assignee, and shows MOVA's four client stages instead. Team members other than the project lead appear as "Project team", as in MOVA.
4. Task text is returned as marked, quoted data, because it can contain anything, including text aimed at an AI.
5. An AI app's token could also be used directly on MOVA's database, skipping this server. `database/ai-app-guard.sql` makes the database refuse every change made with such a token, including through database functions. It can still read what the person may read.
6. Each person can ask 60 questions a minute. The count is kept in the database, so it holds however many copies of the server run.
7. Drafts are approved on `/approvals` with a normal MOVA sign-in. The database refuses an AI app's token there, lets people decide only on their own drafts, once, within 24 hours, and makes the change with the person's own rights, so MOVA's rules check it again. The page describes a draft from its contents, never from the AI app's words, and blocks approval of anything it cannot show in full.
8. Every tool call is logged: who, which AI app, which tool and project, the outcome and how long it took. Nobody can edit or delete a line. People see their own lines and admins see all.

Not covered yet: an AI app that uses its token directly on the database, skipping this server, leaves no line in the log. A client's token used directly on the database can read the internal description of tasks the client can see. MOVA's site and this server both hide it; the fix belongs in MOVA. After disconnecting, an app can keep reading until its token runs out, at most an hour.

## Setting up sign-in

Order matters: the guard goes in before the OAuth server is switched on.

1. Run `database/ai-app-guard.sql`, then `database/approvals.sql`, on MOVA's Supabase project (each has an `-undo.sql`; undo in the opposite order).
2. Deploy this repo with `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` set.
3. In Supabase, set the Site URL to this site, add MOVA's address to the redirect URLs, then turn on the OAuth server with the path `/oauth/consent` and dynamic client registration. The home page passes MOVA's own email links on to MOVA.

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

`npm run lint` and `npm run typecheck` look for mistakes in the code. `npm test` runs the sign-in tests. The access tests need a local Postgres on port 55432, filled by `test/local-db/setup.sh`, and the path to [PostgREST](https://github.com/PostgREST/postgrest/releases) in `TEST_POSTGREST`. Run the setup again before each run, because some tests change data. Without it they show as skipped. `test/browser/connect.mjs` runs the whole sign-in in a real browser; its first lines say what it needs.

`demo/` holds the fictional data for MOVA's Demo Project, with a script that takes it out again. Neither runs by itself.
