import {
  classifyProviderError,
  DEFAULT_OPENROUTER_FREE_MODEL,
  filterStrictFreeOpenRouterModels,
  isStrictFreeOpenRouterModel,
  redactSecretPatterns,
  type ProviderLastError,
  type ProviderStatusInfo,
} from '../../src/shared/providerUtils.ts';
import type { OpenRouterFreeModel } from '../../src/shared/types.ts';
import { applyUserDefinedRealityRule } from '../../src/shared/memoryRealityUtils.ts';
import {
  createDailyQuotaTracker,
  type DailyQuotaTracker,
} from '../../src/shared/quotaGuardUtils.ts';
import type {
  ProviderAdapter,
  ProviderGenerateRequest,
  ProviderGenerateResult,
} from './types.ts';

export const OPENROUTER_CHAT_COMPLETIONS_URL =
  'https://openrouter.ai/api/v1/chat/completions';
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
export const DEFAULT_OPENROUTER_TIMEOUT_MS = 35_000;
export const OPENROUTER_MODELS_CACHE_TTL_MS = 5 * 60 * 1000;

export interface OpenRouterFreeModelsResult {
  ok: boolean;
  models: OpenRouterFreeModel[];
  fromCache: boolean;
  fetchedAt: string | null;
  error?: string;
}

export interface OpenRouterProviderAdapter extends ProviderAdapter {
  fetchFreeModels(opts?: {
    forceRefresh?: boolean;
  }): Promise<OpenRouterFreeModelsResult>;
  isKnownPaidModel(modelId: string): boolean;
}

export interface OpenRouterProviderOptions {
  getApiKey?: () => string;
  getModel?: () => string;
  fetchFn?: typeof fetch;
  quotaTracker?: DailyQuotaTracker;
  appUrl?: string;
}

function readEnvOpenRouterKey(): string {
  const raw = process.env.OPENROUTER_API_KEY?.trim() ?? '';
  if (!raw || raw === 'MY_OPENROUTER_API_KEY') return '';
  return raw;
}

function readEnvOpenRouterModel(): string {
  const raw = process.env.OPENROUTER_MODEL?.trim() ?? '';
  return raw || DEFAULT_OPENROUTER_FREE_MODEL;
}

