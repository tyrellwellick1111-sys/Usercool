import type {
  AgentConfig,
  AgentId,
  AgentRunRecord,
  AgentToolExecution,
  ConversationSession,
  ExecutionPlanStep,
  FileAttachment,
  FreeTierModelId,
  GroundingSource,
  ImageAttachment,
  MemoryCategory,
  MemoryItem,
  MemorySearchResult,
  MemoryTier,
  NoteItem,
  PendingAction,
  ReminderRepeat,
  ResearchMode,
  RoutingCategory,
  SensitiveDataMatch,
  TaskItem,
  TaskKind,
  TaskPriority,
  TaskStatus,
  ToolVerificationStatus,
  TurnWhyTrace,
  WhyTraceStep,
} from './types.ts';
import {
  ABANDONED_UPLOAD_TTL_MS,
  classifyUploadOrGeminiFileError,
  GEMINI_FILE_TTL_MS,
  GEMINI_FILES_THRESHOLD_BYTES,
  getLimitLabelForKind,
  getMaxBytesForKind,
  isValidGeminiFileUri,
  MAX_ATTACHMENT_BYTES,
  MAX_IMAGE_ATTACHMENT_BYTES,
  MAX_INLINE_BASE64_BYTES,
  MAX_PDF_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENT_BYTES,
  UPLOAD_CHUNK_BYTES,
} from './uploadUtils.ts';
import {
  LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE,
  SEARCH_GROUNDING_FALLBACK_NOTICE,
} from './quotaGuardUtils.ts';

export { LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE, SEARCH_GROUNDING_FALLBACK_NOTICE };

export {
  ABANDONED_UPLOAD_TTL_MS,
  GEMINI_FILE_TTL_MS,
  GEMINI_FILES_THRESHOLD_BYTES,
  MAX_ATTACHMENT_BYTES,
  MAX_IMAGE_ATTACHMENT_BYTES,
  MAX_INLINE_BASE64_BYTES,
  MAX_PDF_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENT_BYTES,
  UPLOAD_CHUNK_BYTES,
};

export interface RoutingDecision {
  agentId: AgentId;
  category: RoutingCategory;
  reason: string;
  matchedSignals?: string[];
}

export const FREE_TIER_MODELS: readonly FreeTierModelId[] = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
];

const RESEARCH_KEYWORDS = [
  'research',
  'latest',
  'news',
  'today',
  'current',
  'currently',
  'price',
  'prices',
  'cost of',
  'stock',
  'rate',
  'release',
  'weather',
  'forecast',
  'temperature',
  'aqi',
  'headlines',
  'recent',
  'recently',
  'search',
  'look up',
  'lookup',
  'find out',
  'who won',
  'score',
  'compare',
  'comparison',
  'benchmark',
  'spec',
  'specs',
  'fact check',
  'investigate',
  'mausam',
  'khabar',
  'daam',
  'bhav',
  '2025',
  '2026',
];

const PLANNER_KEYWORDS = [
  'task',
  'todo',
  'to-do',
  'schedule',
  'plan',
  'agenda',
  'focus',
  'sprint',
  'remind',
  'reminder',
  'reminders',
  'snooze',
  'yaad',
  'yad',
  'dilana',
  'baje',
  'याद',
  'रिमाइंडर',
  'टास्क',
  'checklist',
  'deadline',
  'priority',
  'briefing',
  'complete',
  'finish',
];

const ARCHITECT_KEYWORDS = [
  'code',
  'coding',
  'debug',
  'bug',
  'stack trace',
  'traceback',
  'syntax',
  'compile',
  'architecture',
  'typescript',
  'javascript',
  'python',
  'java',
  'kotlin',
  'rust',
  'golang',
  'c++',
  'html',
  'css',
  'react',
  'node',
  'api',
  'algorithm',
  'sql',
  'database',
  'refactor',
  'function',
  'regex',
  'unit test',
  'script',
  'snippet',
  'security',
  'performance',
  'system design',
];

const CURATOR_KEYWORDS = [
  'remember',
  'memorize',
  'save this',
  'store this',
  'forget',
  'memory',
  'memories',
  'recall',
  'what do you know',
  'my preference',
  'note that',
];

const WRITER_KEYWORDS = [
  'write',
  'draft',
  'email',
  'memo',
  'letter',
  'rewrite',
  'proofread',
  'summarize',
  'note',
  'notes',
  'report',
  'message',
  'announcement',
];

const EXAM_PREP_KEYWORDS = [
  'exam prep',
  'ahdp',
  'veterinary',
  'animal husbandry',
  'pashudhan',
  'syllabus',
  'old paper',
  'question paper',
  'previous year',
  'pyq',
  'revision notes',
  'study plan',
  'short answer',
  'long answer',
  'mcq',
  'mock test',
  'ba exam',
  'exam date',
];

const AUTOMATION_KEYWORDS = [
  'automation',
  'automate',
  'routine',
  'routines',
  'daily briefing',
  'good morning routine',
  'evening routine',
  'scheduled routine',
  'run briefing',
  'start briefing',
  'voice trigger',
];

const CODE_SYNTAX_RE =
  /```|=>|\b(?:function\s+\w+|const\s+\w+\s*=|let\s+\w+\s*=|import\s+.+\s+from|export\s+(?:default|function|const|class|interface|type)|def\s+\w+\(|class\s+\w+\s*[:{]|SELECT\s+.+\s+FROM)\b/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const keywordBoundaryCache = new Map<string, RegExp>();

function matchesKeywordBoundary(normalizedPrompt: string, keyword: string): boolean {
  let re = keywordBoundaryCache.get(keyword);
  if (!re) {
    re = new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escapeRegExp(keyword)}(?:$|[^\\p{L}\\p{N}_])`, 'u');
    keywordBoundaryCache.set(keyword, re);
  }
  return re.test(normalizedPrompt);
}

export function routingCategoryFromAgentId(
  agentId: AgentId,
  routingReason?: string
): RoutingCategory {
  if (
    routingReason &&
    /\b(automation|routine|daily briefing)\b/i.test(routingReason)
  ) {
    return 'Automation';
  }
  switch (agentId) {
    case 'research':
      return 'Research';
    case 'architect':
    case 'coding':
      return 'Coding';
    case 'planner':
      return 'Task';
    case 'curator':
      return 'Memory';
    case 'orchestrator':
    case 'writer':
    default:
      return 'Chat';
  }
}

export function classifyAgentIntent(
  prompt: string,
  preferredAgent: AgentId | 'auto',
  agents: AgentConfig[],
  options?: { attachmentKind?: FileAttachment['kind'] }
): RoutingDecision {
  const enabledIds = new Set(agents.filter((a) => a.enabled).map((a) => a.id));
  const normalizedPreferred: AgentId | 'auto' =
    preferredAgent === 'coding' ? 'architect' : preferredAgent;

  if (normalizedPreferred !== 'auto' && enabledIds.has(normalizedPreferred)) {
    return {
      agentId: normalizedPreferred,
      category: routingCategoryFromAgentId(normalizedPreferred),
      reason: 'Manual agent selection',
      matchedSignals: [`manual:${normalizedPreferred}`],
    };
  }

  const normalized = prompt.toLowerCase();
  const hasUrls = extractUrlsFromPrompt(prompt).length > 0;
  const hasCodeAttachment = options?.attachmentKind === 'code';
  const hasCodeSyntax = CODE_SYNTAX_RE.test(prompt);

  const collectMatches = (keywords: string[]): string[] =>
    keywords.filter((kw) => matchesKeywordBoundary(normalized, kw));

  const automationMatches = collectMatches(AUTOMATION_KEYWORDS);
  const curatorMatches = collectMatches(CURATOR_KEYWORDS);
  const plannerMatches = collectMatches(PLANNER_KEYWORDS);
  const architectMatches = collectMatches(ARCHITECT_KEYWORDS);
  const writerMatches = collectMatches(WRITER_KEYWORDS);
  const researchMatches = collectMatches(RESEARCH_KEYWORDS);
  const examPrepMatches = collectMatches(EXAM_PREP_KEYWORDS);

  // Explicit Automation / Routine commands win over generic Planner/Research overlap
  // (provided user isn't explicitly saving a memory preference like "remember my preference...")
  if (
    automationMatches.length > 0 &&
    !curatorMatches.some((k) => k === 'remember' || k === 'my preference')
  ) {
    const targetAgent: AgentId = enabledIds.has('planner')
      ? 'planner'
      : enabledIds.has('orchestrator')
        ? 'orchestrator'
        : agents.find((a) => a.enabled)?.id ?? 'orchestrator';
    return {
      agentId: targetAgent,
      category: 'Automation',
      reason: 'Detected automation routine or briefing intent',
      matchedSignals: automationMatches.slice(0, 4),
    };
  }

  const scores: Array<{
    id: AgentId;
    category: RoutingCategory;
    score: number;
    reason: string;
    signals: string[];
  }> = [
    {
      id: 'exam_prep',
      category: 'Chat',
      score: examPrepMatches.length,
      reason: 'Detected BA / Veterinary AHDP exam preparation intent',
      signals: examPrepMatches,
    },
    {
      id: 'curator',
      category: 'Memory',
      score: curatorMatches.length,
      reason: 'Detected memory storage or recall intent',
      signals: curatorMatches,
    },
    {
      id: 'planner',
      category: 'Task',
      score: plannerMatches.length,
      reason: 'Detected task planning or scheduling intent',
      signals: plannerMatches,
    },
    {
      id: 'architect',
      category: 'Coding',
      score: architectMatches.length + (hasCodeAttachment ? 2 : 0) + (hasCodeSyntax ? 2 : 0),
      reason: hasCodeAttachment
        ? 'Detected attached code file for review or debugging'
        : 'Detected coding, math, or technical reasoning intent',
      signals: [
        ...architectMatches,
        ...(hasCodeAttachment ? ['attachment:code'] : []),
        ...(hasCodeSyntax ? ['code-syntax'] : []),
      ],
    },
    {
      id: 'writer',
      category: 'Chat',
      score: writerMatches.length,
      reason: 'Detected writing, drafting, or note-taking intent',
      signals: writerMatches,
    },
    {
      id: 'research',
      category: 'Research',
      score: researchMatches.length + (hasUrls ? 2 : 0),
      reason: hasUrls
        ? 'Detected web URL for context analysis'
        : 'Detected live web lookup or research intent',
      signals: [...researchMatches, ...(hasUrls ? ['url'] : [])],
    },
  ];

  scores.sort((a, b) => b.score - a.score);
  const top = scores[0];
  const second = scores[1];
  const explicitMultiStep =
    /\b(orchestrate|multi-step|coordinate|delegate)\b/.test(normalized) ||
    (/\b(and then|then also)\b/.test(normalized) && Boolean(second && second.score >= 1));

  // Route compound multi-domain goals to Jarvis Core so it can delegate across specialists
  if (
    enabledIds.has('orchestrator') &&
    top &&
    second &&
    ((top.score >= 2 && second.score >= 2) || explicitMultiStep)
  ) {
    return {
      agentId: 'orchestrator',
      category: 'Chat',
      reason: `Multi-domain goal detected (${top.id} + ${second.id}) — coordinating specialists`,
      matchedSignals: [...top.signals.slice(0, 2), ...second.signals.slice(0, 2)],
    };
  }

  // Single-intent URL prompt fast-path to Research Analyst when enabled
  if (hasUrls && enabledIds.has('research')) {
    return {
      agentId: 'research',
      category: 'Research',
      reason: 'Detected web URL for context analysis',
      matchedSignals: ['url'],
    };
  }

  if (top && top.score > 0 && enabledIds.has(top.id)) {
    return {
      agentId: top.id,
      category: top.category,
      reason: top.reason,
      matchedSignals: top.signals.slice(0, 4),
    };
  }

  if (enabledIds.has('orchestrator')) {
    return {
      agentId: 'orchestrator',
      category: 'Chat',
      reason: 'Routed to Jarvis Core for direct chat or general orchestration',
      matchedSignals: [],
    };
  }

  const fallback = agents.find((a) => a.enabled)?.id ?? 'orchestrator';
  return {
    agentId: fallback,
    category: routingCategoryFromAgentId(fallback),
    reason: 'Routed to primary active agent',
    matchedSignals: [],
  };
}

export function extractUrlsFromPrompt(prompt: string): string[] {
  const matches = prompt.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/gi);
  if (!matches) return [];
  const valid: string[] = [];
  for (const candidate of matches) {
    try {
      const url = new URL(candidate);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        valid.push(url.toString());
      }
    } catch {
      // Ignore malformed URLs
    }
  }
  return Array.from(new Set(valid)).slice(0, 5);
}

export function tokenizeForSearch(input: string): string[] {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 3);
}

