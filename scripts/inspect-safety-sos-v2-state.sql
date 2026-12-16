-- READ ONLY. Development preflight; no SQL text, PII, location or tokens returned.
select jsonb_build_object(
  'fixture_exists', to_regclass('public.safety_sos_v2_test_fixture') is not null,
  'accounts', (select count(*) from public.safety_sos_v2_accounts),
  'enabled_accounts', (select count(*) from public.safety_sos_v2_accounts where enabled),
  'operations', (select count(*) from public.safety_sos_v2_operations),
  'resolutions', (select count(*) from public.safety_watchdog_v2_resolutions),
  'sessions', (select count(*) from public.safety_watchdog_sessions),
  'outbox', (select count(*) from public.safety_watchdog_outbox),
  'deliveries', (select count(*) from public.safety_watchdog_deliveries),
  'inflight_transactions', (select count(*) from pg_catalog.pg_stat_activity a
    where a.pid <> pg_backend_pid() and a.datname = current_database()
      and a.state in ('active','idle in transaction')
      and a.query ~ '(safety_sos_v2|safety_watchdog_v2|create_or_reuse_my_sos_v2|process_safety_watchdog_v2)')
) as preflight;

select jobname, schedule, active
from cron.job
where command ~ '(process_due_safety_watchdogs|process_safety_watchdog_v2|safety_watchdog_outbox)'
order by jobname;
