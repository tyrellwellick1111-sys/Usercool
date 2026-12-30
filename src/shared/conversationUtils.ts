/**
 * Pure helpers for tying chat replies to their originating request/session
 * and keeping follow-up questions anchored to the current conversation topic.
 */

export interface ReplyCurrencyCheckInput {
  requestId: number;
  activeRequestId: number;
  sessionId: string;
  activeSessionId: string;
  isPrivateTurn: boolean;
  currentPrivateMode: boolean;
}

/**
 * Returns true only if a streaming event, completion payload, error, or TTS trigger
 * still belongs to the latest in-flight request in the currently active session/mode.
 */
export function isReplyCurrent(input: ReplyCurrencyCheckInput): boolean {
  if (input.requestId <= 0 || input.requestId !== input.activeRequestId) {
    return false;
  }
  if (input.isPrivateTurn !== input.currentPrivateMode) {
    return false;
  }
  if (!input.isPrivateTurn && input.sessionId !== input.activeSessionId) {
    return false;
  }
  return true;
}

export interface SimpleHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

const FOLLOW_UP_PATTERN =
  /^(?:explain|more|tell\s+me\s+more|continue|go\s+on|next|elaborate|simplify|shorten|summarize|example|give\s+(?:an\s+)?example|fix\s+(?:it|that|this)|update\s+(?:it|that|this)|change\s+(?:it|that|this)|why\??|how\??|what\s+about\s+(?:that|it|this)|aur\s+batao|aur\s+explain|iska\s+example|uska\s+example|is\s+ka\s+example|us\s+ka\s+example|thoda\s+aur|aur\s+detail|simple\s+mein|hinglish\s+mein|hindi\s+mein|english\s+mein|isse\s+fix|isko\s+fix|isko\s+update|uske\s+baare\s+mein|same\s+thing|try\s+again|do\s+it\s+again)\b/i;

const SHORT_ACK_PATTERN =
  /^(?:hi|hello|hey|namaste|ok|okay|haan|han|hanji|yes|yep|no|nope|nahi|thanks|thank\s+you|shukriya|bye|good|nice|cool|great|sure|fine)[!.?।]*$/i;

export function isTopicFollowUpPrompt(prompt: string): boolean {
  const cleaned = prompt.trim();
  if (!cleaned) return false;
  if (FOLLOW_UP_PATTERN.test(cleaned)) return true;
  const wordCount = cleaned.split(/\s+/).filter(Boolean).length;
  if (
    wordCount <= 8 &&
    /\b(?:it|that|this|those|these|iska|uska|iski|uski|isko|usko|isme|usme|yeh|ye|woh|wo)\b/i.test(
      cleaned
    )
  ) {
    return true;
  }
  return false;
}

function compactTopicSnippet(text: string, maxLen = 180): string {
  const singleLine = text
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/\s+/g, ' ')
    .trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Finds the most recent substantive topic anchor in the active thread's history
 * so short follow-ups ("explain more", "uska example do", "fix that") stay on topic.
 */
export function extractCurrentTopicAnchor(
  history: SimpleHistoryMessage[],
  currentPrompt?: string
): { anchor: string; isFollowUp: boolean } | null {
  if (!Array.isArray(history) || history.length === 0) {
    return null;
  }
  const isFollowUp = currentPrompt ? isTopicFollowUpPrompt(currentPrompt) : false;

  // Walk backwards from most recent user message to find a substantive topic
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (msg.role !== 'user') continue;
    const cleaned = msg.content.trim();
    if (!cleaned || cleaned.length < 10) continue;
    if (SHORT_ACK_PATTERN.test(cleaned)) continue;
    if (FOLLOW_UP_PATTERN.test(cleaned) && cleaned.split(/\s+/).length <= 6) continue;
    return {
      anchor: compactTopicSnippet(cleaned, 180),
      isFollowUp,
    };
  }

  // Fallback to most recent assistant message if user turns were very short
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (msg.role !== 'assistant') continue;
    const cleaned = msg.content.trim();
    if (cleaned.length >= 20) {
      return {
        anchor: compactTopicSnippet(cleaned, 180),
        isFollowUp,
      };
    }
  }

  return null;
}

/**
 * Formats seconds cleanly for listening duration display (e.g. "0:07", "1:12").
 */
export function formatElapsedListeningTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
