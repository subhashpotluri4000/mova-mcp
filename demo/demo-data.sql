-- Fictional demo data for MOVA's Demo Project (DEM). Only run this with the owner's clear yes.
-- Adds 16 tasks (DEM-5 to DEM-20), 2 sprints, time logs, chat and history, and gives DEM-1 to DEM-4 dates.
-- It touches no other project, person, setting or rule. demo-data-undo.sql puts everything back.
-- Everything happens, or nothing does. Dates are counted from the day it runs, in India.
do $demo$
declare
  dem uuid; dev uuid; client uuid; s1 uuid; s2 uuid; new_id uuid; r record;
  d date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select id into strict dem from public.projects where key = 'DEM' and name = 'Demo Project' for update;
  select id into strict dev from public.profiles where email = 'demo.developer@example.com' and role = 'DEV';
  select id into strict client from public.profiles where email = 'demo.client@example.com' and role = 'CLIENT';
  if (select array_agg(key order by key) from public.tasks where project_id = dem) is distinct from array['DEM-1', 'DEM-2', 'DEM-3', 'DEM-4']
     or (select task_counter from public.projects where id = dem) <> 4
     or exists (select 1 from public.sprints where project_id = dem)
     or exists (select 1 from public.time_logs where project_id = dem)
     or exists (select 1 from public.messages where project_id = dem)
     or exists (select 1 from public.activity where project_id = dem) then
    raise exception 'The Demo Project is not as expected (4 tasks and nothing else), so nothing was changed.';
  end if;

  -- MOVA's own rules fill in the author from the signed-in person, so act as the demo developer.
  perform set_config('request.jwt.claims', json_build_object('sub', dev, 'role', 'authenticated')::text, true);

  insert into public.sprints (project_id, name, goal, starts_at, ends_at)
    values (dem, 'Sprint 1: Foundations', 'Hosting, brand and the first pages.', d - 21, d - 8) returning id into s1;
  insert into public.sprints (project_id, name, goal, starts_at, ends_at, state)
    values (dem, 'Sprint 2: Launch prep', 'Finish the pages the client needs to go live.', d - 7, d + 7, 'ACTIVE') returning id into s2;

  update public.tasks set sprint_id = s2, assignee_id = dev, due_date = d + 3 where project_id = dem and key = 'DEM-1';
  update public.tasks set sprint_id = s2, assignee_id = dev, due_date = d + 1 where project_id = dem and key = 'DEM-2';
  update public.tasks set sprint_id = s2, assignee_id = dev, due_date = d - 2 where project_id = dem and key = 'DEM-3';
  update public.tasks set sprint_id = s2, due_date = d + 7 where project_id = dem and key = 'DEM-4';

  for r in select * from (values
    (1, 'Set up hosting and domain', 'Point the domain at the new host and turn on HTTPS.', '', 'DONE', 'HIGH', 'CHORE', false, true, 1, 3, -18),
    (2, 'Choose brand colours and fonts', 'Two rounds agreed. Final palette is in the design file.', 'Your colours and fonts, used on every page.', 'DONE', 'MEDIUM', 'FEATURE', true, true, 1, 4, -16),
    (3, 'Build the page header and menu', 'Sticky header, collapses under 768px.', 'The menu at the top of every page.', 'DONE', 'HIGH', 'FEATURE', true, true, 1, 5, -14),
    (4, 'Products page layout', 'Grid with filters. Data comes from the sheet for now.', 'A page that shows all your products.', 'DONE', 'MEDIUM', 'FEATURE', true, true, 1, 8, -10),
    (5, 'Set up automatic backups', 'Nightly, keep 14 days. Test one restore.', '', 'DONE', 'MEDIUM', 'CHORE', false, true, 1, 2, -9),
    (6, 'Fix menu overlapping on phones', 'z-index clash with the banner on small screens.', 'The menu no longer covers the text on phones.', 'DONE', 'HIGH', 'BUG', true, true, 1, 2, -9),
    (7, 'Add opening hours and map', 'Static map image, no tracking.', 'Visitors can see when you are open and how to find you.', 'DONE', 'LOW', 'FEATURE', true, true, 2, 2, -3),
    (8, 'Product photo gallery', 'Lightbox with keyboard support. Waiting for the client.', 'Visitors can look through large product photos.', 'UAT', 'MEDIUM', 'FEATURE', true, true, 2, 6, -1),
    (9, 'About us page', 'Text supplied by the client.', 'Your story and your team.', 'UAT', 'LOW', 'FEATURE', true, true, 2, 3, 2),
    (10, 'Newsletter sign-up box', 'Client asked for shorter wording. Double opt-in needed.', 'Visitors can sign up for your news.', 'IN_PROGRESS', 'MEDIUM', 'FEATURE', true, true, 2, 4, -2),
    (11, 'Fix login error on Safari', 'Cookie is dropped on iOS 17. Works on Chrome.', 'Signing in will work on iPhones and Macs.', 'IN_PROGRESS', 'HIGH', 'BUG', true, true, 2, 3, -4),
    (12, 'Upgrade the image library', 'Current version is out of support.', '', 'CODE_REVIEW', 'MEDIUM', 'CHORE', false, true, 2, 3, 1),
    (13, 'Cookie notice', 'Only needed if analytics is switched on.', 'A short notice about cookies.', 'BACKLOG', 'MEDIUM', 'FEATURE', true, false, 2, 2, 4),
    (14, 'Privacy policy page', 'Client''s lawyer sends the text.', 'A page with your privacy policy.', 'BACKLOG', 'HIGH', 'FEATURE', true, false, 2, 2, 6),
    (15, 'Write automated tests for the forms', 'Contact and newsletter forms, happy path and errors.', '', 'IN_PROGRESS', 'MEDIUM', 'CHORE', false, true, 2, 5, 5),
    (16, 'Holiday sale banner', 'Idea from the last call. Not planned yet.', 'A banner for your holiday offers.', 'BACKLOG', 'LOW', 'FEATURE', true, false, null, null, null)
    ) v (n, title, description, client_description, status, priority, tag, visible, assigned, sprint, hours, due) order by n
  loop
    insert into public.tasks (project_id, title, description, client_description, status, priority, tag, is_visible_to_client,
                              assignee_id, sprint_id, estimated_hours, due_date)
    -- Tasks for review start one step earlier, because MOVA tells the client when a task moves to review.
    values (dem, r.title, r.description, r.client_description, case r.status when 'UAT' then 'CODE_REVIEW' else r.status end, r.priority, r.tag,
            r.visible, case when r.assigned then dev end, case r.sprint when 1 then s1 when 2 then s2 end, r.hours, d + r.due);
  end loop;
  update public.tasks set status = 'UAT' where project_id = dem and key in ('DEM-12', 'DEM-13');
  update public.sprints set state = 'COMPLETED' where id = s1;

  for r in select * from (values
    ('DEM-5', 2.5, false, 'Domain and HTTPS', 19), ('DEM-6', 4, true, 'Colour and font options', 17), ('DEM-7', 6, true, 'Header and menu', 15),
    ('DEM-8', 5, true, 'Product grid', 12), ('DEM-8', 4.5, true, 'Filters', 11), ('DEM-9', 1.5, false, 'Backups and a test restore', 10),
    ('DEM-10', 2, true, 'Menu fix on phones', 9), ('DEM-11', 1.5, true, 'Opening hours and map', 5), ('DEM-1', 3, true, 'Welcome page layout', 6),
    ('DEM-1', 2.5, true, 'Welcome page text', 1), ('DEM-2', 2.5, true, 'Contact form', 4), ('DEM-3', 4.5, false, 'Image loading', 3),
    ('DEM-12', 5, true, 'Photo gallery', 3), ('DEM-13', 2, true, 'About us page', 2), ('DEM-14', 3, true, 'Newsletter box', 2),
    ('DEM-15', 4, true, 'Tracing the Safari error', 1), ('DEM-16', 2, false, 'Image library upgrade', 1), ('DEM-19', 1.5, false, 'First form tests', 0)
    ) v (key, hours, billable, description, days_ago)
  loop
    insert into public.time_logs (task_id, project_id, user_id, hours_spent, is_billable, description)
      select t.id, dem, dev, r.hours, r.billable, r.description from public.tasks t where t.project_id = dem and t.key = r.key returning id into new_id;
    -- MOVA stamps new entries with the current time, so the date is set afterwards. Noon, or now for today.
    update public.time_logs set logged_at = least(now(), (d - r.days_ago + time '12:00') at time zone 'Asia/Kolkata') where id = new_id;
  end loop;

  for r in select * from (values
    (1, 'dev', 'created this feature in Backlog', 'DEM-8', false, null, null, null, 20), (2, 'dev', 'moved to UAT', 'DEM-6', true, null, 'UAT', null, 17),
    (3, 'client', 'approved this deliverable', 'DEM-6', true, 'APPROVED', 'DONE', null, 16), (4, 'client', 'approved this deliverable', 'DEM-7', true, 'APPROVED', 'DONE', null, 14),
    (5, 'client', 'approved this deliverable', 'DEM-8', true, 'APPROVED', 'DONE', null, 10), (6, 'client', 'approved this deliverable', 'DEM-10', true, 'APPROVED', 'DONE', null, 8),
    (7, 'dev', 'Milestone reached: 25% of deliverables approved.', null, true, 'MILESTONE', null, null, 8),
    (8, 'dev', 'The first pages are finished. Next we prepare everything for launch.', null, true, 'UPDATE', null, null, 7),
    (9, 'client', 'approved this deliverable', 'DEM-11', true, 'APPROVED', 'DONE', null, 3), (10, 'dev', 'moved to UAT', 'DEM-14', true, null, 'UAT', null, 3),
    (11, 'client', 'requested changes', 'DEM-14', true, 'CHANGES_REQUESTED', 'IN_PROGRESS', 'Please make the text shorter and the button easier to see.', 2),
    (12, 'dev', 'moved to Code Review', 'DEM-3', false, null, 'CODE_REVIEW', null, 2), (13, 'dev', 'moved to UAT', 'DEM-12', true, null, 'UAT', null, 2),
    (14, 'dev', 'moved to In Progress', 'DEM-15', true, null, 'IN_PROGRESS', null, 1), (15, 'dev', 'moved to UAT', 'DEM-13', true, null, 'UAT', null, 1),
    (16, 'dev', 'moved to Code Review', 'DEM-16', false, null, 'CODE_REVIEW', null, 1), (17, 'dev', 'moved to In Progress', 'DEM-19', false, null, 'IN_PROGRESS', null, 0)
    ) v (n, who, text, key, visible, kind, to_status, detail, days_ago) order by n
  loop
    insert into public.activity (project_id, actor_id, text, task_key, visible_to_client, kind, pct, to_status, detail, at)
      values (dem, case r.who when 'dev' then dev else client end, r.text, r.key, r.visible, r.kind, case r.kind when 'MILESTONE' then 25 end,
              r.to_status, r.detail, least(now(), (d - r.days_ago + time '11:00') at time zone 'Asia/Kolkata') + r.n * interval '1 second');
  end loop;

  for r in select * from (values
    (1, 'dev', 'updates', 'Hi! The first pages are ready. We start on the launch work this week.', 7),
    (2, 'client', 'updates', 'Looks great, thank you. Can we go live before the end of next week?', 6),
    (3, 'dev', 'updates', 'Yes, if the photo gallery and the About us page are approved in time.', 6),
    (4, 'dev', 'internal', 'Safari drops the login cookie. I can reproduce it on iOS 17 only.', 4),
    (5, 'dev', 'internal', 'The image fix took longer than planned, 4.5 hours instead of 4.', 3),
    (6, 'client', 'updates', 'The newsletter text is too long for us. I left a note on the task.', 2),
    (7, 'dev', 'updates', 'Got it, a shorter version is on the way.', 2),
    (8, 'dev', 'updates', 'The photo gallery and the About us page are ready for your review.', 1),
    (9, 'dev', 'internal', 'Still waiting for the privacy policy text from the client''s lawyer.', 1)
    ) v (n, who, channel, body, days_ago) order by n
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', case r.who when 'dev' then dev else client end, 'role', 'authenticated')::text, true);
    insert into public.messages (conversation_id, kind, project_id, sender_id, body)
      values ('set by MOVA', r.channel, dem, case r.who when 'dev' then dev else client end, r.body) returning id into new_id;
    update public.messages set created_at = least(now(), (d - r.days_ago + time '13:00') at time zone 'Asia/Kolkata') + r.n * interval '1 second' where id = new_id;
  end loop;

  -- MOVA notifies every admin about this kind of work. Take back only the admin notices this script caused.
  delete from public.notifications n using public.profiles p
    where p.id = n.user_id and p.role = 'ADMIN' and n.project_id = dem and n.created_at = now();
  perform set_config('request.jwt.claims', '', true);
end $demo$;
