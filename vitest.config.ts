import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Several tests run git many times over, and a process starts slowly on
    // Windows: on a CI runner two of them passed the default of 5 s.
    ...(process.platform === 'win32' ? { testTimeout: 30_000, hookTimeout: 30_000 } : {}),
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
