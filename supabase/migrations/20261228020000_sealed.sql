-- Names, numbers and words are locked by the server before they get here, with a key the database never sees.
-- What is stored is longer than what was typed, so the server checks lengths instead.

alter table public.families drop constraint families_name_check;
alter table public.members drop constraint members_name_check;
alter table public.listeners drop constraint listeners_name_check, drop constraint listeners_phone_check;
alter table public.messages drop constraint messages_sender_check, drop constraint messages_text_check;
alter table public.families add check (char_length(name) between 1 and 600);
alter table public.members add check (char_length(name) between 1 and 600);
alter table public.listeners add check (char_length(name) between 1 and 600), add check (char_length(phone) between 9 and 200);
alter table public.messages add check (char_length(sender) between 1 and 600), add check (char_length(text) <= 70000);

-- WhatsApp's id for someone can be their number. sender_id is now a keyed hash, only for finding them, and this is the id itself, locked.
alter table public.whatsapp_links add column person text;

-- For reading long lists a page at a time.
create index on public.messages (family_id, at desc, id desc);
create index on public.bulletins (family_id, at desc, id desc);
create index on public.calls (family_id, at desc, id desc);

-- Something locked with the key, to notice a wrong one before it is used.
create table app.key_check (one boolean primary key default true check (one), sealed text not null, files_done boolean not null default false);

-- The family's id comes from the server, because its name is locked with a key made from it.
drop function app.create_family(text, text);
create function app.create_family(new_family uuid, family_name text, member_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare new_member uuid; first_time boolean;
begin
  if (select auth.uid()) is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if (select count(*) from app.my_families()) >= 10 then raise exception 'Too many families' using errcode = '54000'; end if;
  update public.users set free_start_at = now() where id = (select auth.uid()) and free_start_at is null;
  first_time := found;
  insert into public.families (id, name, paid_until)
    values (new_family, family_name, case when first_time then now() + interval '30 days' else now() end);
  if first_time then
    insert into public.credit_entries (family_id, kind, paise, ref) values (new_family, 'free', 3500, 'free:' || new_family);
  end if;
  insert into public.members (family_id, user_id, name, role)
    values (new_family, (select auth.uid()), member_name, 'owner') returning id into new_member;
  insert into public.consents (family_id, member_id, kind, agreed, recorded_by)
    values (new_family, new_member, 'messages', true, (select auth.uid()));
  return new_family;
end $$;
revoke all on function app.create_family from public, anon;
grant execute on function app.create_family to authenticated;
