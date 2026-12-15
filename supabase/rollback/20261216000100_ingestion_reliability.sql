-- Undoes 20261216000100_ingestion_reliability.sql. Deploy the previous release first.
-- Loses reading positions, heartbeats and per-record error detail only; papers and run history stay.
begin;
drop function public.report_ingestion_progress(uuid, boolean, text, integer, integer, integer, integer, integer, integer, jsonb, integer, integer, integer, jsonb);
drop function public.begin_source_ingestion(text, text, text, integer);
drop function public.expire_stale_ingestion_runs();
alter table public.ingestion_runs
  drop column heartbeat_at, drop column sweep_id, drop column pages_read, drop column error_detail;
drop table public.ingestion_sweeps;
commit;
