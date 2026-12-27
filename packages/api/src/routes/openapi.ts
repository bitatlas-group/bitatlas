import { Router, Request, Response, NextFunction } from 'express';
import type { RouteConfig } from '@x402/core/server';
import { x402Config, x402Routes } from '../config/x402';
import {
  createUploadUrl,
  getDownloadUrl,
  registerFile,
  renewFile,
  VAULT_MOUNT,
  type PaidOperation,
} from '../config/x402Discovery';

const router = Router();

const paidOperations: Record<string, PaidOperation> = {
  'POST /files/upload-url': createUploadUrl,
  'POST /files': registerFile,
  'GET /files/*/download-url': getDownloadUrl,
  'POST /files/*/renew': renewFile,
};

function describeOperation(routeKey: string, operation: PaidOperation) {
  const route = (x402Routes as Record<string, RouteConfig>)[routeKey];
  const { price } = [route.accepts].flat()[0];
  const { request, response } = operation;

  const parameters = [
    ...(routeKey.includes('*')
      ? [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }]
      : []),
    ...(operation.accessToken
      ? [{
          name: 'X-Access-Token',
          in: 'header',
          required: true,
          description: 'accessToken returned when the file was registered',
          schema: { type: 'string' },
        }]
      : []),
  ];

  return {
    operationId: operation.operationId,
    summary: route.description,
    'x-payment-info': {
      price: { mode: 'fixed', currency: 'USD', amount: String(price).replace('$', '') },
      protocols: [{ x402: {} }],
    },
    ...(parameters.length ? { parameters } : {}),
    ...(request
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: request.schema, example: request.example } },
          },
        }
      : {}),
    responses: {
      [response.status]: {
        description: 'Success',
        content: { 'application/json': { schema: response.schema, example: response.example } },
      },
      402: { description: 'Payment Required' },
    },
  };
}

function buildDocument() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [routeKey, operation] of Object.entries(paidOperations)) {
    const [method, path] = routeKey.split(' ');
    const publicPath = VAULT_MOUNT + path.replace('*', '{id}');
    paths[publicPath] = { ...paths[publicPath], [method.toLowerCase()]: describeOperation(routeKey, operation) };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'BitAtlas',
      version: '1.0.0',
      description: 'Zero-knowledge encrypted file storage, paid per request in USDC on Base via x402. No account needed.',
      contact: { email: 'hello@bitatlas.com', url: 'https://bitatlas.com' },
      'x-guidance':
        'Encrypt the file client-side with AES-256-GCM first; the server only stores ciphertext. ' +
        'To store: POST /vault/files/upload-url, PUT the ciphertext to uploadUrl, then POST /vault/files with the ' +
        'returned storageKey and the encryption metadata. That response contains accessToken once only; keep it, ' +
        'because download and renewal need it in the X-Access-Token header. Files expire after 30 days unless ' +
        'renewed. Max file size is 100 MB.',
    },
    paths,
  };
}

// GET /openapi.json — paid endpoints only, for x402 directories and agents
router.get('/', (_req: Request, res: Response, next: NextFunction): void => {
  if (!x402Config.enabled) {
    next();
    return;
  }
  res.json(buildDocument());
});

export default router;
