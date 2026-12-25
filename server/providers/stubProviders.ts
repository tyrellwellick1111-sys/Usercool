import type {
  ProviderLastError,
  ProviderStatusInfo,
} from '../../src/shared/providerUtils.ts';
import type {
  ProviderAdapter,
  ProviderGenerateRequest,
  ProviderGenerateResult,
} from './types.ts';

export interface StubProviderEnvOptions {
  getApiKey?: () => string;
  isEnabled?: () => boolean;
  getModel?: () => string;
}

function readCleanKey(envName: string, placeholder: string): string {
  const raw = process.env[envName]?.trim() ?? '';
  if (!raw || raw === placeholder) return '';
  return raw;
}

export function createClaudeProvider(
  options: StubProviderEnvOptions = {}
): ProviderAdapter {
  const getApiKey =
    options.getApiKey ?? (() => readCleanKey('ANTHROPIC_API_KEY', 'MY_ANTHROPIC_API_KEY'));
  const isEnabled =
    options.isEnabled ?? (() => process.env.ENABLE_PAID_CLAUDE_API === 'true');
  const getModel =
    options.getModel ?? (() => process.env.CLAUDE_MODEL?.trim() || 'manual-handoff');
  const lastError: ProviderLastError | null = null;

  return {
    id: 'claude',
    displayName: 'Claude',
    billingTier: 'manual',

    isConfigured(): boolean {
      // Paid API counts as configured only when explicitly enabled AND key is present
      return isEnabled() && Boolean(getApiKey());
    },

    getStatus(): ProviderStatusInfo {
      const enabled = isEnabled();
      const hasKey = Boolean(getApiKey());
      const model = enabled && hasKey ? getModel() : 'manual-handoff';
      const missing: string[] = [];
      if (!enabled) {
        missing.push('ENABLE_PAID_CLAUDE_API=true in server secrets (disabled by default)');
      }
      if (!hasKey) {
        missing.push('Anthropic account with billing and ANTHROPIC_API_KEY in server secrets');
      }

      return {
        id: 'claude',
        displayName: 'Claude',
        model,
        billingTier: enabled ? 'paid' : 'manual',
        // Never pretend live API is connected while disabled or missing key
        connected: false,
        configured: enabled && hasKey,
        enabledByConfig: enabled,
        availability: enabled ? (hasKey ? 'disabled_by_config' : 'not_configured') : 'manual_only',
        configStatus: enabled
          ? hasKey
            ? 'Claude API key detected; live adapter remains off until enabled and approved per use.'
            : 'ENABLE_PAID_CLAUDE_API is true, but ANTHROPIC_API_KEY is not set.'
          : 'Manual handoff mode only (Rs 0). Paid Claude API is disabled by default.',
        requiresApprovalForPaidUse: true,
        supportsManualHandoff: true,
        supportsLiveCalls: false,
        supportsPrivateMode: false,
        missingRequirements: missing,
        lastError,
        quota: null,
      };
    },

    async generateText(
      req: ProviderGenerateRequest
    ): Promise<ProviderGenerateResult> {
      const model = isEnabled() && getApiKey() ? getModel() : 'manual-handoff';

      if (req.privateMode) {
        return {
          ok: false,
          providerId: 'claude',
          model,
          errorKind: 'private_mode_blocked',
          error:
            'Private Mode is ON. Prompts and files are not sent to Claude in Private Mode.',
          statusCode: 403,
        };
      }

      if (req.hasAttachment && !req.attachmentApproved) {
        return {
          ok: false,
          providerId: 'claude',
          model,
          errorKind: 'private_mode_blocked',
          error:
            'Private files are never sent to Claude without your explicit approval.',
          statusCode: 403,
        };
      }

      if (!isEnabled()) {
        return {
          ok: false,
          providerId: 'claude',
          model,
          errorKind: 'disabled',
          error:
            'Claude API is disabled by default to keep cost at Rs 0. Use Manual Handoff ("Send to Claude" + "Paste reply") instead.',
          statusCode: 403,
          missingRequirements: [
            'Manual handoff requires nothing (Rs 0)',
            'Live API requires Anthropic account, ANTHROPIC_API_KEY, ENABLE_PAID_CLAUDE_API=true, billing, and per-use approval',
          ],
        };
      }

      if (!getApiKey()) {
        return {
          ok: false,
          providerId: 'claude',
          model,
          errorKind: 'not_connected',
          error: 'Claude is not connected. ANTHROPIC_API_KEY is not set in server secrets.',
          statusCode: 503,
          missingRequirements: ['ANTHROPIC_API_KEY in server secrets', 'Anthropic billing'],
        };
      }

      if (!req.paidUseApproved) {
        return {
          ok: false,
          providerId: 'claude',
          model,
          errorKind: 'paid_approval_required',
          error:
            'Claude API can incur charges. Explicit per-use approval is required before any paid API call.',
          statusCode: 403,
        };
      }

      return {
        ok: false,
        providerId: 'claude',
        model,
        errorKind: 'disabled',
        error:
          'Claude live API calls are intentionally turned off in this Rs 0 build. Use Manual Handoff mode to copy your prompt and paste Claude’s reply.',
        statusCode: 501,
      };
    },
  };
}

