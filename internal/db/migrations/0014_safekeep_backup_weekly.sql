UPDATE cron_jobs
SET schedule_type = 'cron',
    cron_expr = '30 1 * * 0',
    next_run_at = NULL
WHERE job_key = 'control_plane_backup'
  AND is_builtin = 1
  AND cron_expr = '30 1 * * *';
