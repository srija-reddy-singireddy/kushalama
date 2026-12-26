-- One row for each call today's site-wide limit counts. It has no family or phone in it, and it stays
-- when a family is deleted, so deleting one can't make room for more calls.
create table public.call_counts (
  call_id uuid primary key,
  at timestamptz not null
);
create index on public.call_counts (at);
insert into public.call_counts (call_id, at) select id, at from public.calls where status <> 'failed';

revoke all on public.call_counts from anon, authenticated;
alter table public.call_counts enable row level security;
