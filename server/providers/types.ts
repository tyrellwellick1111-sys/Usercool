import type {
  AIProviderId,
  ProviderBillingTier,
  ProviderErrorKind,
  ProviderStatusInfo,
} from '../../src/shared/providerUtils.ts';

export interface ProviderGenerateRequest {
  prompt: string;
  model?: string;
  systemInstruction?: string;
  maxTokens?: number;
  temperature?: number;
  privateMode?: boolean;
  allowTextOnlyInPrivateMode?: boolean;
  hasAttachment?: boolean;
  attachmentApproved?: boolean;
  paidUseApproved?: boolean;
  timeoutMs?: number;
}

export interface ProviderGenerateSuccess {
  ok: true;
  providerId: AIProviderId;
  model: string;
  text: string;
  billingTier: ProviderBillingTier;
}

export interface ProviderGenerateFailure {
  ok: false;
  providerId: AIProviderId;
  model: string;
  errorKind: ProviderErrorKind;
  error: string;
  statusCode: number;
  missingRequirements?: string[];
  suggestedFreeProviders?: AIProviderId[];
}

export type ProviderGenerateResult =
  | ProviderGenerateSuccess
  | ProviderGenerateFailure;

export interface ProviderAdapter {
  readonly id: AIProviderId;
  readonly displayName: string;
  readonly billingTier: ProviderBillingTier;
  isConfigured(): boolean;
  getStatus(): ProviderStatusInfo;
  generateText(req: ProviderGenerateRequest): Promise<ProviderGenerateResult>;
}
