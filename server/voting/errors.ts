/**
 * Service-level error carrying an HTTP status and a contract error code.
 * Kept free of Next.js imports so domain logic stays unit-testable.
 */
import type { ApiErrorCode } from '@/shared/contracts';

export class ServiceError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: ApiErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ServiceError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Extracts a Postgres SQLSTATE code from a driver error, if any. */
export function pgErrorCode(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}
