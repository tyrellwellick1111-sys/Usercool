import { detectSensitiveData } from './jarvisLogic.ts';

export type AIProviderId = 'gemini' | 'groq' | 'claude' | 'grok';

export type ProviderBillingTier = 'free' | 'paid' | 'manual';

export type ProviderAvailability =
  | 'connected'
  | 'manual_only'
  | 'not_configured'
  | 'disabled_by_config'
  | 'quota_exhausted'
  | 'error';

export type ProviderErrorKind =
  | 'quota'
  | 'rate_limit'
  | 'auth'
  | 'network'
  | 'timeout'
  | 'private_mode_blocked'
  | 'paid_approval_required'
  | 'not_connected'
  | 'disabled'
  | 'unknown';

export interface ProviderQuotaSnapshot {
  dateIst: string;
  totalCalls: number;
  errors429Count: number;
  last429At: string | null;
  note?: string;
}

export interface ProviderLastError {
  kind: ProviderErrorKind;
  message: string;
  at: string;
}

export interface ProviderStatusInfo {
  id: AIProviderId;
  displayName: string;
  model: string;
  billingTier: ProviderBillingTier;
  connected: boolean;
  configured: boolean;
  enabledByConfig: boolean;
  availability: ProviderAvailability;
  configStatus: string;
  requiresApprovalForPaidUse: boolean;
  supportsManualHandoff: boolean;
  supportsLiveCalls: boolean;
  supportsPrivateMode: boolean;
  missingRequirements: string[];
  lastError: ProviderLastError | null;
  quota: ProviderQuotaSnapshot | null;
}

export type ProviderCommandIntent =
  | { kind: 'show_providers' }
  | { kind: 'quota_fallback'; prompt: string }
  | {
      kind: 'manual_handoff';
      target: 'claude';
      prompt: string;
      taskHint: 'coding' | 'general';
    }
  | {
      kind: 'ask_provider';
      target: AIProviderId;
      prompt: string;
      taskHint: 'coding' | 'research' | 'general';
    }
  | { kind: 'compare'; targets: AIProviderId[]; prompt: string }
  | { kind: 'none' };

export const MANUAL_HANDOFF_LABEL = 'Manual handoff, not a live call';

const SECRET_PATTERN_RES: RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /gsk_[0-9A-Za-z]{16,}/g,
  /sk-ant-[0-9A-Za-z_-]{16,}/g,
  /sk-[0-9A-Za-z_-]{16,}/g,
  /xai-[0-9A-Za-z_-]{16,}/g,
  /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
];

export function redactSecretPatterns(text: string): string {
  let out = String(text ?? '');
  for (const re of SECRET_PATTERN_RES) {
    out = out.replace(re, '[REDACTED_SECRET]');
  }
  return out;
}

function stripLeadingPromptPunctuation(raw: string): string {
  return raw
    .replace(/^[\s:,\-–—]+/, '')
    .replace(/^(?:this|that|about|to|for|with|me|please)\b[\s:,\-–—]*/i, '')
    .trim();
}

function detectTaskHint(text: string): 'coding' | 'research' | 'general' {
  if (
    /\b(code|coding|bug|debug|typescript|javascript|python|refactor|function|script|api|error|stack\s*trace)\b/i.test(
      text
    )
  ) {
    return 'coding';
  }
  if (/\b(research|search|look\s*up|compare|facts?|latest|sources?)\b/i.test(text)) {
    return 'research';
  }
  return 'general';
}

function extractMentionedProviders(text: string): AIProviderId[] {
  const matches: Array<{ id: AIProviderId; index: number }> = [];
  const patterns: Array<{ id: AIProviderId; re: RegExp }> = [
    { id: 'gemini', re: /\bgemini\b/i },
    { id: 'claude', re: /\bclaude\b/i },
    { id: 'grok', re: /\bgrok\b/i },
    { id: 'groq', re: /\bgroq\b/i },
  ];
  for (const p of patterns) {
    const m = p.re.exec(text);
    if (m && typeof m.index === 'number') {
      matches.push({ id: p.id, index: m.index });
    }
  }
  matches.sort((a, b) => a.index - b.index);
  const unique: AIProviderId[] = [];
  for (const item of matches) {
    if (!unique.includes(item.id)) unique.push(item.id);
  }
  return unique;
}

