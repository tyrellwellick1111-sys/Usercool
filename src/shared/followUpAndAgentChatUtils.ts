import type { AgentId, ChatMode, ConversationSession } from './types.ts';

export const FOLLOW_UPS_START_TAG = '<<FOLLOW_UPS>>';
export const FOLLOW_UPS_END_TAG = '<</FOLLOW_UPS>>';
export const MAX_FOLLOW_UPS = 3;

const GREETING_RE =
  /^(?:hi+|hello+|hey+|hlo|yo|namaste|namaskar|salam|salaam|assalam\w*|good\s+(?:morning|afternoon|evening|night)|gm|gn|kaise\s+ho|kaisi\s+ho|kya\s+haal(?:\s+hai)?|how\s+are\s+you|who\s+are\s+you|what'?s\s+up|sup|welcome|नमस्ते|हैलो|हाय|कैसे\s+हो)(?:\s+(?:jarvis|sir|bhai|yaar|bro))?[!.?,\s]*$/i;

const SIMPLE_ACK_RE =
  /^(?:(?:ok+|okay|k|kk|thanks|thank\s+you|thx|ty|shukriya|dhanyawad|dhanyavad|haan+|ha+|yes|yep|yeah|nahi+|no|nope|bye+|goodbye|tata|cool|nice|great|awesome|done|got\s+it|samajh\s+gaya|samajh\s+gayi|theek\s+hai|thik\s+hai|acha|accha|alright|sure|hmm+)(?:[,\s]+|$)){1,3}(?:jarvis|sir|bhai|yaar|bro)?[!.?,\s]*$/i;

const SIMPLE_COMMAND_RE =
  /^(?:(?:please|jarvis)\s+)?(?:open|close|go\s+to|switch\s+to|show\s+me|show|turn\s+(?:on|off)|enable|disable|set\s+(?:a\s+)?(?:reminder|alarm|timer)|remind\s+me|reminder|delete\s+task|mark\s+.+\s+done|complete\s+task|snooze|calculate|calc|solve|backup|export\s+(?:pdf|backup|chat)|download\s+pdf|create\s+pdf|pdf\s+banao|make\s+pdf|new\s+chat|clear\s+chat|list\s+(?:tasks|reminders|notes|memories)|what\s+time\s+is\s+it|time\s+kya\s+hua|kitne\s+baje|start\s+focus|pause\s+focus|reset\s+focus|stop\s+focus)\b/i;

const SHORT_NUMERIC_MATH_RE = /^[\d\s+\-*/^().,=%?]+$/;

/**
 * Decides whether to request 2-3 same-topic follow-up suggestions in the SAME AI call.
 * Skips when disabled, for greetings, acknowledgements, simple commands, or local commands.
 */
export function shouldGenerateFollowUps(params: {
  prompt: string;
  enabled: boolean;
  isLocalCommand?: boolean;
}): boolean {
  const { prompt, enabled, isLocalCommand = false } = params;
  if (!enabled || isLocalCommand) return false;
  const cleaned = prompt.trim().replace(/\s+/g, ' ');
  if (!cleaned || cleaned.length < 4) return false;
  if (GREETING_RE.test(cleaned)) return false;
  if (SIMPLE_ACK_RE.test(cleaned)) return false;
  if (SHORT_NUMERIC_MATH_RE.test(cleaned)) return false;
  if (SIMPLE_COMMAND_RE.test(cleaned) && cleaned.split(' ').length <= 10) {
    return false;
  }
  return true;
}

/**
 * Compact same-call system instruction for generating 2-3 strictly on-topic follow-ups.
 */
export function buildFollowUpInstruction(): string {
  return [
    'SAME-TOPIC FOLLOW-UPS (generate in this same response, no extra calls):',
    `At the VERY END of your answer, append a block starting with ${FOLLOW_UPS_START_TAG} and ending with ${FOLLOW_UPS_END_TAG} containing 2 or 3 short follow-up questions/prompts (3 to 8 words each, one per line starting with "- ").`,
    'Every follow-up MUST stay strictly on the exact same topic as the user prompt (example: for a question about Hitler, suggest his family, his rise to power, or the impact of World War II — NEVER unrelated topics like weather, coding, or reminders).',
    'Match the user language (English / Hindi / Hinglish).',
    'If the user prompt is just a greeting, acknowledgement, or simple command, omit the block entirely.',
  ].join('\n');
}

function cleanFollowUpLine(raw: string): string {
  return raw
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses and removes the trailing <<FOLLOW_UPS>>...<</FOLLOW_UPS>> block from a completed reply.
 * Also strips an unclosed trailing <<FOLLOW_UPS>> block if a response was truncated.
 */
export function extractFollowUpsFromReply(rawText: string): {
  cleanText: string;
  followUps: string[];
} {
  if (!rawText) return { cleanText: '', followUps: [] };

  const startIdx = rawText.indexOf(FOLLOW_UPS_START_TAG);
  if (startIdx === -1) {
    // Also clean any stray closing tag
    const cleaned = rawText.replace(FOLLOW_UPS_END_TAG, '').trim();
    return { cleanText: cleaned, followUps: [] };
  }

  const afterStart = rawText.slice(startIdx + FOLLOW_UPS_START_TAG.length);
  const endIdx = afterStart.indexOf(FOLLOW_UPS_END_TAG);
  const blockContent = endIdx === -1 ? afterStart : afterStart.slice(0, endIdx);
  const trailing =
    endIdx === -1 ? '' : afterStart.slice(endIdx + FOLLOW_UPS_END_TAG.length);

  const cleanText = `${rawText.slice(0, startIdx)}${trailing}`
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const seen = new Set<string>();
  const followUps: string[] = [];
  for (const line of blockContent.split(/\r?\n/)) {
    const cleaned = cleanFollowUpLine(line);
    if (!cleaned || cleaned.length < 4 || cleaned.length > 90) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    followUps.push(cleaned);
    if (followUps.length >= MAX_FOLLOW_UPS) break;
  }

  return { cleanText, followUps };
}

/**
 * Streaming filter that withholds any trailing partial prefix of <<FOLLOW_UPS>>
 * and suppresses everything once <<FOLLOW_UPS>> begins so raw tag text never leaks
 * to the UI or TTS during streaming.
 */
export function createStreamingFollowUpFilter(
  onCleanDelta: (delta: string) => void
): {
  push: (delta: string) => void;
  flush: () => void;
  hasSeenBlock: () => boolean;
} {
  let holdback = '';
  let insideBlock = false;

  const findPartialTagPrefixLen = (text: string): number => {
    const maxLen = Math.min(text.length, FOLLOW_UPS_START_TAG.length - 1);
    for (let len = maxLen; len >= 1; len--) {
      if (FOLLOW_UPS_START_TAG.startsWith(text.slice(text.length - len))) {
        return len;
      }
    }
    return 0;
  };

  return {
    push(delta: string) {
      if (!delta || insideBlock) return;
      const combined = holdback + delta;
      const startIdx = combined.indexOf(FOLLOW_UPS_START_TAG);
      if (startIdx !== -1) {
        const before = combined.slice(0, startIdx).replace(/\s+$/, '');
        if (before) onCleanDelta(before);
        holdback = '';
        insideBlock = true;
        return;
      }
      const prefixLen = findPartialTagPrefixLen(combined);
      if (prefixLen > 0) {
        const safe = combined.slice(0, combined.length - prefixLen);
        if (safe) onCleanDelta(safe);
        holdback = combined.slice(combined.length - prefixLen);
      } else {
        holdback = '';
        onCleanDelta(combined);
      }
    },
    flush() {
      if (!insideBlock && holdback) {
        onCleanDelta(holdback);
      }
      holdback = '';
    },
    hasSeenBlock() {
      return insideBlock;
    },
  };
}

/**
 * Resolves the owning agent ID for a conversation session (backward-compatible with older sessions).
 */
export function resolveSessionOwnerAgent(
  session: Pick<ConversationSession, 'activeAgentId' | 'chatMode'>
): AgentId | 'auto' {
  if (session.activeAgentId && session.activeAgentId !== 'auto') {
    return session.activeAgentId;
  }
  if (session.chatMode === 'coding') return 'coding';
  if (session.chatMode === 'research') return 'research';
  return 'auto';
}

/**
 * Returns true if a session belongs to the selected agent's separate chat list.
 * - 'auto' / 'orchestrator' share the Jarvis Core / Auto-Router chat list.
 * - Every specialist agent (research, coding, architect, planner, writer, curator)
 *   has its own strictly separate chat list.
 */
export function doesSessionBelongToAgent(
  session: Pick<ConversationSession, 'activeAgentId' | 'chatMode'>,
  selectedAgentId: AgentId | 'auto'
): boolean {
  const owner = resolveSessionOwnerAgent(session);
  if (selectedAgentId === 'auto' || selectedAgentId === 'orchestrator') {
    return owner === 'auto' || owner === 'orchestrator';
  }
  return owner === selectedAgentId;
}

/**
 * Filters chat list strictly to the active agent's saved sessions.
 */
export function filterSessionsForAgent(
  sessions: ConversationSession[],
  selectedAgentId: AgentId | 'auto'
): ConversationSession[] {
  return sessions.filter((s) => doesSessionBelongToAgent(s, selectedAgentId));
}

/**
 * Filters sessions passed into AI prompt context (`otherSessionsSummary`).
 * By default (`shareCrossAgentContext === false`), NEVER passes chat history
 * from another agent's sessions. Saved personal memory remains shared separately.
 */
export function filterSessionsForContext(
  sessions: ConversationSession[],
  currentAgentId: AgentId | 'auto',
  shareCrossAgentContext: boolean
): ConversationSession[] {
  if (shareCrossAgentContext) return sessions;
  return filterSessionsForAgent(sessions, currentAgentId);
}

export function getDefaultChatModeForAgent(agentId: AgentId | 'auto'): ChatMode {
  if (agentId === 'coding' || agentId === 'architect') return 'coding';
  if (agentId === 'research') return 'research';
  return 'general';
}

export function getDefaultSessionTitleForAgent(
  agentId: AgentId | 'auto',
  agentName?: string
): string {
  if (agentId === 'auto' || agentId === 'orchestrator') return 'New Session';
  if (agentId === 'coding') return 'Coding Chat';
  if (agentId === 'research') return 'Research Chat';
  if (agentId === 'writer') return 'Writing Chat';
  if (agentId === 'planner') return 'Planner Chat';
  if (agentId === 'architect') return 'Architect Chat';
  if (agentId === 'curator') return 'Memory Chat';
  if (agentId === 'exam_prep') return 'Exam Prep Chat';
  return agentName ? `${agentName} Chat` : 'New Session';
}
