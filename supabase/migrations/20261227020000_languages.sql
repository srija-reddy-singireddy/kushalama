-- One recording for each language a family's listeners speak. They all carry the same news.

create table public.recordings (
  -- Also the name of its audio file.
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families (id) on delete cascade,
  bulletin_id uuid not null,
  language text not null check (language ~ '^[a-z]{2,3}-IN$'),
  script text not null check (script <> ''),
  unique (bulletin_id, language),
  unique (id, family_id),
  foreign key (bulletin_id, family_id) references public.bulletins (id, family_id) on delete cascade
);
create index on public.recordings (family_id);

-- Bulletins made before this keep their audio, which was named after the bulletin.
insert into public.recordings (id, family_id, bulletin_id, language, script)
  select id, family_id, id, language, script from public.bulletins where script <> '';
alter table public.bulletins drop column script, drop column language;

-- The recording a call plays.
alter table public.calls add column recording_id uuid;
update public.calls c set recording_id = r.id from public.recordings r where r.bulletin_id = c.bulletin_id;
delete from public.calls where recording_id is null;
alter table public.calls alter column recording_id set not null;
alter table public.calls add foreign key (recording_id, family_id) references public.recordings (id, family_id) on delete cascade;
create index on public.calls (recording_id);

-- The language of the reply, which may not be the one the bulletin was in.
alter table public.replies add column language text not null default 'te-IN';

revoke all on public.recordings from anon, authenticated;
grant select on public.recordings to authenticated;
alter table public.recordings enable row level security;
create policy "see your recordings" on public.recordings for select to authenticated using (family_id in (select app.my_families()));