export function parseProviderCommand(rawInput: string): ProviderCommandIntent {
  const text = String(rawInput ?? '').trim();
  if (!text) return { kind: 'none' };
  const lower = text.toLowerCase();

  // 1. Show available providers
  if (
    /\b(?:show|list|view|check|what\s+are)\b.*\b(?:available\s+)?providers?\b/i.test(
      text
    ) ||
    /\b(?:which|what)\s+providers?\s+(?:are|is)\s+(?:connected|available|configured|ready)\b/i.test(
      text
    ) ||
    /^(?:providers?|provider\s+status|available\s+providers?)\s*[?.!]*$/i.test(lower)
  ) {
    return { kind: 'show_providers' };
  }

  // 2. Gemini quota exhausted / switch to another provider
  if (
    /\bgemini\b.*\b(?:quota|limit)\b.*\b(?:exhausted|reached|over|full|out)\b/i.test(
      text
    ) ||
    /\b(?:quota|limit)\b.*\b(?:exhausted|reached|out)\b.*\b(?:another|other|free)\s+provider\b/i.test(
      text
    ) ||
    /\buse\s+(?:another|other|different)\s+(?:free\s+)?provider\b/i.test(text)
  ) {
    const colonIdx = text.indexOf(':');
    const prompt = colonIdx >= 0 ? text.slice(colonIdx + 1).trim() : '';
    return { kind: 'quota_fallback', prompt };
  }

  // 3. Compare answers across multiple providers
  const mentioned = extractMentionedProviders(text);
  if (
    /\bcompare\b/i.test(text) &&
    (mentioned.length >= 2 || /\bcompare\s+answers?\b/i.test(text))
  ) {
    const targets: AIProviderId[] =
      mentioned.length >= 2 ? mentioned : ['gemini', 'claude'];
    const colonIdx = text.indexOf(':');
    let prompt = '';
    if (colonIdx >= 0) {
      prompt = text.slice(colonIdx + 1).trim();
    } else {
      const stripped = text
        .replace(
          /^.*?\bcompare\b(?:\s+(?:their\s+)?answers?)?(?:\s+(?:on|for|about|this))?\s*/i,
          ''
        )
        .trim();
      prompt = stripLeadingPromptPunctuation(stripped);
    }
    return { kind: 'compare', targets, prompt };
  }

  // 4. Manual handoff to Claude (never calls Claude API)
  const claudeSendMatch =
    /^(?:please\s+)?(?:send|pass|forward|hand\s*off)\s+(?:this\s+)?(?:(coding|code|debug|programming|research)\s+)?(?:task|prompt|question|message|code|bug)?\s*to\s+claude\b([\s\S]*)$/i.exec(
      text
    );
  if (claudeSendMatch) {
    const hintWord = claudeSendMatch[1] ?? '';
    const remainder = stripLeadingPromptPunctuation(claudeSendMatch[2] ?? '');
    const taskHint =
      /cod|debug|program/i.test(hintWord) || detectTaskHint(remainder) === 'coding'
        ? 'coding'
        : 'general';
    return { kind: 'manual_handoff', target: 'claude', prompt: remainder, taskHint };
  }
  const claudeAskMatch =
    /^(?:please\s+)?(?:ask|use)\s+claude\b(?:\s+(?:for|about|to|this|task|question|prompt|coding))*\b([\s\S]*)$/i.exec(
      text
    );
  if (claudeAskMatch) {
    const remainder = stripLeadingPromptPunctuation(claudeAskMatch[1] ?? '');
    const taskHint = detectTaskHint(text) === 'coding' ? 'coding' : 'general';
    return { kind: 'manual_handoff', target: 'claude', prompt: remainder, taskHint };
  }

  // 5. Explicit Grok / Groq commands
  const grokMatch =
    /^(?:please\s+)?(?:ask|use|send\s+(?:this\s+)?(?:task\s+)?to)\s+grok\b(?:\s+(?:for|about|to|this|research|task|question))*\b([\s\S]*)$/i.exec(
      text
    );
  if (grokMatch) {
    const remainder = stripLeadingPromptPunctuation(grokMatch[1] ?? '');
    return {
      kind: 'ask_provider',
      target: 'grok',
      prompt: remainder,
      taskHint: detectTaskHint(text),
    };
  }

  const groqMatch =
    /^(?:please\s+)?(?:ask|use|send\s+(?:this\s+)?(?:task\s+)?to)\s+groq\b(?:\s+(?:for|about|to|this|task|question))*\b([\s\S]*)$/i.exec(
      text
    );
  if (groqMatch) {
    const remainder = stripLeadingPromptPunctuation(groqMatch[1] ?? '');
    return {
      kind: 'ask_provider',
      target: 'groq',
      prompt: remainder,
      taskHint: detectTaskHint(text),
    };
  }

  return { kind: 'none' };
}

export interface SanitizedHandoffResult {
  text: string;
  hasSensitive: boolean;
  excludedCount: number;
  matchedLabels: string[];
  manualLabel: typeof MANUAL_HANDOFF_LABEL;
}

