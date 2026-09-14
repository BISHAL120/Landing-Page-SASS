-- Alerting (requirement 28, plan §3).
--
-- The health check answers "what is the state now". This is what remembers that
-- a component *entered* a bad state, so an alert fires once when it breaks and
-- once when it recovers, rather than on every sweep.
--
-- The ledger is the deduplication: one OPEN row per component. A sweep that
-- finds the same problem again updates `detail` and `last_seen_at` and reports
-- `UPDATED`, which is deliberately not something to notify on.
--
-- Severity is the plan's split: PAGE for what breaks selling or isolation
-- (dead-letter growth, provisioning failures), TICKET for what degrades
-- reporting or one store's tracking.

create table public.platform_alerts (
  id uuid primary key default gen_random_uuid(),
  component text not null,
  severity text not null,
  status text not null default 'OPEN',
  detail text not null,
  opened_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_at timestamptz,
  acknowledged_at timestamptz,
  acknowledged_by uuid references public.profiles (id) on delete set null,

  constraint platform_alerts_severity check (severity in ('PAGE', 'TICKET')),
  constraint platform_alerts_status check (status in ('OPEN', 'RESOLVED')),
  constraint platform_alerts_component_length
    check (length(component) between 1 and 64),
  constraint platform_alerts_detail_length check (length(detail) <= 500),
  -- A resolved alert always carries the time it resolved, and an open one never
  -- does. Otherwise "resolved but when" is unanswerable.
  constraint platform_alerts_resolved_state
    check ((status = 'RESOLVED') = (resolved_at is not null))
);

-- One open alert per component. This is the dedup: a second sweep finding the
-- same problem cannot open a second row.
create unique index platform_alerts_open_unique
  on public.platform_alerts (component)
  where status = 'OPEN';

create index platform_alerts_status_idx
  on public.platform_alerts (status, opened_at desc);
create index platform_alerts_history_idx
  on public.platform_alerts (component, opened_at desc);

-- ---------------------------------------------------------------------------
-- The transitions
-- ---------------------------------------------------------------------------

/**
 * Opens or refreshes a component's alert.
 *
 * Returns `OPENED` only when there was no open alert, which is the single case
 * worth notifying on: a page per sweep would train whoever is on call to ignore
 * it.
 */
create or replace function public.record_platform_alert(
  p_component text,
  p_severity text,
  p_detail text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing uuid;
begin
  if p_severity not in ('PAGE', 'TICKET') then
    raise exception 'Unknown alert severity' using errcode = '22023';
  end if;

  select a.id into existing
  from public.platform_alerts a
  where a.component = p_component
    and a.status = 'OPEN';

  if existing is null then
    insert into public.platform_alerts (component, severity, detail)
    values (p_component, p_severity, left(coalesce(p_detail, 'Unspecified'), 500));

    return 'OPENED';
  end if;

  update public.platform_alerts
  set detail = left(coalesce(p_detail, 'Unspecified'), 500),
      severity = p_severity,
      last_seen_at = now()
  where id = existing;

  return 'UPDATED';
end;
$$;

/** Resolves a component's alert, returning whether one was open. */
create or replace function public.resolve_platform_alert(p_component text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  affected integer;
begin
  update public.platform_alerts
  set status = 'RESOLVED',
      resolved_at = now()
  where component = p_component
    and status = 'OPEN';

  get diagnostics affected = row_count;

  return case when affected > 0 then 'RESOLVED' else 'NONE' end;
end;
$$;

/** An operator's acknowledgement, with the reason every operator action needs. */
create or replace function public.acknowledge_platform_alert(
  p_alert_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  affected integer;
begin
  if not public.is_platform_admin() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  if coalesce(trim(p_reason), '') = '' then
    raise exception 'An acknowledgement needs a reason' using errcode = '22023';
  end if;

  update public.platform_alerts
  set acknowledged_at = now(),
      acknowledged_by = (select auth.uid())
  where id = p_alert_id
    and status = 'OPEN'
    and acknowledged_at is null;

  get diagnostics affected = row_count;

  if affected = 0 then
    raise exception 'That alert is not open, or is already acknowledged'
      using errcode = '22023';
  end if;

  perform public.record_platform_audit(
    'alert.acknowledged',
    'platform_alert',
    p_alert_id::text,
    jsonb_build_object('reason', trim(p_reason))
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

alter table public.platform_alerts enable row level security;

-- Operators read the ledger; nobody writes it through PostgREST.
create policy "platform_alerts_select_admin"
  on public.platform_alerts
  for select
  to authenticated
  using (public.is_platform_admin());

revoke all on table public.platform_alerts from anon, authenticated;
grant select on table public.platform_alerts to authenticated;
grant all on table public.platform_alerts to service_role;

-- The evaluation is the sweep's, and it runs server-side.
revoke execute on function public.record_platform_alert(text, text, text)
  from public, anon, authenticated;
grant execute on function public.record_platform_alert(text, text, text) to service_role;

revoke execute on function public.resolve_platform_alert(text)
  from public, anon, authenticated;
grant execute on function public.resolve_platform_alert(text) to service_role;

-- Operator-facing; `is_platform_admin` is checked inside.
revoke execute on function public.acknowledge_platform_alert(uuid, text)
  from public, anon;
grant execute on function public.acknowledge_platform_alert(uuid, text)
  to authenticated, service_role;
