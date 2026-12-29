import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

vi.mock('../middleware/rateLimit', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return {
    generalRateLimit: pass,
    authRateLimit: pass,
    preloginRateLimit: pass,
    uploadRateLimit: pass,
    shareResolveRateLimit: pass,
  };
});

vi.mock('../db/client', () => {
  const deleteMany = () => ({ deleteMany: vi.fn() });
  const prisma = {
    user: { findUnique: vi.fn(), deleteMany: vi.fn() },
    apiKey: { findFirst: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    file: deleteMany(),
    folder: deleteMany(),
    share: deleteMany(),
    emergencyContact: deleteMany(),
    agentSession: deleteMany(),
    deletedAccount: { create: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  return { prisma };
});

vi.mock('../services/redis', () => ({
  redis: { get: vi.fn() },
  endAllSessions: vi.fn(),
  sessionKey: (userId: string, sessionId: string) => `session:${userId}:${sessionId}`,
  refreshTokenKey: (token: string) => `refresh:${token}`,
  rotatedTokenKey: (token: string) => `rotated:${token}`,
}));

vi.mock('minio', () => ({ Client: vi.fn(() => ({ listObjectsV2: vi.fn(), removeObject: vi.fn() })) }));
vi.mock('bcryptjs', () => ({ default: { hash: vi.fn(), compare: vi.fn() } }));

import bcrypt from 'bcryptjs';
import { app } from '../app';
import { prisma } from '../db/client';
import { eraseDeletedAccountFiles } from '../services/accountDeletion';
import { endAllSessions, redis } from '../services/redis';
import { deleteUserObjects, minioClient } from '../services/storage';
import { accountKeys, makeAccessToken, mockApiKey, mockUser, mockUserV2, sessionPayload, TEST_EMAIL, TEST_USER_ID } from './helpers';

const BODY = { email: TEST_EMAIL, loginKey: accountKeys.loginKey };
const OTHER_ID = 'b1b2c3d4-e5f6-7890-abcd-ef1234567890';

const send = (body: object, token = makeAccessToken()) =>
  request(app).post('/auth/delete-account').set('Authorization', `Bearer ${token}`).send(body);

function storageHolds(...names: string[]) {
  vi.mocked(minioClient.listObjectsV2).mockImplementation(async function* () {
    for (const name of names) yield { name };
  } as never);
}

beforeEach(() => {
  vi.mocked(redis.get).mockResolvedValue(sessionPayload());
  vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
  vi.mocked(endAllSessions).mockResolvedValue(undefined);
  vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUserV2);
  vi.mocked(prisma.user.deleteMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.deletedAccount.findMany).mockResolvedValue([]);
  vi.mocked(prisma.$transaction).mockImplementation(((run: (tx: typeof prisma) => unknown) => run(prisma)) as never);
  storageHolds();
});

describe('POST /auth/delete-account', () => {
  it('deletes the signed-in account and signs it out everywhere', async () => {
    const res = await send({ ...BODY, email: TEST_EMAIL.toUpperCase() });

    expect(res.status).toBe(200);
    expect(prisma.user.deleteMany).toHaveBeenCalledWith({
      where: { id: TEST_USER_ID, loginKeyHash: mockUserV2.loginKeyHash },
    });
    expect(prisma.deletedAccount.create).toHaveBeenCalledWith({ data: { userId: TEST_USER_ID } });
    expect(endAllSessions).toHaveBeenCalledWith(TEST_USER_ID);
  });

  it('ignores another account named in the request', async () => {
    await send({ ...BODY, id: OTHER_ID, userId: OTHER_ID });

    const calls = JSON.stringify([
      vi.mocked(prisma.user.deleteMany).mock.calls,
      vi.mocked(prisma.file.deleteMany).mock.calls,
      vi.mocked(prisma.folder.deleteMany).mock.calls,
      vi.mocked(prisma.share.deleteMany).mock.calls,
      vi.mocked(prisma.apiKey.deleteMany).mock.calls,
      vi.mocked(prisma.emergencyContact.deleteMany).mock.calls,
      vi.mocked(prisma.agentSession.deleteMany).mock.calls,
    ]);
    expect(calls).toContain(TEST_USER_ID);
    expect(calls).not.toContain(OTHER_ID);
  });

  it('limits every delete to one user', async () => {
    await send(BODY);

    for (const model of [prisma.file, prisma.folder, prisma.apiKey, prisma.emergencyContact]) {
      expect(model.deleteMany).toHaveBeenCalledWith({ where: { userId: TEST_USER_ID } });
    }
    expect(prisma.share.deleteMany).toHaveBeenCalledWith({ where: { file: { userId: TEST_USER_ID } } });
    expect(prisma.agentSession.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ userId: TEST_USER_ID }, { apiKey: { userId: TEST_USER_ID } }] },
    });
  });

  describe('deletes nothing', () => {
    const refused = async (res: request.Test, status: number) => {
      expect((await res).status).toBe(status);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    };

    it('without a session', () => refused(request(app).post('/auth/delete-account').send(BODY), 401));

    it('for an API key, whatever its permissions', () => {
      vi.mocked(prisma.apiKey.findFirst).mockResolvedValue({
        ...mockApiKey, permissions: ['read', 'write', 'delete'], user: { id: TEST_USER_ID, email: TEST_EMAIL },
      } as never);
      vi.mocked(prisma.apiKey.update).mockResolvedValue(mockApiKey);
      return refused(send(BODY, 'ba_key'), 403);
    });

    it('when the email belongs to another account', () => refused(send({ ...BODY, email: 'other@example.com' }), 403));

    // Not 401, which would make the browser refresh the session and send it again
    it('when the password is wrong', () => {
      vi.mocked(bcrypt.compare).mockResolvedValue(false as never);
      return refused(send(BODY), 403);
    });

    it.each([{}, { email: TEST_EMAIL }, { loginKey: BODY.loginKey }, { email: TEST_EMAIL, password: 'x' }])(
      'when something is missing: %j', (body) => refused(send(body), 400));

    it('for a version 1 account, which has no login key', () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUser);
      return refused(send(BODY), 409);
    });
  });

  it('fails when the account changed after the password check', async () => {
    vi.mocked(prisma.user.deleteMany).mockResolvedValue({ count: 0 });

    expect((await send(BODY)).status).toBe(500);
    expect(prisma.deletedAccount.create).not.toHaveBeenCalled();
    expect(endAllSessions).not.toHaveBeenCalled();
  });
});

