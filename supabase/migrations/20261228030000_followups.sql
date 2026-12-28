-- Whether follow-ups in bulletins made before they were joined have been linked to the news that used them.
alter table app.key_check add column followups_done boolean not null default false;
