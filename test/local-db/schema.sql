-- A local copy of the parts of MOVA's database that this server reads, for tests only.
-- Tables, functions and rules were copied from the live project on 2026-12-25 and 2026-12-26. Never run this on MOVA.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role authenticator login noinherit password 'local-test-only';
grant anon, authenticated, service_role to authenticator;

-- Supabase hands every new table and function to these roles by default, so the tests do too.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create schema auth;
create schema private;
grant usage on schema auth, private, public to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as
  $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;

create table public.profiles (
  id uuid primary key, email text not null, name text not null, role text not null default 'CLIENT',
  title text, company text, color text not null default '#4f46e5', created_at timestamptz not null default now());
create table public.projects (
  id uuid primary key default gen_random_uuid(), name text not null, slug text unique not null, key text unique not null,
  type text not null, status text not null default 'ACTIVE', client text, color text not null default '#4f46e5',
  description text not null, created_by uuid references public.profiles, created_at timestamptz not null default now(),
  task_counter integer not null default 0);
create table public.project_members (
  id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects,
  user_id uuid not null references public.profiles, role_override text, is_project_lead boolean not null default false,
  joined_at timestamptz not null default now());
create table public.sprints (
  id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects, name text not null,
  goal text not null default '', starts_at date not null, ends_at date not null check (ends_at >= starts_at),
  state text not null default 'PLANNED', created_at timestamptz not null default now());
create unique index sprints_one_active on public.sprints (project_id) where state = 'ACTIVE';
create table public.tasks (
  id uuid primary key default gen_random_uuid(), key text not null, project_id uuid not null references public.projects,
  title text not null, description text not null default '', client_description text not null default '',
  status text not null default 'BACKLOG', priority text not null default 'MEDIUM', tag text not null default 'FEATURE',
  is_visible_to_client boolean not null default false,
  reporter_id uuid constraint tasks_reporter_id_fkey references public.profiles,
  assignee_id uuid constraint tasks_assignee_id_fkey references public.profiles,
  sprint_id uuid constraint tasks_sprint_fk references public.sprints,
  estimated_hours numeric, due_date date, created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(), approved_at timestamptz, pr_url text, unique (project_id, key),
  check (char_length(btrim(title)) between 3 and 120), check (char_length(description) <= 4000),
  check (char_length(client_description) <= 1000), check (estimated_hours >= 0),
  check (status in ('BACKLOG', 'IN_PROGRESS', 'CODE_REVIEW', 'UAT', 'DONE')),
  check (priority in ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')), check (tag in ('FEATURE', 'BUG', 'HOTFIX', 'CHORE')));
create table public.activity (
  id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects,
  actor_id uuid default auth.uid() constraint activity_actor_id_fkey references public.profiles,
  text text not null check (char_length(text) between 1 and 600), task_key text, visible_to_client boolean not null default false,
  kind text, pct integer, to_status text, detail text, at timestamptz not null default now());
create table public.time_logs (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null constraint time_logs_task_id_fkey references public.tasks,
  project_id uuid not null references public.projects,
  user_id uuid not null constraint time_logs_user_id_fkey references public.profiles,
  hours_spent numeric not null check (hours_spent > 0 and hours_spent <= 24), is_billable boolean not null default true,
  description text not null check (char_length(btrim(description)) between 3 and 200), logged_at timestamptz not null default now());
create table public.messages (
  id uuid primary key default gen_random_uuid(), conversation_id text not null, kind text not null check (kind in ('internal', 'updates', 'dm')),
  project_id uuid references public.projects, dm_a uuid constraint messages_dm_a_fkey references public.profiles,
  dm_b uuid constraint messages_dm_b_fkey references public.profiles,
  sender_id uuid not null constraint messages_sender_id_fkey references public.profiles,
  body text not null check (char_length(btrim(body)) between 1 and 2000), created_at timestamptz not null default now(),
  check ((kind = 'dm' and project_id is null and dm_a < dm_b) or (kind <> 'dm' and project_id is not null and dm_a is null and dm_b is null)));
create table public.notifications (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references public.profiles, project_id uuid references public.projects,
  type text not null, title text not null, body text not null default '', ref text, read boolean not null default false,
  created_at timestamptz not null default now());

create function public.is_admin() returns boolean language sql stable security definer set search_path to 'public' as
  $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'ADMIN'); $$;
create function private.is_project_member(pid uuid) returns boolean language sql stable security definer set search_path to '' as
  $$ select exists (select 1 from public.project_members where project_id = pid and user_id = (select auth.uid())); $$;
create function private.my_role() returns text language sql stable security definer set search_path to '' as
  $$ select role from public.profiles where id = (select auth.uid()); $$;
create function private.can_see_profile(other uuid) returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.project_members a
    join public.project_members b on a.project_id = b.project_id
    join public.profiles op on op.id = b.user_id
    where a.user_id = (select auth.uid()) and b.user_id = other
      and ((select role from public.profiles where id = (select auth.uid())) <> 'CLIENT' or op.role = 'CLIENT' or b.is_project_lead)); $$;

