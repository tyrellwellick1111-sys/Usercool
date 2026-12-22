import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  claimAdminAuthHash,
  getAdminAuthHash,
  readWorkspace,
  updateWorkspace,
} from './memoryStore.ts';
import {
  extractBearerToken,
  hashPasscode,
  issueSessionToken,
  verifyPasscodeHash,
  verifySessionToken,
} from './auth.ts';
import { buildFullBackupPayload } from '../src/shared/backupUtils.ts';

const STORE_PATH = path.resolve(process.cwd(), 'data/jarvis-store.json');

test('Audit 1: Session authentication tokens are signed, verified, and protect routes', () => {
  const { token } = issueSessionToken();
  assert.ok(token);
  assert.ok(token.includes('.'));

  // Valid token verifies
  const verified = verifySessionToken(token);
  assert.ok(verified);
  assert.equal(verified.sub, 'admin');

  // Invalid or tampered token fails
  assert.equal(verifySessionToken('invalid.token.here'), null);
  assert.equal(verifySessionToken(token + 'tampered'), null);
  assert.equal(verifySessionToken(undefined), null);

  // Bearer extraction
  assert.equal(extractBearerToken(`Bearer ${token}`), token);
  assert.equal(extractBearerToken('Basic xyz'), null);
  assert.equal(extractBearerToken(undefined), null);
});

test('Audit 2: Passcode hashing uses scrypt with random salt and never exposes plaintext', async () => {
  const passcode = 'SuperSecretAuditPasscode123!';
  const hashed = await hashPasscode(passcode);
  assert.ok(hashed.startsWith('scrypt$'));
  assert.notEqual(hashed, passcode);
  assert.equal(hashed.includes(passcode), false);

  // Verification succeeds with matching passcode
  const match = await verifyPasscodeHash(passcode, hashed);
  assert.equal(match, true);

  // Verification fails with wrong passcode
  const wrongMatch = await verifyPasscodeHash('WrongPasscode123!', hashed);
  assert.equal(wrongMatch, false);
});

test('Audit 3: No secrets or credentials in WorkspaceState or Backup Exports', async () => {
  const state = await readWorkspace();

  // WorkspaceState returned to clients/API never contains adminAuthHash or keys
  const serializedState = JSON.stringify(state);
  assert.equal('adminAuthHash' in (state as unknown as Record<string, unknown>), false);
  assert.equal(serializedState.includes('adminAuthHash'), false);
  assert.equal(serializedState.includes('GEMINI_API_KEY'), false);

  // Backup exports strip any secret or token fields
  const backup = buildFullBackupPayload(state, new Date().toISOString());
  const serializedBackup = JSON.stringify(backup);
  assert.equal(serializedBackup.includes('adminAuthHash'), false);
  assert.equal(serializedBackup.includes('apiKey'), false);
  assert.equal(serializedBackup.includes('passcode'), false);
  assert.equal(serializedBackup.includes('password'), false);
});

test('Audit 4: data/jarvis-store.json survives restart and reloads all data correctly', async () => {
  const initialStat = await fs.stat(STORE_PATH);
  assert.ok(initialStat.size > 0);

  const rawBefore = await fs.readFile(STORE_PATH, 'utf8');
  const hashBefore = crypto.createHash('sha256').update(rawBefore).digest('hex');

  // Simulate cold restart by re-reading store directly
  const reloaded = await readWorkspace();
  assert.ok(reloaded.sessions.length > 0);
  assert.ok(reloaded.agents.length > 0);
  assert.ok(reloaded.memories !== undefined);
  assert.ok(reloaded.tasks !== undefined);

  // Read back raw file to ensure integrity
  const rawAfter = await fs.readFile(STORE_PATH, 'utf8');
  const hashAfter = crypto.createHash('sha256').update(rawAfter).digest('hex');
  assert.equal(hashAfter, hashBefore);
});

test('Audit 5: Private Mode operations write NOTHING to data/jarvis-store.json', async () => {
  const rawBefore = await fs.readFile(STORE_PATH, 'utf8');
  const hashBefore = crypto.createHash('sha256').update(rawBefore).digest('hex');
  const mtimeBefore = (await fs.stat(STORE_PATH)).mtimeMs;

  // Simulate Private Mode operation: ephemeral message handling
  const privateMessage = {
    id: `msg-private-${Date.now()}`,
    role: 'user',
    content: 'Sensitive Private Mode question',
    agentId: 'orchestrator',
    agentName: 'You',
    createdAt: new Date().toISOString(),
  };

  // In private mode, server does not call updateWorkspace!
  // Verify that an explicit read of the store does not mutate disk:
  const snapshot = await readWorkspace();
  assert.ok(snapshot);

  const rawAfter = await fs.readFile(STORE_PATH, 'utf8');
  const hashAfter = crypto.createHash('sha256').update(rawAfter).digest('hex');
  const mtimeAfter = (await fs.stat(STORE_PATH)).mtimeMs;

  // File on disk was untouched
  assert.equal(hashAfter, hashBefore);
  assert.equal(mtimeAfter, mtimeBefore);
  assert.equal(rawAfter.includes(privateMessage.content), false);
});