export function createOpenRouterProvider(
  options: OpenRouterProviderOptions = {}
): OpenRouterProviderAdapter {
  const getApiKey = options.getApiKey ?? readEnvOpenRouterKey;
  const getModel = options.getModel ?? readEnvOpenRouterModel;
  const fetchFn = options.fetchFn ?? fetch;
  const quotaTracker = options.quotaTracker ?? createDailyQuotaTracker();
  const appUrl =
    options.appUrl ?? (process.env.APP_URL?.trim() || 'http://localhost:3000');

  let lastError: ProviderLastError | null = null;
  let cachedFreeModels: OpenRouterFreeModel[] = [];
  let cachedFetchedAtMs = 0;
  let cachedFetchedAtIso: string | null = null;
  const knownPaidModelIds = new Set<string>();

  const getFallbackList = (): OpenRouterFreeModel[] =>
    cachedFreeModels.length > 0
      ? cachedFreeModels
      : [
          {
            id: DEFAULT_OPENROUTER_FREE_MODEL,
            name: 'Google: Gemma 4 31B (free)',
            contextLength: 262144,
            pricing: { prompt: '0', completion: '0' },
          },
        ];

  return {
    id: 'openrouter',
    displayName: 'OpenRouter',
    billingTier: 'free',

    isConfigured(): boolean {
      return Boolean(getApiKey());
    },

    isKnownPaidModel(modelId: string): boolean {
      const trimmed = String(modelId ?? '').trim();
      return Boolean(trimmed && knownPaidModelIds.has(trimmed));
    },

    async fetchFreeModels(opts?: {
      forceRefresh?: boolean;
    }): Promise<OpenRouterFreeModelsResult> {
      const nowMs = Date.now();
      const cacheFresh =
        !opts?.forceRefresh &&
        cachedFreeModels.length > 0 &&
        nowMs - cachedFetchedAtMs < OPENROUTER_MODELS_CACHE_TTL_MS;

      if (cacheFresh) {
        return {
          ok: true,
          models: cachedFreeModels,
          fromCache: true,
          fetchedAt: cachedFetchedAtIso,
        };
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const apiKey = getApiKey();
        const headers: Record<string, string> = {
          Accept: 'application/json',
        };
        if (apiKey) {
          headers.Authorization = `Bearer ${apiKey}`;
        }

        const response = await fetchFn(OPENROUTER_MODELS_URL, {
          method: 'GET',
          headers,
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`OpenRouter models HTTP ${response.status}`);
        }
        const payload = (await response.json().catch(() => ({}))) as {
          data?: unknown;
        };
        const rawData = Array.isArray(payload.data) ? payload.data : [];

        // Record non-free / paid models so they can always be rejected cleanly.
        knownPaidModelIds.clear();
        for (const entry of rawData) {
          if (!entry || typeof entry !== 'object') continue;
          const rec = entry as Record<string, unknown>;
          const id = typeof rec.id === 'string' ? rec.id.trim() : '';
          if (!id) continue;
          const pricing =
            rec.pricing && typeof rec.pricing === 'object'
              ? (rec.pricing as Record<string, unknown>)
              : null;
          if (!isStrictFreeOpenRouterModel(id, pricing)) {
            knownPaidModelIds.add(id);
          }
        }

        const strictFree = filterStrictFreeOpenRouterModels(rawData);
        if (strictFree.length === 0) {
          return {
            ok: false,
            models: getFallbackList(),
            fromCache: true,
            fetchedAt: cachedFetchedAtIso,
            error: 'OpenRouter returned no models ending in ":free".',
          };
        }

        cachedFreeModels = strictFree;
        cachedFetchedAtMs = nowMs;
        cachedFetchedAtIso = new Date(nowMs).toISOString();
        return {
          ok: true,
          models: strictFree,
          fromCache: false,
          fetchedAt: cachedFetchedAtIso,
        };
      } catch (err) {
        const classified = classifyProviderError(err);
        return {
          ok: false,
          models: getFallbackList(),
          fromCache: true,
          fetchedAt: cachedFetchedAtIso,
          error: redactSecretPatterns(classified.message),
        };
      } finally {
        clearTimeout(timer);
      }
    },

    getStatus(): ProviderStatusInfo {
      const configured = Boolean(getApiKey());
      const rawModel = getModel().trim();
      const model = isStrictFreeOpenRouterModel(rawModel)
        ? rawModel
        : DEFAULT_OPENROUTER_FREE_MODEL;
      const quotaSnap = quotaTracker.getSnapshot(new Date());
      const availability = !configured
        ? 'not_configured'
        : lastError?.kind === 'quota'
          ? 'quota_exhausted'
          : lastError
            ? 'error'
            : 'connected';

      return {
        id: 'openrouter',
        displayName: 'OpenRouter',
        model,
        billingTier: 'free',
        connected: configured,
        configured,
        enabledByConfig: true,
        availability,
        configStatus: configured
          ? 'OPENROUTER_API_KEY configured in server secrets (:free models only)'
          : 'OPENROUTER_API_KEY not set in server secrets',
        requiresApprovalForPaidUse: false,
        supportsManualHandoff: false,
        supportsLiveCalls: true,
        supportsPrivateMode: false,
        missingRequirements: configured
          ? []
          : [
              'Create a free OpenRouter account at openrouter.ai',
              'Set OPENROUTER_API_KEY in server-side environment secrets',
            ],
        lastError,
        quota: {
          dateIst: quotaSnap.dateIst,
          totalCalls: quotaSnap.totalCalls,
          errors429Count: quotaSnap.errors429Count,
          last429At: quotaSnap.last429At,
          note: 'Strictly restricted to models ending in ":free". Paid models are always blocked.',
        },
      };
    },

    async generateText(
      req: ProviderGenerateRequest
    ): Promise<ProviderGenerateResult> {
      const requestedModel = String(req.model ?? getModel() ?? '').trim();

      // 1. Private Mode: send NOTHING to OpenRouter.
      if (req.privateMode) {
        return {
          ok: false,
          providerId: 'openrouter',
          model: isStrictFreeOpenRouterModel(requestedModel)
            ? requestedModel
            : DEFAULT_OPENROUTER_FREE_MODEL,
          errorKind: 'private_mode_blocked',
          error: 'Private Mode is ON: nothing is sent to OpenRouter.',
          statusCode: 403,
        };
      }

      // 2. Files and attachments: never sent to OpenRouter.
      if (req.hasAttachment) {
        return {
          ok: false,
          providerId: 'openrouter',
          model: isStrictFreeOpenRouterModel(requestedModel)
            ? requestedModel
            : DEFAULT_OPENROUTER_FREE_MODEL,
          errorKind: 'private_mode_blocked',
          error: 'Files and attachments are never sent to OpenRouter.',
          statusCode: 403,
        };
      }

      // 3. Strict free-only model enforcement: never call a paid or non-:free model.
      if (
        !isStrictFreeOpenRouterModel(requestedModel) ||
        knownPaidModelIds.has(requestedModel)
      ) {
        return {
          ok: false,
          providerId: 'openrouter',
          model: requestedModel || DEFAULT_OPENROUTER_FREE_MODEL,
          errorKind: 'paid_approval_required',
          error:
            'Blocked: only OpenRouter models ending in ":free" are allowed. Paid models are never called.',
          statusCode: 403,
        };
      }

      const apiKey = getApiKey();
      if (!apiKey) {
        return {
          ok: false,
          providerId: 'openrouter',
          model: requestedModel,
          errorKind: 'not_connected',
          error:
            'OpenRouter is not connected yet. Add OPENROUTER_API_KEY to server-side secrets to use free models.',
          statusCode: 503,
          missingRequirements: [
            'Free OpenRouter account (openrouter.ai)',
            'OPENROUTER_API_KEY in server-side secrets',
          ],
        };
      }

      const controller = new AbortController();
      const timeoutMs = req.timeoutMs ?? DEFAULT_OPENROUTER_TIMEOUT_MS;
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        quotaTracker.recordCall(requestedModel);
        const messages: Array<{ role: 'system' | 'user'; content: string }> = [
          {
            role: 'system',
            content: applyUserDefinedRealityRule(req.systemInstruction),
          },
          { role: 'user', content: req.prompt },
        ];

        const response = await fetchFn(OPENROUTER_CHAT_COMPLETIONS_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'HTTP-Referer': appUrl,
            'X-Title': 'Project Jarvis',
          },
          body: JSON.stringify({
            model: requestedModel,
            messages,
            ...(typeof req.maxTokens === 'number'
              ? { max_tokens: req.maxTokens }
              : {}),
            ...(typeof req.temperature === 'number'
              ? { temperature: req.temperature }
              : {}),
          }),
          signal: controller.signal,
        });

        const payload = (await response.json().catch(() => ({}))) as {
          model?: string;
          choices?: Array<{ message?: { content?: string } }>;
          error?: { message?: string };
        };

        if (!response.ok) {
          const rawErrMsg = payload?.error?.message || `HTTP ${response.status}`;
          const classified = classifyProviderError(
            new Error(redactSecretPatterns(rawErrMsg)),
            response.status
          );
          if (classified.kind === 'quota' || classified.kind === 'rate_limit') {
            quotaTracker.record429();
          }
          lastError = {
            kind: classified.kind,
            message: classified.message,
            at: new Date().toISOString(),
          };
          return {
            ok: false,
            providerId: 'openrouter',
            model: requestedModel,
            errorKind: classified.kind,
            error: classified.message,
            statusCode: response.status,
          };
        }

        const text = String(payload?.choices?.[0]?.message?.content ?? '').trim();
        const answeredModel =
          typeof payload?.model === 'string' && payload.model.trim()
            ? payload.model.trim()
            : requestedModel;
        lastError = null;
        return {
          ok: true,
          providerId: 'openrouter',
          model: answeredModel,
          text,
          billingTier: 'free',
        };
      } catch (err) {
        const classified = classifyProviderError(err);
        if (classified.kind === 'quota' || classified.kind === 'rate_limit') {
          quotaTracker.record429();
        }
        lastError = {
          kind: classified.kind,
          message: classified.message,
          at: new Date().toISOString(),
        };
        return {
          ok: false,
          providerId: 'openrouter',
          model: requestedModel,
          errorKind: classified.kind,
          error: classified.message,
          statusCode:
            classified.kind === 'timeout'
              ? 504
              : classified.kind === 'network'
                ? 503
                : 502,
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
