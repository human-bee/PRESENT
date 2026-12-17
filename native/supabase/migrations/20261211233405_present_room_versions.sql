-- A checkpoint and its current-room pointer must commit together.
create table public.present_room_versions (
  like public.present_room_saves including defaults including constraints,
  primary key (library_id, room_id, content_hash)
);
alter table public.present_room_versions enable row level security;
revoke all on public.present_room_versions from public, anon, authenticated;
grant select, insert on public.present_room_versions to service_role;

create index present_room_versions_recent
  on public.present_room_versions (library_id, room_id, saved_at desc, content_hash);

create function public.present_record_room_version() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.present_room_versions
    (library_id, room_id, title, saved_at, document_clock, content_hash, snapshot)
  values
    (new.library_id, new.room_id, new.title, new.saved_at, new.document_clock, new.content_hash, new.snapshot)
  on conflict (library_id, room_id, content_hash) do nothing;
  return new;
end;
$$;
revoke execute on function public.present_record_room_version() from public, anon, authenticated;
grant execute on function public.present_record_room_version() to service_role;

create trigger record_present_room_version
  after insert or update of content_hash on public.present_room_saves
  for each row execute function public.present_record_room_version();

insert into public.present_room_versions
  (library_id, room_id, title, saved_at, document_clock, content_hash, snapshot)
select library_id, room_id, title, saved_at, document_clock, content_hash, snapshot
from public.present_room_saves
on conflict (library_id, room_id, content_hash) do nothing;
