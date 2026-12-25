import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GenerateContentResponse } from '@google/genai';
import {
  ABANDONED_UPLOAD_TTL_MS,
  collectUniqueGeminiFileRefs,
  extractGeminiFileName,
  MAX_PDF_ATTACHMENT_BYTES,
  UPLOAD_CHUNK_BYTES,
} from '../src/shared/uploadUtils.ts';
import { chunkLibraryText, MAX_LIBRARY_DOC_CHARS } from '../src/shared/libraryUtils.ts';
import { DEFAULT_AGENTS } from '../src/shared/agents.ts';
import type { WorkspaceState } from '../src/shared/types.ts';
import { ChunkedUploadManager } from './uploadManager.ts';
import type { GeminiFilesClientLike, GeminiClientLike } from './geminiClient.ts';
import { addLibraryDocumentToStore, resetLibraryStoreCache } from './libraryStore.ts';
import { generateStudyPack } from './studyEngine.ts';
import { runAgentTurn } from './agentEngine.ts';

function makeWorkspace(): WorkspaceState {
  const now = '2026-12-18T00:00:00.000Z';
  return {
    memories: [],
    tasks: [],
    notes: [],
    pendingActions: [],
    agents: DEFAULT_AGENTS.map((a) => ({ ...a })),
    sessions: [
      {
        id: 'sess-upload-test',
        title: 'Upload Test Thread',
        activeAgentId: 'auto',
        messages: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
    activeSessionId: 'sess-upload-test',
    voiceSettings: {
      ttsEnabled: false,
      ttsEngine: 'browser',
      voiceName: 'Puck',
      autoSendVoice: false,
      handsFreeMode: false,
      speechRate: 1.0,
    },
    securitySettings: {
      requireExternalApproval: true,
      requireMemoryApproval: false,
      allowWebGrounding: true,
    },
    agentRuns: [],
  };
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-upload-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('chunk assembly: assembles multi-chunk 4 MB binary file on disk byte-for-byte, polls ACTIVE, and cleans temp file', async () => {
  await withTempDir(async (tmpDir) => {
    let streamedSha256 = '';
    let streamedBytes = 0;
    let getCalls = 0;

    const mockFilesClient: GeminiFilesClientLike = {
      files: {
        upload: async ({ file }) => {
          const buf = await fs.readFile(String(file));
          streamedBytes = buf.length;
          streamedSha256 = crypto.createHash('sha256').update(buf).digest('hex');
          return {
            name: 'files/test-assembled-pdf',
            uri: 'https://generativelanguage.googleapis.com/v1beta/files/test-assembled-pdf',
            mimeType: 'application/pdf',
            state: 'PROCESSING',
          };
        },
        get: async ({ name }) => {
          getCalls += 1;
          return {
            name,
            uri: 'https://generativelanguage.googleapis.com/v1beta/files/test-assembled-pdf',
            mimeType: 'application/pdf',
            state: getCalls >= 2 ? 'ACTIVE' : 'PROCESSING',
            expirationTime: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
          };
        },
      },
    };

    const manager = new ChunkedUploadManager({
      tempDir: tmpDir,
      filesClient: mockFilesClient,
      geminiConfigured: () => true,
      pollIntervalMs: 1,
      maxPollAttempts: 5,
    });

    const totalSize = UPLOAD_CHUNK_BYTES + 125_000; // ~4.12 MB across 2 chunks
    const sourceBuffer = Buffer.alloc(totalSize, 0x41);
    Buffer.from('%PDF-1.7\n%chunked-binary-payload\n').copy(sourceBuffer, 0);
    const expectedSha256 = crypto.createHash('sha256').update(sourceBuffer).digest('hex');

    const init = await manager.initUpload({
      userKey: 'user-1',
      name: 'scanned-notes.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
      totalSizeHint: totalSize,
    });

    await manager.appendChunk({
      userKey: 'user-1',
      uploadId: init.uploadId,
      offset: 0,
      chunkIndex: 0,
      data: sourceBuffer.subarray(0, UPLOAD_CHUNK_BYTES),
    });
    const secondRes = await manager.appendChunk({
      userKey: 'user-1',
      uploadId: init.uploadId,
      offset: UPLOAD_CHUNK_BYTES,
      chunkIndex: 1,
      data: sourceBuffer.subarray(UPLOAD_CHUNK_BYTES),
    });

    assert.equal(secondRes.receivedBytes, totalSize);

    const completed = await manager.completeUpload('user-1', init.uploadId);
    assert.equal(completed.sizeBytes, totalSize);
    assert.equal(
      completed.fileUri,
      'https://generativelanguage.googleapis.com/v1beta/files/test-assembled-pdf'
    );
    assert.equal(streamedBytes, totalSize);
    assert.equal(streamedSha256, expectedSha256);
    assert.equal(getCalls, 2);

    // Temp file must be deleted right after streaming to Gemini
    const remainingFiles = await fs.readdir(tmpDir);
    assert.deepEqual(remainingFiles, []);
  });
});

test('rejection over 150 MB & real server byte-count validation (even when declared hint lies)', async () => {
  await withTempDir(async (tmpDir) => {
    const manager = new ChunkedUploadManager({
      tempDir: tmpDir,
      geminiConfigured: () => true,
    });

    // 1. Direct init rejection over 150 MB PDF limit
    await assert.rejects(
      () =>
        manager.initUpload({
          userKey: 'user-size',
          name: 'oversized-151mb.pdf',
          kind: 'pdf',
          mimeType: 'application/pdf',
          totalSizeHint: MAX_PDF_ATTACHMENT_BYTES + 1,
        }),
      (err: Error & { status?: number }) =>
        err.status === 413 && err.message.includes('150 MB')
    );

    // 2. Spoofed small totalSizeHint on a 10 MB text file -> rejected once real bytes cross 10 MB
    const textInit = await manager.initUpload({
      userKey: 'user-size',
      name: 'spoofed-large.txt',
      kind: 'text',
      mimeType: 'text/plain',
      totalSizeHint: 1024, // Client lies
    });

    const fourMbText = Buffer.alloc(UPLOAD_CHUNK_BYTES, 0x61); // 'a' x 4 MB
    await manager.appendChunk({
      userKey: 'user-size',
      uploadId: textInit.uploadId,
      offset: 0,
      data: fourMbText,
    });
    await manager.appendChunk({
      userKey: 'user-size',
      uploadId: textInit.uploadId,
      offset: UPLOAD_CHUNK_BYTES,
      data: fourMbText,
    });
    // Third 4 MB chunk brings total real bytes to 12 MB (> 10 MB text limit)
    await assert.rejects(
      () =>
        manager.appendChunk({
          userKey: 'user-size',
          uploadId: textInit.uploadId,
          offset: UPLOAD_CHUNK_BYTES * 2,
          data: fourMbText,
        }),
      (err: Error & { status?: number }) => err.status === 413
    );

    // Temp file must have been cleaned up immediately upon rejection
    const remainingFiles = await fs.readdir(tmpDir);
    assert.deepEqual(remainingFiles, []);

    // 3. Magic-byte rejection on spoofed PDF extension / MIME
    const fakePdfInit = await manager.initUpload({
      userKey: 'user-size',
      name: 'malware.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
    });
    await assert.rejects(
      () =>
        manager.appendChunk({
          userKey: 'user-size',
          uploadId: fakePdfInit.uploadId,
          offset: 0,
          data: Buffer.from('MZ\x90\x00not-actually-a-pdf'),
        }),
      (err: Error & { status?: number }) => err.status === 415
    );

    const remainingAfterMagic = await fs.readdir(tmpDir);
    assert.deepEqual(remainingAfterMagic, []);
  });
});

test('temp-file cleanup: removes temp files immediately on cancel and removes abandoned uploads after 30 minutes', async () => {
  await withTempDir(async (tmpDir) => {
    let fakeNow = 1_700_000_000_000;
    const manager = new ChunkedUploadManager({
      tempDir: tmpDir,
      geminiConfigured: () => true,
      now: () => fakeNow,
    });

    // Cancel flow removes temp file immediately and releases user concurrency lock
    const first = await manager.initUpload({
      userKey: 'user-cleanup',
      name: 'cancel-me.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
    });
    await manager.appendChunk({
      userKey: 'user-cleanup',
      uploadId: first.uploadId,
      offset: 0,
      data: Buffer.from('%PDF-1.5\nhello'),
    });
    assert.equal((await fs.readdir(tmpDir)).length, 1);

    await manager.cancelUpload('user-cleanup', first.uploadId);
    assert.equal((await fs.readdir(tmpDir)).length, 0);

    // Abandoned upload (> 30 minutes idle) is swept and deleted
    const abandoned = await manager.initUpload({
      userKey: 'user-cleanup',
      name: 'abandoned.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
    });
    await manager.appendChunk({
      userKey: 'user-cleanup',
      uploadId: abandoned.uploadId,
      offset: 0,
      data: Buffer.from('%PDF-1.5\nstale'),
    });
    assert.equal((await fs.readdir(tmpDir)).length, 1);

    // Before 30 minutes: still kept for resume
    fakeNow += ABANDONED_UPLOAD_TTL_MS - 60_000;
    const earlySweep = await manager.cleanupAbandonedUploads();
    assert.equal(earlySweep.removedSessions, 0);
    assert.equal((await fs.readdir(tmpDir)).length, 1);

    // Past 30 minutes: deleted automatically
    fakeNow += 120_000;
    const lateSweep = await manager.cleanupAbandonedUploads();
    assert.equal(lateSweep.removedSessions, 1);
    assert.equal((await fs.readdir(tmpDir)).length, 0);
  });
});

test('resume after failed chunk and enforce one upload at a time per user', async () => {
  await withTempDir(async (tmpDir) => {
    const mockFilesClient: GeminiFilesClientLike = {
      files: {
        upload: async ({ file }) => {
          const buf = await fs.readFile(String(file));
          return {
            name: 'files/resumed-pdf',
            uri: 'https://generativelanguage.googleapis.com/v1beta/files/resumed-pdf',
            mimeType: 'application/pdf',
            state: 'ACTIVE',
            sizeBytes: String(buf.length),
          };
        },
        get: async ({ name }) => ({
          name,
          uri: 'https://generativelanguage.googleapis.com/v1beta/files/resumed-pdf',
          mimeType: 'application/pdf',
          state: 'ACTIVE',
        }),
      },
    };

    const manager = new ChunkedUploadManager({
      tempDir: tmpDir,
      filesClient: mockFilesClient,
      geminiConfigured: () => true,
    });

    const totalSize = UPLOAD_CHUNK_BYTES + 2048;
    const fileBuf = Buffer.alloc(totalSize, 0x42);
    Buffer.from('%PDF-1.7\nresume-test\n').copy(fileBuf, 0);

    const init = await manager.initUpload({
      userKey: 'user-resume',
      name: 'resume.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
      totalSizeHint: totalSize,
    });

    // Enforce one concurrent upload at a time per user
    await assert.rejects(
      () =>
        manager.initUpload({
          userKey: 'user-resume',
          name: 'second.pdf',
          kind: 'pdf',
          mimeType: 'application/pdf',
        }),
      (err: Error & { status?: number }) => err.status === 409
    );

    // Different user CAN upload concurrently
    const otherUserInit = await manager.initUpload({
      userKey: 'user-other',
      name: 'other.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
    });
    await manager.cancelUpload('user-other', otherUserInit.uploadId);

    // Upload chunk 0 cleanly
    await manager.appendChunk({
      userKey: 'user-resume',
      uploadId: init.uploadId,
      offset: 0,
      chunkIndex: 0,
      data: fileBuf.subarray(0, UPLOAD_CHUNK_BYTES),
    });

    // Connection drops before chunk 1 arrives -> client queries status to resume
    const status = manager.getUploadStatus('user-resume', init.uploadId);
    assert.equal(status.receivedBytes, UPLOAD_CHUNK_BYTES);
    assert.equal(status.nextChunkIndex, 1);
    assert.equal(status.status, 'uploading');

    // Idempotent retry of chunk 0 returns duplicate: true without corrupting disk bytes
    const dupRes = await manager.appendChunk({
      userKey: 'user-resume',
      uploadId: init.uploadId,
      offset: 0,
      chunkIndex: 0,
      data: fileBuf.subarray(0, UPLOAD_CHUNK_BYTES),
    });
    assert.equal(dupRes.duplicate, true);
    assert.equal(dupRes.receivedBytes, UPLOAD_CHUNK_BYTES);

    // Resume chunk 1 and complete
    await manager.appendChunk({
      userKey: 'user-resume',
      uploadId: init.uploadId,
      offset: status.receivedBytes,
      chunkIndex: status.nextChunkIndex,
      data: fileBuf.subarray(status.receivedBytes),
    });
    const completed = await manager.completeUpload('user-resume', init.uploadId);
    assert.equal(completed.sizeBytes, totalSize);
    assert.equal(
      completed.fileUri,
      'https://generativelanguage.googleapis.com/v1beta/files/resumed-pdf'
    );
  });
});

test('Files API path avoids 120k truncation, reports 48h expiry, and respects Private Mode', async () => {
  // 1. No 120k truncation when noTruncate is enabled for Library Files API extraction
  const longText = `# Intro\n${'Alpha beta gamma delta. '.repeat(6_000)}\n# End Section\nFinal paragraph marker XYZ999.`;
  assert.equal(longText.length > MAX_LIBRARY_DOC_CHARS, true);
  const fullChunks = chunkLibraryText({
    documentId: 'doc-long',
    documentTitle: 'Large Manual',
    text: longText,
    noTruncate: true,
  });
  assert.equal(
    fullChunks.some((c) => c.text.includes('XYZ999')),
    true
  );

  // 2. Expired file notice in Library, Study, and Command Chat
  await withTempDir(async (tmpDir) => {
    const libraryPath = path.join(tmpDir, 'test-library.json');
    resetLibraryStoreCache(libraryPath);
    const pastIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();

    const libExpired = await addLibraryDocumentToStore({
      customPath: libraryPath,
      payload: {
        kind: 'pdf',
        title: 'Expired Book',
        fileName: 'expired.pdf',
        fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/expired123',
        expiresAt: pastIso,
        sizeBytes: 2_000_000,
      },
    });
    assert.equal(libExpired.ok, false);
    if (!libExpired.ok) {
      assert.equal(libExpired.statusCode, 410);
      assert.equal(libExpired.error.includes('48 hours'), true);
    }

    const studyExpired = await generateStudyPack({
      topic: 'Review PDF',
      fileAttachment: {
        name: 'expired.pdf',
        mimeType: 'application/pdf',
        kind: 'pdf',
        sizeBytes: 2_000_000,
        fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/expired123',
        expiresAt: pastIso,
      },
    });
    assert.equal(studyExpired.ok, false);
    if (!studyExpired.ok) {
      assert.equal(studyExpired.statusCode, 410);
      assert.equal(studyExpired.error.includes('48 hours'), true);
    }

    // 3. Command Chat follow-up after 48h expiry returns immediate notice
    const workspace = makeWorkspace();
    const sessionId = workspace.sessions[0].id;
    workspace.sessions[0].messages.push({
      id: 'u-prev',
      role: 'user',
      agentId: 'orchestrator',
      agentName: 'You',
      content: 'Summarize this PDF',
      attachmentName: 'expired.pdf',
      uploadedFileRef: {
        name: 'expired.pdf',
        mimeType: 'application/pdf',
        kind: 'pdf',
        sizeBytes: 2_000_000,
        fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/expired123',
        uploadedAt: new Date(Date.now() - 49 * 60 * 60 * 1000).toISOString(),
        expiresAt: pastIso,
      },
      createdAt: new Date().toISOString(),
    });

    const expiredTurn = await runAgentTurn({
      agent: workspace.agents[0],
      prompt: 'What did page 3 of that PDF say?',
      history: [{ role: 'user', content: 'Summarize this PDF' }],
      workspace,
      activeSessionId: sessionId,
    });
    assert.equal(expiredTurn.replyText.includes('48 hours'), true);

    // 4. Private Mode does NOT store attachment metadata/memories even when attached via fileUri
    const mockGemini: GeminiClientLike = {
      models: {
        generateContent: async () =>
          ({ text: 'Private summary from uploaded PDF.' }) as GenerateContentResponse,
        generateContentStream: async () =>
          (async function* () {
            yield { text: 'Private summary from uploaded PDF.' } as GenerateContentResponse;
          })(),
      },
    };

    const privateWorkspace = makeWorkspace();
    const privateRes = await runAgentTurn({
      agent: privateWorkspace.agents[0],
      prompt: 'Remember this confidential PDF forever: secret.pdf',
      history: [],
      workspace: privateWorkspace,
      activeSessionId: privateWorkspace.sessions[0].id,
      privateMode: true,
      geminiClient: mockGemini,
      fileAttachment: {
        name: 'secret.pdf',
        mimeType: 'application/pdf',
        kind: 'pdf',
        sizeBytes: 1_500_000,
        fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/priv123',
        expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
      },
    });
    assert.equal(privateRes.addedMemories.length, 0);
    assert.equal(privateRes.addedNotes.length, 0);
    assert.equal(privateRes.addedTasks.length, 0);
  });
});

test('privacy cleanup: extractGeminiFileName and collectUniqueGeminiFileRefs validate and deduplicate refs', () => {
  assert.equal(
    extractGeminiFileName({
      geminiFileName: 'files/abc123',
      fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/other',
    }),
    'files/abc123'
  );
  assert.equal(
    extractGeminiFileName({
      fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/xyz_99.pdf?alt=media',
    }),
    'files/xyz_99.pdf'
  );
  assert.equal(extractGeminiFileName({ geminiFileName: '../secret' }), null);
  assert.equal(extractGeminiFileName({ fileUri: 'https://evil.example/not-files/1' }), null);

  const refs = collectUniqueGeminiFileRefs([
    {
      uploadedFileRef: {
        name: 'report.pdf',
        mimeType: 'application/pdf',
        kind: 'pdf',
        sizeBytes: 1024,
        fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/rep1',
        geminiFileName: 'files/rep1',
        uploadedAt: '2026-12-22T00:00:00.000Z',
        expiresAt: '2026-12-24T00:00:00.000Z',
      },
    },
    {
      uploadedFileRef: {
        name: 'report.pdf',
        mimeType: 'application/pdf',
        kind: 'pdf',
        sizeBytes: 1024,
        fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/rep1',
        geminiFileName: 'files/rep1',
        uploadedAt: '2026-12-22T00:00:00.000Z',
        expiresAt: '2026-12-24T00:00:00.000Z',
      },
    },
  ]);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].geminiFileName, 'files/rep1');
});

test('privacy cleanup: deleteGeminiFile handles success, 404 already-gone, failures, cancel, and abandoned vs active sessions', async () => {
  await withTempDir(async (tmpDir) => {
    const deletedNames: string[] = [];
    let shouldFail = false;
    let shouldReturn404 = false;
    let clockMs = Date.parse('2026-12-22T00:00:00.000Z');

    const mockFilesClient: GeminiFilesClientLike = {
      files: {
        upload: async () => ({
          name: 'files/abandoned-pdf',
          uri: 'https://generativelanguage.googleapis.com/v1beta/files/abandoned-pdf',
          mimeType: 'application/pdf',
          state: 'PROCESSING',
        }),
        get: async ({ name }) => ({
          name,
          uri: `https://generativelanguage.googleapis.com/v1beta/${name}`,
          mimeType: 'application/pdf',
          state: 'PROCESSING',
        }),
        delete: async ({ name }) => {
          if (shouldReturn404) {
            const err = new Error('NOT_FOUND: file expired') as Error & { status?: number };
            err.status = 404;
            throw err;
          }
          if (shouldFail) {
            throw new Error('Upstream 500 error');
          }
          deletedNames.push(name);
          return {};
        },
      },
    };

    const manager = new ChunkedUploadManager({
      tempDir: tmpDir,
      filesClient: mockFilesClient,
      geminiConfigured: () => true,
      now: () => clockMs,
      pollIntervalMs: 1,
      maxPollAttempts: 1,
    });

    // Success delete
    const okDel = await manager.deleteGeminiFile({
      geminiFileName: 'files/doc-1',
      name: 'notes.pdf',
    });
    assert.equal(okDel.deleted, true);
    assert.deepEqual(deletedNames, ['files/doc-1']);

    // 404 already gone is treated cleanly without error
    shouldReturn404 = true;
    const goneDel = await manager.deleteGeminiFile({
      geminiFileName: 'files/doc-expired',
      name: 'old.pdf',
    });
    assert.equal(goneDel.deleted, true);
    assert.equal(goneDel.alreadyGone, true);
    assert.equal(goneDel.error, undefined);
    shouldReturn404 = false;

    // Failure does NOT throw and returns a clear user-facing message
    shouldFail = true;
    const failDel = await manager.deleteGeminiFile({
      geminiFileName: 'files/doc-fail',
      name: 'budget.pdf',
    });
    assert.equal(failDel.deleted, false);
    assert.equal(failDel.error?.includes('Could not delete "budget.pdf"'), true);
    assert.equal(failDel.error?.includes('48 hours'), true);

    // Batch deletion deduplicates and returns warnings without throwing
    const batch = await manager.deleteGeminiFiles([
      { geminiFileName: 'files/doc-fail', name: 'budget.pdf' },
      { geminiFileName: 'files/doc-fail', name: 'budget.pdf' },
    ]);
    assert.equal(batch.deletedCount, 0);
    assert.equal(batch.warnings.length, 1);
    shouldFail = false;

    // Abandoned processing session deletes remote Gemini file on cleanup
    const init = await manager.initUpload({
      userKey: 'user-privacy',
      name: 'abandoned.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
    });
    await manager.appendChunk({
      userKey: 'user-privacy',
      uploadId: init.uploadId,
      offset: 0,
      data: Buffer.from('%PDF-1.7\nabandoned\n'),
    });
    await assert.rejects(
      () => manager.completeUpload('user-privacy', init.uploadId),
      /still processing/i
    );
    clockMs += ABANDONED_UPLOAD_TTL_MS + 1000;
    await manager.cleanupAbandonedUploads();
    assert.equal(deletedNames.includes('files/abandoned-pdf'), true);
  });
});

test('privacy cleanup: Library indexing and Study Pack generation delete Gemini files after use and keep on 422 warning', async () => {
  await withTempDir(async (tmpDir) => {
    const libraryPath = path.join(tmpDir, 'jarvis-library.json');
    resetLibraryStoreCache(libraryPath);

    const mockLibraryGemini: GeminiClientLike = {
      models: {
        generateContent: async () =>
          ({
            text: '# Privacy Notes\nThis document describes safe document handling and clean architecture.',
          }) as GenerateContentResponse,
        generateContentStream: async () =>
          (async function* () {
            yield { text: 'ok' } as GenerateContentResponse;
          })(),
      },
    };

    const deletedLibFiles: string[] = [];
    // 1. Normal Library indexing deletes remote file immediately when done
    const libOk = await addLibraryDocumentToStore({
      customPath: libraryPath,
      geminiClient: mockLibraryGemini,
      payload: {
        kind: 'pdf',
        title: 'Clean Guide',
        fileName: 'guide.pdf',
        fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/lib-ok-1',
        geminiFileName: 'files/lib-ok-1',
        sizeBytes: 1024,
        expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
      },
      deleteGeminiFile: async (ref) => {
        if (ref.geminiFileName) deletedLibFiles.push(ref.geminiFileName);
        return { deleted: true };
      },
    });
    assert.equal(libOk.ok, true);
    assert.deepEqual(deletedLibFiles, ['files/lib-ok-1']);

    // 2. Sensitive-data warning (422) preserves remote file so user can confirm retry
    const sensitiveGemini: GeminiClientLike = {
      models: {
        generateContent: async () =>
          ({
            text: 'My password is SuperSecretPassword123!',
          }) as GenerateContentResponse,
        generateContentStream: async () =>
          (async function* () {
            yield { text: 'ok' } as GenerateContentResponse;
          })(),
      },
    };
    const libWarn = await addLibraryDocumentToStore({
      customPath: libraryPath,
      geminiClient: sensitiveGemini,
      payload: {
        kind: 'pdf',
        title: 'Sensitive Doc',
        fileName: 'secret.pdf',
        fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/lib-sens-1',
        geminiFileName: 'files/lib-sens-1',
        sizeBytes: 1024,
        expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
      },
      deleteGeminiFile: async (ref) => {
        if (ref.geminiFileName) deletedLibFiles.push(ref.geminiFileName);
        return { deleted: true };
      },
    });
    assert.equal(libWarn.ok, false);
    assert.equal(libWarn.statusCode, 422);
    assert.deepEqual(deletedLibFiles, ['files/lib-ok-1']);

    // 3. Delete failure in Study Pack surfaces remoteFileDeleteWarning without crashing
    const studyGemini: GeminiClientLike = {
      models: {
        generateContent: async () =>
          ({
            text: JSON.stringify({
              title: 'Cell Biology',
              summary: 'Cells are the basic unit of life.',
              keyPoints: ['Point 1', 'Point 2', 'Point 3', 'Point 4'],
              quiz: Array.from({ length: 10 }, (_, idx) => ({
                question: `Question number ${idx + 1} about cells?`,
                options: ['Option A', 'Option B', 'Option C', 'Option D'],
                correctIndex: 0,
                explanation: `Explanation ${idx + 1}.`,
              })),
              flashcards: Array.from({ length: 8 }, (_, idx) => ({
                front: `Term ${idx + 1}`,
                back: `Definition ${idx + 1}`,
              })),
            }),
          }) as GenerateContentResponse,
        generateContentStream: async () =>
          (async function* () {
            yield { text: 'ok' } as GenerateContentResponse;
          })(),
      },
    };
    const studyRes = await generateStudyPack({
      topic: 'Cells',
      geminiClient: studyGemini,
      fileAttachment: {
        name: 'cells.pdf',
        mimeType: 'application/pdf',
        kind: 'pdf',
        sizeBytes: 2048,
        fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/study-fail-1',
        geminiFileName: 'files/study-fail-1',
        expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
      },
      deleteGeminiFile: async () => ({
        deleted: false,
        error: 'Could not delete "cells.pdf" from Gemini Files right now. It will auto-expire within 48 hours.',
      }),
    });
    assert.equal(studyRes.ok, true);
    if (studyRes.ok) {
      assert.equal(
        studyRes.remoteFileDeleteWarning?.includes('Could not delete "cells.pdf"'),
        true
      );
    }
  });
});
