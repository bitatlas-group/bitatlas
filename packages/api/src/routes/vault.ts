import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '../db/client';
import { requireAuth, requirePermission } from '../middleware/auth';
import { uploadRateLimit } from '../middleware/rateLimit';
import { generateUploadUrl, generateDownloadUrl, deleteObject } from '../services/storage';
import { isX402Paid } from '../middleware/x402Auth';
import { validateIds } from '../middleware/validateId';
import { STORAGE_DAYS_INCLUDED } from '../config/x402';
import { getShareLimits, EXPIRY_RANK } from '../config/shareLimits';

/** Generate a random 32-byte hex access token for x402 anonymous files */
function generateAccessToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/** Extract x-access-token header from request */
function getAccessToken(req: Request): string | undefined {
  return req.headers['x-access-token'] as string | undefined;
}

const router = Router();

// All vault routes require auth (JWT, API key, or x402 anonymous context)
router.use(requireAuth);
validateIds(router, 'File not found');

const VALID_CATEGORIES = ['identity', 'financial', 'legal', 'medical', 'digital'] as const;

const createFileSchema = z.object({
  name: z.string().min(1).max(500),
  mimeType: z.string().max(255).optional().nullable(),
  sizeBytes: z.number().int().positive(),
  originalSizeBytes: z.number().int().positive().optional().nullable(),
  storageKey: z.string().min(1).max(500),
  ownerEncryptedKey: z.string().min(1),
  ownerIv: z.string().min(1),
  fileIv: z.string().min(1),
  authTag: z.string().min(1),
  emergencyEncryptedKey: z.string().optional().nullable(),
  emergencyIv: z.string().optional().nullable(),
  folderId: z.string().uuid().optional().nullable(),
  category: z.enum(VALID_CATEGORIES).optional().nullable(),
  tags: z.array(z.string().max(50)).max(20).optional().nullable(),
});

const MAX_FILE_SIZE_BYTES = 104857600; // 100 MB

const uploadUrlSchema = z.object({
  fileName: z.string().min(1).max(500),
  contentType: z.string().max(255).default('application/octet-stream'),
  maxSizeBytes: z.number().int().positive().max(MAX_FILE_SIZE_BYTES).default(MAX_FILE_SIZE_BYTES),
});

