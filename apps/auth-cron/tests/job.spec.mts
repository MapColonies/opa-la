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
import { metricValue } from 'test-utils';
import type { infraOpalaCronV1Type } from '@map-colonies/schemas';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getJob } from '@src/job.js';
import { StageError } from '@src/stageError.js';
import * as s3Module from '@src/s3.js';
import { getConfig, initConfig } from '@src/config.js';
import { metricsRegistry } from '@src/telemetry/metrics.js';

vi.mock('@map-colonies/auth-bundler');
vi.mock('@src/telemetry/metrics.js', async () => {
  const promClient = await import('prom-client');
  return { metricsRegistry: new promClient.Registry() };
});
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

      const promise = getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'))();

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

      const promise = getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'))();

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

      const promise = getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'))();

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

      const promise = getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'))();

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

      const promise = getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'))();

      await expect(promise).resolves.not.toThrow();
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(bundleDbMock.saveBundle).toHaveBeenCalledTimes(1);
    });

    describe('result and failing stage', function () {
      const wantedVersions = {
        assets: [{ name: 'avi', version: 1 }],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 1,
      };

      const run = async (): Promise<string> => getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'))();

      it('should return published when it uploads a new bundle', async function () {
        bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce(null);
        bundleDbMock.getLatestVersions.mockResolvedValue(wantedVersions);

        await expect(run()).resolves.toBe('published');
      });

      it('should return unchanged when the stored bundle is up to date', async function () {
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

        await expect(run()).resolves.toBe('unchanged');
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
          'storage',
          (): void => {
            bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce(null);
            bundleDbMock.getLatestVersions.mockResolvedValue(wantedVersions);
            vi.spyOn(s3Module, 'getS3Client').mockReturnValue({
              uploadFile: vi.fn().mockRejectedValue(new Error('s3 down')),
            } as unknown as ReturnType<typeof s3Module.getS3Client>);
          },
        ],
        [
          'storage',
          (): void => {
            bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce({
              ...wantedVersions,
              id: 1,
              hash: 'hash',
              opaVersion: '0.52.0',
              createdAt: new Date(),
              metadata: null,
              revision: 'revision',
            });
            bundleDbMock.getLatestVersions.mockResolvedValue(wantedVersions);
            vi.spyOn(s3Module, 'getS3Client').mockReturnValue({
              getObjectHash: vi.fn().mockRejectedValue(new Error('getaddrinfo EAI_AGAIN')),
            } as unknown as ReturnType<typeof s3Module.getS3Client>);
          },
        ],
      ])('should throw a StageError naming the %s stage, keeping the original error', async function (stage, arrange) {
        arrange();

        const err: unknown = await run().catch((e: unknown) => e);

        expect(err).toBeInstanceOf(StageError);
        expect(err).toHaveProperty('stage', stage);
        expect(err).toHaveProperty('message', `${stage} stage failed`);
        expect((err as StageError).cause).toBeInstanceOf(Error);
      });
    });

    describe('revision and bundle metrics', function () {
      const wantedVersions = {
        assets: [
          { name: 'avi', version: 1 },
          { name: 'iva', version: 2 },
        ],
        environment: Environment.NP,
        connections: [{ name: 'avi', version: 1 }],
        keyVersion: 1,
      };
      const createdAt = new Date('2026-01-01T00:00:00Z');
      const recorded = { ...wantedVersions, id: 1, hash: 'hash', opaVersion: '0.52.0', createdAt, metadata: null, revision: 'np-old' };
      const storage = { getObjectHash: vi.fn(), uploadFile: vi.fn() };

      const run = async (): Promise<string> => getJob(bundleDbMock, Environment.NP, path.join(tmpdir(), 'authcrontests'))();
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Prometheus label names
      const publishedLabels = (revision: string): Record<string, string> => ({ bundle_env: 'np', revision, opa_version: '0.52.0' });

      /** The label sets currently exposed for a metric */
      const exposed = async (name: string): Promise<Record<string, unknown>[]> =>
        (await metricsRegistry.getSingleMetric(name)?.get())?.values.map((value) => value.labels) ?? [];
      const value = async (name: string): Promise<number | undefined> => metricValue(metricsRegistry, name, { bundle_env: 'np' });

      const publish = (revision: string): void => {
        vi.mocked(authBundler.computeRevision).mockReturnValue(revision);
        bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce(null);
      };
      const upToDate = (): void => {
        vi.mocked(authBundler.computeRevision).mockReturnValue('np-old');
        bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce(recorded);
        storage.getObjectHash.mockResolvedValue('hash');
      };

      beforeEach(function () {
        metricsRegistry.resetMetrics();
        bundleDbMock.getLatestVersions.mockResolvedValue(wantedVersions);
        storage.uploadFile.mockResolvedValue('new-hash');
        vi.spyOn(s3Module, 'getS3Client').mockReturnValue(storage as unknown as ReturnType<typeof s3Module.getS3Client>);
      });

      it('should expose the wanted and published revision, OPA version and contents of a new bundle', async function () {
        publish('np-new');

        await run();

        expect(await exposed('auth_cron_wanted_revision_info')).toEqual([{ bundle_env: 'np', revision: 'np-new' }]);
        expect(await exposed('auth_cron_published_revision_info')).toEqual([publishedLabels('np-new')]);
        expect(await value('auth_cron_bundle_connections')).toBe(1);
        expect(await value('auth_cron_bundle_assets')).toBe(2);
        expect(await value('auth_cron_bundle_has_key')).toBe(1);
      });

      it('should expose the time the database recorded for a new bundle', async function () {
        publish('np-new');
        bundleDbMock.getLatestBundleByEnv.mockResolvedValueOnce({ ...recorded, revision: 'np-new' });

        await run();

        expect(await value('auth_cron_publication_timestamp_seconds')).toBe(1767225600);
      });

      it('should expose the recorded bundle and its time when storage is already current, as after a restart', async function () {
        upToDate();

        await run();

        expect(await exposed('auth_cron_published_revision_info')).toEqual([publishedLabels('np-old')]);
        expect(await value('auth_cron_publication_timestamp_seconds')).toBe(1767225600);
        expect(await value('auth_cron_bundle_assets')).toBe(2);
      });

      it('should keep the recorded publication time when it only restores storage', async function () {
        upToDate();
        storage.getObjectHash.mockResolvedValue('other-hash');

        await run();

        expect(await exposed('auth_cron_published_revision_info')).toEqual([publishedLabels('np-old')]);
        expect(await value('auth_cron_publication_timestamp_seconds')).toBe(1767225600);
      });

      it('should take the wanted revision from the recorded bundle, without hashing, when the versions match it', async function () {
        upToDate();
        vi.mocked(authBundler.computeRevision).mockReturnValue('np-computed');

        await run();

        expect(await exposed('auth_cron_wanted_revision_info')).toEqual([{ bundle_env: 'np', revision: 'np-old' }]);
        expect(authBundler.computeRevision).not.toHaveBeenCalled();
      });

      it('should expose only the current revision after it changes', async function () {
        upToDate();
        await run();
        publish('np-new');

        await run();

        expect(await exposed('auth_cron_wanted_revision_info')).toEqual([{ bundle_env: 'np', revision: 'np-new' }]);
        expect(await exposed('auth_cron_published_revision_info')).toEqual([publishedLabels('np-new')]);
      });

      it('should move the wanted revision but not the published one when the upload fails', async function () {
        upToDate();
        await run();
        publish('np-new');
        storage.uploadFile.mockRejectedValue(new Error('s3 down'));

        await expect(run()).rejects.toThrow('storage stage failed');

        expect(await exposed('auth_cron_wanted_revision_info')).toEqual([{ bundle_env: 'np', revision: 'np-new' }]);
        expect(await exposed('auth_cron_published_revision_info')).toEqual([publishedLabels('np-old')]);
        expect(await value('auth_cron_publication_timestamp_seconds')).toBe(1767225600);
      });

      it('should expose the uploaded bundle even when recording it in the database fails', async function () {
        publish('np-new');
        bundleDbMock.saveBundle.mockRejectedValueOnce(new Error('db down'));

        await expect(run()).rejects.toThrow('database stage failed');

        expect(await exposed('auth_cron_published_revision_info')).toEqual([publishedLabels('np-new')]);
      });

      it('should expose that a published bundle has no key', async function () {
        publish('np-new');
        bundleDbMock.getLatestVersions.mockResolvedValue({ ...wantedVersions, keyVersion: undefined });

        await run();

        expect(await value('auth_cron_bundle_has_key')).toBe(0);
      });
    });
  });
});
