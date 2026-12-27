import { ForbiddenError } from '../services/errors';

export function assertNewShopsAllowed(): void {
  if (process.env.ALLOW_NEW_SHOPS !== 'true') throw new ForbiddenError('New shops are closed');
}
