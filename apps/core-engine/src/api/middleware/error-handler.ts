import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  let statusCode = 500;
  let code = 'INTERNAL_SERVER_ERROR';
  let message = 'An unexpected internal error occurred';

  if (err instanceof AppError) {
    statusCode = err.statusCode;
    code = err.code;
    message = err.message;
  } else if (err instanceof ZodError) {
    statusCode = 400;
    code = 'VALIDATION_ERROR';
    message = 'Request validation failed';
  } else if (
    err instanceof SyntaxError &&
    typeof (err as SyntaxError & { status?: number }).status === 'number' &&
    (err as SyntaxError & { status?: number }).status === 400 &&
    'body' in err
  ) {
    statusCode = 400;
    code = 'INVALID_JSON';
    message = 'Malformed JSON request body';
  } else if (err && typeof err === 'object') {
    const candidate = err as { status?: number; statusCode?: number; code?: string; message?: string };
    const candidateStatus = candidate.statusCode ?? candidate.status;
    if (typeof candidateStatus === 'number' && candidateStatus >= 400 && candidateStatus < 600) {
      statusCode = candidateStatus;
      code = typeof candidate.code === 'string'
        ? candidate.code
        : statusCode >= 500
          ? 'INTERNAL_SERVER_ERROR'
          : 'REQUEST_ERROR';
      if (statusCode < 500 && typeof candidate.message === 'string' && candidate.message.trim()) {
        message = candidate.message;
      }
    }
  }

  console.error(
    JSON.stringify({
      level: 'error',
      component: 'ExpressErrorHandler',
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode,
      code,
      message: err instanceof Error ? err.message : String(err),
      timestamp: new Date().toISOString(),
    })
  );

  if (res.headersSent) {
    return;
  }

  res.status(statusCode).json({
    success: false,
    error: {
      status: statusCode,
      code,
      message,
    },
  });
}
