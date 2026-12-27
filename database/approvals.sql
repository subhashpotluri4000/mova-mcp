-- MOVA MCP, Phase 4: drafts that wait for approval, and a log of every AI question.
-- Run once, after ai-app-guard.sql. approvals-undo.sql takes it out again. No existing data is touched.
--
-- An AI app can only save a draft (mcp_propose). MOVA changes when the person approves it on the Approvals page
-- (mcp_decide), which needs their own MOVA sign-in: a token with a client_id is refused.
set local lock_timeout = '5s';

create table public.mcp_actions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles on delete cascade,
  project_id uuid not null references public.projects on delete cascade,
  kind text not null check (kind in ('create_task', 'update_task', 'log_time', 'chat_message', 'client_decision')),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 20000),
  ai_app text check (char_length(ai_app) <= 200),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  result text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  decided_at timestamptz
);
create index mcp_actions_user on public.mcp_actions (user_id, created_at desc);
create index mcp_actions_project on public.mcp_actions (project_id);

create table public.mcp_audit (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid not null, -- not a reference, so the log outlives the account
  ai_app text,
  tool text not null,
  project_key text,
  outcome text not null check (outcome in ('ok', 'refused', 'error')),
  ms integer not null
);
create index mcp_audit_user on public.mcp_audit (user_id, at desc);

-- Read only for everyone. Rows are written by the functions below and nothing else, not even the master key.
alter table public.mcp_actions enable row level security;
alter table public.mcp_audit enable row level security;
revoke all on public.mcp_actions, public.mcp_audit from public, anon, authenticated, service_role;
grant select on public.mcp_actions, public.mcp_audit to authenticated;
-- People see their own rows. Admins see all of them, but only in MOVA itself: an admin's AI app sees just theirs.
create policy "own drafts, admins all" on public.mcp_actions for select to authenticated
  using (user_id = (select auth.uid()) or ((select public.is_admin()) and (select auth.jwt() ->> 'client_id') is null));
create policy "own log, admins all" on public.mcp_audit for select to authenticated
  using (user_id = (select auth.uid()) or ((select public.is_admin()) and (select auth.jwt() ->> 'client_id') is null));

create function private.mcp_audit_is_final() returns trigger language plpgsql set search_path to '' as $$
begin
  raise exception 'The activity log cannot be changed.';
end $$;
create trigger mcp_audit_is_final before update or delete or truncate on public.mcp_audit
  for each statement execute function private.mcp_audit_is_final();

-- Saves a draft for the signed-in person, always as "pending". Unknown or missing details are refused,
-- so the Approvals page can show everything a draft holds.
create function public.mcp_propose(p_project uuid, p_kind text, p_payload jsonb)
returns uuid language plpgsql security definer set search_path to '' as $$
declare
  me uuid := auth.uid();
  needed text[]; allowed text[]; new_id uuid;
begin
  if me is null then raise exception 'Please sign in first.'; end if;
  if not exists (select 1 from public.projects where id = p_project and status = 'ACTIVE')
     or not (public.is_admin() or private.is_project_member(p_project)) then
    raise exception 'That project was not found, or it is archived.';
  end if;
  case p_kind
    when 'create_task' then
      needed := '{title,priority,tag}'; allowed := '{title,description,priority,tag,assignee_id,due_date}';
    when 'update_task' then
      needed := '{task_id}'; allowed := '{task_id,status,assignee_id,priority,due_date,sprint_id}';
    when 'log_time' then
      needed := '{task_id,hours,description,is_billable}'; allowed := needed;
    when 'chat_message' then
      needed := '{channel,body}'; allowed := needed;
    when 'client_decision' then
      needed := '{task_id,decision}'; allowed := '{task_id,decision,feedback}';
    else raise exception 'Unknown kind of draft.';
  end case;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or not p_payload ?& needed or p_payload - allowed <> '{}'
     or exists (select 1 from jsonb_each(p_payload) where jsonb_typeof(value) in ('object', 'array')) then
    raise exception 'This draft is not in the right form.';
  end if;
  -- Invisible characters that reorder or hide text could make a draft read differently from what it does.
  -- The two "joiners" (200C, 200D) stay allowed: Telugu, Hindi and many emoji need them.
  if p_payload::text ~ U&'[\200B\200E\200F\202A-\202E\2060-\2069\FEFF]' then
    raise exception 'This draft contains hidden characters. Write it again without them.';
  end if;
  if (select count(*) from public.mcp_actions where user_id = me and status = 'pending' and expires_at > now()) >= 30 then
    raise exception 'There are already 30 drafts waiting. Approve or reject some first.';
  end if;
  insert into public.mcp_actions (user_id, project_id, kind, payload, ai_app)
  values (me, p_project, p_kind, p_payload, left(auth.jwt() ->> 'client_id', 200))
  returning id into new_id;
  return new_id;
