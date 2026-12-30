import test from 'node:test';
import assert from 'node:assert/strict';
import type { GenerateContentResponse } from '@google/genai';
import { DEFAULT_AGENTS } from '../src/shared/agents.ts';
import type { LibraryChunk, LibraryDocument, WorkspaceState } from '../src/shared/types.ts';
import { runAgentTurn } from './agentEngine.ts';
import type { GeminiClientLike } from './geminiClient.ts';

function makeWorkspace(overrides?: Partial<WorkspaceState>): WorkspaceState {
  const now = '2026-12-20T08:00:00.000Z';
  return {
    memories: [],
    tasks: [],
    notes: [],
    pendingActions: [],
    agents: DEFAULT_AGENTS.map((a) => ({ ...a })),
    sessions: [
      {
        id: 'sess-exam',
        title: 'Exam Prep Chat',
        activeAgentId: 'exam_prep',
        messages: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
    activeSessionId: 'sess-exam',
    voiceSettings: {
      ttsEnabled: false,
      ttsEngine: 'gemini',
      voiceName: 'Puck',
      autoSendVoice: false,
      handsFreeMode: false,
      speechRate: 1.0,
      voiceStyle: 'friendly',
    },
    securitySettings: {
      requireExternalApproval: true,
      requireMemoryApproval: false,
      allowWebGrounding: false,
    },
    agentRuns: [],
    ...overrides,
  };
}

function makeTextResponse(text: string): GenerateContentResponse {
  return {
    text,
    functionCalls: [],
    candidates: [
      {
        content: {
          role: 'model',
          parts: [{ text }],
        },
      },
    ],
  } as unknown as GenerateContentResponse;
}

const baDoc: LibraryDocument = {
  id: 'doc-ba-hist',
  title: 'BA History Unit 1',
  fileName: 'ba-history-1st-notes.txt',
  kind: 'text',
  sizeBytes: 300,
  tags: ['ba', '1st year', 'history', 'notes'],
  examCourse: 'BA',
  examYear: '1st Year',
  examSubject: 'History',
  examMaterialType: 'notes',
  chunkCount: 1,
  createdAt: '2026-12-20T08:00:00.000Z',
  updatedAt: '2026-12-20T08:00:00.000Z',
};

const ahdpDoc: LibraryDocument = {
  id: 'doc-ahdp-anat',
  title: 'AHDP Anatomy Ruminant Notes',
  fileName: 'ahdp-anatomy-2nd-notes.txt',
  kind: 'text',
  sizeBytes: 320,
  tags: ['veterinary ahdp', '2nd year', 'anatomy', 'notes'],
  examCourse: 'Veterinary AHDP',
  examYear: '2nd Year',
  examSubject: 'Anatomy',
  examMaterialType: 'notes',
  chunkCount: 1,
  createdAt: '2026-12-20T08:00:00.000Z',
  updatedAt: '2026-12-20T08:00:00.000Z',
};

const sampleDocs: LibraryDocument[] = [baDoc, ahdpDoc];
const sampleChunks: LibraryChunk[] = [
  {
    id: 'chunk-ba-1',
    documentId: baDoc.id,
    documentTitle: baDoc.title,
    sectionTitle: 'Mauryan Administration',
    chunkIndex: 0,
    text: 'Mauryan Empire used a centralized administration under Chandragupta Maurya and Ashoka.',
    keywords: ['mauryan', 'empire', 'centralized', 'administration', 'chandragupta', 'ashoka'],
  },
  {
    id: 'chunk-ahdp-1',
    documentId: ahdpDoc.id,
    documentTitle: ahdpDoc.title,
    sectionTitle: 'Ruminant Stomach',
    chunkIndex: 0,
    text: 'The ruminant stomach has four chambers: rumen, reticulum, omasum, and abomasum.',
    keywords: ['ruminant', 'stomach', 'four', 'chambers', 'rumen', 'reticulum', 'omasum', 'abomasum'],
  },
];

test('Exam Prep Integration: searches uploaded material first, isolates AHDP from BA, cites file name, and notes live search unavailable', async () => {
  const workspace = makeWorkspace();
  const examAgent = workspace.agents.find((a) => a.id === 'exam_prep')!;
  let capturedSystemInstruction = '';

  const mockClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        capturedSystemInstruction = String(
          (params as { config?: { systemInstruction?: string } }).config?.systemInstruction ?? ''
        );
        return makeTextResponse(
          'Source: ahdp-anatomy-2nd-notes.txt (Section: Ruminant Stomach). Ruminant stomach ke 4 parts hote hain.'
        );
      },
      generateContentStream: async () => {
        throw new Error('Unexpected stream call');
      },
    },
  };

  const result = await runAgentTurn({
    agent: examAgent,
    prompt: 'Explain ruminant stomach from AHDP 2nd year notes in Hinglish',
    history: [],
    workspace,
    libraryDocuments: sampleDocs,
    libraryChunks: sampleChunks,
    geminiClient: mockClient,
    tavilyConfiguredFn: () => false,
    retryDelayMs: 0,
  });

  // Must retrieve AHDP doc automatically without the user saying "library"
  assert.match(capturedSystemInstruction, /ahdp-anatomy-2nd-notes\.txt/);
  assert.match(capturedSystemInstruction, /Veterinary AHDP · 2nd Year · Anatomy · Notes/);
  assert.match(capturedSystemInstruction, /UPLOADED MATERIAL FIRST/);
  assert.match(capturedSystemInstruction, /NO GUESSING RULE/);
  assert.match(capturedSystemInstruction, /LIVE SEARCH UNAVAILABLE/);

  // Must NOT leak BA History chunk into the AHDP 2nd year prompt
  assert.doesNotMatch(capturedSystemInstruction, /ba-history-1st-notes\.txt/);
  assert.doesNotMatch(capturedSystemInstruction, /Mauryan Empire/);

  assert.equal(result.libraryCitations?.length, 1);
  assert.equal(result.libraryCitations?.[0].documentId, 'doc-ahdp-anat');
});

