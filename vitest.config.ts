import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./tests/setup.ts'],
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
      // Measure the full Node/backend surface plus pure-logic frontend modules.
      // Presentational React components (src/**/*.tsx) are excluded and this
      // exclusion is disclosed in the engineering report.
      include: [
        'server.ts',
        'server/**/*.ts',
        'worker.ts',
        'api/**/*.ts',
        'src/lib/**/*.ts',
        'src/data/**/*.ts',
      ],
      exclude: ['server/iconv-lite-worker.cjs', '**/*.d.ts'],
      thresholds: {
        // Global enforced floor across the full backend surface.
        lines: 85,
        statements: 85,
        functions: 85,
        branches: 80,
        // Critical business and security modules carry higher bars.
        'server/db.ts': {
          lines: 85,
          branches: 70,
        },
        'server/requestValidation.ts': {
          lines: 95,
          branches: 90,
        },
        'server/salesagent.ts': {
          lines: 95,
          branches: 90,
        },
        'worker.ts': {
          lines: 95,
          branches: 95,
        },
      },
    },
  },
});
