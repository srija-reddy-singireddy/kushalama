-- Members who send their news to the Telegram bot in a private chat.

create table public.telegram_links (
  chat_id bigint primary key,
  family_id uuid not null references public.families (id) on delete cascade,
  member_id uuid not null unique,
  -- When they last wrote. Nobody is asked for news after a week of silence.
  last_at timestamptz not null default now(),
  -- When to ask them for news each day, in India's time. Null is never.
  ask_at time default '19:00' check (ask_at between '09:00' and '20:30'),
  asked_on date,
  created_at timestamptz not null default now(),
  foreign key (member_id, family_id) references public.members (id, family_id) on delete cascade
);
create index on public.telegram_links (family_id);

alter table public.link_codes drop constraint link_codes_kind_check;
alter table public.link_codes add constraint link_codes_kind_check check (kind in ('telegram', 'telegram-chat', 'instagram', 'whatsapp'));

revoke all on public.telegram_links from anon, authenticated;
grant select (family_id, member_id, ask_at) on public.telegram_links to authenticated;
alter table public.telegram_links enable row level security;
create policy "see your own link" on public.telegram_links for select to authenticated
  using (member_id in (select id from public.members where user_id = (select auth.uid())));
