import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

// --- Mocks (hoisted before imports) ---

vi.mock('../middleware/rateLimit', () => ({
  generalRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
  authRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
  preloginRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
  uploadRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
  shareResolveRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock('../db/client', () => ({
  prisma: {
    $queryRaw: vi.fn().mockResolvedValue([{ 1: 1 }]),
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    file: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn(),
    },
    folder: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      updateMany: vi.fn(),
    },
    apiKey: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
  },
}));

vi.mock('../services/redis', () => {
  const mockMulti = {
    setex: vi.fn().mockReturnThis(),
    del: vi.fn().mockReturnThis(),
    exec: vi.fn().mockResolvedValue([]),
  };
  return {
    redis: {
      get: vi.fn(),
      set: vi.fn(),
      setex: vi.fn(),
      del: vi.fn(),
      ping: vi.fn().mockResolvedValue('PONG'),
      connect: vi.fn().mockResolvedValue(undefined),
      quit: vi.fn().mockResolvedValue(undefined),
      multi: vi.fn().mockReturnValue(mockMulti),
    },
    sessionKey: (userId: string, sessionId: string) => `session:${userId}:${sessionId}`,
    refreshTokenKey: (token: string) => `refresh:${token}`,
    rotatedTokenKey: (token: string) => `rotated:${token}`,
    apiKeyRateLimitKey: (keyId: string) => `ratelimit:apikey:${keyId}`,
  };
});

vi.mock('../services/storage', () => ({
  generateUploadUrl: vi.fn().mockResolvedValue('https://minio.example.com/upload'),
  generateDownloadUrl: vi.fn().mockResolvedValue('https://minio.example.com/download'),
  deleteObject: vi.fn().mockResolvedValue(undefined),
  checkMinioHealth: vi.fn().mockResolvedValue(true),
  ensureBucketExists: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('bcryptjs', () => ({
  default: {
    hash: vi.fn().mockResolvedValue('$2b$12$mockedhashvalue'),
    compare: vi.fn().mockResolvedValue(true),
  },
  hash: vi.fn().mockResolvedValue('$2b$12$mockedhashvalue'),
  compare: vi.fn().mockResolvedValue(true),
}));

// --- Imports (after mocks) ---

import { app } from '../app';
import { prisma } from '../db/client';
import { redis } from '../services/redis';
import { logger } from '../services/logger';
import bcrypt from 'bcryptjs';
import {
  accountKeys,
  mockUser,
  mockUserV2,
  makeAccessToken,
  makeRefreshToken,
  TEST_USER_ID,
  TEST_EMAIL,
  TEST_SESSION_ID,
  sessionPayload,
} from './helpers';

// ────────────────────────────────────────────────
// POST /auth/register
// ────────────────────────────────────────────────

describe('POST /auth/register', () => {
  const body = { email: 'New@Example.com', ...accountKeys };

  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.user.create).mockResolvedValue({
      id: TEST_USER_ID, email: TEST_EMAIL, plan: 'free', createdAt: mockUser.createdAt,
    } as never);
    vi.mocked(redis.setex).mockResolvedValue('OK');
  });

  it('creates a version 2 account and returns a session', async () => {
    const res = await request(app).post('/auth/register').send(body);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    });
    expect(vi.mocked(redis.setex)).toHaveBeenCalledTimes(2); // session + refresh token
  });

  it('stores a hash of the login key, never the key itself', async () => {
    await request(app).post('/auth/register').send(body);

    const { data } = vi.mocked(prisma.user.create).mock.calls[0][0];
    expect(data).toEqual({
      email: 'new@example.com',
      authVersion: 2,
      loginSalt: accountKeys.loginSalt,
      kdfIterations: 600_000,
      loginKeyHash: '$2b$12$mockedhashvalue',
      wrappedMasterKey: accountKeys.wrappedMasterKey,
      wrappedMasterKeyIv: accountKeys.wrappedMasterKeyIv,
    });
  });

  it('refuses a password, even next to valid keys', async () => {
    const res = await request(app).post('/auth/register').send({ ...body, password: 'strongpassword123' });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain('Reload');
    expect(vi.mocked(prisma.user.create)).not.toHaveBeenCalled();
  });

  it('returns 409 for duplicate email', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUserV2);
    const res = await request(app).post('/auth/register').send(body);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Registration failed');
  });

  it.each([
    ['email', 'not-an-email'],
    ['email', undefined],
    ['loginSalt', 'short'],
    ['loginKey', 'B2'.repeat(32)],
    ['wrappedMasterKey', undefined],
    ['wrappedMasterKeyIv', 'D'.repeat(15)],
    ['kdfIterations', 599_999],
    ['kdfIterations', 5_000_001],
  ])('returns 400 for a bad %s (%s)', async (field, value) => {
    const res = await request(app).post('/auth/register').send({ ...body, [field]: value });

    expect(res.status).toBe(400);
    expect(res.body.details[field]).toBeDefined();
    expect(vi.mocked(prisma.user.create)).not.toHaveBeenCalled();
  });
});

