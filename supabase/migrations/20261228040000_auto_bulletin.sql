-- When a bulletin was last started by itself, so one that fails isn't tried again every minute.
alter table public.families add column auto_tried_at timestamptz;
