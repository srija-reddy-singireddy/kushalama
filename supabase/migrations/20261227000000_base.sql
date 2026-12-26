-- Every table belongs to a family, and row-level security keeps families apart.
-- The server reads and writes as the signed-in person wherever it can. Only the work people
-- can't do themselves (bulletins, calls, replies, spending) runs with full access.

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated;

create table public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.families (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  join_code text not null unique default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)),
  -- Set while a bulletin is being made, so two people can't make the same one.
  making_since timestamptz,
  created_at timestamptz not null default now()
);

create table public.members (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  role text not null default 'member' check (role in ('owner', 'member')),
  created_at timestamptz not null default now(),
  unique (family_id, user_id),
  unique (id, family_id)
);
create index on public.members (user_id);

create table public.listeners (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  phone text not null check (phone ~ '^\+[0-9]{8,15}$'),
  language text not null default 'te-IN' check (language ~ '^[a-z]{2,3}-IN$'),
  -- When they like to be called, in Indian time.
  call_time time not null default '18:00' check (call_time >= '09:00' and call_time < '21:00'),
  created_at timestamptz not null default now(),
  unique (id, family_id)
);
create index on public.listeners (family_id);

-- A history. The newest row for a person and kind is the one that counts.
create table public.consents (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families (id) on delete cascade,
  listener_id uuid,
  member_id uuid,
  kind text not null check (kind in ('calls', 'messages')),
  agreed boolean not null,
  recorded_by uuid references public.users (id) on delete set null,
  at timestamptz not null default clock_timestamp(),
  check ((kind = 'calls' and listener_id is not null and member_id is null)
      or (kind = 'messages' and member_id is not null and listener_id is null)),
  foreign key (listener_id, family_id) references public.listeners (id, family_id) on delete cascade,
  foreign key (member_id, family_id) references public.members (id, family_id) on delete cascade
);
create index on public.consents (family_id);
create index on public.consents (listener_id, at desc);
create index on public.consents (member_id);
create index on public.consents (recorded_by);

create table public.bulletins (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families (id) on delete cascade,
  created_by uuid references public.users (id) on delete set null,
  language text not null default 'te-IN',
  -- Empty when there was nothing to read out.
  script text not null,
  at timestamptz not null default now(),
  unique (id, family_id)
);
create index on public.bulletins (family_id, at desc);
create index on public.bulletins (created_by);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families (id) on delete cascade,
  member_id uuid,
  -- Kept with the message, so it still reads well if the person leaves.
  sender text not null check (char_length(sender) between 1 and 60),
  -- What the news filter reads, photo descriptions included.
  text text not null check (char_length(text) <= 12000),
  -- What the family sees.
  shown text not null default '',
  photo_type text check (photo_type in ('image/jpeg', 'image/png', 'image/webp')),
  voice boolean not null default false,
  source text not null default 'web' check (source in ('web', 'export', 'whatsapp', 'telegram')),
  -- The other service's own id, so a message delivered twice is saved once.
  external_id text,
  bulletin_id uuid,
  at timestamptz not null default clock_timestamp(),
  unique (source, external_id),
  foreign key (member_id, family_id) references public.members (id, family_id) on delete set null (member_id),
  foreign key (bulletin_id, family_id) references public.bulletins (id, family_id) on delete set null (bulletin_id)
);
create index on public.messages (family_id, at desc);
create index on public.messages (member_id);
create index on public.messages (bulletin_id);

create table public.news (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families (id) on delete cascade,
  bulletin_id uuid not null,
  message_ids uuid[] not null,
  summary text not null,
  -- "held" waits for a person to decide.
  status text not null check (status in ('read', 'held')),
  position int not null,
  foreign key (bulletin_id, family_id) references public.bulletins (id, family_id) on delete cascade
);
create index on public.news (family_id);
create index on public.news (bulletin_id);