export function createGrokProvider(
  options: StubProviderEnvOptions = {}
): ProviderAdapter {
  const getApiKey =
    options.getApiKey ?? (() => readCleanKey('XAI_API_KEY', 'MY_XAI_API_KEY'));
  const isEnabled =
    options.isEnabled ?? (() => process.env.ENABLE_PAID_GROK_API === 'true');
  const getModel =
    options.getModel ?? (() => process.env.GROK_MODEL?.trim() || 'not-connected');
  const lastError: ProviderLastError | null = null;

  return {
    id: 'grok',
    displayName: 'Grok',
    billingTier: 'paid',

    isConfigured(): boolean {
      return isEnabled() && Boolean(getApiKey());
    },

    getStatus(): ProviderStatusInfo {
      const enabled = isEnabled();
      const hasKey = Boolean(getApiKey());
      const missing: string[] = [
        'xAI account (console.x.ai)',
        'XAI_API_KEY in server-side environment secrets',
        'Possible paid API billing',
      ];
      if (!enabled) {
        missing.push('ENABLE_PAID_GROK_API=true in server secrets (disabled by default)');
      }

      return {
        id: 'grok',
        displayName: 'Grok',
        model: enabled && hasKey ? getModel() : 'not-connected',
        billingTier: 'paid',
        connected: false,
        configured: enabled && hasKey,
        enabledByConfig: enabled,
        availability: enabled ? (hasKey ? 'disabled_by_config' : 'not_configured') : 'not_configured',
        configStatus:
          'Grok is not connected. Requires an xAI account, XAI_API_KEY, possible paid cost, and explicit approval.',
        requiresApprovalForPaidUse: true,
        supportsManualHandoff: false,
        supportsLiveCalls: false,
        supportsPrivateMode: false,
        missingRequirements: missing,
        lastError,
        quota: null,
      };
    },

    async generateText(
      req: ProviderGenerateRequest
    ): Promise<ProviderGenerateResult> {
      const model = isEnabled() && getApiKey() ? getModel() : 'not-connected';

      if (req.privateMode) {
        return {
          ok: false,
          providerId: 'grok',
          model,
          errorKind: 'private_mode_blocked',
          error:
            'Private Mode is ON. Prompts and files are not sent to Grok in Private Mode.',
          statusCode: 403,
        };
      }

      if (req.hasAttachment && !req.attachmentApproved) {
        return {
          ok: false,
          providerId: 'grok',
          model,
          errorKind: 'private_mode_blocked',
          error:
            'Private files are never sent to Grok without your explicit approval.',
          statusCode: 403,
        };
      }

      if (!isEnabled() || !getApiKey()) {
        return {
          ok: false,
          providerId: 'grok',
          model,
          errorKind: 'not_connected',
          error:
            'Grok is not connected. It requires an xAI account, an XAI_API_KEY in server secrets, ENABLE_PAID_GROK_API=true, possible paid cost, and your explicit approval.',
          statusCode: 503,
          missingRequirements: [
            'xAI account',
            'XAI_API_KEY in server secrets',
            'Possible paid billing',
            'ENABLE_PAID_GROK_API=true and explicit approval',
          ],
        };
      }

      if (!req.paidUseApproved) {
        return {
          ok: false,
          providerId: 'grok',
          model,
          errorKind: 'paid_approval_required',
          error:
            'Grok API can incur charges. Explicit per-use approval is required before any paid API call.',
          statusCode: 403,
        };
      }

      return {
        ok: false,
        providerId: 'grok',
        model,
        errorKind: 'disabled',
        error:
          'Grok live API calls are intentionally turned off in this Rs 0 build.',
        statusCode: 501,
      };
    },
  };
}
