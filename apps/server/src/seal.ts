import { createHash } from 'node:crypto';
import { EncryptJWT, jwtDecrypt } from 'jose';

/** Encrypts small values for cookies. A visitor can neither read nor change them. */
export type Sealer = {
  seal(value: Record<string, unknown>, purpose: string, seconds: number): Promise<string>;
  /** Null when the value is missing, was changed, is too old or was made for something else. */
  open<T>(sealed: string | undefined, purpose: string): Promise<T | null>;
};

export function createSealer(password: string): Sealer {
  const key = createHash('sha256').update(password).digest();
  return {
    seal: (value, purpose, seconds) =>
      new EncryptJWT({ value })
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setSubject(purpose)
        .setExpirationTime(Math.floor(Date.now() / 1000) + seconds)
        .encrypt(key),
    async open<T>(sealed: string | undefined, purpose: string) {
      if (!sealed) return null;
      try {
        const { payload } = await jwtDecrypt(sealed, key, { subject: purpose });
        return payload.value as T;
      } catch {
        return null;
      }
    },
  };
}
