import { defineConfig, globalIgnores } from 'eslint/config';
import tsBaseConfig, { namingConventions } from '@map-colonies/eslint-config/ts-base';
import vitestConfig from '@map-colonies/eslint-config/vitest';

export default defineConfig(
  tsBaseConfig,
  vitestConfig,
  {
    rules: {
      // Prometheus label names are snake_case
      '@typescript-eslint/naming-convention': [
        ...namingConventions,
        { selector: 'objectLiteralProperty', format: ['snake_case'], filter: { regex: '^bundle_env$', match: true } },
      ],
    },
  },
  globalIgnores(['vitest.config.mts', 'ui/**/*', 'drizzle.config.mts'])
);
