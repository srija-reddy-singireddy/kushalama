-- Family groups on Telegram that a bot reads.

-- One-time codes that connect an account or group elsewhere to a member here. Only the server can see them.
create table public.link_codes (
  code_hash text primary key,
  kind text not null check (kind in ('telegram', 'instagram')),
  family_id uuid not null references public.families (id) on delete cascade,
  member_id uuid not null,
  expires_at timestamptz not null default now() + interval '15 minutes',
  foreign key (member_id, family_id) references public.members (id, family_id) on delete cascade
);
create index on public.link_codes (member_id);
create index on public.link_codes (family_id);

create table public.telegram_groups (
  id uuid primary key default gen_random_uuid(),
  -- A group feeds one family only.
  chat_id bigint not null unique,
  title text not null default '',
  family_id uuid not null references public.families (id) on delete cascade,
  -- Who connected it.
  member_id uuid,
  created_at timestamptz not null default now(),
  unique (id, family_id),
  foreign key (member_id, family_id) references public.members (id, family_id) on delete set null (member_id)
);
create index on public.telegram_groups (family_id);
create index on public.telegram_groups (member_id);

-- Disconnecting a group deletes its messages.
alter table public.messages add column group_id uuid;
alter table public.messages add foreign key (group_id, family_id) references public.telegram_groups (id, family_id) on delete cascade;
create index on public.messages (group_id);

revoke all on public.link_codes, public.telegram_groups from anon, authenticated;
grant select on public.telegram_groups to authenticated;
alter table public.link_codes enable row level security;
alter table public.telegram_groups enable row level security;
create policy "see your groups" on public.telegram_groups for select to authenticated using (family_id in (select app.my_families()));
