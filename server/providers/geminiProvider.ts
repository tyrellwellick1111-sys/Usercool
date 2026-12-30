import {
  classifyProviderError,
  type ProviderLastError,
  type ProviderStatusInfo,
} from '../../src/shared/providerUtils.ts';
import { applyUserDefinedRealityRule } from '../../src/shared/memoryRealityUtils.ts';
import {
  type DailyQuotaTracker,
  serverQuotaTracker,
} from '../../src/shared/quotaGuardUtils.ts';
import {
  ai,
  DEFAULT_GEMINI_TIMEOUT_MS,
  type GeminiClientLike,
  isGeminiConfigured,
  withTimeout,
} from '../geminiClient.ts';
import type {
  ProviderAdapter,
  ProviderGenerateRequest,
  ProviderGenerateResult,
} from './types.ts';

export interface GeminiProviderOptions {
  client?: GeminiClientLike;
  isConfiguredFn?: () => boolean;
  getModelFn?: () => string;
  quotaTracker?: DailyQuotaTracker;
}

export function createGeminiProvider(
  options: GeminiProviderOptions = {}
): ProviderAdapter {
  const client = options.client ?? (ai as unknown as GeminiClientLike);
  const checkConfigured = options.isConfiguredFn ?? isGeminiConfigured;
  const getModel = options.getModelFn ?? (() => 'gemini-3.5-flash-lite');
  const quotaTracker = options.quotaTracker ?? serverQuotaTracker;
  let lastError: ProviderLastError | null = null;

  return {
    id: 'gemini',
    displayName: 'Gemini',
    billingTier: 'free',

    isConfigured(): boolean {
      return checkConfigured();
    },

    getStatus(): ProviderStatusInfo {
      const configured = checkConfigured();
      const quotaSnap = quotaTracker.getSnapshot(new Date());
      const model = getModel();
      const availability = !configured
        ? 'not_configured'
        : lastError?.kind === 'quota'
          ? 'quota_exhausted'
          : lastError
            ? 'error'
            : 'connected';

      return {
        id: 'gemini',
        displayName: 'Gemini',
        model,
        billingTier: 'free',
        connected: configured,
        configured,
        enabledByConfig: true,
        availability,
        configStatus: configured
          ? 'GEMINI_API_KEY configured in server secrets'
          : 'GEMINI_API_KEY not set in server secrets',
        requiresApprovalForPaidUse: false,
        supportsManualHandoff: false,
        supportsLiveCalls: true,
        supportsPrivateMode: true,
        missingRequirements: configured
          ? []
          : ['Set GEMINI_API_KEY in server-side environment secrets'],
        lastError,
        quota: {
          dateIst: quotaSnap.dateIst,
          totalCalls: quotaSnap.totalCalls,
          errors429Count: quotaSnap.errors429Count,
          last429At: quotaSnap.last429At,
          note: 'Tracked in memory since last server start (resets at IST midnight).',
        },
      };
    },

    async generateText(
      req: ProviderGenerateRequest
    ): Promise<ProviderGenerateResult> {
      const model = getModel();
      if (!checkConfigured()) {
        return {
          ok: false,
          providerId: 'gemini',
          model,
          errorKind: 'not_connected',
          error: 'Gemini is not configured. Set GEMINI_API_KEY in server secrets.',
          statusCode: 503,
          missingRequirements: ['GEMINI_API_KEY in server secrets'],
        };
      }

      try {
        quotaTracker.recordCall(model);
        const res = await withTimeout(
          client.models.generateContent({
            model,
            contents: req.prompt,
            config: {
              systemInstruction: applyUserDefinedRealityRule(req.systemInstruction),
              ...(typeof req.maxTokens === 'number'
                ? { maxOutputTokens: req.maxTokens }
                : {}),
              ...(typeof req.temperature === 'number'
                ? { temperature: req.temperature }
                : {}),
            },
          }),
          req.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS,
          'Gemini request'
        );
        const text = String(res.text ?? '').trim();
        lastError = null;
        return {
          ok: true,
          providerId: 'gemini',
          model,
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
          providerId: 'gemini',
          model,
          errorKind: classified.kind,
          error: classified.message,
          statusCode:
            classified.kind === 'quota' || classified.kind === 'rate_limit'
              ? 429
              : classified.kind === 'auth'
                ? 401
                : classified.kind === 'timeout'
                  ? 504
                  : 502,
        };
      }
    },
  };
}