export function searchMemoriesScored(
  memories: MemoryItem[],
  query: string,
  options?: {
    tier?: MemoryTier | 'all';
    category?: MemoryCategory | 'all';
    limit?: number;
    nowMs?: number;
  }
): MemorySearchResult[] {
  const limit = options?.limit ?? 12;
  if (memories.length === 0 || limit <= 0) {
    return [];
  }

  const filtered = memories.filter((m) => {
    if (options?.tier && options.tier !== 'all' && m.tier !== options.tier) {
      return false;
    }
    if (options?.category && options.category !== 'all' && m.category !== options.category) {
      return false;
    }
    return true;
  });

  if (filtered.length === 0) return [];

  const normalizedQuery = query.trim().toLowerCase();
  const tokens = Array.from(new Set(tokenizeForSearch(query)));
  const nowMs = options?.nowMs ?? Date.now();

  const scored: MemorySearchResult[] = filtered.map((memory) => {
    const titleLower = memory.title.toLowerCase();
    const contentLower = memory.content.toLowerCase();
    const tagsLower = memory.tags.map((t) => t.toLowerCase());
    const categoryLower = memory.category.toLowerCase();

    const matchedTerms: string[] = [];
    let relevanceScore = 0;

    if (normalizedQuery.length >= 3) {
      if (titleLower.includes(normalizedQuery)) relevanceScore += 6;
      else if (contentLower.includes(normalizedQuery)) relevanceScore += 3.5;
    }

    for (const token of tokens) {
      let matched = false;
      if (titleLower.includes(token)) {
        relevanceScore += 4;
        matched = true;
      }
      if (tagsLower.some((tag) => tag.includes(token))) {
        relevanceScore += 3.5;
        matched = true;
      }
      if (contentLower.includes(token) || categoryLower.includes(token)) {
        relevanceScore += 2;
        matched = true;
      }
      if (matched) {
        matchedTerms.push(token);
      }
    }

    const pinnedBoost = memory.pinned ? 3.5 : 0;
    const coreBoost = memory.tier === 'core' ? 1.5 : 0;
    const importanceScore = memory.importance * 0.8;
    const ageDays = Math.max(
      0,
      (nowMs - new Date(memory.updatedAt).getTime()) / (1000 * 60 * 60 * 24)
    );
    const recencyBoost = Number.isFinite(ageDays) ? Math.max(0, 1 - ageDays / 30) : 0;

    const totalScore = Number(
      (relevanceScore + pinnedBoost + coreBoost + importanceScore + recencyBoost).toFixed(2)
    );

    return {
      memory,
      score: totalScore,
      matchedTerms,
    };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return b.memory.updatedAt.localeCompare(a.memory.updatedAt);
  });

  return scored.slice(0, limit);
}

export function rankRelevantMemories(
  memories: MemoryItem[],
  query: string,
  limit = 6
): MemoryItem[] {
  return searchMemoriesScored(memories, query, { limit }).map((entry) => entry.memory);
}

export interface AssembledConversationContext {
  recalledMemories: MemoryItem[];
  relevantTasks: TaskItem[];
  relevantNotes: NoteItem[];
  recentHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
  earlierHistoryDigest: string | null;
  otherSessionsSummary: string[];
  contextualQuery: string;
  memoryCacheHit?: boolean;
}

export interface MemorySearchCache {
  search: (
    memories: MemoryItem[],
    query: string,
    options?: {
      tier?: MemoryTier | 'all';
      category?: MemoryCategory | 'all';
      limit?: number;
      nowMs?: number;
    }
  ) => { results: MemorySearchResult[]; cacheHit: boolean };
  getStats: () => { hits: number; misses: number; size: number };
  clear: () => void;
}

function buildMemoriesVersionSignature(memories: MemoryItem[]): string {
  if (memories.length === 0) return 'empty';
  let latest = '';
  let sample = '';
  for (let i = 0; i < memories.length; i++) {
    const m = memories[i];
    if (m.updatedAt > latest) latest = m.updatedAt;
    if (i < 8) sample += `${m.id}:${m.pinned ? 1 : 0}:${m.importance}|`;
  }
  return `${memories.length}|${latest}|${sample}`;
}

export function createMemorySearchCache(maxEntries = 100): MemorySearchCache {
  const store = new Map<string, MemorySearchResult[]>();
  let hits = 0;
  let misses = 0;

  return {
    search(memories, query, options) {
      const version = buildMemoriesVersionSignature(memories);
      const key = `${version}::${query.trim().toLowerCase()}::${options?.tier ?? 'all'}::${options?.category ?? 'all'}::${options?.limit ?? 12}`;
      const cached = store.get(key);
      if (cached) {
        hits += 1;
        // Refresh insertion order for LRU behavior
        store.delete(key);
        store.set(key, cached);
        return { results: cached, cacheHit: true };
      }

      misses += 1;
      const results = searchMemoriesScored(memories, query, options);
      store.set(key, results);
      if (store.size > maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) {
          store.delete(oldestKey);
        }
      }
      return { results, cacheHit: false };
    },
    getStats() {
      return { hits, misses, size: store.size };
    },
    clear() {
      store.clear();
      hits = 0;
      misses = 0;
    },
  };
}

export function assembleConversationContext(params: {
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  memories: MemoryItem[];
  tasks: TaskItem[];
  notes: NoteItem[];
  sessions?: ConversationSession[];
  activeSessionId?: string;
  memoryCache?: MemorySearchCache;
  maxMemories?: number;
  maxHistory?: number;
  prioritizePersonal?: boolean;
}): AssembledConversationContext {
  const {
    prompt,
    history,
    memories,
    tasks,
    notes,
    sessions = [],
    activeSessionId,
    memoryCache,
    maxMemories = 3,
    maxHistory = 10,
    prioritizePersonal = false,
  } = params;

  const recentUserTurns = history
    .filter((m) => m.role === 'user')
    .slice(-2)
    .map((m) => sanitizeText(m.content, 160));
  const contextualQuery = [prompt, ...recentUserTurns].filter(Boolean).join(' ');

  let memoryCacheHit = false;
  let scoredMatches: MemorySearchResult[];
  if (memoryCache) {
    const cached = memoryCache.search(memories, contextualQuery, {
      limit: maxMemories,
    });
    scoredMatches = cached.results;
    memoryCacheHit = cached.cacheHit;
  } else {
    scoredMatches = searchMemoriesScored(memories, contextualQuery, {
      limit: maxMemories,
    });
  }
  const queryMatches = scoredMatches.map((r) => r.memory);
  const directQueryMatches = scoredMatches
    .filter((r) => r.matchedTerms.length > 0)
    .map((r) => r.memory);

  const personalMemories = prioritizePersonal
    ? memories
        .filter((m) => m.tags.includes('personal'))
        .sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          if (b.importance !== a.importance) return b.importance - a.importance;
          return b.updatedAt.localeCompare(a.updatedAt);
        })
    : [];

  const pinnedCore = memories
    .filter((m) => m.pinned)
    .sort((a, b) => b.importance - a.importance)
    .slice(0, maxMemories);

  const orderedSources = prioritizePersonal
    ? [...directQueryMatches, ...personalMemories, ...queryMatches, ...pinnedCore]
    : [...queryMatches, ...pinnedCore];

  const memoryMap = new Map<string, MemoryItem>();
  for (const m of orderedSources) {
    if (!memoryMap.has(m.id) && memoryMap.size < maxMemories) {
      memoryMap.set(m.id, m);
    }
  }
  const recalledMemories = Array.from(memoryMap.values());

  const queryTokens = tokenizeForSearch(contextualQuery);
  const openTasks = tasks
    .filter((t) => t.status !== 'completed')
    .map((task) => {
      const hay = `${task.title} ${task.notes} ${task.dueLabel}`.toLowerCase();
      const hits = queryTokens.filter((tok) => hay.includes(tok)).length;
      const prioScore = task.priority === 'high' ? 3 : task.priority === 'medium' ? 2 : 1;
      return { task, score: hits * 3 + prioScore };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((x) => x.task);

  const relevantNotes = [...notes]
    .map((note) => {
      const hay = `${note.title} ${note.content} ${note.tags.join(' ')}`.toLowerCase();
      const hits = queryTokens.filter((tok) => hay.includes(tok)).length;
      return { note, score: hits * 3 };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.note.updatedAt.localeCompare(a.note.updatedAt);
    })
    .slice(0, 4)
    .map((x) => x.note);

  const recentHistory = history.slice(-maxHistory);
  let earlierHistoryDigest: string | null = null;
  if (history.length > maxHistory) {
    const older = history.slice(0, history.length - maxHistory);
    const highlights = older
      .slice(-4)
      .map(
        (m) =>
          `${m.role === 'user' ? 'User' : 'Jarvis'}: ${sanitizeText(
            m.content.replace(/\s+/g, ' '),
            90
          )}`
      );
    earlierHistoryDigest = highlights.join(' | ');
  }

  const otherSessionsSummary = sessions
    .filter((s) => s.id !== activeSessionId && s.messages.length > 1)
    .slice(0, 2)
    .map((s) => {
      const lastUser = [...s.messages].reverse().find((m) => m.role === 'user');
      return lastUser
        ? `${s.title}: "${sanitizeText(lastUser.content, 60)}"`
        : s.title;
    });

  return {
    recalledMemories,
    relevantTasks: openTasks,
    relevantNotes,
    recentHistory,
    earlierHistoryDigest,
    otherSessionsSummary,
    contextualQuery,
    memoryCacheHit,
  };
}

const TOOL_OR_ACTION_TRIGGER_RE =
  /(?:\b(remember|memorize|save|store|forget|memory|memories|recall|vault|library|knowledge\s*base|task|tasks|todo|to-do|remind|reminder|reminders|snooze|yaad|yad|dilana|baje|subah|shaam|raat|dopahar|daily|weekly|rozana|schedule|checklist|deadline|priority|complete|finish|delete|remove|note|notes|memo|draft|email|send|calculate|compute|math|sqrt|percent|research|latest|news|weather|forecast|temperature|aqi|headlines|search|lookup|look up|find out|price|prices|stock|rate|today|current|currently|recent|recently|mausam|khabar|daam|bhav|time|date|code|coding|debug|bug|stack trace|traceback|syntax|compile|refactor|typescript|javascript|python|kotlin|rust|golang|html|css|regex|unit test|script|snippet|sql|database|architecture|system design|benchmark|compare|comparison|delegate|orchestrate|multi-step|briefing|routine|routines|automate|automation|confirm|confirmed|approve|proceed|status report)\b|याद|दिला|रिमाइंडर|टास्क|बजे|मौसम|खबर|ताज़ा|दाम|लाइब्रेरी)/i;

const ARITHMETIC_EXPRESSION_RE = /\d+\s*[\+\-\*\/^]\s*\d+/;

export function isSimpleChatPrompt(params: {
  prompt: string;
  preferredAgentId?: AgentId | 'auto';
  hasAttachment?: boolean;
}): boolean {
  const { prompt, preferredAgentId = 'auto', hasAttachment = false } = params;
  if (hasAttachment) return false;
  if (preferredAgentId !== 'auto' && preferredAgentId !== 'orchestrator') {
    return false;
  }
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length > 220) {
    return false;
  }
  if (extractUrlsFromPrompt(trimmed).length > 0) {
    return false;
  }
  if (TOOL_OR_ACTION_TRIGGER_RE.test(trimmed)) {
    return false;
  }
  if (ARITHMETIC_EXPRESSION_RE.test(trimmed)) {
    return false;
  }
  return true;
}

export function selectModelForTurn(params: {
  agent: AgentConfig;
  prompt: string;
  fastPath: boolean;
  hasAttachment: boolean;
  delegationDepth: number;
  allowSearch: boolean;
  liteMode?: boolean;
  researchMode?: ResearchMode;
}): FreeTierModelId {
  const {
    agent,
    prompt,
    fastPath,
    hasAttachment,
    delegationDepth,
    allowSearch,
    liteMode = false,
    researchMode = 'quick',
  } = params;
  if (liteMode || fastPath) {
    return 'gemini-3.5-flash-lite';
  }
  if (hasAttachment) {
    return 'gemini-4-hydrogen';
  }
  if (agent.id === 'architect' || agent.id === 'coding') {
    return 'gemini-4-hydrogen';
  }
  if (agent.id === 'research') {
    return researchMode === 'deep'
      ? 'gemini-4-hydrogen'
      : 'gemini-3.5-flash-lite';
  }
  if (allowSearch && researchMode === 'deep') {
    return 'gemini-4-hydrogen';
  }
  const lower = prompt.toLowerCase();
  const isComplexMultiDomain =
    delegationDepth === 0 &&
    agent.id === 'orchestrator' &&
    (/\b(orchestrate|multi-step|coordinate|delegate|architecture|benchmark|debug|analyze)\b/.test(
      lower
    ) ||
      (/\b(research|recall|search)\b/.test(lower) &&
        /\b(task|calculate|note|plan|code)\b/.test(lower)));
  if (isComplexMultiDomain) {
    return 'gemini-4-hydrogen';
  }
  return agent.model === 'gemini-4-hydrogen' && agent.thinkingLevel === 'HIGH'
    ? 'gemini-4-hydrogen'
    : 'gemini-3.5-flash-lite';
}

function passesLuhnCheck(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (!Number.isFinite(digit)) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum > 0 && sum % 10 === 0;
}