create function private.can_dm(a uuid, b uuid) returns boolean language sql stable security definer set search_path to '' as
  $$ select a is not null and b is not null and a <> b; $$; -- simplified: direct messages are never offered
create function private.can_read_chat(p_kind text, p_project uuid, p_a uuid, p_b uuid) returns boolean
  language plpgsql stable security definer set search_path to '' as $$
declare me uuid := (select auth.uid()); r text; proj record;
begin
  if me is null then return false; end if;
  select role into r from public.profiles where id = me;
  if r is null then return false; end if;
  if p_kind = 'dm' then
    return me in (p_a, p_b) and private.can_dm(p_a, p_b);
  end if;
  select id, type, status into proj from public.projects where id = p_project;
  if proj.id is null then return false; end if;
  if p_kind = 'internal' then
    if r = 'ADMIN' then return true; end if;
    return r = 'DEV' and exists (select 1 from public.project_members m where m.project_id = p_project and m.user_id = me);
  end if;
  if p_kind = 'updates' then
    if proj.type <> 'CLIENT_WORK' then return false; end if;
    if r = 'ADMIN' then return true; end if;
    return exists (select 1 from public.project_members m where m.project_id = p_project and m.user_id = me);
  end if;
  return false;
end $$;

alter table public.sprints enable row level security;
alter table public.activity enable row level security;
alter table public.time_logs enable row level security;
alter table public.messages enable row level security;
alter table public.notifications enable row level security;
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.tasks enable row level security;
create policy "read own profile or admin reads all" on public.profiles for select to authenticated using (id = (select auth.uid()) or is_admin());
create policy "read teammates" on public.profiles for select to authenticated using (private.can_see_profile(id));
create policy "see my projects" on public.projects for select to authenticated using (is_admin() or private.is_project_member(id));
create policy "see members of my projects" on public.project_members for select to authenticated using (is_admin() or private.is_project_member(project_id));
create policy "see my tasks" on public.tasks for select to authenticated using
  (is_admin() or (private.is_project_member(project_id) and (private.my_role() <> 'CLIENT' or is_visible_to_client)));
-- MOVA took these back and granted column by column (see writes.sql).
revoke all on all tables in schema public from anon, authenticated;
grant select on public.profiles to authenticated;
grant select on public.projects, public.project_members, public.tasks to anon, authenticated;
create policy "staff see sprints" on public.sprints for select to authenticated using
  (is_admin() or (private.is_project_member(project_id) and private.my_role() <> 'CLIENT'));
create policy "staff see time logs" on public.time_logs for select to authenticated using
  (is_admin() or (private.is_project_member(project_id) and private.my_role() <> 'CLIENT'));
create policy "see my activity" on public.activity for select to authenticated using
  (is_admin() or (private.is_project_member(project_id) and (private.my_role() <> 'CLIENT' or (visible_to_client and (task_key is null or exists
    (select 1 from tasks t where t.project_id = activity.project_id and t.key = activity.task_key and t.is_visible_to_client))))));
create policy "read allowed conversations" on public.messages for select to authenticated using (private.can_read_chat(kind, project_id, dm_a, dm_b));
create policy "read own notifications" on public.notifications for select to authenticated using (user_id = (select auth.uid()));
grant select on public.sprints, public.time_logs, public.activity to anon, authenticated;
grant select on public.messages, public.notifications to authenticated;
