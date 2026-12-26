-- Puts MOVA's Demo Project (DEM) back to how it was on 2026-12-26: 4 tasks, no dates, no sprints, logs, chat or history.
-- It also removes anything else added to the Demo Project since. Only run this with the owner's clear yes.
do $undo$
declare dem uuid;
begin
  select id into strict dem from public.projects where key = 'DEM' and name = 'Demo Project' for update;
  delete from public.notifications where project_id = dem;
  delete from public.messages where project_id = dem;
  delete from public.activity where project_id = dem;
  delete from public.time_logs where project_id = dem;
  delete from public.tasks where project_id = dem and key not in ('DEM-1', 'DEM-2', 'DEM-3', 'DEM-4');
  update public.tasks set sprint_id = null, assignee_id = null, due_date = null where project_id = dem;
  delete from public.sprints where project_id = dem;
  update public.projects set task_counter = 4 where id = dem;
end $undo$;