export function detectSensitiveData(text: string): {
  hasSensitive: boolean;
  matches: SensitiveDataMatch[];
} {
  if (!text || !text.trim()) {
    return { hasSensitive: false, matches: [] };
  }
  const found = new Map<SensitiveDataMatch['kind'], SensitiveDataMatch>();

  if (
    /\b(password|passwd|passcode|pwd|secret\s*key|api\s*key|mpin|atm\s*pin|upi\s*pin)\b\s*(?:is|=|:|-)?\s*\S{3,}/i.test(
      text
    ) ||
    /\b(?:AIza[0-9A-Za-z_-]{20,}|GEMINI_API_KEY|WORKSPACE_PASSCODE|passcodeHash)\b/.test(
      text
    )
  ) {
    found.set('password', { kind: 'password', label: 'Password / Passcode' });
  }

  if (
    /\b(otp|one[- ]time\s*password|verification\s*code|auth\s*code)\b[^\n]{0,24}\b\d{4,8}\b/i.test(
      text
    ) ||
    /\b\d{4,8}\b[^\n]{0,24}\b(otp|one[- ]time\s*password|verification\s*code)\b/i.test(
      text
    )
  ) {
    found.set('otp', { kind: 'otp', label: 'OTP / Verification Code' });
  }

  // Card numbers: 13–19 digits (with optional spaces/dashes) passing Luhn OR explicitly labeled card number
  const cardCandidates = text.match(/(?:\d[\s-]?){13,19}/g) ?? [];
  for (const cand of cardCandidates) {
    const digits = cand.replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && passesLuhnCheck(digits)) {
      found.set('card', { kind: 'card', label: 'Payment Card Number' });
      break;
    }
  }
  if (
    !found.has('card') &&
    /\b(credit\s*card|debit\s*card|card\s*(?:no|number|#)|cvv)\b[^\n]{0,24}\d{3,}/i.test(
      text
    )
  ) {
    found.set('card', { kind: 'card', label: 'Payment Card Number' });
  }

  // Indian Aadhaar: 12 digits starting 2-9 in 4-4-4 format or paired with aadhaar/uidai keyword
  if (
    /\b[2-9]\d{3}[\s-]\d{4}[\s-]\d{4}\b/.test(text) ||
    /\b(aadhaar|aadhar|uidai)\b[^\n]{0,24}\b[2-9]\d{11}\b/i.test(text)
  ) {
    found.set('aadhaar', { kind: 'aadhaar', label: 'Aadhaar Number' });
  }

  // Indian PAN: 5 letters + 4 digits + 1 letter (strict uppercase or paired with PAN keyword)
  if (
    /\b[A-Z]{5}[0-9]{4}[A-Z]\b/.test(text) ||
    /\bpan\b[^\n]{0,20}\b[a-z]{5}[0-9]{4}[a-z]\b/i.test(text)
  ) {
    found.set('pan', { kind: 'pan', label: 'PAN Number' });
  }

  const matches = Array.from(found.values());
  return {
    hasSensitive: matches.length > 0,
    matches,
  };
}

export function hasDuplicateMemoryTitle(
  memories: MemoryItem[],
  candidateTitle: string
): boolean {
  const normalized = candidateTitle.trim().toLowerCase();
  if (!normalized) return false;
  return memories.some((m) => m.title.trim().toLowerCase() === normalized);
}

const FORBIDDEN_SECRET_KEYS = new Set([
  'apikey',
  'api_key',
  'geminiapikey',
  'gemini_api_key',
  'passcode',
  'passcodehash',
  'workspacepasscode',
  'workspace_passcode',
  'secret',
  'token',
  'password',
]);

function recordContainsForbiddenSecret(raw: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(raw)) {
    const lowerKey = k.toLowerCase();
    if (FORBIDDEN_SECRET_KEYS.has(lowerKey) && v !== undefined && v !== null && String(v).trim() !== '') {
      return true;
    }
    if (typeof v === 'string' && /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{16,})\b/.test(v)) {
      return true;
    }
  }
  return false;
}

export function filterSafeImportedMemories(
  rawItems: unknown[],
  existingMemories: MemoryItem[]
): {
  validItems: ValidatedMemoryPayload[];
  skippedSensitiveCount: number;
  skippedDuplicateCount: number;
} {
  const validItems: ValidatedMemoryPayload[] = [];
  const seenExisting = [...existingMemories];
  let skippedSensitiveCount = 0;
  let skippedDuplicateCount = 0;

  for (const raw of rawItems.slice(0, 50)) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    if (recordContainsForbiddenSecret(obj)) {
      skippedSensitiveCount += 1;
      continue;
    }
    const validated = validateMemoryPayload(obj);
    if (!validated.ok) continue;

    const sensitive = detectSensitiveData(
      `${validated.data.title} ${validated.data.content} ${validated.data.tags.join(' ')}`
    );
    if (sensitive.hasSensitive) {
      skippedSensitiveCount += 1;
      continue;
    }

    if (
      hasDuplicateMemoryTitle(seenExisting, validated.data.title) ||
      validItems.some(
        (v) => v.title.trim().toLowerCase() === validated.data.title.trim().toLowerCase()
      )
    ) {
      skippedDuplicateCount += 1;
      continue;
    }

    validItems.push(validated.data);
  }

  return {
    validItems,
    skippedSensitiveCount,
    skippedDuplicateCount,
  };
}

export function sanitizeText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.replace(/\0/g, '').trim().slice(0, maxLength);
}

const VALID_TIERS: ReadonlySet<string> = new Set([
  'core',
  'episodic',
  'procedural',
  'working',
]);

const VALID_CATEGORIES: ReadonlySet<string> = new Set([
  'preference',
  'fact',
  'project',
  'device',
  'workflow',
]);

const VALID_PRIORITIES: ReadonlySet<string> = new Set(['low', 'medium', 'high']);
const VALID_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'in_progress',
  'completed',
]);
const VALID_TASK_KINDS: ReadonlySet<string> = new Set(['task', 'reminder']);
const VALID_REPEATS: ReadonlySet<string> = new Set(['none', 'daily', 'weekly']);
export const VALID_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export const MAX_TEXT_ATTACHMENT_CHARS = 120_000;

export const CODE_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'java',
  'kt',
  'kts',
  'c',
  'cpp',
  'cc',
  'h',
  'hpp',
  'cs',
  'go',
  'rs',
  'rb',
  'php',
  'swift',
  'sql',
  'sh',
  'bash',
  'html',
  'htm',
  'css',
  'scss',
  'xml',
  'yaml',
  'yml',
  'toml',
  'json',
]);

export const TEXT_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  'txt',
  'md',
  'markdown',
  'csv',
  'log',
  'ini',
  'cfg',
  'env',
  'tex',
  'rtf',
]);

export interface ValidatedMemoryPayload {
  title: string;
  content: string;
  tier: MemoryTier;
  category: MemoryCategory;
  tags: string[];
  importance: 1 | 2 | 3 | 4 | 5;
  pinned: boolean;
}

export function validateMemoryPayload(
  raw: Record<string, unknown>
): { ok: true; data: ValidatedMemoryPayload } | { ok: false; error: string } {
  const title = sanitizeText(raw.title, 120);
  const content = sanitizeText(raw.content, 1500);

  if (!title) {
    return { ok: false, error: 'Memory title is required.' };
  }
  if (!content) {
    return { ok: false, error: 'Memory content is required.' };
  }

  const tier =
    typeof raw.tier === 'string' && VALID_TIERS.has(raw.tier)
      ? (raw.tier as MemoryTier)
      : 'core';

  const category =
    typeof raw.category === 'string' && VALID_CATEGORIES.has(raw.category)
      ? (raw.category as MemoryCategory)
      : 'fact';

  const rawImportance = Number(raw.importance);
  const importance: 1 | 2 | 3 | 4 | 5 =
    Number.isInteger(rawImportance) && rawImportance >= 1 && rawImportance <= 5
      ? (rawImportance as 1 | 2 | 3 | 4 | 5)
      : 3;

  const tags = Array.isArray(raw.tags)
    ? raw.tags
        .map((t) => sanitizeText(t, 28).toLowerCase())
        .filter(Boolean)
        .slice(0, 6)
    : [];

  const pinned = Boolean(raw.pinned);

  return {
    ok: true,
    data: { title, content, tier, category, tags, importance, pinned },
  };
}

export interface ValidatedTaskPayload {
  title: string;
  notes: string;
  priority: TaskPriority;
  status: TaskStatus;
  dueLabel: string;
  kind?: TaskKind;
  remindAt?: string | null;
  repeat?: ReminderRepeat;
  snoozedUntil?: string | null;
  triggeredAt?: string | null;
  missed?: boolean;
}

function normalizeOptionalIso(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const parsed = new Date(value.trim());
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

export function validateTaskPayload(
  raw: Record<string, unknown>
): { ok: true; data: ValidatedTaskPayload } | { ok: false; error: string } {
  const title = sanitizeText(raw.title, 140);
  if (!title) {
    return { ok: false, error: 'Task title is required.' };
  }

  const notes = sanitizeText(raw.notes, 800);
  const dueLabel = sanitizeText(raw.dueLabel, 48) || 'Today';

  const priority =
    typeof raw.priority === 'string' && VALID_PRIORITIES.has(raw.priority)
      ? (raw.priority as TaskPriority)
      : 'medium';

  const status =
    typeof raw.status === 'string' && VALID_STATUSES.has(raw.status)
      ? (raw.status as TaskStatus)
      : 'pending';

  const remindAt = normalizeOptionalIso(raw.remindAt);
  if (raw.remindAt !== undefined && raw.remindAt !== null && raw.remindAt !== '' && !remindAt) {
    return { ok: false, error: 'Invalid reminder date/time format.' };
  }

  const kind: TaskKind | undefined =
    typeof raw.kind === 'string' && VALID_TASK_KINDS.has(raw.kind)
      ? (raw.kind as TaskKind)
      : remindAt
        ? 'reminder'
        : undefined;

  const repeat: ReminderRepeat | undefined =
    typeof raw.repeat === 'string' && VALID_REPEATS.has(raw.repeat)
      ? (raw.repeat as ReminderRepeat)
      : kind === 'reminder'
        ? 'none'
        : undefined;

  const snoozedUntil = normalizeOptionalIso(raw.snoozedUntil);
  const triggeredAt = normalizeOptionalIso(raw.triggeredAt);
  const missed = typeof raw.missed === 'boolean' ? raw.missed : undefined;

  return {
    ok: true,
    data: {
      title,
      notes,
      priority,
      status,
      dueLabel,
      ...(kind !== undefined ? { kind } : {}),
      ...(remindAt !== undefined ? { remindAt } : {}),
      ...(repeat !== undefined ? { repeat } : {}),
      ...(snoozedUntil !== undefined ? { snoozedUntil } : {}),
      ...(triggeredAt !== undefined ? { triggeredAt } : {}),
      ...(missed !== undefined ? { missed } : {}),
    },
  };
}

export function findExactTaskMatch(
  tasks: TaskItem[],
  identifier: string
): TaskItem | null {
  const normalized = sanitizeText(identifier, 200);
  if (!normalized) return null;
  const byExactId = tasks.find((t) => t.id === normalized);
  if (byExactId) return byExactId;
  const byExactTitle = tasks.find((t) => t.title.trim() === normalized);
  if (byExactTitle) return byExactTitle;
  const lowered = normalized.toLowerCase();
  return tasks.find((t) => t.title.trim().toLowerCase() === lowered) ?? null;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getFileExtension(name: string): string {
  const clean = name.trim().toLowerCase();
  const dot = clean.lastIndexOf('.');
  if (dot <= 0 || dot === clean.length - 1) return '';
  return clean.slice(dot + 1);
}

export function isCodeFileName(name: string, mimeType = ''): boolean {
  const ext = getFileExtension(name);
  if (CODE_FILE_EXTENSIONS.has(ext)) return true;
  const m = mimeType.toLowerCase();
  return (
    m === 'application/json' ||
    m === 'text/html' ||
    m === 'text/css' ||
    m === 'text/javascript' ||
    m === 'application/javascript' ||
    m === 'text/x-typescript' ||
    m === 'text/x-python'
  );
}

export function computeBase64DecodedBytes(base64: string): number {
  const trimmed = base64.trim();
  if (!trimmed) return 0;
  const padding = trimmed.endsWith('==') ? 2 : trimmed.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding);
}

export function classifyClientAttachmentFile(file: {
  name: string;
  type: string;
  size: number;
}):
  | { ok: true; kind: 'image' | 'pdf' | 'code' | 'text'; mimeType: string }
  | { ok: false; error: string } {
  const name = (file.name || 'attachment').trim();
  const mime = (file.type || '').trim().toLowerCase();
  const ext = getFileExtension(name);

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      error: `File "${name}" is empty (0 bytes). Please choose a non-empty file.`,
    };
  }

  let resolvedKind: 'image' | 'pdf' | 'code' | 'text' | null = null;
  let resolvedMime = mime;

  if (
    VALID_IMAGE_MIMES.has(mime) ||
    (!mime && (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp'))
  ) {
    resolvedKind = 'image';
    resolvedMime = VALID_IMAGE_MIMES.has(mime)
      ? mime
      : ext === 'png'
        ? 'image/png'
        : ext === 'webp'
          ? 'image/webp'
          : 'image/jpeg';
  } else if (mime === 'application/pdf' || ext === 'pdf') {
    resolvedKind = 'pdf';
    resolvedMime = 'application/pdf';
  } else if (isCodeFileName(name, mime)) {
    resolvedKind = 'code';
    resolvedMime = mime || 'text/plain';
  } else if (
    TEXT_FILE_EXTENSIONS.has(ext) ||
    (mime.startsWith('text/') && !mime.startsWith('image/'))
  ) {
    resolvedKind = 'text';
    resolvedMime = mime || 'text/plain';
  }

  if (!resolvedKind) {
    return {
      ok: false,
      error: `Wrong file type "${name}". Allowed: PDFs up to 150 MB, PNG/JPEG/WebP images up to 50 MB, and text/code files (.txt, .md, .csv, .log, .ts, .js, .py, .json, etc.) up to 10 MB.`,
    };
  }

  const maxBytes = getMaxBytesForKind(resolvedKind);
  if (file.size > maxBytes) {
    return {
      ok: false,
      error: `File "${name}" is ${formatFileSize(file.size)}, which is too large. Maximum allowed size for ${resolvedKind === 'pdf' ? 'PDFs' : resolvedKind === 'image' ? 'images' : 'text/code files'} is ${getLimitLabelForKind(resolvedKind)}.`,
    };
  }

  return { ok: true, kind: resolvedKind, mimeType: resolvedMime };
}

export function userExplicitlyAskedToRemember(prompt: string): boolean {
  const text = prompt.trim();
  if (!text) return false;
  return (
    /\b(remember\s+(?:this|it|that|the\s+file|the\s+image|the\s+pdf|the\s+document)|save\s+(?:this|it|attachment)\s+(?:to|in)\s+memory|memorize\s+this|store\s+(?:this|it)\s+in\s+memory|isse\s+yaad\s+rakh(?:na|o)?|yeh\s+yaad\s+rakh(?:na|o)?)\b/i.test(
      text
    ) || /इसे\s*याद\s*रख|यह\s*याद\s*रख/.test(text)
  );
}

export function getDefaultAttachmentPrompt(
  attachment: Pick<FileAttachment, 'name' | 'kind'>
): string {
  switch (attachment.kind) {
    case 'image':
      return `Describe this image "${attachment.name}" clearly and answer any visible details or questions.`;
    case 'pdf':
      return `Extract and summarize the key contents of the PDF "${attachment.name}" so I can ask questions about it.`;
    case 'code':
      return `Review and explain the code in "${attachment.name}", point out any bugs or edge cases, and suggest concrete fixes.`;
    default:
      return `Read the attached file "${attachment.name}" and summarize the key points clearly.`;
  }
}

export function validateImageAttachment(
  raw: unknown
): { ok: true; data: ImageAttachment } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Invalid image attachment object.' };
  }
  const obj = raw as Record<string, unknown>;
  const name = sanitizeText(obj.name, 100) || 'image.png';
  const mimeType = sanitizeText(obj.mimeType, 32).toLowerCase();
  const dataBase64 = typeof obj.dataBase64 === 'string' ? obj.dataBase64.trim() : '';

  if (!VALID_IMAGE_MIMES.has(mimeType)) {
    return {
      ok: false,
      error: 'Only PNG, JPEG, and WebP images are supported.',
    };
  }
  if (!dataBase64 || !/^[A-Za-z0-9+/=]+$/.test(dataBase64)) {
    return { ok: false, error: 'Malformed base64 image payload.' };
  }
  const decodedBytes = computeBase64DecodedBytes(dataBase64);
  if (decodedBytes <= 0 || decodedBytes > MAX_INLINE_BASE64_BYTES) {
    return {
      ok: false,
      error:
        'Inline image payload must be under 8 MB. Upload larger images (up to 50 MB) using the chunked upload flow.',
    };
  }

  return {
    ok: true,
    data: {
      name,
      mimeType: mimeType as ImageAttachment['mimeType'],
      dataBase64,
    },
  };
}

