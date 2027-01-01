-- Append-only dispatch evidence for durable agent runs (2027-01-02
-- dispatch wiring). One jsonb array per run: seq, step index,
-- attempt, tool name and dispatch time per actual tool dispatch,
-- in dispatch order. Written only while the completion-gate shadow
-- switch is ON; the default empty array keeps every existing row
-- and every shadow-OFF run byte-identical in behavior. Counts,
-- indexes and tool names only -- never params, goal or bodies.

alter table public.origin_agent_runs
  add column if not exists dispatch_log jsonb not null default '[]'::jsonb;
alter table public.origin_agent_runs
  drop constraint if exists origin_agent_run_dispatch_log_shape;
alter table public.origin_agent_runs
  add constraint origin_agent_run_dispatch_log_shape
    check (jsonb_typeof(dispatch_log) = 'array' and jsonb_array_length(dispatch_log) <= 1024 and octet_length(dispatch_log::text) <= 131072);
