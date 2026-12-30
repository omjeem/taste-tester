export type SandboxErrorCode =
  /** A safety check stopped the request before anything was sent. */
  | 'refused'
  /** The Sprite did not answer or could not be woken up. */
  | 'unavailable'
  /** The Sprite could not be proven clean. */
  | 'not_clean'
  /** The Sprite was set up by another version of our scripts. */
  | 'needs_preparing'
  /** The package could not be cut off from the Sprite's own controls, so it was not run. */
  | 'not_contained'
  /** The provider answered with an error. */
  | 'api';

export class SandboxError extends Error {
  readonly code: SandboxErrorCode;

  constructor(code: SandboxErrorCode, message: string) {
    super(message);
    this.name = 'SandboxError';
    this.code = code;
  }
}
