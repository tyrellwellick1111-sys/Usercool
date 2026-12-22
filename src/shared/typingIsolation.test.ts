import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { sanitizeWorkspaceAttachmentData } from '../../server/memoryStore.ts';
import { DEFAULT_AGENTS } from './agents.ts';
import type { FileAttachment, WorkspaceState } from './types.ts';
import {
  canRenderImageThumbnail,
  MAX_IMAGE_THUMBNAIL_BYTES,
  sanitizePersistedUploadedFileRef,
  stripHeavyAttachmentState,
} from './uploadUtils.ts';

test('stripHeavyAttachmentState drops base64, full text, and data URLs while keeping lightweight metadata', () => {
  const bloatedPdf = {
    name: 'manual-60mb.pdf',
    mimeType: 'application/pdf',
    kind: 'pdf',
    sizeBytes: 60 * 1024 * 1024,
    uploadId: 'upl-123',
    fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/abc123',
    geminiFileName: 'files/abc123',
    uploadedAt: '2026-12-18T10:00:00.000Z',
    expiresAt: '2026-12-20T10:00:00.000Z',
    storageMode: 'files_api',
    dataBase64: 'JVBERi0xLjQK' + 'A'.repeat(1000),
    textContent: 'Very long extracted PDF text...',
    thumbnailUrl: 'data:image/png;base64,iVBORw0KGgo=',
  } as FileAttachment;

  const slim = stripHeavyAttachmentState(bloatedPdf);
  assert.ok(slim);
  assert.equal(slim.name, 'manual-60mb.pdf');
  assert.equal(slim.sizeBytes, 60 * 1024 * 1024);
  assert.equal(slim.kind, 'pdf');
  assert.equal(slim.mimeType, 'application/pdf');
  assert.equal(slim.uploadId, 'upl-123');
  assert.equal(
    slim.fileUri,
    'https://generativelanguage.googleapis.com/v1beta/files/abc123'
  );
  assert.equal('dataBase64' in slim, false);
  assert.equal('textContent' in slim, false);
  assert.equal(slim.thumbnailUrl, undefined);
});

test('canRenderImageThumbnail allows only images under 2 MB with non-data URLs', () => {
  assert.equal(MAX_IMAGE_THUMBNAIL_BYTES, 2 * 1024 * 1024);

  // Small image < 2 MB with blob URL -> allowed
  assert.equal(
    canRenderImageThumbnail({
      kind: 'image',
      sizeBytes: 512 * 1024,
      thumbnailUrl: 'blob:http://localhost:3000/1234-5678',
    }),
    true
  );

  // Image >= 2 MB -> rejected
  assert.equal(
    canRenderImageThumbnail({
      kind: 'image',
      sizeBytes: MAX_IMAGE_THUMBNAIL_BYTES,
      thumbnailUrl: 'blob:http://localhost:3000/too-big',
    }),
    false
  );
  assert.equal(
    canRenderImageThumbnail({
      kind: 'image',
      sizeBytes: 5 * 1024 * 1024,
      thumbnailUrl: 'blob:http://localhost:3000/5mb',
    }),
    false
  );

  // Large data: URL -> always rejected
  assert.equal(
    canRenderImageThumbnail({
      kind: 'image',
      sizeBytes: 1024,
      thumbnailUrl: 'data:image/png;base64,AAAA',
    }),
    false
  );

  // Non-image attachments -> rejected
  assert.equal(
    canRenderImageThumbnail({
      kind: 'pdf',
      sizeBytes: 100 * 1024,
      thumbnailUrl: 'blob:http://localhost:3000/pdf',
    }),
    false
  );
});

