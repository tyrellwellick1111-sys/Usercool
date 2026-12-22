import test from 'node:test';
import assert from 'node:assert/strict';
import type { GenerateContentResponse } from '@google/genai';
import { DEFAULT_AGENTS } from '../src/shared/agents.ts';
import type { WorkspaceState } from '../src/shared/types.ts';
import { runAgentTurn } from './agentEngine.ts';
import type { GeminiClientLike } from './geminiClient.ts';

function makeWorkspace(): WorkspaceState {
  const now = '2026-12-10T08:00:00.000Z';
  return {
    memories: [],
    tasks: [
      {
        id: 'task-existing',
        title: 'Audit tablet battery profile',
        notes: 'Check overnight charging limit',
        priority: 'medium',
        status: 'pending',
        dueLabel: 'Today',
        agentId: 'planner',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'task-keep',
        title: 'Prepare weekly briefing',
        notes: '',
        priority: 'low',
        status: 'pending',
        dueLabel: 'Tomorrow',
        agentId: 'planner',
        createdAt: now,
        updatedAt: now,
      },
    ],
    notes: [],
    pendingActions: [],
    agents: DEFAULT_AGENTS.map((a) => ({ ...a })),
    sessions: [
      {
        id: 'sess-main',
        title: 'Primary Session',
        activeAgentId: 'auto',
        messages: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
    activeSessionId: 'sess-main',
    voiceSettings: {
      ttsEnabled: false,
      ttsEngine: 'gemini',
      voiceName: 'Charon',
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

function makeFunctionResponse(
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>,
  text = ''
): GenerateContentResponse {
  return {
    text,
    functionCalls: calls,
    candidates: [
      {
        content: {
          role: 'model',
          parts: calls.map((call) => ({
            functionCall: {
              id: call.id,
              name: call.name,
              args: call.args,
            },
          })),
        },
      },
    ],
  } as unknown as GenerateContentResponse;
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

test('delete_task fails without faking success on partial or missing task match', async () => {
  const workspace = makeWorkspace();
  const planner = workspace.agents.find((a) => a.id === 'planner')!;
  let round = 0;

  const client: GeminiClientLike = {
    models: {
      generateContent: async () => {
        round += 1;
        if (round === 1) {
          return makeFunctionResponse([
            {
              id: 'fc-del-partial',
              name: 'delete_task',
              args: { identifier: 'Audit tablet', confirmed: true },
            },
          ]);
        }
        return makeTextResponse('No exact task matched "Audit tablet". Nothing was deleted.');
      },
      generateContentStream: async () => {
        throw new Error('Unexpected stream call');
      },
    },
  };

  const result = await runAgentTurn({
    agent: planner,
    prompt: 'Delete the task "Audit tablet"',
    history: [],
    workspace,
    geminiClient: client,
    retryDelayMs: 0,
  });

  assert.deepEqual(result.deletedTaskIds, []);
  assert.equal(result.queuedActions.length, 0);
  const delTool = result.toolsUsed.find((t) => t.name === 'delete_task');
  assert.equal(delTool?.status, 'failed');
  assert.equal(delTool?.verified, false);
});

test('delete_task asks for chat confirmation before deleting even if model sends confirmed=true without prior confirmation', async () => {
  const workspace = makeWorkspace();
  const planner = workspace.agents.find((a) => a.id === 'planner')!;
  let round = 0;

  const client: GeminiClientLike = {
    models: {
      generateContent: async () => {
        round += 1;
        if (round === 1) {
          return makeFunctionResponse([
            {
              id: 'fc-del-exact',
              name: 'delete_task',
              args: { identifier: 'Audit tablet battery profile', confirmed: true },
            },
          ]);
        }
        return makeTextResponse(
          'Please confirm in chat if you want me to permanently delete "Audit tablet battery profile" (task-existing).'
        );
      },
      generateContentStream: async () => {
        throw new Error('Unexpected stream call');
      },
    },
  };

  const result = await runAgentTurn({
    agent: planner,
    prompt: 'Delete task Audit tablet battery profile',
    history: [],
    workspace,
    geminiClient: client,
    retryDelayMs: 0,
  });

  assert.deepEqual(result.deletedTaskIds, []);
  assert.equal(result.queuedActions.length, 1);
  assert.equal(result.queuedActions[0].actionType, 'delete_task');
  assert.equal(result.queuedActions[0].payload.taskId, 'task-existing');
  const delTool = result.toolsUsed.find((t) => t.name === 'delete_task');
  assert.equal(delTool?.status, 'queued');
  assert.equal(delTool?.verified, true);
});

test('delete_task removes task and marks VERIFIED once user confirms in chat', async () => {
  const workspace = makeWorkspace();
  const planner = workspace.agents.find((a) => a.id === 'planner')!;
  let round = 0;

  const client: GeminiClientLike = {
    models: {
      generateContent: async () => {
        round += 1;
        if (round === 1) {
          return makeFunctionResponse([
            {
              id: 'fc-del-confirmed',
              name: 'delete_task',
              args: { identifier: 'task-existing', confirmed: true },
            },
          ]);
        }
        return makeTextResponse('Deleted and verified removal of task-existing.');
      },
      generateContentStream: async () => {
        throw new Error('Unexpected stream call');
      },
    },
  };

  const result = await runAgentTurn({
    agent: planner,
    prompt: 'Yes, confirm delete task-existing',
    history: [
      { role: 'user', content: 'Delete task Audit tablet battery profile' },
      {
        role: 'assistant',
        content:
          'Please confirm in chat if you want to permanently delete task "Audit tablet battery profile" (ID: task-existing).',
      },
    ],
    workspace,
    geminiClient: client,
    retryDelayMs: 0,
  });

  assert.deepEqual(result.deletedTaskIds, ['task-existing']);
  assert.equal(result.queuedActions.length, 0);
  const delTool = result.toolsUsed.find((t) => t.name === 'delete_task');
  assert.equal(delTool?.status, 'verified');
  assert.equal(delTool?.verified, true);
  assert.equal(delTool?.detail?.includes('Verified task task-existing removed'), true);
});
