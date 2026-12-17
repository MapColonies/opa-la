import { Counter, Gauge, Histogram } from 'prom-client';
import type { Environments } from '@map-colonies/auth-core';
import type { JobResult } from '../job';
import { STAGES, StageError } from '../stageError';
import { metricsRegistry } from './metrics';

const MS_PER_SECOND = 1000;
const RESULTS: readonly (JobResult | 'failed')[] = ['unchanged', 'published', 'failed'];
// eslint-disable-next-line @typescript-eslint/no-magic-numbers
const DURATION_BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300];

const lastSuccess = new Gauge({
  name: 'auth_cron_last_success_timestamp_seconds',
  help: 'Unix time of the last successful bundle job run, or of the process start if none succeeded yet. A run that finds nothing to change is a success.',
  labelNames: ['bundle_env'] as const,
  registers: [metricsRegistry],
});
const runs = new Counter({
  name: 'auth_cron_runs_total',
  help: 'Bundle job runs by result',
  labelNames: ['bundle_env', 'result'] as const,
  registers: [metricsRegistry],
});
const failures = new Counter({
  name: 'auth_cron_run_failures_total',
  help: 'Failed bundle job runs by the stage that failed',
  labelNames: ['bundle_env', 'stage'] as const,
  registers: [metricsRegistry],
});
const duration = new Histogram({
  name: 'auth_cron_run_duration_seconds',
  help: 'Duration of bundle job runs, failed ones included',
  labelNames: ['bundle_env'] as const,
  buckets: DURATION_BUCKETS,
  registers: [metricsRegistry],
});

/**
 * Wraps the bundle job of one environment so each run is timed and counted by result, failures by
 * stage, and a successful run (unchanged or published) sets the last success time.
 *
 * The environment's series exist from the moment it is wrapped, because a counter that first
 * appears at one hides its first event. The last success starts at the process start time, so a
 * job that never succeeds still ages.
 */
function withRunMetrics(job: () => Promise<JobResult>, environment: Environments): () => Promise<void> {
  const labels = { bundle_env: environment };

  lastSuccess.set(labels, Date.now() / MS_PER_SECOND - process.uptime());
  RESULTS.forEach((result) => runs.inc({ ...labels, result }, 0));
  STAGES.forEach((stage) => failures.inc({ ...labels, stage }, 0));
  duration.zero(labels);

  return async () => {
    const endTimer = duration.startTimer(labels);
    try {
      const result = await job();
      runs.inc({ ...labels, result });
      lastSuccess.set(labels, Date.now() / MS_PER_SECOND);
    } catch (err) {
      runs.inc({ ...labels, result: 'failed' });
      if (err instanceof StageError) {
        failures.inc({ ...labels, stage: err.stage });
      }
      throw err;
    } finally {
      endTimer();
    }
  };
}

export { withRunMetrics };
