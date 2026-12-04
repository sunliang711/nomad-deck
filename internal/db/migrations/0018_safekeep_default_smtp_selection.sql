-- Include smtp_config by default in existing SafeKeep backup selections once.
UPDATE system_settings
SET value = json_insert(value, '$.items[#]', 'smtp_config')
WHERE key = 'backup.selection'
  AND json_valid(value)
  AND json_type(value, '$.items') = 'array'
  AND value LIKE '%"safekeep_config"%'
  AND value NOT LIKE '%"smtp_config"%'
  AND value NOT LIKE '%"system_settings"%';

UPDATE cron_jobs
SET payload_json = json_insert(payload_json, '$.selection.items[#]', 'smtp_config')
WHERE json_valid(payload_json)
  AND json_extract(payload_json, '$.type') = 'safekeep_backup'
  AND json_type(payload_json, '$.selection.items') = 'array'
  AND payload_json LIKE '%"safekeep_config"%'
  AND payload_json NOT LIKE '%"smtp_config"%'
  AND payload_json NOT LIKE '%"system_settings"%';
