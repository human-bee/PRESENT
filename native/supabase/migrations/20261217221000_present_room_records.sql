-- Private record backend for the PRESENT server. Never included in room exports.
create table public.present_room_records (
  library_id text not null,
  room_id text not null,
  owner_id text not null,
  kind text not null,
  entity_id text not null,
  version bigint not null default 0,
  body jsonb not null,
  expires_at timestamptz,
  primary key (library_id, room_id, owner_id, kind, entity_id)
);
create index present_record_expiry on public.present_room_records (library_id, expires_at)
  where expires_at is not null;

alter table public.present_room_records enable row level security;
revoke all on public.present_room_records from public, anon, authenticated;
grant select, insert, update, delete on public.present_room_records to service_role;

create function public.present_room_record(
  operation text, library text, address jsonb, expected bigint default null,
  payload jsonb default null, lifetime_ms bigint default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  stamp timestamptz := clock_timestamp();
  expiry timestamptz := stamp + lifetime_ms * interval '1 millisecond';
  answer jsonb;
begin
  if operation = 'sweep' then
    delete from public.present_room_records where library_id = library and expires_at <= stamp;
    return 'true'::jsonb;
  elsif operation = 'get' then
    select jsonb_build_object('version', version, 'value', body) into answer
      from public.present_room_records
      where library_id = library and room_id = address->>'room' and owner_id = address->>'owner'
        and kind = address->>'kind' and entity_id = address->>'id'
        and (expires_at is null or expires_at > stamp);
    return answer;
  elsif operation <> 'put' or operation is null then
    raise exception 'Unknown room record operation';
  end if;

  if expected is null then
    insert into public.present_room_records as existing
      (library_id, room_id, owner_id, kind, entity_id, body, expires_at)
      values (library, address->>'room', address->>'owner', address->>'kind', address->>'id', payload, expiry)
      on conflict (library_id, room_id, owner_id, kind, entity_id) do update
        set version = 0, body = excluded.body, expires_at = excluded.expires_at
        where existing.expires_at <= stamp;
  else
    update public.present_room_records set version = version + 1, body = payload, expires_at = expiry
      where library_id = library and room_id = address->>'room' and owner_id = address->>'owner'
        and kind = address->>'kind' and entity_id = address->>'id' and version = expected
        and (expires_at is null or expires_at > stamp);
  end if;
  return to_jsonb(found);
end
$$;
revoke all on function public.present_room_record(text,text,jsonb,bigint,jsonb,bigint) from public, anon, authenticated;
grant execute on function public.present_room_record(text,text,jsonb,bigint,jsonb,bigint) to service_role;
