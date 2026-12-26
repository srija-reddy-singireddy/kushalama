-- WhatsApp by chat export. One person per family, the reporter, uploads the exported group chat.

-- Without one, it is the person who created the family.
alter table public.families add column reporter_id uuid;
alter table public.families add foreign key (reporter_id, id) references public.members (id, family_id) on delete set null (reporter_id);
create index on public.families (reporter_id);
-- How often the reporter is reminded. Null is never.
alter table public.families add column remind_days int default 3 check (remind_days between 1 and 30);
alter table public.families add column exported_at timestamptz;
-- When the newest message in the last upload was sent. The next upload starts from there.
alter table public.families add column read_until timestamptz;

create function app.reporter_of(family uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce(f.reporter_id, (select m.id from public.members m where m.family_id = f.id and m.role = 'owner'))
    from public.families f where f.id = family and f.id in (select app.my_families());
$$;

-- The reporter can hand the role over themselves, and the owner can always change it. False for anyone else.
create function app.set_reporter(family uuid, new_reporter uuid, days int) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.families f set reporter_id = new_reporter, remind_days = days
    where f.id = family
      and exists (select 1 from public.members m where m.id = new_reporter and m.family_id = f.id)
      and (f.id in (select app.my_owned_families())
        or exists (select 1 from public.members m where m.id = app.reporter_of(f.id) and m.user_id = (select auth.uid())));
  return found;
end $$;

revoke all on function app.reporter_of, app.set_reporter from public, anon;
grant execute on function app.reporter_of, app.set_reporter to authenticated;
