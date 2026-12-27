-- MOVA MCP, Phase 3: limits for AI apps on MOVA's database.
-- Run once, BEFORE Supabase's OAuth server is switched on. ai-app-guard-undo.sql takes it out again.
--
-- The token an AI app gets carries a client_id and otherwise has the person's full rights.
-- 1. A guard on every MOVA table refuses any change made with such a token, also through database functions.
-- 2. Row rules refuse the same changes, as a second layer.
-- 3. A counter limits how many questions one person's AI apps may ask per minute.
-- Reading, and everything people do in MOVA itself, stays as it is. No existing data is touched.
set local lock_timeout = '5s';

create function private.block_ai_app_changes() returns trigger language plpgsql set search_path to '' as $$
begin
  if nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'client_id' is not null then
    raise exception using errcode = '42501', message = 'AI apps cannot change MOVA directly.';
  end if;
  return null;
end $$;
revoke all on function private.block_ai_app_changes() from public, anon, authenticated;

do $$
declare t regclass; change text;
begin
  for t in select oid from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') loop
    execute format(
      'create trigger ai_app_guard before insert or update or delete or truncate on %s
       for each statement execute function private.block_ai_app_changes()', t);
    execute format(
      'create policy "no AI app inserts" on %s as restrictive for insert to authenticated
       with check ((select auth.jwt() ->> ''client_id'') is null)', t);
    foreach change in array array['update', 'delete'] loop
      execute format(
        'create policy "no AI app %1$ss" on %2$s as restrictive for %1$s to authenticated
         using ((select auth.jwt() ->> ''client_id'') is null)', change, t);
    end loop;
  end loop;
end $$;

-- One row per person. Nobody can open this table directly.
create table private.mcp_usage (
  user_id uuid primary key references public.profiles on delete cascade,
  minute_started timestamptz not null default now(),
  calls integer not null default 1
);
alter table private.mcp_usage enable row level security;
revoke all on private.mcp_usage from public, anon, authenticated;

-- Counts one question for the signed-in person. Answers 0 when it may go ahead, otherwise the seconds to wait.
create function public.mcp_take_turn() returns integer language sql security definer set search_path to '' as $$
  insert into private.mcp_usage as u (user_id)
  select auth.uid() where auth.uid() is not null
  on conflict (user_id) do update set
    minute_started = case when u.minute_started <= now() - interval '1 minute' then now() else u.minute_started end,
    calls = case when u.minute_started <= now() - interval '1 minute' then 1 else u.calls + 1 end
  returning case when u.calls <= 60 then 0
    else greatest(1, ceil(extract(epoch from u.minute_started + interval '1 minute' - now())))::integer end;
$$;
revoke all on function public.mcp_take_turn() from public, anon;
grant execute on function public.mcp_take_turn() to authenticated;
