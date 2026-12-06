import type { UserRole } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';

import { ForbiddenError } from '../services/errors';

function isSuperAdmin(req: Request): boolean {
  return req.user?.role === 'SUPER_ADMIN';
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (isSuperAdmin(req)) {
      next();
      return;
    }
    if (!req.user || !roles.includes(req.user.role)) {
      next(new ForbiddenError('You do not have permission to perform this action'));
      return;
    }
    next();
  };
}

// Compares the route's `:shopId` path param against the authenticated user's shop;
// routes guarded by this must name the param `shopId`. SUPER_ADMIN can access any shop.
export function requireSameShop() {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (isSuperAdmin(req)) {
      next();
      return;
    }
    if (Number(req.params.shopId) !== req.user?.shopId) {
      next(new ForbiddenError('You do not have permission to access this shop'));
      return;
    }
    next();
  };
}

// SUPER_ADMIN-only guard for operations that normal users (even OWNERs) cannot perform.
export function requireSuperAdmin() {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!isSuperAdmin(req)) {
      next(new ForbiddenError('Only platform administrators can perform this action'));
      return;
    }
    next();
  };
}