export function validateNotePayload(
  raw: Record<string, unknown>
):
  | { ok: true; data: { title: string; content: string; tags: string[] } }
  | { ok: false; error: string } {
  const title = sanitizeText(raw.title, 120);
  const content = sanitizeText(raw.content, 4000);
  if (!title) {
    return { ok: false, error: 'Note title is required.' };
  }
  if (!content) {
    return { ok: false, error: 'Note content is required.' };
  }
  const tags = Array.isArray(raw.tags)
    ? raw.tags
        .map((t) => sanitizeText(t, 28).toLowerCase())
        .filter(Boolean)
        .slice(0, 6)
    : [];
  return { ok: true, data: { title, content, tags } };
}

export const VALID_TEXT_MIMES: ReadonlySet<string> = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'text/html',
  'text/css',
  'text/javascript',
  'application/javascript',
  'text/x-typescript',
  'application/typescript',
  'text/x-python',
  'text/x-c',
  'text/x-c++',
  'text/x-java-source',
  'text/x-go',
  'application/sql',
  'text/x-sql',
  'application/xml',
  'text/xml',
  'application/x-yaml',
  'text/yaml',
]);

export function validateFileAttachment(
  raw: unknown
): { ok: true; data: FileAttachment } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Invalid file attachment object.' };
  }
  const obj = raw as Record<string, unknown>;
  const name = sanitizeText(obj.name, 120) || 'attachment';
  const ext = getFileExtension(name);
  const mimeType = sanitizeText(obj.mimeType, 64).toLowerCase() || 'text/plain';
  const kind = obj.kind;
  const declaredSize = Number(obj.sizeBytes) || 0;
  const rawFileUri = typeof obj.fileUri === 'string' ? obj.fileUri.trim() : '';
  const geminiFileName =
    typeof obj.geminiFileName === 'string' ? sanitizeText(obj.geminiFileName, 160) : undefined;
  const uploadedAt =
    typeof obj.uploadedAt === 'string' ? sanitizeText(obj.uploadedAt, 64) : undefined;
  const expiresAt =
    typeof obj.expiresAt === 'string' ? sanitizeText(obj.expiresAt, 64) : undefined;

  if (kind !== 'image' && kind !== 'pdf' && kind !== 'text' && kind !== 'code') {
    return {
      ok: false,
      error:
        'Wrong file type. Supported: PDFs up to 150 MB, images (PNG/JPEG/WebP) up to 50 MB, and text/code files up to 10 MB.',
    };
  }

  const maxBytesForKind = getMaxBytesForKind(kind);
  if (declaredSize > maxBytesForKind) {
    return {
      ok: false,
      error: `Attachment "${name}" is too large (${formatFileSize(declaredSize)}). Maximum size for ${kind === 'pdf' ? 'PDFs' : kind === 'image' ? 'images' : 'text/code files'} is ${getLimitLabelForKind(kind)}.`,
    };
  }

  if (kind === 'image') {
    if (!VALID_IMAGE_MIMES.has(mimeType)) {
      return {
        ok: false,
        error: 'Wrong file type: only PNG, JPEG, and WebP images are supported.',
      };
    }
    if (rawFileUri) {
      if (!isValidGeminiFileUri(rawFileUri)) {
        return { ok: false, error: 'Invalid Gemini file URI for image attachment.' };
      }
      if (declaredSize <= 0 || declaredSize > MAX_IMAGE_ATTACHMENT_BYTES) {
        return {
          ok: false,
          error: 'Image attachment must be non-empty and under 50 MB.',
        };
      }
      return {
        ok: true,
        data: {
          name,
          mimeType,
          kind: 'image',
          sizeBytes: declaredSize,
          fileUri: rawFileUri,
          geminiFileName,
          uploadedAt,
          expiresAt,
          storageMode: 'files_api',
        },
      };
    }

    const dataBase64 = typeof obj.dataBase64 === 'string' ? obj.dataBase64.trim() : '';
    if (!dataBase64 || !/^[A-Za-z0-9+/=]+$/.test(dataBase64)) {
      return { ok: false, error: 'Image attachment must contain valid base64 data or a Gemini file URI.' };
    }
    const decodedBytes = computeBase64DecodedBytes(dataBase64);
    if (decodedBytes <= 0 || decodedBytes > MAX_INLINE_BASE64_BYTES) {
      return {
        ok: false,
        error:
          'Inline image base64 payload exceeds 8 MB. Upload larger images (up to 50 MB) via chunked upload.',
      };
    }
    return {
      ok: true,
      data: {
        name,
        mimeType,
        kind: 'image',
        sizeBytes: decodedBytes,
        dataBase64,
        storageMode: 'inline',
      },
    };
  }

  if (kind === 'pdf') {
    if (mimeType !== 'application/pdf') {
      return { ok: false, error: 'Wrong file type: expected application/pdf MIME type.' };
    }
    if (rawFileUri) {
      if (!isValidGeminiFileUri(rawFileUri)) {
        return { ok: false, error: 'Invalid Gemini file URI for PDF attachment.' };
      }
      if (declaredSize <= 0 || declaredSize > MAX_PDF_ATTACHMENT_BYTES) {
        return {
          ok: false,
          error: 'PDF attachment is too large. Maximum PDF size is 150 MB.',
        };
      }
      return {
        ok: true,
        data: {
          name,
          mimeType,
          kind: 'pdf',
          sizeBytes: declaredSize,
          fileUri: rawFileUri,
          geminiFileName,
          uploadedAt,
          expiresAt,
          storageMode: 'files_api',
        },
      };
    }

    const dataBase64 = typeof obj.dataBase64 === 'string' ? obj.dataBase64.trim() : '';
    if (!dataBase64 || !/^[A-Za-z0-9+/=]+$/.test(dataBase64)) {
      return { ok: false, error: 'PDF attachment must contain a Gemini file URI or valid base64 data.' };
    }
    const decodedBytes = computeBase64DecodedBytes(dataBase64);
    if (decodedBytes <= 0 || decodedBytes > MAX_INLINE_BASE64_BYTES) {
      return {
        ok: false,
        error:
          'Inline PDF base64 payload exceeds 8 MB. Upload PDFs up to 150 MB using chunked upload.',
      };
    }
    return {
      ok: true,
      data: {
        name,
        mimeType,
        kind: 'pdf',
        sizeBytes: decodedBytes,
        dataBase64,
        storageMode: 'inline',
      },
    };
  }

  const isAllowedExt =
    !ext || CODE_FILE_EXTENSIONS.has(ext) || TEXT_FILE_EXTENSIONS.has(ext);
  const isAllowedMime =
    VALID_TEXT_MIMES.has(mimeType) || mimeType.startsWith('text/');
  if (!isAllowedExt && !isAllowedMime) {
    return { ok: false, error: `Wrong file type: unsupported text or code file extension ".${ext}".` };
  }
  const resolvedKind: 'text' | 'code' =
    kind === 'code' || isCodeFileName(name, mimeType) ? 'code' : 'text';
  const safeMime = isAllowedMime ? mimeType : 'text/plain';

  if (rawFileUri) {
    if (!isValidGeminiFileUri(rawFileUri)) {
      return { ok: false, error: 'Invalid Gemini file URI for text/code attachment.' };
    }
    if (declaredSize <= 0 || declaredSize > MAX_TEXT_ATTACHMENT_BYTES) {
      return {
        ok: false,
        error: 'Text or code file exceeds the 10 MB limit.',
      };
    }
    return {
      ok: true,
      data: {
        name,
        mimeType: safeMime,
        kind: resolvedKind,
        sizeBytes: declaredSize,
        fileUri: rawFileUri,
        geminiFileName,
        uploadedAt,
        expiresAt,
        storageMode: 'files_api',
      },
    };
  }

  const rawText = typeof obj.textContent === 'string' ? obj.textContent : '';
  const utf8Bytes = new TextEncoder().encode(rawText).length;
  if (utf8Bytes > MAX_TEXT_ATTACHMENT_BYTES) {
    return { ok: false, error: 'Text or code attachment exceeds the 10 MB limit.' };
  }

  const textContent = sanitizeText(rawText, MAX_TEXT_ATTACHMENT_CHARS);
  if (!textContent) {
    return { ok: false, error: 'Attached text or code file is empty.' };
  }
  return {
    ok: true,
    data: {
      name,
      mimeType: safeMime,
      kind: resolvedKind,
      sizeBytes: declaredSize > 0 ? declaredSize : utf8Bytes,
      textContent,
      storageMode: 'inline',
    },
  };
}

const VALID_AUDIO_MIMES: ReadonlySet<string> = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/wav',
  'audio/mp3',
  'audio/mpeg',
  'audio/ogg',
]);

export function validateAudioPayload(
  raw: unknown
): { ok: true; data: { audioBase64: string; mimeType: string } } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Invalid audio request body.' };
  }
  const obj = raw as Record<string, unknown>;
  const audioBase64 = typeof obj.audioBase64 === 'string' ? obj.audioBase64.trim() : '';
  const mimeRaw = sanitizeText(obj.mimeType, 64).toLowerCase();
  const baseMime = mimeRaw.split(';')[0].trim();

  if (!audioBase64 || audioBase64.length > 8_000_000) {
    return { ok: false, error: 'Valid audio payload under 6 MB is required.' };
  }
  if (!/^[A-Za-z0-9+/=]+$/.test(audioBase64)) {
    return { ok: false, error: 'Malformed base64 audio payload.' };
  }
  if (baseMime && !VALID_AUDIO_MIMES.has(baseMime)) {
    return { ok: false, error: 'Unsupported audio MIME type.' };
  }

  return {
    ok: true,
    data: {
      audioBase64,
      mimeType: VALID_AUDIO_MIMES.has(baseMime) ? baseMime : 'audio/webm',
    },
  };
}

export function isValidRecordId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[a-zA-Z0-9_-]{2,64}$/.test(raw.trim());
}

export function createRateLimiterStore(windowMs = 60_000, maxBuckets = 2000) {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  const prune = (now: number) => {
    for (const [k, v] of buckets.entries()) {
      if (v.resetAt <= now) {
        buckets.delete(k);
      }
    }
    if (buckets.size > maxBuckets) {
      const excess = buckets.size - maxBuckets;
      let removed = 0;
      for (const k of buckets.keys()) {
        buckets.delete(k);
        removed += 1;
        if (removed >= excess) break;
      }
    }
  };

  return {
    consume(
      key: string,
      maxPerWindow: number,
      now = Date.now()
    ): { allowed: boolean; remaining: number; retryAfterSec: number } {
      if (buckets.size >= maxBuckets) {
        prune(now);
      }
      const existing = buckets.get(key);
      if (!existing || now >= existing.resetAt) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return {
          allowed: true,
          remaining: Math.max(0, maxPerWindow - 1),
          retryAfterSec: Math.ceil(windowMs / 1000),
        };
      }
      if (existing.count >= maxPerWindow) {
        return {
          allowed: false,
          remaining: 0,
          retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
        };
      }
      existing.count += 1;
      return {
        allowed: true,
        remaining: Math.max(0, maxPerWindow - existing.count),
        retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      };
    },
    size(): number {
      return buckets.size;
    },
  };
}

type MathToken =
  | { type: 'num'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: 'paren'; value: '(' | ')' }
  | { type: 'comma' };

