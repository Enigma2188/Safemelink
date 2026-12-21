select to_regclass('public.safety_watchdog_v2_runner_control') is not null as runner_control,
to_regclass('public.safety_watchdog_v2_sessions') is not null as isolated_sessions,
exists(select 1 from cron.job where active and jobname='safemelink-ios-v2-pilot') as pilot_job,
(select count(*) from public.safety_sos_v2_accounts where enabled) as enabled_accounts,
(select count(*) from public.safety_watchdog_sessions where state in ('ACTIVE','AWAITING_CONFIRMATION')) as active_sessions,
(select count(*) from pg_proc where pronamespace='public'::regnamespace and proname='start_my_safety_watchdog_v2' and pronargs=5) as dual_interval_rpc;
