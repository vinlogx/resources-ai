/** The request itself is invalid (400). */
export class BadRequestError extends Error {
  readonly status = 400;
}

/** A task or provider isn't set up on this server (503). */
export class NotConfiguredError extends Error {
  readonly status = 503;
}

/** The upstream AI provider failed, timed out or returned nothing (502). */
export class ProviderError extends Error {
  readonly status = 502;
  constructor(
    readonly provider: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(`${provider}: ${message}`, options);
  }
}
