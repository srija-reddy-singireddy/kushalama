-- Whether someone pressed Call, or it went out by itself. Empty for calls from before this was kept.
alter table public.calls add column by_hand boolean;
