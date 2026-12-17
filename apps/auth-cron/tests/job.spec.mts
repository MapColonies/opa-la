import { tmpdir } from 'node:os';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BundleDatabase } from '@map-colonies/auth-bundler';
import { createBundle } from '@map-colonies/auth-bundler';
import * as authBundler from '@map-colonies/auth-bundler';
import { Environment } from '@map-colonies/auth-core';
import type { Mock } from 'vitest';
import { vi, describe, beforeEach, afterEach, afterAll, it, expect, beforeAll } from 'vitest';
import { jsLogger } from '@map-colonies/js-logger';
import type { infraOpalaCronV1Type } from '@map-colonies/schemas';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Registry } from 'prom-client';
import { getJob } from '@src/job.js';
import { createJobMetrics } from '@src/telemetry/jobMetrics.js';
import * as s3Module from '@src/s3.js';
import { getConfig, initConfig } from '@src/config.js';

vi.mock('@map-colonies/auth-bundler');
vi.mock('../src/telemetry/logger', async () => {
  return {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    __esModule: true,
    logger: await jsLogger({ enabled: false }),
  };
});

describe('job.ts', function () {
  describe('#getJob', function () {
    const db = {
      getLatestVersions: vi.fn(),
      getBundleFromVersions: vi.fn(),
      getLatestBundleByEnv: vi.fn(),
      saveBundle: vi.fn(),
    } as unknown as BundleDatabase;
    const bundleDbMock = vi.mocked(db);
    const createBundleMock = vi.mocked(createBundle);
    let s3client: S3Client;
    let cronOptions: Exclude<infraOpalaCronV1Type['cron']['np'], undefined>;
    let getVersionCommandSpy: Mock<() => Promise<string>>;
    let registry: Registry;
    let jobMetrics: ReturnType<typeof createJobMetrics>;

    beforeAll(async function () {
      await initConfig(true);
      cronOptions = getConfig().get('cron.np') as Exclude<infraOpalaCronV1Type['cron']['np'], undefined>;
      createBundleMock.mockImplementation(async (content, workdir, filePath) => {
        await writeFile(path.join(workdir, filePath), 'aviavi');
      });
      getVersionCommandSpy = vi.spyOn(authBundler, 'getVersionCommand');

      s3client = new S3Client({
        credentials: { accessKeyId: cronOptions.s3.accessKeyId, secretAccessKey: cronOptions.s3.secretAccessKey },
        endpoint: cronOptions.s3.endpoint,
        region: 'us-east-1',
        forcePathStyle: true,
      });
    });

    beforeEach(function () {
      registry = new Registry();
      jobMetrics = createJobMetrics(registry, [Environment.NP, Environment.PROD]);
      getVersionCommandSpy.mockResolvedValue('0.52.0');
    });

    afterEach(function () {
      vi.resetAllMocks();
    });

    afterAll(function () {
      vi.restoreAllMocks();
    });

    it('should create a bundle if no bundle exists', async function () {
      bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce(null);
      bundleDbMock.getLatestVersions.mockResolvedValue({
        assets: [{ name: 'avi', version: 1 }],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 1,
      });

      const promise = getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'), jobMetrics)();

      await expect(promise).resolves.not.toThrow();
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(bundleDbMock.saveBundle).toHaveBeenCalledTimes(1);
    });

    it('should create a bundle if the data versions changed', async function () {
      bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce({
        id: 1,
        assets: [{ name: 'avi', version: 1 }],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 2,
        opaVersion: '0.52.0',
        createdAt: new Date(),
        hash: 'avi',
        metadata: null,
        revision: 'revision',
      });
      bundleDbMock.getLatestVersions.mockResolvedValue({
        assets: [{ name: 'avi', version: 1 }],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 1,
      });

      const promise = getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'), jobMetrics)();

      await expect(promise).resolves.not.toThrow();
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(bundleDbMock.saveBundle).toHaveBeenCalledTimes(1);
    });

    it('should create a bundle and not save the metadata to the db if there is a mismatch between s3 and the db', async function () {
      bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce({
        id: 1,
        assets: [{ name: 'avi', version: 1 }],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 1,
        hash: 'avi',
        opaVersion: '0.52.0',
        createdAt: new Date(),
        metadata: null,
        revision: 'revision',
      });
      bundleDbMock.getLatestVersions.mockResolvedValue({
        assets: [{ name: 'avi', version: 1 }],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 1,
      });

      const promise = getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'), jobMetrics)();

      await expect(promise).resolves.not.toThrow();
      expect(createBundle).toHaveBeenCalled();
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(bundleDbMock.saveBundle).toHaveBeenCalledTimes(0);
    });

    it('should not create a bundle if the bundle in s3 is up to date', async function () {
      // eslint-disable-next-line @typescript-eslint/naming-convention
      const res = await s3client.send(new PutObjectCommand({ Bucket: cronOptions.s3.bucket, Key: cronOptions.s3.key }));
      bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce({
        id: 1,
        assets: [{ name: 'avi', version: 1 }],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 1,
        hash: res.ETag as string,
        opaVersion: '0.52.0',
        createdAt: new Date(),
        metadata: null,
        revision: 'revision',
      });
      bundleDbMock.getLatestVersions.mockResolvedValue({
        assets: [{ name: 'avi', version: 1 }],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 1,
      });

      const promise = getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'), jobMetrics)();

      await expect(promise).resolves.not.toThrow();
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(bundleDbMock.saveBundle).toHaveBeenCalledTimes(0);
    });

    it('should create a bundle if the opa version is different than the one in the db', async function () {
      // eslint-disable-next-line @typescript-eslint/naming-convention
      const res = await s3client.send(new PutObjectCommand({ Bucket: cronOptions.s3.bucket, Key: cronOptions.s3.key }));
      bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce({
        id: 1,
        assets: [{ name: 'avi', version: 1 }],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 1,
        hash: res.ETag as string,
        opaVersion: '0.51.0',
        createdAt: new Date(),
        metadata: null,
        revision: 'revision',
      });
      bundleDbMock.getLatestVersions.mockResolvedValue({
        assets: [{ name: 'avi', version: 1 }],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 1,
      });

      const promise = getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'), jobMetrics)();

      await expect(promise).resolves.not.toThrow();
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(bundleDbMock.saveBundle).toHaveBeenCalledTimes(1);
    });

    describe('metrics', function () {
      const wantedVersions = {
        assets: [{ name: 'avi', version: 1 }],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 1,
      };

      async function metric(name: string, labels: Record<string, string>): Promise<number | undefined> {
        const values = (await registry.getMetricsAsJSON()).flatMap((m) =>
          m.values.map((v) => ({ name: (v as { metricName?: string }).metricName ?? m.name, ...v }))
        );
        return values.find((v) => v.name === name && Object.entries(labels).every(([k, val]) => v.labels[k] === val))?.value;
      }

      const run = async (): Promise<void> => getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'), jobMetrics)();

      it('should expose every series at zero for each configured environment before the first run', async function () {
        for (const env of ['np', 'prod']) {
          for (const result of ['unchanged', 'published', 'failed']) {
            expect(await metric('auth_cron_runs_total', { bundle_env: env, result })).toBe(0);
          }
          for (const stage of ['database', 'build', 'upload']) {
            expect(await metric('auth_cron_run_failures_total', { bundle_env: env, stage })).toBe(0);
          }
          expect(await metric('auth_cron_run_duration_seconds_count', { bundle_env: env })).toBe(0);
        }
      });

      it('should start the last success at process start so a job that never succeeds still ages', async function () {
        const lastSuccess = await metric('auth_cron_last_success_timestamp_seconds', { bundle_env: 'np' });
        const now = Date.now() / 1000;
        expect(lastSuccess).toBeLessThanOrEqual(now);
        expect(lastSuccess).toBeGreaterThan(now - 3600);
        expect(await metric('auth_cron_runs_total', { bundle_env: 'np', result: 'failed' })).toBe(0);
      });

      it('should count a published run as a success', async function () {
        bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce(null);
        bundleDbMock.getLatestVersions.mockResolvedValue(wantedVersions);
        const before = (await metric('auth_cron_last_success_timestamp_seconds', { bundle_env: 'np' })) as number;
        await new Promise((resolve) => setTimeout(resolve, 20));

        await run();

        expect(await metric('auth_cron_runs_total', { bundle_env: 'np', result: 'published' })).toBe(1);
        expect(await metric('auth_cron_runs_total', { bundle_env: 'np', result: 'unchanged' })).toBe(0);
        expect(await metric('auth_cron_last_success_timestamp_seconds', { bundle_env: 'np' })).toBeGreaterThan(before);
        expect(await metric('auth_cron_run_duration_seconds_count', { bundle_env: 'np' })).toBe(1);
        expect(await metric('auth_cron_last_success_timestamp_seconds', { bundle_env: 'prod' })).toBe(before);
      });

      it('should count a run that finds nothing to change as a success', async function () {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        const res = await s3client.send(new PutObjectCommand({ Bucket: cronOptions.s3.bucket, Key: cronOptions.s3.key }));
        bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce({
          ...wantedVersions,
          id: 1,
          hash: res.ETag as string,
          opaVersion: '0.52.0',
          createdAt: new Date(),
          metadata: null,
          revision: 'revision',
        });
        bundleDbMock.getLatestVersions.mockResolvedValue(wantedVersions);
        const before = (await metric('auth_cron_last_success_timestamp_seconds', { bundle_env: 'np' })) as number;
        await new Promise((resolve) => setTimeout(resolve, 20));

        await run();

        expect(await metric('auth_cron_runs_total', { bundle_env: 'np', result: 'unchanged' })).toBe(1);
        expect(await metric('auth_cron_runs_total', { bundle_env: 'np', result: 'published' })).toBe(0);
        expect(await metric('auth_cron_last_success_timestamp_seconds', { bundle_env: 'np' })).toBeGreaterThan(before);
      });

      it.each([
        [
          'database',
          (): void => {
            bundleDbMock.getLatestBundleByEnv.mockRejectedValueOnce(new Error('db down'));
          },
        ],
        [
          'build',
          (): void => {
            bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce(null);
            bundleDbMock.getLatestVersions.mockResolvedValue(wantedVersions);
            createBundleMock.mockRejectedValueOnce(new Error('opa build failed'));
          },
        ],
        [
          'upload',
          (): void => {
            bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce(null);
            bundleDbMock.getLatestVersions.mockResolvedValue(wantedVersions);
            vi.spyOn(s3Module, 'getS3Client').mockReturnValue({
              uploadFile: vi.fn().mockRejectedValue(new Error('s3 down')),
            } as unknown as ReturnType<typeof s3Module.getS3Client>);
          },
        ],
      ])('should count a failure at the %s stage and not move the last success', async function (stage, arrange) {
        arrange();
        const before = await metric('auth_cron_last_success_timestamp_seconds', { bundle_env: 'np' });

        await expect(run()).rejects.toThrow();

        expect(await metric('auth_cron_run_failures_total', { bundle_env: 'np', stage })).toBe(1);
        expect(await metric('auth_cron_runs_total', { bundle_env: 'np', result: 'failed' })).toBe(1);
        expect(await metric('auth_cron_runs_total', { bundle_env: 'np', result: 'published' })).toBe(0);
        expect(await metric('auth_cron_last_success_timestamp_seconds', { bundle_env: 'np' })).toBe(before);
        expect(await metric('auth_cron_run_duration_seconds_count', { bundle_env: 'np' })).toBe(1);
      });
    });
  });
});
