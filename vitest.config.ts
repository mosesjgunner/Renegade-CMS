import path from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@payload-config': path.resolve(__dirname, './src/payload.config.ts'),
    },
  },
  test: {
    environment: 'node',
    setupFiles: ['./tests/setup/unit-network-guard.ts'],
    testTimeout: 15_000,
    exclude: [
      ...configDefaults.exclude,
      '.worktrees/**',
      '.phase-a/**',
      '.next/**',
      '.next*/**',
      'tests/browser/**',
    ],
    env: {
      APP_URL: process.env.APP_URL ?? 'http://localhost:3000',
      DATABASE_URL:
        process.env.DATABASE_URL ??
        'postgresql://renegade:renegade_dev_only@localhost:5432/renegade',
      PAYLOAD_SECRET: process.env.PAYLOAD_SECRET ?? 'unit-test-secret-with-at-least-32-characters',
      RENEGADE_MODULES: process.env.RENEGADE_MODULES ?? 'all',
    },
  },
})
