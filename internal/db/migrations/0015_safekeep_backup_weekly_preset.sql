UPDATE cron_jobs
SET schedule_type = 'weekly',
    cron_expr = '0 0 * * 1',
    next_run_at = NULL
WHERE job_key = 'control_plane_backup'
  AND is_builtin = 1
  AND cron_expr IN ('30 1 * * *', '30 1 * * 0');
