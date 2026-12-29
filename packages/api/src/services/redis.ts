import Redis from 'ioredis';
import { config } from '../config';

export const redis = new Redis(config.REDIS_URL, {
  keyPrefix: config.REDIS_PREFIX,
  lazyConnect: true,
  maxRetriesPerRequest: 3,
});

redis.on('error', (err) => {
  console.error('[Redis] Connection error:', err.message);
});

// Session key helpers
export const sessionKey = (userId: string, sessionId: string) =>
  `session:${userId}:${sessionId}`;

export const refreshTokenKey = (token: string) =>
  `refresh:${token}`;

export const rotatedTokenKey = (token: string) =>
  `rotated:${token}`;

/** Sign a user out everywhere. */
export async function endAllSessions(userId: string): Promise<void> {
  // ioredis adds the prefix to every command except SCAN, and SCAN returns full keys.
  const pattern = config.REDIS_PREFIX + sessionKey(userId, '*');
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 1000);
    if (keys.length > 0) await redis.del(...keys.map((key) => key.slice(config.REDIS_PREFIX.length)));
    cursor = next;
  } while (cursor !== '0');
}

export const apiKeyRateLimitKey = (keyId: string) =>
  `ratelimit:apikey:${keyId}`;
