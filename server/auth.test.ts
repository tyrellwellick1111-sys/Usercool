import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLoginLockoutStore,
  extractBearerToken,
  hashPasscode,
  issueSessionToken,
  LOGIN_LOCKOUT_DURATION_MS,
  LOGIN_MAX_FAILED_ATTEMPTS,
  revokeSessionToken,
  validatePasscodeStrength,
  verifyEnvPasscode,
  verifyPasscodeHash,
  verifySessionToken,
} from './auth.ts';

test('validatePasscodeStrength enforces minimum 8 chars and max 128 chars', () => {
  assert.equal(validatePasscodeStrength(12345678).ok, false);
  assert.equal(validatePasscodeStrength('short').ok, false);
  assert.equal(validatePasscodeStrength('x'.repeat(129)).ok, false);
  const valid = validatePasscodeStrength('  jarvis-tab-s9-2026  ');
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value, 'jarvis-tab-s9-2026');
  }
});

test('hashPasscode and verifyPasscodeHash verify matching passcodes using scrypt', () => {
  const hashA = hashPasscode('jarvis-secret-pass-1');
  const hashB = hashPasscode('jarvis-secret-pass-1');

  assert.notEqual(hashA, hashB); // Unique random salt per hash
  assert.equal(hashA.startsWith('scrypt$'), true);
  assert.equal(verifyPasscodeHash('jarvis-secret-pass-1', hashA), true);
  assert.equal(verifyPasscodeHash('wrong-passcode', hashA), false);
  assert.equal(verifyPasscodeHash('jarvis-secret-pass-1', 'invalid-hash-format'), false);
});

test('verifyEnvPasscode performs constant-time equality check', () => {
  assert.equal(verifyEnvPasscode('alpha-beta-123', 'alpha-beta-123'), true);
  assert.equal(verifyEnvPasscode('alpha-beta-124', 'alpha-beta-123'), false);
  assert.equal(verifyEnvPasscode('', 'alpha-beta-123'), false);
});

test('issueSessionToken, verifySessionToken, revokeSessionToken, and extractBearerToken lifecycle', () => {
  const issued = issueSessionToken(60_000);
  assert.equal(issued.token.includes('.'), true);

  const verified = verifySessionToken(issued.token);
  assert.ok(verified);
  assert.equal(verified?.sub, 'admin');

  // Tampered signature must be rejected
  const [payloadPart, sigPart] = issued.token.split('.');
  const flippedChar = sigPart[0] === 'A' ? 'B' : 'A';
  assert.equal(verifySessionToken(`${payloadPart}.${flippedChar}${sigPart.slice(1)}`), null);

  // Extract Bearer header
  assert.equal(extractBearerToken(`Bearer ${issued.token}`), issued.token);
  assert.equal(extractBearerToken(`bearer   ${issued.token}`), issued.token);
  assert.equal(extractBearerToken('Basic abc123'), null);
  assert.equal(extractBearerToken(undefined), null);

  // Revocation invalidates token immediately
  revokeSessionToken(issued.token);
  assert.equal(verifySessionToken(issued.token), null);

  // Already-expired token is rejected
  const expired = issueSessionToken(-1000);
  assert.equal(verifySessionToken(expired.token), null);
});

test('createLoginLockoutStore blocks login for 15 minutes after 5 wrong attempts and resets after expiry or success', () => {
  assert.equal(LOGIN_MAX_FAILED_ATTEMPTS, 5);
  assert.equal(LOGIN_LOCKOUT_DURATION_MS, 15 * 60 * 1000);

  const store = createLoginLockoutStore();
  const baseMs = Date.parse('2026-12-25T10:00:00.000Z');

  // Attempts 1 to 4 do not lock yet, counting down remaining attempts
  for (let i = 1; i <= 4; i++) {
    const status = store.recordFailure('client-a', baseMs + i * 1000);
    assert.equal(status.locked, false);
    assert.equal(status.failedAttempts, i);
    assert.equal(status.remainingAttempts, 5 - i);
    assert.equal(status.retryAfterSec, 0);
  }

  // Successful login resets counter before reaching lockout
  store.recordSuccess('client-a');
  assert.equal(store.getStatus('client-a', baseMs + 5000).failedAttempts, 0);
  assert.equal(store.getStatus('client-a', baseMs + 5000).remainingAttempts, 5);

  // 5 consecutive wrong attempts lock for 15 minutes (900s)
  let lockStatus = store.getStatus('client-b', baseMs);
  for (let i = 1; i <= 5; i++) {
    lockStatus = store.recordFailure('client-b', baseMs);
  }
  assert.equal(lockStatus.locked, true);
  assert.equal(lockStatus.remainingAttempts, 0);
  assert.equal(lockStatus.retryAfterSec, 900);
  assert.ok(lockStatus.lockedUntil);

  // During lockout, another attempt does not extend the deadline and remains locked
  const midLock = store.recordFailure('client-b', baseMs + 5 * 60 * 1000);
  assert.equal(midLock.locked, true);
  assert.equal(midLock.retryAfterSec, 600);
  assert.equal(midLock.lockedUntil, lockStatus.lockedUntil);

  // Other client IPs remain unaffected
  assert.equal(store.getStatus('client-c', baseMs + 60_000).locked, false);

  // After 15 minutes, lockout lifts cleanly and counter resets
  const afterExpiry = store.getStatus('client-b', baseMs + LOGIN_LOCKOUT_DURATION_MS);
  assert.equal(afterExpiry.locked, false);
  assert.equal(afterExpiry.failedAttempts, 0);
  assert.equal(afterExpiry.remainingAttempts, 5);
  assert.equal(store.size(), 0);
});
