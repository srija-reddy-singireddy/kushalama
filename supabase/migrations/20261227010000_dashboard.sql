-- What the dashboard needs: deciding on held news, new join codes, and removing people.

alter table public.news drop constraint news_status_check;
-- "approved" waits for the next bulletin. "private" is never read out.
alter table public.news add constraint news_status_check check (status in ('read', 'held', 'approved', 'private'));
alter table public.news add column decided_by uuid references public.users (id) on delete set null;
alter table public.news add column decided_at timestamptz;
create index on public.news (decided_by);
create index on public.news using gin (message_ids);

-- Held news may be someone's illness or secret, so only the person who shared it, or the owner, can release it.
create function app.can_decide(item public.news) returns boolean
language sql stable security definer set search_path = '' as $$
  select item.family_id in (select app.my_owned_families())
    or (item.family_id in (select app.my_families()) and exists (
      select 1 from public.messages g join public.members m on m.id = g.member_id
      where g.id = any (item.message_ids) and g.family_id = item.family_id and m.user_id = (select auth.uid())));
$$;

-- Returns false if it isn't theirs to decide, or has already been read out.
create function app.decide_news(item uuid, read_out boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.news n
    set status = case when read_out then 'approved' else 'private' end,
        decided_by = (select auth.uid()), decided_at = now()
    where n.id = item and n.status <> 'read' and app.can_decide(n);
  return found;
end $$;

-- The old code stops working at once. Returns null for anyone but the owner.
create function app.new_join_code(family uuid) returns text
language sql security definer set search_path = '' as $$
  update public.families set join_code = upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10))
    where id = family and id in (select app.my_owned_families()) returning join_code;
$$;

revoke all on function app.can_decide, app.decide_news, app.new_join_code from public, anon;
grant execute on function app.can_decide, app.decide_news, app.new_join_code to authenticated;

-- Two answers can be saved in the same instant, and "stop calling me" must never lose to the yes before it.
alter table public.consents add column number bigint generated always as identity;
create index on public.consents (listener_id, number desc);
