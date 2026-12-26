-- Reels that linked members share with our Instagram account, and news meant for one listener.

create table public.instagram_links (
  -- Instagram's own id for this person when they write to us.
  sender_id text primary key,
  family_id uuid not null references public.families (id) on delete cascade,
  member_id uuid not null unique,
  created_at timestamptz not null default now(),
  foreign key (member_id, family_id) references public.members (id, family_id) on delete cascade
);
create index on public.instagram_links (family_id);

alter table public.messages drop constraint messages_source_check;
alter table public.messages add constraint messages_source_check check (source in ('web', 'export', 'whatsapp', 'telegram', 'instagram'));
-- Already described and checked, so it skips the news filter.
alter table public.messages add column summary text;
-- Null is for everyone. If the listener is removed, so is what was only for them.
alter table public.messages add column listener_id uuid;
alter table public.messages add foreign key (listener_id, family_id) references public.listeners (id, family_id) on delete cascade;
alter table public.news add column listener_id uuid;
alter table public.news add foreign key (listener_id, family_id) references public.listeners (id, family_id) on delete cascade;
alter table public.recordings add column listener_id uuid;
alter table public.recordings add foreign key (listener_id, family_id) references public.listeners (id, family_id) on delete cascade;
alter table public.recordings drop constraint recordings_bulletin_id_language_key;
alter table public.recordings add unique nulls not distinct (bulletin_id, language, listener_id);
create index on public.messages (listener_id);
create index on public.news (listener_id);
create index on public.recordings (listener_id);

revoke all on public.instagram_links from anon, authenticated;
grant select on public.instagram_links to authenticated;
alter table public.instagram_links enable row level security;
create policy "see your own link" on public.instagram_links for select to authenticated
  using (member_id in (select id from public.members where user_id = (select auth.uid())));
