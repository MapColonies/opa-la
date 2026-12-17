import { Environment } from '@map-colonies/auth-core';
import { describe, beforeEach, it, expect, vi } from 'vitest';
import { withRunMetrics } from '@src/telemetry/jobMetrics.js';
import { metricsRegistry } from '@src/telemetry/metrics.js';
import { StageError } from '@src/stageError.js';
import type { JobResult } from '@src/job.js';

vi.mock('@src/telemetry/metrics.js', async () => {
  const promClient = await import('prom-client');
  return { metricsRegistry: new promClient.Registry() };
});

const MS_PER_SECOND = 1000;

async function metric(name: string, labels: Record<string, string>): Promise<number | undefined> {
  const values = (await metricsRegistry.getMetricsAsJSON()).flatMap((m) =>
    m.values.map((v) => ({ name: (v as { metricName?: string }).metricName ?? m.name, ...v }))
  );
  return values.find((v) => v.name === name && Object.entries(labels).every(([key, value]) => v.labels[key] === value))?.value;
}

const lastSuccess = async (bundleEnv: string): Promise<number | undefined> =>
  metric('auth_cron_last_success_timestamp_seconds', { bundle_env: bundleEnv });
const runs = async (result: string): Promise<number | undefined> => metric('auth_cron_runs_total', { bundle_env: 'np', result });
const failures = async (stage: string): Promise<number | undefined> => metric('auth_cron_run_failures_total', { bundle_env: 'np', stage });
const runCount = async (): Promise<number | undefined> => metric('auth_cron_run_duration_seconds_count', { bundle_env: 'np' });

const succeeding =
  (result: JobResult): (() => Promise<JobResult>) =>
  async () =>
    new Promise((resolve) => setTimeout(() => resolve(result), 20));
const failing =
  (err: Error): (() => Promise<JobResult>) =>
  async () =>
    Promise.reject(err);

describe('jobMetrics.ts', function () {
  describe('#withRunMetrics', function () {
    beforeEach(function () {
      metricsRegistry.resetMetrics();
    });

    it('should expose every series of the wrapped environments at zero before the first run', async function () {
      withRunMetrics(succeeding('published'), Environment.NP);
      withRunMetrics(succeeding('published'), Environment.PROD);

      for (const bundleEnv of ['np', 'prod']) {
        for (const result of ['unchanged', 'published', 'failed']) {
          expect(await metric('auth_cron_runs_total', { bundle_env: bundleEnv, result })).toBe(0);
        }
        for (const stage of ['database', 'build', 'storage']) {
          expect(await metric('auth_cron_run_failures_total', { bundle_env: bundleEnv, stage })).toBe(0);
        }
        expect(await metric('auth_cron_run_duration_seconds_count', { bundle_env: bundleEnv })).toBe(0);
      }
    });

    it('should start the last success at process start, so a job that never succeeds still ages', async function () {
      const job = withRunMetrics(failing(new StageError('database', new Error('db down'))), Environment.NP);
      await expect(job()).rejects.toThrow();

      const processStart = Date.now() / MS_PER_SECOND - process.uptime();
      expect(await lastSuccess('np')).toBeCloseTo(processStart, 0);
    });

    it.each<JobResult>(['published', 'unchanged'])('should count a %s run as a success', async function (result) {
      const job = withRunMetrics(succeeding(result), Environment.NP);
      const before = (await lastSuccess('np')) as number;

      await job();

      expect(await runs(result)).toBe(1);
      expect(await runs('failed')).toBe(0);
      expect(await lastSuccess('np')).toBeGreaterThan(before);
      expect(await runCount()).toBe(1);
    });

    it.each(['database', 'build', 'storage'] as const)(
      'should count a failure at the %s stage, rethrow it and not move the last success',
      async function (stage) {
        const err = new StageError(stage, new Error('boom'));
        const job = withRunMetrics(failing(err), Environment.NP);
        const before = await lastSuccess('np');

        await expect(job()).rejects.toBe(err);

        expect(await failures(stage)).toBe(1);
        expect(await runs('failed')).toBe(1);
        expect(await runs('published')).toBe(0);
        expect(await lastSuccess('np')).toBe(before);
        expect(await runCount()).toBe(1);
      }
    );

    it('should count a failure outside any stage as failed only', async function () {
      const job = withRunMetrics(failing(new Error('unexpected')), Environment.NP);

      await expect(job()).rejects.toThrow('unexpected');

      expect(await runs('failed')).toBe(1);
      for (const stage of ['database', 'build', 'storage']) {
        expect(await failures(stage)).toBe(0);
      }
    });

    it('should leave other environments untouched', async function () {
      const job = withRunMetrics(succeeding('published'), Environment.NP);
      withRunMetrics(succeeding('published'), Environment.PROD);
      const prodBefore = await lastSuccess('prod');

      await job();

      expect(await metric('auth_cron_runs_total', { bundle_env: 'prod', result: 'published' })).toBe(0);
      expect(await lastSuccess('prod')).toBe(prodBefore);
    });
  });
});