// ────────────────────────────────────────────────
// POST /auth/prelogin
// ────────────────────────────────────────────────

describe('POST /auth/prelogin', () => {
  const prelogin = (email: string) => request(app).post('/auth/prelogin').send({ email });

  it('returns the salt and rounds of a version 2 account, and nothing else', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUserV2);
    const res = await prelogin(TEST_EMAIL);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ authVersion: 2, loginSalt: accountKeys.loginSalt, kdfIterations: 600_000 });
  });

  it('returns the old salt of a version 1 account', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUser);
    const res = await prelogin(TEST_EMAIL);

    expect(res.body).toEqual({ authVersion: 1, encryptionSalt: 'abc123encryptionsalt' });
  });

  it('answers for an unknown email as if it were an account, the same way every time', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    const first = await prelogin('nobody@example.com');
    const again = await prelogin('Nobody@example.com');
    const other = await prelogin('somebody@example.com');

    expect(first.body).toEqual({
      authVersion: 2,
      loginSalt: expect.stringMatching(/^[0-9a-f]{64}$/),
      kdfIterations: 600_000,
    });
    expect(again.body).toEqual(first.body);
    expect(other.body.loginSalt).not.toBe(first.body.loginSalt);
  });
});

// ────────────────────────────────────────────────
// POST /auth/login
// ────────────────────────────────────────────────

describe('POST /auth/login', () => {
  const loginBody = { email: TEST_EMAIL, loginKey: accountKeys.loginKey };

  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUserV2);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(redis.setex).mockResolvedValue('OK');
  });

  it('returns a session and the encrypted master key', async () => {
    const res = await request(app).post('/auth/login').send(loginBody);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      user: { id: TEST_USER_ID, email: TEST_EMAIL, plan: 'free', storageUsedBytes: '0' },
      wrappedMasterKey: accountKeys.wrappedMasterKey,
      wrappedMasterKeyIv: accountKeys.wrappedMasterKeyIv,
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    });
    expect(JSON.stringify(res.body)).not.toContain('Hash');
    expect(vi.mocked(bcrypt.compare)).toHaveBeenCalledWith(accountKeys.loginKey, mockUserV2.loginKeyHash);
  });

  it('returns 401 for a wrong login key', async () => {
    vi.mocked(bcrypt.compare).mockResolvedValue(false as never);
    const res = await request(app).post('/auth/login').send(loginBody);

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid email or password');
  });

  it('does the same work for an unknown email', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    const res = await request(app).post('/auth/login').send(loginBody);

    expect(res.status).toBe(401);
    expect(vi.mocked(bcrypt.compare)).toHaveBeenCalledTimes(1);
    // bcrypt returns early unless the hash is well-formed
    expect(vi.mocked(bcrypt.compare).mock.calls[0][1]).toMatch(/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/);
  });

  it('tells a page from before the update to reload', async () => {
    const res = await request(app).post('/auth/login').send({ email: TEST_EMAIL, password: 'correctpassword' });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain('Reload');
    expect(vi.mocked(bcrypt.compare)).not.toHaveBeenCalled();
  });

  it('does not log an unreadable body, which could hold a password', async () => {
    const error = vi.spyOn(logger, 'error');
    const res = await request(app)
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"password":"hunter2",}');

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
    expect(error).not.toHaveBeenCalled();
  });

  it('returns 400 when the login key is missing', async () => {
    const res = await request(app).post('/auth/login').send({ email: TEST_EMAIL });

    expect(res.status).toBe(400);
    expect(res.body.details.loginKey).toBeDefined();
  });

  it('refuses a login key for a version 1 account', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUser);
    const res = await request(app).post('/auth/login').send(loginBody);

    expect(res.status).toBe(401);
  });
});

