import type { ResourceServerExtension } from '@x402/core/types';
import { bazaarResourceServerExtension, declareDiscoveryExtension } from '@x402/extensions/bazaar';

type JsonSchema = Record<string, unknown>;

/**
 * What an anonymous, paying caller sends and gets back. Feeds both the Bazaar
 * metadata in the 402 response and /openapi.json, so the two cannot disagree.
 *
 * Bazaar metadata travels base64-encoded in the PAYMENT-REQUIRED header, and
 * nginx rejects upstream response headers over 4 KB. Keep text here short.
 */
export interface PaidOperation {
  operationId: string;
  request?: { schema: JsonSchema; example: Record<string, unknown> };
  response: { status: 200 | 201; schema: JsonSchema; example: Record<string, unknown> };
  /** Needs the X-Access-Token returned when the file was registered. */
  accessToken?: boolean;
}

const string = (description?: string) => ({ type: 'string', ...(description ? { description } : {}) });
const dateTime = { type: 'string', format: 'date-time' };

export const createUploadUrl: PaidOperation = {
  operationId: 'createUploadUrl',
  request: {
    schema: {
      type: 'object',
      properties: {
        fileName: string('File name, max 500 characters'),
        contentType: string('MIME type, default application/octet-stream'),
      },
      required: ['fileName'],
    },
    example: { fileName: 'notes.enc', contentType: 'application/octet-stream' },
  },
  response: {
    status: 200,
    schema: {
      type: 'object',
      properties: {
        uploadUrl: string('Presigned URL that accepts the ciphertext via PUT'),
        storageKey: string('Object key used to register the file'),
      },
      required: ['uploadUrl', 'storageKey'],
    },
    example: {
      uploadUrl: 'https://s3.bitatlas.com/bitatlas-vault/x402-anon/5f0c?X-Amz-Signature=ab12',
      storageKey: 'x402-anon/5f0c',
    },
  },
};

export const registerFile: PaidOperation = {
  operationId: 'registerFile',
  request: {
    schema: {
      type: 'object',
      properties: {
        name: string('File name'),
        storageKey: string('storageKey from upload-url'),
        sizeBytes: { type: 'integer', description: 'Ciphertext size, max 104857600' },
        ownerEncryptedKey: string('File key, encrypted client-side'),
        ownerIv: string('IV for ownerEncryptedKey'),
        fileIv: string('IV for the file'),
        authTag: string('AES-GCM tag'),
      },
      required: ['name', 'storageKey', 'sizeBytes', 'ownerEncryptedKey', 'ownerIv', 'fileIv', 'authTag'],
    },
    example: {
      name: 'notes.enc',
      storageKey: 'x402-anon/5f0c',
      sizeBytes: 1024,
      ownerEncryptedKey: 'a2V5',
      ownerIv: 'aXY=',
      fileIv: 'aXY=',
      authTag: 'dGFn',
    },
  },
  response: {
    status: 201,
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        accessToken: string('Returned once. Required to download, renew or delete the file'),
        expiresAt: dateTime,
      },
      required: ['id', 'accessToken', 'expiresAt'],
    },
    example: {
      id: '550e8400-e29b-41d4-a716-446655440000',
      accessToken: '9f2c',
      expiresAt: '2027-01-31T12:00:00.000Z',
    },
  },
};

export const getDownloadUrl: PaidOperation = {
  operationId: 'getDownloadUrl',
  accessToken: true,
  response: {
    status: 200,
    schema: {
      type: 'object',
      properties: {
        downloadUrl: string('Presigned URL that returns the ciphertext'),
        expiresAt: dateTime,
        encryptionMetadata: {
          type: 'object',
          description: 'Values supplied at registration, needed to decrypt client-side',
        },
      },
      required: ['downloadUrl', 'encryptionMetadata'],
    },
    example: {
      downloadUrl: 'https://s3.bitatlas.com/bitatlas-vault/x402-anon/5f0c?X-Amz-Signature=ab12',
      expiresAt: '2027-01-31T12:00:00.000Z',
      encryptionMetadata: { ownerEncryptedKey: 'a2V5', ownerIv: 'aXY=', fileIv: 'aXY=', authTag: 'dGFn' },
    },
  },
};

export const renewFile: PaidOperation = {
  operationId: 'renewFile',
  accessToken: true,
  response: {
    status: 200,
    schema: {
      type: 'object',
      properties: { ok: { type: 'boolean' }, expiresAt: dateTime },
      required: ['ok', 'expiresAt'],
    },
    example: { ok: true, expiresAt: '2027-03-02T12:00:00.000Z' },
  },
};

/** Bazaar declaration for a route's `extensions`. The HTTP method is added per request. */
export function declareDiscovery(method: 'GET' | 'POST', operation: PaidOperation) {
  const output = { example: operation.response.example };
  return method === 'POST'
    ? declareDiscoveryExtension({
        bodyType: 'json',
        input: operation.request?.example ?? {},
        inputSchema: operation.request?.schema ?? { type: 'object' },
        output,
      })
    : declareDiscoveryExtension({ output });
}

/** Where app.ts mounts authOrPay. x402 route keys leave it out; public URLs include it. */
export const VAULT_MOUNT = '/vault';

/**
 * The stock extension builds the catalog URL from the route key, which would
 * list /files/:var1/renew instead of /vault/files/:id/renew. This gives it the
 * public path. Payment matching still uses the original keys.
 */
export const vaultBazaarExtension: ResourceServerExtension = {
  ...bazaarResourceServerExtension,
  enrichDeclaration: (declaration, transportContext) => {
    const { method, routePattern, adapter } = transportContext as {
      method: string;
      routePattern?: string;
      adapter: { getPath(): string };
    };
    return bazaarResourceServerExtension.enrichDeclaration!(declaration, {
      method,
      routePattern: routePattern && VAULT_MOUNT + routePattern.replace('*', '[id]'),
      adapter: { getPath: () => VAULT_MOUNT + adapter.getPath() },
    });
  },
};