function tokenizeMath(expr: string): MathToken[] {
  const tokens: MathToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/\d|\./.test(ch)) {
      let end = i;
      while (end < expr.length && /[\d.]/.test(expr[end])) end += 1;
      const numStr = expr.slice(i, end);
      const val = Number(numStr);
      if (!Number.isFinite(val)) {
        throw new Error(`Invalid number: ${numStr}`);
      }
      tokens.push({ type: 'num', value: val });
      i = end;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let end = i;
      while (end < expr.length && /[a-zA-Z0-9_]/.test(expr[end])) end += 1;
      tokens.push({ type: 'ident', value: expr.slice(i, end).toLowerCase() });
      i = end;
      continue;
    }
    if ('+-*/%^'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i += 1;
      continue;
    }
    throw new Error(`Unsupported character "${ch}" in expression.`);
  }
  return tokens;
}

export function evaluateMathExpression(
  rawExpression: string
): { ok: true; value: number; formatted: string } | { ok: false; error: string } {
  const expr = sanitizeText(rawExpression, 300);
  if (!expr) {
    return { ok: false, error: 'Expression is empty.' };
  }

  try {
    const tokens = tokenizeMath(expr);
    if (tokens.length === 0) {
      return { ok: false, error: 'Expression is empty.' };
    }
    let pos = 0;

    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];

    const parseExpression = (): number => parseAddSub();

    const parseAddSub = (): number => {
      let left = parseMulDiv();
      while (peek()?.type === 'op' && (peek() as { value: string }).value.match(/^[+-]$/)) {
        const op = (consume() as { value: string }).value;
        const right = parseMulDiv();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    };

    const parseMulDiv = (): number => {
      let left = parsePower();
      while (peek()?.type === 'op' && (peek() as { value: string }).value.match(/^[*\/%]$/)) {
        const op = (consume() as { value: string }).value;
        const right = parsePower();
        if ((op === '/' || op === '%') && right === 0) {
          throw new Error('Division by zero.');
        }
        left = op === '*' ? left * right : op === '/' ? left / right : left % right;
      }
      return left;
    };

    const parsePower = (): number => {
      const base = parseUnary();
      if (peek()?.type === 'op' && (peek() as { value: string }).value === '^') {
        consume();
        const exp = parsePower();
        return Math.pow(base, exp);
      }
      return base;
    };

    const parseUnary = (): number => {
      if (peek()?.type === 'op' && (peek() as { value: string }).value === '-') {
        consume();
        return -parseUnary();
      }
      if (peek()?.type === 'op' && (peek() as { value: string }).value === '+') {
        consume();
        return parseUnary();
      }
      return parsePrimary();
    };

    const parsePrimary = (): number => {
      const tok = peek();
      if (!tok) {
        throw new Error('Unexpected end of expression.');
      }
      if (tok.type === 'num') {
        consume();
        return tok.value;
      }
      if (tok.type === 'paren' && tok.value === '(') {
        consume();
        const val = parseExpression();
        const close = peek();
        if (!close || close.type !== 'paren' || close.value !== ')') {
          throw new Error('Missing closing parenthesis.');
        }
        consume();
        return val;
      }
      if (tok.type === 'ident') {
        consume();
        const name = tok.value;
        if (peek()?.type === 'paren' && (peek() as { value: string }).value === '(') {
          consume();
          const args: number[] = [];
          if (!(peek()?.type === 'paren' && (peek() as { value: string }).value === ')')) {
            args.push(parseExpression());
            while (peek()?.type === 'comma') {
              consume();
              args.push(parseExpression());
            }
          }
          const close = peek();
          if (!close || close.type !== 'paren' || close.value !== ')') {
            throw new Error(`Missing closing parenthesis after ${name}(...).`);
          }
          consume();
          switch (name) {
            case 'sqrt':
              if (args.length !== 1 || args[0] < 0) throw new Error('Invalid sqrt argument.');
              return Math.sqrt(args[0]);
            case 'abs':
              if (args.length !== 1) throw new Error('abs takes 1 argument.');
              return Math.abs(args[0]);
            case 'round':
              if (args.length !== 1) throw new Error('round takes 1 argument.');
              return Math.round(args[0]);
            case 'floor':
              if (args.length !== 1) throw new Error('floor takes 1 argument.');
              return Math.floor(args[0]);
            case 'ceil':
              if (args.length !== 1) throw new Error('ceil takes 1 argument.');
              return Math.ceil(args[0]);
            case 'sin':
              if (args.length !== 1) throw new Error('sin takes 1 argument.');
              return Math.sin(args[0]);
            case 'cos':
              if (args.length !== 1) throw new Error('cos takes 1 argument.');
              return Math.cos(args[0]);
            case 'tan':
              if (args.length !== 1) throw new Error('tan takes 1 argument.');
              return Math.tan(args[0]);
            case 'log':
              if (args.length !== 1 || args[0] <= 0) throw new Error('Invalid log argument.');
              return Math.log10(args[0]);
            case 'ln':
              if (args.length !== 1 || args[0] <= 0) throw new Error('Invalid ln argument.');
              return Math.log(args[0]);
            case 'min':
              if (args.length < 1) throw new Error('min requires at least 1 argument.');
              return Math.min(...args);
            case 'max':
              if (args.length < 1) throw new Error('max requires at least 1 argument.');
              return Math.max(...args);
            default:
              throw new Error(`Unknown function "${name}".`);
          }
        }
        if (name === 'pi') return Math.PI;
        if (name === 'e') return Math.E;
        throw new Error(`Unknown identifier "${name}".`);
      }
      throw new Error('Unexpected token in math expression.');
    };

    const result = parseExpression();
    if (pos < tokens.length) {
      return { ok: false, error: 'Trailing unexpected tokens in expression.' };
    }
    if (!Number.isFinite(result)) {
      return { ok: false, error: 'Expression evaluated to non-finite result.' };
    }
    const formatted = Number.isInteger(result)
      ? String(result)
      : Number(result.toPrecision(12)).toString();
    return { ok: true, value: result, formatted };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid math expression.',
    };
  }
}

export function buildStructuredExecutionPlan(
  prompt: string,
  primaryAgentId: AgentId,
  agentName: string,
  hasAttachment: boolean,
  agents: AgentConfig[] = []
): ExecutionPlanStep[] {
  const normalized = prompt.toLowerCase();
  const isEnabled = (id: AgentId) =>
    agents.length === 0 || agents.some((a) => a.id === id && a.enabled);
  const pick = (preferred: AgentId): AgentId =>
    isEnabled(preferred) ? preferred : primaryAgentId;

  const steps: ExecutionPlanStep[] = [
    {
      step: 'Recall contextual vault memories, open tasks, and thread history',
      agentId: isEnabled('curator') ? 'curator' : primaryAgentId,
      toolHint: 'recall_memories',
    },
  ];

  if (hasAttachment) {
    steps.push({
      step: 'Inspect attached file or image payload within untrusted data boundaries',
      agentId: primaryAgentId,
    });
  }

  if (
    extractUrlsFromPrompt(prompt).length > 0 ||
    RESEARCH_KEYWORDS.some((kw) => normalized.includes(kw))
  ) {
    steps.push({
      step: 'Gather live web sources and verify factual references',
      agentId: pick('research'),
      toolHint: 'googleSearch',
    });
  }

  if (
    /\b(calc|calculate|compute|math|sqrt|budget|percent|sum|average|total)\b/.test(normalized) ||
    /\d+\s*[+\-*/^%]\s*\d+/.test(normalized)
  ) {
    steps.push({
      step: 'Evaluate numerical expressions via safe AST calculator',
      agentId: pick('architect'),
      toolHint: 'calculate_math',
    });
  }

  if (CURATOR_KEYWORDS.some((kw) => normalized.includes(kw))) {
    steps.push({
      step: 'Persist or update long-term knowledge in Memory Vault',
      agentId: pick('curator'),
      toolHint: 'save_memory',
    });
  }

  if (PLANNER_KEYWORDS.some((kw) => normalized.includes(kw))) {
    steps.push({
      step: 'Break objective into actionable tasks and sync Task Operations',
      agentId: pick('planner'),
      toolHint: 'create_task',
    });
  }

  if (WRITER_KEYWORDS.some((kw) => normalized.includes(kw))) {
    steps.push({
      step: 'Draft structured note or review-gated outbound content',
      agentId: pick('writer'),
      toolHint: 'create_note',
    });
  }

  if (steps.length === 1) {
    steps.push({
      step: `Execute domain reasoning with ${agentName}`,
      agentId: primaryAgentId,
    });
  }

  steps.push({
    step: 'Verify tool execution results and synthesize concise response',
    agentId: primaryAgentId,
  });

  return steps;
}

export function buildSubtaskPlan(
  prompt: string,
  agentName: string,
  hasAttachment: boolean,
  primaryAgentId: AgentId = 'orchestrator',
  agents: AgentConfig[] = []
): string[] {
  return buildStructuredExecutionPlan(
    prompt,
    primaryAgentId,
    agentName,
    hasAttachment,
    agents
  ).map((s) => s.step);
}

export function resolveModelFallback(params: {
  currentModel: string;
  attemptedModels: string[];
  errStatus: number;
  liteMode?: boolean;
}): { nextModel: FreeTierModelId; reason: string } | null {
  const { currentModel, attemptedModels, errStatus, liteMode = false } = params;
  if (liteMode) {
    return null;
  }
  const eligible =
    errStatus === 429 || errStatus === 503 || errStatus === 504 || errStatus === 404;
  if (!eligible) {
    return null;
  }
  const tried = new Set([...attemptedModels, currentModel]);
  const nextModel = FREE_TIER_MODELS.find((m) => !tried.has(m));
  if (!nextModel) {
    return null;
  }
  const reasonMap: Record<number, string> = {
    429: 'quota limit reached',
    503: 'temporary high demand',
    504: 'request timeout',
    404: 'model endpoint unavailable',
  };
  return {
    nextModel,
    reason: `Switched from ${currentModel} to free-tier ${nextModel} (${reasonMap[errStatus] ?? `HTTP ${errStatus}`})`,
  };
}

export function verifyToolExecution(
  toolName: string,
  toolResult: Record<string, unknown>,
  snapshotAfter: {
    memories: MemoryItem[];
    tasks: TaskItem[];
    notes: NoteItem[];
    queuedActions: PendingAction[];
  }
): { status: ToolVerificationStatus; verified: boolean; detail: string } {
  if (toolResult.skipped === true) {
    return {
      status: 'skipped',
      verified: true,
      detail: sanitizeText(toolResult.reason, 140) || 'Duplicate tool call skipped.',
    };
  }

  if (toolResult.queuedForApproval === true) {
    const actionId = typeof toolResult.actionId === 'string' ? toolResult.actionId : '';
    const found = snapshotAfter.queuedActions.find(
      (a) => a.id === actionId && a.status === 'pending'
    );
    return found
      ? {
          status: 'queued',
          verified: true,
          detail: `Queued action ${found.id} awaiting approval`,
        }
      : {
          status: 'failed',
          verified: false,
          detail: 'Approval action could not be verified in queue.',
        };
  }

  switch (toolName) {
    case 'save_memory':
    case 'update_memory': {
      const mem = toolResult.memory as { id?: string } | undefined;
      if (toolResult.saved !== true && toolResult.updated !== true) {
        return {
          status: 'failed',
          verified: false,
          detail: sanitizeText(toolResult.error, 140) || 'Memory write failed.',
        };
      }
      const persisted = mem?.id
        ? snapshotAfter.memories.find((m) => m.id === mem.id && Boolean(m.content))
        : undefined;
      return persisted
        ? {
            status: 'verified',
            verified: true,
            detail: `Verified ${persisted.tier} record (${persisted.id})`,
          }
        : {
            status: 'failed',
            verified: false,
            detail: 'Memory write did not persist in vault.',
          };
    }

    case 'recall_memories': {
      const matches = Array.isArray(toolResult.matches) ? toolResult.matches : null;
      return matches
        ? {
            status: 'verified',
            verified: true,
            detail: `Verified ${matches.length} vault match(es)`,
          }
        : {
            status: 'failed',
            verified: false,
            detail: 'Memory search returned invalid payload.',
          };
    }

    case 'create_task':
    case 'update_task':
    case 'snooze_reminder':
    case 'complete_task': {
      const task = toolResult.task as { id?: string; status?: string } | undefined;
      const persisted = task?.id
        ? snapshotAfter.tasks.find((t) => t.id === task.id)
        : undefined;
      if (!persisted) {
        return {
          status: 'failed',
          verified: false,
          detail: sanitizeText(toolResult.error, 140) || 'Task record missing after execution.',
        };
      }
      if (
        toolName === 'complete_task' &&
        toolResult.repeated !== true &&
        persisted.status !== 'completed'
      ) {
        return {
          status: 'failed',
          verified: false,
          detail: 'Task completion status did not persist.',
        };
      }
      return {
        status: 'verified',
        verified: true,
        detail: `Verified ${persisted.kind === 'reminder' ? 'reminder' : 'task'} ${persisted.id} (${persisted.status})`,
      };
    }

    case 'delete_task': {
      const taskId = typeof toolResult.taskId === 'string' ? toolResult.taskId : '';
      if (toolResult.deleted !== true || !taskId) {
        return {
          status: 'failed',
          verified: false,
          detail:
            sanitizeText(toolResult.error, 140) ||
            'No task matched exact ID or exact title.',
        };
      }
      const stillPresent = snapshotAfter.tasks.some((t) => t.id === taskId);
      return stillPresent
        ? {
            status: 'failed',
            verified: false,
            detail: `Task ${taskId} still exists in workspace after deletion.`,
          }
        : {
            status: 'verified',
            verified: true,
            detail: `Verified task ${taskId} removed from workspace`,
          };
    }

    case 'create_note': {
      const note = toolResult.note as { id?: string } | undefined;
      const persisted = note?.id
        ? snapshotAfter.notes.find((n) => n.id === note.id && Boolean(n.content))
        : undefined;
      return persisted
        ? {
            status: 'verified',
            verified: true,
            detail: `Verified note (${persisted.id})`,
          }
        : {
            status: 'failed',
            verified: false,
            detail: sanitizeText(toolResult.error, 140) || 'Note failed to persist.',
          };
    }

    case 'calculate_math': {
      const ok = toolResult.ok === true && Number.isFinite(toolResult.value);
      return ok
        ? {
            status: 'verified',
            verified: true,
            detail: `Verified numeric result ${String(toolResult.formatted)}`,
          }
        : {
            status: 'failed',
            verified: false,
            detail: sanitizeText(toolResult.error, 140) || 'Calculation failed.',
          };
    }

    case 'delegate_to_agent': {
      const ok =
        toolResult.delegated === true &&
        typeof toolResult.summary === 'string' &&
        toolResult.summary.trim().length > 0;
      return ok
        ? {
            status: 'verified',
            verified: true,
            detail: `Verified handoff output from ${String(toolResult.agentName || 'specialist')}`,
          }
        : {
            status: 'failed',
            verified: false,
            detail: sanitizeText(toolResult.error, 140) || 'Sub-agent delegation returned no output.',
          };
    }

    case 'run_web_search': {
      const ok = toolResult.searched === true;
      const count = typeof toolResult.sourcesCount === 'number' ? toolResult.sourcesCount : 0;
      return ok
        ? {
            status: 'verified',
            verified: true,
            detail:
              count > 0
                ? `Verified ${count} grounded source(s)`
                : 'Search executed (no sources returned)',
          }
        : {
            status: 'failed',
            verified: false,
            detail: sanitizeText(toolResult.error, 140) || 'Web search failed.',
          };
    }

    case 'search_library': {
      const ok = toolResult.searched === true;
      const matches = Array.isArray(toolResult.chunks) ? toolResult.chunks.length : 0;
      return ok
        ? {
            status: 'verified',
            verified: true,
            detail:
              matches > 0
                ? `Retrieved top ${matches} relevant Library section(s)`
                : 'Searched Personal Library (no matching sections found)',
          }
        : {
            status: 'failed',
            verified: false,
            detail: sanitizeText(toolResult.error, 140) || 'Library search failed.',
          };
    }

    case 'list_tasks':
    case 'list_notes':
    case 'get_current_datetime':
      return {
        status: 'verified',
        verified: true,
        detail: 'Read operation verified',
      };

    default:
      return toolResult.error
        ? {
            status: 'failed',
            verified: false,
            detail: sanitizeText(toolResult.error, 140),
          }
        : {
            status: 'verified',
            verified: true,
            detail: 'Execution verified',
          };
  }
}

