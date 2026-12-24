import type { NextFunction, Request as ExpressRequest, Response } from 'express';
import { ZodError, type ZodSchema } from 'zod';

declare global {
  namespace Express {
    interface Request {
      validated?: Record<string, unknown>;
    }
  }
}

/**
 * Express middleware that validates a request source (body, query, or params)
 * against a zod schema. On failure it returns a structured 400 response with
 * field-level issue details. On success it attaches the parsed value to
 * `req.validated[source]` and calls next().
 */
export function validate<T>(
  source: 'body' | 'query' | 'params',
  schema: ZodSchema<T>,
): (req: ExpressRequest, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      const error = result.error as ZodError;
      const issues = error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      return res.status(400).json({
        error: 'Invalid request.',
        source,
        issues,
      });
    }
    if (!req.validated) req.validated = {};
    req.validated[source] = result.data;
    next();
  };
}
