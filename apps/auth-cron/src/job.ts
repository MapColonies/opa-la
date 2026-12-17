import path from 'node:path';
import type { BundleDatabase } from '@map-colonies/auth-bundler';
import { computeRevision, createBundle, getVersionCommand } from '@map-colonies/auth-bundler';
import type { Environments } from '@map-colonies/auth-core';
import { getS3Client } from './s3';
import { compareVersionsToBundle } from './util';
import { logger } from './telemetry/logger';
import { inStage } from './stageError';

export type JobResult = 'unchanged' | 'published';

/**
 * Builds and uploads the bundle of one environment when its data, the OPA version or the stored
 * bundle no longer match the last bundle. Throws a {@link StageError} naming the stage that failed.
 */
export function getJob(bundleDatabase: BundleDatabase, environment: Environments, workdir: string): () => Promise<JobResult> {
  return async () => {
    logger.debug({ msg: 'fetching bundle information from the database', bundleEnv: environment });
    const latestBundle = await inStage('database', async () => bundleDatabase.getLatestBundleByEnv(environment));
    const latestVersions = await inStage('database', async () => bundleDatabase.getLatestVersions(environment));
    const currentOpaVersion = await inStage('build', getVersionCommand);

    logger.debug({ msg: 'latest bundle from db', bundleEnv: environment, latestBundle, latestVersions });

    logger.debug({ msg: 'checking if bundle is up to date', bundleEnv: environment, currentOpaVersion });

    let shouldSaveBundleToDb = true;
    if (latestBundle !== null && currentOpaVersion === latestBundle.opaVersion && compareVersionsToBundle(latestBundle, latestVersions)) {
      logger.info({ msg: 'bundle is up to date with the database, checking s3', bundleEnv: environment });
      if (latestBundle.hash === (await inStage('storage', async () => getS3Client(environment).getObjectHash()))) {
        logger.info({ msg: 's3 bundle is up to date with the database', bundleEnv: environment });
        return 'unchanged';
      }
      logger.info({ msg: 's3 bundle is not up to date with the database, creating new bundle', bundleEnv: environment });
      shouldSaveBundleToDb = false;
    }

    logger.debug({ msg: 'creating new bundle as ', bundleEnv: environment });

    const revision = await inStage('build', () => computeRevision(latestVersions));
    const bundleContent = await inStage('database', async () => bundleDatabase.getBundleFromVersions(latestVersions));

    await inStage('build', async () => createBundle(bundleContent, workdir, 'bundle.tar.gz', undefined, revision));

    const hash = await inStage('storage', async () => getS3Client(environment).uploadFile(path.join(workdir, 'bundle.tar.gz')));

    if (shouldSaveBundleToDb) {
      logger.debug({ msg: 'saving bundle metadata to the database', bundleEnv: environment });
      await inStage('database', async () => bundleDatabase.saveBundle(latestVersions, hash, revision));
    }

    logger.info({ msg: 'created new bundle successfully', bundleEnv: environment });
    return 'published';
  };
}