export function computeWorkspaceStats(
  memories: MemoryItem[],
  tasks: TaskItem[],
  agents: AgentConfig[],
  notes: NoteItem[] = [],
  pendingActions: PendingAction[] = [],
  sessions: ConversationSession[] = [],
  agentRuns: AgentRunRecord[] = []
) {
  const pinnedMemories = memories.filter((m) => m.pinned).length;
  const coreMemories = memories.filter((m) => m.tier === 'core').length;
  const openTasks = tasks.filter((t) => t.status !== 'completed').length;
  const completedTasks = tasks.filter((t) => t.status === 'completed').length;
  const activeAgents = agents.filter((a) => a.enabled).length;
  const totalAgentRuns = agents.reduce((acc, a) => acc + a.runCount, 0);
  const totalMessages = sessions.reduce((acc, s) => acc + s.messages.length, 0);
  const pendingApprovalCount = pendingActions.filter(
    (a) => a.status === 'pending'
  ).length;
  const totalToolsExecuted = agentRuns.reduce(
    (acc, r) => acc + r.toolsUsed.length,
    0
  );
  const avgDurationMs =
    agentRuns.length > 0
      ? Math.round(
          agentRuns.reduce((acc, r) => acc + r.durationMs, 0) / agentRuns.length
        )
      : 0;

  return {
    totalMemories: memories.length,
    pinnedMemories,
    coreMemories,
    openTasks,
    completedTasks,
    totalNotes: notes.length,
    pendingApprovalCount,
    activeAgents,
    totalAgentRuns,
    totalSessions: sessions.length,
    totalMessages,
    totalToolsExecuted,
    avgDurationMs,
  };
}

function extractInnerGoogleError(raw: string): {
  code: number | null;
  status: string;
  message: string;
} {
  let code: number | null = null;
  let status = '';
  let message = '';
  let cursor = raw;

  for (let depth = 0; depth < 3; depth++) {
    const jsonStart = cursor.indexOf('{');
    const jsonEnd = cursor.lastIndexOf('}');
    if (jsonStart === -1 || jsonEnd <= jsonStart) break;
    try {
      const candidate = JSON.parse(cursor.slice(jsonStart, jsonEnd + 1)) as {
        error?: { code?: unknown; status?: unknown; message?: unknown };
        code?: unknown;
        status?: unknown;
        message?: unknown;
      };
      const inner = candidate.error ?? candidate;
      if (typeof inner.code === 'number') code = inner.code;
      if (typeof inner.status === 'string') status = inner.status;
      if (typeof inner.message === 'string') {
        message = inner.message;
        if (inner.message.trim().startsWith('{')) {
          cursor = inner.message;
          continue;
        }
      }
    } catch {
      // Stop unwrapping if malformed JSON
    }
    break;
  }

  return { code, status, message };
}

export function isTransientGeminiError(err: unknown): boolean {
  const parsed = parseGeminiErrorDetails(err);
  return parsed.status === 503 || parsed.status === 504;
}

export function scrubSecretsFromText(text: string): string {
  let scrubbed = String(text ?? '')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(
      /\b(?:gsk_[A-Za-z0-9]{12,}|tvly-[A-Za-z0-9_-]{12,}|xai-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
      '[REDACTED]'
    )
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');

  const envSecrets = [
    typeof process !== 'undefined' ? process.env?.GEMINI_API_KEY : '',
    typeof process !== 'undefined' ? process.env?.GROQ_API_KEY : '',
    typeof process !== 'undefined' ? process.env?.OPENROUTER_API_KEY : '',
    typeof process !== 'undefined' ? process.env?.TAVILY_API_KEY : '',
    typeof process !== 'undefined' ? process.env?.ADMIN_PASSCODE : '',
    typeof process !== 'undefined' ? process.env?.SESSION_SECRET : '',
  ];
  for (const secret of envSecrets) {
    if (secret && secret.length >= 6 && scrubbed.includes(secret)) {
      scrubbed = scrubbed.split(secret).join('[REDACTED]');
    }
  }
  return scrubbed;
}

export function extractSafeErrorTelemetry(err: unknown): {
  status: number;
  upstreamStatus: string;
  safeDetail: string;
} {
  const parsed = parseGeminiErrorDetails(err);
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const inner = extractInnerGoogleError(raw);
  const scrubbed = scrubSecretsFromText(sanitizeText(inner.message || parsed.message, 220));

  return {
    status: parsed.status,
    upstreamStatus:
      inner.status || (parsed.status === 504 ? 'DEADLINE_EXCEEDED' : `HTTP_${parsed.status}`),
    safeDetail: scrubbed,
  };
}

export function parseGeminiErrorDetails(err: unknown): {
  status: number;
  message: string;
  isSearchGroundingUnavailable?: boolean;
} {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const { code: extractedCode, status: extractedStatus, message: extractedMsg } =
    extractInnerGoogleError(raw);

  const haystack = `${raw} ${extractedStatus} ${extractedMsg}`.toUpperCase();

  if (haystack.includes('API_KEY_INVALID')) {
    return {
      status: 403,
      message:
        'Gemini API key is missing or invalid. Check Settings > Secrets in AI Studio.',
    };
  }

  if (isSearchGroundingQuotaError(err)) {
    return {
      status: extractedCode === 403 ? 403 : extractedCode === 400 ? 400 : 429,
      message: LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE,
      isSearchGroundingUnavailable: true,
    };
  }

  if (
    haystack.includes('PERMISSION_DENIED') ||
    extractedCode === 403
  ) {
    return {
      status: 403,
      message:
        'Gemini API key is missing or invalid. Check Settings > Secrets in AI Studio.',
    };
  }

  if (
    haystack.includes('RESOURCE_EXHAUSTED') ||
    extractedCode === 429 ||
    /\b429\b/.test(raw)
  ) {
    const cleanedUpstream = extractedMsg
      .replace(/\s*For more information on this error.*$/is, '')
      .replace(/\s*To monitor your current usage.*$/is, '')
      .replace(/\s*Please retry in [\d.]+s\.?$/is, '')
      .trim()
      .replace(/\.+$/, '');
    const cleanReason =
      cleanedUpstream && !cleanedUpstream.startsWith('{')
        ? scrubSecretsFromText(sanitizeText(cleanedUpstream, 140))
        : '';
    return {
      status: 429,
      message: cleanReason
        ? `Free-tier Gemini quota reached (${cleanReason}). Please wait a moment and retry.`
        : 'Free-tier Gemini quota reached temporarily. Please wait a moment and retry.',
    };
  }

  if (
    extractedCode === 503 ||
    extractedStatus === 'UNAVAILABLE' ||
    haystack.includes('UNAVAILABLE') ||
    haystack.includes('HIGH DEMAND') ||
    haystack.includes('OVERLOADED') ||
    haystack.includes('ECONNRESET') ||
    /\b503\b/.test(raw)
  ) {
    return {
      status: 503,
      message:
        'Gemini is experiencing temporary high demand. Please retry in a few seconds.',
    };
  }

  const errObj = err as { status?: unknown; code?: unknown } | null;
  if (
    errObj?.status === 504 ||
    errObj?.code === 'ETIMEDOUT' ||
    extractedCode === 504 ||
    extractedStatus === 'DEADLINE_EXCEEDED' ||
    haystack.includes('DEADLINE_EXCEEDED') ||
    haystack.includes('DEADLINE EXPIRED') ||
    haystack.includes('ETIMEDOUT') ||
    haystack.includes('TIMEOUT') ||
    haystack.includes('TIMED OUT') ||
    haystack.includes('ABORTED') ||
    /\b504\b/.test(raw)
  ) {
    return {
      status: 504,
      message: 'Request timed out on model servers. Please try again or switch to a lighter model.',
    };
  }

  if (
    haystack.includes('FAILED TO FETCH') ||
    haystack.includes('NETWORKERROR') ||
    haystack.includes('ENOTFOUND') ||
    haystack.includes('ECONNREFUSED') ||
    haystack.includes('FETCH FAILED')
  ) {
    return {
      status: 503,
      message:
        'Network connection problem. Check your internet connection and try again.',
    };
  }

  const fileErr = classifyUploadOrGeminiFileError(err);
  if (
    fileErr.code === 'too_many_pages' ||
    fileErr.code === 'still_processing' ||
    fileErr.code === 'expired'
  ) {
    return {
      status: fileErr.status,
      message: fileErr.message,
    };
  }

  const cleanMessage = scrubSecretsFromText(sanitizeText(extractedMsg || raw, 260));
  return {
    status: 500,
    message: cleanMessage || 'Something went wrong talking to Gemini. Please try again.',
  };
}

export function formatUserFriendlyError(
  err: unknown,
  context: 'chat' | 'network' | 'voice' | 'tts' = 'chat'
): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const upper = raw.toUpperCase();
  const errObj = err as { status?: unknown; code?: unknown } | null;
  if (
    upper.includes('FAILED TO FETCH') ||
    upper.includes('NETWORKERROR') ||
    upper.includes('ERR_INTERNET_DISCONNECTED') ||
    upper.includes('ERR_NETWORK') ||
    context === 'network'
  ) {
    return 'Cannot reach Project Jarvis right now. Check your internet connection and try again.';
  }
  if (isSearchGroundingQuotaError(err)) {
    return LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE;
  }
  if (
    errObj?.status === 429 ||
    upper.includes('QUOTA') ||
    upper.includes('RESOURCE_EXHAUSTED') ||
    upper.includes('TOO MANY REQUESTS') ||
    /\b429\b/.test(raw)
  ) {
    return 'Free-tier AI limit reached for now. Please wait about a minute and tap Retry.';
  }
  if (
    errObj?.status === 504 ||
    errObj?.code === 'ETIMEDOUT' ||
    upper.includes('TIMEOUT') ||
    upper.includes('TIMED OUT') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('DEADLINE') ||
    /\b504\b/.test(raw)
  ) {
    return 'The request timed out. Please try again or switch to a lighter model.';
  }
  if (context === 'voice' || context === 'tts') {
    if (
      upper.includes('NOT-ALLOWED') ||
      upper.includes('PERMISSION') ||
      upper.includes('SERVICE-NOT-ALLOWED')
    ) {
      return 'Microphone permission is blocked. Allow microphone access in your browser site settings and try again.';
    }
    if (
      upper.includes('AUDIO-CAPTURE') ||
      upper.includes('NOTFOUND') ||
      upper.includes('DEVICE NOT FOUND')
    ) {
      return 'No working microphone was found on this device. Connect or enable a microphone and try again.';
    }
    if (upper.includes('NO-SPEECH')) {
      return "I didn't hear anything. Tap the mic and speak clearly.";
    }
    if (
      upper.includes('SYNTHESIS') ||
      upper.includes('SPEECHSYNTHESIS') ||
      context === 'tts'
    ) {
      return (
        sanitizeText(raw, 220) ||
        'Voice playback failed in this browser. Pick another voice in Quick Settings or read the reply on screen.'
      );
    }
    return (
      sanitizeText(raw, 220) ||
      'Voice feature hit a problem. Check microphone and speech settings on your device.'
    );
  }
  return parseGeminiErrorDetails(err).message;
}

export interface PersonalMemoryCandidate {
  title: string;
  content: string;
  tier: MemoryTier;
  category: MemoryCategory;
  importance: 1 | 2 | 3 | 4 | 5;
  pinned: boolean;
  tags: string[];
}

