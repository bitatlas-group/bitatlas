import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { extractDiscoveryInfo, validateDiscoveryExtension } from '@x402/extensions/bazaar';

vi.hoisted(() => {
  process.env.X402_ENABLED = 'true';
  process.env.X402_NETWORK = 'base';
  process.env.X402_WALLET_ADDRESS = '0x000000000000000000000000000000000000dEaD';
  process.env.X402_FACILITATOR_URL = 'https://facilitator.test';
});

vi.mock('../middleware/rateLimit', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { generalRateLimit: pass, authRateLimit: pass, preloginRateLimit: pass, uploadRateLimit: pass, shareResolveRateLimit: pass };
});

vi.mock('../db/client', () => ({
  prisma: { file: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() } },
}));

vi.mock('../services/redis', () => ({ redis: {} }));

vi.mock('../services/storage', () => ({
  generateUploadUrl: vi.fn(),
  generateDownloadUrl: vi.fn(),
  deleteObject: vi.fn(),
}));

import app from '../app';
import { prisma } from '../db/client';
import { generateDownloadUrl, generateUploadUrl } from '../services/storage';
import { initX402Middleware } from '../middleware/x402Payment';
import { createUploadUrl, getDownloadUrl, registerFile, renewFile } from '../config/x402Discovery';
import { mockFile } from './helpers';

const FILE_ID = mockFile.id;
const settled: any[] = [];

const listed = [
  { method: 'post', path: '/vault/files/upload-url', url: '/vault/files/upload-url', operation: createUploadUrl },
  { method: 'post', path: '/vault/files', url: '/vault/files', operation: registerFile },
  { method: 'get', path: `/vault/files/${FILE_ID}/download-url`, url: '/vault/files/:id/download-url', operation: getDownloadUrl },
  { method: 'post', path: `/vault/files/${FILE_ID}/renew`, url: '/vault/files/:id/renew', operation: renewFile },
] as const;

const call = (method: 'get' | 'post', path: string) =>
  request(app)[method](path).set('Host', 'api.bitatlas.com').set('X-Forwarded-Proto', 'https');

const decode = (header: string) => JSON.parse(Buffer.from(header, 'base64').toString());

/** Pay the way a real client does: echo the 402's resource and extensions back. */
async function pay(method: 'get' | 'post', path: string, body?: object) {
  const quote = decode((await call(method, path)).headers['payment-required']);
  const payload = {
    x402Version: 2,
    resource: quote.resource,
    accepted: quote.accepts[0],
    payload: { signature: '0x', authorization: {} },
    extensions: quote.extensions,
  };
  const paid = call(method, path)
    .set('Payment-Signature', Buffer.from(JSON.stringify(payload)).toString('base64'))
    .set('X-Access-Token', 'token');
  return body ? paid.send(body) : paid;
}

beforeAll(async () => {
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(url);
    if (pathname === '/supported') {
      return Response.json({
        kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:8453' }],
        extensions: ['bazaar'],
        signers: {},
      });
    }
    if (pathname === '/verify') return Response.json({ isValid: true, payer: '0x1' });
    settled.push(JSON.parse(init!.body as string));
    return Response.json({ success: true, transaction: '0x1', network: 'eip155:8453', payer: '0x1' });
  });
  await initX402Middleware();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  settled.length = 0;
  const file = { ...mockFile, userId: null, expiresAt: new Date(), accessToken: 'token' };
  vi.mocked(prisma.file.create).mockResolvedValue(file as any);
  vi.mocked(prisma.file.findFirst).mockResolvedValue(file as any);
  vi.mocked(prisma.file.update).mockResolvedValue({ id: file.id, expiresAt: file.expiresAt } as any);
  vi.mocked(generateUploadUrl).mockResolvedValue('https://s3.test/put');
  vi.mocked(generateDownloadUrl).mockResolvedValue('https://s3.test/get');
});

describe('x402 discovery metadata', () => {
  it.each(listed)('$method $url returns a valid declaration in its 402', async ({ method, path }) => {
    const res = await call(method, path);
    expect(res.status).toBe(402);
    const { extensions } = decode(res.headers['payment-required']);
    expect(validateDiscoveryExtension(extensions.bazaar)).toEqual({ valid: true });
    expect(extensions.bazaar.info.input.method).toBe(method.toUpperCase());
  });

  it.each(listed)('$method $url accepts its advertised example and is cataloged at its public URL', async ({ method, path, url, operation }) => {
    const res = await pay(method, path, operation.request?.example);
    expect(res.status).toBe(operation.response.status);
    for (const key of Object.keys(operation.response.example)) expect(res.body).toHaveProperty(key);

    expect(settled).toHaveLength(1);
    const { paymentPayload, paymentRequirements } = settled[0];
    expect(extractDiscoveryInfo(paymentPayload, paymentRequirements)?.resourceUrl).toBe(`https://api.bitatlas.com${url}`);
  });

  // nginx drops upstream responses whose headers exceed proxy_buffer_size (4 KB by default)
  it.each(listed)('$method $url keeps its 402 headers under 4 KB', async ({ method, path }) => {
    const res = await call(method, path);
    const size = Object.entries(res.headers).reduce((n, [k, v]) => n + `${k}: ${v}\r\n`.length, 0);
    expect(size).toBeLessThan(3800);
  });

  it('charges for GET /vault/files but does not advertise it', async () => {
    const res = await call('get', '/vault/files');
    expect(res.status).toBe(402);
    expect(decode(res.headers['payment-required']).extensions?.bazaar).toBeUndefined();
  });
});

describe('GET /openapi.json', () => {
  it('lists the paid endpoints with prices that match the live 402', async () => {
    const { status, body } = await call('get', '/openapi.json');
    expect(status).toBe(200);
    const operations = listed.map(({ method, url }) => body.paths[url.replace(':id', '{id}')][method]);
    expect(Object.values(body.paths).flatMap((p) => Object.keys(p as object))).toHaveLength(listed.length);

    for (const [i, { method, path }] of listed.entries()) {
      const { amount } = decode((await call(method, path)).headers['payment-required']).accepts[0];
      expect(Number(operations[i]['x-payment-info'].price.amount) * 1e6).toBeCloseTo(Number(amount));
    }
  });
});
