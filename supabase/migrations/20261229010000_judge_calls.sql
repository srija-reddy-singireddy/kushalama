-- In a judge's family, every call rings the developer's own test phone, and only when someone presses Call.
-- The developer agreed to that, so the grandparents made up by judges count as agreed, and none is called by itself.
create view app.judge_families as
  select m.family_id from public.judges j join public.members m on m.user_id = j.user_id and m.role = 'owner';
revoke all on app.judge_families from public, anon, authenticated;

insert into public.consents (family_id, listener_id, kind, agreed)
  select l.family_id, l.id, 'calls', true from public.listeners l where l.family_id in (select family_id from app.judge_families);
update public.listeners set auto_call = false, check_in = false where family_id in (select family_id from app.judge_families);
