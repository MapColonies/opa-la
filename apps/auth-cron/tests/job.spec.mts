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
import { getJob } from '@src/job.js';
import { StageError } from '@src/stageError.js';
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
  });
});
