-- The hackathon judges' accounts. The judge login only opens accounts listed here, and only the server can see the list.
create table public.judges (
  number int primary key check (number between 1 and 30),
  user_id uuid not null unique references public.users (id) on delete cascade
);
revoke all on public.judges from anon, authenticated;
alter table public.judges enable row level security;