create table public.calls (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families (id) on delete cascade,
  bulletin_id uuid not null,
  listener_id uuid,
  placed_by uuid references public.users (id) on delete set null,
  status text not null default 'placed' check (status in ('placed', 'answered', 'failed')),
  at timestamptz not null default now(),
  unique (id, family_id),
  foreign key (bulletin_id, family_id) references public.bulletins (id, family_id) on delete cascade,
  foreign key (listener_id, family_id) references public.listeners (id, family_id) on delete set null (listener_id)
);
create index on public.calls (family_id, at desc);
create index on public.calls (bulletin_id);
create index on public.calls (listener_id);
create index on public.calls (placed_by);

create table public.replies (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families (id) on delete cascade,
  -- One reply for each call, even if the phone service tells us twice.
  call_id uuid not null unique,
  text text not null default '',
  english text not null default '',
  at timestamptz not null default now(),
  foreign key (call_id, family_id) references public.calls (id, family_id) on delete cascade
);
create index on public.replies (family_id);

-- An estimate of what each person has used, in paise.
create table public.spending (
  id bigint generated always as identity primary key,
  -- Kept without a name if the person leaves, so the site-wide total stays right.
  user_id uuid references public.users (id) on delete set null,
  paise int not null check (paise > 0),
  at timestamptz not null default now()
);
create index on public.spending (user_id, at);
create index on public.spending (at);

-- Which families the signed-in person belongs to. It skips row-level security, or the rule on
-- members would have to ask itself.
create function app.my_families() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select family_id from public.members where user_id = (select auth.uid());
$$;

create function app.my_owned_families() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select family_id from public.members where user_id = (select auth.uid()) and role = 'owner';
$$;

