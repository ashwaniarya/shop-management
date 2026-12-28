import 'dotenv/config';
import { defineConfig } from 'vitest/config';

const testDatabaseUrl =
  process.env.TEST_DATABASE_URL || 'postgresql://shop:shop@localhost:5433/shop_test';

if (!/^\/[\w-]+_test$/.test(new URL(testDatabaseUrl).pathname)) {
  throw new Error('Refusing to run tests: the database name must end in _test');
}

// Set after dotenv, so test workers and the migration step inherit it instead of the dev database.
process.env.DATABASE_URL = testDatabaseUrl;

export default defineConfig({
  test: {
    globalSetup: ['./vitest.globalSetup.ts'],
    env: { ALLOW_NEW_SHOPS: 'true' },
  },
});
