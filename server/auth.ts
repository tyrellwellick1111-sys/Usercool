import crypto from 'node:crypto';

const DEFAULT_TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_REVOKED_TOKENS = 500;

// Keep session signing key in memory if SESSION_SECRET is unset (never persisted to disk)
const fallbackSigningKey = crypto.randomBytes(32);

function getSigningKey(): Buffer | string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  return envSecret && envSecret.length >= 16 ? envSecret : fallbackSigningKey;
}

const revokedTokens = new Map<string, number>();

function pruneRevokedTokens(now: number): void {
  for (const [jti, exp] of revokedTokens.entries()) {
    if (exp <= now) {
      revokedTokens.delete(jti);
    }
  }
  if (revokedTokens.size > MAX_REVOKED_TOKENS) {
    const excess = revokedTokens.size - MAX_REVOKED_TOKENS;
    let removed = 0;
    for (const key of revokedTokens.keys()) {
      revokedTokens.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

export function getClientIpKey(rawIp: unknown): string {
  if (typeof rawIp !== 'string') return 'local';
  const trimmed = rawIp.trim();
  if (!trimmed) return 'local';
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

const WEAK_SECRET_SUBSTRINGS = new Set([
  'my_admin_passcode',
  'my_session_secret',
  'changeme',
  'change-me',
  'password',
  'password123',
  'password12345678',
  'admin123456789012',
  '1234567890123456',
  '0000000000000000',
  'secret',
  'session_secret',
  'default',
  'jarvis',
]);

export function isWeakSecretValue(value: string, minLength: number): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length < minLength) return true;
  if (WEAK_SECRET_SUBSTRINGS.has(trimmed.toLowerCase())) return true;
  // Reject repeated single-character or ultra-low-entropy values
  const uniqueChars = new Set(trimmed).size;
  if (uniqueChars < 6) return true;
  return false;
}

export function assertProductionSecrets(
  env: NodeJS.ProcessEnv = process.env
): { ok: true } | { ok: false; errors: string[] } {
  if (env.NODE_ENV !== 'production') {
    return { ok: true };
  }
  const errors: string[] = [];
  const rawPasscode = env.ADMIN_PASSCODE?.trim() ?? '';
  if (!rawPasscode || rawPasscode === 'MY_ADMIN_PASSCODE') {
    errors.push('ADMIN_PASSCODE is missing or left as a placeholder in production.');
  } else if (rawPasscode.length > 128) {
    errors.push('ADMIN_PASSCODE exceeds maximum length (128 characters).');
  } else if (isWeakSecretValue(rawPasscode, 16)) {
    errors.push(
      'ADMIN_PASSCODE is weak in production (must be at least 16 non-trivial characters).'
    );
  }

  const rawSessionSecret = env.SESSION_SECRET?.trim() ?? '';
  if (!rawSessionSecret || rawSessionSecret === 'MY_SESSION_SECRET') {
    errors.push('SESSION_SECRET is missing or left as a placeholder in production.');
  } else if (isWeakSecretValue(rawSessionSecret, 32)) {
    errors.push(
      'SESSION_SECRET is weak in production (must be at least 32 high-entropy characters).'
    );
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

export function getConfiguredEnvPasscode(): string {
  const raw = process.env.ADMIN_PASSCODE?.trim() ?? '';
  if (!raw || raw === 'MY_ADMIN_PASSCODE') {
    return '';
  }
  return raw;
}

export function validatePasscodeStrength(
  passcode: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof passcode !== 'string') {
    return { ok: false, error: 'Passcode must be a string.' };
  }
  const trimmed = passcode.trim();
  if (trimmed.length < 8) {
    return { ok: false, error: 'Passcode must be at least 8 characters.' };
  }
  if (trimmed.length > 128) {
    return { ok: false, error: 'Passcode must be 128 characters or fewer.' };
  }
  return { ok: true, value: trimmed };
}

export function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPasscodeHash(passcode: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  try {
    const expected = Buffer.from(expectedHex, 'hex');
    const actual = crypto.scryptSync(passcode, salt, 64);
    if (expected.length !== actual.length) {
      return false;
    }
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function verifyEnvPasscode(candidate: string, envPasscode: string): boolean {
  if (!candidate || !envPasscode) {
    return false;
  }
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(envPasscode).digest();
  return crypto.timingSafeEqual(a, b);
}

interface SessionTokenPayload {
  sub: 'admin';
  jti: string;
  iat: number;
  exp: number;
}

export function issueSessionToken(ttlMs = DEFAULT_TOKEN_TTL_MS): {
  token: string;
  expiresAt: string;
} {
  const now = Date.now();
  const payload: SessionTokenPayload = {
    sub: 'admin',
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded)
    .digest('base64url');

  return {
    token: `${encoded}.${sig}`,
    expiresAt: new Date(payload.exp).toISOString(),
  };
}

export function verifySessionToken(
  token: string | null | undefined
): SessionTokenPayload | null {
  if (!token || typeof token !== 'string') {
    return null;
  }
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) {
    return null;
  }
  const encoded = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!encoded || !providedSig) {
    return null;
  }

  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded)
    .digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as Partial<SessionTokenPayload>;
    if (
      parsed.sub !== 'admin' ||
      typeof parsed.jti !== 'string' ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.iat !== 'number'
    ) {
      return null;
    }
    const now = Date.now();
    if (parsed.exp <= now) {
      return null;
    }
    pruneRevokedTokens(now);
    if (revokedTokens.has(parsed.jti)) {
      return null;
    }
    return parsed as SessionTokenPayload;
  } catch {
    return null;
  }
}

export function revokeSessionToken(token: string | null | undefined): void {
  const payload = verifySessionToken(token);
  if (!payload) return;
  pruneRevokedTokens(Date.now());
  revokedTokens.set(payload.jti, payload.exp);
}

export function extractBearerToken(authHeader: unknown): string | null {
  if (typeof authHeader !== 'string') return null;
  const match = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(
    authHeader.trim()
  );
  return match ? match[1] : null;
}

export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes
const MAX_LOCKOUT_ENTRIES = 1000;

export interface LoginLockoutStatus {
  locked: boolean;
  failedAttempts: number;
  remainingAttempts: number;
  retryAfterSec: number;
  lockedUntil: string | null;
}

interface LoginLockoutEntry {
  failedAttempts: number;
  lockedUntilMs: number | null;
  lastAttemptMs: number;
}

export function createLoginLockoutStore(options?: {
  maxAttempts?: number;
  lockoutDurationMs?: number;
  maxEntries?: number;
}) {
  const maxAttempts = options?.maxAttempts ?? LOGIN_MAX_FAILED_ATTEMPTS;
  const lockoutDurationMs = options?.lockoutDurationMs ?? LOGIN_LOCKOUT_DURATION_MS;
  const maxEntries = options?.maxEntries ?? MAX_LOCKOUT_ENTRIES;
  const entries = new Map<string, LoginLockoutEntry>();

  const prune = (now: number) => {
    for (const [key, entry] of entries.entries()) {
      const lockExpired = entry.lockedUntilMs !== null && now >= entry.lockedUntilMs;
      const staleFailures =
        entry.lockedUntilMs === null && now - entry.lastAttemptMs >= lockoutDurationMs;
      if (lockExpired || staleFailures) {
        entries.delete(key);
      }
    }
    if (entries.size >= maxEntries) {
      const excess = entries.size - maxEntries + 1;
      let removed = 0;
      for (const key of entries.keys()) {
        entries.delete(key);
        removed += 1;
        if (removed >= excess) break;
      }
    }
  };

  const toStatus = (entry: LoginLockoutEntry | undefined, now: number): LoginLockoutStatus => {
    if (!entry) {
      return {
        locked: false,
        failedAttempts: 0,
        remainingAttempts: maxAttempts,
        retryAfterSec: 0,
        lockedUntil: null,
      };
    }
    if (entry.lockedUntilMs !== null) {
      if (now >= entry.lockedUntilMs) {
        return {
          locked: false,
          failedAttempts: 0,
          remainingAttempts: maxAttempts,
          retryAfterSec: 0,
          lockedUntil: null,
        };
      }
      return {
        locked: true,
        failedAttempts: entry.failedAttempts,
        remainingAttempts: 0,
        retryAfterSec: Math.max(1, Math.ceil((entry.lockedUntilMs - now) / 1000)),
        lockedUntil: new Date(entry.lockedUntilMs).toISOString(),
      };
    }
    if (now - entry.lastAttemptMs >= lockoutDurationMs) {
      return {
        locked: false,
        failedAttempts: 0,
        remainingAttempts: maxAttempts,
        retryAfterSec: 0,
        lockedUntil: null,
      };
    }
    return {
      locked: false,
      failedAttempts: entry.failedAttempts,
      remainingAttempts: Math.max(0, maxAttempts - entry.failedAttempts),
      retryAfterSec: 0,
      lockedUntil: null,
    };
  };

  return {
    getStatus(key: string, now = Date.now()): LoginLockoutStatus {
      const entry = entries.get(key);
      const status = toStatus(entry, now);
      if (entry && status.failedAttempts === 0 && !status.locked) {
        entries.delete(key);
      }
      return status;
    },

    recordFailure(key: string, now = Date.now()): LoginLockoutStatus {
      const current = entries.get(key);
      if (current?.lockedUntilMs !== null && current && now < current.lockedUntilMs) {
        return toStatus(current, now);
      }
      if (entries.size >= maxEntries) {
        prune(now);
      }
      const isExpiredOrStale =
        !current ||
        (current.lockedUntilMs !== null && now >= current.lockedUntilMs) ||
        (current.lockedUntilMs === null && now - current.lastAttemptMs >= lockoutDurationMs);
      const nextAttempts = isExpiredOrStale ? 1 : current.failedAttempts + 1;
      const lockedUntilMs = nextAttempts >= maxAttempts ? now + lockoutDurationMs : null;
      const nextEntry: LoginLockoutEntry = {
        failedAttempts: nextAttempts,
        lockedUntilMs,
        lastAttemptMs: now,
      };
      entries.set(key, nextEntry);
      return toStatus(nextEntry, now);
    },

    recordSuccess(key: string): void {
      entries.delete(key);
    },

    size(): number {
      return entries.size;
    },
  };
}
