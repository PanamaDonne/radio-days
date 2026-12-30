create table if not exists public.radio_devices (
  device_id text primary key,
  token_hash text not null unique,
  revoked boolean not null default false
);

create table if not exists public.radio_replies (
  request_id text primary key,
  device_id text not null,
  status text not null,
  language text not null,
  error text,
  audio_base64 text,
  created_at_ms bigint not null
);

create table if not exists public.radio_ask_events (
  id bigint generated always as identity primary key,
  device_id text not null,
  created_at_ms bigint not null
);

alter table public.radio_devices enable row level security;
alter table public.radio_replies enable row level security;
alter table public.radio_ask_events enable row level security;

revoke all on table public.radio_devices from anon, authenticated;
revoke all on table public.radio_replies from anon, authenticated;
revoke all on table public.radio_ask_events from anon, authenticated;

grant select, insert, update on table public.radio_devices to service_role;
grant select, insert, update on table public.radio_replies to service_role;
grant select, insert, update, delete on table public.radio_ask_events to service_role;

create or replace function public.take_radio_ask(
  p_device_id text,
  p_now bigint,
  p_window_ms bigint,
  p_radio_limit integer,
  p_global_limit integer
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  radio_count integer;
  global_count integer;
begin
  perform pg_advisory_xact_lock(hashtext('radio_ask'));
  delete from public.radio_ask_events where created_at_ms < p_now - p_window_ms;
  select count(*) into radio_count from public.radio_ask_events where device_id = p_device_id;
  select count(*) into global_count from public.radio_ask_events;
  if radio_count >= p_radio_limit or global_count >= p_global_limit then
    return false;
  end if;
  insert into public.radio_ask_events (device_id, created_at_ms) values (p_device_id, p_now);
  return true;
end;
$$;

revoke all on function public.take_radio_ask(text, bigint, bigint, integer, integer) from public, anon, authenticated;
grant execute on function public.take_radio_ask(text, bigint, bigint, integer, integer) to service_role;