export function sanitizePromptForExternalHandoff(params: {
  prompt: string;
  context?: string;
  includeSensitive?: boolean;
}): SanitizedHandoffResult {
  const rawPrompt = String(params.prompt ?? '').trim();
  const rawContext = String(params.context ?? '').trim();
  const includeSensitive = Boolean(params.includeSensitive);

  const combined = [rawPrompt, rawContext].filter(Boolean).join('\n\n');
  const sensitiveCheck = detectSensitiveData(combined);

  // Always redact recognized API key literals unless user explicitly overrides
  let safePrompt = rawPrompt;
  let safeContext = rawContext;
  let excludedCount = 0;

  if (!includeSensitive) {
    const redactedPrompt = redactSecretPatterns(safePrompt);
    const redactedContext = redactSecretPatterns(safeContext);
    if (redactedPrompt !== safePrompt || redactedContext !== safeContext) {
      excludedCount += 1;
      safePrompt = redactedPrompt;
      safeContext = redactedContext;
    }

    if (sensitiveCheck.hasSensitive) {
      // Mask any matching lines for detected sensitive categories
      const redactSensitiveLines = (input: string): string => {
        if (!input) return input;
        return input
          .split('\n')
          .map((line) => {
            const check = detectSensitiveData(line);
            if (check.hasSensitive) {
              excludedCount += 1;
              return `[EXCLUDED SENSITIVE LINE: ${check.matches.map((m) => m.label).join(', ')}]`;
            }
            return line;
          })
          .join('\n');
      };
      safePrompt = redactSensitiveLines(safePrompt);
      safeContext = redactSensitiveLines(safeContext);
    }
  }

  const sections: string[] = [];
  if (safePrompt) {
    sections.push(`Task:\n${safePrompt}`);
  }
  if (safeContext) {
    sections.push(`Needed context:\n${safeContext}`);
  }
  if (!safePrompt && !safeContext) {
    sections.push('Task:\n[Describe your question or paste your task here]');
  }

  return {
    text: sections.join('\n\n'),
    hasSensitive: sensitiveCheck.hasSensitive || excludedCount > 0,
    excludedCount,
    matchedLabels: sensitiveCheck.matches.map((m) => m.label),
    manualLabel: MANUAL_HANDOFF_LABEL,
  };
}

export function buildManualHandoffMessage(params: {
  prompt: string;
  context?: string;
  taskHint?: 'coding' | 'general';
  includeSensitive?: boolean;
}): SanitizedHandoffResult {
  const sanitized = sanitizePromptForExternalHandoff({
    prompt: params.prompt,
    context: params.context,
    includeSensitive: params.includeSensitive,
  });

  const header =
    params.taskHint === 'coding'
      ? 'Please help with this coding task carefully and concisely:'
      : 'Please help with this request clearly and concisely:';

  return {
    ...sanitized,
    text: `${header}\n\n${sanitized.text}`,
  };
}

export function classifyProviderError(
  err: unknown,
  statusCode?: number
): { kind: ProviderErrorKind; message: string; retryable: boolean } {
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : String(err ?? 'Unknown provider error');
  const safeRaw = redactSecretPatterns(rawMessage).slice(0, 300);
  const lower = safeRaw.toLowerCase();
  const status =
    typeof statusCode === 'number'
      ? statusCode
      : typeof (err as { status?: number })?.status === 'number'
        ? (err as { status: number }).status
        : undefined;

  if (
    status === 401 ||
    status === 403 ||
    /\b(invalid[_\s-]*api[_\s-]*key|unauthorized|authentication\s+failed|incorrect\s+api\s+key|permission\s+denied)\b/i.test(
      lower
    )
  ) {
    return {
      kind: 'auth',
      message: 'API key was rejected or lacks permission. Check server-side secrets.',
      retryable: false,
    };
  }

  if (
    status === 429 ||
    /\b(resource_exhausted|quota|insufficient_quota|rate\s*limit|too\s+many\s+requests)\b/i.test(
      lower
    )
  ) {
    const isQuotaExhausted = /\b(resource_exhausted|quota|insufficient_quota|daily\s+limit|rpd|tpd)\b/i.test(
      lower
    );
    return {
      kind: isQuotaExhausted ? 'quota' : 'rate_limit',
      message: isQuotaExhausted
        ? 'Quota limit reached for this provider. Your message was kept so you can choose another option.'
        : 'Rate limit reached right now. Wait a moment or pick another connected provider.',
      retryable: !isQuotaExhausted,
    };
  }

  if (
    status === 504 ||
    (err instanceof Error && err.name === 'AbortError') ||
    /\b(timed?\s*out|etimedout|aborted)\b/i.test(lower)
  ) {
    return {
      kind: 'timeout',
      message: 'The provider took too long to respond. Your message was preserved.',
      retryable: true,
    };
  }

  if (
    err instanceof TypeError ||
    /\b(failed\s+to\s+fetch|fetch\s+failed|econnrefused|enotfound|econnreset|network\s+error|offline)\b/i.test(
      lower
    )
  ) {
    return {
      kind: 'network',
      message: 'Network error reaching the provider. Check your internet connection.',
      retryable: true,
    };
  }

  return {
    kind: 'unknown',
    message: safeRaw || 'The provider returned an unexpected error.',
    retryable: false,
  };
}
