import path from 'node:path';
import type { BundleDatabase } from '@map-colonies/auth-bundler';
import { computeRevision, createBundle, getVersionCommand } from '@map-colonies/auth-bundler';
import type { Environments } from '@map-colonies/auth-core';
import { getS3Client } from './s3';
import { compareVersionsToBundle } from './util';
import { logger } from './telemetry/logger';
import { inStage } from './stageError';
import { reportPublishedBundle, reportWantedRevision, type PublishedBundle } from './telemetry/bundleMetrics';

type JobResult = 'unchanged' | 'published';

/**
 * Replaces the publication time with the one the database recorded, which is what a restarted
 * auth-cron reports. The bundle is already published, so a failed read is only logged.
 */
async function reportRecordedTime(
  bundleDatabase: BundleDatabase,
  environment: Environments,
  published: Omit<PublishedBundle, 'publishedAt'>
): Promise<void> {
  try {
    const recorded = await bundleDatabase.getLatestBundleByEnv(environment);
    if (recorded?.revision === published.revision) {
      reportPublishedBundle(environment, { ...published, publishedAt: recorded.createdAt });
    }
  } catch (err) {
    logger.warn({ msg: 'failed reading the publication time', bundleEnv: environment, err });
  }
}

/**
 * Builds and uploads the bundle of one environment when its data, the OPA version or the stored
 * bundle no longer match the last bundle. Throws a {@link StageError} naming the stage that failed.
 */
function getJob(bundleDatabase: BundleDatabase, environment: Environments, workdir: string): () => Promise<JobResult> {
  return async () => {
    logger.debug({ msg: 'fetching bundle information from the database', bundleEnv: environment });
    const latestBundle = await inStage('database', async () => bundleDatabase.getLatestBundleByEnv(environment));
    const latestVersions = await inStage('database', async () => bundleDatabase.getLatestVersions(environment));
    // hashing thousands of connections blocks the process, so a revision is only computed when the
    // versions differ from the recorded bundle or a bundle is actually built
    const matchesLatestBundle = latestBundle !== null && compareVersionsToBundle(latestBundle, latestVersions);
    const computeLatestRevision = async (): Promise<string> => inStage('build', () => computeRevision(latestVersions));
    reportWantedRevision(environment, matchesLatestBundle ? latestBundle.revision : await computeLatestRevision());
    const contents = {
      connections: latestVersions.connections.length,
      assets: latestVersions.assets.length,
      hasKey: latestVersions.keyVersion !== undefined,
    };
    const currentOpaVersion = await inStage('build', getVersionCommand);

    logger.debug({ msg: 'latest bundle from db', bundleEnv: environment, latestBundle, latestVersions });

    logger.debug({ msg: 'checking if bundle is up to date', bundleEnv: environment, currentOpaVersion });

    let shouldSaveBundleToDb = true;
    if (matchesLatestBundle && currentOpaVersion === latestBundle.opaVersion) {
      logger.info({ msg: 'bundle is up to date with the database, checking s3', bundleEnv: environment });
      if (latestBundle.hash === (await inStage('storage', async () => getS3Client(environment).getObjectHash()))) {
        logger.info({ msg: 's3 bundle is up to date with the database', bundleEnv: environment });
        reportPublishedBundle(environment, {
          ...contents,
          revision: latestBundle.revision,
          opaVersion: latestBundle.opaVersion,
          publishedAt: latestBundle.createdAt,
        });
        return 'unchanged';
      }
      logger.info({ msg: 's3 bundle is not up to date with the database, creating new bundle', bundleEnv: environment });
      shouldSaveBundleToDb = false;
    }

    logger.debug({ msg: 'creating new bundle as ', bundleEnv: environment });

    const revision = await computeLatestRevision();
    // differs from the above only for bundles recorded before revisions were hashes
    reportWantedRevision(environment, revision);
    const bundleContent = await inStage('database', async () => bundleDatabase.getBundleFromVersions(latestVersions));

    await inStage('build', async () => createBundle(bundleContent, workdir, 'bundle.tar.gz', undefined, revision));

    const hash = await inStage('storage', async () => getS3Client(environment).uploadFile(path.join(workdir, 'bundle.tar.gz')));

    // reported as soon as it is in storage, since OPAs can pull it even if recording it fails below.
    // When only storage was out of date, this is the recorded bundle again, not a new publication
    const published = { ...contents, revision, opaVersion: currentOpaVersion };
    const previousPublishedAt = shouldSaveBundleToDb ? undefined : latestBundle?.createdAt;
    reportPublishedBundle(environment, { ...published, publishedAt: previousPublishedAt ?? new Date() });

    if (shouldSaveBundleToDb) {
      logger.debug({ msg: 'saving bundle metadata to the database', bundleEnv: environment });
      await inStage('database', async () => bundleDatabase.saveBundle(latestVersions, hash, revision));
      await reportRecordedTime(bundleDatabase, environment, published);
    }

    logger.info({ msg: 'created new bundle successfully', bundleEnv: environment });
    return 'published';
  };
}

export { getJob, type JobResult };