describe('POST /auth/login — upgrading a version 1 account', () => {
  const upgradeBody = { email: TEST_EMAIL, password: 'correctpassword', upgrade: accountKeys };

  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUser);
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(redis.setex).mockResolvedValue('OK');
  });

  it('checks the password, then saves the new keys and starts a session', async () => {
    const res = await request(app).post('/auth/login').send(upgradeBody);

    expect(res.status).toBe(200);
    expect(res.body.wrappedMasterKey).toBe(accountKeys.wrappedMasterKey);
    expect(vi.mocked(bcrypt.compare)).toHaveBeenCalledWith('correctpassword', mockUser.passwordHash);
    // The old hash and salt are left alone, so the previous release still works.
    expect(vi.mocked(prisma.user.updateMany)).toHaveBeenCalledWith({
      where: { id: TEST_USER_ID, authVersion: 1 },
      data: {
        authVersion: 2,
        loginSalt: accountKeys.loginSalt,
        kdfIterations: 600_000,
        loginKeyHash: '$2b$12$mockedhashvalue',
        wrappedMasterKey: accountKeys.wrappedMasterKey,
        wrappedMasterKeyIv: accountKeys.wrappedMasterKeyIv,
      },
    });
  });

  it('changes nothing when the password is wrong', async () => {
    vi.mocked(bcrypt.compare).mockResolvedValue(false as never);
    const res = await request(app).post('/auth/login').send(upgradeBody);

    expect(res.status).toBe(401);
    expect(vi.mocked(prisma.user.updateMany)).not.toHaveBeenCalled();
  });

  it('changes nothing when the new keys are incomplete', async () => {
    const res = await request(app)
      .post('/auth/login')
      .send({ ...upgradeBody, upgrade: { ...accountKeys, wrappedMasterKey: undefined } });

    expect(res.status).toBe(400);
    expect(vi.mocked(prisma.user.updateMany)).not.toHaveBeenCalled();
  });

  it('never checks the password of an account that is already version 2, or unknown', async () => {
    for (const user of [{ ...mockUserV2, passwordHash: mockUser.passwordHash }, null]) {
      vi.mocked(prisma.user.findUnique).mockResolvedValue(user);
      const res = await request(app).post('/auth/login').send(upgradeBody);

      expect(res.status).toBe(409);
      expect(res.body.accessToken).toBeUndefined();
    }
    expect(vi.mocked(bcrypt.compare)).not.toHaveBeenCalled();
    expect(vi.mocked(prisma.user.updateMany)).not.toHaveBeenCalled();
  });

  describe('with a password longer than bcrypt can check', () => {
    const longBody = { ...upgradeBody, password: 'x'.repeat(72) };
    const fileKey = { ownerEncryptedKey: 'a2V5', ownerIv: 'aXY=' };

    it('signs in without upgrading, and asks the browser to prove its key', async () => {
      vi.mocked(prisma.file.findMany).mockResolvedValue([fileKey] as never);
      const res = await request(app).post('/auth/login').send(longBody);

      expect(res.status).toBe(200);
      expect(res.body.confirmWith).toEqual([fileKey]);
      expect(res.body.accessToken).toBeDefined();
      expect(vi.mocked(prisma.user.updateMany)).not.toHaveBeenCalled();
    });

    it('does not upgrade an account without files either, because nothing confirms the password', async () => {
      vi.mocked(prisma.file.findMany).mockResolvedValue([]);
      const res = await request(app).post('/auth/login').send(longBody);

      expect(res.body).toMatchObject({ confirmWith: [], accessToken: expect.any(String) });
      expect(vi.mocked(prisma.user.updateMany)).not.toHaveBeenCalled();
    });

    it('upgrades once the key is confirmed', async () => {
      const res = await request(app).post('/auth/login').send({ ...longBody, keyConfirmed: true });

      expect(res.body.confirmWith).toBeUndefined();
      expect(res.body.accessToken).toBeDefined();
      expect(vi.mocked(prisma.user.updateMany)).toHaveBeenCalledTimes(1);
    });

    it('sends no file keys when the password is wrong', async () => {
      vi.mocked(bcrypt.compare).mockResolvedValue(false as never);
      const res = await request(app).post('/auth/login').send(longBody);

      expect(res.status).toBe(401);
      expect(vi.mocked(prisma.file.findMany)).not.toHaveBeenCalled();
    });
  });

  it('returns 409 without a session when another device upgraded first', async () => {
    vi.mocked(prisma.user.updateMany).mockResolvedValue({ count: 0 });
    const res = await request(app).post('/auth/login').send(upgradeBody);

    expect(res.status).toBe(409);
    expect(res.body.accessToken).toBeUndefined();
    expect(vi.mocked(redis.setex)).not.toHaveBeenCalled();
  });
});