const listFilesSchema = z.object({
  folderId: z.string().uuid().optional().nullable(),
  category: z.enum(VALID_CATEGORIES).optional().nullable(),
  search: z.string().max(255).optional().nullable(),
  includeDeleted: z.enum(['true', 'false']).optional().nullable(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

// GET /vault/files
router.get('/files', requirePermission('read'), async (req: Request, res: Response): Promise<void> => {
  // Anonymous x402 callers have no cross-request identity, so listing all
  // userId:null files would leak every other paid caller's metadata.
  // They must address files by id + access token.
  if (isX402Paid(req)) {
    res.status(400).json({
      error: 'Listing is not supported for anonymous x402 access',
      message: 'Use GET /vault/files/:id with the X-Access-Token returned at upload.',
    });
    return;
  }

  const parsed = listFilesSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid query parameters', details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { folderId, category, search, includeDeleted, limit, offset } = parsed.data;

  const where = {
    userId: req.user!.id,
    ...(folderId !== undefined ? { folderId } : {}),
    ...(category ? { category } : {}),
    ...(search ? { name: { contains: search, mode: 'insensitive' as const } } : {}),
    deletedAt: includeDeleted === 'true' ? undefined : null,
  };

  const [files, total] = await Promise.all([
    prisma.file.findMany({
      where,
      select: {
        id: true,
        name: true,
        mimeType: true,
        sizeBytes: true,
        originalSizeBytes: true,
        storageKey: true,
        folderId: true,
        category: true,
        tags: true,
        deletedAt: true,
        createdAt: true,
        updatedAt: true,
        expiresAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    }),
    prisma.file.count({ where }),
  ]);

  res.json({
    files: files.map(f => ({
      ...f,
      sizeBytes: f.sizeBytes.toString(),
      originalSizeBytes: f.originalSizeBytes?.toString() ?? null,
    })),
    total,
    limit,
    offset,
  });
});

// GET /vault/files/:id
router.get('/files/:id', requirePermission('read'), async (req: Request, res: Response): Promise<void> => {
  const x402 = isX402Paid(req);
  const where = x402
    ? { id: req.params.id, userId: null, accessToken: getAccessToken(req) || '__invalid__', deletedAt: null }
    : { id: req.params.id, userId: req.user!.id, deletedAt: null };

  if (x402 && !getAccessToken(req)) {
    res.status(403).json({ error: 'X-Access-Token header required for anonymous file access' });
    return;
  }

  const file = await prisma.file.findFirst({ where });

  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  res.json({
    ...file,
    sizeBytes: file.sizeBytes.toString(),
    originalSizeBytes: file.originalSizeBytes?.toString() ?? null,
  });
});

// POST /vault/files/upload-url — generate presigned upload URL
router.post('/files/upload-url', uploadRateLimit, requirePermission('write'), async (req: Request, res: Response): Promise<void> => {
  const parsed = uploadUrlSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { contentType } = parsed.data;

  // x402 anonymous: use x402-anon/ prefix instead of user/<userId>/
  const storageKey = isX402Paid(req)
    ? `x402-anon/${uuidv4()}`
    : `user/${req.user!.id}/${uuidv4()}`;

  const uploadUrl = await generateUploadUrl(storageKey, contentType);

  res.json({ uploadUrl, storageKey });
});

// GET /vault/files/:id/download-url
router.get('/files/:id/download-url', requirePermission('read'), async (req: Request, res: Response): Promise<void> => {
  const x402 = isX402Paid(req);
  const where = x402
    ? { id: req.params.id, userId: null, accessToken: getAccessToken(req) || '__invalid__', deletedAt: null }
    : { id: req.params.id, userId: req.user!.id, deletedAt: null };

  if (x402 && !getAccessToken(req)) {
    res.status(403).json({ error: 'X-Access-Token header required for anonymous file access' });
    return;
  }

  const file = await prisma.file.findFirst({
    where,
    select: {
      storageKey: true,
      ownerEncryptedKey: true,
      ownerIv: true,
      fileIv: true,
      authTag: true,
      emergencyEncryptedKey: true,
      emergencyIv: true,
      expiresAt: true,
    },
  });

  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  const downloadUrl = await generateDownloadUrl(file.storageKey);

  res.json({
    downloadUrl,
    expiresAt: file.expiresAt,
    encryptionMetadata: {
      ownerEncryptedKey: file.ownerEncryptedKey,
      ownerIv: file.ownerIv,
      fileIv: file.fileIv,
      authTag: file.authTag,
      emergencyEncryptedKey: file.emergencyEncryptedKey,
      emergencyIv: file.emergencyIv,
    },
  });
});

// POST /vault/files — register file after upload
router.post('/files', requirePermission('write'), async (req: Request, res: Response): Promise<void> => {
  const parsed = createFileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }

  const data = parsed.data;

  // Enforce per-file size limit (100 MB)
  if (data.sizeBytes > MAX_FILE_SIZE_BYTES) {
    res.status(413).json({ error: 'File exceeds maximum allowed size of 100 MB', maxSizeBytes: MAX_FILE_SIZE_BYTES });
    return;
  }

  // x402 anonymous path — skip ownership checks and quota, use x402-anon namespace
  if (isX402Paid(req)) {
    if (!data.storageKey.startsWith('x402-anon/')) {
      res.status(403).json({ error: 'x402 uploads must use the x402-anon/ storage namespace' });
      return;
    }

    const expiresAt = new Date(Date.now() + STORAGE_DAYS_INCLUDED * 24 * 60 * 60 * 1000);
    const accessToken = generateAccessToken();

    const file = await prisma.file.create({
      data: {
        userId: null,
        name: data.name,
        mimeType: data.mimeType,
        sizeBytes: data.sizeBytes,
        originalSizeBytes: data.originalSizeBytes,
        storageKey: data.storageKey,
        ownerEncryptedKey: data.ownerEncryptedKey,
        ownerIv: data.ownerIv,
        fileIv: data.fileIv,
        authTag: data.authTag,
        emergencyEncryptedKey: data.emergencyEncryptedKey,
        emergencyIv: data.emergencyIv,
        category: data.category,
        tags: data.tags ?? [],
        expiresAt,
        accessToken,
        // folderId intentionally omitted: anonymous users have no folder hierarchy
      },
    });

    res.status(201).json({
      ...file,
      sizeBytes: file.sizeBytes.toString(),
      originalSizeBytes: file.originalSizeBytes?.toString() ?? null,
      accessToken, // Returned ONCE — client must store this to access the file later
      message: `File stored anonymously. Expires at ${expiresAt.toISOString()}. Use the accessToken in X-Access-Token header for download/renew.`,
    });
    return;
  }

  // Authenticated path
  const userId = req.user!.id;

  // Verify storage key belongs to this user
  if (!data.storageKey.startsWith(`user/${userId}/`)) {
    res.status(403).json({ error: 'Invalid storage key' });
    return;
  }

  // Enforce storage quota
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { storageUsedBytes: true, storageLimitBytes: true },
  });
  if (user) {
    const used = Number(user.storageUsedBytes);
    const limit = Number(user.storageLimitBytes);
    if (used + data.sizeBytes > limit) {
      res.status(413).json({
        error: 'Storage quota exceeded',
        used,
        limit,
        required: data.sizeBytes,
      });
      return;
    }
  }

  // Verify folder belongs to user if provided
  if (data.folderId) {
    const folder = await prisma.folder.findFirst({ where: { id: data.folderId, userId } });
    if (!folder) {
      res.status(400).json({ error: 'Folder not found' });
      return;
    }
  }

  const file = await prisma.file.create({
    data: {
      userId,
      name: data.name,
      mimeType: data.mimeType,
      sizeBytes: data.sizeBytes,
      originalSizeBytes: data.originalSizeBytes,
      storageKey: data.storageKey,
      ownerEncryptedKey: data.ownerEncryptedKey,
      ownerIv: data.ownerIv,
      fileIv: data.fileIv,
      authTag: data.authTag,
      emergencyEncryptedKey: data.emergencyEncryptedKey,
      emergencyIv: data.emergencyIv,
      folderId: data.folderId,
      category: data.category,
      tags: data.tags ?? [],
    },
  });

  // Update user storage usage
  await prisma.user.update({
    where: { id: userId },
    data: { storageUsedBytes: { increment: data.sizeBytes } },
  });

  res.status(201).json({
    ...file,
    sizeBytes: file.sizeBytes.toString(),
    originalSizeBytes: file.originalSizeBytes?.toString() ?? null,
  });
});

// POST /vault/files/:id/renew — extend storage expiry by 30 days (x402 protected)
router.post('/files/:id/renew', requirePermission('write'), async (req: Request, res: Response): Promise<void> => {
  const x402 = isX402Paid(req);
  const where = x402
    ? { id: req.params.id, userId: null, accessToken: getAccessToken(req) || '__invalid__', deletedAt: null }
    : { id: req.params.id, userId: req.user!.id, deletedAt: null };

  if (x402 && !getAccessToken(req)) {
    res.status(403).json({ error: 'X-Access-Token header required for anonymous file access' });
    return;
  }

  const file = await prisma.file.findFirst({
    where,
    select: { id: true, expiresAt: true },
  });

  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  // Extend from current expiry (or now if already expired/never set)
  const base = file.expiresAt && file.expiresAt > new Date() ? file.expiresAt : new Date();
  const newExpiresAt = new Date(base.getTime() + STORAGE_DAYS_INCLUDED * 24 * 60 * 60 * 1000);

  const updated = await prisma.file.update({
    where: { id: file.id },
    data: { expiresAt: newExpiresAt },
    select: { id: true, expiresAt: true },
  });

  res.json({ ok: true, expiresAt: updated.expiresAt });
});

// PATCH /vault/files/:id — update file (move to folder, rename)
const updateFileSchema = z.object({
  folderId: z.string().uuid().nullable().optional(),
  name: z.string().min(1).max(500).optional(),
});

router.patch('/files/:id', requirePermission('write'), async (req: Request, res: Response): Promise<void> => {
  const parsed = updateFileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { folderId, name } = parsed.data;

  const x402 = isX402Paid(req);
  if (x402 && !getAccessToken(req)) {
    res.status(403).json({ error: 'X-Access-Token header required for anonymous file access' });
    return;
  }

  const where = x402
    ? { id: req.params.id, userId: null, accessToken: getAccessToken(req)!, deletedAt: null }
    : { id: req.params.id, userId: req.user!.id, deletedAt: null };

  const file = await prisma.file.findFirst({
    where,
    select: { id: true },
  });

  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  // Verify target folder belongs to user (if moving) — x402 users can't use folders
  if (folderId !== undefined && folderId !== null) {
    if (isX402Paid(req)) {
      res.status(400).json({ error: 'Anonymous x402 users cannot use folders' });
      return;
    }
    const folder = await prisma.folder.findFirst({ where: { id: folderId, userId: req.user!.id } });
    if (!folder) {
      res.status(400).json({ error: 'Folder not found' });
      return;
    }
  }

  const updated = await prisma.file.update({
    where: { id: file.id },
    data: {
      ...(folderId !== undefined ? { folderId } : {}),
      ...(name !== undefined ? { name } : {}),
    },
  });

  res.json({
    ...updated,
    sizeBytes: updated.sizeBytes.toString(),
    originalSizeBytes: updated.originalSizeBytes?.toString() ?? null,
  });
});

// ---------------------------------------------------------------------------
// Share links (zero-knowledge). The raw file key never touches the server —
// it travels in the URL fragment, assembled by the client. We store only a
// random id + lifecycle metadata, which is what makes expiry/revocation real.
// ---------------------------------------------------------------------------

/** Random 22-char base64url id (128-bit). Lives in URLs, so not a UUID. */
function generateShareId(): string {
  return crypto.randomBytes(16).toString('base64url');
}

const EXPIRES_IN_MS: Record<string, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

const createShareSchema = z.object({
  expiresIn: z.enum(['24h', '7d', '30d']).default('7d'),
  maxDownloads: z.number().int().positive().max(1000000).optional().nullable(),
});

// POST /vault/files/:id/share — mint a zero-knowledge share link (auth, owner-only)
router.post('/files/:id/share', uploadRateLimit, requirePermission('write'), async (req: Request, res: Response): Promise<void> => {
  // Shares are owner-scoped; anonymous x402 callers have no durable identity to
  // own or later revoke a share, so we reject them in v1 (mirrors folder rule).
  if (isX402Paid(req)) {
    res.status(403).json({ error: 'Anonymous x402 callers cannot create share links' });
    return;
  }

  const parsed = createShareSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten().fieldErrors });
    return;
  }

  const userId = req.user!.id;
  const { expiresIn, maxDownloads } = parsed.data;

  // File must exist and belong to the caller.
  const file = await prisma.file.findFirst({
    where: { id: req.params.id, userId, deletedAt: null },
    select: { id: true, sizeBytes: true, originalSizeBytes: true },
  });
  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { plan: true } });
  const limits = getShareLimits(user?.plan);

  // Cap shareable file size by plan (use plaintext size when known).
  const fileBytes = Number(file.originalSizeBytes ?? file.sizeBytes);
  if (fileBytes > limits.maxShareableBytes) {
    res.status(403).json({
      error: 'File too large to share on this plan',
      message: `Your plan allows sharing files up to ${Math.floor(limits.maxShareableBytes / (1024 * 1024))} MB. Upgrade to share larger files.`,
      maxShareableBytes: limits.maxShareableBytes,
    });
    return;
  }

  // Cap expiry by plan.
  if (EXPIRY_RANK[expiresIn] > EXPIRY_RANK[limits.maxExpiry]) {
    res.status(403).json({
      error: 'Expiry exceeds plan limit',
      message: `Your plan allows share links up to ${limits.maxExpiry}. Upgrade for longer-lived links.`,
      maxExpiry: limits.maxExpiry,
    });
    return;
  }

  // Cap on active (non-revoked, unexpired) shares.
  if (limits.activeShareCap !== null) {
    const activeShares = await prisma.share.count({
      where: { createdBy: userId, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    if (activeShares >= limits.activeShareCap) {
      res.status(403).json({
        error: 'Active share limit reached',
        message: `Your plan allows ${limits.activeShareCap} active share links. Revoke one or upgrade.`,
        limit: limits.activeShareCap,
      });
      return;
    }
  }

  // Clamp the per-share download cap to the plan ceiling, and apply a default
  // cap when the caller omits one (bounds worst-case egress per share).
  let effectiveMaxDownloads = maxDownloads ?? null;
  if (limits.maxDownloadsPerShare !== null) {
    effectiveMaxDownloads =
      effectiveMaxDownloads === null
        ? limits.defaultDownloads
        : Math.min(effectiveMaxDownloads, limits.maxDownloadsPerShare);
  }

  const expiresAt = new Date(Date.now() + EXPIRES_IN_MS[expiresIn]);
  const share = await prisma.share.create({
    data: {
      id: generateShareId(),
      fileId: file.id,
      createdBy: userId,
      expiresAt,
      maxDownloads: effectiveMaxDownloads,
    },
    select: { id: true, expiresAt: true },
  });

  // No URL is returned: the client appends `#k=<rawFileKey>` locally so the key
  // never appears in a server response or log.
  res.status(201).json({ shareId: share.id, expiresAt: share.expiresAt });
});

// GET /vault/shares — list the caller's share links (auth)
router.get('/shares', requirePermission('read'), async (req: Request, res: Response): Promise<void> => {
  if (isX402Paid(req)) {
    res.status(400).json({ error: 'Listing shares is not supported for anonymous x402 access' });
    return;
  }

  const shares = await prisma.share.findMany({
    where: { createdBy: req.user!.id },
    select: {
      id: true,
      fileId: true,
      expiresAt: true,
      maxDownloads: true,
      downloadCount: true,
      revokedAt: true,
      createdAt: true,
      file: { select: { name: true, mimeType: true } },
    },
    orderBy: { createdAt: 'desc' },
  });

  const now = new Date();
  res.json({
    shares: shares.map((s) => ({
      shareId: s.id,
      fileId: s.fileId,
      fileName: s.file.name,
      mimeType: s.file.mimeType,
      expiresAt: s.expiresAt,
      maxDownloads: s.maxDownloads,
      downloadCount: s.downloadCount,
      revokedAt: s.revokedAt,
      createdAt: s.createdAt,
      active: !s.revokedAt && s.expiresAt > now &&
        (s.maxDownloads === null || s.downloadCount < s.maxDownloads),
    })),
  });
});

// DELETE /vault/shares/:shareId — revoke (auth, owner-only)
router.delete('/shares/:shareId', requirePermission('delete'), async (req: Request, res: Response): Promise<void> => {
  if (isX402Paid(req)) {
    res.status(403).json({ error: 'Anonymous x402 callers cannot revoke share links' });
    return;
  }

  // Owner-scoped + idempotent: only revoke a live share the caller owns.
  const result = await prisma.share.updateMany({
    where: { id: req.params.shareId, createdBy: req.user!.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  if (result.count === 0) {
    res.status(404).json({ error: 'Share not found or already revoked' });
    return;
  }

  // Honest caveat: revocation stops FUTURE downloads. Anyone who already
  // fetched ciphertext + key keeps the content.
  res.json({ ok: true });
});

// DELETE /vault/files/:id — soft delete + S3 cleanup + quota update
router.delete('/files/:id', requirePermission('delete'), async (req: Request, res: Response): Promise<void> => {
  const x402 = isX402Paid(req);
  const where = x402
    ? { id: req.params.id, userId: null, accessToken: getAccessToken(req) || '__invalid__', deletedAt: null }
    : { id: req.params.id, userId: req.user!.id, deletedAt: null };

  if (x402 && !getAccessToken(req)) {
    res.status(403).json({ error: 'X-Access-Token header required for anonymous file access' });
    return;
  }

  const file = await prisma.file.findFirst({
    where,
    select: { id: true, sizeBytes: true, storageKey: true, userId: true },
  });

  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  // Soft delete in DB
  await prisma.file.update({
    where: { id: file.id },
    data: { deletedAt: new Date() },
  });

  // Decrement storage usage (only for authenticated users with a DB record)
  if (file.userId) {
    await prisma.user.update({
      where: { id: file.userId },
      data: { storageUsedBytes: { decrement: Number(file.sizeBytes) } },
    });
  }

  // Delete from S3 (async, don't block response)
  deleteObject(file.storageKey).catch((err) => {
    console.error(`[S3] Failed to delete ${file.storageKey}:`, err.message);
  });

  res.json({ ok: true });
});

export default router;
