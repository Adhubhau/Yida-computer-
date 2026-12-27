-- Migration 003: Persistent AI advisor rate limiting (multi-instance safe)
-- Safe, idempotent migration. DO NOT run against production without explicit approval.

create table if not exists public.ai_usage_limits (
  subject_key text not null,
  window_date date not null default (now() at time zone 'Asia/Kolkata')::date,
  window_minute timestamptz not null default date_trunc('minute', now()),
  minute_count integer not null default 0,
  daily_count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (subject_key, window_date)
);

alter table public.ai_usage_limits enable row level security;
revoke all on table public.ai_usage_limits from anon, authenticated;
grant select on table public.ai_usage_limits to authenticated;

drop policy if exists ai_usage_limits_admin_select on public.ai_usage_limits;
create policy ai_usage_limits_admin_select
  on public.ai_usage_limits
  for select
  to authenticated
  using (private.is_admin());

-- Atomic quota check-and-increment RPC called by the ai-advisor Edge Function.
-- Enforces both per-minute burst limit and per-day quota across all edge instances.
create or replace function public.check_and_increment_ai_quota(
  p_subject_key text,
  p_max_per_minute integer default 12,
  p_max_per_day integer default 60
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := left(trim(coalesce(p_subject_key, '')), 128);
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_now_min timestamptz := date_trunc('minute', now());
  v_row public.ai_usage_limits;
begin
  if v_key = '' then
    return jsonb_build_object('allowed', false, 'reason', 'Missing rate-limit subject.');
  end if;

  insert into public.ai_usage_limits (subject_key, window_date, window_minute, minute_count, daily_count, updated_at)
    values (v_key, v_today, v_now_min, 0, 0, now())
    on conflict (subject_key, window_date) do nothing;

  select * into v_row
    from public.ai_usage_limits
    where subject_key = v_key and window_date = v_today
    for update;

  if v_row.window_minute < v_now_min then
    v_row.window_minute := v_now_min;
    v_row.minute_count := 0;
  end if;

  if v_row.minute_count >= greatest(1, p_max_per_minute) then
    return jsonb_build_object('allowed', false, 'reason', 'minute_limit', 'dailyUsed', v_row.daily_count);
  end if;
  if v_row.daily_count >= greatest(1, p_max_per_day) then
    return jsonb_build_object('allowed', false, 'reason', 'daily_limit', 'dailyUsed', v_row.daily_count);
  end if;

  update public.ai_usage_limits
    set window_minute = v_row.window_minute,
        minute_count = v_row.minute_count + 1,
        daily_count = v_row.daily_count + 1,
        updated_at = now()
    where subject_key = v_key and window_date = v_today;

  return jsonb_build_object('allowed', true, 'dailyUsed', v_row.daily_count + 1, 'dailyLimit', p_max_per_day);
end;
$$;

revoke all on function public.check_and_increment_ai_quota(text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_and_increment_ai_quota(text, integer, integer) to service_role;