// ────────────────────────────────────────────────
// POST /auth/refresh
// ────────────────────────────────────────────────

describe('POST /auth/refresh', () => {
  it('rotates tokens and invalidates old session', async () => {
    const refreshToken = makeRefreshToken(TEST_USER_ID, TEST_SESSION_ID);

    // First get: rotatedTokenKey check (no grace hit)
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    // Second get: refreshTokenKey lookup
    vi.mocked(redis.get).mockResolvedValueOnce(
      JSON.stringify({ userId: TEST_USER_ID, sessionId: TEST_SESSION_ID }),
    );
    vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUser as typeof mockUser);

    const res = await request(app)
      .post('/auth/refresh')
      .send({ refreshToken });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    });
    // New tokens must differ from the originals
    expect(res.body.refreshToken).not.toBe(refreshToken);
    // multi.exec should have been called for atomic rotation
    expect(vi.mocked(redis.multi)).toHaveBeenCalled();
  });

  it('uses multi for atomic token rotation', async () => {
    const refreshToken = makeRefreshToken(TEST_USER_ID, TEST_SESSION_ID);

    vi.mocked(redis.get).mockResolvedValueOnce(null);
    vi.mocked(redis.get).mockResolvedValueOnce(
      JSON.stringify({ userId: TEST_USER_ID, sessionId: TEST_SESSION_ID }),
    );
    vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUser as typeof mockUser);

    await request(app).post('/auth/refresh').send({ refreshToken });

    const multi = vi.mocked(redis.multi).mock.results[0]?.value;
    expect(multi.setex).toHaveBeenCalled();
    expect(multi.del).toHaveBeenCalled();
    expect(multi.exec).toHaveBeenCalled();
  });

  it('returns 401 for an invalid refresh token', async () => {
    // rotatedTokenKey check first (no grace hit since JWT won't even verify)
    const res = await request(app)
      .post('/auth/refresh')
      .send({ refreshToken: 'not.a.valid.jwt' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid or expired refresh token');
  });

  it('returns 401 when refresh token is revoked (not in Redis)', async () => {
    const refreshToken = makeRefreshToken(TEST_USER_ID, TEST_SESSION_ID);
    // First get: rotatedTokenKey check (no grace hit)
    vi.mocked(redis.get).mockResolvedValueOnce(null);
    // Second get: refreshTokenKey lookup (not found — revoked)
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const res = await request(app)
      .post('/auth/refresh')
      .send({ refreshToken });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Refresh token revoked or expired');
  });

  it('returns 401 when an access token is submitted instead of refresh token', async () => {
    const accessToken = makeAccessToken(TEST_USER_ID, TEST_EMAIL, TEST_SESSION_ID);
    // rotatedTokenKey check (no grace hit)
    vi.mocked(redis.get).mockResolvedValueOnce(null);

    const res = await request(app)
      .post('/auth/refresh')
      .send({ refreshToken: accessToken });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid token type');
  });

  it('returns 400 when refreshToken field is missing', async () => {
    const res = await request(app).post('/auth/refresh').send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Missing refresh token');
  });
});

