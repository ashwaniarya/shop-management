// Behavioural test: every public way to open a shop is refused while ALLOW_NEW_SHOPS is
// off, and existing users still get in. Runs against the real DB; only the code exchange
// with the identity provider is stubbed.
import { sessionCookieName } from '@shop/shared';
import { UserRole, type User } from '@prisma/client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { app } from '../app';
import { signOAuthTransaction } from '../lib/oauthTransaction';
import { prisma } from '../lib/prisma';
import { ForbiddenError } from '../services/errors';
import { fetchProfileFromCallback, signInWithOAuthProfile, type OAuthProfile } from '../services/oauth';
import { createUserWithCredentials, tokenFor } from '../services/test-fixtures';

vi.mock('../services/oauth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/oauth')>()),
  fetchProfileFromCallback: vi.fn(),
}));

const CLOSED_BODY = { error: { code: 'FORBIDDEN', message: 'New shops are closed' } };
const PASSWORD = 'closed-shops-pass';

function findSetCookie(response: request.Response, cookieName: string): string | undefined {
  const setCookieHeader = response.headers['set-cookie'] as unknown as string[] | undefined;
  return setCookieHeader?.find((cookie) => cookie.startsWith(`${cookieName}=`));
}

describe('while new shops are closed', () => {
  const ts = Date.now();
  const existingShopName = `Closed Existing Shop ${ts}`;
  const signUpShopName = `Closed Sign Up Shop ${ts}`;
  const signUpUsername = `closed-sign-up-${ts}`;
  const ownerShopName = `Closed Owner Shop ${ts}`;
  const serviceProfile = profileFor('service');
  const callbackProfile = profileFor('callback');
  const linkedProfile = profileFor('linked');
  const emailProfile = profileFor('email');

  let owner: User;
  let linkedUser: User;
  let emailUser: User;

  function profileFor(label: string): OAuthProfile {
    return {
      providerUserId: `closed-${label}-${ts}`,
      email: `closed-${label}-${ts}@example.com`,
      emailVerified: true,
      name: `Closed ${label} ${ts}`,
    };
  }

  function findShopNamed(name: string) {
    return prisma.shop.findFirst({ where: { name } });
  }

  beforeAll(async () => {
    const shop = await prisma.shop.create({ data: { name: existingShopName } });
    const createExistingUser = (label: string) =>
      createUserWithCredentials({
        shopId: shop.id,
        role: UserRole.OWNER,
        username: `closed-${label}-${ts}`,
        pin: PASSWORD,
      });

    owner = await createExistingUser('owner');
    linkedUser = await createExistingUser('linked');
    emailUser = await createExistingUser('email');
    await prisma.userIdentity.create({
      data: { userId: linkedUser.id, provider: 'google', providerUserId: linkedProfile.providerUserId },
    });
    await prisma.user.update({ where: { id: emailUser.id }, data: { verifiedEmail: emailProfile.email } });
  });

  beforeEach(() => {
    vi.stubEnv('ALLOW_NEW_SHOPS', undefined);
    vi.stubEnv('GOOGLE_CLIENT_ID', 'test-client-id');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'test-client-secret');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    const profileShopNames = [serviceProfile, callbackProfile, linkedProfile, emailProfile].map(
      (profile) => `${profile.name}'s Shop`,
    );
    const shops = await prisma.shop.findMany({
      where: { name: { in: [existingShopName, signUpShopName, ownerShopName, ...profileShopNames] } },
    });
    const shopIds = shops.map((shop) => shop.id);
    await prisma.userIdentity.deleteMany({ where: { user: { shopId: { in: shopIds } } } });
    await prisma.user.deleteMany({ where: { shopId: { in: shopIds } } });
    await prisma.shop.deleteMany({ where: { id: { in: shopIds } } });
  });

  it('refuses sign-up', async () => {
    const response = await request(app)
      .post('/api/v1/auth/register')
      .send({ shopName: signUpShopName, ownerName: 'Closed Owner', username: signUpUsername, password: PASSWORD });

    expect(response.status).toBe(403);
    expect(response.body).toEqual(CLOSED_BODY);
    expect(findSetCookie(response, sessionCookieName)).toBeUndefined();
    expect(await findShopNamed(signUpShopName)).toBeNull();
    expect(await prisma.user.findFirst({ where: { username: signUpUsername } })).toBeNull();
  });

  it('still reports bad sign-up data as 400', async () => {
    const response = await request(app).post('/api/v1/auth/register').send({});

    expect(response.status).toBe(400);
  });

  it('refuses POST /shops from an owner', async () => {
    const response = await request(app)
      .post('/api/v1/shops')
      .set('Authorization', `Bearer ${tokenFor(owner)}`)
      .send({ name: ownerShopName });

    expect(response.status).toBe(403);
    expect(response.body).toEqual(CLOSED_BODY);
    expect(await findShopNamed(ownerShopName)).toBeNull();
  });

  it('refuses a first Google sign-in in the service', async () => {
    await expect(signInWithOAuthProfile('google', serviceProfile)).rejects.toThrow(ForbiddenError);

    const identity = await prisma.userIdentity.findFirst({
      where: { providerUserId: serviceProfile.providerUserId },
    });
    expect(identity).toBeNull();
    expect(await findShopNamed(`${serviceProfile.name}'s Shop`)).toBeNull();
  });

  it('sends a first Google sign-in back to login', async () => {
    vi.mocked(fetchProfileFromCallback).mockResolvedValue(callbackProfile);
    const transaction = signOAuthTransaction({
      provider: 'google',
      state: 'xyz',
      nonce: 'nonce',
      codeVerifier: 'verifier',
    });

    const response = await request(app)
      .get('/api/v1/auth/oauth/google/callback?code=abc&state=xyz')
      .set('Cookie', `oauth_tx=${transaction}`);

    expect(response.status).toBe(302);
    expect(response.headers.location).toContain('/login?error=sign_in_failed');
    expect(findSetCookie(response, 'oauth_session')).toBeUndefined();
  });

  it('lets an existing user log in', async () => {
    const loginResponse = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: owner.username, password: PASSWORD });

    expect(loginResponse.status).toBe(200);
    const sessionCookie = findSetCookie(loginResponse, sessionCookieName);
    expect(sessionCookie).toBeDefined();

    const meResponse = await request(app).get('/api/v1/auth/me').set('Cookie', sessionCookie!.split(';')[0]);
    expect(meResponse.status).toBe(200);
    expect(meResponse.body.id).toBe(owner.id);
  });

  it('lets a linked Google user in', async () => {
    const { user } = await signInWithOAuthProfile('google', linkedProfile);

    expect(user.id).toBe(linkedUser.id);
  });

  it('links a Google user by verified email', async () => {
    const { user } = await signInWithOAuthProfile('google', emailProfile);

    expect(user.id).toBe(emailUser.id);
    expect(await prisma.userIdentity.count({ where: { userId: emailUser.id } })).toBe(1);
  });
});
