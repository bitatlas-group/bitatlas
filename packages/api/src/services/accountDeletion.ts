/**
 * Permanent account deletion. Design: docs/account-deletion.md
 *
 * Everything here works on one user id. Nothing selects accounts by email, age or
 * activity, so there is no rule that could match the wrong person.
 */
import { prisma } from '../db/client';
import { config } from '../config';
import { logger } from './logger';
import { endAllSessions } from './redis';
import { deleteUserObjects } from './storage';

/** Upload links issued just before the deletion still work for a while, so keep checking. */
const RECHECK_MS = config.MINIO_PRESIGNED_URL_EXPIRY * 1000 + 24 * 60 * 60 * 1000;

/**
 * Delete one account. `loginKeyHash` is the hash the caller just checked the password
 * against: if the account changed since then, nothing is deleted.
 */
export async function deleteAccount({ id: userId, loginKeyHash }: { id: string; loginKeyHash: string }): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // Uploads that add rows for this user wait here, and then fail.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;

    // Spelled out instead of relying on cascades, which leave agent sessions behind.
    await tx.agentSession.deleteMany({ where: { OR: [{ userId }, { apiKey: { userId } }] } });
    await tx.share.deleteMany({ where: { file: { userId } } });
    await tx.file.deleteMany({ where: { userId } });
    await tx.folder.deleteMany({ where: { userId } });
    await tx.apiKey.deleteMany({ where: { userId } });
    await tx.emergencyContact.deleteMany({ where: { userId } });
    const { count } = await tx.user.deleteMany({ where: { id: userId, loginKeyHash } });
    if (count !== 1) throw new Error('Account changed while it was being deleted'); // rolls everything back

    await tx.deletedAccount.create({ data: { userId } });
  }, { timeout: 30_000 });

  logger.info({ userId }, '[Account] Deleted');

  // The account is gone. A failure from here on must not tell its owner otherwise.
  await endAllSessions(userId).catch((err) => {
    logger.error({ userId, err: (err as Error).message }, '[Account] Could not end sessions');
  });
  eraseDeletedAccountFiles().catch((err) => {
    logger.error({ err: (err as Error).message }, '[Account] Erasure failed, the scheduler will retry');
  });
}

/** Erase the stored files of deleted accounts. Runs after each deletion and on a schedule. */
export async function eraseDeletedAccountFiles(now = new Date()): Promise<void> {
  for (const { userId, deletedAt } of await prisma.deletedAccount.findMany()) {
    try {
      if (await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })) {
        // Only possible after restoring a backup. Never touch the files of an existing account.
        logger.error({ userId }, '[Account] Marked as deleted but still exists, skipping');
        continue;
      }

      const erased = await deleteUserObjects(userId);
      if (erased > 0) logger.info({ userId, erased }, '[Account] Erased stored files');
      else if (now.getTime() - deletedAt.getTime() > RECHECK_MS) {
        await prisma.deletedAccount.deleteMany({ where: { userId } });
      }
    } catch (err) {
      logger.error({ userId, err: (err as Error).message }, '[Account] Could not erase stored files, will retry');
    }
  }
}