test('sanitizeWorkspaceAttachmentData strips attachment blobs before saving to jarvis-store', () => {
  const now = new Date().toISOString();
  const dirtyState = {
    memories: [],
    tasks: [],
    notes: [],
    pendingActions: [
      {
        id: 'pa-1',
        actionType: 'save_preference',
        title: 'Save item',
        target: 'memory',
        summary: 'Desc',
        requestedByAgent: 'orchestrator',
        status: 'pending',
        payload: {
          title: 'Doc',
          dataBase64: 'SHOULD_BE_REMOVED',
          textContent: 'SHOULD_BE_REMOVED',
        },
        createdAt: now,
        resolvedAt: null,
      },
    ],
    agents: DEFAULT_AGENTS.map((a) => ({ ...a })),
    sessions: [
      {
        id: 's-1',
        title: 'Chat',
        activeAgentId: 'auto',
        createdAt: now,
        updatedAt: now,
        messages: [
          {
            id: 'msg-1',
            role: 'user',
            content: 'Summarize this PDF',
            agentId: 'orchestrator',
            agentName: 'You',
            attachmentName: 'big.pdf',
            uploadedFileRef: {
              name: 'big.pdf',
              mimeType: 'application/pdf',
              kind: 'pdf',
              sizeBytes: 60 * 1024 * 1024,
              fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/xyz',
              uploadedAt: now,
              expiresAt: now,
              dataBase64: 'MUST_STRIP_FROM_REF',
            } as unknown as NonNullable<WorkspaceState['sessions'][0]['messages'][0]['uploadedFileRef']>,
            dataBase64: 'MUST_STRIP',
            textContent: 'MUST_STRIP',
            fileAttachment: { name: 'big.pdf', dataBase64: 'MUST_STRIP' },
            thumbnailUrl: 'data:image/png;base64,MUST_STRIP',
            createdAt: now,
          } as unknown as WorkspaceState['sessions'][0]['messages'][0],
        ],
      },
    ],
    activeSessionId: 's-1',
    voiceSettings: {
      ttsEnabled: false,
      ttsEngine: 'browser',
      voiceName: 'Puck',
      autoSendVoice: true,
      handsFreeMode: false,
      speechRate: 1.0,
    },
    securitySettings: {
      requireExternalApproval: true,
      requireMemoryApproval: false,
      allowWebGrounding: true,
    },
    agentRuns: [],
  } as WorkspaceState;

  sanitizeWorkspaceAttachmentData(dirtyState);

  const msg = dirtyState.sessions[0].messages[0] as unknown as Record<string, unknown>;
  assert.equal('dataBase64' in msg, false);
  assert.equal('textContent' in msg, false);
  assert.equal('fileAttachment' in msg, false);
  assert.equal('thumbnailUrl' in msg, false);
  assert.ok(msg.uploadedFileRef);
  assert.equal('dataBase64' in (msg.uploadedFileRef as Record<string, unknown>), false);

  const refOnly = sanitizePersistedUploadedFileRef(msg.uploadedFileRef);
  assert.equal(refOnly?.name, 'big.pdf');
  assert.equal(refOnly?.sizeBytes, 60 * 1024 * 1024);

  const paPayload = dirtyState.pendingActions[0].payload as Record<string, unknown>;
  assert.equal('dataBase64' in paPayload, false);
  assert.equal('textContent' in paPayload, false);
});

test('client React components and App do not render data: URL images or store promptInput in App', async () => {
  const appSrc = await fs.readFile(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const commandSrc = await fs.readFile(
    path.resolve(process.cwd(), 'src/components/CommandView.tsx'),
    'utf8'
  );
  const composerSrc = await fs.readFile(
    path.resolve(process.cwd(), 'src/components/ChatComposer.tsx'),
    'utf8'
  );
  const hookSrc = await fs.readFile(
    path.resolve(process.cwd(), 'src/hooks/useAttachmentUpload.ts'),
    'utf8'
  );

  // promptInput no longer owned in App.tsx
  assert.equal(appSrc.includes('const [promptInput, setPromptInput]'), false);
  assert.equal(appSrc.includes('localStorage.setItem(\'jarvis-attachment'), false);
  // CommandView delegates composer input to ChatComposer
  assert.equal(commandSrc.includes('<ChatComposer'), true);
  assert.equal(commandSrc.includes('dataBase64'), false);
  // ChatComposer gates thumbnails via canRenderImageThumbnail (< 2 MB) and avoids data: URLs
  assert.equal(composerSrc.includes('canRenderImageThumbnail'), true);
  assert.equal(composerSrc.includes('data:${'), false);
  // Hook never calls FileReader into React state
  assert.equal(hookSrc.includes('FileReader'), false);
  assert.equal(hookSrc.includes('dataBase64'), false);
  assert.equal(hookSrc.includes('textContent'), false);
});
