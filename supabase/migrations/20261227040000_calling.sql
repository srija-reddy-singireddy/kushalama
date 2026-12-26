-- Calls to a chosen listener, on their own if the family wants, and who each reply is for.

alter table public.listeners add column auto_call boolean not null default false;
grant insert (auto_call), update (auto_call) on public.listeners to authenticated;

alter table public.calls drop constraint calls_status_check;
-- "missed" rang but wasn't picked up. "failed" never rang.
alter table public.calls add constraint calls_status_check check (status in ('placed', 'answered', 'missed', 'failed'));

-- The people the reply speaks to, or else those whose news was read out.
alter table public.replies add column for_names text[] not null default '{}';
