-- Set default 2m abnormal polling interval for existing cluster_health_check
-- and job_health_check rows when unset and compatible with the normal schedule.
UPDATE cron_jobs
SET config_json = json_set(CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END, '$.abnormal_interval', '2m')
WHERE job_key IN ('cluster_health_check', 'job_health_check')
  AND is_builtin = 1
  AND cron_expr NOT IN ('* * * * *', '*/1 * * * *')
  AND (NOT json_valid(config_json) OR json_type(config_json, '$.abnormal_interval') IS NULL);
