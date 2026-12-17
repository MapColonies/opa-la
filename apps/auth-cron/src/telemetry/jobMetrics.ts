/* eslint-disable @typescript-eslint/naming-convention -- Prometheus label names are snake_case */
import { Counter, Gauge, Histogram, type Registry } from 'prom-client';

const MS_PER_SECOND = 1000;
const RESULTS = ['unchanged', 'published', 'failed'] as const;
const STAGES = ['database', 'build', 'upload'] as const;
// eslint-disable-next-line @typescript-eslint/no-magic-numbers
const DURATION_BUCKETS = [0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300];

type RunResult = (typeof RESULTS)[number];
type RunStage = (typeof STAGES)[number];

interface JobMetrics {
  lastSuccess: Gauge<'bundle_env'>;
  runs: Counter<'bundle_env' | 'result'>;
  failures: Counter<'bundle_env' | 'stage'>;
  duration: Histogram<'bundle_env'>;
}

/**
 * Registers the metrics of the bundle job. Every series of each configured environment exists
 * before the first run, because a counter that first appears at one hides its first event.
 * The last success starts at the process start time, so a job that never succeeds still ages.
 */
function createJobMetrics(registry: Registry, environments: readonly string[]): JobMetrics {
  const lastSuccess = new Gauge({
    name: 'auth_cron_last_success_timestamp_seconds',
    help: 'Unix time of the last successful bundle job run, or of the process start if none succeeded yet. A run that finds nothing to change is a success.',
    labelNames: ['bundle_env'] as const,
    registers: [registry],
  });
  const runs = new Counter({
    name: 'auth_cron_runs_total',
    help: 'Bundle job runs by result',
    labelNames: ['bundle_env', 'result'] as const,
    registers: [registry],
  });
  const failures = new Counter({
    name: 'auth_cron_run_failures_total',
    help: 'Failed bundle job runs by the stage that failed',
    labelNames: ['bundle_env', 'stage'] as const,
    registers: [registry],
  });
  const duration = new Histogram({
    name: 'auth_cron_run_duration_seconds',
    help: 'Duration of bundle job runs, failed ones included',
    labelNames: ['bundle_env'] as const,
    buckets: DURATION_BUCKETS,
    registers: [registry],
  });

  const processStart = Date.now() / MS_PER_SECOND - process.uptime();
  for (const bundleEnv of environments) {
    lastSuccess.set({ bundle_env: bundleEnv }, processStart);
    RESULTS.forEach((result) => runs.inc({ bundle_env: bundleEnv, result }, 0));
    STAGES.forEach((stage) => failures.inc({ bundle_env: bundleEnv, stage }, 0));
    duration.zero({ bundle_env: bundleEnv });
  }

  return { lastSuccess, runs, failures, duration };
}

export { createJobMetrics, type JobMetrics, type RunResult, type RunStage };
