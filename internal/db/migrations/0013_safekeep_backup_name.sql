UPDATE cron_jobs
SET name = '备份到SafeKeep'
WHERE job_key = 'control_plane_backup' AND is_builtin = 1;