describe('eraseDeletedAccountFiles', () => {
  const own = `user/${TEST_USER_ID}/a`;
  const deletedAt = new Date('2026-01-01T00:00:00Z');
  const nextWeek = new Date('2026-01-08T00:00:00Z');

  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.deletedAccount.findMany).mockResolvedValue([{ userId: TEST_USER_ID, deletedAt }]);
  });

  it('erases the files and keeps checking until none are left', async () => {
    storageHolds(own);
    await eraseDeletedAccountFiles(nextWeek);
    expect(minioClient.removeObject).toHaveBeenCalledWith('bitatlas-vault', own);
    expect(prisma.deletedAccount.deleteMany).not.toHaveBeenCalled();

    storageHolds();
    await eraseDeletedAccountFiles(nextWeek);
    expect(prisma.deletedAccount.deleteMany).toHaveBeenCalledWith({ where: { userId: TEST_USER_ID } });
  });

  it('keeps checking while old upload links may still work', async () => {
    await eraseDeletedAccountFiles(deletedAt);
    expect(prisma.deletedAccount.deleteMany).not.toHaveBeenCalled();
  });

  it('never touches the files of an account that exists', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUserV2);
    storageHolds(own);
    await eraseDeletedAccountFiles(nextWeek);
    expect(minioClient.listObjectsV2).not.toHaveBeenCalled();
  });

  it('tries again later when storage fails', async () => {
    storageHolds(own);
    vi.mocked(minioClient.removeObject).mockRejectedValueOnce(new Error('down'));
    await expect(eraseDeletedAccountFiles(nextWeek)).resolves.toBeUndefined();
    expect(prisma.deletedAccount.deleteMany).not.toHaveBeenCalled();
  });
});

describe('deleteUserObjects', () => {
  it.each(['', '/', '*', TEST_USER_ID.slice(0, 8), `${TEST_USER_ID}/`, `${TEST_USER_ID}\n`])(
    'refuses %j, which could match other users', async (id) => {
      await expect(deleteUserObjects(id)).rejects.toThrow('Not a user id');
      expect(minioClient.listObjectsV2).not.toHaveBeenCalled();
    });

  it('deletes nothing if storage lists something outside the prefix', async () => {
    storageHolds(`user/${TEST_USER_ID}/a`, `user/${OTHER_ID}/b`);
    await expect(deleteUserObjects(TEST_USER_ID)).rejects.toThrow();
    expect(minioClient.removeObject).not.toHaveBeenCalled();
  });
});
