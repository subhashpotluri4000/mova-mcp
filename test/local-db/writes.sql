-- The write side of MOVA's database: its functions, triggers, write rules and grants, for tests only.
-- Copied from the live project on 2026-12-27. Loaded after schema.sql and seed.sql. Never run this on MOVA.
create function auth.jwt() returns jsonb language sql stable as
  $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
create table public.chat_reads (
  user_id uuid not null default auth.uid() references public.profiles, conversation_id text not null,
  last_read_at timestamptz not null default now(), primary key (user_id, conversation_id));
alter table public.chat_reads enable row level security;
revoke all on public.chat_reads from anon, authenticated;
grant select on public.chat_reads to authenticated;

CREATE OR REPLACE FUNCTION private.can_post_chat(p_kind text, p_project uuid, p_a uuid, p_b uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not private.can_read_chat(p_kind, p_project, p_a, p_b) then return false; end if;
  if p_kind <> 'dm' and not exists (select 1 from public.projects where id = p_project and status = 'ACTIVE') then return false; end if;
  return true;
end $function$;
CREATE OR REPLACE FUNCTION private.check_member()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare p public.projects; u public.profiles;
begin
  select * into p from public.projects where id = new.project_id;
  select * into u from public.profiles where id = new.user_id;
  if u.role = 'CLIENT' then
    if p.type <> 'CLIENT_WORK'
       or nullif(btrim(p.client), '') is null
       or lower(btrim(coalesce(u.company, ''))) <> lower(btrim(p.client)) then
      raise exception 'A client can only join client projects of their own company.';
    end if;
    if new.is_project_lead then
      raise exception 'A client cannot be the Project Lead.';
    end if;
  end if;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION private.check_project_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.type <> old.type then
    raise exception 'The project type cannot be changed.';
  end if;
  if lower(btrim(coalesce(new.client, ''))) <> lower(btrim(coalesce(old.client, ''))) and exists (
    select 1 from public.project_members m join public.profiles pr on pr.id = m.user_id
    where m.project_id = old.id and pr.role = 'CLIENT'
  ) then
    raise exception 'Remove this project''s client members before changing the client.';
  end if;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION private.messages_before_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  new.sender_id := (select auth.uid());
  new.created_at := now();
  new.body := btrim(new.body);
  if new.kind = 'dm' then
    new.conversation_id := 'dm-' || new.dm_a::text || '-' || new.dm_b::text;
  else
    new.conversation_id := 'ch-' || new.project_id::text || '-' || new.kind;
  end if;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION private.notify(p_user uuid, p_project uuid, p_type text, p_title text, p_body text, p_ref text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- Chat: one unread notification per conversation is enough (no flood of "new message" rows).
  if p_type = 'CHAT' and p_ref is not null and exists (
    select 1 from public.notifications where user_id = p_user and ref = p_ref and type = 'CHAT' and read = false) then
    return;
  end if;
  insert into public.notifications (user_id, project_id, type, title, body, ref) values (p_user, p_project, p_type, left(p_title,160), left(coalesce(p_body,''),400), p_ref);
end $function$;
CREATE OR REPLACE FUNCTION private.notify_on_activity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r record; arole text;
begin
  if new.kind not in ('APPROVED','CHANGES_REQUESTED') then return new; end if;
  select role into arole from public.profiles where id = new.actor_id;
  for r in
    select p.id from public.profiles p
    where p.id is distinct from new.actor_id and (p.role = 'ADMIN' or (p.role = 'DEV' and exists (select 1 from public.project_members m where m.project_id = new.project_id and m.user_id = p.id)))
  loop
    if new.kind = 'APPROVED' then
      perform private.notify(r.id, new.project_id, 'APPROVAL', case when arole = 'CLIENT' then 'Approved by client' else 'Task approved' end, new.text);
    else
      perform private.notify(r.id, new.project_id, 'UAT', 'Client requested changes', coalesce(new.task_key || ': ', '') || coalesce(left(new.detail, 90), new.text));
    end if;
  end loop;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION private.notify_on_message()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s record; r record; shown text; title text;
begin
  select name, role into s from public.profiles where id = new.sender_id;
  for r in
    select p.id, p.role from public.profiles p
    where p.id <> new.sender_id and (
      (new.kind = 'dm' and p.id in (new.dm_a, new.dm_b))
      or (new.kind = 'internal' and (p.role = 'ADMIN' or (p.role = 'DEV' and exists (select 1 from public.project_members m where m.project_id = new.project_id and m.user_id = p.id))))
      or (new.kind = 'updates' and (p.role = 'ADMIN' or exists (select 1 from public.project_members m where m.project_id = new.project_id and m.user_id = p.id)))
    )
  loop
    -- a client only learns the names of their own company's people and their Project Lead
    shown := case when r.role = 'CLIENT' and s.role <> 'CLIENT'
                    and not exists (select 1 from public.project_members m where m.user_id = new.sender_id and m.is_project_lead
                                    and m.project_id in (select project_id from public.project_members where user_id = r.id))
                  then 'Project team' else s.name end;
    title := case new.kind when 'internal' then 'New message in #project-internal'
                           when 'updates' then 'New message in #project-updates'
                           else 'New message from ' || shown end;
    perform private.notify(r.id, new.project_id, 'CHAT', title, shown || ': ' || left(new.body, 90), new.conversation_id);
  end loop;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION private.notify_on_task()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r record; actor uuid := (select auth.uid());
begin
  if tg_op = 'UPDATE' and new.status = 'UAT' and old.status is distinct from 'UAT' and new.is_visible_to_client then
    for r in
      select p.id from public.profiles p
      where p.id is distinct from actor and (p.role = 'ADMIN' or (p.role = 'CLIENT' and exists (select 1 from public.project_members m where m.project_id = new.project_id and m.user_id = p.id)))
    loop
      perform private.notify(r.id, new.project_id, 'UAT', 'Ready for your review', new.key || ' “' || new.title || '” moved to UAT.');
    end loop;
  end if;
  if new.assignee_id is not null and new.assignee_id is distinct from actor and (tg_op = 'INSERT' or old.assignee_id is distinct from new.assignee_id) then
    perform private.notify(new.assignee_id, new.project_id, 'TASK', 'Task assigned to you', new.key || ' “' || new.title || '” was assigned to you.');
  end if;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION private.sprints_before_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare st text;
begin
  select status into st from public.projects where id = new.project_id;
  if st = 'ARCHIVED' then
    raise exception 'This project is archived and read-only. Restore it first.';
  end if;
  if tg_op = 'UPDATE' then
    new.project_id := old.project_id;
    new.created_at := old.created_at;
  end if;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION private.tasks_before_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare st text;
begin
  select status into st from public.projects where id = old.project_id;
  if st = 'ARCHIVED' then
    raise exception 'This project is archived and read-only. Restore it first.';
  end if;
  return old;
end $function$;
CREATE OR REPLACE FUNCTION private.tasks_before_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare p public.projects; n integer; assignee_role text; sp public.sprints;
begin
  select * into p from public.projects where id = new.project_id;

  if p.status = 'ARCHIVED' then
    raise exception 'This project is archived and read-only. Restore it first.';
  end if;
  if new.is_visible_to_client and p.type <> 'CLIENT_WORK' then
    raise exception 'Internal projects have no client, so tasks can''t be client-visible.';
  end if;

  if new.assignee_id is not null and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id) then
    select pr.role into assignee_role
    from public.project_members m join public.profiles pr on pr.id = m.user_id
    where m.project_id = new.project_id and m.user_id = new.assignee_id;
    if assignee_role is null or assignee_role = 'CLIENT' then
      raise exception 'Only developers or admins on this project can be assigned.';
    end if;
  end if;

  if new.sprint_id is not null and (tg_op = 'INSERT' or new.sprint_id is distinct from old.sprint_id) then
    select * into sp from public.sprints where id = new.sprint_id;
    if sp.id is null or sp.project_id <> new.project_id or sp.state = 'COMPLETED' then
      raise exception 'Choose a sprint that belongs to this project and isn''t completed.';
    end if;
  end if;

  if tg_op = 'INSERT' then
    update public.projects set task_counter = task_counter + 1 where id = new.project_id returning task_counter into n;
    new.key := p.key || '-' || n;
    new.reporter_id := (select auth.uid());
    new.created_at := now();
    new.updated_at := now();
    new.approved_at := case when new.status = 'DONE' then now() else null end;
  else
    new.key := old.key;
    new.project_id := old.project_id;
    new.created_at := old.created_at;
    new.reporter_id := old.reporter_id;
    new.updated_at := now();
    new.approved_at := case
      when new.status = 'DONE' and old.status <> 'DONE' then now()
      when new.status = 'DONE' then old.approved_at
      else null end;
  end if;
  return new;
end $function$;
CREATE OR REPLACE FUNCTION private.time_logs_before_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare t public.tasks; st text;
begin
  if tg_op = 'INSERT' then
    select * into t from public.tasks where id = new.task_id;
    if t.id is null then raise exception 'Task not found.'; end if;
    select status into st from public.projects where id = t.project_id;
    if st = 'ARCHIVED' then
      raise exception 'This project is archived and read-only. Restore it first.';
    end if;
    new.project_id := t.project_id;
    new.user_id := (select auth.uid());
    new.logged_at := now();
    return new;
  else
    select status into st from public.projects where id = old.project_id;
    if st = 'ARCHIVED' then
      raise exception 'This project is archived and read-only. Restore it first.';
    end if;
    return old;
  end if;
end $function$;
CREATE OR REPLACE FUNCTION public.client_decide_task(p_task uuid, p_decision text, p_feedback text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := (select auth.uid());
  t public.tasks;
  proj public.projects;
  fb text := btrim(coalesce(p_feedback, ''));
  total_n int; done_n int; pct_done int; ms int;
begin
  if uid is null then raise exception 'Please sign in first.'; end if;
  if (select role from public.profiles where id = uid) is distinct from 'CLIENT' then
    raise exception 'Only client accounts use this action.';
  end if;
  if p_decision not in ('APPROVE', 'CHANGES') then raise exception 'Unknown decision.'; end if;

  select * into t from public.tasks where id = p_task for update;
  if t.id is null
     or not exists (select 1 from public.project_members pm where pm.project_id = t.project_id and pm.user_id = uid)
     or not t.is_visible_to_client then
    raise exception 'Deliverable not found.';
  end if;
  select * into proj from public.projects where id = t.project_id;
  if proj.type <> 'CLIENT_WORK' or proj.status <> 'ACTIVE' then
    raise exception 'This project is not open for client decisions.';
  end if;
  if t.status <> 'UAT' then
    raise exception 'This deliverable isn''t ready for review (or was already decided).';
  end if;

  if p_decision = 'CHANGES' then
    if char_length(fb) < 5 then raise exception 'Please add a little more detail (at least 5 characters).'; end if;
    if char_length(fb) > 2000 then raise exception 'Please keep feedback under 2000 characters.'; end if;
    update public.tasks set status = 'IN_PROGRESS' where id = t.id;
    insert into public.activity (project_id, actor_id, text, task_key, visible_to_client, kind, to_status, detail)
    values (t.project_id, uid, 'requested changes', t.key, true, 'CHANGES_REQUESTED', 'IN_PROGRESS', fb);
  else
    update public.tasks set status = 'DONE' where id = t.id;
    insert into public.activity (project_id, actor_id, text, task_key, visible_to_client, kind, to_status)
    values (t.project_id, uid, 'approved this deliverable', t.key, true, 'APPROVED', 'DONE');
    select count(*), count(*) filter (where tk.status = 'DONE') into total_n, done_n
      from public.tasks tk where tk.project_id = t.project_id and tk.is_visible_to_client;
    if total_n > 0 then
      pct_done := round(done_n * 100.0 / total_n);
      foreach ms in array array[25, 50, 75, 100] loop
        if pct_done >= ms and not exists (select 1 from public.activity ac where ac.project_id = t.project_id and ac.kind = 'MILESTONE' and ac.pct = ms) then
          insert into public.activity (project_id, actor_id, text, visible_to_client, kind, pct)
          values (t.project_id, uid, 'Milestone reached: ' || ms || '% of deliverables approved.', true, 'MILESTONE', ms);
        end if;
      end loop;
    end if;
  end if;
end $function$;
CREATE OR REPLACE FUNCTION public.create_project(p_name text, p_slug text, p_key text, p_type text, p_status text, p_client text, p_color text, p_description text, p_member_ids uuid[])
 RETURNS projects
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare proj public.projects;
begin
  insert into public.projects (name, slug, key, type, status, client, color, description)
  values (btrim(p_name), p_slug, p_key, p_type, p_status, nullif(btrim(p_client), ''), p_color, btrim(p_description))
  returning * into proj;
  insert into public.project_members (project_id, user_id)
  select distinct proj.id, x from unnest(array_append(coalesce(p_member_ids, '{}'::uuid[]), (select auth.uid()))) as x;
  return proj;
end $function$;
CREATE OR REPLACE FUNCTION public.revoke_user_access(target uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_admin() then
    raise exception 'Only admins can remove access';
  end if;
  if target = auth.uid() then
    raise exception 'You cannot remove your own access';
  end if;
  if not exists (select 1 from public.profiles where id = target) then
    raise exception 'Person not found';
  end if;
  -- Take them off every project, then put the account back to "new sign-up" (client, no company).
  -- Their past messages, tasks and time logs stay, so project history is not damaged.
  delete from public.project_members where user_id = target;
  update public.profiles set role = 'CLIENT', company = null where id = target;
end;
$function$;
CREATE OR REPLACE FUNCTION public.set_project_lead(p_project uuid, p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  update public.project_members set is_project_lead = false where project_id = p_project and is_project_lead;
  if p_user is not null then
    update public.project_members set is_project_lead = true where project_id = p_project and user_id = p_user;
    if not found then raise exception 'That person is not a member of this project.'; end if;
  end if;
end $function$;
CREATE OR REPLACE FUNCTION public.set_user_company(target uuid, new_company text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare c text := nullif(btrim(new_company), ''); bad text;
begin
  if not public.is_admin() then
    raise exception 'Only admins can set a person''s company';
  end if;
  if c is not null and char_length(c) > 80 then
    raise exception 'Company name must be 80 characters or fewer';
  end if;
  if not exists (select 1 from public.profiles where id = target) then
    raise exception 'Person not found';
  end if;
  -- A client who is already on projects must keep matching those projects' client name.
  select p.name into bad
  from public.project_members m
  join public.projects p on p.id = m.project_id
  join public.profiles pr on pr.id = m.user_id
  where m.user_id = target and pr.role = 'CLIENT'
    and lower(btrim(coalesce(p.client, ''))) is distinct from lower(btrim(coalesce(c, '')))
  limit 1;
  if bad is not null then
    raise exception 'This client is on project "%" whose client name differs. Remove them from it first.', bad;
  end if;
  update public.profiles set company = c where id = target;
end $function$;
CREATE OR REPLACE FUNCTION public.set_user_role(target uuid, new_role text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare cur text;
begin
  if not public.is_admin() then
    raise exception 'Only admins can change roles';
  end if;
  if new_role not in ('ADMIN','DEV','CLIENT') then
    raise exception 'Invalid role';
  end if;
  if target = auth.uid() and new_role <> 'ADMIN' then
    raise exception 'You cannot remove your own admin role';
  end if;
  select role into cur from public.profiles where id = target;
  if cur is null then
    raise exception 'Person not found';
  end if;
  if cur = new_role then
    return;
  end if;
  -- A client may only ever be on client projects of their own company. Turning someone who is already
  -- on projects into a client could break that, so they must be removed from their projects first.
  if new_role = 'CLIENT' and exists (select 1 from public.project_members where user_id = target) then
    raise exception 'Remove this person from all projects before making them a client';
  end if;
  update public.profiles set role = new_role where id = target;
end;
$function$;

create policy "staff write activity" on public.activity for INSERT to authenticated  with check (((actor_id = ( SELECT auth.uid() AS uid)) AND (is_admin() OR ((private.my_role() = 'DEV'::text) AND private.is_project_member(project_id)))));
create policy "own reads insert" on public.chat_reads for INSERT to authenticated  with check ((user_id = ( SELECT auth.uid() AS uid)));
create policy "own reads select" on public.chat_reads for SELECT to authenticated using ((user_id = ( SELECT auth.uid() AS uid)));
create policy "own reads update" on public.chat_reads for UPDATE to authenticated using ((user_id = ( SELECT auth.uid() AS uid))) with check ((user_id = ( SELECT auth.uid() AS uid)));
create policy "post in allowed conversations" on public.messages for INSERT to authenticated  with check (((sender_id = ( SELECT auth.uid() AS uid)) AND private.can_post_chat(kind, project_id, dm_a, dm_b)));
create policy "mark own notifications read" on public.notifications for UPDATE to authenticated using ((user_id = ( SELECT auth.uid() AS uid))) with check ((user_id = ( SELECT auth.uid() AS uid)));
create policy "edit own profile" on public.profiles for UPDATE to authenticated using ((id = ( SELECT auth.uid() AS uid))) with check ((id = ( SELECT auth.uid() AS uid)));
create policy "admins add members" on public.project_members for INSERT to authenticated  with check (is_admin());
create policy "admins edit members" on public.project_members for UPDATE to authenticated using (is_admin()) with check (is_admin());
create policy "admins remove members" on public.project_members for DELETE to authenticated using (is_admin());
create policy "admins create projects" on public.projects for INSERT to authenticated  with check (is_admin());
create policy "admins delete projects" on public.projects for DELETE to authenticated using (is_admin());
create policy "admins edit projects" on public.projects for UPDATE to authenticated using (is_admin()) with check (is_admin());
create policy "admins delete sprints" on public.sprints for DELETE to authenticated using (is_admin());
create policy "staff create sprints" on public.sprints for INSERT to authenticated  with check ((is_admin() OR ((private.my_role() = 'DEV'::text) AND private.is_project_member(project_id))));
create policy "staff edit sprints" on public.sprints for UPDATE to authenticated using ((is_admin() OR ((private.my_role() = 'DEV'::text) AND private.is_project_member(project_id)))) with check ((is_admin() OR ((private.my_role() = 'DEV'::text) AND private.is_project_member(project_id))));
create policy "staff create tasks" on public.tasks for INSERT to authenticated  with check ((is_admin() OR ((private.my_role() = 'DEV'::text) AND private.is_project_member(project_id))));
create policy "staff delete tasks" on public.tasks for DELETE to authenticated using ((is_admin() OR ((private.my_role() = 'DEV'::text) AND private.is_project_member(project_id))));
create policy "staff edit tasks" on public.tasks for UPDATE to authenticated using ((is_admin() OR ((private.my_role() = 'DEV'::text) AND private.is_project_member(project_id)))) with check ((is_admin() OR ((private.my_role() = 'DEV'::text) AND private.is_project_member(project_id))));
create policy "remove own time logs" on public.time_logs for DELETE to authenticated using ((is_admin() OR ((user_id = ( SELECT auth.uid() AS uid)) AND (private.my_role() = 'DEV'::text) AND private.is_project_member(project_id))));
create policy "staff log time" on public.time_logs for INSERT to authenticated  with check (((user_id = ( SELECT auth.uid() AS uid)) AND (is_admin() OR ((private.my_role() = 'DEV'::text) AND private.is_project_member(project_id)))));

CREATE TRIGGER activity_notify AFTER INSERT ON public.activity FOR EACH ROW EXECUTE FUNCTION private.notify_on_activity();
CREATE TRIGGER messages_before_insert BEFORE INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION private.messages_before_insert();
CREATE TRIGGER messages_notify AFTER INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION private.notify_on_message();
CREATE TRIGGER project_members_check BEFORE INSERT OR UPDATE ON public.project_members FOR EACH ROW EXECUTE FUNCTION private.check_member();
CREATE TRIGGER projects_check_update BEFORE UPDATE ON public.projects FOR EACH ROW EXECUTE FUNCTION private.check_project_update();
CREATE TRIGGER sprints_before_write BEFORE INSERT OR UPDATE ON public.sprints FOR EACH ROW EXECUTE FUNCTION private.sprints_before_write();
CREATE TRIGGER tasks_before_delete BEFORE DELETE ON public.tasks FOR EACH ROW EXECUTE FUNCTION private.tasks_before_delete();
CREATE TRIGGER tasks_before_write BEFORE INSERT OR UPDATE ON public.tasks FOR EACH ROW EXECUTE FUNCTION private.tasks_before_write();
CREATE TRIGGER tasks_notify AFTER INSERT OR UPDATE ON public.tasks FOR EACH ROW EXECUTE FUNCTION private.notify_on_task();
CREATE TRIGGER time_logs_before_write BEFORE INSERT OR DELETE ON public.time_logs FOR EACH ROW EXECUTE FUNCTION private.time_logs_before_write();

grant INSERT (text,visible_to_client,actor_id,at,project_id,task_key,to_status,detail,id,kind,pct) on public.activity to authenticated;
grant INSERT (conversation_id,user_id,last_read_at) on public.chat_reads to authenticated;
grant INSERT (conversation_id,sender_id,project_id,kind,id,dm_b,dm_a,created_at,body) on public.messages to authenticated;
grant INSERT (role_override,user_id,id,project_id,is_project_lead,joined_at) on public.project_members to authenticated;
grant INSERT (created_at,client,slug,name,created_by,id,key,status,color,description,type,task_counter) on public.projects to authenticated;
grant INSERT (starts_at,project_id,created_at,goal,id,name,state,ends_at) on public.sprints to authenticated;
grant INSERT (id,updated_at,key,status,client_description,sprint_id,created_at,description,reporter_id,approved_at,due_date,project_id,estimated_hours,title,assignee_id,priority,pr_url,tag,is_visible_to_client) on public.tasks to authenticated;
grant INSERT (task_id,project_id,user_id,logged_at,is_billable,id,hours_spent,description) on public.time_logs to authenticated;
grant UPDATE (pct,actor_id,at,id,project_id,task_key,to_status,detail,visible_to_client,text,kind) on public.activity to authenticated;
grant UPDATE (last_read_at,conversation_id,user_id) on public.chat_reads to authenticated;
grant UPDATE (read) on public.notifications to authenticated;
grant UPDATE (color,title,name) on public.profiles to authenticated;
grant UPDATE (role_override,project_id,is_project_lead,user_id,joined_at,id) on public.project_members to authenticated;
grant UPDATE (key,name,type,id,task_counter,description,created_by,slug,created_at,color,status,client) on public.projects to authenticated;
grant UPDATE (goal,created_at,starts_at,id,name,state,ends_at,project_id) on public.sprints to authenticated;
grant UPDATE (priority,created_at,title,key,assignee_id,status,estimated_hours,tag,description,reporter_id,is_visible_to_client,sprint_id,pr_url,due_date,project_id,id,updated_at,approved_at,client_description) on public.tasks to authenticated;
grant UPDATE (project_id,description,logged_at,task_id,hours_spent,id,user_id,is_billable) on public.time_logs to authenticated;
grant delete on public.project_members, public.projects, public.sprints, public.tasks, public.activity, public.time_logs to authenticated;
revoke all on function public.client_decide_task, public.create_project, public.set_project_lead, public.set_user_role,
  public.set_user_company, public.revoke_user_access from public, anon;
grant execute on function public.client_decide_task, public.create_project, public.set_project_lead, public.set_user_role,
  public.set_user_company, public.revoke_user_access to authenticated;
-- The seed numbered its tasks by hand, before these triggers existed.
update public.projects p set task_counter = (select count(*) from public.tasks t where t.project_id = p.id);
