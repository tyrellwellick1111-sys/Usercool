import type {
  AIProviderId,
  ProviderStatusInfo,
} from '../../src/shared/providerUtils.ts';
import { applyUserDefinedRealityRule } from '../../src/shared/memoryRealityUtils.ts';
import { createGeminiProvider } from './geminiProvider.ts';
import { createGroqProvider } from './groqProvider.ts';
import {
  createOpenRouterProvider,
  type OpenRouterProviderAdapter,
} from './openrouterProvider.ts';
import { createClaudeProvider, createGrokProvider } from './stubProviders.ts';
import type {
  ProviderAdapter,
  ProviderGenerateRequest,
  ProviderGenerateResult,
} from './types.ts';

export interface ProviderRegistry {
  listStatuses(): ProviderStatusInfo[];
  getStatus(id: AIProviderId): ProviderStatusInfo | null;
  getConnectedFreeProviders(excludeId?: AIProviderId): ProviderStatusInfo[];
  getAdapter(id: AIProviderId): ProviderAdapter | null;
  askProvider(
    id: AIProviderId,
    req: ProviderGenerateRequest
  ): Promise<ProviderGenerateResult>;
}

export function createProviderRegistry(
  adapters: ProviderAdapter[]
): ProviderRegistry {
  const map = new Map<AIProviderId, ProviderAdapter>();
  for (const adapter of adapters) {
    map.set(adapter.id, adapter);
  }

  const getConnectedFreeProviders = (
    excludeId?: AIProviderId
  ): ProviderStatusInfo[] => {
    const out: ProviderStatusInfo[] = [];
    for (const adapter of map.values()) {
      if (excludeId && adapter.id === excludeId) continue;
      const status = adapter.getStatus();
      if (
        status.billingTier === 'free' &&
        status.connected &&
        status.supportsLiveCalls
      ) {
        out.push(status);
      }
    }
    return out;
  };

  return {
    listStatuses(): ProviderStatusInfo[] {
      return Array.from(map.values()).map((a) => a.getStatus());
    },

    getStatus(id: AIProviderId): ProviderStatusInfo | null {
      const adapter = map.get(id);
      return adapter ? adapter.getStatus() : null;
    },

    getConnectedFreeProviders,

    getAdapter(id: AIProviderId): ProviderAdapter | null {
      return map.get(id) ?? null;
    },

    async askProvider(
      id: AIProviderId,
      req: ProviderGenerateRequest
    ): Promise<ProviderGenerateResult> {
      const adapter = map.get(id);
      if (!adapter) {
        return {
          ok: false,
          providerId: id,
          model: 'unknown',
          errorKind: 'not_connected',
          error: `Unknown provider "${id}".`,
          statusCode: 404,
          suggestedFreeProviders: getConnectedFreeProviders().map((p) => p.id),
        };
      }

      if (
        req.privateMode &&
        id !== 'gemini' &&
        !(id === 'groq' && req.allowTextOnlyInPrivateMode)
      ) {
        return {
          ok: false,
          providerId: id,
          model: adapter.getStatus().model,
          errorKind: 'private_mode_blocked',
          error:
            'Private Mode is ON. Only the existing Gemini Private Mode behavior is allowed.',
          statusCode: 403,
        };
      }

      const enforcedReq: ProviderGenerateRequest = {
        ...req,
        systemInstruction: applyUserDefinedRealityRule(req.systemInstruction),
      };
      const result = await adapter.generateText(enforcedReq);
      if (
        !result.ok &&
        (result.errorKind === 'quota' ||
          result.errorKind === 'rate_limit' ||
          result.errorKind === 'network' ||
          result.errorKind === 'timeout' ||
          result.errorKind === 'outage' ||
          result.errorKind === 'not_connected' ||
          result.errorKind === 'disabled')
      ) {
        const alternatives = getConnectedFreeProviders(id).map((p) => p.id);
        return {
          ...result,
          suggestedFreeProviders: alternatives,
        };
      }
      return result;
    },
  };
}

export function createDefaultProviderRegistry(options?: {
  getGeminiModel?: () => string;
  openRouterProvider?: OpenRouterProviderAdapter;
}): ProviderRegistry {
  return createProviderRegistry([
    createGeminiProvider({
      getModelFn: options?.getGeminiModel,
    }),
    createGroqProvider(),
    options?.openRouterProvider ?? createOpenRouterProvider(),
    createClaudeProvider(),
    createGrokProvider(),
  ]);
}
