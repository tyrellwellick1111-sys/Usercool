import {
  classifyProviderError,
  redactSecretPatterns,
  type ProviderLastError,
  type ProviderStatusInfo,
} from '../../src/shared/providerUtils.ts';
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

export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';
export const GROQ_CHAT_COMPLETIONS_URL =
  'https://api.groq.com/openai/v1/chat/completions';
export const DEFAULT_GROQ_TIMEOUT_MS = 30_000;

export interface GroqProviderOptions {
  getApiKey?: () => string;
  getModel?: () => string;
  fetchFn?: typeof fetch;
  quotaTracker?: DailyQuotaTracker;
}

function readEnvGroqKey(): string {
  const raw = process.env.GROQ_API_KEY?.trim() ?? '';
  if (!raw || raw === 'MY_GROQ_API_KEY') return '';
  return raw;
}

function readEnvGroqModel(): string {
  return process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL;
}

export function createGroqProvider(
  options: GroqProviderOptions = {}
): ProviderAdapter {
  const getApiKey = options.getApiKey ?? readEnvGroqKey;
  const getModel = options.getModel ?? readEnvGroqModel;
  const fetchFn = options.fetchFn ?? fetch;
  const quotaTracker = options.quotaTracker ?? createDailyQuotaTracker();
  let lastError: ProviderLastError | null = null;

  return {
    id: 'groq',
    displayName: 'Groq',
    billingTier: 'free',

    isConfigured(): boolean {
      return Boolean(getApiKey());
    },

    getStatus(): ProviderStatusInfo {
      const configured = Boolean(getApiKey());
      const model = getModel();
      const quotaSnap = quotaTracker.getSnapshot(new Date());
      const availability = !configured
        ? 'not_configured'
        : lastError?.kind === 'quota'
          ? 'quota_exhausted'
          : lastError
            ? 'error'
            : 'connected';

      return {
        id: 'groq',
        displayName: 'Groq',
        model,
        billingTier: 'free',
        connected: configured,
        configured,
        enabledByConfig: true,
        availability,
        configStatus: configured
          ? 'GROQ_API_KEY configured in server secrets (free tier)'
          : 'GROQ_API_KEY not set in server secrets',
        requiresApprovalForPaidUse: false,
        supportsManualHandoff: false,
        supportsLiveCalls: true,
        supportsPrivateMode: false,
        missingRequirements: configured
          ? []
          : [
              'Create a free Groq account at console.groq.com',
              'Set GROQ_API_KEY in server-side environment secrets',
            ],
        lastError,
        quota: {
          dateIst: quotaSnap.dateIst,
          totalCalls: quotaSnap.totalCalls,
          errors429Count: quotaSnap.errors429Count,
          last429At: quotaSnap.last429At,
          note: 'Free tier limits apply per org/model (check console.groq.com/settings/limits).',
        },
      };
    },

    async generateText(
      req: ProviderGenerateRequest
    ): Promise<ProviderGenerateResult> {
      const model = getModel();

      if (req.privateMode && !req.allowTextOnlyInPrivateMode) {
        return {
          ok: false,
          providerId: 'groq',
          model,
          errorKind: 'private_mode_blocked',
          error:
            'Private Mode is ON. External non-Gemini providers are blocked in Private Mode.',
          statusCode: 403,
        };
      }

      if (req.hasAttachment && !req.attachmentApproved) {
        return {
          ok: false,
          providerId: 'groq',
          model,
          errorKind: 'private_mode_blocked',
          error:
            'Private files and attachments are never sent to Groq without your explicit approval.',
          statusCode: 403,
        };
      }

      const apiKey = getApiKey();
      if (!apiKey) {
        return {
          ok: false,
          providerId: 'groq',
          model,
          errorKind: 'not_connected',
          error:
            'Groq is not connected yet. Add GROQ_API_KEY to server-side secrets to enable free runtime fallback.',
          statusCode: 503,
          missingRequirements: [
            'Free Groq account',
            'GROQ_API_KEY in server-side secrets',
          ],
        };
      }

      const controller = new AbortController();
      const timeoutMs = req.timeoutMs ?? DEFAULT_GROQ_TIMEOUT_MS;
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        quotaTracker.recordCall(model);
        const messages: Array<{ role: 'system' | 'user'; content: string }> = [
          {
            role: 'system',
            content: applyUserDefinedRealityRule(req.systemInstruction),
          },
          { role: 'user', content: req.prompt },
        ];

        const response = await fetchFn(GROQ_CHAT_COMPLETIONS_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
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
            providerId: 'groq',
            model,
            errorKind: classified.kind,
            error: classified.message,
            statusCode: response.status,
          };
        }

        const text = String(payload?.choices?.[0]?.message?.content ?? '').trim();
        lastError = null;
        return {
          ok: true,
          providerId: 'groq',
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
          providerId: 'groq',
          model,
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
