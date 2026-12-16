import type { HealthCheck, TerminusOptions } from '@godaddy/terminus';
import type { DependencyContainer } from 'tsyringe';
import { SERVICES } from './common/constants';

export const getTerminusOptions = (container: DependencyContainer): TerminusOptions => {
  return {
    healthChecks: { '/liveness': container.resolve<HealthCheck>(SERVICES.HEALTHCHECK) },
    onSignal: container.resolve('onSignal'),
  };
};
