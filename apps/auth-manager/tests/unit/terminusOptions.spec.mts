import { container as rootContainer } from 'tsyringe';
import { describe, expect, it, vi } from 'vitest';
import { SERVICES } from '@src/common/constants.js';
import { getTerminusOptions } from '@src/terminusOptions.js';

describe('getTerminusOptions', () => {
  const healthCheck = vi.fn();
  const onSignal = vi.fn();
  const container = rootContainer.createChildContainer();
  container.register(SERVICES.HEALTHCHECK, { useValue: healthCheck });
  container.register('onSignal', { useValue: onSignal });

  it('should register only the health check paths', () => {
    const options = getTerminusOptions(container);

    expect(options.healthChecks).toEqual({ '/liveness': healthCheck });
  });

  it('should run the shutdown handler when terminus calls onSignal', async () => {
    const options = getTerminusOptions(container);

    await options.onSignal?.();

    expect(onSignal).toHaveBeenCalledTimes(1);
  });
});
