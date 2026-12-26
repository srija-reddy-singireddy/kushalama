-- A skipped message that someone in the family says is news after all.
alter table public.messages add column wanted boolean not null default false;

-- Puts it back for the next bulletin, where the checks for illness and secrets still apply.
-- False if it isn't in their family, or wasn't skipped.
create function app.want_message(message uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.messages g set wanted = true, bulletin_id = null
    where g.id = message and g.bulletin_id is not null and not g.wanted and g.family_id in (select app.my_families())
      and not exists (select 1 from public.news n where n.family_id = g.family_id and n.message_ids @> array[g.id]);
  return found;
end $$;
revoke all on function app.want_message from public, anon;
grant execute on function app.want_message to authenticated;
