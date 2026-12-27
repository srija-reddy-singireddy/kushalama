-- Members who send their news to our own WhatsApp number, one to one.

create table public.whatsapp_links (
  -- WhatsApp's id for this person when they write to our business. It changes if their number does.
  sender_id text primary key,
  -- Missing for people who have hidden their number behind a username.
  phone text,
  family_id uuid not null references public.families (id) on delete cascade,
  member_id uuid not null unique,
  -- When they last wrote. WhatsApp only lets us write freely for 24 hours after that.
  last_at timestamptz not null default now(),
  -- When to ask them for news each day, in India's time. Null is never.
  ask_at time check (ask_at between '09:00' and '20:30'),
  asked_on date,
  created_at timestamptz not null default now(),
  foreign key (member_id, family_id) references public.members (id, family_id) on delete cascade
);
create index on public.whatsapp_links (family_id);

alter table public.link_codes drop constraint link_codes_kind_check;
alter table public.link_codes add constraint link_codes_kind_check check (kind in ('telegram', 'instagram', 'whatsapp'));

revoke all on public.whatsapp_links from anon, authenticated;
grant select (family_id, member_id, ask_at) on public.whatsapp_links to authenticated;
alter table public.whatsapp_links enable row level security;
create policy "see your own link" on public.whatsapp_links for select to authenticated
  using (member_id in (select id from public.members where user_id = (select auth.uid())));
