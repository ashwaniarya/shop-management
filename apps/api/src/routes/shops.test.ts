// Behavioural test: exercises the shops router and its nested users sub-resource end-to-end via supertest against the real DB
import { UserRole } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { listResponseSchema, shopSchema, userSchema } from '@shop/shared';

import { app } from '../app';
import { prisma } from '../lib/prisma';
import { createUserWithCredentials, tokenFor } from '../services/test-fixtures';

// Every /api/v1/* request needs a Bearer token now; authApi wraps supertest with
// the header. The caller is an OWNER in authShopId; nested users tests reuse that
// shop as their :shopId so requireSameShop passes on the happy paths.
let token = '';
const authApi = {
  get: (url: string) => request(app).get(url).set('Authorization', `Bearer ${token}`),
  post: (url: string) => request(app).post(url).set('Authorization', `Bearer ${token}`),
  patch: (url: string) => request(app).patch(url).set('Authorization', `Bearer ${token}`),
  put: (url: string) => request(app).put(url).set('Authorization', `Bearer ${token}`),
  delete: (url: string) => request(app).delete(url).set('Authorization', `Bearer ${token}`),
};

describe('shops router', () => {
  const ts = Date.now();
  const shopIds: number[] = [];
  let authShopId: number;

  beforeAll(async () => {
    const shop = await prisma.shop.create({ data: { name: `Shops Auth Shop ${ts}` } });
    authShopId = shop.id;
    shopIds.push(authShopId);
    const owner = await createUserWithCredentials({
      shopId: authShopId,
      role: UserRole.OWNER,
      username: `shops-owner-${ts}`,
      pin: '1234',
    });
    token = tokenFor(owner);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { shopId: { in: shopIds } } });
    await prisma.shop.deleteMany({ where: { id: { in: shopIds } } });
  });

  describe('multi-tenant isolation', () => {
    let shopA: number;
    let shopB: number;
    let ownerAToken: string;
    let ownerBToken: string;
    let superAdminToken: string;

    beforeAll(async () => {
      const [shopAEntity, shopBEntity] = await Promise.all([
        prisma.shop.create({ data: { name: `Shop A ${ts}` } }),
        prisma.shop.create({ data: { name: `Shop B ${ts}` } }),
      ]);
      shopA = shopAEntity.id;
      shopB = shopBEntity.id;
      shopIds.push(shopA, shopB);

      const [ownerA, ownerB, superAdmin] = await Promise.all([
        createUserWithCredentials({ shopId: shopA, role: UserRole.OWNER, username: `owner-a-${ts}`, pin: '1111' }),
        createUserWithCredentials({ shopId: shopB, role: UserRole.OWNER, username: `owner-b-${ts}`, pin: '2222' }),
        createUserWithCredentials({
          shopId: shopA,
          role: UserRole.SUPER_ADMIN,
          username: `super-admin-${ts}`,
          pin: '9999',
        }),
      ]);

      ownerAToken = tokenFor(ownerA);
      ownerBToken = tokenFor(ownerB);
      superAdminToken = tokenFor(superAdmin);
    });

    it('GET /shops returns only own shop for OWNER', async () => {
      const responseA = await request(app).get('/api/v1/shops').set('Authorization', `Bearer ${ownerAToken}`);
      expect(responseA.status).toBe(200);
      expect(responseA.body.data).toHaveLength(1);
      expect(responseA.body.data[0].id).toBe(shopA);

      const responseB = await request(app).get('/api/v1/shops').set('Authorization', `Bearer ${ownerBToken}`);
      expect(responseB.status).toBe(200);
      expect(responseB.body.data).toHaveLength(1);
      expect(responseB.body.data[0].id).toBe(shopB);
    });

    it('GET /shops returns all shops for SUPER_ADMIN', async () => {
      const response = await request(app).get('/api/v1/shops').set('Authorization', `Bearer ${superAdminToken}`);
      expect(response.status).toBe(200);
      expect(response.body.data.length).toBeGreaterThanOrEqual(2);
      expect(response.body.data.some((s: { id: number }) => s.id === shopA)).toBe(true);
      expect(response.body.data.some((s: { id: number }) => s.id === shopB)).toBe(true);
    });

    it('GET /shops/:id returns 404 when OWNER accesses another shop', async () => {
      const response = await request(app).get(`/api/v1/shops/${shopB}`).set('Authorization', `Bearer ${ownerAToken}`);
      expect(response.status).toBe(404);
    });

    it('GET /shops/:id succeeds when OWNER accesses own shop', async () => {
      const response = await request(app).get(`/api/v1/shops/${shopA}`).set('Authorization', `Bearer ${ownerAToken}`);
      expect(response.status).toBe(200);
      expect(response.body.id).toBe(shopA);
    });

    it('GET /shops/:id succeeds for SUPER_ADMIN accessing any shop', async () => {
      const responseA = await request(app).get(`/api/v1/shops/${shopA}`).set('Authorization', `Bearer ${superAdminToken}`);
      expect(responseA.status).toBe(200);
      expect(responseA.body.id).toBe(shopA);

      const responseB = await request(app).get(`/api/v1/shops/${shopB}`).set('Authorization', `Bearer ${superAdminToken}`);
      expect(responseB.status).toBe(200);
      expect(responseB.body.id).toBe(shopB);
    });

    it('PATCH /shops/:id returns 404 when OWNER tries to edit another shop', async () => {
      const response = await request(app)
        .patch(`/api/v1/shops/${shopB}`)
        .set('Authorization', `Bearer ${ownerAToken}`)
        .send({ phone: '+1234567890' });
      expect(response.status).toBe(404);
    });

    it('PATCH /shops/:id succeeds when OWNER edits own shop', async () => {
      const response = await request(app)
        .patch(`/api/v1/shops/${shopA}`)
        .set('Authorization', `Bearer ${ownerAToken}`)
        .send({ phone: '+0987654321' });
      expect(response.status).toBe(200);
      expect(response.body.phone).toBe('+0987654321');
    });

    it('PATCH /shops/:id succeeds for SUPER_ADMIN editing any shop', async () => {
      const response = await request(app)
        .patch(`/api/v1/shops/${shopB}`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ phone: '+1111111111' });
      expect(response.status).toBe(200);
      expect(response.body.phone).toBe('+1111111111');
    });

    it('POST /shops returns 403 for OWNER', async () => {
      const response = await request(app)
        .post('/api/v1/shops')
        .set('Authorization', `Bearer ${ownerAToken}`)
        .send({ name: `Unauthorized Shop ${ts}` });
      expect(response.status).toBe(403);
    });

    it('POST /shops succeeds for SUPER_ADMIN', async () => {
      const response = await request(app)
        .post('/api/v1/shops')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({ name: `Super Admin Shop ${ts}` });
      expect(response.status).toBe(201);
      shopIds.push(response.body.id);
    });

    it('DELETE /shops/:id returns 403 for OWNER', async () => {
      const response = await request(app).delete(`/api/v1/shops/${shopA}`).set('Authorization', `Bearer ${ownerAToken}`);
      expect(response.status).toBe(403);
    });

    it('DELETE /shops/:id succeeds for SUPER_ADMIN', async () => {
      const testShop = await prisma.shop.create({ data: { name: `To Delete ${ts}` } });
      shopIds.push(testShop.id);

      const response = await request(app).delete(`/api/v1/shops/${testShop.id}`).set('Authorization', `Bearer ${superAdminToken}`);
      expect(response.status).toBe(204);

      const deleted = await prisma.shop.findUnique({ where: { id: testShop.id } });
      expect(deleted?.isActive).toBe(false);
    });
  });

  it('runs a full create/read/update/delete cycle, asserting the Location header and envelope shape', async () => {
    const createResponse = await authApi
      .post('/api/v1/shops')
      .send({ name: `Arya Auto Parts ${ts}`, address: '12 MG Road', gstin: '27AABCA1111A1Z9' });

    expect(createResponse.status).toBe(201);
    expect(createResponse.headers.location).toBe(`/api/v1/shops/${createResponse.body.id}`);
    const created = shopSchema.parse(createResponse.body);
    shopIds.push(created.id);

    const getResponse = await authApi.get(`/api/v1/shops/${created.id}`);
    expect(getResponse.status).toBe(200);
    expect(shopSchema.parse(getResponse.body)).toEqual(created);

    const listResponse = await authApi.get('/api/v1/shops').query({ limit: 100 });
    const envelope = listResponseSchema(shopSchema).parse(listResponse.body);
    expect(envelope.data.some((shop) => shop.id === created.id)).toBe(true);

    const updateResponse = await authApi.patch(`/api/v1/shops/${created.id}`).send({ phone: '+91 253 111' });
    expect(updateResponse.status).toBe(200);
    expect(updateResponse.body.phone).toBe('+91 253 111');

    const deleteResponse = await authApi.delete(`/api/v1/shops/${created.id}`);
    expect(deleteResponse.status).toBe(204);

    const afterDeleteResponse = await authApi.get(`/api/v1/shops/${created.id}`);
    expect(afterDeleteResponse.body.isActive).toBe(false);
  });

  it('returns 400 VALIDATION_ERROR when name is missing', async () => {
    const response = await authApi.post('/api/v1/shops').send({});
    expect(response.status).toBe(400);
  });

  it('returns 404 NOT_FOUND for a nonexistent shop', async () => {
    const response = await authApi.get('/api/v1/shops/999999999');
    expect(response.status).toBe(404);
  });

  describe('shop users sub-resource', () => {
    // shopId is the caller's OWN shop so requireSameShop passes; otherShopId is a
    // foreign shop used to exercise the cross-shop guard and ownership checks.
    let shopId: number;
    let otherShopId: number;

    beforeAll(async () => {
      shopId = authShopId;
      const otherShop = await prisma.shop.create({ data: { name: `ShopUsers Test OtherShop ${ts}` } });
      otherShopId = otherShop.id;
      shopIds.push(otherShopId);
    });

    it('runs a full create/read/update/delete cycle, asserting the Location header and envelope shape', async () => {
      const createResponse = await authApi
        .post(`/api/v1/shops/${shopId}/users`)
        .send({ name: `Suresh Arya ${ts}`, role: 'OWNER', phone: '+91 98765 11111' });

      expect(createResponse.status).toBe(201);
      expect(createResponse.headers.location).toBe(`/api/v1/shops/${shopId}/users/${createResponse.body.id}`);
      const created = userSchema.parse(createResponse.body);
      expect(created.shopId).toBe(shopId);

      const getResponse = await authApi.get(`/api/v1/shops/${shopId}/users/${created.id}`);
      expect(getResponse.status).toBe(200);
      expect(userSchema.parse(getResponse.body)).toEqual(created);

      const listResponse = await authApi.get(`/api/v1/shops/${shopId}/users`).query({ limit: 100 });
      const envelope = listResponseSchema(userSchema).parse(listResponse.body);
      expect(envelope.data.some((user) => user.id === created.id)).toBe(true);

      const updateResponse = await authApi
        .patch(`/api/v1/shops/${shopId}/users/${created.id}`)
        .send({ role: 'MANAGER' });
      expect(updateResponse.status).toBe(200);
      expect(updateResponse.body.role).toBe('MANAGER');

      const deleteResponse = await authApi.delete(`/api/v1/shops/${shopId}/users/${created.id}`);
      expect(deleteResponse.status).toBe(204);

      const afterDeleteResponse = await authApi.get(`/api/v1/shops/${shopId}/users/${created.id}`);
      expect(afterDeleteResponse.body.isActive).toBe(false);
    });

    it('returns 400 VALIDATION_ERROR when role is missing', async () => {
      const response = await authApi.post(`/api/v1/shops/${shopId}/users`).send({ name: 'x' });
      expect(response.status).toBe(400);
    });

    // Was a 404 "nonexistent shop" case; requireSameShop now guards this route, so
    // creating a user under any shop that isn't the caller's is a 403 before the
    // handler's shop-existence check can run.
    it('returns 403 FORBIDDEN when creating a user under a shop the caller is not in', async () => {
      const response = await authApi
        .post(`/api/v1/shops/${otherShopId}/users`)
        .send({ name: 'x', role: 'STAFF' });
      expect(response.status).toBe(403);
    });

    it('returns 404 NOT_FOUND for a user id that exists but under a different shop', async () => {
      const otherShopUser = await prisma.user.create({
        data: { shopId: otherShopId, name: `Cross-shop test user ${ts}`, role: UserRole.STAFF },
      });

      // The URL's shopId is the caller's own shop (so requireSameShop passes), but the
      // target user belongs to another shop, so the handler's ownership check 404s.
      const response = await authApi.get(`/api/v1/shops/${shopId}/users/${otherShopUser.id}`);
      expect(response.status).toBe(404);
    });

    it('provisions a login: creating a user with username+password returns 201 with username and no passwordHash, and that user can then sign in', async () => {
      const username = `shops-provisioned-${ts}`;
      const password = 'staff-pass-1';

      const createResponse = await authApi
        .post(`/api/v1/shops/${shopId}/users`)
        .send({ name: `Provisioned Staff ${ts}`, role: 'STAFF', username, password });

      expect(createResponse.status).toBe(201);
      const created = userSchema.parse(createResponse.body);
      expect(created.username).toBe(username);
      expect(createResponse.body).not.toHaveProperty('passwordHash');
      expect(createResponse.body).not.toHaveProperty('pin');

      const loginResponse = await request(app).post('/api/v1/auth/login').send({ username, password });
      expect(loginResponse.status).toBe(200);
      expect(loginResponse.body).not.toHaveProperty('token');
      expect(loginResponse.body.user.id).toBe(created.id);
    });

    it('returns 409 CONFLICT when creating a user with a username that is already taken', async () => {
      const username = `shops-dup-${ts}`;

      const firstResponse = await authApi
        .post(`/api/v1/shops/${shopId}/users`)
        .send({ name: `First ${ts}`, role: 'STAFF', username, password: 'staff-pass-1' });
      expect(firstResponse.status).toBe(201);

      const secondResponse = await authApi
        .post(`/api/v1/shops/${shopId}/users`)
        .send({ name: `Second ${ts}`, role: 'STAFF', username, password: 'staff-pass-2' });
      expect(secondResponse.status).toBe(409);
    });
  });
});
