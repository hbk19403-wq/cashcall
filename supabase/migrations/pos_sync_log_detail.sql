-- Informational text for a sync run (field names and value formats of a provider response).
alter table public.pos_sync_log add column if not exists detail text;
