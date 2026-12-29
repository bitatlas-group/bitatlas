import * as Minio from 'minio';
import { config } from '../config';

export const minioClient = new Minio.Client({
  endPoint: config.MINIO_ENDPOINT,
  port: config.MINIO_PORT,
  useSSL: config.MINIO_USE_SSL,
  accessKey: config.MINIO_ACCESS_KEY,
  secretKey: config.MINIO_SECRET_KEY,
});

export const BUCKET = config.MINIO_BUCKET;

export async function ensureBucketExists(): Promise<void> {
  const exists = await minioClient.bucketExists(BUCKET);
  if (!exists) {
    await minioClient.makeBucket(BUCKET, 'eu-central-1');
    // Block all public access — objects only accessible via presigned URLs
    const policy = JSON.stringify({
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Deny',
          Principal: '*',
          Action: 's3:GetObject',
          Resource: `arn:aws:s3:::${BUCKET}/*`,
          Condition: {
            StringNotLike: {
              'aws:Referer': '',
            },
          },
        },
      ],
    });
    await minioClient.setBucketPolicy(BUCKET, policy);
    console.log(`[MinIO] Created bucket: ${BUCKET}`);
  }
}

function rewritePresignedUrl(url: string): string {
  if (!config.MINIO_PUBLIC_URL) return url;
  const internalPrefix = `http://${config.MINIO_ENDPOINT}:${config.MINIO_PORT}`;
  return url.startsWith(internalPrefix)
    ? config.MINIO_PUBLIC_URL + url.slice(internalPrefix.length)
    : url;
}

export async function generateUploadUrl(
  storageKey: string,
  contentType: string,
  expirySeconds = config.MINIO_PRESIGNED_URL_EXPIRY
): Promise<string> {
  const url = await minioClient.presignedPutObject(BUCKET, storageKey, expirySeconds);
  return rewritePresignedUrl(url);
}

export async function generateDownloadUrl(
  storageKey: string,
  expirySeconds = config.MINIO_PRESIGNED_URL_EXPIRY
): Promise<string> {
  const url = await minioClient.presignedGetObject(BUCKET, storageKey, expirySeconds);
  return rewritePresignedUrl(url);
}

export async function deleteObject(storageKey: string): Promise<void> {
  await minioClient.removeObject(BUCKET, storageKey);
}

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Delete everything in one user's part of the bucket, including uploads that were
 * never registered as a file. Returns how many objects it deleted.
 */
export async function deleteUserObjects(userId: string): Promise<number> {
  // An empty or partial id would make a prefix that matches other people's files.
  if (!USER_ID.test(userId)) throw new Error('Not a user id');
  const prefix = `user/${userId}/`;

  const names: string[] = [];
  for await (const object of minioClient.listObjectsV2(BUCKET, prefix, true)) {
    if (!object.name?.startsWith(prefix)) throw new Error('Storage listed an object outside the prefix');
    names.push(object.name);
  }
  // One by one: removeObjects() does not report failures.
  for (const name of names) await deleteObject(name);
  return names.length;
}

export async function checkMinioHealth(): Promise<boolean> {
  try {
    await minioClient.bucketExists(BUCKET);
    return true;
  } catch {
    return false;
  }
}
