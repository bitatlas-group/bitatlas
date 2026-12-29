import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma } from '../db/client';
import { redis, sessionKey, refreshTokenKey, rotatedTokenKey } from '../services/redis';
import {
  signAccessToken,
  signRefreshToken,
  requireAuth,
  requireSession,
} from '../middleware/auth';
import { authRateLimit, preloginRateLimit } from '../middleware/rateLimit';
import { config } from '../config';
import { deleteAccount } from '../services/accountDeletion';

const router = Router();

// Responses here hold tokens, salts and encrypted keys
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

/** What the browser derives from the password, and the master key it encrypted. */
const accountKeysSchema = z.object({
  loginSalt: z.string().regex(/^[0-9a-f]{64}$/),
  kdfIterations: z.number().int().min(600_000).max(5_000_000),
  loginKey: z.string().regex(/^[0-9a-f]{64}$/),
  wrappedMasterKey: z.string().regex(/^[A-Za-z0-9+/]{64}$/), // 32-byte key + 16-byte GCM tag
  wrappedMasterKeyIv: z.string().regex(/^[A-Za-z0-9+/]{16}$/), // 12 bytes
});

const emailSchema = z.object({ email: z.string().email().max(255) });
const registerSchema = emailSchema.merge(accountKeysSchema);
const loginSchema = emailSchema.extend({ loginKey: accountKeysSchema.shape.loginKey });
const upgradeSchema = emailSchema.extend({
  password: z.string().min(1),
  upgrade: accountKeysSchema,
  /** The browser opened all the file keys we sent, so its master key is right. */
  keyConfirmed: z.boolean().default(false),
});

/** The account comes from the session. The email only has to match it. */
const deleteAccountSchema = emailSchema.extend({ loginKey: accountKeysSchema.shape.loginKey });

const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

const BCRYPT_ROUNDS = 12;
/** bcrypt ignores everything after this many bytes. */
const BCRYPT_MAX_BYTES = 72;
/** Hash of a discarded random value. Comparing against it when there is no account
 * takes as long as a wrong password. */
const DUMMY_HASH = '$2a$12$CXPknPRJVu94MMrSeEkr0uBHpF2FEW2aEHhWYF33ySJXn2jWMY/c.';

/** Sent to pages loaded before this version, which still post the bare password. */
const RELOAD = {
  error: 'Page out of date',
  message: 'BitAtlas has been updated. Reload this page and try again.',
};

const NOT_UPGRADED = {
  error: 'Your account has not been updated yet. Sign out and sign in again. If that does not help, contact support@legacyshield.eu.',
};

const ALREADY_UPGRADED = { error: 'Your account was just updated. Please sign in again.' };

async function startSession(user: { id: string; email: string }) {
  const sessionId = uuidv4();
  const accessToken = signAccessToken(user.id, user.email, sessionId);
  const refreshToken = signRefreshToken(user.id, sessionId);

  // Both live as long as the refresh token: 7 days
  await redis.setex(
    sessionKey(user.id, sessionId),
    7 * 24 * 60 * 60,
    JSON.stringify({ userId: user.id, createdAt: Date.now() })
  );
  await redis.setex(
    refreshTokenKey(refreshToken),
    7 * 24 * 60 * 60,
    JSON.stringify({ userId: user.id, sessionId })
  );

  return { accessToken, refreshToken };
}

/** The columns for a version 2 account. */
async function accountKeyColumns(keys: z.infer<typeof accountKeysSchema>) {
  const { loginKey, ...columns } = keys;
  return { ...columns, authVersion: 2, loginKeyHash: await bcrypt.hash(loginKey, BCRYPT_ROUNDS) };
}

// POST /auth/register
router.post('/register', authRateLimit, async (req: Request, res: Response): Promise<void> => {
  // Server-side honeypot check — bots send this field, humans don't
  if (req.body.website) {
    // Silently accept to avoid tipping off the bot
    res.status(201).json({ user: { id: 'ok' } });
    return;
  }

  if (req.body.password !== undefined) {
    res.status(400).json(RELOAD);
    return;
  }

  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { email, ...keys } = parsed.data;

  const existing = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  if (existing) {
    // Return generic error to avoid user enumeration
    res.status(409).json({ error: 'Registration failed' });
    return;
  }

  const user = await prisma.user.create({
    data: { email: email.toLowerCase(), ...(await accountKeyColumns(keys)) },
    select: { id: true, email: true, plan: true, createdAt: true },
  });

  res.status(201).json({ user, ...(await startSession(user)) });
});

