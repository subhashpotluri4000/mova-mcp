-- A local copy of the parts of MOVA's database that Phase 1 reads, for tests only.
-- Tables, functions and rules were copied from the live project on 2026-12-25. Never run this on MOVA.
create role anon nologin;
create role authenticated nologin;
create role authenticator login noinherit password 'local-test-only';
grant anon, authenticated to authenticator;

create schema auth;
create schema private;
grant usage on schema auth, private, public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;

create table public.profiles (
  id uuid primary key, email text not null, name text not null, role text not null default 'CLIENT',
  title text, company text, color text not null default '#4f46e5', created_at timestamptz not null default now());
create table public.projects (
  id uuid primary key default gen_random_uuid(), name text not null, slug text unique not null, key text unique not null,
  type text not null, status text not null default 'ACTIVE', client text, color text not null default '#4f46e5',
  description text not null, created_by uuid references public.profiles, created_at timestamptz not null default now());
create table public.project_members (
  id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects,
  user_id uuid not null references public.profiles, role_override text, is_project_lead boolean not null default false,
  joined_at timestamptz not null default now());
create table public.tasks (
  id uuid primary key default gen_random_uuid(), key text not null, project_id uuid not null references public.projects,
  title text not null, description text not null default '', client_description text not null default '',
  status text not null default 'BACKLOG', priority text not null default 'MEDIUM', tag text not null default 'FEATURE',
  is_visible_to_client boolean not null default false,
  reporter_id uuid constraint tasks_reporter_id_fkey references public.profiles,
  assignee_id uuid constraint tasks_assignee_id_fkey references public.profiles,
  estimated_hours numeric, due_date date, created_at timestamptz not null default now());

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
grant select on public.profiles to authenticated;
grant select on public.projects, public.project_members, public.tasks to anon, authenticated;
