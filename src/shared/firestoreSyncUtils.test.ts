import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCloudBackupPayload,
  canSyncToCloud,
  FIRESTORE_MAX_TAGS,
  mergeCloudAndLocalWorkspace,
  sanitizeDocId,
  sanitizeMemoryForCloud,
  sanitizeNoteForCloud,
  sanitizeSessionForCloud,
  sanitizeSettingsForCloud,
  sanitizeTaskForCloud,
  stripSecretsDeep,
} from './firestoreSyncUtils.ts';
import { DEFAULT_VOICE_SETTINGS } from './voiceUtils.ts';
import type { WorkspaceState } from './types.ts';

function makeLocalWorkspace(): WorkspaceState {
  const nowIso = new Date().toISOString();
  return {
    activeSessionId: 'session-1',
    sessions: [
      {
        id: 'session-1',
        title: 'Local Chat',
        activeAgentId: 'auto',
        messages: [
          {
            id: 'm1',
            role: 'user',
            content: 'Hello Jarvis',
            agentId: 'orchestrator',
            agentName: 'Jarvis Core',
            createdAt: nowIso,
            attachmentName: 'notes.pdf',
          },
        ],
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ],
    memories: [
      {
        id: 'mem-local-1',
        title: 'Local fact',
        content: 'Existing local memory kept on migration',
        tier: 'core',
        category: 'fact',
        tags: ['local'],
        importance: 5,
        pinned: true,
        accessCount: 3,
        sourceAgent: 'user',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ],
    tasks: [],
    notes: [],
    agents: [],
    pendingActions: [],
    agentRuns: [],
    routines: [],
    automationRuns: [],
    securitySettings: {
      requireExternalApproval: true,
      requireMemoryApproval: false,
      allowWebGrounding: true,
      liteMode: true,
    },
    voiceSettings: { ...DEFAULT_VOICE_SETTINGS },
    lastBackupAt: null,
  };
}

test('canSyncToCloud strictly blocks Private Mode and unverified or signed-out users', () => {
  assert.equal(
    canSyncToCloud({ privateMode: true, userUid: 'uid-1', emailVerified: true }),
    false
  );
  assert.equal(
    canSyncToCloud({ privateMode: false, userUid: null, emailVerified: true }),
    false
  );
  assert.equal(
    canSyncToCloud({ privateMode: false, userUid: 'uid-1', emailVerified: false }),
    false
  );
  assert.equal(
    canSyncToCloud({ privateMode: false, userUid: 'uid-1', emailVerified: true }),
    true
  );
});

test('Firestore sanitizers strip secrets, enforce blueprint size bounds, and harden doc IDs', () => {
  assert.equal(sanitizeDocId('bad$id/with spaces!!'), 'bad-id-with-spaces-');
  assert.equal(sanitizeDocId('a'.repeat(200)).length, 128);

  const stripped = stripSecretsDeep({
    ok: true,
    apiKey: 'AIzaSyFake1234567890',
    groqApiKey: 'gsk_secret',
    adminAuthHash: 'scrypt$hash',
    nested: { sessionToken: 'tok', keep: 'yes' },
  });
  assert.equal('apiKey' in stripped, false);
  assert.equal('groqApiKey' in stripped, false);
  assert.equal('adminAuthHash' in stripped, false);
  assert.equal('sessionToken' in (stripped.nested as Record<string, unknown>), false);
  assert.equal((stripped.nested as Record<string, unknown>).keep, 'yes');

  const nowIso = new Date().toISOString();
  const mem = sanitizeMemoryForCloud(
    {
      id: 'mem/1',
      title: 'T'.repeat(300),
      content: 'C'.repeat(9000),
      tier: 'core',
      category: 'fact',
      tags: Array.from({ length: 30 }, (_, i) => `tag-${i}`),
      importance: 5,
      pinned: true,
      accessCount: 1,
      sourceAgent: 'user',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    'user-123'
  );
  assert.equal(mem.id, 'mem-1');
  assert.equal(mem.data.title.length, 200);
  assert.equal(mem.data.content.length, 8000);
  assert.equal(mem.data.tags.length, FIRESTORE_MAX_TAGS);

  const task = sanitizeTaskForCloud(
    {
      id: 'task 1',
      title: 'Task',
      notes: 'N'.repeat(5000),
      priority: 'high',
      status: 'pending',
      dueLabel: 'Today',
      agentId: 'user',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    'user-123'
  );
  assert.equal(task.data.notes.length, 4000);

  const note = sanitizeNoteForCloud(
    {
      id: 'note 1',
      title: 'Note',
      content: 'X'.repeat(25000),
      tags: ['a'],
      sourceAgent: 'user',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    'user-123'
  );
  assert.equal(note.data.content.length, 20000);

  const ws = makeLocalWorkspace();
  const session = sanitizeSessionForCloud(ws.sessions[0], 'user-123');
  assert.equal(session.data.ownerId, 'user-123');
  assert.equal(session.data.messages.length, 1);

  const settings = sanitizeSettingsForCloud(ws, 'user-123');
  assert.equal(settings.ownerId, 'user-123');
  assert.equal(settings.securitySettings.liteMode, true);
  assert.equal(JSON.stringify(settings).includes('apiKey'), false);
});

test('mergeCloudAndLocalWorkspace and buildCloudBackupPayload preserve existing local and cloud data', () => {
  const local = makeLocalWorkspace();
  const olderIso = new Date(Date.now() - 60_000).toISOString();
  const newerIso = new Date(Date.now() + 60_000).toISOString();

  const merged = mergeCloudAndLocalWorkspace(local, {
    memories: [
      {
        id: 'mem-cloud-only',
        title: 'Cloud fact',
        content: 'Recovered after Cloud Run restart',
        tier: 'core',
        category: 'project',
        tags: ['cloud'],
        importance: 4,
        pinned: false,
        accessCount: 1,
        sourceAgent: 'user',
        createdAt: olderIso,
        updatedAt: olderIso,
      },
      {
        ...local.memories[0],
        content: 'Newer version from cloud',
        updatedAt: newerIso,
      },
    ],
    tasks: [],
    notes: [],
    routines: [],
    sessions: [],
    settings: { lastBackupAt: newerIso },
  });

  assert.equal(merged.memories.length, 2);
  assert.equal(
    merged.memories.find((m) => m.id === 'mem-local-1')?.content,
    'Newer version from cloud'
  );
  assert.equal(merged.lastBackupAt, newerIso);

  const backup = buildCloudBackupPayload(local, {
    memories: [
      {
        id: 'mem-cloud-only',
        title: 'Cloud fact',
        content: 'Recovered after Cloud Run restart',
        tier: 'core',
        category: 'project',
        tags: ['cloud'],
        importance: 4,
        pinned: false,
        accessCount: 1,
        sourceAgent: 'user',
        createdAt: olderIso,
        updatedAt: olderIso,
      },
    ],
    tasks: [],
    notes: [],
    routines: [],
    sessions: [],
    settings: null,
  });
  assert.equal(backup.data.memories.length, 2);
});
