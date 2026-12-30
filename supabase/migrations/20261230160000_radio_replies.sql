create table if not exists public.radio_replies (
  request_id text primary key,
  status text not null,
  language text not null,
  error text,
  audio_base64 text,
  created_at_ms bigint not null
);

alter table public.radio_replies enable row level security;

revoke all on table public.radio_replies from anon, authenticated;
