-- Takes ai-app-guard.sql out again. Switch Supabase's OAuth server OFF first:
-- without the guard, an AI app could change MOVA with a person's full rights.
set local lock_timeout = '5s';

do $$
declare t regclass; change text;
begin
  for t in select tgrelid from pg_trigger where tgname = 'ai_app_guard' loop
    execute format('drop trigger ai_app_guard on %s', t);
    foreach change in array array['insert', 'update', 'delete'] loop
      execute format('drop policy "no AI app %ss" on %s', change, t);
    end loop;
  end loop;
end $$;
drop function private.block_ai_app_changes();
drop function public.mcp_take_turn();
drop table private.mcp_usage;
