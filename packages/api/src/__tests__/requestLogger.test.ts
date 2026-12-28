import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const lines = vi.hoisted(() => [] as string[]);

vi.mock('../services/logger', async () => {
  const { default: pino } = await import('pino');
  return { logger: pino({}, { write: (line: string) => void lines.push(line) }) };
});

import { requestLogger } from '../middleware/requestLogger';

const app = express();
app.use(requestLogger);
app.get('/', (_req, res) => {
  res.json({ ok: true });
});

describe('requestLogger', () => {
  it('keeps credentials out of the logs', async () => {
    const credentials = {
      Authorization: 'Bearer LEAK-1',
      Cookie: 'refresh=LEAK-2',
      'X-Access-Token': 'LEAK-3',
      'X-Cleanup-Secret': 'LEAK-4',
      'Payment-Signature': 'LEAK-5',
      'X-Payment-Signature': 'LEAK-6',
      'X-Payment': 'LEAK-7',
    };
    await request(app).get('/').set(credentials).set('User-Agent', 'test-agent');

    const output = lines.join('');
    expect(output).not.toContain('LEAK');

    const { headers } = JSON.parse(lines.find((line) => line.includes('request completed'))!).req;
    for (const name of Object.keys(credentials)) expect(headers[name.toLowerCase()]).toBe('***');
    expect(headers['user-agent']).toBe('test-agent');
  });
});
