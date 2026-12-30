import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TAVILY_SEARCH_URL,
  isTavilyConfigured,
  searchTavily,
} from './tavilySearch.ts';
import { runAgentTurn } from './agentEngine.ts';
import { DEFAULT_AGENTS } from '../src/shared/agents.ts';
import { createSearchGroundingCooldownController } from '../src/shared/quotaGuardUtils.ts';
import type { WorkspaceState } from '../src/shared/types.ts';

function makeWorkspace(): WorkspaceState {
  const now = new Date().toISOString();
  return {
    activeSessionId: 'session_test',
    sessions: [
      {
        id: 'session_test',
        title: 'Research Chat',
        chatMode: 'research',
        activeAgentId: 'research',
        messages: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
    agents: DEFAULT_AGENTS.map((a) => ({ ...a })),
    memories: [],
    tasks: [],
    notes: [],
    pendingActions: [],
    agentRuns: [],
    voiceSettings: {
      ttsEnabled: false,
      ttsEngine: 'browser',
      voiceName: 'Puck',
      autoSendVoice: false,
      handsFreeMode: false,
      speechRate: 1,
    },
    securitySettings: {
      requireExternalApproval: true,
      requireMemoryApproval: false,
      allowWebGrounding: true,
      liteMode: false,
      showFollowUps: false,
    },
    lastBackupAt: null,
  };
}

test('isTavilyConfigured rejects empty and placeholder keys', () => {
  assert.equal(isTavilyConfigured(''), false);
  assert.equal(isTavilyConfigured('   '), false);
  assert.equal(isTavilyConfigured('MY_TAVILY_API_KEY'), false);
  assert.equal(isTavilyConfigured('tvly-real-looking-key'), true);
});

test('searchTavily returns verified sources, filters invalid URLs, and handles errors safely', async () => {
  const missing = await searchTavily({ query: 'India news', apiKey: '' });
  assert.equal(missing.ok, false);
  assert.equal(missing.notConfigured, true);

  let calledUrl = '';
  let calledAuth = '';
  const okRes = await searchTavily({
    query: 'Latest AI news',
    apiKey: 'tvly-test-key',
    fetchFn: (async (url: string, init?: RequestInit) => {
      calledUrl = url;
      calledAuth = String(
        (init?.headers as Record<string, string>)?.Authorization ?? ''
      );
      return new Response(
        JSON.stringify({
          answer: 'Major AI updates released today.',
          results: [
            {
              title: 'Tech News Daily',
              url: 'https://example.com/ai-news',
              content: 'Summary of today update.',
              score: 0.92,
            },
            {
              title: 'Bad URL Entry',
              url: 'javascript:alert(1)',
              content: 'Must be filtered out.',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  });

  assert.equal(calledUrl, TAVILY_SEARCH_URL);
  assert.equal(calledAuth, 'Bearer tvly-test-key');
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.sources.length, 1);
    assert.equal(okRes.sources[0].uri, 'https://example.com/ai-news');
    assert.ok(okRes.formattedContext.includes('https://example.com/ai-news'));
  }

  const rateLimited = await searchTavily({
    query: 'Latest AI news',
    apiKey: 'tvly-test-key',
    fetchFn: (async () =>
      new Response(JSON.stringify({ detail: { error: 'Quota exceeded' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch,
  });
  assert.equal(rateLimited.ok, false);
  if (!rateLimited.ok) {
    assert.equal(rateLimited.statusCode, 429);
    assert.ok(rateLimited.error.includes('429'));
  }
});

test('agentEngine falls back to live Tavily search with real source links when Google Search grounding returns 429', async () => {
  const researchAgent = DEFAULT_AGENTS.find((a) => a.id === 'research')!;
  const workspace = makeWorkspace();
  const cooldown = createSearchGroundingCooldownController();
  let callIndex = 0;

  const mockGemini = {
    models: {
      generateContent: async (params: Record<string, unknown>) => {
        callIndex += 1;
        const cfg = params.config as { tools?: unknown[] } | undefined;
        const hasSearchTool = Array.isArray(cfg?.tools)
          ? cfg.tools.some((t) => Boolean((t as { googleSearch?: unknown }).googleSearch))
          : false;
        if (hasSearchTool) {
          const err = new Error(
            'You exceeded your current quota, please check your plan and billing details.'
          ) as Error & { status?: number };
          err.status = 429;
          throw err;
        }
        return {
          text: 'Live headline summary from Tavily.\n\nSources:\n- https://example.com/live-headline',
          candidates: [{ content: { parts: [{ text: 'Live headline summary.' }] } }],
        };
      },
      generateContentStream: async () => {
        throw new Error('not used');
      },
    },
  };

  let tavilyCalled = 0;
  const result = await runAgentTurn({
    agent: researchAgent,
    prompt: 'Latest India news headline today',
    history: [],
    workspace,
    researchMode: 'quick',
    retryDelayMs: 0,
    geminiClient: mockGemini as never,
    searchGroundingCooldown: cooldown,
    tavilyConfiguredFn: () => true,
    tavilySearchFn: async ({ query }) => {
      tavilyCalled += 1;
      return {
        ok: true,
        query,
        answer: 'Top headline verified via Tavily.',
        results: [
          {
            title: 'India Live Desk',
            url: 'https://example.com/live-headline',
            content: 'Verified live news update.',
          },
        ],
        sources: [
          { title: 'India Live Desk', uri: 'https://example.com/live-headline' },
        ],
        formattedContext:
          'LIVE WEB SEARCH RESULTS (provider: Tavily)\nURL: https://example.com/live-headline',
      };
    },
  });

  assert.equal(tavilyCalled, 1);
  assert.ok(callIndex >= 2);
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].uri, 'https://example.com/live-headline');
  assert.ok(result.toolsUsed.some((t) => t.name === 'tavily_web_search' && t.verified));
  assert.equal(result.replyText.includes('Live search is not available'), false);
});