const NON_NAME_TOKENS = new Set([
  'at',
  'on',
  'in',
  'later',
  'tomorrow',
  'today',
  'now',
  'back',
  'here',
  'there',
  'sir',
  'bro',
  'bhai',
  'friend',
  'dost',
  'what',
  'when',
  'who',
  'why',
  'how',
  'maybe',
  'please',
  'hai',
  'hu',
  'hoon',
  'हूँ',
  'है',
  'mad',
  'sad',
  'happy',
  'busy',
  'fine',
  'good',
  'okay',
  'ok',
]);

const INTERROGATIVE_START_RE =
  /^(?:what|when|where|which|who|why|how|do\s+you|did\s+you|can\s+you|kya|क्या|कब|कहाँ|कौन)\b/i;

export function extractPersonalMemoryCandidates(
  prompt: string
): PersonalMemoryCandidate[] {
  const cleanedPrompt = sanitizeText(prompt, 500);
  if (!cleanedPrompt || detectSensitiveData(cleanedPrompt).hasSensitive) {
    return [];
  }

  const candidates: PersonalMemoryCandidate[] = [];
  const seenTitles = new Set<string>();
  const addCandidate = (c: PersonalMemoryCandidate) => {
    if (detectSensitiveData(c.content).hasSensitive) return;
    if (detectSensitiveData(c.title).hasSensitive) return;
    const key = c.title.toLowerCase();
    if (!seenTitles.has(key)) {
      seenTitles.add(key);
      candidates.push(c);
    }
  };

  // Split into sentence-like clauses so questions in one clause don't block sharing in another
  const clauses = cleanedPrompt
    .split(/(?<=[.!?।॥])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const clause of clauses) {
    const isPureQuestion =
      clause.endsWith('?') && INTERROGATIVE_START_RE.test(clause);
    if (isPureQuestion) continue;

    // 1. User's name
    const nameMatch = clause.match(
      /(?:^|,\s*|\band\s+)(?:my\s+name\s+is|mera\s+naam|मेरा\s+नाम|call\s+me)\s+([A-Za-z\u0900-\u097F]{2,20}(?:\s+[A-Za-z\u0900-\u097F]{2,20})?)/i
    );
    if (nameMatch?.[1]) {
      const words = nameMatch[1]
        .trim()
        .split(/\s+/)
        .filter((w) => !NON_NAME_TOKENS.has(w.toLowerCase()));
      const rawName = words.slice(0, 2).join(' ').trim();
      if (rawName.length >= 2 && !/\d/.test(rawName)) {
        addCandidate({
          title: 'User Name',
          content: `User's name is ${rawName}. Greet them naturally by this name.`,
          tier: 'core',
          category: 'preference',
          importance: 5,
          pinned: true,
          tags: ['personal', 'name'],
        });
      }
    }

    // Ignore trailing questions without statements for remaining categories
    if (clause.endsWith('?') && !/\b(?:my|mera|मेरा|i\s+have|i\s+am|i'm|i\s+like|i\s+love)\b/i.test(clause)) {
      continue;
    }

    // 2. Exams / study schedule
    if (
      /\b(?:my\s+(?:[a-z0-9-]+\s+){0,2}exams?|i\s+have\s+(?:an?|my)\s+(?:[a-z0-9-]+\s+){0,2}exams?|preparing\s+for\s+(?:my\s+)?(?:gate|jee|neet|upsc|board|semester|college|[a-z0-9-]+\s+exam)|mera\s+(?:[a-z0-9-]+\s+)?exam|परीक्षा|एग्जाम|इम्तिहान)\b/i.test(
        clause
      ) &&
      !INTERROGATIVE_START_RE.test(clause)
    ) {
      addCandidate({
        title: 'Personal Exam / Study',
        content: sanitizeText(clause, 180),
        tier: 'core',
        category: 'fact',
        importance: 5,
        pinned: true,
        tags: ['personal', 'exam'],
      });
    }

    // 3. Goals
    if (
      /\b(?:my\s+(?:main\s+)?goal\s+is|my\s+dream\s+is|i\s+want\s+to\s+crack|i\s+aim\s+to|mera\s+goal|मेरा\s+लक्ष्य)\b/i.test(
        clause
      ) &&
      !INTERROGATIVE_START_RE.test(clause)
    ) {
      addCandidate({
        title: 'Personal Goal',
        content: sanitizeText(clause, 180),
        tier: 'core',
        category: 'fact',
        importance: 5,
        pinned: true,
        tags: ['personal', 'goal'],
      });
    }

    // 4. Daily routine
    if (
      /\b(?:my\s+(?:daily\s+)?routine|every\s+morning\s+i|every\s+night\s+i|i\s+usually\s+(?:wake|sleep|study|work\s+out)|i\s+wake\s+up\s+at|i\s+sleep\s+at|rozana|मेरी\s+रूटीन)\b/i.test(
        clause
      ) &&
      !INTERROGATIVE_START_RE.test(clause)
    ) {
      addCandidate({
        title: 'Personal Routine',
        content: sanitizeText(clause, 180),
        tier: 'core',
        category: 'preference',
        importance: 4,
        pinned: false,
        tags: ['personal', 'routine'],
      });
    }

    // 5. Likes / Favorites
    const likeMatch = clause.match(
      /\b(?:i\s+(?:really\s+)?(?:love|like|enjoy)|my\s+(?:favourite|favorite)\s+[a-z]+\s+is)\s+([^.!?\n]{2,60})/i
    );
    const hindiLikeMatch = clause.match(
      /(?:mujhe|मुझे)\s+([^.!?\n]{2,50})\s+(?:pasand\s+hai|पसंद\s+है)/i
    );
    const rawObj = (likeMatch?.[1] || hindiLikeMatch?.[1] || '').trim();
    if (
      rawObj &&
      !/^(?:it|this|that|you|your|how|when|to\s+help|the\s+way)\b/i.test(rawObj) &&
      !INTERROGATIVE_START_RE.test(clause)
    ) {
      const label = sanitizeText(rawObj.replace(/[,;].*$/, ''), 32);
      if (label.length >= 2) {
        addCandidate({
          title: `Personal Likes: ${label}`,
          content: sanitizeText(clause, 180),
          tier: 'core',
          category: 'preference',
          importance: 4,
          pinned: false,
          tags: ['personal', 'likes'],
        });
      }
    }
  }

  return candidates;
}

export function normalizeResearchMode(raw: unknown): ResearchMode {
  return raw === 'deep' ? 'deep' : 'quick';
}

export function getResearchDepthConfig(
  mode: ResearchMode,
  options?: { liteMode?: boolean }
): {
  mode: ResearchMode;
  maxOutputTokens: number;
  thinkingPreference: 'MINIMAL' | 'MEDIUM';
  depthInstruction: string;
} {
  const liteMode = Boolean(options?.liteMode);
  if (mode === 'deep') {
    return {
      mode: 'deep',
      maxOutputTokens: liteMode ? 1200 : 2048,
      thinkingPreference: liteMode ? 'MINIMAL' : 'MEDIUM',
      depthInstruction:
        'Give a detailed, well-structured answer with clear headings/sections (Overview, Key Details & Evidence, Nuances / Pros & Cons, and Takeaways). Go deeper than a short summary.',
    };
  }
  return {
    mode: 'quick',
    maxOutputTokens: 420,
    thinkingPreference: 'MINIMAL',
    depthInstruction:
      'Give a concise, direct answer strictly in 3 to 5 short lines. No long sections, no filler.',
  };
}

export function isValidHttpUrl(uri: string): boolean {
  try {
    const parsed = new URL(uri.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function dedupeGroundingSources(
  sources: GroundingSource[],
  limit = 10
): GroundingSource[] {
  const map = new Map<string, GroundingSource>();
  for (const src of sources) {
    if (!src?.uri || !isValidHttpUrl(src.uri)) continue;
    const cleanUri = src.uri.trim();
    const cleanTitle = sanitizeText(src.title || cleanUri, 120) || cleanUri;
    if (!map.has(cleanUri)) {
      map.set(cleanUri, { title: cleanTitle, uri: cleanUri });
    }
    if (map.size >= limit) break;
  }
  return Array.from(map.values());
}

export function userExplicitlyAskedToSaveResearchToMemory(prompt: string): boolean {
  const text = prompt.trim();
  if (!text) return false;
  return (
    userExplicitlyAskedToRemember(text) ||
    /\b(save\s+(?:(?:this|that|the)\s+(?:result|results?|research|summary|findings?)\s+|(?:this|that|it|research|summary|findings?)\s+)?(?:to|in)\s+(?:my\s+)?memory|remember\s+(?:this|that|the)?\s*(?:result|results?|research|summary|findings?)|store\s+(?:(?:this|that|the)\s+)?(?:findings?|results?|research|summary|this|it)\s+(?:to|in)\s+(?:my\s+)?memory|add\s+(?:(?:this|that|the)\s+(?:result|results?|research|summary|findings?)|this|it)\s+to\s+(?:my\s+)?memory|memory\s+mein\s+save)\b/i.test(
      text
    )
  );
}

export function userExplicitlyAskedToSaveResearchToTask(prompt: string): boolean {
  const text = prompt.trim();
  if (!text) return false;
  return (
    /\b(add\s+(?:a\s+|this\s+|it\s+)?(?:to\s+)?tasks?|create\s+(?:a\s+)?task|save\s+(?:(?:this|that|the)\s+(?:result|results?|research|summary|findings?)|this|that|it|result|results?)\s+(?:as|to|in)\s+(?:a\s+)?tasks?|make\s+(?:a\s+)?task|remind\s+me|set\s+(?:a\s+)?reminder|task\s+(?:add|banao))\b/i.test(
      text
    ) || /(?:टास्क\s*बनाओ|रिमाइंडर\s*सेट)/.test(text)
  );
}

export function buildResearchSearchQueries(
  prompt: string,
  mode: ResearchMode
): string[] {
  const cleaned = sanitizeText(
    prompt
      .replace(/https?:\/\/[^\s<>"{}|\\^`[\]]+/gi, ' ')
      .replace(/^(?:please\s+)?(?:research|search(?:\s+for)?|look\s*up|find\s+out(?:\s+about)?|check|tell\s+me(?:\s+about)?)\s+/i, '')
      .replace(/\s+/g, ' '),
    180
  );
  const baseQuery = cleaned || sanitizeText(prompt, 120) || 'latest news update';
  if (mode === 'quick') {
    return [baseQuery];
  }

  const queries: string[] = [];
  const seen = new Set<string>();
  const addQuery = (q: string) => {
    const norm = sanitizeText(q, 140);
    const key = norm.toLowerCase();
    if (norm.length >= 3 && !seen.has(key) && queries.length < 4) {
      seen.add(key);
      queries.push(norm);
    }
  };

  // Primary overview query
  addQuery(baseQuery);

  // Split comparisons ("A vs B") or compound clauses (" and ", commas, semicolons)
  const vsParts = baseQuery.split(/\s+(?:vs\.?|versus)\s+/i).map((s) => s.trim()).filter(Boolean);
  if (vsParts.length >= 2) {
    addQuery(`${vsParts[0]} key specs price reviews`);
    addQuery(`${vsParts[1]} key specs price reviews`);
    addQuery(`${vsParts[0]} vs ${vsParts[1]} comparison pros cons`);
    return queries.slice(0, 4);
  }

  const subClauses = baseQuery
    .split(/\s*(?:,|;|\band\b|\balso\b)\s+/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);

  if (subClauses.length >= 2) {
    for (const part of subClauses.slice(0, 3)) {
      addQuery(part);
    }
  }

  // Ensure Deep Mode always yields between 2 and 4 distinct focused search queries
  if (queries.length < 2) {
    addQuery(`${baseQuery} latest updates facts`);
  }
  if (queries.length < 3 && baseQuery.split(/\s+/).length >= 3) {
    addQuery(`${baseQuery} expert analysis comparison`);
  }

  return queries.slice(0, 4);
}

export function isSearchGroundingQuotaError(
  err: unknown,
  options?: { searchToolAttached?: boolean }
): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const { code: extractedCode, status: extractedStatus, message: extractedMsg } =
    extractInnerGoogleError(raw);
  const errObj = err as { status?: unknown; code?: unknown } | null;
  const haystack = `${raw} ${extractedStatus} ${extractedMsg}`.toUpperCase();

  if (haystack.includes('API_KEY_INVALID')) {
    return false;
  }

  const has429 =
    errObj?.status === 429 ||
    extractedCode === 429 ||
    extractedStatus === 'RESOURCE_EXHAUSTED' ||
    haystack.includes('RESOURCE_EXHAUSTED') ||
    /\b429\b/.test(raw);
  const has403 =
    errObj?.status === 403 ||
    extractedCode === 403 ||
    extractedStatus === 'PERMISSION_DENIED' ||
    haystack.includes('PERMISSION_DENIED') ||
    /\b403\b/.test(raw);
  const has400Restriction =
    errObj?.status === 400 ||
    extractedCode === 400 ||
    extractedStatus === 'FAILED_PRECONDITION' ||
    haystack.includes('FAILED_PRECONDITION');

  const hasRestrictionSignal =
    haystack.includes('FREE TIER') ||
    haystack.includes('FREE_TIER') ||
    haystack.includes('NOT AVAILABLE ON THE FREE TIER') ||
    haystack.includes('NOT ALLOWED') ||
    haystack.includes('NOT_ALLOWED') ||
    haystack.includes('NOT ENABLED') ||
    haystack.includes('NOT SUPPORTED') ||
    haystack.includes('BILLING') ||
    haystack.includes('PAID TIER') ||
    haystack.includes('QUOTA') ||
    has429 ||
    has403 ||
    has400Restriction;

  const mentionsSearchOrGrounding =
    haystack.includes('GROUNDING') ||
    haystack.includes('GOOGLE_SEARCH') ||
    haystack.includes('GOOGLE SEARCH') ||
    haystack.includes('WEB_SEARCH') ||
    haystack.includes('WEB SEARCH') ||
    haystack.includes('SEARCH_GROUNDING') ||
    haystack.includes('LIVE WEB SEARCH') ||
    haystack.includes('SEARCH');

  if (hasRestrictionSignal && mentionsSearchOrGrounding) {
    return true;
  }

  if (options?.searchToolAttached) {
    if (has403 || has400Restriction) {
      return true;
    }
    if (
      has429 &&
      (haystack.includes('BILLING') ||
        haystack.includes('FREE TIER') ||
        haystack.includes('FREE_TIER') ||
        haystack.includes('PLAN AND BILLING') ||
        haystack.includes('TOOL'))
    ) {
      return true;
    }
  }

  return false;
}

export function sanitizeFallbackTextWithoutSearch(
  text: string,
  allowedUrls: string[] = []
): string {
  if (!text) return '';
  const allowedSet = new Set(allowedUrls.map((u) => u.trim()));

  // Convert markdown links [label](https://...) to plain label unless explicitly allowed
  let cleaned = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi,
    (match, label: string, url: string) => (allowedSet.has(url.trim()) ? match : label)
  );

  // Strip bare external URLs unless explicitly allowed
  cleaned = cleaned.replace(/https?:\/\/[^\s)\]>,"']+/gi, (url) =>
    allowedSet.has(url.trim()) ? url : ''
  );

  // Remove empty "Sources:" / "References:" sections left behind when links were stripped
  cleaned = cleaned.replace(
    /\n+(?:#{1,4}\s*)?(?:Sources|References|Citations)\s*:?\s*(?:\n\s*(?:[-*•]|\d+\.)\s*)*(?=\n|$)/gi,
    ''
  );

  // Collapse excess whitespace/empty bullets left behind
  cleaned = cleaned
    .replace(/^[ \t]*[-*•]\s*$/gm, '')
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return cleaned;
}

export function isQuotaErrorMessage(text: string): boolean {
  const lower = text.toLowerCase();
  if (lower.includes('live web search is not available on the free tier')) {
    return false;
  }
  return (
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted') ||
    lower.includes('429')
  );
}

export function userAskedForCodingPlan(prompt: string): boolean {
  const text = prompt.trim();
  if (!text) return false;
  return /\b(plan\s+(?:first|before)|step[- ]by[- ]step\s+plan|give\s+(?:me\s+)?a\s+plan|show\s+(?:me\s+)?a\s+plan|make\s+a\s+plan|outline\s+(?:first|before)|design\s+first|before\s+writing\s+(?:the\s+)?code|plan\s+then\s+code|pehle\s+plan)\b/i.test(
    text
  );
}

export function userAskedForDetailedExplanation(prompt: string): boolean {
  const text = prompt.trim();
  if (!text) return false;
  return /\b(in\s+detail|detailed|details|line[- ]by[- ]line|deep[- ]dive|thorough|explain\s+everything|full\s+explanation|step[- ]by[- ]step\s+explanation|explain\s+every\s+line|vistar)\b/i.test(
    text
  );
}

export function userAskedToRunCode(prompt: string): boolean {
  const text = prompt.trim();
  if (!text) return false;
  return /\b(run\s+(?:this|the|my)\s+(?:[a-z0-9_+#.-]+\s+)?(?:code|script|program|snippet|file|tests?)|execute\s+(?:this|the|my)\s+(?:[a-z0-9_+#.-]+\s+)?(?:code|script|program|snippet|file)|compile\s+and\s+run|run\s+it\s+on\s+(?:the\s+)?server|what\s+(?:is|will\s+be)\s+the\s+(?:actual\s+)?output\s+when\s+run)\b/i.test(
    text
  );
}

const CODE_LANG_TO_EXT: Record<string, { label: string; ext: string }> = {
  ts: { label: 'typescript', ext: 'ts' },
  typescript: { label: 'typescript', ext: 'ts' },
  tsx: { label: 'tsx', ext: 'tsx' },
  js: { label: 'javascript', ext: 'js' },
  javascript: { label: 'javascript', ext: 'js' },
  jsx: { label: 'jsx', ext: 'jsx' },
  mjs: { label: 'javascript', ext: 'mjs' },
  cjs: { label: 'javascript', ext: 'cjs' },
  py: { label: 'python', ext: 'py' },
  python: { label: 'python', ext: 'py' },
  java: { label: 'java', ext: 'java' },
  kt: { label: 'kotlin', ext: 'kt' },
  kotlin: { label: 'kotlin', ext: 'kt' },
  go: { label: 'go', ext: 'go' },
  golang: { label: 'go', ext: 'go' },
  rs: { label: 'rust', ext: 'rs' },
  rust: { label: 'rust', ext: 'rs' },
  c: { label: 'c', ext: 'c' },
  cpp: { label: 'cpp', ext: 'cpp' },
  'c++': { label: 'cpp', ext: 'cpp' },
  cs: { label: 'csharp', ext: 'cs' },
  csharp: { label: 'csharp', ext: 'cs' },
  rb: { label: 'ruby', ext: 'rb' },
  ruby: { label: 'ruby', ext: 'rb' },
  php: { label: 'php', ext: 'php' },
  swift: { label: 'swift', ext: 'swift' },
  sql: { label: 'sql', ext: 'sql' },
  sh: { label: 'bash', ext: 'sh' },
  bash: { label: 'bash', ext: 'sh' },
  zsh: { label: 'bash', ext: 'sh' },
  shell: { label: 'shell', ext: 'sh' },
  html: { label: 'html', ext: 'html' },
  htm: { label: 'html', ext: 'html' },
  css: { label: 'css', ext: 'css' },
  scss: { label: 'scss', ext: 'scss' },
  json: { label: 'json', ext: 'json' },
  yaml: { label: 'yaml', ext: 'yml' },
  yml: { label: 'yaml', ext: 'yml' },
  xml: { label: 'xml', ext: 'xml' },
  toml: { label: 'toml', ext: 'toml' },
  md: { label: 'markdown', ext: 'md' },
  markdown: { label: 'markdown', ext: 'md' },
};

function sanitizeCodeFilename(raw: string, fallbackExt: string): string {
  const base = raw
    .trim()
    .split(/[\\/]/)
    .pop()
    ?.replace(/[^a-zA-Z0-9._-]/g, '')
    .replace(/^\.+/, '') ?? '';
  if (!base || base.length > 80) {
    return `snippet.${fallbackExt}`;
  }
  if (!base.includes('.')) {
    return `${base}.${fallbackExt}`;
  }
  return base;
}

export function parseFencedCodeBlockMeta(
  headerLine: string,
  codeBody: string
): { language: string; filename: string } {
  const trimmedHeader = headerLine.trim();
  let rawLang = '';
  let explicitFile = '';

  if (trimmedHeader) {
    // Support ```ts:app.ts, ```typescript title="app.ts", or ```python main.py
    const colonMatch = /^([a-zA-Z0-9_+#.-]+):([^\s]+)$/.exec(trimmedHeader);
    const kvMatch =
      /^([a-zA-Z0-9_+#.-]+)?\s*(?:title|file|filename)=["']?([^"'\s]+)["']?$/i.exec(
        trimmedHeader
      );
    const spaceFileMatch = /^([a-zA-Z0-9_+#.-]+)\s+([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]{1,8})$/.exec(
      trimmedHeader
    );

    if (colonMatch) {
      rawLang = colonMatch[1].toLowerCase();
      explicitFile = colonMatch[2];
    } else if (kvMatch) {
      rawLang = (kvMatch[1] ?? '').toLowerCase();
      explicitFile = kvMatch[2];
    } else if (spaceFileMatch) {
      rawLang = spaceFileMatch[1].toLowerCase();
      explicitFile = spaceFileMatch[2];
    } else {
      rawLang = trimmedHeader.split(/\s+/)[0].toLowerCase();
    }
  }

  // Also check first line of codeBody for explicit filename comment (e.g. // filename: app.ts or # script.py)
  if (!explicitFile) {
    const firstLine = codeBody.trimStart().split('\n')[0] ?? '';
    const commentFileMatch =
      /^(?:\/\/|#|\/\*|<!--)\s*(?:file(?:name)?\s*:\s*)?([a-zA-Z0-9_.-]+\.[a-zA-Z0-9]{1,8})\s*(?:\*\/|-->)?$/i.exec(
        firstLine.trim()
      );
    if (commentFileMatch) {
      explicitFile = commentFileMatch[1];
    }
  }

  const mapped = CODE_LANG_TO_EXT[rawLang];
  const language = mapped?.label || rawLang || 'text';
  const fallbackExt = mapped?.ext || 'txt';
  const filename = explicitFile
    ? sanitizeCodeFilename(explicitFile, fallbackExt)
    : `snippet.${fallbackExt}`;

  return { language, filename };
}

export function buildRealTurnWhyTrace(params: {
  routingCategory: RoutingCategory;
  agentId: AgentId;
  agentName: string;
  routingReason: string;
  matchedSignals?: string[];
  fastPath: boolean;
  modelUsed: string;
  recalledMemories?: Array<{ title: string }>;
  recalledMemoryCount?: number;
  memoryCacheHit?: boolean;
  memoryLookupMs?: number;
  libraryQueried?: boolean;
  libraryHits?: Array<{ documentTitle: string; sectionTitle: string }>;
  planSteps?: ExecutionPlanStep[];
  toolsUsed?: AgentToolExecution[];
  geminiCallCount: number;
  durationMs: number;
  fallbackUsed?: boolean;
  fallbackReason?: string;
}): TurnWhyTrace {
  const {
    routingCategory,
    agentId,
    agentName,
    routingReason,
    matchedSignals = [],
    fastPath,
    modelUsed,
    recalledMemories = [],
    recalledMemoryCount = recalledMemories.length,
    memoryCacheHit = false,
    memoryLookupMs = 0,
    libraryQueried = false,
    libraryHits = [],
    planSteps = [],
    toolsUsed = [],
    geminiCallCount,
    durationMs,
    fallbackUsed = false,
    fallbackReason,
  } = params;

  const steps: WhyTraceStep[] = [];
  const signalText =
    matchedSignals.length > 0 ? ` (signals: ${matchedSignals.join(', ')})` : '';
  steps.push({
    stage: 'route',
    title: `Routed to ${agentName} (${routingCategory})`,
    detail: `${routingReason}${signalText}`,
    status: 'ok',
  });

  const recalledTitles = recalledMemories
    .map((m) => m.title)
    .filter(Boolean)
    .slice(0, 3);
  steps.push({
    stage: 'memory',
    title: 'Memory Lookup',
    detail:
      recalledMemoryCount > 0
        ? `Recalled ${recalledMemoryCount} ${recalledMemoryCount === 1 ? 'memory' : 'memories'}${recalledTitles.length ? ` (${recalledTitles.join(', ')})` : ''} in ${memoryLookupMs}ms${memoryCacheHit ? ' · cache hit' : ''}.`
        : `Checked Memory Vault in ${memoryLookupMs}ms (0 matching items recalled).`,
    status: 'ok',
  });

  if (libraryQueried || libraryHits.length > 0) {
    steps.push({
      stage: 'library',
      title: 'Personal Library Search',
      detail:
        libraryHits.length > 0
          ? `Retrieved top ${libraryHits.length} chunk(s): ${libraryHits
              .map((h) => `"${h.documentTitle}" · ${h.sectionTitle}`)
              .join('; ')}.`
          : 'Searched Personal Library chunks — no matching section found.',
      status: libraryHits.length > 0 ? 'ok' : 'info',
    });
  }

  if (planSteps.length > 0) {
    steps.push({
      stage: 'plan',
      title: `Execution Plan (${planSteps.length} step${planSteps.length === 1 ? '' : 's'})`,
      detail: planSteps.map((s, i) => `${i + 1}. [${s.agentId}] ${s.step}`).join(' | '),
      status: 'ok',
    });
  }

  steps.push({
    stage: 'model',
    title:
      geminiCallCount === 0
        ? 'Handled Locally (0 Gemini calls)'
        : fastPath
          ? 'Single-Call Fast Path'
          : `Model Execution (${geminiCallCount} call${geminiCallCount === 1 ? '' : 's'})`,
    detail:
      geminiCallCount === 0
        ? `Executed deterministically in ${durationMs}ms without invoking Gemini.`
        : `Model ${modelUsed} completed ${geminiCallCount} call${geminiCallCount === 1 ? '' : 's'} in ${durationMs}ms.`,
    status: 'ok',
  });

  if (fallbackUsed && fallbackReason) {
    steps.push({
      stage: 'fallback',
      title: 'Automatic Model Fallback',
      detail: fallbackReason,
      status: 'info',
    });
  }

  for (const tool of toolsUsed) {
    const statusMapped: WhyTraceStep['status'] =
      tool.status === 'failed'
        ? 'failed'
        : tool.status === 'skipped'
          ? 'skipped'
          : 'ok';
    steps.push({
      stage: 'tool',
      title: `${tool.name}${tool.agentId ? ` [${tool.agentId}]` : ''}`,
      detail: `${tool.summary}${tool.detail ? ` — ${tool.detail}` : ''}`,
      status: statusMapped,
    });
  }

  return {
    routingCategory,
    agentId,
    agentName,
    routingReason,
    ...(matchedSignals.length > 0 ? { matchedSignals } : {}),
    fastPath,
    modelUsed,
    recalledMemoryCount,
    geminiCallCount,
    durationMs,
    steps,
  };
}
