import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOCKER_VOLUME_NAME_RE,
  MAX_VOLUME_UPLOAD_BYTES,
  MIN_VOLUME_PASSPHRASE,
  VolumeTransferError,
  isEncryptedVolumeArchiveName,
  isSupportedVolumeArchiveName,
  parseVolumeErrorPayload,
  validateVolumeExportPassphrase,
} from '../src/lib/volumeTransfer.ts';
import {
  buildDockerVolumeExportDownloadPath,
  buildDockerVolumeExportTicketPath,
  buildHostVolumeExportDownloadPath,
  buildHostVolumeExportTicketPath,
} from '../src/api/volumes.ts';
import { formatActionLabel } from '../src/lib/actionLabels.ts';

describe('volumeTransfer helpers', () => {
  it('validates supported and encrypted volume archive filenames', () => {
    assert.equal(isSupportedVolumeArchiveName('pgdata.tar.gz'), true);
    assert.equal(isSupportedVolumeArchiveName('PGDATA.TGZ'), true);
    assert.equal(isSupportedVolumeArchiveName('backup.tar'), true);
    assert.equal(isSupportedVolumeArchiveName('secret.ndvol'), true);
    assert.equal(isSupportedVolumeArchiveName('notes.zip'), false);
    assert.equal(isSupportedVolumeArchiveName('readme.txt'), false);

    assert.equal(isEncryptedVolumeArchiveName('secret.ndvol'), true);
    assert.equal(isEncryptedVolumeArchiveName('SECRET.NDVOL'), true);
    assert.equal(isEncryptedVolumeArchiveName('plain.tar.gz'), false);
  });

  it('validates optional export passphrase length and confirmation', () => {
    assert.equal(MIN_VOLUME_PASSPHRASE, 6);
    assert.equal(MAX_VOLUME_UPLOAD_BYTES, 10 * 1024 * 1024 * 1024);
    assert.equal(validateVolumeExportPassphrase('', ''), '');
    assert.equal(validateVolumeExportPassphrase('12345', '12345'), 'too_short');
    assert.equal(validateVolumeExportPassphrase('123456', '654321'), 'mismatch');
    assert.equal(validateVolumeExportPassphrase('123456', '123456'), '');
  });

  it('builds properly encoded export ticket and POST download paths without query tickets', () => {
    assert.equal(
      buildDockerVolumeExportTicketPath('node-1', 'pg_data.1'),
      '/api/v1/nodes/node-1/docker/volumes/pg_data.1/export-ticket',
    );
    assert.equal(
      buildDockerVolumeExportDownloadPath('node-1', 'pg_data.1'),
      '/api/v1/nodes/node-1/docker/volumes/pg_data.1/export',
    );
    assert.equal(
      buildHostVolumeExportTicketPath('c-1', 'n-2', 'app-data'),
      '/api/v1/clusters/c-1/nodes/n-2/host-volumes/app-data/export-ticket',
    );
    assert.equal(
      buildHostVolumeExportDownloadPath('c-1', 'n-2', 'app-data'),
      '/api/v1/clusters/c-1/nodes/n-2/host-volumes/app-data/export',
    );
  });

  it('parses structured volume_in_use and infers status codes from iframe JSON errors', () => {
    const err = parseVolumeErrorPayload(
      409,
      JSON.stringify({
        error: { code: 'volume_in_use', message: 'busy' },
        in_use: ['postgres-1', 'worker-2'],
      }),
    );
    assert.ok(err instanceof VolumeTransferError);
    assert.equal(err.status, 409);
    assert.equal(err.code, 'volume_in_use');
    assert.equal(err.message, 'busy');
    assert.deepEqual(err.inUse, ['postgres-1', 'worker-2']);

    const limitErr = parseVolumeErrorPayload(
      0,
      JSON.stringify({ error: { code: 'transfer_limit', message: 'too many' } }),
    );
    assert.equal(limitErr.status, 429);
    assert.equal(limitErr.code, 'transfer_limit');
  });

  it('validates Docker volume names and provides zh/en action labels', () => {
    assert.equal(DOCKER_VOLUME_NAME_RE.test('pgdata_01.prod-a'), true);
    assert.equal(DOCKER_VOLUME_NAME_RE.test('../escape'), false);
    assert.equal(DOCKER_VOLUME_NAME_RE.test('-bad'), false);

    assert.equal(formatActionLabel('docker.volume_export', 'zh'), '导出 Docker Local Volume');
    assert.equal(formatActionLabel('docker.volume_import', 'en'), 'Import Docker Local Volume');
    assert.equal(formatActionLabel('nomad.host_volume_export', 'zh'), '导出 Nomad Host Volume');
    assert.equal(formatActionLabel('nomad.host_volume_import', 'en'), 'Import Nomad Host Volume');
  });
});
