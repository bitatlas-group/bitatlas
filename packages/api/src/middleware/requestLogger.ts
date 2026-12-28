import pinoHttp from 'pino-http';
import { logger } from '../services/logger';
import { config } from '../config';

// Matched by name, so a new credential header is covered without editing this file
const CREDENTIAL_HEADER = /authorization|cookie|token|secret|signature|payment|key/i;

function redactHeaders(headers: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name, CREDENTIAL_HEADER.test(name) ? '***' : value]),
  );
}

export const requestLogger = pinoHttp({
  logger,
  // Custom serializers for security
  serializers: {
    req: (req) => ({
      method: req.method,
      url: req.url,
      remoteAddress: req.remoteAddress,
      headers: redactHeaders(req.headers),
    }),
    res: (res) => ({
      statusCode: res.statusCode,
    }),
  },
  // Don't log full bodies in production for storage efficiency
  customProps: (req) => ({
    userId: (req as any).user?.id,
  }),
  // Auto-generate trace IDs for cross-request tracking
  genReqId: (req) => req.headers['x-request-id'] || req.id,
  quietReqLogger: config.NODE_ENV === 'production',
});
