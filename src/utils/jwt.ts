import jwt from 'jsonwebtoken';

export type SessionType = 'admin' | 'client';

export function signSession<T extends object>(
  payload: T,
  secret: string,
  expiresInSeconds: number,
  type: SessionType
): string {
  return jwt.sign({ ...payload, type }, secret, { expiresIn: expiresInSeconds });
}

export function verifySession<T>(token: string, secret: string, expectedType: SessionType): T | null {
  try {
    const decoded = jwt.verify(token, secret) as T & { type?: SessionType };
    if (decoded.type !== expectedType) return null;
    return decoded;
  } catch {
    return null;
  }
}