// POST /auth/prelogin — what the browser needs to derive its login key
router.post('/prelogin', preloginRateLimit, async (req: Request, res: Response): Promise<void> => {
  const parsed = emailSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const user = await prisma.user.findUnique({
    where: { email },
    select: { authVersion: true, encryptionSalt: true, loginSalt: true, kdfIterations: true },
  });

  if (user?.authVersion === 1) {
    res.json({ authVersion: 1, encryptionSalt: user.encryptionSalt });
    return;
  }

  res.json({
    authVersion: 2,
    // Unknown emails get a stable made-up salt, so they look like version 2 accounts.
    loginSalt: user?.loginSalt
      ?? crypto.createHmac('sha256', config.JWT_SECRET).update(`prelogin:${email}`).digest('hex'),
    kdfIterations: user?.kdfIterations ?? 600_000,
  });
});

// POST /auth/login — with a login key, or once with the password to upgrade a version 1 account
router.post('/login', authRateLimit, async (req: Request, res: Response): Promise<void> => {
  if (req.body.password !== undefined && req.body.upgrade === undefined) {
    res.status(400).json(RELOAD);
    return;
  }

  const upgrading = req.body.upgrade !== undefined;
  const parsed = (upgrading ? upgradeSchema : loginSchema).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }

  const user = await prisma.user.findUnique({
    where: { email: parsed.data.email.toLowerCase() },
    select: {
      id: true,
      email: true,
      authVersion: true,
      passwordHash: true,
      loginKeyHash: true,
      wrappedMasterKey: true,
      wrappedMasterKeyIv: true,
      plan: true,
      storageUsedBytes: true,
      storageLimitBytes: true,
      createdAt: true,
    },
  });

  // Nothing to upgrade: another tab or device was faster. The browser starts over.
  // Unknown emails get the same answer, so it does not reveal who has an account.
  if ('upgrade' in parsed.data && user?.authVersion !== 1) {
    res.status(409).json(ALREADY_UPGRADED);
    return;
  }

  // Each account version accepts only its own kind of secret.
  const [secret, hash] = 'upgrade' in parsed.data
    ? [parsed.data.password, user?.passwordHash]
    : [parsed.data.loginKey, user?.authVersion === 2 ? user.loginKeyHash : null];

  // Always run bcrypt compare to prevent timing attacks
  const matches = await bcrypt.compare(secret, hash ?? DUMMY_HASH);
  if (!user || !hash || !matches) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  const profile = {
    id: user.id,
    email: user.email,
    plan: user.plan,
    storageUsedBytes: user.storageUsedBytes.toString(),
    storageLimitBytes: user.storageLimitBytes.toString(),
    createdAt: user.createdAt,
  };

  let { wrappedMasterKey, wrappedMasterKeyIv } = user;
  if ('upgrade' in parsed.data) {
    // bcrypt can't tell if the end of a long password was mistyped. Upgrading then
    // would save the wrong master key and lock the owner out. So sign in the old way
    // and send all file keys: the browser asks again once it has opened every one.
    if (Buffer.byteLength(parsed.data.password) >= BCRYPT_MAX_BYTES && !parsed.data.keyConfirmed) {
      const confirmWith = await prisma.file.findMany({
        where: { userId: user.id, deletedAt: null },
        select: { ownerEncryptedKey: true, ownerIv: true },
      });
      res.json({ user: profile, confirmWith, ...(await startSession(user)) });
      return;
    }

    const { count } = await prisma.user.updateMany({
      where: { id: user.id, authVersion: 1 },
      data: await accountKeyColumns(parsed.data.upgrade),
    });
    if (count === 0) {
      res.status(409).json(ALREADY_UPGRADED);
      return;
    }
    ({ wrappedMasterKey, wrappedMasterKeyIv } = parsed.data.upgrade);
  }

  res.json({ user: profile, wrappedMasterKey, wrappedMasterKeyIv, ...(await startSession(user)) });
});

// GET /auth/master-key — the encrypted master key, for showing it in Settings
router.get('/master-key', requireAuth, requireSession, async (req: Request, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { authVersion: true, loginSalt: true, kdfIterations: true, wrappedMasterKey: true, wrappedMasterKeyIv: true },
  });

  if (user?.authVersion !== 2) {
    res.status(409).json(NOT_UPGRADED);
    return;
  }

  const { authVersion: _authVersion, ...keys } = user;
  res.json(keys);
});