end $$;

-- Marks the caller's own waiting draft as decided, once. Two clicks at the same moment: the second finds nothing.
create function private.mcp_close(p_action uuid, p_status text)
returns public.mcp_actions language plpgsql security definer set search_path to '' as $$
declare a public.mcp_actions;
begin
  if auth.jwt() ->> 'client_id' is not null then
    raise exception using errcode = '42501', message = 'AI apps cannot approve or reject drafts.';
  end if;
  update public.mcp_actions set status = p_status, decided_at = now()
  where id = p_action and user_id = auth.uid() and status = 'pending' and expires_at > now()
  returning * into a;
  if a.id is null then raise exception 'This draft was already decided, or it has expired.'; end if;
  return a;
end $$;

create function private.mcp_set_result(p_action uuid, p_result text)
returns void language sql security definer set search_path to '' as $$
  update public.mcp_actions set result = p_result
  where id = p_action and user_id = auth.uid() and status = 'approved' and result is null
    and auth.jwt() ->> 'client_id' is null;
$$;

-- Approve or reject. Runs with the caller's own rights, so MOVA's rules check the change again. If any part is
-- refused, everything is undone and the draft stays waiting. History lines are the ones MOVA's own site writes.
create function public.mcp_decide(p_action uuid, p_approve boolean)
returns text language plpgsql security invoker set search_path to '' as $$
declare
  me uuid := auth.uid();
  a public.mcp_actions; d jsonb; t public.tasks; was public.tasks; for_client boolean;
  outcome text; line text; minutes int; share int; step int;
  labels constant jsonb := '{"BACKLOG":"Backlog","IN_PROGRESS":"In Progress","CODE_REVIEW":"Code Review","UAT":"UAT","DONE":"Done",
    "LOW":"Low","MEDIUM":"Medium","HIGH":"High","CRITICAL":"Critical"}';
