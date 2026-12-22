import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBearerToken,
  hashPasscode,
  issueSessionToken,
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