// POST /auth/refresh
router.post('/refresh', async (req: Request, res: Response): Promise<void> => {
  const parsed = refreshSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Missing refresh token' });
    return;
  }

  const { refreshToken } = parsed.data;

  // 1. Check for a race condition: was this token ALREADY refreshed in the last 30s?
  // This handles concurrent requests from the same client where the first one rotated the token.
  const rotatedData = await redis.get(rotatedTokenKey(refreshToken));
  if (rotatedData) {
    const { accessToken, refreshToken: newRefreshToken } = JSON.parse(rotatedData);
    res.json({ accessToken, refreshToken: newRefreshToken });
    return;
  }

  let payload: { sub: string; sessionId: string; type: string };
  try {
    payload = jwt.verify(refreshToken, config.JWT_SECRET) as typeof payload;
  } catch {
    res.status(401).json({ error: 'Invalid or expired refresh token' });
    return;
  }

  if (payload.type !== 'refresh') {
    res.status(401).json({ error: 'Invalid token type' });
    return;
  }

  const storedData = await redis.get(refreshTokenKey(refreshToken));
  if (!storedData) {
    res.status(401).json({ error: 'Refresh token revoked or expired' });
    return;
  }

  const stored = JSON.parse(storedData) as { userId: string; sessionId: string };

  // 2. Perform rotation atomically
  // Use new session ID
  const newSessionId = uuidv4();
  const newRefreshToken = signRefreshToken(stored.userId, newSessionId);

  // Get current user email for new access token
  const user = await prisma.user.findUnique({
    where: { id: stored.userId },
    select: { email: true },
  });

  if (!user) {
    res.status(401).json({ error: 'User not found' });
    return;
  }

  const newAccessToken = signAccessToken(stored.userId, user.email, newSessionId);

  // Use a transaction to rotate tokens and store the rotated mapping for grace period
  const multi = redis.multi();

  // Mark token as rotated (grace period: 30s)
  multi.setex(
    rotatedTokenKey(refreshToken),
    30,
    JSON.stringify({ accessToken: newAccessToken, refreshToken: newRefreshToken })
  );

  // Delete the old refresh token (to prevent long-term reuse)
  multi.del(refreshTokenKey(refreshToken));

  // Remove old session, create new one
  multi.del(sessionKey(stored.userId, stored.sessionId));
  multi.setex(
    sessionKey(stored.userId, newSessionId),
    7 * 24 * 60 * 60,
    JSON.stringify({ userId: stored.userId, createdAt: Date.now() })
  );

  // Store the new refresh token
  multi.setex(
    refreshTokenKey(newRefreshToken),
    7 * 24 * 60 * 60,
    JSON.stringify({ userId: stored.userId, sessionId: newSessionId })
  );

  await multi.exec();

  res.json({ accessToken: newAccessToken, refreshToken: newRefreshToken });
});

// POST /auth/logout
router.post('/logout', requireAuth, async (req: Request, res: Response): Promise<void> => {
  const { id: userId, sessionId } = req.user!;

  if (sessionId) {
    await redis.del(sessionKey(userId, sessionId));
  }

  res.json({ ok: true });
});

// GET /auth/me
router.get('/me', requireAuth, async (req: Request, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: {
      id: true,
      email: true,
      emailVerified: true,
      plan: true,
      storageUsedBytes: true,
      storageLimitBytes: true,
      createdAt: true,
    },
  });

  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  res.json({
    ...user,
    storageUsedBytes: user.storageUsedBytes.toString(),
    storageLimitBytes: user.storageLimitBytes.toString(),
  });
});

// POST /auth/delete-account — permanently delete the signed-in account and its files
router.post('/delete-account', authRateLimit, requireAuth, requireSession, async (req: Request, res: Response): Promise<void> => {
  const parsed = deleteAccountSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }

  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: { id: true, email: true, authVersion: true, loginKeyHash: true },
  });

  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  if (user.authVersion !== 2 || !user.loginKeyHash) {
    res.status(409).json(NOT_UPGRADED);
    return;
  }
  if (parsed.data.email.toLowerCase() !== user.email.toLowerCase()) {
    res.status(403).json({ error: 'That is not the email address of this account.' });
    return;
  }
  // 403, not 401: the browser answers a 401 by refreshing the session and trying again.
  if (!(await bcrypt.compare(parsed.data.loginKey, user.loginKeyHash))) {
    res.status(403).json({ error: 'That password is not correct.' });
    return;
  }

  await deleteAccount({ id: user.id, loginKeyHash: user.loginKeyHash });
  res.json({ ok: true });
});

export default router;
