import { environmentEnum, type Environments } from '@map-colonies/auth-core';
import { Counter, type Registry } from 'prom-client';
import { inject, Lifecycle, scoped } from 'tsyringe';
import { SERVICES } from '@common/constants';

const REASONS = ['no_private_key', 'generation_error'] as const;
export type TokenFailureReason = (typeof REASONS)[number];

/**
 * Counts token creation failures by environment and reason, whether or not the request failed.
 * Every series starts at zero, because a counter that first appears at one hides its first event.
 *
 * Container scoped, because registering the counter twice on the same registry throws.
 */
@scoped(Lifecycle.ContainerScoped)
export class TokenMetrics {
  private readonly failures: Counter<'bundle_env' | 'reason'>;

  public constructor(@inject(SERVICES.METRICS) registry: Registry) {
    this.failures = new Counter({
      name: 'auth_manager_token_creation_failures_total',
      help: 'Token creation failures by environment and reason, counted whether or not the request failed',
      labelNames: ['bundle_env', 'reason'] as const,
      registers: [registry],
    });
    environmentEnum.enumValues.forEach((environment) => REASONS.forEach((reason) => this.failures.inc({ bundle_env: environment, reason }, 0)));
  }

  public recordFailure(environment: Environments, reason: TokenFailureReason): void {
    this.failures.inc({ bundle_env: environment, reason });
  }
}
