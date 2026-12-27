-- Questions, problems and ideas sent from the support page. Anyone can send one, signed in or not.
-- Only the server can see them. Read and answer them in Supabase's Table Editor.
create table public.support_tickets (
  number bigint generated always as identity (start with 1001) primary key,
  kind text not null check (kind in ('help', 'problem', 'idea')),
  email text not null check (char_length(email) <= 254),
  message text not null check (char_length(message) between 1 and 4000),
  status text not null default 'open' check (status in ('open', 'answered', 'closed')),
  at timestamptz not null default now()
);
revoke all on public.support_tickets from anon, authenticated;
alter table public.support_tickets enable row level security;
