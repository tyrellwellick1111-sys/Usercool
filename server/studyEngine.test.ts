import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { GenerateContentResponse } from '@google/genai';
import { createDailyQuotaTracker } from '../src/shared/quotaGuardUtils.ts';
import { STUDY_QUIZ_COUNT } from '../src/shared/studyUtils.ts';
import type { GeminiClientLike } from './geminiClient.ts';
import { generateStudyPack } from './studyEngine.ts';

function buildJsonResponse(payload: unknown): GenerateContentResponse {
  return {
    text: JSON.stringify(payload),
    functionCalls: [],
    candidates: [
      {
        content: {
          role: 'model',
          parts: [{ text: JSON.stringify(payload) }],
        },
      },
    ],
  } as unknown as GenerateContentResponse;
}

function makeQuizItems(start: number, count: number) {
  return Array.from({ length: count }, (_, i) => {
    const n = start + i;
    return {
      question: `Question ${n}: how does step ${n} work?`,
      options: [
        `Option A for ${n}`,
        `Option B for ${n}`,
        `Option C for ${n}`,
        `Option D for ${n}`,
      ],
      correctIndex: n % 4,
      explanation: `Step ${n} is explained by option ${(n % 4) + 1}.`,
    };
  });
}

function makeFlashcards(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    front: `Concept ${i + 1}`,
    back: `Clear explanation for concept ${i + 1}.`,
  }));
}

function buildMinimalPdfBuffer(textLine: string): Buffer {
  const escaped = textLine.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamContent = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET`;
  return Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'latin1')} >>\nstream\n${streamContent}\nendstream\nendobj\n%%EOF`,
    'latin1'
  );
}

test('generateStudyPack builds summary, 10 quiz questions, and flashcards from topic without writing to disk', async () => {
  const dataDir = path.resolve(process.cwd(), 'data');
  const beforeFiles = fs.existsSync(dataDir) ? fs.readdirSync(dataDir) : [];

  const mockClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        assert.equal(params.model, 'gemini-4-hydrogen');
        return buildJsonResponse({
          title: 'HTTP Caching Basics',
          summary:
            'HTTP caching stores reusable responses to reduce latency and server load. Cache-Control headers and ETags govern freshness and conditional revalidation.',
          keyPoints: [
            'max-age sets freshness lifetime in seconds',
            'ETag enables 304 Not Modified checks',
            'no-store prevents persisting sensitive responses',
            'Vary separates cached variants by request header',
          ],
          quiz: makeQuizItems(1, 10),
          flashcards: makeFlashcards(6),
        });
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const res = await generateStudyPack({
    topic: 'HTTP Caching Basics',
    geminiClient: mockClient,
  });

  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.studyPack.quiz.length, STUDY_QUIZ_COUNT);
  assert.equal(res.studyPack.flashcards.length, 6);
  assert.equal(res.studyPack.modelUsed, 'gemini-4-hydrogen');
  assert.equal(res.fallbackUsed, false);

  const afterFiles = fs.existsSync(dataDir) ? fs.readdirSync(dataDir) : [];
  assert.deepEqual(afterFiles, beforeFiles);
});

