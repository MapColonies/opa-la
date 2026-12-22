import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { jsLogger } from '@map-colonies/js-logger';
import { trace } from '@opentelemetry/api';
import { StatusCodes } from 'http-status-codes';
import type { Application } from 'express';
import type { DependencyContainer } from 'tsyringe';
import { Pool } from 'pg';
import supertest from 'supertest';
import { getApp } from '@src/app.js';
import { initConfig } from '@src/common/config.js';
import { SERVICES } from '@src/common/constants.js';

describe('metrics', function () {
  let app: Application;
  let depContainer: DependencyContainer;

  beforeAll(async function () {
    await initConfig(true);
  });

  beforeEach(async function () {
    [app, depContainer] = await getApp({
      override: [
        { token: SERVICES.LOGGER, provider: { useValue: await jsLogger({ enabled: false }) } },
        { token: SERVICES.TRACER, provider: { useValue: trace.getTracer('testTracer') } },
      ],
      useChild: true,
    });
  });

  afterEach(async function () {
    await depContainer.resolve(Pool).end();
  });

  describe('GET /metrics', function () {
    it('should expose every token creation failure series at zero before any request', async function () {
      const res = await supertest.agent(app).get('/metrics');

      expect(res.status).toBe(StatusCodes.OK);
      const series = res.text.split('\n').filter((line) => line.startsWith('auth_manager_token_creation_failures_total{'));
      expect(series).toHaveLength(6);
      for (const env of ['np', 'stage', 'prod']) {
        for (const reason of ['no_private_key', 'generation_error']) {
          expect(series).toContainEqual(expect.stringMatching(new RegExp(`\\{(?=.*bundle_env="${env}")(?=.*reason="${reason}").*\\} 0$`)));
        }
      }
    });
  });
});