test('Exam Prep Integration: warns general knowledge when matching exam material is absent and enforces study plan no-guessing', async () => {
  const workspace = makeWorkspace();
  const examAgent = workspace.agents.find((a) => a.id === 'exam_prep')!;
  let capturedSystemInstruction = '';

  const mockClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        capturedSystemInstruction = String(
          (params as { config?: { systemInstruction?: string } }).config?.systemInstruction ?? ''
        );
        return makeTextResponse(
          'Yeh mere uploaded material mein nahi mila. Please share your exact exam date for a study plan.'
        );
      },
      generateContentStream: async () => {
        throw new Error('Unexpected stream call');
      },
    },
  };

  const result = await runAgentTurn({
    agent: examAgent,
    prompt: 'Make a study plan from my BA 3rd year old question paper for next month exam date',
    history: [],
    workspace,
    libraryDocuments: sampleDocs,
    libraryChunks: sampleChunks,
    geminiClient: mockClient,
    tavilyConfiguredFn: () => false,
    retryDelayMs: 0,
  });

  assert.match(capturedSystemInstruction, /MODE \(Study Plan by Exam Date\)/);
  assert.match(capturedSystemInstruction, /UPLOADED MATERIAL NOT FOUND/);
  assert.match(capturedSystemInstruction, /general knowledge par based hai/);
  assert.match(capturedSystemInstruction, /NEVER invent, guess, or assume exam dates/);
  assert.match(capturedSystemInstruction, /LIVE SEARCH UNAVAILABLE/);
  assert.doesNotMatch(capturedSystemInstruction, /ahdp-anatomy-2nd-notes\.txt/);
  assert.doesNotMatch(capturedSystemInstruction, /ba-history-1st-notes\.txt/);
  assert.equal(result.libraryCitations?.length ?? 0, 0);
});
