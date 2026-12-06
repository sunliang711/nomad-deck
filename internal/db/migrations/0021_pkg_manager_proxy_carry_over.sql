-- Host package managers (apt-get / dnf) used to follow the Docker install
-- proxy switch. Installations that enabled that switch with an HTTP(S) system
-- proxy keep routing host package managers through it; the two switches are
-- independent afterwards.
INSERT INTO system_settings (key, value, is_secret, updated_at)
SELECT 'proxy.use_for_pkg_manager', 'true', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE key = 'proxy.use_for_pkg_manager')
  AND COALESCE(
        (SELECT value FROM system_settings WHERE key = 'proxy.use_for_docker_install'),
        (SELECT value FROM system_settings WHERE key = 'proxy.use_for_releases'),
        'false'
      ) = 'true'
  AND EXISTS (
        SELECT 1 FROM system_settings
        WHERE key = 'proxy.config'
          AND json_valid(value)
          AND json_extract(value, '$.type') IN ('http', 'https')
      );