create function app.create_family(family_name text, member_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare new_family uuid; new_member uuid;
begin
  if (select auth.uid()) is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if (select count(*) from app.my_families()) >= 10 then raise exception 'Too many families' using errcode = '54000'; end if;
  insert into public.families (name) values (family_name) returning id into new_family;
  insert into public.members (family_id, user_id, name, role)
    values (new_family, (select auth.uid()), member_name, 'owner') returning id into new_member;
  insert into public.consents (family_id, member_id, kind, agreed, recorded_by)
    values (new_family, new_member, 'messages', true, (select auth.uid()));
  return new_family;
end $$;

-- Returns null if the code is wrong.
create function app.join_family(code text, member_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare found uuid; new_member uuid;
begin
  if (select auth.uid()) is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select id into found from public.families where join_code = upper(trim(code));
  if found is null then return null; end if;
  insert into public.members (family_id, user_id, name) values (found, (select auth.uid()), member_name)
    on conflict (family_id, user_id) do nothing returning id into new_member;
  if new_member is not null then
    insert into public.consents (family_id, member_id, kind, agreed, recorded_by)
      values (found, new_member, 'messages', true, (select auth.uid()));
  end if;
  return found;
end $$;

-- Notes the cost before the work is done. Returns false, and notes nothing, if it would go over a limit.
create function app.spend(person uuid, cost int, person_limit int, site_limit int) returns boolean
language plpgsql set search_path = '' as $$
declare today timestamptz := date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
begin
  perform pg_advisory_xact_lock(724001);
  if (select coalesce(sum(paise), 0) from public.spending where user_id = person and at >= today) + cost > person_limit
  or (select coalesce(sum(paise), 0) from public.spending where at >= today) + cost > site_limit then
    return false;
  end if;
  insert into public.spending (user_id, paise) values (person, cost);
  return true;
end $$;

revoke all on all functions in schema app from public;
grant execute on function app.my_families, app.my_owned_families, app.create_family, app.join_family to authenticated;

-- Start from nothing, then allow only what the website needs.
revoke all on public.users, public.families, public.members, public.listeners, public.consents, public.bulletins,
  public.messages, public.news, public.calls, public.replies, public.spending from anon, authenticated;

grant select on public.users, public.families, public.members, public.listeners, public.consents, public.bulletins,
  public.messages, public.news, public.calls, public.replies, public.spending to authenticated;
grant update (name) on public.families, public.members to authenticated;
grant delete on public.families, public.members, public.listeners, public.messages to authenticated;
grant insert (family_id, name, phone, language, call_time), update (name, phone, language, call_time) on public.listeners to authenticated;
grant insert (family_id, listener_id, member_id, kind, agreed, recorded_by) on public.consents to authenticated;
grant insert (id, family_id, member_id, sender, text, shown, photo_type, voice, source) on public.messages to authenticated;

alter table public.users enable row level security;
alter table public.families enable row level security;
alter table public.members enable row level security;
alter table public.listeners enable row level security;
alter table public.consents enable row level security;
alter table public.bulletins enable row level security;
alter table public.messages enable row level security;
alter table public.news enable row level security;
alter table public.calls enable row level security;
alter table public.replies enable row level security;
alter table public.spending enable row level security;

create policy "see yourself" on public.users for select to authenticated using (id = (select auth.uid()));
create policy "see your spending" on public.spending for select to authenticated using (user_id = (select auth.uid()));

create policy "see your families" on public.families for select to authenticated using (id in (select app.my_families()));
create policy "owners rename" on public.families for update to authenticated
  using (id in (select app.my_owned_families())) with check (id in (select app.my_owned_families()));
create policy "owners delete" on public.families for delete to authenticated using (id in (select app.my_owned_families()));

create policy "see your family" on public.members for select to authenticated using (family_id in (select app.my_families()));
create policy "rename yourself" on public.members for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
-- An owner deletes the whole family instead of leaving it without one.
create policy "leave, or remove someone" on public.members for delete to authenticated
  using (role <> 'owner' and (user_id = (select auth.uid()) or family_id in (select app.my_owned_families())));

create policy "see your listeners" on public.listeners for select to authenticated using (family_id in (select app.my_families()));
create policy "owners add listeners" on public.listeners for insert to authenticated
  with check (family_id in (select app.my_owned_families()));
create policy "owners change listeners" on public.listeners for update to authenticated
  using (family_id in (select app.my_owned_families())) with check (family_id in (select app.my_owned_families()));
create policy "owners remove listeners" on public.listeners for delete to authenticated
  using (family_id in (select app.my_owned_families()));

create policy "see your family's consents" on public.consents for select to authenticated using (family_id in (select app.my_families()));
create policy "record consent" on public.consents for insert to authenticated with check (
  recorded_by = (select auth.uid()) and (
    -- Only the owner says a listener agreed, and people only ever speak for themselves about messages.
    (kind = 'calls' and family_id in (select app.my_owned_families()))
    or (kind = 'messages' and member_id in (select id from public.members where user_id = (select auth.uid())))
  ));

create policy "see your messages" on public.messages for select to authenticated using (family_id in (select app.my_families()));
create policy "write as yourself" on public.messages for insert to authenticated with check (
  source in ('web', 'export')
  and member_id in (select m.id from public.members m where m.user_id = (select auth.uid()) and m.family_id = messages.family_id));
create policy "delete your own, or any as owner" on public.messages for delete to authenticated using (
  member_id in (select id from public.members where user_id = (select auth.uid()))
  or family_id in (select app.my_owned_families()));

create policy "see your bulletins" on public.bulletins for select to authenticated using (family_id in (select app.my_families()));
create policy "see your news" on public.news for select to authenticated using (family_id in (select app.my_families()));
create policy "see your calls" on public.calls for select to authenticated using (family_id in (select app.my_families()));
create policy "see your replies" on public.replies for select to authenticated using (family_id in (select app.my_families()));

-- Photos and audio. There are no policies for this bucket, so only the server can open it,
-- and the server checks the family first.
insert into storage.buckets (id, name, public, file_size_limit) values ('family', 'family', false, 10485760)
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;