begin
  a := private.mcp_close(p_action, case when p_approve then 'approved' else 'rejected' end);
  if not p_approve then return 'Rejected'; end if;
  d := a.payload;

  if a.kind = 'create_task' then
    -- Hidden from the client until someone shows it in MOVA.
    insert into public.tasks (project_id, title, description, priority, tag, assignee_id, due_date, status, is_visible_to_client)
    values (a.project_id, btrim(d ->> 'title'), btrim(coalesce(d ->> 'description', '')), d ->> 'priority', d ->> 'tag',
      (d ->> 'assignee_id')::uuid, (d ->> 'due_date')::date, 'BACKLOG', false)
    returning * into t;
    insert into public.activity (project_id, actor_id, text, task_key)
    values (a.project_id, me, 'created this ' || lower(t.tag) || ' in Backlog', t.key);
    outcome := t.key || ' created';

  elsif a.kind = 'update_task' then
    select * into was from public.tasks where id = (d ->> 'task_id')::uuid and project_id = a.project_id for update;
    if was.id is null then raise exception 'You can no longer change this task.'; end if;
    update public.tasks set
      status = case when d ? 'status' then d ->> 'status' else status end,
      priority = case when d ? 'priority' then d ->> 'priority' else priority end,
      assignee_id = case when d ? 'assignee_id' then (d ->> 'assignee_id')::uuid else assignee_id end,
      due_date = case when d ? 'due_date' then (d ->> 'due_date')::date else due_date end,
      sprint_id = case when d ? 'sprint_id' then (d ->> 'sprint_id')::uuid else sprint_id end
    where id = was.id returning * into t;
    if t.id is null then raise exception 'You can no longer change this task.'; end if;
    if (t.status, t.priority, t.assignee_id, t.due_date, t.sprint_id) is not distinct from
       (was.status, was.priority, was.assignee_id, was.due_date, was.sprint_id) then
      raise exception 'The task already looks like this, so there is nothing to change.';
    end if;
    for_client := t.is_visible_to_client and exists (select 1 from public.projects where id = a.project_id and type = 'CLIENT_WORK');
    if t.status <> was.status then
      insert into public.activity (project_id, actor_id, text, task_key, visible_to_client, to_status) values (a.project_id, me,
        'moved from ' || (labels ->> was.status) || ' to ' || (labels ->> t.status), t.key, for_client, t.status);
    end if;
    foreach line in array array_remove(array[
      case when t.assignee_id is distinct from was.assignee_id then
        coalesce('assigned to ' || (select name from public.profiles where id = t.assignee_id), 'unassigned') end,
      case when t.priority <> was.priority then
        'changed priority ' || (labels ->> was.priority) || ' → ' || (labels ->> t.priority) end,
      case when t.due_date is distinct from was.due_date then coalesce('set the due date to ' || t.due_date, 'cleared the due date') end,
      case when t.sprint_id is distinct from was.sprint_id then
        coalesce('moved into ' || (select name from public.sprints where id = t.sprint_id), 'removed from its sprint') end
    ], null) loop
      insert into public.activity (project_id, actor_id, text, task_key) values (a.project_id, me, line, t.key);
    end loop;
    if for_client and t.status = 'DONE' and was.status <> 'DONE' then
      select round(count(*) filter (where status = 'DONE') * 100.0 / count(*)) into share
        from public.tasks where project_id = a.project_id and is_visible_to_client;
      foreach step in array array[25, 50, 75, 100] loop
        if share >= step and not exists
          (select 1 from public.activity where project_id = a.project_id and kind = 'MILESTONE' and pct = step) then
          insert into public.activity (project_id, actor_id, text, visible_to_client, kind, pct) values (a.project_id, me,
            'Milestone reached: ' || step || '% of deliverables approved.', true, 'MILESTONE', step);
        end if;
      end loop;
    end if;
    outcome := t.key || ' updated';

  elsif a.kind = 'log_time' then
    select * into t from public.tasks where id = (d ->> 'task_id')::uuid and project_id = a.project_id;
    if t.id is null then raise exception 'You can no longer see this task.'; end if;
    insert into public.time_logs (task_id, hours_spent, is_billable, description)
    values (t.id, (d ->> 'hours')::numeric, (d ->> 'is_billable')::boolean, btrim(d ->> 'description'));
    minutes := round((d ->> 'hours')::numeric * 60);
    insert into public.activity (project_id, actor_id, text, task_key) values (a.project_id, me,
      'logged ' || concat_ws(' ', nullif(minutes / 60, 0) || 'h', nullif(minutes % 60, 0) || 'm') || ' on', t.key);
    outcome := 'Time logged on ' || t.key;

  elsif a.kind = 'chat_message' then
    if d ->> 'channel' not in ('updates', 'internal') then raise exception 'Unknown channel.'; end if;
    insert into public.messages (kind, project_id, body) values (d ->> 'channel', a.project_id, d ->> 'body');
    outcome := 'Message sent';

  else -- client_decision: MOVA's own function does the checks, the change and the history
    select * into t from public.tasks where id = (d ->> 'task_id')::uuid and project_id = a.project_id;
    if t.id is null then raise exception 'You can no longer see this task.'; end if;
    perform public.client_decide_task(t.id, d ->> 'decision', d ->> 'feedback');
    outcome := t.key || case when d ->> 'decision' = 'APPROVE' then ' approved' else ': changes requested' end;
  end if;

  perform private.mcp_set_result(a.id, outcome);
  return outcome;
end $$;

-- One line in the log for the signed-in person. Past 200 lines a minute it stops adding, so nobody can fill the database.
create function public.mcp_log(p_tool text, p_project text, p_outcome text, p_ms integer)
returns void language sql security definer set search_path to '' as $$
  insert into public.mcp_audit (user_id, ai_app, tool, project_key, outcome, ms)
  select auth.uid(), left(auth.jwt() ->> 'client_id', 200), left(p_tool, 60), left(p_project, 10), p_outcome, greatest(p_ms, 0)
  where auth.uid() is not null
    and (select count(*) from public.mcp_audit where user_id = auth.uid() and at > now() - interval '1 minute') < 200;
$$;

revoke all on function public.mcp_propose, public.mcp_decide, public.mcp_log, private.mcp_close, private.mcp_set_result,
  private.mcp_audit_is_final from public, anon, authenticated, service_role;
grant execute on function public.mcp_propose, public.mcp_decide, public.mcp_log, private.mcp_close, private.mcp_set_result to authenticated;
