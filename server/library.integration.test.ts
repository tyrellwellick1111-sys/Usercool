import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GenerateContentResponse } from '@google/genai';
import { DEFAULT_AGENTS } from '../src/shared/agents.ts';
import type { WorkspaceState } from '../src/shared/types.ts';
import { runAgentTurn } from './agentEngine.ts';
import type { GeminiClientLike } from './geminiClient.ts';
import {
  addLibraryDocumentToStore,
  computeLibraryStats,
  deleteLibraryDocumentFromStore,
  readLibrary,
  resetLibraryStoreCache,
  searchLibraryHybrid,
  stripChunkEmbedding,
} from './libraryStore.ts';

function makeWorkspace(): WorkspaceState {
  const now = '2026-12-16T04:00:00.000Z';
  return {
    memories: [],
    tasks: [],
    notes: [],
    pendingActions: [],
    agents: DEFAULT_AGENTS.map((a) => ({ ...a })),
    sessions: [
      {
        id: 'sess-lib-test',
        title: 'Library Q&A Test',
        activeAgentId: 'auto',
        messages: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
    activeSessionId: 'sess-lib-test',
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
  };
}

function buildSimpleUncompressedPdfBase64(textLines: string[]): string {
  const ops = textLines
    .map((line, i) => `(${line.replace(/[()\\]/g, '')}) Tj${i < textLines.length - 1 ? ' T*' : ''}`)
    .join('\n');
  const streamBody = `BT\n/F1 12 Tf\n72 720 Td\n14 TL\n${ops}\nET`;
  const pdf = `%PDF-1.4\n1 0 obj << /Length ${streamBody.length} >>\nstream\n${streamBody}\nendstream\nendobj\n%%EOF`;
  return Buffer.from(pdf, 'latin1').toString('base64');
}

async function createTempStorePath() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-lib-test-'));
  const storePath = path.join(dir, 'library.json');
  resetLibraryStoreCache(storePath);
  return { dir, storePath };
}

test('Personal Library starts empty unless documents are explicitly added', async () => {
  const { dir, storePath } = await createTempStorePath();
  try {
    const initial = await readLibrary(storePath);
    assert.equal(initial.documents.length, 0);
    assert.equal(initial.chunks.length, 0);
  } finally {
    resetLibraryStoreCache(storePath);
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('addLibraryDocumentToStore indexes embeddings + sections, strips vectors on public read, and deletes all chunks', async () => {
  const { dir, storePath } = await createTempStorePath();
  const embedCalls: string[][] = [];

  const mockGemini: GeminiClientLike = {
    models: {
      generateContent: async () => ({ text: 'ok' }) as unknown as GenerateContentResponse,
      generateContentStream: async () => (async function* () {})(),
      embedContent: async ({ contents }) => {
        const list = Array.isArray(contents) ? contents : [contents];
        embedCalls.push(list);
        return {
          embeddings: list.map((txt) => {
            const lower = txt.toLowerCase();
            if (lower.includes('warranty') || lower.includes('repair')) {
              return { values: [0.95, 0.1, 0.05] };
            }
            if (lower.includes('battery') || lower.includes('charging')) {
              return { values: [0.1, 0.96, 0.05] };
            }
            return { values: [0.05, 0.1, 0.95] };
          }),
        };
      },
    },
  };

  try {
    const addNote = await addLibraryDocumentToStore({
      customPath: storePath,
      geminiClient: mockGemini,
      payload: {
        kind: 'note',
        title: 'Tablet Warranty & Power Guide',
        textContent: [
          '# Coverage Terms',
          'Samsung Galaxy Tab S9 carries a 12-month standard hardware warranty in India.',
          '',
          '# Battery Charging',
          'Super Fast Charging 2.0 reaches full charge in roughly 85 minutes via 45W USB-C PPS.',
          '',
          '# Screen Care',
          'Use a microfiber cloth on the Dynamic AMOLED 2X display.',
        ].join('\n'),
        tags: ['tablet', 'warranty'],
      },
    });

    assert.equal(addNote.ok, true);
    if (!addNote.ok) return;
    assert.equal(addNote.document.chunkCount, 3);
    assert.equal(addNote.document.embeddingModel, 'gemini-embedding-2');
    assert.equal(embedCalls.length, 1);

    const pdfBase64 = buildSimpleUncompressedPdfBase64([
      'Chapter 1: Emergency Contacts',
      'Building security desk extension is 4401.',
    ]);
    const addPdf = await addLibraryDocumentToStore({
      customPath: storePath,
      geminiClient: mockGemini,
      payload: {
        kind: 'pdf',
        title: 'Campus Safety PDF',
        fileName: 'campus-safety.pdf',
        dataBase64: pdfBase64,
      },
    });
    assert.equal(addPdf.ok, true);

    const store = await readLibrary(storePath);
    assert.equal(store.documents.length, 2);
    assert.equal(store.chunks.length, 4);
    assert.equal(computeLibraryStats(store).embeddedChunkCount, 4);

    // Stripped chunk omits raw float array
    const publicChunk = stripChunkEmbedding(store.chunks[0]);
    assert.equal('embedding' in publicChunk, false);
    assert.equal(publicChunk.hasEmbedding, true);

    // Delete first document -> removes all 3 of its chunks and leaves PDF chunk intact
    const delRes = await deleteLibraryDocumentFromStore({
      id: addNote.document.id,
      customPath: storePath,
    });
    assert.equal(delRes.deleted, true);
    assert.equal(delRes.removedChunksCount, 3);
    assert.equal(delRes.documents.length, 1);
    assert.equal(delRes.stats.chunkCount, 1);

    const afterDelete = await readLibrary(storePath);
    assert.equal(afterDelete.chunks.length, 1);
    assert.equal(afterDelete.chunks[0].documentTitle, 'Campus Safety PDF');
  } finally {
    resetLibraryStoreCache(storePath);
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('addLibraryDocumentToStore enforces Sensitive Data Guard unless allowSensitive is true', async () => {
  const { dir, storePath } = await createTempStorePath();
  try {
    const blocked = await addLibraryDocumentToStore({
      customPath: storePath,
      payload: {
        kind: 'note',
        title: 'Bank Credentials',
        textContent: 'My netbanking password is superSecret9912',
      },
    });
    assert.equal(blocked.ok, false);
    if (blocked.ok) return;
    assert.equal(blocked.statusCode, 422);
    assert.equal(blocked.warning, true);

    const emptyCheck = await readLibrary(storePath);
    assert.equal(emptyCheck.documents.length, 0);
  } finally {
    resetLibraryStoreCache(storePath);
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('runAgentTurn injects ONLY top 3 matching Library chunks, emits file/section citations, and keeps simple chat 1 fast call', async () => {
  const { dir, storePath } = await createTempStorePath();
  const capturedSystemInstructions: string[] = [];
  let embedQueryCalls = 0;

  const mockGemini: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const cfg = params.config as { systemInstruction?: string } | undefined;
        capturedSystemInstructions.push(cfg?.systemInstruction ?? '');
        return {
          text: 'According to "Home Solar Manual" (Section: Inverter Error Codes), code E04 indicates grid overvoltage above 265V.',
          functionCalls: [],
        } as unknown as GenerateContentResponse;
      },
      generateContentStream: async () => (async function* () {})(),
      embedContent: async ({ contents }) => {
        const list = Array.isArray(contents) ? contents : [contents];
        if (!Array.isArray(contents)) {
          embedQueryCalls += 1;
        }
        return {
          embeddings: list.map((txt) => {
            const lower = txt.toLowerCase();
            if (lower.includes('e04') || lower.includes('inverter')) {
              return { values: [0.98, 0.1, 0.0] };
            }
            if (lower.includes('scuba') || lower.includes('decompression')) {
              return { values: [0.0, 0.0, 1.0] };
            }
            return { values: [0.1, 0.9, 0.0] };
          }),
        };
      },
    },
  };

  try {
    const docText = [
      '# Safety Basics',
      'Turn off DC isolator switch before servicing rooftop panels.',
      '',
      '# Panel Cleaning',
      'Rinse panels early morning using soft demineralized water.',
      '',
      '# Inverter Error Codes',
      'Error code E04 means grid overvoltage above 265V; wait 5 minutes for auto-reconnect.',
      '',
      '# Fuse Replacement',
      'Use 15A gPV solar DC fuses inside the combiner box.',
      '',
      '# Winter Tilt Angle',
      'Adjust tilt to 32 degrees facing true south in winter months.',
      '',
      '# Warranty Claims',
      'Keep serial sticker photos for 10-year inverter warranty service.',
    ].join('\n');

    await addLibraryDocumentToStore({
      customPath: storePath,
      geminiClient: mockGemini,
      payload: {
        kind: 'note',
        title: 'Home Solar Manual',
        textContent: docText,
      },
    });

    const lib = await readLibrary(storePath);
    assert.equal(lib.chunks.length, 6);

    const workspace = makeWorkspace();
    const orchestrator = workspace.agents.find((a) => a.id === 'orchestrator')!;

    // 1. Simple casual chat must stay fast-path with zero Library embedding lookups
    const fastOut = await runAgentTurn({
      agent: orchestrator,
      prompt: 'hi',
      history: [],
      workspace,
      libraryDocuments: lib.documents,
      libraryChunks: lib.chunks,
      geminiClient: mockGemini,
      retryDelayMs: 0,
    });
    assert.equal(fastOut.fastPath, true);
    assert.equal(fastOut.timing.geminiCalls.length, 1);
    assert.equal(embedQueryCalls, 0);
    assert.equal(fastOut.libraryCitations, undefined);

    // 2. Question answered from Library: ONLY top 3 chunks injected, never all 6
    const qaOut = await runAgentTurn({
      agent: orchestrator,
      prompt: 'Check my library: what does inverter error code E04 mean?',
      history: [],
      workspace,
      libraryDocuments: lib.documents,
      libraryChunks: lib.chunks,
      geminiClient: mockGemini,
      retryDelayMs: 0,
    });

    assert.equal(qaOut.fastPath, false);
    assert.ok(qaOut.libraryCitations && qaOut.libraryCitations.length >= 1);
    assert.ok(qaOut.libraryCitations.length <= 3);
    assert.equal(qaOut.libraryCitations[0].documentTitle, 'Home Solar Manual');
    assert.equal(qaOut.libraryCitations[0].sectionTitle, 'Inverter Error Codes');
    assert.ok(qaOut.toolsUsed.some((t) => t.name === 'search_library' && t.verified));

    const sysPrompt = capturedSystemInstructions[1] ?? '';
    assert.ok(sysPrompt.includes('ONLY top'));
    assert.ok(sysPrompt.includes('Inverter Error Codes'));
    // Irrelevant section from the 6 chunks must NOT be dumped into prompt (top 3 cap)
    assert.equal(sysPrompt.includes('Winter Tilt Angle'), false);

    // 3. No-match Library query activates honesty rule and returns no citations
    const missSearch = await searchLibraryHybrid({
      query: 'Check my library for scuba diving decompression tables',
      chunks: lib.chunks,
      geminiClient: mockGemini,
      topK: 3,
    });
    assert.equal(missSearch.citations.length, 0);

    const missOut = await runAgentTurn({
      agent: orchestrator,
      prompt: 'Check my library for scuba diving decompression tables',
      history: [],
      workspace,
      libraryDocuments: lib.documents,
      libraryChunks: lib.chunks,
      geminiClient: mockGemini,
      retryDelayMs: 0,
    });
    assert.equal(missOut.libraryCitations, undefined);
    const missSysPrompt = capturedSystemInstructions[2] ?? '';
    assert.ok(missSysPrompt.includes('PERSONAL LIBRARY HONESTY RULE'));
    assert.ok(missSysPrompt.includes('found NO relevant sections'));
  } finally {
    resetLibraryStoreCache(storePath);
    await fs.rm(dir, { recursive: true, force: true });
  }
});
