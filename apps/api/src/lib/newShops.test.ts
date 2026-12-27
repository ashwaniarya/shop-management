import { afterEach, expect, it, vi } from 'vitest';

import { ForbiddenError } from '../services/errors';
import { assertNewShopsAllowed } from './newShops';

afterEach(() => vi.unstubAllEnvs());

it.each([undefined, '', 'false', '0', 'TRUE', '1', ' true '])('stays closed for %j', (value) => {
  vi.stubEnv('ALLOW_NEW_SHOPS', value);
  expect(() => assertNewShopsAllowed()).toThrow(new ForbiddenError('New shops are closed'));
});

it('opens only for the exact value true', () => {
  vi.stubEnv('ALLOW_NEW_SHOPS', 'true');
  expect(() => assertNewShopsAllowed()).not.toThrow();
});
