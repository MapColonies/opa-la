/* eslint-disable @typescript-eslint/naming-convention -- Prometheus label names are snake_case */
import path from 'node:path';
import type { BundleDatabase } from '@map-colonies/auth-bundler';
import { computeRevision, createBundle, getVersionCommand } from '@map-colonies/auth-bundler';
import type { Environments } from '@map-colonies/auth-core';
import { getS3Client } from './s3';
import { compareVersionsToBundle } from './util';
import { logger } from './telemetry/logger';
import type { JobMetrics, RunResult, RunStage } from './telemetry/jobMetrics';

class StageError extends Error {
  public constructor(
    public readonly stage: RunStage,
    cause: unknown
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

async function inStage<T>(stage: RunStage, action: () => T | Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (err) {
    throw new StageError(stage, err);
  }
}

const MS_PER_SECOND = 1000;

export function getJob(bundleDatabase: BundleDatabase, environment: Environments, workdir: string, metrics: JobMetrics): () => Promise<void> {
  const labels = { bundle_env: environment };

  const run = async (): Promise<RunResult> => {
    logger.debug({ msg: 'fetching bundle information from the database', bundleEnv: environment });
    const latestBundle = await inStage('database', async () => bundleDatabase.getLatestBundleByEnv(environment));
    const latestVersions = await inStage('database', async () => bundleDatabase.getLatestVersions(environment));
    const currentOpaVersion = await inStage('build', getVersionCommand);

    logger.debug({ msg: 'latest bundle from db', bundleEnv: environment, latestBundle, latestVersions });

    logger.debug({ msg: 'checking if bundle is up to date', bundleEnv: environment, currentOpaVersion });

    let shouldSaveBundleToDb = true;
    if (latestBundle !== null && currentOpaVersion === latestBundle.opaVersion && compareVersionsToBundle(latestBundle, latestVersions)) {
      logger.info({ msg: 'bundle is up to date with the database, checking s3', bundleEnv: environment });
      if (latestBundle.hash === (await inStage('upload', async () => getS3Client(environment).getObjectHash()))) {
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

    const hash = await inStage('upload', async () => getS3Client(environment).uploadFile(path.join(workdir, 'bundle.tar.gz')));

    if (shouldSaveBundleToDb) {
      logger.debug({ msg: 'saving bundle metadata to the database', bundleEnv: environment });
      await inStage('database', async () => bundleDatabase.saveBundle(latestVersions, hash, revision));
    }

    logger.info({ msg: 'created new bundle successfully', bundleEnv: environment });
    return 'published';
  };

  return async () => {
    const endTimer = metrics.duration.startTimer(labels);
    try {
      const result = await run();
      metrics.runs.inc({ ...labels, result });
      metrics.lastSuccess.set(labels, Date.now() / MS_PER_SECOND);
    } catch (err) {
      metrics.runs.inc({ ...labels, result: 'failed' });
      if (err instanceof StageError) {
        metrics.failures.inc({ ...labels, stage: err.stage });
        throw err.cause;
      }
      throw err;
    } finally {
      endTimer();
    }
  };
}
