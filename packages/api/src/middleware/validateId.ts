import { NextFunction, Request, Response, Router } from 'express';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** base64url, up to the length of the shares.id column. */
const SHARE_ID = /^[A-Za-z0-9_-]{1,32}$/;

/** Answer 404 for a malformed id in the URL, so it never reaches the database. */
export function validateIds(router: Router, notFound: string): void {
  const check = (pattern: RegExp, error: string) =>
    (_req: Request, res: Response, next: NextFunction, id: string): void => {
      if (pattern.test(id)) next();
      else res.status(404).json({ error });
    };

  router.param('id', check(UUID, notFound));
  router.param('shareId', check(SHARE_ID, 'This share link does not exist'));
}
