import { IntegrationErrorCode } from './greythr.types';

/**
 * A failure with a machine-readable code the frontend can map to friendly copy.
 * Carries no secrets — safe to serialize into an HTTP response body.
 */
export class IntegrationError extends Error {
  constructor(
    public readonly code: IntegrationErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'IntegrationError';
  }
}
