import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Registry } from 'prom-client';
import { jsLogger } from '@map-colonies/js-logger';
import { getFakeConnection } from 'test-utils';
import type { Drizzle, Environments } from '@map-colonies/auth-core';
import { ConnectionManager } from '@src/connection/models/connectionManager.js';
import type { ConnectionRepository } from '@src/connection/DAL/connectionRepository.js';
import type { DomainRepository } from '@src/domain/DAL/domainRepository.js';
import type { KeyRepository } from '@src/key/DAL/keyRepository.js';
import { TokenMetrics, type TokenFailureReason } from '@src/connection/models/tokenMetrics.js';

const logger = await jsLogger({ enabled: false });

async function tokenFailures(registry: Registry, bundleEnv: Environments, reason: TokenFailureReason): Promise<number | undefined> {
  const metric = (await registry.getMetricsAsJSON()).find((m) => m.name === 'auth_manager_token_creation_failures_total');
  return metric?.values.find((v) => v.labels.bundle_env === bundleEnv && v.labels.reason === reason)?.value;
}

describe('ConnectionManager', () => {
  describe('#upsertConnection', () => {
    let manager: ConnectionManager;
    let registry: Registry;
    const mockReturning = vi.fn();
    const mockValues = vi.fn();
    const mockTx = {
      insert: vi.fn(),
      query: {
        client: {
          findFirst: vi.fn(),
        },
      },
    };
    const connectionRepository = {
      getMaxVersionWithLock: vi.fn(),
      getMaxVersion: vi.fn(),
    };
    const domainRepository = {
      checkInputForNonExistingDomains: vi.fn(),
    };
    const keyRepository = {
      getLatestKeys: vi.fn(),
    };
    const drizzle = {
      transaction: vi.fn(),
    };

    beforeEach(function () {
      vi.resetAllMocks();
      mockTx.query.client.findFirst.mockResolvedValue({});
      domainRepository.checkInputForNonExistingDomains.mockResolvedValue([]);
      mockValues.mockReturnValue({ returning: mockReturning });
      mockTx.insert.mockReturnValue({ values: mockValues });
      drizzle.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockTx));

      registry = new Registry();
      manager = new ConnectionManager(
        logger,
        connectionRepository as unknown as ConnectionRepository,
        domainRepository as unknown as DomainRepository,
        keyRepository as unknown as KeyRepository,
        drizzle as unknown as Drizzle,
        new TokenMetrics(registry)
      );
    });

    it('should update the connection,return it, and advance the version by 1 if it exist in the database and the version matches', async () => {
      const connection = getFakeConnection();
      connection.version = 2;
      connectionRepository.getMaxVersionWithLock.mockResolvedValue(1);
      mockReturning.mockResolvedValue([connection]);

      const connectionPromise = manager.upsertConnection({ ...connection, version: 1 });

      await expect(connectionPromise).resolves.toStrictEqual(connection);
      expect(connectionRepository.getMaxVersionWithLock).toHaveBeenCalledTimes(1);
      expect(mockTx.insert).toHaveBeenCalledTimes(1);
      expect(mockValues).toHaveBeenCalledWith(connection);
    });

    it('should return the connection with empty token if the token generation failed and ignoreTokenErrors is true', async () => {
      const connection = getFakeConnection();
      connection.token = '';
      connectionRepository.getMaxVersionWithLock.mockResolvedValue(1);
      mockReturning.mockResolvedValue([connection]);
      keyRepository.getLatestKeys = vi.fn().mockResolvedValue([{ environment: connection.environment, privateKey: 'avi' }]);

      const connectionRes = await manager.upsertConnection({ ...connection, version: 1 }, true);

      expect(connectionRes).toHaveProperty('token', '');
    });

    describe('token creation failure metrics', () => {
      it('should count a missing private key for the environment when the request fails', async () => {
        const connection = getFakeConnection(false, { environment: 'stage', token: '' });
        keyRepository.getLatestKeys.mockResolvedValue([]);

        await expect(manager.upsertConnection({ ...connection, version: 1 })).rejects.toThrow();

        expect(await tokenFailures(registry, 'stage', 'no_private_key')).toBe(1);
        expect(await tokenFailures(registry, 'stage', 'generation_error')).toBe(0);
      });

      it('should count a missing private key for the environment when token errors are ignored and the request succeeds', async () => {
        const connection = getFakeConnection(false, { environment: 'np', token: '' });
        connectionRepository.getMaxVersionWithLock.mockResolvedValue(null);
        mockReturning.mockResolvedValue([connection]);
        keyRepository.getLatestKeys.mockResolvedValue([]);

        await expect(manager.upsertConnection({ ...connection, version: 1 }, true)).resolves.toHaveProperty('token', '');

        expect(await tokenFailures(registry, 'np', 'no_private_key')).toBe(1);
      });

      it('should count a token generation error for the environment when the request fails', async () => {
        const connection = getFakeConnection(false, { environment: 'np', token: '' });
        keyRepository.getLatestKeys.mockResolvedValue([{ environment: 'np', privateKey: { kty: 'invalid' } }]);

        await expect(manager.upsertConnection({ ...connection, version: 1 })).rejects.toThrow();

        expect(await tokenFailures(registry, 'np', 'generation_error')).toBe(1);
      });

      it('should count a token generation error for the environment when token errors are ignored and the request succeeds', async () => {
        const connection = getFakeConnection(false, { environment: 'prod', token: '' });
        connectionRepository.getMaxVersionWithLock.mockResolvedValue(null);
        mockReturning.mockResolvedValue([connection]);
        keyRepository.getLatestKeys.mockResolvedValue([{ environment: 'prod', privateKey: { kty: 'invalid' } }]);

        await expect(manager.upsertConnection({ ...connection, version: 1 }, true)).resolves.toHaveProperty('token', '');

        expect(await tokenFailures(registry, 'prod', 'generation_error')).toBe(1);
        expect(await tokenFailures(registry, 'prod', 'no_private_key')).toBe(0);
        expect(await tokenFailures(registry, 'np', 'generation_error')).toBe(0);
      });
    });
  });
});
