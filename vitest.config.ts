import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    fileParallelism: false,
    setupFiles: ['./tests/setup-env.ts'],
    include: ['**/*.test.ts', '**/*.test.tsx'],
    exclude: ['node_modules/**', 'workers/**', 'tests/e2e/**', '.next/**', 'dist/**'],
    passWithNoTests: false,
  },
});
