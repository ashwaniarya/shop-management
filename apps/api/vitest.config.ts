import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['dotenv/config'],
    env: { ALLOW_NEW_SHOPS: 'true' },
  },
});
