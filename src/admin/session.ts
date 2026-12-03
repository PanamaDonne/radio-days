import { randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const CSRF_TTL_MS = 10 * 60 * 1000;

export type Session = {
  id: string;
  login: string;
  csrf: string;
  expiresAt: number;
};

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function tokensMatch(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (header === undefined) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return null;
}

export function sessionCookie(id: string): string {
  return `radio_days_session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`;
}

export function clearSessionCookie(): string {
  return "radio_days_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0";
}

export function csrfCookie(token: string): string {
  return `radio_days_csrf=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${CSRF_TTL_MS / 1000}`;
}
