create table public.present_room_saves (
  library_id text not null check (library_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  room_id text not null check (room_id ~ '^[a-f0-9]{24,64}$'),
  title text not null check (char_length(title) between 1 and 120),
  saved_at timestamptz not null default now(),
  document_clock bigint not null check (document_clock >= 0),
  content_hash text not null check (content_hash ~ '^[a-f0-9]{64}$'),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  primary key (library_id, room_id)
);

create index present_room_saves_recent
  on public.present_room_saves (library_id, saved_at desc, room_id);

alter table public.present_room_saves enable row level security;
revoke all on public.present_room_saves from public, anon, authenticated;
grant select, insert, update on public.present_room_saves to service_role;
