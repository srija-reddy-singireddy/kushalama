-- Paying: a fee that keeps the account open, and credits that each call, bulletin and reply uses up.
-- Everything is in paise. Families that are already here get the same start as a new one.

alter table public.families
  -- Calls and bulletins stop after this. Everything already made stays.
  add column paid_until timestamptz not null default now() + interval '30 days',
  -- The most credit to use in a month, or null for no limit.
  add column month_limit int check (month_limit > 0);
alter table public.families alter column paid_until set default now();

create table public.credit_entries (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families (id) on delete cascade,
  kind text not null check (kind in ('free', 'topup', 'bulletin', 'call', 'checkin', 'reply')),
  -- Above zero was added, and below zero was used.
  paise int not null check (paise <> 0),
  -- Minutes of a call, or languages of a bulletin.
  amount int,
  listener_id uuid,
  -- What it was for, so that nothing is ever charged or added twice.
  ref text not null unique,
  at timestamptz not null default clock_timestamp(),
  foreign key (listener_id, family_id) references public.listeners (id, family_id) on delete set null (listener_id)
);
create index on public.credit_entries (family_id, at desc);
create index on public.credit_entries (listener_id);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families (id) on delete cascade,
  kind text not null check (kind in ('account', 'credits')),
  paise int not null check (paise > 0),
  -- The payment company's own id for the page, and its address.
  link_id text not null unique,
  url text not null,
  status text not null default 'open' check (status in ('open', 'paid', 'closed')),
  created_by uuid references public.users (id) on delete set null,
  at timestamptz not null default now(),
  paid_at timestamptz
);
create index on public.payments (family_id, at desc);
create index on public.payments (created_by);
create index on public.payments (at) where status = 'open';

revoke all on public.credit_entries, public.payments from anon, authenticated;
grant select on public.credit_entries, public.payments to authenticated;
alter table public.credit_entries enable row level security;
alter table public.payments enable row level security;
create policy "see your credits" on public.credit_entries for select to authenticated using (family_id in (select app.my_families()));
create policy "see your payments" on public.payments for select to authenticated using (family_id in (select app.my_families()));

-- The free start is once for each person, or deleting a family and making another would never run out.
alter table public.users add column free_start_at timestamptz;
update public.users u set free_start_at = now()
  where exists (select 1 from public.members m where m.user_id = u.id and m.role = 'owner');
insert into public.credit_entries (family_id, kind, paise, ref) select id, 'free', 3500, 'free:' || id from public.families;

create or replace function app.create_family(family_name text, member_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare new_family uuid; new_member uuid; first_time boolean;
begin
  if (select auth.uid()) is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if (select count(*) from app.my_families()) >= 10 then raise exception 'Too many families' using errcode = '54000'; end if;
  update public.users set free_start_at = now() where id = (select auth.uid()) and free_start_at is null;
  first_time := found;
  insert into public.families (name, paid_until)
    values (family_name, case when first_time then now() + interval '30 days' else now() end) returning id into new_family;
  if first_time then
    insert into public.credit_entries (family_id, kind, paise, ref) values (new_family, 'free', 3500, 'free:' || new_family);
  end if;
  insert into public.members (family_id, user_id, name, role)
    values (new_family, (select auth.uid()), member_name, 'owner') returning id into new_member;
  insert into public.consents (family_id, member_id, kind, agreed, recorded_by)
    values (new_family, new_member, 'messages', true, (select auth.uid()));
  return new_family;
end $$;

-- Which days to call by itself, Monday being 1, and whether to ring with a question when there is no news.
alter table public.listeners
  add column call_days smallint[] not null default '{1,2,3,4,5,6,7}'
    check (cardinality(call_days) between 1 and 7 and call_days <@ '{1,2,3,4,5,6,7}'::smallint[]),
  add column check_in boolean not null default false;
grant insert (call_days, check_in), update (call_days, check_in) on public.listeners to authenticated;

-- A check-in call has no bulletin or recording, so it says its own language. The time it was picked up is for its length.
alter table public.calls
  alter column bulletin_id drop not null,
  alter column recording_id drop not null,
  add column language text,
  add column answered_at timestamptz,
  add constraint calls_say_something check ((bulletin_id is null) = (recording_id is null) and (bulletin_id is not null or language is not null));
