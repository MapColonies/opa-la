/* eslint-disable @typescript-eslint/naming-convention -- Prometheus label names */
import { Gauge } from 'prom-client';
import type { Environments } from '@map-colonies/auth-core';
import { metricsRegistry } from './metrics';

const MS_PER_SECOND = 1000;

interface PublishedBundle {
  revision: string;
  opaVersion: string;
  publishedAt: Date;
  connections: number;
  assets: number;
  hasKey: boolean;
}

const wantedRevision = new Gauge({
  name: 'auth_cron_wanted_revision_info',
  help: 'Revision of the latest connections, assets and key in the database, as of the start of the last run that could read them. Always 1.',
  labelNames: ['bundle_env', 'revision'] as const,
  registers: [metricsRegistry],
});
const publishedRevision = new Gauge({
  name: 'auth_cron_published_revision_info',
  help: 'Revision and OPA version of the bundle in storage, as last uploaded or confirmed current. Always 1.',
  labelNames: ['bundle_env', 'revision', 'opa_version'] as const,
  registers: [metricsRegistry],
});
const publicationTime = new Gauge({
  name: 'auth_cron_publication_timestamp_seconds',
  help: 'Unix time the published bundle was published',
  labelNames: ['bundle_env'] as const,
  registers: [metricsRegistry],
});
const connectionCount = new Gauge({
  name: 'auth_cron_bundle_connections',
  help: 'Number of connections in the published bundle',
  labelNames: ['bundle_env'] as const,
  registers: [metricsRegistry],
});
const assetCount = new Gauge({
  name: 'auth_cron_bundle_assets',
  help: 'Number of assets in the published bundle',
  labelNames: ['bundle_env'] as const,
  registers: [metricsRegistry],
});
const hasKeyGauge = new Gauge({
  name: 'auth_cron_bundle_has_key',
  help: 'Whether the published bundle has a key (1) or not (0)',
  labelNames: ['bundle_env'] as const,
  registers: [metricsRegistry],
});

// the label sets currently exposed, so that a new revision replaces the old one instead of adding to it
const currentWanted = new Map<Environments, { bundle_env: Environments; revision: string }>();
const currentPublished = new Map<Environments, { bundle_env: Environments; revision: string; opa_version: string }>();

function replaceInfo<T extends Record<string, string>>(
  gauge: Gauge<keyof T & string>,
  current: Map<Environments, T>,
  env: Environments,
  labels: T
): void {
  const previous = current.get(env);
  if (previous) {
    gauge.remove(previous);
  }
  gauge.set(labels, 1);
  current.set(env, labels);
}

function reportWantedRevision(environment: Environments, revision: string): void {
  replaceInfo(wantedRevision, currentWanted, environment, { bundle_env: environment, revision });
}

function reportPublishedBundle(environment: Environments, bundle: PublishedBundle): void {
  const labels = { bundle_env: environment };
  replaceInfo(publishedRevision, currentPublished, environment, { ...labels, revision: bundle.revision, opa_version: bundle.opaVersion });
  publicationTime.set(labels, bundle.publishedAt.getTime() / MS_PER_SECOND);
  connectionCount.set(labels, bundle.connections);
  assetCount.set(labels, bundle.assets);
  hasKeyGauge.set(labels, bundle.hasKey ? 1 : 0);
}

export { reportWantedRevision, reportPublishedBundle, type PublishedBundle };