test('generateStudyPack extracts PDF text, attaches PDF inlineData, and runs 1 targeted quiz top-up pass when <10 returned', async () => {
  let calls = 0;
  let sawPdfInline = false;
  let sawExtractedPdfText = false;

  const mockClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        calls += 1;
        const contents = params.contents as Array<{ parts?: Array<Record<string, unknown>> }>;
        const parts = contents?.[0]?.parts ?? [];
        for (const part of parts) {
          if (part.inlineData && (part.inlineData as { mimeType?: string }).mimeType === 'application/pdf') {
            sawPdfInline = true;
          }
          if (typeof part.text === 'string' && part.text.includes('Operating Systems Paging Notes')) {
            sawExtractedPdfText = true;
          }
        }

        if (calls === 1) {
          return buildJsonResponse({
            title: 'OS Virtual Memory',
            summary:
              'Virtual memory maps process virtual addresses to physical page frames via page tables and the TLB.',
            keyPoints: ['Page table maps VPN to PFN', 'TLB accelerates translations'],
            quiz: makeQuizItems(1, 7),
            flashcards: makeFlashcards(5),
          });
        }

        return buildJsonResponse(makeQuizItems(8, 3));
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const pdfBuf = buildMinimalPdfBuffer('Operating Systems Paging Notes: TLB hit rate matters');
  const res = await generateStudyPack({
    fileAttachment: {
      name: 'os-notes.pdf',
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: pdfBuf.length,
      dataBase64: pdfBuf.toString('base64'),
    },
    geminiClient: mockClient,
  });

  assert.equal(calls, 2);
  assert.equal(sawPdfInline, true);
  assert.equal(sawExtractedPdfText, true);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.studyPack.quiz.length, 10);
    assert.equal(res.studyPack.sourceLabel, 'os-notes.pdf');
  }
});

test('generateStudyPack falls back from gemini-4-hydrogen to gemini-3.5-flash-lite on 429 quota', async () => {
  const seenModels: string[] = [];
  const mockClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const model = String(params.model);
        seenModels.push(model);
        if (model === 'gemini-4-hydrogen') {
          const err = new Error('Quota exceeded 429 RESOURCE_EXHAUSTED') as Error & { status?: number };
          err.status = 429;
          throw err;
        }
        return buildJsonResponse({
          title: 'Fallback Study Pack',
          summary: 'Generated cleanly after quota fallback to the lighter free-tier model.',
          keyPoints: ['Point 1', 'Point 2', 'Point 3', 'Point 4'],
          quiz: makeQuizItems(1, 10),
          flashcards: makeFlashcards(5),
        });
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const res = await generateStudyPack({
    topic: 'Graph Traversal BFS and DFS',
    geminiClient: mockClient,
  });

  assert.deepEqual(seenModels, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.studyPack.modelUsed, 'gemini-3.5-flash-lite');
  }
});

test('generateStudyPack blocks sensitive inputs with 422 confirmation and rejects empty input with 400', async () => {
  const emptyRes = await generateStudyPack({});
  assert.equal(emptyRes.ok, false);
  if (!emptyRes.ok) assert.equal(emptyRes.statusCode, 400);

  let modelCalled = false;
  const neverCalledClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        modelCalled = true;
        return buildJsonResponse({});
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const sensitiveRes = await generateStudyPack({
    fileAttachment: {
      name: 'creds.txt',
      kind: 'text',
      mimeType: 'text/plain',
      sizeBytes: 64,
      textContent: 'My bank password is SuperSecret99 and OTP: 482910',
    },
    geminiClient: neverCalledClient,
  });

  assert.equal(modelCalled, false);
  assert.equal(sensitiveRes.ok, false);
  if (!sensitiveRes.ok) {
    assert.equal(sensitiveRes.statusCode, 422);
    assert.equal(sensitiveRes.warning, true);
  }
});

test('generateStudyPack uses gemini-3.5-flash-lite only and records calls/429s when liteMode is ON', async () => {
  const seenModels: string[] = [];
  const tracker = createDailyQuotaTracker();
  const failingLiteClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        seenModels.push(String(params.model));
        const err = new Error('429 RESOURCE_EXHAUSTED') as Error & { status?: number };
        err.status = 429;
        throw err;
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const res = await generateStudyPack({
    topic: 'Dynamic Programming Basics',
    liteMode: true,
    quotaTracker: tracker,
    geminiClient: failingLiteClient,
  });

  assert.equal(res.ok, false);
  assert.deepEqual(seenModels, ['gemini-3.5-flash-lite']);
  const snap = tracker.getSnapshot();
  assert.equal(snap.totalCalls, 1);
  assert.equal(snap.callsByModel['gemini-3.5-flash-lite'], 1);
  assert.equal(snap.errors429Count, 1);
});