// ────────────────────────────────────────────────
// POST /auth/logout
// ────────────────────────────────────────────────

describe('POST /auth/logout', () => {
  it('deletes session from Redis and returns ok', async () => {
    vi.mocked(redis.get).mockResolvedValue(sessionPayload());
    vi.mocked(redis.del).mockResolvedValue(1);

    const res = await request(app)
      .post('/auth/logout')
      .set('Authorization', `Bearer ${makeAccessToken()}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(vi.mocked(redis.del)).toHaveBeenCalledTimes(1);
  });

  it('returns 401 without authorization header', async () => {
    const res = await request(app).post('/auth/logout');

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Missing authorization header');
  });

  it('returns 401 when session is missing from Redis (expired)', async () => {
    vi.mocked(redis.get).mockResolvedValue(null);

    const res = await request(app)
      .post('/auth/logout')
      .set('Authorization', `Bearer ${makeAccessToken()}`);

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Session expired or revoked');
  });
});

// ────────────────────────────────────────────────
// GET /auth/me
// ────────────────────────────────────────────────

describe('GET /auth/me', () => {
  it('returns user profile without passwordHash', async () => {
    vi.mocked(redis.get).mockResolvedValue(sessionPayload());
    // Simulate what Prisma returns with the `select` clause (no passwordHash)
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: mockUser.id,
      email: mockUser.email,
      emailVerified: mockUser.emailVerified,
      plan: mockUser.plan,
      storageUsedBytes: mockUser.storageUsedBytes,
      storageLimitBytes: mockUser.storageLimitBytes,
      createdAt: mockUser.createdAt,
    } as typeof mockUser);

    const res = await request(app)
      .get('/auth/me')
      .set('Authorization', `Bearer ${makeAccessToken()}`);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(TEST_USER_ID);
    expect(res.body.email).toBe(TEST_EMAIL);
    expect(res.body.passwordHash).toBeUndefined();
    expect(res.body.storageUsedBytes).toBe('0');
    expect(res.body.storageLimitBytes).toBe('1073741824');
  });

  it('returns 401 without auth', async () => {
    const res = await request(app).get('/auth/me');
    expect(res.status).toBe(401);
  });

  it('returns 404 when user is deleted after token issuance', async () => {
    vi.mocked(redis.get).mockResolvedValue(sessionPayload());
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);

    const res = await request(app)
      .get('/auth/me')
      .set('Authorization', `Bearer ${makeAccessToken()}`);

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('User not found');
  });
});

// ────────────────────────────────────────────────
// GET /auth/master-key
// ────────────────────────────────────────────────

describe('GET /auth/master-key', () => {
  beforeEach(() => {
    vi.mocked(redis.get).mockResolvedValue(sessionPayload());
  });

  it('returns the encrypted master key to a signed-in user', async () => {
    const { loginSalt, kdfIterations, wrappedMasterKey, wrappedMasterKeyIv } = mockUserV2;
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      authVersion: 2, loginSalt, kdfIterations, wrappedMasterKey, wrappedMasterKeyIv,
    } as never);
    const res = await request(app).get('/auth/master-key').set('Authorization', `Bearer ${makeAccessToken()}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ loginSalt, kdfIterations, wrappedMasterKey, wrappedMasterKeyIv });
  });

  it('refuses API keys', async () => {
    vi.mocked(prisma.apiKey.findFirst).mockResolvedValue({
      id: 'k', permissions: ['read', 'write', 'delete'], user: { id: TEST_USER_ID, email: TEST_EMAIL },
    } as never);
    vi.mocked(prisma.apiKey.update).mockResolvedValue({} as never);
    const res = await request(app).get('/auth/master-key').set('Authorization', `Bearer ba_${'a'.repeat(64)}`);

    expect(res.status).toBe(403);
  });

  it('returns 409 for a version 1 account and 401 without a session', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ authVersion: 1 } as never);
    expect((await request(app).get('/auth/master-key').set('Authorization', `Bearer ${makeAccessToken()}`)).status).toBe(409);
    expect((await request(app).get('/auth/master-key')).status).toBe(401);
  });
});
